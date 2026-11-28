/* ================================================================== */
/* OPENROUTER PROVIDER ADAPTER                                        */
/* ================================================================== */
/* OpenRouter API adapter with multiple model providers.              */
/* ================================================================== */

import { BaseProvider } from "./index.js";

class OpenRouterProvider extends BaseProvider {
  constructor(config = {}) {
    super({
      id: "openrouter",
      name: "OpenRouter",
      apiKey: config.apiKey || "",
      baseUrl: "https://openrouter.ai/api/v1",
      models: [
        { id: "google/gemini-2.5-flash-preview", name: "Gemini 2.5 Flash", capabilities: ["vision", "text"], maxTokens: 8192 },
        { id: "meta-llama/llama-4-maverick", name: "Llama 4 Maverick", capabilities: ["vision", "text"], maxTokens: 4096 },
        { id: "meta-llama/llama-3.3-70b-instruct", name: "Llama 3.3 70B", capabilities: ["text"], maxTokens: 8192 },
        { id: "nvidia/nemotron-nano-9b-v2", name: "Nemotron Nano 9B", capabilities: ["vision", "text"], maxTokens: 4096 },
        { id: "deepseek/deepseek-chat-v3-0324", name: "DeepSeek Chat", capabilities: ["text"], maxTokens: 8192 },
      ],
      capabilities: { vision: true, text: true, video: false, json: true },
      rateLimit: { requests: 60, window: 60000 },
      quota: { limit: 10000, used: 0, resetAt: null },
      priority: 55,
      cooldown: 0,
    });

    this.siteUrl = config.siteUrl || "https://visor.ai";
    this.siteName = config.siteName || "Visor AI";
  }

  getEndpoint() {
    return `${this.baseUrl}/chat/completions`;
  }

  async isReady() {
    const baseCheck = await super.isReady();
    if (!baseCheck.ready) return baseCheck;
    return { ready: true };
  }

  async analyzeImage({ base64, prompt, options = {} }) {
    const start = Date.now();
    const model = options.model || "google/gemini-2.5-flash-preview";

    const body = {
      model,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: `data:image/jpeg;base64,${base64}` } }
        ]
      }],
      temperature: options.temperature || 0.2,
      max_tokens: options.maxTokens || 1024,
    };

    try {
      const res = await fetch(this.getEndpoint(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${this.apiKey}`,
          "HTTP-Referer": this.siteUrl,
          "X-Title": this.siteName,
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

      const text = payload?.choices?.[0]?.message?.content || "";
      if (!text) throw new Error("No text returned from OpenRouter");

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
      provider: "openrouter",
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
    const model = options.model || "meta-llama/llama-3.3-70b-instruct";
    const body = {
      model,
      messages: [{
        role: "user",
        content: `Analyze this text for content moderation violations. Respond with: Status (AMAN/TERINDIKASI PELANGGARAN), Findings, Brief Reasoning.\n\n${text}`
      }],
      temperature: 0.1,
      max_tokens: 1024,
    };

    const start = Date.now();
    const res = await fetch(this.getEndpoint(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${this.apiKey}`, "HTTP-Referer": this.siteUrl, "X-Title": this.siteName },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });

    const payload = await res.json().catch(() => null);
    if (!res.ok) throw new Error(payload?.error?.message || `HTTP ${res.status}`);

    const result = payload?.choices?.[0]?.message?.content || "";
    return this.normalizeResponse(result, model, Date.now() - start);
  }
}

export default OpenRouterProvider;