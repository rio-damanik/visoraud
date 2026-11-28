/* ================================================================== */
/* GROQ PROVIDER ADAPTER                                              */
/* ================================================================== */
/* Groq API adapter with Llama models for fast text/vision analysis.  */
/* ================================================================== */

import { BaseProvider } from "./index.js";

class GroqProvider extends BaseProvider {
  constructor(config = {}) {
    super({
      id: "groq",
      name: "Groq",
      apiKey: config.apiKey || "",
      baseUrl: "https://api.groq.com/openai/v1",
      models: [
        { id: "llama-4-maverick-17b-128e-instruct", name: "Llama 4 Maverick", capabilities: ["vision", "text"], maxTokens: 4096 },
        { id: "llama-4-scout-17b-16e-instruct", name: "Llama 4 Scout", capabilities: ["vision", "text"], maxTokens: 4096 },
        { id: "llama-3.3-70b-versatile", name: "Llama 3.3 70B", capabilities: ["text"], maxTokens: 8192 },
        { id: "llama-3.1-8b-instant", name: "Llama 3.1 8B Instant", capabilities: ["text"], maxTokens: 8192 },
        { id: "llama-guard-3-8b", name: "Llama Guard 3 8B", capabilities: ["text"], maxTokens: 4096 },
      ],
      capabilities: { vision: true, text: true, video: false, json: true },
      rateLimit: { requests: 30, window: 60000 },
      quota: { limit: 10000, used: 0, resetAt: null },
      priority: 60,
      cooldown: 0,
    });
  }

  getEndpoint(model) {
    return `${this.baseUrl}/chat/completions`;
  }

  async isReady() {
    const baseCheck = await super.isReady();
    if (!baseCheck.ready) return baseCheck;
    return { ready: true };
  }

  async analyzeImage({ base64, prompt, options = {} }) {
    const start = Date.now();
    const model = options.model || "llama-4-maverick-17b-128e-instruct";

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

      const text = payload?.choices?.[0]?.message?.content || "";
      if (!text) throw new Error("No text returned from Groq");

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
      provider: "groq",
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
    const body = {
      model: options.model || "llama-3.3-70b-versatile",
      messages: [{
        role: "user",
        content: `Analyze this text for content moderation violations. Respond with: Status (AMAN/TERINDIKASI PELANGGARAN), Findings, Brief Reasoning.\n\n${text}`
      }],
      temperature: 0.1,
      max_tokens: 1024,
    };

    const start = Date.now();
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${this.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });

    const payload = await res.json().catch(() => null);
    if (!res.ok) throw new Error(payload?.error?.message || `HTTP ${res.status}`);

    const result = payload?.choices?.[0]?.message?.content || "";
    return this.normalizeResponse(result, body.model, Date.now() - start);
  }
}

export default GroqProvider;