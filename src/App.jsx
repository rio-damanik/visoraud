import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildSources,
  kindFromUrl,
  pickBestModel,
  readModelListCache,
  rememberRoute,
  writeModelListCache,
  AI_MODEL_FALLBACK,
  GEMINI_MODELS_URL,
} from "./mappings";
import { convertVideoToMp4, cleanup as ffmpegCleanup, getLastError as getFfmpegError } from "./ffmpegService";
import { decideModeration, extractDetectedObjects } from "./moderationEngine";
import { universalMediaAnalyzer } from "./universalMediaAnalyzer";
import { apiRouter, ROUTING_MODES } from "./apiRouter";
import { quotaManager } from "./quotaManager";
import { registerAllProviders, getAvailableProviderIds } from "./providerRegistry";
import {
  Eye,
  EyeOff,
  Link2,
  Upload,
  Clipboard,
  RotateCcw,
  Sparkles,
  Sun,
  Contrast,
  SlidersHorizontal,
  ZoomIn,
  ZoomOut,
  ImageOff,
  Check,
  X,
  Info,
  Loader2,
  ScanEye,
  Download,
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  BrainCircuit,
  Sparkle,
  AlertTriangle,
  Lock,
  LockOpen,
  Image,
  Play,
  Pause,
  Volume2,
  CircleCheck,
  AlertCircle,
  Shield,
  ChevronDown,
} from "lucide-react";

/* ================================================================== */
/* KONSTANTA                                                          */
/* ================================================================== */

const DEFAULTS = {
  brightness: 100, // 0 - 1000 (%)
  contrast: 100, // 0 - 1000 (%)
  gamma: 1, // 0.1 - 4.0
  invert: false,
  zoom: 100, // 50 - 400 (%)
};

const MAX_FILE_SIZE = 25 * 1024 * 1024; // maks. gambar 25 MB
const MAX_VIDEO_SIZE = 100 * 1024 * 1024; // maks. video 100 MB
const LOAD_TIMEOUT = 25000; // ms
const AUTO_LOAD_DEBOUNCE = 700; // ms — jeda sebelum muat otomatis (hemat request)
const GAMMA_LUT_STEPS = 100; // kuantisasi gamma -> cache LUT
const VIDEO_MAX_SIDE = 1280; // resolusi maksimum pemrosesan frame video (performance)

/* --- konfigurasi AI (Google Gemini) --- */
const GEMINI_KEY_STORAGE = "visor-ai.gemini-key";
const GEMINI_MODEL_STORAGE = "visor-ai.gemini-model";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const AI_MAX_SIDE = 1536; // gambar dikirim ke AI maks. 1536px di sisi terpanjang
const AI_TIMEOUT = 60000; // ms

/** Kunci default dikosongkan agar tidak disimpan dalam kode (security).
 * Pengguna memasukkan kunci sendiri di UI dan disimpan di localStorage browser. */

/** Model cadangan dipakai hanya bila daftar model dari API tidak bisa diambil. */
const AI_MODEL_PRIORITY = AI_MODEL_FALLBACK;

/**
 * Ambil daftar model yang tersedia untuk kunci ini (1 request), lalu petakan
 * ke model terbaik. Hasilnya di-cache 24 jam supaya scan berikutnya tidak
 * perlu mencoba model satu per satu (hemat request).
 */
async function fetchBestModel(key, signal) {
  const cached = readModelListCache();
  if (cached) {
    const best = pickBestModel(cached);
    if (best) return best;
  }

  const res = await fetch(`${GEMINI_MODELS_URL}?pageSize=200`, {
    headers: { "x-goog-api-key": key },
    signal,
  });
  if (!res.ok) {
    const err = new Error(`Gagal mengambil daftar model (HTTP ${res.status}).`);
    // 400/401/403 = masalah key, bukan masalah model.
    if (res.status === 400 || res.status === 401 || res.status === 403) err.keyRejected = true;
    throw err;
  }
  const data = await res.json();
  const models = Array.isArray(data?.models) ? data.models : [];
  if (models.length) writeModelListCache(models);

  const best = pickBestModel(models);
  if (!best) throw new Error("Tidak ada model Gemini yang cocok ditemukan.");
  return best;
}

