/* ================================================================== */
/* PETA PUSAT                                                          */
/* ================================================================== */
/* Semua keputusan "media ini gambar atau video", "sumber mana yang    */
/* dicoba lebih dulu", dan "model AI mana yang dipakai" dipusatkan    */
/* di sini supaya tidak ada tebakan yang tersebar di beberapa file.   */
/* Peta ini juga dipakai untuk menghemat request: rute yang pernah    */
/* berhasil disimpan per host, dan daftar model AI diambil satu kali  */
/* lalu dipetakan, bukan mencoba model satu per satu.                  */
/* ================================================================== */

/* ------------------------------------------------------------------ */
/* 1) JENIS MEDIA BERDASARKAN EKSTENSI                                 */
/* ------------------------------------------------------------------ */

/** Peta ekstensi -> jenis media. */
export const EXT_KIND = {
  jpg: "image",
  jpeg: "image",
  jpe: "image",
  jfif: "image",
  png: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  avif: "image",
  svg: "image",
  ico: "image",
  tif: "image",
  tiff: "image",
  heic: "image",
  mp4: "video",
  m4v: "video",
  webm: "video",
  mov: "video",
  ogv: "video",
  ogg: "video",
  mkv: "video",
  avi: "video",
  mpeg: "video",
  mpg: "video",
  "3gp": "video",
};

/**
 * Tentukan jenis media dari URL (data/blob/http).
 * Ekstensi dibaca dari path saja, bukan query, supaya "?file=.jpg"
 * atau param token tidak membuat salah klasifikasi.
 */
export function kindFromUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "image";

  const dataMatch = /^data:(image|video)\//i.exec(raw);
  if (dataMatch) return dataMatch[1].toLowerCase();

  let path = raw;
  try {
    path = new URL(raw).pathname;
  } catch {
    path = raw.split("?")[0].split("#")[0];
  }

  // Beberapa host menyisipkan ekstensi di tengah nama file (contoh:
  // .../file.mp4_272011_w360br1000000crf24h264B), jadi cek semua ekstensi
  // video dalam segmen terakhir path, bukan hanya ekstensi terahir.
  const lastSegment = (path.split("/").pop() || "").toLowerCase();
  for (const [ext, kind] of Object.entries(EXT_KIND)) {
    if (kind === "video" && lastSegment.includes(`.${ext}`)) {
      return "video";
    }
  }

  const ext = (path.split(".").pop() || "").toLowerCase();
  return EXT_KIND[ext] || "image";
}

/* ------------------------------------------------------------------ */
/* 2) RUTE PEMUATAN (proxy)                                            */
/* ------------------------------------------------------------------ */

/**
 * Peta rute proxy. `build` menerima URL target dan mengembalikan URL
 * sumber yang dipakai browser. `imagesOnly` = hanya untuk gambar.
 * Urutan array = prioritas; yang paling hemat request di awal.
 */
export const PROXY_ROUTES = [
  {
    id: "local",
    label: "proxy lokal (dev server)",
    build: (target) => `/__img?url=${encodeURIComponent(target)}`,
  },
  {
    id: "api",
    label: "proxy serverless",
    build: (target) => `/api/img?url=${encodeURIComponent(target)}`,
  },
  {
    id: "corsproxy",
    label: "corsproxy.io",
    build: (target) => `https://corsproxy.io/?url=${encodeURIComponent(target)}`,
  },
  {
    id: "allorigins",
    label: "allorigins",
    build: (target) => `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`,
  },
  {
    id: "codetabs",
    label: "codetabs",
    build: (target) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}`,
  },
  {
    id: "weserv",
    label: "images.weserv.nl",
    imagesOnly: true,
    build: (target) =>
      `https://images.weserv.nl/?url=${target.replace(/^https?:\/\//i, "")}&output=jpg`,
  },
];

const ROUTE_CACHE_KEY = "visor-ai.route-cache";

