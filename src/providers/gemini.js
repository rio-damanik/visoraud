/* ================================================================== */
/* GEMINI PROVIDER ADAPTER                                            */
/* ================================================================== */
/* Google Gemini API adapter with support for vision, text, and       */
/* video analysis. Implements quota tracking, model selection,        */
/* and error handling per Google's API specifications.                */
/* ================================================================== */

import { BaseProvider } from "./index.js";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

/* ================================================================== */
/* GEMINI PROVIDER CLASS                                               */
/* ================================================================== */

class GeminiProvider extends BaseProvider {
  constructor(config = {}) {
    super({
      id: "gemini",
      name: "Google Gemini",
      apiKey: config.apiKey || "",
      baseUrl: GEMINI_API_BASE,
      models: [
        { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", capabilities: ["vision", "text", "video"], maxTokens: 8192 },
        { id: "gemini-2.5-flash-lite", name: "Gemini 2.5 Flash Lite", capabilities: ["vision", "text"], maxTokens: 8192 },
        { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", capabilities: ["vision", "text", "video"], maxTokens: 8192 },
        { id: "gemini-2.0-flash", name: "Gemini 2.0 Flash", capabilities: ["vision", "text", "video"], maxTokens: 8192 },
        { id: "gemini-2.0-flash-lite", name: "Gemini 2.0 Flash Lite", capabilities: ["vision", "text"], maxTokens: 8192 },
        { id: "gemini-1.5-flash", name: "Gemini 1.5 Flash", capabilities: ["vision", "text", "video"], maxTokens: 8192 },
        { id: "gemini-1.5-flash-8b", name: "Gemini 1.5 Flash 8B", capabilities: ["vision", "text"], maxTokens: 8192 },
        { id: "gemini-1.5-pro", name: "Gemini 1.5 Pro", capabilities: ["vision", "text", "video"], maxTokens: 8192 },
      ],
      capabilities: {
        vision: true,
        text: true,
        video: true,
        json: true,
      },
      rateLimit: { requests: 60, window: 60000 },
      quota: { limit: 1500, used: 0, resetAt: null },
      priority: 80,
      cooldown: 0,
    });

    this.modelCache = null;
    this.modelCacheAt = 0;
    this.MODEL_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours
  }

  /**
   * Get endpoint URL for a model.
   * @param {string} model - Model ID
   * @returns {string}
   */
  getEndpoint(model) {
    return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  }

  /**
   * Fetch available models from Gemini API.
   * @returns {Promise<Array>}
   */
  async fetchModels() {
    const res = await fetch(`${this.baseUrl}/models?pageSize=200`, {
      headers: { "x-goog-api-key": this.apiKey },
    });

    if (!res.ok) {
      const err = new Error(`Failed to fetch models (HTTP ${res.status})`);
      if (res.status === 400 || res.status === 401 || res.status === 403) err.keyRejected = true;
      throw err;
    }

    const data = await res.json();
    return Array.isArray(data?.models) ? data.models : [];
  }

  /**
   * Get cached models or fetch fresh.
   * @returns {Promise<Array>}
   */
  async getModels() {
    const now = Date.now();
    if (this.modelCache && now - this.modelCacheAt < this.MODEL_CACHE_TTL) {
      return this.modelCache;
    }

    try {
      const models = await this.fetchModels();
      this.modelCache = models;
      this.modelCacheAt = now;
      return models;
    } catch {
      return this.models;
    }
  }

  /**
   * Pick best model for vision tasks.
   * @returns {Promise<string>}
   */
  async pickBestModel() {
    const models = await this.getModels();
    if (!models.length) return "gemini-1.5-flash";

    const scored = models
      .map(m => {
        const name = typeof m === "string" ? m : m?.name || "";
        const id = name.replace(/^models\//, "");
        const methods = typeof m === "string" ? null : m?.supportedGenerationMethods;
        if (methods && !methods.includes("generateContent")) return null;
        
        const n = id.toLowerCase();
        if (/\bflash\b/.test(n)) return { id, score: 30 };
        if (/flash-lite/.test(n)) return { id, score: 26 };
        if (/\bpro\b/.test(n)) return { id, score: 18 };
        return { id, score: 1 };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

    return scored.length ? scored[0].id : "gemini-1.5-flash";
  }

  /**
   * Check if provider is ready.
   * @returns {Promise<{ready: boolean, reason?: string}>}
   */
  async isReady() {
    const baseCheck = await super.isReady();
    if (!baseCheck.ready) return baseCheck;
    return { ready: true };
  }

  /**
   * Analyze image with Gemini.
   * @param {Object} params
   * @param {string} params.base64 - Base64 encoded JPEG
   * @param {string} params.prompt - Analysis prompt
   * @param {Object} params.options - Additional options
   * @returns {Promise<Object>}
   */
  async analyzeImage({ base64, prompt, options = {} }) {
    const start = Date.now();
    const model = options.model || await this.pickBestModel();

    const body = {
      contents: [{
        role: "user",
        parts: [
          { text: prompt },
          { inline_data: { mime_type: "image/jpeg", data: base64 } }
        ]
      }],
      generationConfig: {
        temperature: options.temperature || 0.2,
        maxOutputTokens: options.maxTokens || 1024,
      }
    };

    let res;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60000);
      
      res = await fetch(this.getEndpoint(model), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify(body),
      });

      clearTimeout(timeout);
      
      const payload = await res.json().catch(() => null);
      this.updateQuotaFromHeaders(res.headers);

      if (!res.ok) {
        const error = new Error(payload?.error?.message || `HTTP ${res.status}`);
        error.status = res.status;
        error.payload = payload;
        this.recordMetrics({ latency: Date.now() - start, success: false, error });
        throw error;
      }

      const blockReason = payload?.promptFeedback?.blockReason;
      const text = this.extractText(payload);

      if (!text) {
        if (blockReason) {
          throw new Error(`Content blocked by safety filter: ${blockReason}`);
        }
        throw new Error("No text returned from Gemini");
      }

      this.recordMetrics({ latency: Date.now() - start, success: true });
      return this.normalizeResponse(text, model, Date.now() - start);

    } catch (err) {
      if (err.name === "AbortError") {
        throw new Error("Request timeout (60s)");
      }
      this.recordMetrics({ latency: Date.now() - start, success: false, error: err });
      throw err;
    }
  }

  /**
   * Extract text from Gemini response.
   * @param {Object} payload - Response payload
   * @returns {string}
   */
  extractText(payload) {
    if (!payload) return "";
    if (typeof payload === "string") return payload;
    
    const texts = [];
    for (const c of payload.candidates || []) {
      for (const p of c?.content?.parts || []) {
        if (typeof p?.text === "string" && p.text.trim()) {
          texts.push(p.text.trim());
        }
      }
    }
    return texts.join("\n\n") || payload.output_text || payload.text || "";
  }

  /**
   * Normalize Gemini response to standard format.
   * @param {string} text - Raw response text
   * @param {string} model - Model used
   * @param {number} latency - Request latency in ms
   * @returns {Object}
   */
  normalizeResponse(text, model, latency) {
    const isViolation = this.detectViolation(text);
    return {
      provider: "gemini",
      model,
      text,
      violation: isViolation,
      latency,
      timestamp: new Date().toISOString(),
      rawText: text,
    };
  }

  /**
   * Detect violation from response text.
   * @param {string} text - Response text
   * @returns {boolean}
   */
  detectViolation(text) {
    const t = (text || "").toUpperCase();
    if (/TERINDIKASI\s+PELANGGARAN/.test(t)) return true;
    if (/STATUS\s*:?[\s*]*AMAN/.test(t) || /^\W*AMAN\b/.test(t.trim())) return false;
    return /PELANGGARAN/.test(t) && !/TIDAK\s+ADA\s+PELANGGARAN/.test(t);
  }

  /**
   * Update quota from response headers.
   * @param {Headers} headers - Response headers
   */
  updateQuotaFromHeaders(headers) {
    // Gemini doesn't provide quota headers in standard responses
  }

  /**
   * Analyze text content.
   * @param {Object} params
   * @param {string} params.text - Text to analyze
   * @param {Object} params.options - Additional options
   * @returns {Promise<Object>}
   */
  async analyzeText({ text, options = {} }) {
    const prompt = `Analyze this text for content moderation violations. Check for: sexual content, violence, hate speech, harassment, illegal activities, PII, spam, scams, and child safety issues. Respond with: Status (AMAN/TERINDIKASI PELANGGARAN), Findings, Brief Reasoning.`;
    
    const body = {
      contents: [{
        role: "user",
        parts: [{ text: `${prompt}\n\nText to analyze:\n${text}` }]
      }],
      generationConfig: { temperature: 0.1, maxOutputTokens: 1024 }
    };

    const start = Date.now();
    const model = "gemini-1.5-flash";

    try {
      const res = await fetch(this.getEndpoint(model), {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify(body),
      });

      const payload = await res.json().catch(() => null);
      
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      
      const text = this.extractText(payload);
      return this.normalizeResponse(text, model, Date.now() - start);
    } catch (err) {
      throw new Error(`Text analysis failed: ${err.message}`);
    }
  }
}

export default GeminiProvider;