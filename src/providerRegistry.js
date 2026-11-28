/* ================================================================== */
/* PROVIDER REGISTRATION                                              */
/* ================================================================== */
/* Register all AI providers with their default configurations.       */
/* API keys are injected at runtime from App.jsx state (never stored  */
/* in source code).                                                   */
/* ================================================================== */

import { registerProvider, unregisterProvider } from "./providers/index.js";
import GeminiProvider from "./providers/gemini.js";
import GroqProvider from "./providers/groq.js";
import CloudflareProvider from "./providers/cloudflare.js";
import OpenRouterProvider from "./providers/openrouter.js";
import NvidiaProvider from "./providers/nvidia.js";
import SambaNovaProvider from "./providers/sambanova.js";
import HuggingFaceProvider from "./providers/huggingface.js";

/* ================================================================== */
/* REGISTER ALL PROVIDERS                                             */
/* ================================================================== */

export function registerAllProviders(apiKeys = {}) {
  // Clear existing registrations first
  ["gemini", "groq", "cloudflare", "openrouter", "nvidia", "sambanova", "huggingface"].forEach(id => {
    unregisterProvider(id);
  });

  // Gemini
  if (apiKeys.gemini) {
    registerProvider(new GeminiProvider({ apiKey: apiKeys.gemini }));
  }

  // Groq
  if (apiKeys.groq) {
    registerProvider(new GroqProvider({ apiKey: apiKeys.groq }));
  }

  // Cloudflare Workers AI
  if (apiKeys.cloudflare && apiKeys.cloudflareAccountId) {
    registerProvider(new CloudflareProvider({
      apiKey: apiKeys.cloudflare,
      accountId: apiKeys.cloudflareAccountId,
    }));
  }

  // OpenRouter
  if (apiKeys.openrouter) {
    registerProvider(new OpenRouterProvider({ apiKey: apiKeys.openrouter }));
  }

  // NVIDIA NIM
  if (apiKeys.nvidia) {
    registerProvider(new NvidiaProvider({ apiKey: apiKeys.nvidia }));
  }

  // SambaNova Cloud
  if (apiKeys.sambanova) {
    registerProvider(new SambaNovaProvider({ apiKey: apiKeys.sambanova }));
  }

  // Hugging Face
  if (apiKeys.huggingface) {
    registerProvider(new HuggingFaceProvider({ apiKey: apiKeys.huggingface }));
  }
}

/**
 * Get available provider IDs with their status.
 * @returns {Array<{id: string, name: string}>}
 */
export function getAvailableProviderIds() {
  return [
    { id: "gemini", name: "Google Gemini" },
    { id: "groq", name: "Groq" },
    { id: "cloudflare", name: "Cloudflare Workers AI" },
    { id: "openrouter", name: "OpenRouter" },
    { id: "nvidia", name: "NVIDIA NIM" },
    { id: "sambanova", name: "SambaNova Cloud" },
    { id: "huggingface", name: "Hugging Face" },
  ];
}

/**
 * Clear all registered providers (for testing or re-registration).
 */
export function clearProviders() {
  ["gemini", "groq", "cloudflare", "openrouter", "nvidia", "sambanova", "huggingface"].forEach(id => {
    unregisterProvider(id);
  });
}

export default { registerAllProviders, getAvailableProviderIds, clearProviders };