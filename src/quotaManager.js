/* ================================================================== */
/* QUOTA MANAGER                                                      */
/* ================================================================== */
/* Manages per-provider quota usage, rotation cooldowns, and          */
/* persistence across sessions. Runs in the browser only —            */
/* never exposes API keys.                                            */
/* ================================================================== */

const STORAGE_KEY = "visor-ai.provider-quota";

export class QuotaManager {
  constructor(ttlMs = 24 * 60 * 60 * 1000) {
    this.ttlMs = ttlMs;
    this.providers = new Map();
    this.globalDailyLimit = 5000;
    this.globalDailyUsed = 0;
    this.globalDailyResetAt = null;
    this.sessionStart = Date.now();

    this._load();
  }

  /* ---------------------------------------------------------------- */
  /* PROVIDER REGISTRATION                                             */
  /* ---------------------------------------------------------------- */

  register(providerId, config = {}) {
    const entry = {
      id: providerId,
      limit: config.limit || 1000,
      used: config.used || 0,
      resetAt: config.resetAt || null,
      lastRequestAt: 0,
      cooldownMs: config.cooldownMs || 0,
      errorCount: 0,
      successCount: 0,
      totalLatency: 0,
      requestCount: 0,
      isEnabled: config.isEnabled !== false,
      isBlocked: false,
      blockUntil: 0,
    };
    this.providers.set(providerId, entry);
    this._save();
    return entry;
  }

  /* ---------------------------------------------------------------- */
  /* QUOTA CHECKS                                                      */
  /* ---------------------------------------------------------------- */

