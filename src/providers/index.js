/* ================================================================== */
/* PROVIDER REGISTRY & BASE ADAPTER                                   */
/* ================================================================== */
/* Base interface for all AI providers. Each provider must implement  */
/* the required methods. Providers are registered in the registry.    */
/* ================================================================== */

/* ================================================================== */
/* BASE PROVIDER CLASS                                                 */
/* ================================================================== */

class BaseProvider {
  constructor(config = {}) {
    this.id = config.id;
    this.name = config.name;
    this.apiKey = config.apiKey || "";
    this.baseUrl = config.baseUrl || "";
    this.models = config.models || [];
    this.capabilities = config.capabilities || {
      vision: true,
      text: true,
      video: false,
      json: true,
    };
    this.rateLimit = config.rateLimit || { requests: 60, window: 60000 };
    this.quota = config.quota || { limit: 1000, used: 0, resetAt: null };
    this.priority = config.priority || 50;
    this.cooldown = config.cooldown || 0;
    this.lastError = null;
    this.lastRequestAt = 0;
    this.errorCount = 0;
    this.successCount = 0;
    this.totalLatency = 0;
    this.requestCount = 0;
    this.isHealthy = true;
    this.lastHealthCheck = Date.now();
  }

  /**
   * Validate if provider is ready for requests.
   * @returns {Promise<{ready: boolean, reason?: string}>}
   */
  async isReady() {
    if (!this.apiKey) return { ready: false, reason: "No API key configured" };
    if (!this.isHealthy) return { ready: false, reason: "Provider marked unhealthy" };
    if (this.cooldown > 0 && Date.now() - this.lastRequestAt < this.cooldown) {
      return { ready: false, reason: `Cooldown active (${Math.ceil((this.cooldown - (Date.now() - this.lastRequestAt)) / 1000)}s)` };
    }
    if (this.quota.limit > 0 && this.quota.used >= this.quota.quota) {
      if (this.quota.resetAt && Date.now() < this.quota.resetAt) {
        return { ready: false, reason: "Quota exhausted" };
      }
      if (this.quota.resetAt && Date.now() >= this.quota.resetAt) {
        this.quota.used = 0;
        this.quota.resetAt = null;
      }
    }
    return { ready: true };
  }

  /**
   * Analyze an image with the provider.
   * @param {Object} params
   * @param {string} params.base64 - Base64 encoded image
   * @param {string} params.prompt - Analysis prompt
   * @param {Object} params.options - Additional options
   * @returns {Promise<Object>} Standardized response
   */
  async analyzeImage({ base64, prompt, options = {} }) {
    throw new Error("analyzeImage not implemented");
  }

  /**
   * Analyze video frames with the provider.
   * @param {Object} params
   * @param {string[]} params.frames - Array of base64 encoded frames
   * @param {string} params.prompt - Analysis prompt
   * @param {Object} params.options - Additional options
   * @returns {Promise<Object>} Standardized response
   */
  async analyzeVideo({ frames, prompt, options = {} }) {
    throw new Error("analyzeVideo not implemented");
  }

  /**
   * Analyze text content for moderation.
   * @param {Object} params
   * @param {string} params.text - Text to analyze
   * @param {Object} params.options - Additional options
   * @returns {Promise<Object>} Standardized response
   */
  async analyzeText({ text, options = {} }) {
    throw new Error("analyzeText not implemented");
  }

  /**
   * Get available models for this provider.
   * @returns {Promise<Array<{id: string, name: string, capabilities: string[]}>>}
   */
  async getModels() {
    return this.models.map(m => ({
      id: m.id,
      name: m.name,
      capabilities: m.capabilities || ["vision", "text"],
    }));
  }

  /**
   * Record request metrics.
   * @param {Object} metrics
   * @param {number} metrics.latency - Request latency in ms
   * @param {boolean} metrics.success - Whether request succeeded
   * @param {number} metrics.tokensUsed - Tokens used
   * @param {Error} [metrics.error] - Error if failed
   */
  recordMetrics({ latency, success, tokensUsed = 0, error = null }) {
    this.lastRequestAt = Date.now();
    this.requestCount++;
    this.totalLatency += latency;

    if (success) {
      this.successCount++;
      this.errorCount = 0;
      this.isHealthy = true;
    } else {
      this.errorCount++;
      this.lastError = error;
      if (this.errorCount >= 5) {
        this.isHealthy = false;
        this.cooldown = 60000;
      }
    }

    if (tokensUsed > 0 && this.quota.limit > 0) {
      this.quota.used += tokensUsed;
    }
  }

  /**
   * Get provider status for UI display.
   * @returns {Object}
   */
  getStatus() {
    return {
      id: this.id,
      name: this.name,
      isHealthy: this.isHealthy,
      priority: this.priority,
      cooldown: this.cooldown,
      lastError: this.lastError,
      successRate: this.requestCount > 0 ? this.successCount / this.requestCount : 0,
      avgLatency: this.requestCount > 0 ? this.totalLatency / this.requestCount : 0,
      quota: this.quota,
      capabilities: this.capabilities,
      models: this.models.length,
    };
  }

  updateQuotaFromHeaders(headers) {
    // Override in subclasses to parse provider-specific headers
  }

  reset() {
    this.isHealthy = true;
    this.cooldown = 0;
    this.lastError = null;
    this.errorCount = 0;
  }
}

/* ================================================================== */
/* PROVIDER REGISTRY                                                   */
/* ================================================================== */

const providers = new Map();

export function registerProvider(provider) {
  if (!(provider instanceof BaseProvider)) {
    throw new Error("Provider must extend BaseProvider");
  }
  providers.set(provider.id, provider);
}

export function getProvider(id) {
  return providers.get(id);
}

export function getAllProviders() {
  return Array.from(providers.values());
}

export function getHealthyProviders() {
  return Array.from(providers.values()).filter(p => p.isHealthy);
}

export function unregisterProvider(id) {
  providers.delete(id);
}

export function getBestProvider({ mode = "free", requiredCapabilities = ["vision"], preferredProvider = null } = {}) {
  let candidates = getHealthyProviders().filter(p =>
    requiredCapabilities.every(c => p.capabilities[c])
  );

  if (preferredProvider) {
    const preferred = getProvider(preferredProvider);
    if (preferred && candidates.includes(preferred)) {
      return preferred;
    }
  }

  if (candidates.length === 0) return null;

  switch (mode) {
    case "free":
      candidates.sort((a, b) => (a.priority || 50) - (b.priority || 50));
      break;
    case "fast":
      candidates.sort((a, b) => (a.avgLatency || 9999) - (b.avgLatency || 9999));
      break;
    case "accuracy":
      candidates.sort((a, b) => (b.priority || 50) - (a.priority || 50));
      break;
    case "balanced":
    default:
      candidates.sort((a, b) => {
        const scoreA = (a.successRate || 0) * 100 - (a.avgLatency || 9999) / 100 + (a.priority || 50);
        const scoreB = (b.successRate || 0) * 100 - (b.avgLatency || 9999) / 100 + (b.priority || 50);
        return scoreB - scoreA;
      });
      break;
  }

  return candidates[0] || null;
}

export { BaseProvider };