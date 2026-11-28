/* ================================================================== */
/* HUGGING FACE INFERENCE PROVIDERS ADAPTER                           */
/* ================================================================== */
/* Hugging Face Inference API adapter with multiple providers.        */
/* ================================================================== */

import { BaseProvider } from "./index.js";

class HuggingFaceProvider extends BaseProvider {
  constructor(config = {}) {
    super({
      id: "huggingface",
      name: "Hugging Face",
      apiKey: config.apiKey || "",
      baseUrl: "https://api-inference.huggingface.co/models",
      models: [
        { id: "meta-llama/Llama-3.2-11B-Vision-Instruct", name: "Llama 3.2 11B Vision", capabilities: ["vision", "text"], maxTokens: 4096 },
        { id: "meta-llama/Llama-3.1-8B-Instruct", name: "Llama 3.1 8B", capabilities: ["text"], maxTokens: 8192 },
        { id: "google/gemma-3-12b-it", name: "Gemma 3 12B", capabilities: ["text"], maxTokens: 8192 },
      ],
      capabilities: { vision: true, text: true, video: false, json: true },
      rateLimit: { requests: 60, window: 60000 },
      quota: { limit: 10000, used: 0, resetAt: null },
      priority: 40,
      cooldown: 0,
    });
  }

  getEndpoint(model) {
    return `${this.baseUrl}/${encodeURIComponent(model)}`;
  }

  async isReady() {
    const baseCheck = await super.isReady();
    if (!baseCheck.ready) return baseCheck;
    return { ready: true };
  }

  async analyzeImage({ base64, prompt, options = {} }) {
    const start = Date.now();
    const model = options.model || "meta-llama/Llama-3.2-11B-Vision-Instruct";

    try {
      const res = await fetch(this.getEndpoint(model), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          inputs: prompt,
          parameters: {
            temperature: options.temperature || 0.2,
            max_new_tokens: options.maxTokens || 1024,
            return_full_text: false,
          },
          options: { wait_for_model: true },
        }),
        signal: AbortSignal.timeout(60000),
      });

      const payload = await res.json().catch(() => null);

      if (!res.ok) {
        const error = new Error(payload?.error || `HTTP ${res.status}`);
        error.status = res.status;
        this.recordMetrics({ latency: Date.now() - start, success: false, error });
        throw error;
      }

      const text = Array.isArray(payload) ? payload[0]?.generated_text || payload[0]?.answer || "" : payload?.generated_text || payload?.answer || JSON.stringify(payload);
      if (!text) throw new Error("No text returned from Hugging Face");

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
      provider: "huggingface",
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
    const model = options.model || "meta-llama/Llama-3.1-8B-Instruct";
    const start = Date.now();

    try {
      const res = await fetch(this.getEndpoint(model), {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          inputs: `Analyze this text for content moderation violations. Respond with: Status (AMAN/TERINDIKASI PELANGGARAN), Findings, Brief Reasoning.\n\n${text}`,
          parameters: { temperature: 0.1, max_new_tokens: 1024, return_full_text: false },
          options: { wait_for_model: true },
        }),
        signal: AbortSignal.timeout(60000),
      });

      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error(payload?.error || `HTTP ${res.status}`);

      const result = Array.isArray(payload) ? payload[0]?.generated_text || payload[0]?.answer || "" : payload?.generated_text || payload?.answer || "";
      return this.normalizeResponse(result, model, Date.now() - start);
    } catch (err) {
      throw new Error(`Text analysis failed: ${err.message}`);
    }
  }
}

export default HuggingFaceProvider;