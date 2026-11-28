/* ================================================================== */
/* CLOUDFLARE WORKERS AI PROVIDER ADAPTER                             */
/* ================================================================== */
/* Cloudflare Workers AI adapter with Llama models.                   */
/* ================================================================== */

import { BaseProvider } from "./index.js";

class CloudflareProvider extends BaseProvider {
  constructor(config = {}) {
    super({
      id: "cloudflare",
      name: "Cloudflare Workers AI",
      apiKey: config.apiKey || "",
      baseUrl: config.accountId ? `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/ai/run/` : "",
      models: [
        { id: "@cf/meta/llama-3.1-8b-instruct", name: "Llama 3.1 8B", capabilities: ["text"], maxTokens: 2048 },
        { id: "@cf/meta/llama-3.2-3b-instruct", name: "Llama 3.2 3B", capabilities: ["vision", "text"], maxTokens: 2048 },
        { id: "@cf/meta/llama-3.2-11b-vision-instruct", name: "Llama 3.2 11B Vision", capabilities: ["vision", "text"], maxTokens: 2048 },
        { id: "@cf/meta/llama-4-scout-17b-16e-instruct", name: "Llama 4 Scout", capabilities: ["vision", "text"], maxTokens: 4096 },
      ],
      capabilities: { vision: true, text: true, video: false, json: true },
      rateLimit: { requests: 1000, window: 86400000 },
      quota: { limit: 100000, used: 0, resetAt: null },
      priority: 50,
      cooldown: 0,
    });

    this.accountId = config.accountId || "";
  }

  getEndpoint(model) {
    return `${this.baseUrl}${model}`;
  }

  async isReady() {
    const baseCheck = await super.isReady();
    if (!baseCheck.ready) return baseCheck;
    if (!this.accountId) return { ready: false, reason: "No Cloudflare Account ID configured" };
    return { ready: true };
  }

  async analyzeImage({ base64, prompt, options = {} }) {
    const start = Date.now();
    const model = options.model || "@cf/meta/llama-3.2-11b-vision-instruct";

    const body = {
      prompt,
      image: `data:image/jpeg;base64,${base64}`,
      raw: false,
      max_tokens: options.maxTokens || 1024,
    };

    try {
      const res = await fetch(this.getEndpoint(model), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      });

      const payload = await res.json().catch(() => null);

      if (!res.ok) {
        const error = new Error(payload?.error?.message || `HTTP ${res.status}`);
        error.status = res.status;
        this.recordMetrics({ latency: Date.now() - start, success: false, error });
        throw error;
      }

      const text = payload?.result?.description || payload?.result?.response || JSON.stringify(payload?.result || {});
      if (!text) throw new Error("No text returned from Cloudflare");

      this.recordMetrics({ latency: Date.now() - start, success: true });
      return this.normalizeResponse(text, model, Date.now() - start);

    } catch (err) {
      if (err.name === "TimeoutError") throw new Error("Request timeout (60s)");
      this.recordMetrics({ latency: Date.now() - start, success: false, error: err });
      throw err;
    }
  }

  normalizeResponse(text, model, latency) {
    const isViolation = this.detectViolation(text);
    return {
      provider: "cloudflare",
      model,
      text,
      violation: isViolation,
      latency,
      timestamp: new Date().toISOString(),
      rawText: text,
    };
  }

  detectViolation(text) {
    const t = (text || "").toUpperCase();
    if (/TERINDIKASI\s+PELANGGARAN/.test(t)) return true;
    if (/STATUS\s*:?[\s*]*AMAN/.test(t) || /^\W*AMAN\b/.test(t.trim())) return false;
    return /PELANGGARAN/.test(t) && !/TIDAK\s+ADA\s+PELANGGARAN/.test(t);
  }

  async analyzeText({ text, options = {} }) {
    const model = options.model || "@cf/meta/llama-3.1-8b-instruct";
    const body = {
      prompt: `Analyze this text for content moderation violations. Respond with: Status (AMAN/TERINDIKASI PELANGGARAN), Findings, Brief Reasoning.\n\n${text}`,
      max_tokens: 1024,
    };

    const start = Date.now();
    const res = await fetch(this.getEndpoint(model), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${this.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });

    const payload = await res.json().catch(() => null);
    if (!res.ok) throw new Error(payload?.error?.message || `HTTP ${res.status}`);

    const result = payload?.result?.response || "";
    return this.normalizeResponse(result, model, Date.now() - start);
  }
}

export default CloudflareProvider;