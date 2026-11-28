/* ================================================================== */
/* UNIVERSAL MEDIA ANALYZER                                           */
/* ================================================================== */
/* Universal media analyzer supporting image, video, URL, and OCR     */
/* analysis across multiple AI providers with auto rotation, quota    */
/* management, and fallback logic.                                    */
/* ================================================================== */

import { apiRouter } from "./apiRouter.js";
import { ROUTING_MODES } from "./apiRouter.js";

/* ================================================================== */
/* CONSTANTS                                                          */
/* ================================================================== */

const MAX_VIDEO_FRAMES = 6; // Maksimal frame yang dianalisis per video
const FRAME_INTERVAL_SEC = 2; // Interval antar frame (detik)
const AI_MAX_SIDE = 1536; // Resolusi maksimum gambar untuk AI

/* ================================================================== */
/* UNIVERSAL MEDIA ANALYZER CLASS                                     */
/* ================================================================== */

export class UniversalMediaAnalyzer {
  constructor(config = {}) {
    this.mode = config.mode || ROUTING_MODES.AUTO;
    this.maxFrames = config.maxFrames || MAX_VIDEO_FRAMES;
    this.frameInterval = config.frameInterval || FRAME_INTERVAL_SEC;
    this.aiMaxSide = config.aiMaxSide || AI_MAX_SIDE;
    this.onProgress = config.onProgress || null;
  }

  /* ---------------------------------------------------------------- */
  /* CONFIGURATION                                                      */
  /* ---------------------------------------------------------------- */

  setMode(mode) {
    apiRouter.setMode(mode);
  }

  setPreferredProvider(providerId) {
    apiRouter.setPreferredProvider(providerId);
  }

  /* ---------------------------------------------------------------- */
  /* IMAGE ANALYSIS                                                     */
  /* ---------------------------------------------------------------- */

  /**
   * Analyze a base64-encoded image with multi-provider auto rotation.
   * @param {string} base64 - Base64 encoded JPEG (no data URL prefix)
   * @param {Object} options { prompt, model, maxTokens, temperature }
   * @returns {Promise<Object>} Standardized analysis result
   */
  async analyzeImage(base64, options = {}) {
    const prompt = options.prompt || this._defaultImagePrompt();

    const requestFn = async (provider) => {
      return await provider.analyzeImage({ base64, prompt, options });
    };

    const { result, provider, attempts } = await apiRouter.route(requestFn, {
      requiredCapabilities: ["vision"],
    });

    return {
      ...result,
      provider: provider.id,
      attempts,
      mode: apiRouter.mode,
    };
  }

  /**
   * Analyze an image loaded from an HTML canvas element.
   * @param {HTMLCanvasElement} canvas - Canvas element
   * @param {Object} options
   * @returns {Promise<Object>}
   */
  async analyzeCanvas(canvas, options = {}) {
    if (!canvas) throw new Error("Canvas tidak tersedia.");

    const longest = Math.max(canvas.width, canvas.height);
    let source = canvas;
    if (longest > this.aiMaxSide) {
      const scale = this.aiMaxSide / longest;
      source = document.createElement("canvas");
      source.width = Math.round(canvas.width * scale);
      source.height = Math.round(canvas.height * scale);
      const sctx = source.getContext("2d");
      sctx.imageSmoothingQuality = "high";
      sctx.drawImage(canvas, 0, 0, source.width, source.height);
    }

    const dataUrl = source.toDataURL("image/jpeg", 0.8);
    const base64 = dataUrl.split(",")[1] || "";
    if (!base64) throw new Error("Gagal mengambil data gambar dari canvas.");

    return this.analyzeImage(base64, {
      ...options,
      width: source.width,
      height: source.height,
    });
  }

  /**
   * Analyze an image from a URL.
   * @param {string} imageUrl - Image URL
   * @param {Object} options
   * @returns {Promise<Object>}
   */
  async analyzeUrl(imageUrl, options = {}) {
    const base64 = await this._fetchImageAsBase64(imageUrl);
    return this.analyzeImage(base64, options);
  }

  /* ---------------------------------------------------------------- */
  /* VIDEO ANALYSIS                                                     */
  /* ---------------------------------------------------------------- */

