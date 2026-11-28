/* ================================================================== */
/* FFmpeg.wasm SERVICE — Lazy load, single-thread, progress tracking   */
/* ================================================================== */
/* Digunakan khusus mode Video: unduh video dari URL, konversi ke     */
/* MP4 standar via FFmpeg.wasm, buat Blob URL untuk render ke canvas. */
/* Single-thread (tidak perlu COOP/COEP header).                      */
/* ================================================================== */

import { FFmpeg } from "@ffmpeg/ffmpeg";
import wasmUrl from "@ffmpeg/core/wasm?url";

const INPUT_FILE = "input.video";
const OUTPUT_FILE = "output.mp4";

let ffmpegInstance = null;
let loadPromise = null;
let isLoading = false;
let ffmpegError = null;

/** Inisialisasi FFmpeg sekali (lazy). Panggil onProgress(0-100) saat konversi. */
function initFFmpeg(onProgress) {
  if (loadPromise) return loadPromise;

  isLoading = true;
  ffmpegError = null;
  const ffmpeg = new FFmpeg();

  ffmpeg.on("log", ({ message }) => {
    if (!message || !onProgress) return;
    const m = String(message).match(/(\d{1,3})\s*%/);
    if (m) onProgress(Math.min(100, Math.max(0, Number(m[1]))));
    if (/error|failed|invalid|unsupported/i.test(String(message))) {
      ffmpegError = String(message);
    }
  });

  ffmpeg.on("progress", ({ ratio }) => {
    if (!onProgress || typeof ratio !== "number") return;
    onProgress(Math.round(ratio * 100));
  });

  loadPromise = ffmpeg
    .load({ corePath: wasmUrl })
    .then(() => {
      ffmpegInstance = ffmpeg;
      isLoading = false;
      return ffmpeg;
    })
    .catch((err) => {
      loadPromise = null;
      isLoading = false;
      ffmpegError = err?.message || String(err);
      throw err;
    });

  return loadPromise;
}

/** Ambil data biner video dari URL. Coba proxy (__img / api/img) dulu, lalu langsung. */
async function fetchVideoBinary(url, useProxy = true) {
  const candidates = [];
  if (useProxy) {
    candidates.push(`/api/img?url=${encodeURIComponent(url)}`);
    candidates.push(`/__img?url=${encodeURIComponent(url)}`);
  }
  candidates.push(url);

  let lastErr = null;
  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.arrayBuffer();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Gagal mengunduh data biner video.");
}

/** Unduh video dari URL → konversi ke MP4 → kembalikan Blob URL. */
async function convertVideoToMp4(url, { useProxy = true, onProgress } = {}) {
  await initFFmpeg(onProgress);
  const ffmpeg = ffmpegInstance;

  const arrayBuffer = await fetchVideoBinary(url, useProxy);
  ffmpeg.writeFile(INPUT_FILE, new Uint8Array(arrayBuffer));

  // Coba stream copy (instan) jika codec sudah H.264/AAC, else re-encode.
  try {
    await ffmpeg.exec(["-nostdin", "-y", "-i", INPUT_FILE, "-c", "copy", OUTPUT_FILE]);
  } catch (copyErr) {
    try {
      await ffmpeg.exec([
        "-nostdin", "-y",
        "-i", INPUT_FILE,
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
        "-c:a", "aac", OUTPUT_FILE,
      ]);
    } catch (encodeErr) {
      throw new Error(ffmpegError || encodeErr?.message || "Konversi FFmpeg gagal.");
    }
  }

  const data = ffmpeg.readFile(OUTPUT_FILE);
  const blob = new Blob([data], { type: "video/mp4" });
  return URL.createObjectURL(blob);
}

/** Ambil error terakhir dari FFmpeg (jika ada). */
function getLastError() {
  return ffmpegError;
}

/** Unduh video via proxy dan buat Blob URL (tanpa konversi FFmpeg).
 *  Digunakan untuk file besar (>50MB) agar aman untuk canvas & playback. */
async function createBlobFromProxy(url, { useProxy = true, onProgress } = {}) {
  const candidates = [];
  if (useProxy) {
    candidates.push(`/api/img?url=${encodeURIComponent(url)}`);
    candidates.push(`/__img?url=${encodeURIComponent(url)}`);
  }
  candidates.push(url);

  let lastErr = null;
  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const arrayBuffer = await res.arrayBuffer();
      const blob = new Blob([arrayBuffer], { type: "video/mp4" });
      if (onProgress) onProgress(100);
      return URL.createObjectURL(blob);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Gagal membuat Blob URL dari proxy.");
}

/** Hapus file virtual FS dan lepas worker. */
function cleanup() {
  if (ffmpegInstance) {
    try { ffmpegInstance.deleteFile(INPUT_FILE); } catch {}
    try { ffmpegInstance.deleteFile(OUTPUT_FILE); } catch {}
    ffmpegInstance.terminate();
    ffmpegInstance = null;
  }
  loadPromise = null;
  isLoading = false;
  ffmpegError = null;
}

export { initFFmpeg, convertVideoToMp4, createBlobFromProxy, cleanup, getLastError, isLoading };
