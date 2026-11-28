/* ================================================================== */
/* VERCEL SERVERLESS PROXY — /api/img                                 */
/* ================================================================== */
/* Digunakan di produksi (Vercel) sebagai pengganti /__img dev proxy. */
/* Mengambil media dari server asli dan meneruskannya dengan header   */
/* CORS sehingga piksel/frame bisa dibaca oleh canvas di browser.     */
/*                                                                     */
/* Pemakaian: GET /api/img?url=https%3A%2F%2Fcontoh.com%2Fmedia.mp4   */
/* ================================================================== */

/** Batas durasi fetch upstream (ms). */
const UPSTREAM_TIMEOUT = 20000;

/**
 * Buffer 4.5MB adalah batas response serverless Vercel. Video yang lebih
 * besar harus di-stream, bukan di-buffer utuh.
 */
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

export default async function handler(req, res) {
  const { url } = req.query;

  if (!url || typeof url !== "string" || !/^https?:\/\//i.test(url)) {
    res.status(400).json({ error: "Parameter 'url' wajib berupa URL http(s)." });
    return;
  }

  const baseHeaders = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 VisorAI/1.0",
    Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,video/*,*/*;q=0.8",
    "Accept-Language": "id-ID,id;q=0.9,en;q=0.8",
    ...(req.headers.range ? { Range: req.headers.range } : {}),
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT);

    let upstream = await fetch(url, {
      headers: baseHeaders,
      redirect: "follow",
      signal: controller.signal,
    });

    // Beberapa CDN menolak tanpa Referer/Origin.
    if (!upstream.ok) {
      const { origin } = new URL(url);
      upstream = await fetch(url, {
        headers: { ...baseHeaders, Referer: `${origin}/`, Origin: origin },
        redirect: "follow",
        signal: controller.signal,
      });
    }

    if (!upstream.ok) {
      clearTimeout(timer);
      res.status(upstream.status).send(`Upstream ${upstream.status} ${upstream.statusText || ""}`.trim());
      return;
    }

    const type = upstream.headers.get("content-type") || "application/octet-stream";
    const contentLength = Number(upstream.headers.get("content-length") || 0);
    const isPartial = upstream.status === 206;

    res.setHeader("Content-Type", type);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Range");
    res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Content-Type");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "public, max-age=86400");
    if (upstream.headers.get("content-range")) {
      res.setHeader("Content-Range", upstream.headers.get("content-range"));
    }

    // --- Video / file besar: stream per chunk (hemat memori & dukung seek) ---
    if (contentLength > MAX_BUFFER_BYTES || /^video\//i.test(type) || isPartial) {
      clearTimeout(timer);
      res.status(isPartial ? 206 : 200);
      if (contentLength) res.setHeader("Content-Length", String(contentLength));

      const reader = upstream.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
      } catch {
        /* koneksi terputus di tengah jalan */
      }
      res.end();
      return;
    }

    // --- Gambar kecil: buffer sekali (aman & cepat) ---
    const buffer = Buffer.from(await upstream.arrayBuffer());
    clearTimeout(timer);

    res.status(200);
    res.setHeader("Content-Length", String(buffer.length));
    res.send(buffer);
  } catch (err) {
    if (err?.name === "AbortError") {
      res.status(504).send("Upstream timeout.");
      return;
    }
    res.status(502).send(`Proxy gagal: ${err?.message || err}`);
  }
}