  /**
   * Analyze a video by extracting key frames and analyzing each.
   * @param {HTMLVideoElement} video - Video element
   * @param {HTMLCanvasElement} canvas - Canvas for frame extraction
   * @param {Object} options
   * @returns {Promise<Object>} Aggregated analysis result
   */
  async analyzeVideo(video, canvas, options = {}) {
    if (!video || !canvas) throw new Error("Video atau canvas tidak tersedia.");

    const duration = video.duration || 0;
    const frames = this._extractKeyFrames(video, canvas, duration);
    if (frames.length === 0) throw new Error("Tidak dapat mengekstrak frame dari video.");

    const prompt = options.prompt || this._defaultVideoPrompt();
    const frameResults = [];
    let anyViolation = false;

    for (let i = 0; i < frames.length; i++) {
      const { base64, timestamp } = frames[i];
      if (this.onProgress) {
        this.onProgress(`Menganalisis frame ${i + 1}/${frames.length} (${timestamp.toFixed(1)}s)`);
      }

      try {
        const result = await this.analyzeImage(base64, {
          ...options,
          prompt: `${prompt}\n\nFrame ke-${i + 1} dari ${frames.length} (waktu ${timestamp.toFixed(1)} detik):`,
        });
        frameResults.push({ ...result, frameIndex: i, timestamp });
        if (result.violation) anyViolation = true;
      } catch (err) {
        frameResults.push({ frameIndex: i, timestamp, error: err.message, violation: false });
      }
    }

    // Aggregate results
    const violationFrames = frameResults.filter(f => f.violation);
    const aggregatedText = frameResults
      .filter(f => f.text)
      .map(f => `Frame ${f.frameIndex + 1} (${f.timestamp.toFixed(1)}s): ${f.text}`)
      .join("\n\n");

    return {
      provider: frameResults.find(f => f.provider)?.provider || "unknown",
      text: aggregatedText || "Tidak ada hasil analisis frame.",
      violation: anyViolation,
      frames: frameResults,
      violationFrameCount: violationFrames.length,
      totalFrames: frames.length,
      duration,
      mode: apiRouter.mode,
    };
  }

  /* ---------------------------------------------------------------- */
  /* OCR (TEXT EXTRACTION)                                              */
  /* ---------------------------------------------------------------- */

  /**
   * Perform OCR on an image using text-capable providers.
   * @param {string} base64 - Base64 encoded image
   * @param {Object} options
   * @returns {Promise<{ text: string, provider: string }>}
   */
  async analyzeOcr(base64, options = {}) {
    const ocrPrompt = "Ekstrak semua teks yang terlihat dalam gambar ini. Kembalikan hanya teks yang ditemukan, tanpa komentar tambahan. Jika tidak ada teks, balas dengan 'TIDAK ADA TEKS'.";

    const requestFn = async (provider) => {
      return await provider.analyzeImage({ base64, prompt: ocrPrompt, options: { ...options, temperature: 0.1 } });
    };

    const { result, provider, attempts } = await apiRouter.route(requestFn, {
      requiredCapabilities: ["vision", "text"],
    });

    return {
      text: result.text || "",
      provider: provider.id,
      attempts,
      violation: false,
    };
  }

  /* ---------------------------------------------------------------- */
  /* TEXT ANALYSIS                                                      */
  /* ---------------------------------------------------------------- */

  /**
   * Analyze raw text for moderation violations.
   * @param {string} text - Text to analyze
   * @param {Object} options
   * @returns {Promise<Object>}
   */
  async analyzeText(text, options = {}) {
    const requestFn = async (provider) => {
      return await provider.analyzeText({ text, options });
    };

    const { result, provider, attempts } = await apiRouter.route(requestFn, {
      requiredCapabilities: ["text"],
    });

    return {
      ...result,
      provider: provider.id,
      attempts,
    };
  }

  /* ---------------------------------------------------------------- */
  /* COMPREHENSIVE ANALYSIS (IMAGE + OCR + MODERATION)                  */
  /* ---------------------------------------------------------------- */

  /**
   * Run comprehensive analysis: image moderation + OCR on canvas.
   * @param {HTMLCanvasElement} canvas
   * @param {Object} options
   * @returns {Promise<Object>}
   */
  async analyzeComprehensive(canvas, options = {}) {
    const imageResult = await this.analyzeCanvas(canvas, options);

    // Run OCR in parallel if image contains text
    let ocrResult = null;
    try {
      const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
      const base64 = dataUrl.split(",")[1] || "";
      if (base64) {
        ocrResult = await this.analyzeOcr(base64, options);
      }
    } catch {
      /* OCR opsional, abaikan jika gagal */
    }

    return {
      image: imageResult,
      ocr: ocrResult,
      violation: imageResult.violation || (ocrResult ? this._detectViolationInOcr(ocrResult.text) : false),
      provider: imageResult.provider,
      attempts: imageResult.attempts,
      mode: apiRouter.mode,
    };
  }

