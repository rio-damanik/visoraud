/* ================================================================== */
/* API ROUTER WITH AUTO ROTATION                                      */
/* ================================================================== */
/* Routes AI requests across multiple providers with automatic        */
/* fallback, quota-aware selection, cooldown handling, and retry      */
/* logic. Implements modes: auto (default/free), fast, accuracy,      */
/* balanced.                                                          */
/* ================================================================== */

import { getHealthyProviders } from "./providers/index.js";
import { quotaManager } from "./quotaManager.js";

/* ================================================================== */
/* ROUTER CONFIG                                                       */
/* ================================================================== */

export const ROUTING_MODES = {
  AUTO: "auto",      // Default/free tier prioritized
  FAST: "fast",      // Lowest latency first
  ACCURACY: "accuracy", // Highest priority/accuracy first
  BALANCED: "balanced", // Balance of success rate, latency, priority
};

const MAX_RETRIES_PER_PROVIDER = 1;
const MAX_TOTAL_ATTEMPTS = 5;

/* ================================================================== */
/* API ROUTER CLASS                                                    */
/* ================================================================== */

export class ApiRouter {
  constructor(config = {}) {
    this.mode = config.mode || ROUTING_MODES.AUTO;
    this.requiredCapabilities = config.requiredCapabilities || ["vision"];
    this.maxRetriesPerProvider = config.maxRetriesPerProvider || MAX_RETRIES_PER_PROVIDER;
    this.maxTotalAttempts = config.maxTotalAttempts || MAX_TOTAL_ATTEMPTS;
    this.preferredProvider = config.preferredProvider || null;
    this.onProviderSwitch = config.onProviderSwitch || null;
    this.attemptHistory = [];
  }

  /* ---------------------------------------------------------------- */
  /* CONFIGURATION                                                      */
  /* ---------------------------------------------------------------- */

  setMode(mode) {
    if (Object.values(ROUTING_MODES).includes(mode)) {
      this.mode = mode;
    }
  }

  setPreferredProvider(providerId) {
    this.preferredProvider = providerId;
  }

  setRequiredCapabilities(caps) {
    this.requiredCapabilities = caps;
  }

  /* ---------------------------------------------------------------- */
  /* ROUTING LOGIC                                                      */
  /* ---------------------------------------------------------------- */

  /**
   * Get the ordered list of providers to try based on mode and quota.
   * @returns {Array<Object>} Array of { provider, reason }
   */
  getProviderOrder() {
    const candidates = getHealthyProviders().filter(p =>
      this.requiredCapabilities.every(c => p.capabilities[c])
    );

    // Filter by quota availability
    const available = candidates.filter(p => {
      const check = quotaManager.canProceed(p.id);
      return check.canProceed;
    });

    if (available.length === 0) return [];

    // Sort based on mode
    switch (this.mode) {
      case ROUTING_MODES.FAST:
        available.sort((a, b) => (a.avgLatency || 9999) - (b.avgLatency || 9999));
        break;
      case ROUTING_MODES.ACCURACY:
        available.sort((a, b) => (b.priority || 50) - (a.priority || 50));
        break;
      case ROUTING_MODES.BALANCED:
        available.sort((a, b) => {
          const scoreA = (a.successRate || 0) * 100 - (a.avgLatency || 9999) / 100 + (a.priority || 50);
          const scoreB = (b.successRate || 0) * 100 - (b.avgLatency || 9999) / 100 + (b.priority || 50);
          return scoreB - scoreA;
        });
        break;
      case ROUTING_MODES.AUTO:
      default:
        // Auto/free: prioritize by priority (lower cost providers first)
        available.sort((a, b) => (a.priority || 50) - (b.priority || 50));
        break;
    }

    // Move preferred provider to front if available
    if (this.preferredProvider) {
      const idx = available.findIndex(p => p.id === this.preferredProvider);
      if (idx > 0) {
        const [preferred] = available.splice(idx, 1);
        available.unshift(preferred);
      }
    }

    return available.map(p => ({
      provider: p,
      reason: this._getSelectionReason(p),
    }));
  }

  _getSelectionReason(provider) {
    const q = quotaManager.getStatus(provider.id);
    const reasons = [];
    if (provider.priority >= 70) reasons.push("high accuracy");
    if ((provider.avgLatency || 0) < 2000) reasons.push("fast");
    if (q && q.remaining > 0) reasons.push(`quota: ${q.remaining}/${q.limit}`);
    return reasons.join(", ") || "available";
  }

  /**
   * Execute a request across providers with auto rotation.
   * @param {Function} requestFn - Function(provider) => Promise<result>
   * @param {Object} options
   * @returns {Promise<{ result, provider, attempts }>}
   */
  async route(requestFn, options = {}) {
    const order = this.getProviderOrder();
    const startTime = Date.now();

    if (order.length === 0) {
      throw new Error("Tidak ada provider AI yang tersedia (kuota habis atau semua diblokir).");
    }

    let lastError = null;
    const attempts = [];
    let result = null;
    let usedProvider = null;

    for (let attemptIdx = 0; attemptIdx < order.length && attempts.length < this.maxTotalAttempts; attemptIdx++) {
      const { provider, reason } = order[attemptIdx];

      // Double-check quota before each attempt
      const quotaCheck = quotaManager.canProceed(provider.id);
      if (!quotaCheck.canProceed) {
        attempts.push({ provider: provider.id, result: "skipped", reason: quotaCheck.reason, latency: 0 });
        continue;
      }

      const attemptStart = Date.now();
      let success = false;
      let error = null;

      try {
        result = await requestFn(provider);
        success = true;
        usedProvider = provider;

        const latency = Date.now() - attemptStart;
        quotaManager.record(provider.id, { success: true, latency, tokensUsed: 1 });
        provider.recordMetrics({ latency, success: true });

        attempts.push({ provider: provider.id, result: "success", reason, latency });
        break;

      } catch (err) {
        error = err;
        lastError = err;
        const latency = Date.now() - attemptStart;

        quotaManager.record(provider.id, { success: false, latency, error });
        provider.recordMetrics({ latency, success: false, error });

        attempts.push({ provider: provider.id, result: "failed", reason: err.message, latency });

        // Notify callback if provider switched
        if (this.onProviderSwitch && usedProvider !== provider) {
          try { this.onProviderSwitch(provider.id, err); } catch { /* ignore */ }
        }

        // Continue to next provider
        continue;
      }
    }

    if (!result) {
      const allErrors = attempts.map(a => `${a.provider}: ${a.reason}`).join("; ");
      throw new Error(`Semua provider gagal: ${allErrors}`);
    }

    this.attemptHistory.push({
      timestamp: new Date().toISOString(),
      mode: this.mode,
      provider: usedProvider.id,
      attempts,
      totalLatency: Date.now() - startTime,
      success: true,
    });

    return { result, provider: usedProvider, attempts };
  }

  /* ---------------------------------------------------------------- */
  /* STATUS                                                             */
  /* ---------------------------------------------------------------- */

  getStatus() {
    return {
      mode: this.mode,
      providers: quotaManager.getAllStatuses(),
      global: quotaManager.getGlobalStatus(),
      recentAttempts: this.attemptHistory.slice(-10),
    };
  }

  reset() {
    this.attemptHistory = [];
    quotaManager.providers.forEach((_, id) => quotaManager.resetProvider(id));
  }
}

// Singleton instance
export const apiRouter = new ApiRouter();
export default ApiRouter;