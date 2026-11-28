/* ================================================================== */
/* SAMBANOVA CLOUD PROVIDER ADAPTER                                   */
/* ================================================================== */
/* SambaNova Cloud API adapter with Llama models.                     */
/* ================================================================== */

import { BaseProvider } from "./index.js";

class SambaNovaProvider extends BaseProvider {
  constructor(config = {}) {
    super({
      id: "sambanova",
      name: "SambaNova Cloud",
      apiKey: config.apiKey || "",
      baseUrl: "https://api.sambanova.ai/v1",
      models: [
        { id: "Llama-4-Maverick-17B-128E-Instruct", name: "Llama 4 Maverick", capabilities: ["vision", "text"], maxTokens: 4096 },
        { id: "Llama-4-Scout-17B-16E-Instruct", name: "Llama 4 Scout", capabilities: ["vision", "text"], maxTokens: 4096 },
        { id: "Meta-Llama-3.1-8B-Instruct", name: "Llama 3.1 8B", capabilities: ["text"], maxTokens: 8192 },
        { id: "Meta-Llama-3.3-70B-Instruct", name: "Llama 3.3 70B", capabilities: ["text"], maxTokens: 8192 },
      ],
      capabilities: { vision: true, text: true, video: false, json: true },
      rateLimit: { requests: 60, window: 60000 },
      quota: { limit: 10000, used: 0, resetAt: null },
      priority: 45,
      cooldown: 0,
    });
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
    const model = options.model || "Llama-4-Maverick-17B-128E-Instruct";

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
      if (!text) throw new Error("No text returned from SambaNova");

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
      provider: "sambanova",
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
    const model = options.model || "Meta-Llama-3.3-70B-Instruct";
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
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${this.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });

    const payload = await res.json().catch(() => null);
    if (!res.ok) throw new Error(payload?.error?.message || `HTTP ${res.status}`);

    const result = payload?.choices?.[0]?.message?.content || "";
    return this.normalizeResponse(result, model, Date.now() - start);
  }
}

export default SambaNovaProvider;