const readRouteCache = () => {
  try {
    const raw = window.localStorage.getItem(ROUTE_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

const writeRouteCache = (cache) => {
  try {
    window.localStorage.setItem(ROUTE_CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* abaikan — cache hanya optimalisasi */
  }
};

/** Host dari URL, dipakai sebagai kunci cache rute. */
export function hostOf(url) {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

/** Rute yang terakhir berhasil untuk host ini (kalau ada). */
export function cachedRouteId(url) {
  const host = hostOf(url);
  if (!host) return null;
  const id = readRouteCache()[host];
  return PROXY_ROUTES.some((r) => r.id === id) ? id : null;
}

/** Simpan rute yang berhasil agar load berikutnya cukup 1 request. */
export function rememberRoute(url, routeId) {
  const host = hostOf(url);
  if (!host) return;
  const cache = readRouteCache();
  cache[host] = routeId;
  writeRouteCache(cache);
}

/**
 * Susun daftar sumber yang dicoba berurutan.
 * - Data/blob URL dipakai langsung.
 * - "langsung" (tanpa proxy) selalu dicoba pertama; kalau server menolak CORS
 *   dan proxy diizinkan, baru lanjut ke proxy.
 * - Rute proxy yang pernah berhasil untuk host yang sama dicoba paling depan
 *   (hemat request: untuk host yang butuh proxy, load berikutnya cukup 1
 *   request tanpa mencoba URL langsung yang sudah pasti ditolak).
 * - Proxy lokal hanya ada di dev/preview, jadi tidak dicoba di produksi.
 */
export function buildSources(raw, { useProxy = true, kind = "image" } = {}) {
  const rawStr = String(raw || "").trim();
  if (/^(data|blob):/i.test(rawStr)) return [{ id: "data", label: "lokal", url: rawStr }];

  const direct = { id: "direct", label: "langsung", url: rawStr };
  if (!useProxy) return [direct];

  const isDev = typeof import.meta !== "undefined" && import.meta.env?.DEV;
  const routes = PROXY_ROUTES.filter((r) => {
    if (r.id === "local" && !isDev) return false; // /__img hanya ada di dev
    if (r.imagesOnly && kind !== "image") return false;
    return true;
  });

  const preferredId = cachedRouteId(rawStr);
  const ordered = preferredId
    ? [...routes.filter((r) => r.id === preferredId), ...routes.filter((r) => r.id !== preferredId)]
    : routes;

  const proxySources = ordered.map((r) => ({ id: r.id, label: r.label, url: r.build(rawStr) }));

  // Rute yang sudah pernah berhasil untuk host ini: pakai duluan (1 request).
  // Kalau host belum pernah dicoba: coba URL langsung dulu (1 request).
  const preferred = proxySources.find((s) => s.id === preferredId);
  if (preferred) return [preferred, ...proxySources.filter((s) => s !== preferred), direct];

  return [direct, ...proxySources];
}

/* ------------------------------------------------------------------ */
/* 3) MODEL AI (Gemini) — dipetakan sekali, bukan ditebak beruntun    */
/* ------------------------------------------------------------------ */

export const GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";
export const MODEL_LIST_CACHE_KEY = "visor-ai.gemini-model-list";
export const MODEL_LIST_TTL = 24 * 60 * 60 * 1000;

/** Model cadangan bila daftar model tidak bisa diambil. */
export const AI_MODEL_FALLBACK = [
  "gemini-flash-latest",
  "gemini-flash-lite-latest",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
];

/** Model yang jelas bukan model chat/analisis. */
const NON_CHAT = /embedding|aqa|imagen|veo|tts|vision-model|live|computer-use/i;

/**
 * Skor model: makin tinggi makin dipilih.
 *FLASH > FLASH-LITE > PRO > lainnya, alias "-latest" di cavaangi.
 */
export function scoreModel(name) {
  const n = String(name || "").toLowerCase();
  if (!n || NON_CHAT.test(n)) return -1;

  let score = 1;
  if (/\bflash\b/.test(n)) score = 30;
  else if (/flash-lite/.test(n)) score = 26;
  else if (/\bpro\b/.test(n)) score = 18;

  if (/-latest/.test(n)) score += 12;

  const v = /(\d+)(?:\.(\d+))?/.exec(n);
  if (v) score += Number(v[1]) * 5 + (Number(v[2] || 0) || 0);

  if (/preview|experimental|exp\b|-it\b/.test(n)) score -= 8;
  return score;
}

/**
 * Pilih model terbaik dari daftar model yang dikembalikan Gemini.
 * Input: array objek model API (atau array nama model).
 */
export function pickBestModel(models) {
  if (!Array.isArray(models) || !models.length) return null;

  const scored = models
    .map((m) => {
      const name = typeof m === "string" ? m : m?.name || "";
      const id = name.replace(/^models\//, "");
      const methods = typeof m === "string" ? null : m?.supportedGenerationMethods;
      if (methods && !methods.includes("generateContent")) return null;
      const s = scoreModel(id);
      return s < 0 ? null : { id, score: s };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  return scored.length ? scored[0].id : null;
}

/** Cache daftar model agar tidak diambil ulang tiap scan. */
export function readModelListCache() {
  try {
    const raw = window.localStorage.getItem(MODEL_LIST_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.at || Date.now() - parsed.at > MODEL_LIST_TTL) return null;
    return Array.isArray(parsed.models) ? parsed.models : null;
  } catch {
    return null;
  }
}

export function writeModelListCache(models) {
  try {
    window.localStorage.setItem(
      MODEL_LIST_CACHE_KEY,
      JSON.stringify({ at: Date.now(), models }),
    );
  } catch {
    /* abaikan */
  }
}