  /* ---------------------------------------------------------------- */
  /* INTERNAL HELPERS                                                   */
/* ---------------------------------------------------------------- */

  _defaultImagePrompt() {
    return `Anda adalah auditor moderasi konten. Periksa gambar ini dengan teliti, terutama di bagian yang gelap atau samar. Deteksi apakah ada objek pelanggaran seperti: rokok/vape, anak kecil/di bawah umur, alkohol, senjata, atau ketelanjangan. Jawab singkat dalam bahasa Indonesia dengan format: Status (AMAN / TERINDIKASI PELANGGARAN), Daftar Temuan, dan Alasan Singkat.`;
  }

  _defaultVideoPrompt() {
    return `Anda adalah auditor moderasi konten video. Periksa frame video ini dengan teliti. Deteksi apakah ada objek pelanggaran seperti: rokok/vape, anak kecil/di bawah umur, alkohol, senjata, atau ketelanjangan. Jawab singkat dalam bahasa Indonesia dengan format: Status (AMAN / TERINDIKASI PELANGGARAN), Daftar Temuan, dan Alasan Singkat.`;
  }

  async _fetchImageAsBase64(imageUrl) {
    const res = await fetch(imageUrl, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`Gagal mengambil gambar (HTTP ${res.status})`);

    const blob = await res.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const dataUrl = reader.result;
        const base64 = dataUrl.split(",")[1] || "";
        if (!base64) reject(new Error("Gagal mengonversi gambar ke base64."));
        else resolve(base64);
      };
      reader.onerror = () => reject(new Error("Gagal membaca gambar sebagai base64."));
      reader.readAsDataURL(blob);
    });
  }

  _extractKeyFrames(video, canvas, duration) {
    const frames = [];
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    // Calculate frame timestamps
    const frameCount = Math.min(this.maxFrames, Math.max(1, Math.floor(duration / this.frameInterval)));
    const timestamps = [];
    for (let i = 0; i < frameCount; i++) {
      timestamps.push((i * duration) / Math.max(frameCount - 1, 1));
    }

    // Store original state
    const originalSrc = video.src;
    const originalPaused = video.paused;
    const originalCurrentTime = video.currentTime;

    return new Promise((resolve, reject) => {
      let completed = 0;
      let error = null;

      const processNext = () => {
        if (completed >= timestamps.length) {
          // Restore video state
          video.src = originalSrc;
          video.currentTime = originalCurrentTime;
          if (!originalPaused) video.play().catch(() => {});
          resolve(frames);
          return;
        }

        const timestamp = timestamps[completed];
        video.currentTime = timestamp;

        const checkReady = () => {
          if (video.readyState >= 2 && !isNaN(video.duration)) {
            try {
              const drawW = canvas.width || 640;
              const drawH = canvas.height || 480;
              ctx.drawImage(video, 0, 0, drawW, drawH);
              const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
              const base64 = dataUrl.split(",")[1] || "";
              frames.push({ base64, timestamp });
              completed++;
              processNext();
            } catch (err) {
              error = err;
              completed++;
              processNext();
            }
          } else {
            setTimeout(checkReady, 100);
          }
        };

        checkReady();
      };

      processNext();

      // Timeout safety
      setTimeout(() => {
        if (completed < timestamps.length) {
          reject(new Error("Timeout mengekstrak frame video."));
        }
      }, 30000);
    });
  }

  _detectViolationInOcr(text) {
    const t = (text || "").toUpperCase();
    if (/TERINDIKASI\s+PELANGGARAN/.test(t)) return true;
    if (/STATUS\s*:?[\s*]*AMAN/.test(t) || /^\W*AMAN\b/.test(t.trim())) return false;
    return /PELANGGARAN/.test(t) && !/TIDAK\s+ADA\s+PELANGGARAN/.test(t);
  }

  /* ---------------------------------------------------------------- */
  /* STATUS                                                             */
/* ---------------------------------------------------------------- */

  getStatus() {
    return {
      mode: apiRouter.mode,
      router: apiRouter.getStatus(),
    };
  }
}

// Singleton instance
export const universalMediaAnalyzer = new UniversalMediaAnalyzer();
export default UniversalMediaAnalyzer;