  /**
   * Check if a provider can make a request now.
   * @param {string} providerId
   * @returns {Object} { canProceed: boolean, reason?: string, retryAfter?: number }
   */
  canProceed(providerId) {
    const entry = this.providers.get(providerId);
    if (!entry) return { canProceed: false, reason: "Provider not registered" };

    const now = Date.now();

    if (!entry.isEnabled) return { canProceed: false, reason: "Provider disabled" };

    if (entry.isBlocked && now < entry.blockUntil) {
      return { canProceed: false, reason: "Provider blocked", retryAfter: Math.ceil((entry.blockUntil - now) / 1000) };
    }

    if (entry.cooldownMs > 0 && now - entry.lastRequestAt < entry.cooldownMs) {
      return { canProceed: false, reason: "Cooldown active", retryAfter: Math.ceil((entry.cooldownMs - (now - entry.lastRequestAt)) / 1000) };
    }

    // Check daily quota
    this._maybeResetDaily(entry);
    if (entry.limit > 0 && entry.used >= entry.limit) {
      if (entry.resetAt && now < entry.resetAt) {
        return { canProceed: false, reason: "Daily quota exhausted", retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
      }
    }

    // Check global daily limit
    this._maybeResetGlobalDaily();
    if (this.globalDailyLimit > 0 && this.globalDailyUsed >= this.globalDailyLimit) {
      if (this.globalDailyResetAt && now < this.globalDailyResetAt) {
        return { canProceed: false, reason: "Global daily quota exhausted", retryAfter: Math.ceil((this.globalDailyResetAt - now) / 1000) };
      }
    }

    return { canProceed: true };
  }

  /* ---------------------------------------------------------------- */
  /* RECORD REQUEST                                                    */
  /* ---------------------------------------------------------------- */

  /**
   * Record a completed request for quota tracking.
   * @param {string} providerId
   * @param {Object} metrics { success, latency, tokensUsed, error }
   */
  record(providerId, metrics = {}) {
    const entry = this.providers.get(providerId);
    if (!entry) return;

    const now = Date.now();
    entry.lastRequestAt = now;
    entry.requestCount++;

    if (metrics.success) {
      entry.successCount++;
      entry.errorCount = 0;
      entry.isBlocked = false;
      entry.blockUntil = 0;
    } else {
      entry.errorCount++;
      if (entry.errorCount >= 5) {
        entry.isBlocked = true;
        entry.blockUntil = now + 60000; // Block for 1 minute
      }
    }

    if (metrics.latency !== undefined) {
      entry.totalLatency += metrics.latency;
    }

    // Update quota usage
    if (metrics.tokensUsed > 0) {
      entry.used += metrics.tokensUsed;
    } else {
      entry.used += 1; // Count as 1 request unit
    }

    // Update global daily usage
    this.globalDailyUsed++;

    this._save();
  }

  /* ---------------------------------------------------------------- */
  /* STATUS & METRICS                                                  */
  /* ---------------------------------------------------------------- */

  getStatus(providerId) {
    const entry = this.providers.get(providerId);
    if (!entry) return null;

    const now = Date.now();
    this._maybeResetDaily(entry);

    return {
      id: entry.id,
      limit: entry.limit,
      used: entry.used,
      remaining: Math.max(0, entry.limit - entry.used),
      resetAt: entry.resetAt,
      lastRequestAt: entry.lastRequestAt,
      cooldownMs: entry.cooldownMs,
      isEnabled: entry.isEnabled,
      isBlocked: entry.isBlocked,
      blockUntil: entry.blockUntil,
      errorCount: entry.errorCount,
      successCount: entry.successCount,
      requestCount: entry.requestCount,
      avgLatency: entry.requestCount > 0 ? entry.totalLatency / entry.requestCount : 0,
      successRate: entry.requestCount > 0 ? entry.successCount / entry.requestCount : 0,
    };
  }

  getAllStatuses() {
    return Array.from(this.providers.entries()).map(([id]) => this.getStatus(id));
  }

  getGlobalStatus() {
    this._maybeResetGlobalDaily();
    return {
      limit: this.globalDailyLimit,
      used: this.globalDailyUsed,
      remaining: Math.max(0, this.globalDailyLimit - this.globalDailyUsed),
      resetAt: this.globalDailyResetAt,
    };
  }

  /* ---------------------------------------------------------------- */
  /* CONFIGURATION                                                     */
  /* ---------------------------------------------------------------- */

  setLimit(providerId, limit) {
    const entry = this.providers.get(providerId);
    if (entry) {
      entry.limit = limit;
      this._save();
    }
  }

  setCooldown(providerId, ms) {
    const entry = this.providers.get(providerId);
    if (entry) {
      entry.cooldownMs = ms;
      this._save();
    }
  }

  enableProvider(providerId, enabled = true) {
    const entry = this.providers.get(providerId);
    if (entry) {
      entry.isEnabled = enabled;
      this._save();
    }
  }

  unblockProvider(providerId) {
    const entry = this.providers.get(providerId);
    if (entry) {
      entry.isBlocked = false;
      entry.blockUntil = 0;
      entry.errorCount = 0;
      this._save();
    }
  }

  resetProvider(providerId) {
    const entry = this.providers.get(providerId);
    if (entry) {
      entry.used = 0;
      entry.resetAt = null;
      entry.errorCount = 0;
      entry.isBlocked = false;
      entry.blockUntil = 0;
      this._save();
    }
  }

  /* ---------------------------------------------------------------- */
  /* INTERNAL                                                          */
  /* ---------------------------------------------------------------- */

  _maybeResetDaily(entry) {
    const now = Date.now();
    if (!entry.resetAt || now >= entry.resetAt) {
      const tomorrow = new Date(now);
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(0, 0, 0, 0);
      entry.resetAt = tomorrow.getTime();
      entry.used = 0;
    }
  }

  _maybeResetGlobalDaily() {
    const now = Date.now();
    if (!this.globalDailyResetAt || now >= this.globalDailyResetAt) {
      const tomorrow = new Date(now);
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(0, 0, 0, 0);
      this.globalDailyResetAt = tomorrow.getTime();
      this.globalDailyUsed = 0;
    }
  }

  _load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data.providers && typeof data.providers === "object") {
        for (const [id, entry] of Object.entries(data.providers)) {
          this.providers.set(id, entry);
        }
      }
      if (data.globalDailyUsed !== undefined) {
        this.globalDailyUsed = data.globalDailyUsed;
      }
      if (data.globalDailyResetAt !== undefined) {
        this.globalDailyResetAt = data.globalDailyResetAt;
      }
    } catch {
      /* ignore */
    }
  }

  _save() {
    try {
      const data = {
        providers: Object.fromEntries(this.providers),
        globalDailyUsed: this.globalDailyUsed,
        globalDailyResetAt: this.globalDailyResetAt,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* ignore */
    }
  }
}

// Singleton instance
export const quotaManager = new QuotaManager();
export default QuotaManager;