function geminiEndpoint(model) {
  return `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
}

/** Dari pesan error Gemini, ambil nama model yang direkomendasikan, jika ada. */
function extractRecommendedModel(msg) {
  const m = /models\/([\w.-]+)/.exec(String(msg || ""));
  return m ? m[1] : null;
}

const AI_PROMPT =
  "Anda adalah auditor moderasi konten. Periksa gambar ini dengan teliti, terutama di bagian yang gelap atau samar. " +
  "Deteksi apakah ada objek pelanggaran seperti: rokok/vape, anak kecil/di bawah umur, alkohol, senjata, atau ketelanjangan. " +
  "Jawab singkat dalam bahasa Indonesia dengan format: Status (AMAN / TERINDIKASI PELANGGARAN), Daftar Temuan, dan Alasan Singkat.";

/* ================================================================== */
/* HELPER                                                             */
/* ================================================================== */

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/** LUT gamma: output = (input/255)^(1/gamma) * 255 */
function buildGammaLUT(gamma) {
  const lut = new Uint8ClampedArray(256);
  const inv = 1 / clamp(gamma, 0.1, 4);
  for (let i = 0; i < 256; i += 1) {
    lut[i] = Math.round(Math.pow(i / 255, inv) * 255);
  }
  return lut;
}

const gammaCache = new Map();
function getGammaLUT(gamma) {
  const key = Math.round(clamp(gamma, 0.1, 4) * GAMMA_LUT_STEPS);
  if (!gammaCache.has(key)) gammaCache.set(key, buildGammaLUT(key / GAMMA_LUT_STEPS));
  return gammaCache.get(key);
}

const isHttpUrl = (v) => /^https?:\/\/\S+$/i.test(v.trim());
const isImageFile = (f) => !!f && (f.type?.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(f.name || ""));

const isVideoFile = (f) => !!f && (f.type?.startsWith("video/") || /\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(f.name || ""));
const isMediaFile = (f) => isImageFile(f) || isVideoFile(f);

const readStorage = (key) => {
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return ""; // localStorage bisa diblokir (mode privat / iframe)
  }
};

const writeStorage = (key, value) => {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    /* abaikan — key tidak tersimpan permanen */
  }
};

/** Ambil semua teks dari respons Gemini (format REST generateContent). */
function extractGeminiText(data) {
  if (!data) return "";
  if (typeof data === "string") return data;
  const texts = [];
  for (const c of data.candidates || []) {
    for (const p of c?.content?.parts || []) {
      if (typeof p?.text === "string" && p.text.trim()) texts.push(p.text.trim());
    }
  }
  return texts.join("\n\n") || data.output_text || data.text || "";
}

/* ================================================================== */
/* SUB-KOMPONEN (tetap di file yang sama)                             */
/* ================================================================== */

function Slider({ icon: Icon, label, value, min, max, step, suffix, tone, onChange, disabled }) {
  const percent = ((value - min) / (max - min)) * 100;
  return (
    <div className={`rounded-xl border border-slate-800 bg-slate-950/60 p-3 ${disabled ? "opacity-50" : ""}`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm font-medium text-slate-300">
          <Icon className={`h-4 w-4 ${tone}`} />
          {label}
        </label>
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            value={Number.isInteger(value) ? value : Number(value.toFixed(2))}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (Number.isNaN(next)) return;
              onChange(clamp(next, min, max));
            }}
            className="w-[76px] rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-right font-mono text-xs text-slate-100 outline-none transition focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 disabled:cursor-not-allowed"
          />
          <span className="w-5 text-[11px] text-slate-500">{suffix}</span>
        </div>
      </div>

      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none absolute inset-x-0 h-1.5 overflow-hidden rounded-full bg-slate-700">
          <div className={`h-full rounded-full ${tone.replace("text-", "bg-")}`} style={{ width: `${clamp(percent, 0, 100)}%` }} />
        </div>
        <input
          type="range"
          value={value}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
          className="relative z-10 h-4 w-full cursor-pointer disabled:cursor-not-allowed"
          aria-label={label}
        />
      </div>

      <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-600">
        <span>
          {min}
          {suffix}
        </span>
        <span>
          {max}
          {suffix}
        </span>
      </div>
    </div>
  );
}

function Toggle({ checked, onChange, label, hint, icon: Icon, disabled }) {
  return (
    <label className={`flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-2 transition hover:border-slate-700 ${disabled ? "opacity-50" : ""}`}>
      <div className="relative mt-0.5 shrink-0">
        <input type="checkbox" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <div className="h-5 w-9 rounded-full bg-slate-700 transition peer-checked:bg-cyan-500 peer-focus-visible:ring-2 peer-focus-visible:ring-cyan-400/50" />
        <div className="absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4" />
      </div>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
          {Icon && <Icon className="h-3.5 w-3.5 text-cyan-400" />}
          {label}
        </p>
        {hint && <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{hint}</p>}
      </div>
    </label>
  );
}

/* ================================================================== */
/* APLIKASI                                                           */
/* ================================================================== */

export default function App() {
  const canvasRef = useRef(null);
  const fileInputRef = useRef(null);
  const lastLoadedUrlRef = useRef(null);
  const lastLoadedKeyRef = useRef(null); // "<url>|<mediaMode>" yang terakhir dimuat
  const lastLoadRef = useRef(null); // sumber terakhir yang berhasil dimuat (untuk Refresh)
  const videoRef = useRef(null);
  const videoLoopRef = useRef(0);
  const videoUrlRef = useRef(null);

  const [ffmpegLoading, setFfmpegLoading] = useState(false);
  const [ffmpegProgress, setFfmpegProgress] = useState(0);
  const [convertedVideoUrl, setConvertedVideoUrl] = useState(null);
  const [autoDownloadVideo, setAutoDownloadVideo] = useState(false);

  const baseDataRef = useRef(null); // ImageData asli (belum diolah)
  const processRef = useRef(null); //.processPixels terbaru (untuk loop video)
  const videoDrawRef = useRef(null); // fungsi drawFrame terbaru (untuk re-render video saat slider berubah)
  const rafRef = useRef(0);
  const noticeTimerRef = useRef(0);

  const [imageReady, setImageReady] = useState(false);
  const [imageInfo, setImageInfo] = useState(null); // { name, width, height, src, kind }
  const [mediaKind, setMediaKind] = useState("image");
  const [videoMeta, setVideoMeta] = useState({ duration: 0, currentTime: 0, playing: false, muted: false, width: 0, height: 0 });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [urlInput, setUrlInput] = useState("");
  const [useProxy, setUseProxy] = useState(true);
  const [loadMode, setLoadMode] = useState("auto");
  const [mediaMode, setMediaMode] = useState("auto"); // "auto" | "image" | "video"
  const [compare, setCompare] = useState(false); // tahan untuk lihat asli
  const [dragOver, setDragOver] = useState(false);
  const [pasting, setPasting] = useState(false);

  /* ---------------- state AI (Gemini) ---------------- */

  const [apiKey, setApiKey] = useState(() => readStorage(GEMINI_KEY_STORAGE) || import.meta.env.VITE_GEMINI_API_KEY || ""); // otomatis dari localStorage atau Vercel env
  const [showKey, setShowKey] = useState(false);
  const [keyLocked, setKeyLocked] = useState(true); // kunci terkunci otomatis saat ada kunci
  const [aiModel, setAiModel] = useState(() => readStorage(GEMINI_MODEL_STORAGE) || AI_MODEL_PRIORITY[0]);
  const [scanning, setScanning] = useState(false);
  const [checkingKey, setCheckingKey] = useState(false);
  const [aiResult, setAiResult] = useState(null); // { text, violation, model, at }
  const [aiError, setAiError] = useState("");
  const abortRef = useRef(null);

  /* ---------------- state AI multi-provider ---------------- */

  const [apiKeys, setApiKeys] = useState(() => {
    try {
      const raw = readStorage("visor-ai.api-keys");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const [routingMode, setRoutingMode] = useState(ROUTING_MODES.AUTO);
  const [selectedProvider, setSelectedProvider] = useState(null);
  const [providerStatuses, setProviderStatuses] = useState([]);

  /* --- Moderation state --- */
  const [moderationResult, setModerationResult] = useState(null);

  const [brightness, setBrightness] = useState(DEFAULTS.brightness);
  const [contrast, setContrast] = useState(DEFAULTS.contrast);
  const [gamma, setGamma] = useState(DEFAULTS.gamma);
  const [invert, setInvert] = useState(DEFAULTS.invert);
  const [zoom, setZoom] = useState(DEFAULTS.zoom);

  /* ---------------- pesan sementara ---------------- */

  const flashNotice = useCallback((message) => {
    setNotice(message);
    window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(""), 2800);
  }, []);

  useEffect(
    () => () => {
      window.clearTimeout(noticeTimerRef.current);
      cancelAnimationFrame(rafRef.current);
      cancelAnimationFrame(videoLoopRef.current);
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      if (convertedVideoUrl) URL.revokeObjectURL(convertedVideoUrl);
      ffmpegCleanup();
    },
    [convertedVideoUrl],
  );

  /* ---------------- pemrosesan piksel ---------------- */

  const processPixels = useCallback(
    (canvas, base) => {
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const untouched = brightness === 100 && contrast === 100 && Math.abs(gamma - 1) < 0.001 && !invert;

      // Mode "Tahan: asli" -> tampilkan piksel sumber tanpa olahan.
      if (compare || untouched) {
        ctx.putImageData(base, 0, 0);
        return;
      }

      const out = new ImageData(new Uint8ClampedArray(base.data), base.width, base.height);
      const px = out.data;

      const b = brightness / 100;
      const c = contrast / 100;
      const lut = Math.abs(gamma - 1) < 0.001 ? null : getGammaLUT(gamma);

      for (let i = 0; i < px.length; i += 4) {
        // 1) Brightness (multiplikatif) 2) Contrast (di sekitar 128) 3) Gamma 4) Invert
        let r = clamp((px[i] * b - 128) * c + 128, 0, 255);
        let g = clamp((px[i + 1] * b - 128) * c + 128, 0, 255);
        let bl = clamp((px[i + 2] * b - 128) * c + 128, 0, 255);

        if (lut) {
          r = lut[r];
          g = lut[g];
          bl = lut[bl];
        }

        if (invert) {
          r = 255 - r;
          g = 255 - g;
          bl = 255 - bl;
        }

        px[i] = r;
        px[i + 1] = g;
        px[i + 2] = bl;
      }

      ctx.putImageData(out, 0, 0);
    },
    [brightness, contrast, gamma, invert, compare],
  );

  // Simpan processPixels terbaru supaya loop render frame video memakai
  // nilai slider terkini tanpa membuat ulang callback loadSingle.
  useEffect(() => {
    processRef.current = processPixels;
  }, [processPixels]);

  // Re-render video frame saat slider manipulasi ekstrem berubah
  // dan media adalah video (agar filter diterapkan secara real-time).
  useEffect(() => {
    if (mediaKind !== "video" || !imageReady) return;
    const v = videoRef.current;
    if (!v) return;
    // Jika video sedang memutar, loop drawFrame akan ambil processRef.current otomatis.
    if (!v.paused && !v.ended) return;
    // Jika video dijeda, panggil drawFrame manual untuk menerapkan filter baru.
    if (typeof videoDrawRef.current === "function") {
      videoDrawRef.current();
    }
  }, [brightness, contrast, gamma, invert, mediaKind, imageReady]);

  /* ---------------- render (throttle rAF) ---------------- */

  const render = useCallback(() => {
    const canvas = canvasRef.current;
    const base = baseDataRef.current;
    if (!canvas || !base) return;

    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      if (canvas.width !== base.width || canvas.height !== base.height) {
        canvas.width = base.width;
        canvas.height = base.height;
      }
      processPixels(canvas, base);
    });
  }, [processPixels]);

  useEffect(() => {
    if (imageReady) render();
  }, [imageReady, render]);

  /* ---------------- memuat media (gambar atau video) ---------------- */

  const loadSingle = useCallback(
    (src, kind) =>
      new Promise((resolve, reject) => {
        if (!src) {
          reject(new Error("Sumber media kosong."));
          return;
        }

        const canvas = canvasRef.current;
        const video = videoRef.current;
        if (!canvas || !video) {
          reject(new Error("Canvas/video tidak tersedia."));
          return;
        }

        // Buang data lama: kalau tidak, render() akan mengubah ukuran canvas
        // kembali ke dimensi media sebelumnya (mis. gambar -> video).
        baseDataRef.current = null;

        cancelAnimationFrame(videoLoopRef.current);
        video.pause();
        // Lepaskan handler lama sebelum mengganti src, supaya error dari
        // video sebelumnya tidak salah ditolak sebagai kegagalan load baru.
        video.onerror = null;
        video.onloadedmetadata = null;
        video.onseeked = null;
        video.onplay = null;
        video.onpause = null;
        video.ontimeupdate = null;
        video.removeAttribute("src");
        video.load();

        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error("Waktu habis saat memuat media (25 detik)."));
        }, LOAD_TIMEOUT);

        const cleanup = () => window.clearTimeout(timer);

        if (kind === "image") {
          const img = new window.Image();
          img.crossOrigin = "anonymous";
          img.decoding = "async";

          img.onload = () => {
            if (settled) return;
            if (!img.naturalWidth || !img.naturalHeight) {
              cleanup();
              settled = true;
              reject(new Error("Gambar tidak memiliki dimensi yang valid."));
              return;
            }

            try {
              canvas.width = img.naturalWidth;
              canvas.height = img.naturalHeight;
              const ctx = canvas.getContext("2d", { willReadFrequently: true });
              ctx.clearRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(img, 0, 0);
              baseDataRef.current = ctx.getImageData(0, 0, canvas.width, canvas.height);
            } catch (err) {
              cleanup();
              settled = true;
              if (err?.name === "SecurityError") {
                reject(new Error("Canvas diblokir CORS — server tidak mengizinkan akses piksel via sumber ini."));
              } else {
                reject(err);
              }
              return;
            }

            cleanup();
            settled = true;
            resolve({ kind: "image", width: img.naturalWidth, height: img.naturalHeight });
          };

          img.onerror = () => {
            if (settled) return;
            cleanup();
            settled = true;
            reject(new Error("Gagal memuat gambar dari sumber ini."));
          };

          img.src = src;
        } else {
          video.playsInline = true;
          video.muted = false;
          video.preload = "auto";
          video.style.display = "none";
          video.crossOrigin = "anonymous";

          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          let drawW = 0;
          let drawH = 0;

          const drawFrame = () => {
            if (!drawW || !drawH) return;

            // Frame belum siap (readyState < 2): coba lagi di frame berikutnya.
            if (video.readyState < 2) {
              if (!video.ended) {
                videoLoopRef.current = requestAnimationFrame(drawFrame);
              }
              return;
            }

            ctx.drawImage(video, 0, 0, drawW, drawH);
            try {
              const frame = ctx.getImageData(0, 0, drawW, drawH);
              baseDataRef.current = frame;
              // Terapkan brightness/contrast/gamma/invert ke frame ini.
              processRef.current?.(canvas, frame);
            } catch {
              /* frame belum siap (crossOrigin) */
            }

            if (!video.paused && !video.ended) {
              videoLoopRef.current = requestAnimationFrame(drawFrame);
            }
          };
          videoDrawRef.current = drawFrame;

          const onLoadedMetadata = () => {
            if (settled) return;
            const { videoWidth, videoHeight, duration } = video;
            if (!videoWidth || !videoHeight) return;

            const longest = Math.max(videoWidth, videoHeight);
            const scale = longest > VIDEO_MAX_SIDE ? VIDEO_MAX_SIDE / longest : 1;
            drawW = Math.round(videoWidth * scale);
            drawH = Math.round(videoHeight * scale);

            canvas.width = drawW;
            canvas.height = drawH;

            video.onseeked = drawFrame;
            video.onplay = () => {
              setVideoMeta((p) => ({ ...p, playing: true }));
              cancelAnimationFrame(videoLoopRef.current);
              videoLoopRef.current = requestAnimationFrame(drawFrame);
            };
            video.onpause = () => {
              setVideoMeta((p) => ({ ...p, playing: false }));
              cancelAnimationFrame(videoLoopRef.current);
              drawFrame(); // gambar frame terakhir saat dijeda
            };
            video.onended = () => {
              setVideoMeta((p) => ({ ...p, playing: false }));
              cancelAnimationFrame(videoLoopRef.current);
            };
            video.ontimeupdate = () => {
              setVideoMeta((p) =>
                p.currentTime === video.currentTime && p.duration === video.duration
                  ? p
                  : { ...p, currentTime: video.currentTime, duration: video.duration || p.duration },
              );
            };
            video.onloadedmetadata = null;

            try {
              video.currentTime = 0;
            } catch {
              /* some streams disallow seek */
            }

            setVideoMeta({
              duration: duration || 0,
              currentTime: 0,
              playing: false,
              muted: false,
              width: drawW,
              height: drawH,
            });

            drawFrame(); // frame pertama

            cleanup();
            settled = true;
            resolve({ kind: "video", width: drawW, height: drawH });
          };

          video.onerror = () => {
            if (settled) return;
            const err = video.error;
            let msg = "Gagal memuat video dari sumber ini.";
            if (err) {
              switch (err.code) {
                case MediaError.MEDIA_ERR_ABORTED:
                  msg = "Pengambilan video dibatalkan.";
                  break;
                case MediaError.MEDIA_ERR_NETWORK:
                  msg = "Error jaringan saat memuat video.";
                  break;
                case MediaError.MEDIA_ERR_DECODE:
                  msg = "Error decoding video (codec tidak didukung, kemungkinan H.265/HEVC). Coba video format MP4 (H.264) atau gunakan konverter.";
                  break;
                case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
                  msg = "Format video tidak didukung browser.";
                  break;
                default:
                  msg = `Video error (code: ${err.code}).`;
              }
            }
            cleanup();
            settled = true;
            reject(new Error(msg));
          };

          video.onloadedmetadata = onLoadedMetadata;

          // Langsung pasang src dulu agar video dapat dimuat meski FFmpeg gagal.
          video.src = src;
          video.load();

          // Konversi video ke MP4 standar via FFmpeg.wasm (background),
          // agar frame bisa dirender ke canvas tanpa error tainted canvas.
          // File > 50 MB: gunakan createBlobFromProxy (download via proxy → Blob URL)
          // tanpa konversi FFmpeg, tetap aman untuk canvas & playback.
          setFfmpegLoading(true);
          setFfmpegProgress(0);
          (async () => {
            let shouldConvert = true;
            let contentLength = null;
            try {
              // Cek ukuran via HEAD request sebelum memutuskan konversi.
              const head = await fetch(src, { method: "HEAD" });
              contentLength = head.headers.get("content-length");
              if (contentLength && Number(contentLength) > 50 * 1024 * 1024) {
                shouldConvert = false;
                setNotice("Video terlalu besar untuk dikonversi FFmpeg. Mengunduh via proxy...");
              }
            } catch {
              // Jika HEAD gagal, coba konversi tetap.
            }

            if (!shouldConvert) {
              // File besar: gunakan proxy URL langsung (streaming, tidak perlu download full ke memory)
              // src sudah berupa proxy URL jika useProxy=true, atau URL langsung.
              // Proxy /api/img sudah handle streaming & CORS.
              video.crossOrigin = "anonymous";
              video.src = src;
              video.load();
              setNotice("Video besar dimuat via proxy (streaming).");
              setFfmpegLoading(false);
              setFfmpegProgress(0);
              return;
            }

            // File kecil (<50MB): coba konversi FFmpeg
            try {
              const blobUrl = await convertVideoToMp4(src, {
                useProxy,
                onProgress: setFfmpegProgress,
              });
              setConvertedVideoUrl(blobUrl);
              // Ganti src ke hasil konversi (Blob URL, aman untuk canvas).
              video.crossOrigin = "anonymous";
              video.src = blobUrl;
              video.load();
            } catch (err) {
              const ffmpegErr = getFfmpegError();
              setNotice(`Konversi FFmpeg gagal: ${ffmpegErr || err?.message || err}. Video dimuat langsung (canvas mungkin tidak bisa diedit jika CORS bermasalah).`);
            } finally {
              setFfmpegLoading(false);
              setFfmpegProgress(0);
            }
          })();
        }
      }),
    [],
  );

  /** Coba sumber demi sumber sampai sukses. Mengembalikan { via, url } dari sumber yang berhasil. */
  const loadFromSource = useCallback(
    async (src, label, { useProxy = true, kind = "image" } = {}) => {
      if (!src) throw new Error("Sumber media kosong.");
      const sources = buildSources(src, { useProxy, kind });
      let lastReason = "";

      for (const s of sources) {
        try {
          const hasil = await loadSingle(s.url, kind);
          setImageInfo({ name: label, width: hasil.width, height: hasil.height, src: s.url, kind });
          setMediaKind(kind);
          setImageReady(true);
          if (kind === "video" && autoDownloadVideo) {
            const downloadUrl = convertedVideoUrl || s.url;
            const link = document.createElement("a");
            link.download = `${label.replace(/\.[^.]+$/, "")}-converted.mp4`;
            link.href = downloadUrl;
            link.click();
            flashNotice("Video MP4 diunduh otomatis.");
          }
          // Ingat rute yang berhasil supaya load berikutnya untuk host yang
          // sama cukup satu request (tidak mencoba semua proxy lagi).
          if (s.id !== "direct" && s.id !== "data") rememberRoute(src, s.id);
          return { via: s.label, url: s.url, kind };
        } catch (err) {
          lastReason = err?.message || String(err);
        }
      }

      // Fallback: jika dimuat sebagai "image" tapi gagal semua, dan URL
      // mengandung petunjuk ekstensi video di nama file, coba ulang sebagai video.
      if (kind === "image") {
        const lastSegment = src.split("/").pop() || "";
        const isLikelyVideo = Object.entries(EXT_KIND).some(
          ([ext, k]) => k === "video" && lastSegment.toLowerCase().includes(`.${ext}`),
        );
        if (isLikelyVideo) {
          try {
            return await loadFromSource(src, label, { useProxy, kind: "video" });
          } catch (err2) {
            lastReason += ` | sebagai video: ${err2?.message || err2}`;
          }
        }
      }

      throw new Error(
        lastReason
          ? `Media gagal dimuat dari ${sources.length} sumber (terakhir: ${lastReason}). Periksa URL-nya, hidupkan 'Proxy otomatis', atau unggah file lokal.`
          : "Media gagal dimuat. Periksa URL-nya atau unggah file lokal.",
      );
    },
    [loadSingle],
  );

  /**
   * Tentukan jenis media sesuai mode yang dipilih.
   * mode "auto" -> tebak dari URL; "image"/"video" -> paksa.
   */
  const resolveKind = useCallback(
    (src) => {
      if (mediaMode === "image") return "image";
      if (mediaMode === "video") return "video";
      return kindFromUrl(src);
    },
    [mediaMode],
  );

  const runLoad = useCallback(
    async (src, label, okMessage, { useProxy = true, kind: kindOverride, file = null } = {}) => {
      setIsLoading(true);
      setError("");
      setNotice("");
      setImageReady(false);
      try {
        const kind = kindOverride || resolveKind(src);
        const via = await loadFromSource(src, label, { useProxy, kind });
        setZoom(DEFAULTS.zoom);
        lastLoadRef.current = { src, label, kind, file };
        if (okMessage) flashNotice(`${okMessage} (lewat ${via.via})`.trim());
        return via;
      } catch (err) {
        baseDataRef.current = null;
        setImageInfo(null);
        setMediaKind("image");
        setError(err?.message || "Terjadi kesalahan saat memuat media.");
        return null;
      } finally {
        setIsLoading(false);
      }
    },
    [loadFromSource, flashNotice, resolveKind],
  );

  /* ---------------- input: URL ---------------- */

  const handleLoadUrl = useCallback(
    (e) => {
      e?.preventDefault();
      const raw = urlInput.trim();
      if (!raw) {
        setError("Masukkan URL gambar terlebih dahulu.");
        return;
      }
      if (!isHttpUrl(raw)) {
        setError("URL tidak valid. Gunakan format http:// atau https://.");
        return;
      }
      const kind = resolveKind(raw);
      const label = raw.split("/").pop()?.split("?")[0] || (kind === "video" ? "video-url" : "gambar-url");
      const okMsg = kind === "video" ? "Video berhasil dimuat." : "Gambar berhasil dimuat.";
      lastLoadedUrlRef.current = raw;
      lastLoadedKeyRef.current = `${raw}|${mediaMode}`;
      runLoad(raw, label, okMsg, { useProxy });
    },
    [urlInput, useProxy, runLoad, resolveKind, mediaMode],
  );

  /* ---------------- muat otomatis (mode Auto) ---------------- */
  useEffect(() => {
    if (loadMode !== "auto") return;
    const raw = urlInput.trim();
    if (!raw || !isHttpUrl(raw)) return;

    // Kunci memuat = URL + mode media. Ganti mode -> muat ulang yang sama.
    const key = `${raw}|${mediaMode}`;
    if (key === lastLoadedKeyRef.current) return; // hindari reload ulang

    // Debounce: jangan request setiap ketikan. Tunggu user berhenti mengetik
    // sebentar, lalu muat satu kali.
    const timer = window.setTimeout(() => {
      if (lastLoadedKeyRef.current === key) return;
      lastLoadedKeyRef.current = key;
      lastLoadedUrlRef.current = raw;
      const kind = resolveKind(raw);
      const label = raw.split("/").pop()?.split("?")[0] || (kind === "video" ? "video-url" : "gambar-url");
      const okMsg = kind === "video" ? "Video dimuat otomatis (mode Auto)." : "Gambar dimuat otomatis (mode Auto).";
      runLoad(raw, label, okMsg, { useProxy });
    }, AUTO_LOAD_DEBOUNCE);

    return () => window.clearTimeout(timer);
  }, [loadMode, urlInput, useProxy, runLoad, resolveKind, mediaMode]);

  /* ---------------- input: file lokal ---------------- */

  const handleFile = useCallback(
    (file) => {
      if (!file) return;
      if (!isMediaFile(file)) {
        setError("File yang dipilih bukan gambar atau video.");
        return;
      }
      if (isVideoFile(file)) {
        if (file.size > MAX_VIDEO_SIZE) {
          setError("Ukuran video melebihi 100 MB.");
          return;
        }
      } else if (file.size > MAX_FILE_SIZE) {
        setError("Ukuran gambar melebihi 25 MB.");
        return;
      }
      const objectUrl = URL.createObjectURL(file);
      const kind = isVideoFile(file) ? "video" : "image";
      runLoad(objectUrl, file.name || "media-lokal", "File lokal dimuat.", { kind, file }).finally(() => {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
      });
    },
    [runLoad],
  );

  const handleFileInput = useCallback(
    (e) => {
      handleFile(e.target.files?.[0]);
      e.target.value = "";
    },
    [handleFile],
  );

  /* ---------------- muat ulang media terakhir ---------------- */

  const handleRefresh = useCallback(() => {
    const last = lastLoadRef.current;
    if (!last) {
      flashNotice("Belum ada media untuk dimuat ulang.");
      return;
    }
    // File lokal di-revoke object URL-nya, jadi buat ulang dari File asli.
    if (last.file) {
      const objectUrl = URL.createObjectURL(last.file);
      runLoad(objectUrl, last.label, "Media dimuat ulang.", {
        kind: last.kind,
        file: last.file,
      }).finally(() => {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
      });
      return;
    }
    runLoad(last.src, last.label, "Media dimuat ulang.", { kind: last.kind, useProxy });
  }, [runLoad, flashNotice, useProxy]);

  /* ---------------- input: paste (Ctrl+V) ---------------- */

  const loadBlob = useCallback(
    (blob, name) => {
      const reader = new FileReader();
      const kind = blob.type.startsWith("video/") ? "video" : "image";
      reader.onload = () => runLoad(reader.result, name, `${kind === "video" ? "Video" : "Gambar"} dari clipboard dimuat.`, { useProxy: false, kind });
      reader.onerror = () => setError("Gagal membaca media dari clipboard.");
      reader.readAsDataURL(blob);
    },
    [runLoad],
  );

  const pasteFromClipboard = useCallback(async () => {
    setPasting(true);
    setError("");
    try {
      if (!navigator.clipboard?.read) {
        throw new Error("Browser ini tidak mengizinkan membaca clipboard lewat tombol. Tekan Ctrl+V langsung di halaman ini.");
      }
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (type) {
          const blob = await item.getType(type);
          loadBlob(blob, `clipboard.${type.split("/")[1] || "png"}`);
          return;
        }
      }
      throw new Error("Clipboard tidak berisi gambar. Salin gambar dulu, lalu coba lagi.");
    } catch (err) {
      if (err?.name === "NotAllowedError") {
        setError("Akses clipboard ditolak. Coba tekan Ctrl+V langsung di halaman ini.");
      } else {
        setError(err?.message || "Gagal mengambil gambar dari clipboard.");
      }
    } finally {
      setPasting(false);
    }
  }, [loadBlob]);

  useEffect(() => {
    const onPaste = (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.kind === "file" && (item.type.startsWith("image/") || item.type.startsWith("video/"))) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            loadBlob(file, `paste.${file.type.split("/")[1] || "png"}`);
            return;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [loadBlob]);

  /* ---------------- drag & drop ---------------- */

  const handleDrop = useCallback(
    (e) => {
      e.preventDefault();
      setDragOver(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFile(file);
    },
    [handleFile],
  );

  /* ---------------- kontrol ---------------- */

  const resetAll = useCallback(() => {
    setBrightness(DEFAULTS.brightness);
    setContrast(DEFAULTS.contrast);
    setGamma(DEFAULTS.gamma);
    setInvert(DEFAULTS.invert);
    setZoom(DEFAULTS.zoom);
    flashNotice("Semua pengaturan direset.");
  }, [flashNotice]);

  const hasChanges = useMemo(() => brightness !== 100 || contrast !== 100 || Math.abs(gamma - 1) > 0.001 || invert || zoom !== 100, [brightness, contrast, gamma, invert, zoom]);

  const downloadResult = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imageReady) return;
    const link = document.createElement("a");
    const base = (imageInfo?.name || "visor").replace(/\.[^.]+$/, "");
    link.download = `${base}-visor-ai.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
    flashNotice("Hasil diunduh sebagai PNG.");
  }, [imageReady, imageInfo, flashNotice]);

  /* ---------------- AI: deteksi pelanggaran (Gemini) ---------------- */

  // API key & model pilihan otomatis tersimpan di localStorage setiap kali diubah.
  useEffect(() => {
    writeStorage(GEMINI_KEY_STORAGE, apiKey.trim());
  }, [apiKey]);

  useEffect(() => {
    if (aiModel) writeStorage(GEMINI_MODEL_STORAGE, aiModel);
  }, [aiModel]);

  // Simpan semua API key ke localStorage dan daftarkan provider saat berubah.
  useEffect(() => {
    try {
      writeStorage("visor-ai.api-keys", JSON.stringify(apiKeys));
    } catch {
      /* abaikan */
    }
    registerAllProviders(apiKeys);
    setProviderStatuses(getAvailableProviderIds().map(p => ({
      ...p,
      hasKey: !!apiKeys[p.id],
    })));
  }, [apiKeys]);

  // Update routing mode di router.
  useEffect(() => {
    apiRouter.setMode(routingMode);
  }, [routingMode]);

  // Refresh status provider & kuota secara berkala.
  useEffect(() => {
    const interval = setInterval(() => {
      setProviderStatuses(getAvailableProviderIds().map(p => {
        const status = quotaManager.getStatus(p.id);
        return {
          ...p,
          hasKey: !!apiKeys[p.id],
          isHealthy: status ? status.isEnabled && !status.isBlocked : false,
          remaining: status ? status.remaining : 0,
          limit: status ? status.limit : 0,
        };
      }));
    }, 10000);
    return () => clearInterval(interval);
  }, [apiKeys]);

  // Batalkan request yang masih berjalan saat komponen dilepas.
  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  /** Ambil canvas aktif sebagai JPEG base64 (tanpa prefix data URL). */
  const canvasToJpegBase64 = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) throw new Error("Canvas tidak tersedia.");

    // Turunkan resolusi bila terlalu besar agar payload & waktu respons wajar.
    const longest = Math.max(canvas.width, canvas.height);
    let source = canvas;
    if (longest > AI_MAX_SIDE) {
      const scale = AI_MAX_SIDE / longest;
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
    return { base64, width: source.width, height: source.height };
  }, []);

  /** Periksa kunci API dengan 1 request ringan (daftar model). */
  const checkKey = useCallback(async () => {
    const key = apiKey.trim();
    if (!key) {
      setAiError("Masukkan Gemini API Key terlebih dahulu.");
      return;
    }
    setCheckingKey(true);
    setAiError("");
    try {
      const model = await fetchBestModel(key);
      setAiModel((m) => m || model);
      flashNotice(`Key valid. Model aktif: ${model}.`);
    } catch (err) {
      setAiError(
        err?.message
          ? `Key tidak bisa dipakai: ${err.message}`
          : "Gagal memeriksa API Key. Periksa koneksi internet Anda.",
      );
    } finally {
      setCheckingKey(false);
    }
  }, [apiKey, flashNotice]);

  const scanViolations = useCallback(async () => {
    if (!imageReady) {
      setAiError("Muat gambar terlebih dahulu sebelum memindai.");
      return;
    }

    // Periksa apakah minimal satu provider memiliki API key
    const hasAnyKey = Object.values(apiKeys).some(k => k && k.trim());
    if (!hasAnyKey) {
      setAiError("Masukkan setidaknya satu API Key provider AI terlebih dahulu.");
      return;
    }

    setAiError("");
    setAiResult(null);
    setScanning(true);

    const controller = new AbortController();
    abortRef.current = controller;
    const timer = window.setTimeout(() => controller.abort(), AI_TIMEOUT);

    try {
      const { base64, width, height } = canvasToJpegBase64();

      // Gunakan universal media analyzer dengan auto rotation across providers
      const result = await universalMediaAnalyzer.analyzeImage(base64, {
        model: selectedProvider || undefined,
        maxTokens: 1024,
        temperature: 0.2,
      });

      const aiResultData = {
        text: result.text,
        violation: result.violation,
        model: result.model,
        provider: result.provider,
        at: new Date(),
        size: `${width}×${height}`,
        attempts: result.attempts,
        mode: result.mode,
      };
      setAiResult(aiResultData);

      // Run moderation decision engine
      try {
        const detectedObjects = extractDetectedObjects(result.text);
        const moderationDecision = decideModeration({
          aiText: result.text,
          aiViolation: result.violation,
          aiModel: result.model,
          detectedObjects,
          ocrText: "",
          aiReasoning: result.text,
        });
        setModerationResult(moderationDecision);
        setModerationHistory(prev => [...prev.slice(-9), moderationDecision]);
      } catch (modErr) {
        console.warn("Moderation engine error:", modErr);
      }

    } catch (err) {
      if (err?.name === "AbortError") {
        setAiError("Permintaan dibatalkan atau melebihi batas waktu 60 detik.");
      } else if (err instanceof TypeError) {
        setAiError("Tidak bisa menghubungi API provider. Periksa koneksi internet atau pemblokir (adblock/CORS).");
      } else {
        setAiError(err?.message || "Gagal memindai gambar.");
      }
    } finally {
      window.clearTimeout(timer);
      abortRef.current = null;
      setScanning(false);
    }
  }, [imageReady, apiKeys, selectedProvider, routingMode, canvasToJpegBase64]);

  /* ================================================================== */
  /* UI                                                                 */
  /* ================================================================== */

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 antialiased selection:bg-cyan-500/30">
      {/* Latar dekoratif */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-48 left-1/4 h-96 w-96 rounded-full bg-cyan-500/10 blur-[130px]" />
        <div className="absolute -bottom-48 right-1/4 h-96 w-96 rounded-full bg-indigo-500/10 blur-[130px]" />
      </div>

      <div className="relative mx-auto flex min-h-screen max-w-[1800px] flex-col px-3 py-4 lg:px-6">
        {/* ================= HEADER ================= */}
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-xl bg-gradient-to-br from-cyan-400 to-indigo-600 shadow-lg shadow-cyan-500/20">
              <ScanEye className="h-6 w-6 text-slate-950" strokeWidth={2.4} />
            </div>
            <div>
              <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight">
                visor-ai
                <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-cyan-300">beta</span>
              </h1>
              <p className="text-xs text-slate-400">Alat audit foto gelap — bongkar detail di area bayangan ekstrem.</p>
            </div>
          </div>

          {/* Mode pemilih media: Auto / Gambar / Video */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setMediaMode("auto")}
              className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                mediaMode === "auto"
                  ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-300"
                  : "border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300"
              }`}
              aria-pressed={mediaMode === "auto"}
              title="Tebak jenis media dari ekstensi URL">
              Auto
            </button>
            <button
              type="button"
              onClick={() => setMediaMode("image")}
              className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                mediaMode === "image"
                  ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-300"
                  : "border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300"
              }`}
              aria-pressed={mediaMode === "image"}>
              <Image className="h-3.5 w-3.5" />
              Gambar
            </button>
            <button
              type="button"
              onClick={() => setMediaMode("video")}
              className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                mediaMode === "video"
                  ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-300"
                  : "border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300"
              }`}
              aria-pressed={mediaMode === "video"}>
              <Play className="h-3.5 w-3.5" />
              Video
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium sm:flex ${
                imageInfo ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-slate-800 bg-slate-900/60 text-slate-500"
              }`}>
              {imageInfo ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
              {imageInfo ? "Canvas aman diedit" : "Belum ada gambar"}
            </span>
              {imageInfo ? (
                <span className="hidden items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 font-mono text-[11px] text-slate-400 md:flex">
                  <Eye className="h-3.5 w-3.5 text-cyan-400" />
                  {imageInfo.kind === "video" ? <Play className="h-3.5 w-3.5" /> : <Image className="h-3.5 w-3.5" />}
                  {mediaKind === "video" ? `Video ${imageInfo.width}×${imageInfo.height}` : `${imageInfo.width}×${imageInfo.height}`} px
                </span>
              ) : null}
            <button
              type="button"
              onClick={downloadResult}
              disabled={!imageReady}
              className="flex items-center gap-2 rounded-lg bg-cyan-500 px-3.5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-40">
              <Download className="h-4 w-4" />
              Ekspor PNG
            </button>
            {mediaKind === "video" && convertedVideoUrl && (
              <button
                type="button"
                onClick={() => {
                  const link = document.createElement("a");
                  link.download = `${(imageInfo?.name || "video").replace(/\.[^.]+$/, "")}-converted.mp4`;
                  link.href = convertedVideoUrl;
                  link.click();
                  flashNotice("Video MP4 diunduh.");
                }}
                disabled={!imageReady}
                className="flex items-center gap-2 rounded-lg bg-emerald-500 px-3.5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40">
                <Download className="h-4 w-4" />
                Unduh MP4
              </button>
            )}
          </div>
        </header>

        {/* ================= BANNERS ================= */}
        {error && (
          <div className="mb-3 flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-200">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <p className="flex-1">{error}</p>
            <button type="button" onClick={() => setError("")} className="rounded p-1 text-red-300 transition hover:bg-red-500/20" aria-label="Tutup pesan">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {notice && (
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-sm text-emerald-200">
            <Check className="h-4 w-4" />
            {notice}
          </div>
        )}

        {/* ================= LAYOUT ================= */}
        <div className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_400px]">
          {/* ---------- PANEL KIRI: KANVAS ---------- */}
          <section className="flex min-h-[440px] flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/40 backdrop-blur lg:h-[calc(100vh-116px)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-slate-200">{imageInfo ? imageInfo.name : "Kanvas"}</p>
                <p className="font-mono text-[11px] text-slate-500">
                  Zoom {zoom}% · {invert ? "Invert ON" : "Warna normal"} · {imageInfo ? `${imageInfo.width}×${imageInfo.height}` : "—"}
                </p>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleRefresh}
                  disabled={isLoading || !imageInfo}
                  className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-30"
                  aria-label="Muat ulang media"
                  title="Muat ulang media terakhir">
                  <RotateCcw className="h-4 w-4" />
                </button>
                <span className="mx-1 h-5 w-px bg-slate-800" />
                <button
                  type="button"
                  onClick={() => setZoom((z) => clamp(z - 25, 50, 400))}
                  disabled={!imageReady}
                  className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-30"
                  aria-label="Perkecil">
                  <ZoomOut className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(100)}
                  disabled={!imageReady}
                  className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-30">
                  {zoom}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => clamp(z + 25, 50, 400))}
                  disabled={!imageReady}
                  className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-30"
                  aria-label="Perbesar">
                  <ZoomIn className="h-4 w-4" />
                </button>
                <span className="mx-1 h-5 w-px bg-slate-800" />
                <button
                  type="button"
                  onMouseDown={() => imageReady && setCompare(true)}
                  onMouseUp={() => setCompare(false)}
                  onMouseLeave={() => setCompare(false)}
                  onTouchStart={() => imageReady && setCompare(true)}
                  onTouchEnd={() => setCompare(false)}
                  disabled={!imageReady}
                  className={`hidden rounded-md border px-2 py-1.5 text-xs font-medium transition sm:block ${
                    compare ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-300" : "border-slate-700 bg-slate-900 text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300"
                  } disabled:opacity-30`}>
                  Tahan: asli
                </button>

                {/* Kontrol video (hanya ditampilkan saat media adalah video) */}
                {mediaKind === "video" && (
                  <>
                    <span className="mx-1 h-5 w-px bg-slate-800" />
                    <button
                      type="button"
                      onClick={() => {
                        const v = videoRef.current;
                        if (v) {
                          v.play().catch((err) => {
                            const isDecodeErr = v.error?.code === MediaError.MEDIA_ERR_DECODE;
                            const isSrcErr = v.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED;
                            if ((isDecodeErr || isSrcErr) && v.src !== lastLoadedUrlRef.current) {
                              // Coba fallback ke URL asli dengan crossOrigin
                              v.crossOrigin = "anonymous";
                              v.src = lastLoadedUrlRef.current;
                              v.load();
                              v.play().catch((e) => {
                                setNotice(`Play gagal: ${e?.name || e?.message || e}. Codec mungkin tidak didukung (H.265/HEVC).`);
                              });
                            } else {
                              setNotice(`Play gagal: ${err?.name || err?.message || err}. ${isDecodeErr ? 'Codec mungkin H.265/HEVC tidak didukung.' : ''}`);
                            }
                          });
                        }
                      }}
                      disabled={!imageReady}
                      className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-30"
                      aria-label="Putar video">
                      <Play className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => videoRef.current?.pause()}
                      disabled={!imageReady}
                      className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-30"
                      aria-label="Jeda video">
                      <Pause className="h-4 w-4" />
                    </button>
                    <input
                      type="range"
                      min="0"
                      max={Number.isFinite(videoMeta.duration) && videoMeta.duration > 0 ? videoMeta.duration : 1}
                      value={Math.min(videoMeta.currentTime, Number.isFinite(videoMeta.duration) ? videoMeta.duration : 0)}
                      step="0.1"
                      disabled={!imageReady || mediaKind !== "video"}
                      onChange={(e) => {
                        const v = videoRef.current;
                        if (v) v.currentTime = Number(e.target.value);
                      }}
                      className="w-24 h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-cyan-500 disabled:opacity-30"
                      aria-label="Seek video"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const v = videoRef.current;
                        if (v) v.muted = !v.muted;
                        setVideoMeta((p) => ({ ...p, muted: v.muted }));
                      }}
                      disabled={!imageReady}
                      className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-30"
                      aria-label="Matikan/Nyalakan suara">
                      <Volume2 className="h-4 w-4" />
                    </button>
                    <span className="text-[10px] text-slate-500 w-12 text-right">
                      {videoMeta.duration ? `${Math.floor(videoMeta.currentTime)}/${Math.floor(videoMeta.duration)}` : "—"}
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Stage */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
              onClick={() => !imageReady && !isLoading && fileInputRef.current?.click()}
              className={`relative flex flex-1 items-start justify-center overflow-auto p-4 ${dragOver ? "bg-cyan-500/5 ring-2 ring-inset ring-cyan-500/40" : ""} ${!imageReady ? "cursor-pointer" : ""}`}
              style={{
                backgroundImage:
                  "linear-gradient(45deg, #0b1220 25%, transparent 25%), linear-gradient(-45deg, #0b1220 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #0b1220 75%), linear-gradient(-45deg, transparent 75%, #0b1220 75%)",
                backgroundSize: "22px 22px",
                backgroundPosition: "0 0, 0 11px, 11px -11px, -11px 0px",
              }}>
              <canvas
                ref={canvasRef}
                className={`h-auto rounded-lg bg-slate-950 shadow-2xl shadow-black/60 ring-1 ring-slate-800 ${imageReady ? "block" : "hidden"}`}
                style={{ width: `${zoom}%`, minWidth: "120px", transition: "width 160ms ease-out" }}
              />
              <video
                ref={videoRef}
                className="hidden"
                playsInline
                muted
                preload="metadata"
              />

              {/* Placeholder */}
              {!imageReady && !isLoading && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
                  <div className="grid h-16 w-16 place-items-center rounded-2xl border border-slate-800 bg-slate-900/80">{dragOver ? <ImageOff className="h-7 w-7 text-cyan-400" /> : <Upload className="h-7 w-7 text-slate-500" />}</div>
                  <div>
                    <p className="text-sm font-medium text-slate-300">Tarik gambar ke sini, tempel dengan Ctrl+V, atau pilih sumber di panel kanan</p>
                    <p className="mt-1 text-xs text-slate-500">PNG · JPG · WEBP · GIF · AVIF (gambar, maks. 25 MB) · MP4 · WEBM · MOV (video, maks. 100 MB)</p>
                  </div>
                </div>
              )}

              {/* Loading */}
              {isLoading || ffmpegLoading ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/60 backdrop-blur-sm">
                  <Loader2 className="h-7 w-7 animate-spin text-cyan-400" />
                  <p className="text-sm text-slate-300">
                    {ffmpegLoading ? `Mengonversi video… ${ffmpegProgress}%` : "Memuat media…"}
                  </p>
                  {ffmpegLoading && ffmpegProgress > 0 && (
                    <div className="w-48 h-1.5 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-cyan-500"
                        style={{ width: `${ffmpegProgress}%` }}
                      />
                    </div>
                  )}
                </div>
              ) : null}

              {/* Badge mode asli */}
              {compare && imageReady && <div className="pointer-events-none absolute left-6 top-6 rounded-md bg-cyan-500 px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-slate-950">Asli</div>}
            </div>
          </section>

          {/* ---------- PANEL KANAN: KONTROL ---------- */}
          <aside className="flex flex-col gap-3 lg:h-[calc(100vh-116px)] lg:overflow-y-auto lg:pr-1">
            {/* Sumber gambar */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-3.5 backdrop-blur">
              <h2 className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-slate-200">
                <Link2 className="h-4 w-4 text-cyan-400" />
                Sumber Gambar
              </h2>

              <form onSubmit={handleLoadUrl} className="space-y-2">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    onPaste={(e) => {
                      // Hilangkan baris baru / spasi dari teks yang ditempel agar
                      // URL panjang tidak terpotong atau jadi tidak valid.
                      const text = e.clipboardData?.getData("text") || "";
                      if (!text) return;
                      e.preventDefault();
                      const clean = text.replace(/\s+/g, "").trim();
                      setUrlInput(clean);
                      setError("");
                    }}
                    placeholder="https://contoh.com/foto-gelap.jpg"
                    spellCheck={false}
                    autoComplete="off"
                    maxLength={2048}
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
                  />
                  <button type="submit" disabled={isLoading || !urlInput.trim()} className="rounded-lg bg-slate-100 px-3 py-1.5 text-sm font-semibold text-slate-900 transition hover:bg-white disabled:opacity-50">
                    {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Muat"}
                  </button>
                </div>

                <Toggle
                  checked={useProxy}
                  onChange={setUseProxy}
                  label="Proxy otomatis"
                  hint="Saat aktif, URL yang diblokir CORS dimuat lewat serverless proxy (Vercel) atau layanan cadangan agar pikselnya bisa dibaca & diedit di canvas. Rute yang berhasil disimpan per host supaya load berikutnya tidak mengulang request yang gagal."
                />

                {/* Mode muat: Auto (otomatis saat URL diubah) atau Manual (tombol Muat) */}
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setLoadMode("auto")}
                    className={`flex-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                      loadMode === "auto"
                        ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-300"
                        : "border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300"
                    }`}
                    aria-pressed={loadMode === "auto"}>
                    Auto
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoadMode("manual")}
                    className={`flex-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                      loadMode === "manual"
                        ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-300"
                        : "border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300"
                    }`}
                    aria-pressed={loadMode === "manual"}>
                    Manual
                  </button>
                </div>
              </form>

              <div className="my-2.5 h-px bg-slate-800" />

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-sm font-medium text-slate-200 transition hover:border-cyan-500/60 hover:text-cyan-300">
                  <Upload className="h-4 w-4" />
                  Unggah
                </button>
                <button
                  type="button"
                  onClick={pasteFromClipboard}
                  disabled={pasting}
                  className="flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-sm font-medium text-slate-200 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-50">
                  {pasting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clipboard className="h-4 w-4" />}
                  Paste
                </button>
              </div>
              <p className="mt-1.5 text-center text-[11px] text-slate-500">
                atau tekan <kbd className="rounded border border-slate-700 bg-slate-800 px-1 font-mono text-[10px]">Ctrl</kbd> + <kbd className="rounded border border-slate-700 bg-slate-800 px-1 font-mono text-[10px]">V</kbd>
              </p>

              <input ref={fileInputRef} type="file" accept="image/*,video/*" onChange={handleFileInput} className="hidden" />
            </div>

            {/* Slider */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-3.5 backdrop-blur">
              <div className="mb-2.5 flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                  <SlidersHorizontal className="h-4 w-4 text-cyan-400" />
                  Manipulasi Ekstrem
                </h2>
                {hasChanges && <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-300">diedit</span>}
              </div>

              <div className="space-y-2">
                <Slider icon={Sun} label="Brightness" value={brightness} min={0} max={1000} step={1} suffix="%" tone="text-amber-400" onChange={setBrightness} disabled={!imageReady} />
                <Slider icon={Contrast} label="Contrast" value={contrast} min={0} max={1000} step={1} suffix="%" tone="text-fuchsia-400" onChange={setContrast} disabled={!imageReady} />
                <Slider icon={Sparkles} label="Gamma / Exposure" value={gamma} min={0.1} max={4} step={0.05} suffix="×" tone="text-cyan-400" onChange={setGamma} disabled={!imageReady} />
                <Slider icon={ZoomIn} label="Zoom Kanvas" value={zoom} min={50} max={400} step={5} suffix="%" tone="text-emerald-400" onChange={setZoom} disabled={!imageReady} />
              </div>

              <div className="mt-2.5 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setInvert((v) => !v)}
                  disabled={!imageReady}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-2.5 py-2 text-sm font-medium transition disabled:opacity-40 ${
                    invert ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-300" : "border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300"
                  }`}>
                  <Contrast className="h-4 w-4" />
                  {invert ? "Invert: ON" : "Invert Warna"}
                </button>
                <button
                  type="button"
                  onClick={resetAll}
                  className="flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-sm font-medium text-slate-200 transition hover:border-rose-500/60 hover:text-rose-300">
                  <RotateCcw className="h-4 w-4" />
                  Reset
                </button>
                {mediaKind === "video" && (
                  <Toggle
                    checked={autoDownloadVideo}
                    onChange={setAutoDownloadVideo}
                    label="Unduh otomatis"
                    hint="Unduh MP4 hasil konversi otomatis setelah video siap."
                    disabled={!imageReady}
                    icon={Download}
                  />
                )}
              </div>
            </div>

            {/* ============ AI: Deteksi Pelanggaran ============ */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-3.5 backdrop-blur">
              <div className="mb-2.5 flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                  <BrainCircuit className="h-4 w-4 text-cyan-400" />
                  Deteksi Pelanggaran
                  <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-slate-400">AI</span>
                </h2>
                {apiKey.trim() && (
                  <span className="flex items-center gap-1 text-[10px] font-medium text-emerald-400">
                    <Lock className="h-3 w-3" />
                    tersimpan
                  </span>
                )}
              </div>

              {/* API Key */}
              <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
                Gemini API Key
                {keyLocked && (
                  <span className="rounded border border-slate-700 bg-slate-800 px-1 py-0 text-[9px] font-semibold uppercase tracking-wide text-slate-300">terkunci</span>
                )}
              </label>
              <div className="flex gap-1.5">
                <div className="relative min-w-0 flex-1">
                  <KeyRound className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  <input
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    onChange={keyLocked ? undefined : (e) => setApiKey(e.target.value)}
                    readOnly={keyLocked}
                    placeholder="AIza... atau AQ..."
                    autoComplete="off"
                    spellCheck={false}
                    className={`w-full rounded-lg border py-1.5 pl-7 pr-7 font-mono text-xs outline-none transition focus:ring-2 focus:ring-cyan-500/20 ${
                      keyLocked
                        ? "cursor-not-allowed border-slate-800 bg-slate-900/60 text-slate-500"
                        : "border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-600 focus:border-cyan-500"
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-500 transition hover:text-cyan-300"
                    aria-label={showKey ? "Sembunyikan API Key" : "Tampilkan API Key"}>
                    {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setKeyLocked((v) => !v)}
                  className={`flex items-center gap-1 rounded-lg border px-2 text-xs font-medium transition ${
                    keyLocked
                      ? "border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300"
                      : "border-cyan-500/60 bg-cyan-500/15 text-cyan-300"
                  }`}
                  aria-label={keyLocked ? "Buka kunci API Key" : "Kunci API Key"}>
                  {keyLocked ? <LockOpen className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                  <span className="hidden sm:inline">{keyLocked ? "Buka" : "Kunci"}</span>
                </button>
                {apiKey && (
                  <button
                    type="button"
                    onClick={() => setApiKey("")}
                    disabled={keyLocked}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2 text-slate-400 transition hover:border-rose-500/60 hover:text-rose-300 disabled:opacity-40"
                    aria-label="Hapus API Key">
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={checkKey}
                disabled={checkingKey || !apiKey.trim()}
                className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-40">
                {checkingKey ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
                Periksa API Key
              </button>
              <p className="mt-1 text-[10px] leading-snug text-slate-500">
                Disimpan otomatis di <span className="text-slate-400">localStorage</span> browser ini. Key dikirim langsung dari browser ke Google — jangan pakai key produksi.
              </p>

              {/* ============ Multi-Provider API Keys ============ */}
              <details className="mt-2.5 rounded-lg border border-slate-800 bg-slate-900/30 overflow-hidden">
                <summary className="flex items-center justify-between gap-2 px-2.5 py-1.5 cursor-pointer text-xs font-medium text-slate-400 hover:text-slate-200">
                  <span>🔑 Provider API Keys Tambahan</span>
                  <span className="text-slate-500">▼</span>
                </summary>
                <div className="px-2.5 pb-2 space-y-2">
                  <label className="flex items-center gap-1.5 text-[10px] font-medium text-slate-400">
                    Mode Routing
                    <select
                      value={routingMode}
                      onChange={(e) => setRoutingMode(e.target.value)}
                      className="ml-auto rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-200 outline-none focus:border-cyan-500">
                      <option value="auto">AUTO (Free)</option>
                      <option value="fast">FAST</option>
                      <option value="accuracy">ACCURACY</option>
                      <option value="balanced">BALANCED</option>
                    </select>
                  </label>

                  {providerStatuses.map((p) => (
                    <div key={p.id} className="flex items-center gap-1.5">
                      <input
                        type="password"
                        value={apiKeys[p.id] || ""}
                        onChange={(e) => setApiKeys(prev => ({ ...prev, [p.id]: e.target.value }))}
                        placeholder={`Key ${p.name}…`}
                        disabled={!p.hasKey && routingMode === "auto"}
                        className={`flex-1 rounded bg-slate-950 border border-slate-700 px-2 py-1 font-mono text-xs outline-none focus:border-cyan-500/20 ${!p.hasKey ? "text-slate-500 placeholder:text-slate-600" : "text-slate-200"}`} />
                      <span className={`text-[9px] px-1.5 py-0.5 rounded ${p.hasKey ? "bg-emerald-500/10 text-emerald-300 border border-emerald-500/20" : "bg-slate-800 text-slate-500 border border-slate-700"}`}>
                        {p.hasKey ? "✓ tersimpan" : "kosong"}
                      </span>
                    </div>
                  ))}

                  <label className="flex items-center gap-1.5 text-[10px] font-medium text-slate-400">
                    Provider Prioritas
                    <select
                      value={selectedProvider || ""}
                      onChange={(e) => setSelectedProvider(e.target.value || null)}
                      className="ml-auto rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-200 outline-none focus:border-cyan-500">
                      <option value="">Otomatis (rotate)</option>
                      {providerStatuses.filter(p => p.hasKey).map(p => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </label>

                  <p className="text-[10px] leading-snug text-slate-500">
                    API key hanya ada di browser, tidak dikirim ke server, tidak muncul di kode. Mode AUTO memutar provider yang tersedia saat kuota habis.
                  </p>
                </div>
              </details>

              {/* Tombol scan */}
              <button
                type="button"
                onClick={scanViolations}
                disabled={scanning || !imageReady}
                className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-cyan-500 to-indigo-500 px-3 py-2 text-sm font-semibold text-slate-950 shadow-lg shadow-cyan-500/10 transition hover:from-cyan-400 hover:to-indigo-400 disabled:cursor-not-allowed disabled:from-slate-700 disabled:to-slate-700 disabled:text-slate-400 disabled:shadow-none">
                {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkle className="h-4 w-4" />}
                {scanning ? "AI sedang memeriksa…" : "Scan Pelanggaran (AI)"}
              </button>

              {/* Loading */}
              {scanning && (
                <div className="mt-2.5 overflow-hidden rounded-xl border border-cyan-500/30 bg-cyan-500/5">
                  <div className="flex items-center gap-2.5 px-3 py-2.5 text-xs text-cyan-200">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-cyan-400" />
                    <div>
                      <p className="font-medium">Menganalisis area gelap & samar…</p>
                      <p className="mt-0.5 text-[10px] text-slate-500">Gambar yang sudah diterangkan dikirim ke Gemini.</p>
                    </div>
                  </div>
                  <div className="h-0.5 w-full bg-slate-800">
                    <div className="h-full w-1/3 animate-pulse bg-cyan-400" />
                  </div>
                </div>
              )}

              {/* Error AI */}
              {aiError && !scanning && (
                <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <p className="flex-1 break-words">{aiError}</p>
                  <button type="button" onClick={() => setAiError("")} className="text-amber-300 hover:text-amber-100" aria-label="Tutup error">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

{/* Hasil */}
              {aiResult && !scanning && (
                <div className="mt-2.5 space-y-3">
                  {/* Moderation Decision Card */}
                  {moderationResult && (
                    <div className={`rounded-xl border px-3 py-2.5 ${
                      moderationResult.warna === "red" ? "border-red-500/40 bg-red-500/10" :
                      moderationResult.warna === "yellow" ? "border-amber-500/40 bg-amber-500/10" :
                      "border-emerald-500/40 bg-emerald-500/10"
                    }`}>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <p className={`flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide ${
                          moderationResult.warna === "red" ? "text-red-300" :
                          moderationResult.warna === "yellow" ? "text-amber-300" :
                          "text-emerald-300"
                        }`}>
                          {moderationResult.warna === "red" && <AlertCircle className="h-4 w-4" />}
                          {moderationResult.warna === "yellow" && <AlertTriangle className="h-4 w-4" />}
                          {moderationResult.warna === "green" && <CircleCheck className="h-4 w-4" />}
                          {moderationResult.status}
                        </p>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] text-slate-500">{aiResult.size}</span>
                          <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider ${
                            moderationResult.warna === "red" ? "bg-red-500/20 text-red-300" :
                            moderationResult.warna === "yellow" ? "bg-amber-500/20 text-amber-300" :
                            "bg-emerald-500/20 text-emerald-300"
                          }`}>
                            {moderationResult.confidence}%
                          </span>
                        </div>
                      </div>

                      {moderationResult.kategori && (
                        <div className="mb-1.5 flex flex-wrap gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium bg-slate-800/50 text-slate-300">
                            <Shield className="h-2.5 w-2.5" />
                            {moderationResult.kategori}
                          </span>
                          {moderationResult.label && (
                            <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium ${
                              moderationResult.warna === "red" ? "bg-red-500/20 text-red-300" :
                              moderationResult.warna === "yellow" ? "bg-amber-500/20 text-amber-300" :
                              "bg-emerald-500/20 text-emerald-300"
                            }`}>
                              {moderationResult.label}
                            </span>
                          )}
                        </div>
                      )}

                      <div className="mb-1.5 text-xs leading-relaxed">
                        <p className="font-medium text-slate-300 mb-0.5">Alasan:</p>
                        <p className={`whitespace-pre-wrap break-words text-slate-200 ${moderationResult.warna === "red" ? "text-red-100" : moderationResult.warna === "yellow" ? "text-amber-100" : "text-emerald-100"}`}>
                          {moderationResult.alasan}
                        </p>
                      </div>

                      {moderationResult.bukti && moderationResult.bukti.length > 0 && (
                        <details className="group">
                          <summary className="cursor-pointer flex items-center gap-1 text-xs text-slate-400 hover:text-slate-300">
                            <AlertTriangle className="h-3 w-3" />
                            Bukti & Detail ({moderationResult.bukti.length})
                            <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                          </summary>
                          <ul className="mt-1.5 ml-4 list-disc space-y-1 text-[10px] text-slate-300">
                            {moderationResult.bukti.map((b, i) => (
                              <li key={i} className="text-slate-200">{b}</li>
                            ))}
                          </ul>
                        </details>
                      )}

                      {moderationResult.perlu_review && (
                        <p className="mt-1.5 flex items-center gap-1 text-[10px] text-amber-300">
                          <AlertTriangle className="h-3 w-3" />
                          Perlu tinjauan manual — keputusan belum final.
                        </p>
                      )}

                      {moderationResult.prioritas === "tinggi" && (
                        <p className="mt-1.5 flex items-center gap-1 text-[10px] text-red-300">
                          <AlertTriangle className="h-3 w-3" />
                          <strong>Prioritas Tinggi:</strong> Eskalasi otomatis direkomendasikan.
                        </p>
                      )}
                    </div>
                  )}

                  {/* Raw AI Response (collapsible) */}
                  <details className="group">
                    <summary className="cursor-pointer flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-300">
                      <Info className="h-3 w-3" />
                      Respons AI Mentah ({aiResult.text.length} karakter)
                      <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                    </summary>
                    <div className="mt-1.5 max-h-56 overflow-y-auto pr-1 rounded border border-slate-800 bg-slate-950 p-2">
                      <p className={`whitespace-pre-wrap break-words text-xs leading-relaxed ${aiResult.violation ? "text-red-100" : "text-emerald-100"}`}>{aiResult.text}</p>
                    </div>
                  </details>

                  <div className="mt-2 flex items-center justify-between border-t border-white/5 pt-1.5">
                    <span className="text-[10px] text-slate-500">Gemini · {aiResult.model} · {aiResult.at.toLocaleTimeString("id-ID")}</span>
                    <button type="button" onClick={scanViolations} className="text-[10px] font-medium text-slate-400 transition hover:text-cyan-300">
                      Scan ulang
                    </button>
                  </div>
                </div>
              )}

              {!imageReady && !aiResult && !aiError && <p className="mt-2 text-center text-[11px] text-slate-500">Muat gambar untuk mengaktifkan pemindaian.</p>}
            </div>

            {/* Tips */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/30 p-3.5 text-xs leading-relaxed text-slate-400">
              <p className="mb-1.5 flex items-center gap-2 font-semibold text-slate-300">
                <Info className="h-3.5 w-3.5 text-cyan-400" />
                Tips audit foto gelap
              </p>
              <ul className="list-inside list-disc space-y-1 text-slate-500">
                <li>
                  Naikkan <span className="text-slate-300">Gamma</span> dulu (1.5–3.0) agar bayangan pekat terbuka sebelum menambah Brightness.
                </li>
                <li>Brightness tinggi tanpa Gamma membuat noise lebih terlihat.</li>
                <li>Invert membantu memeriksa artefak kompresi di area hitam.</li>
                <li>Jika canvas kosong / error CORS, hidupkan "Proxy otomatis" atau unggah file lokal.</li>
              </ul>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
