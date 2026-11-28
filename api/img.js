/* ================================================================== */
/* VERCEL SERVERLESS PROXY — /api/img                                 */
/* ================================================================== */
/* Digunakan di produksi (Vercel) sebagai pengganti /__img dev proxy. */
/* Mengambil media dari server asli dan meneruskannya dengan header   */
/* CORS sehingga piksel/frame bisa dibaca oleh canvas di browser.     */
/*                                                                     */
/* Pemakaian: GET /api/img?url=https%3A%2F%2Fcontoh.com%2Fmedia.mp4   */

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
    let upstream = await fetch(url, { headers: baseHeaders, redirect: "follow" });

    // Beberapa CDN menolak tanpa Referer/Origin.
    if (!upstream.ok) {
      const { origin } = new URL(url);
      upstream = await fetch(url, {
        headers: { ...baseHeaders, Referer: `${origin}/`, Origin: origin },
        redirect: "follow",
      });
    }

    if (!upstream.ok) {
      res.status(upstream.status).send(`Upstream ${upstream.status} ${upstream.statusText || ""}`.trim());
      return;
    }

    const type = upstream.headers.get("content-type") || "application/octet-stream";
    const isVideo = /^video\//i.test(type);
    const upstreamStatus = upstream.status;
    const isPartial = upstreamStatus === 206;

    // Stream untuk video di Vercel serverless (buffer tetap diterima untuk file < 6MB)
    const buffer = Buffer.from(await upstream.arrayBuffer());

    res.status(isPartial ? 206 : 200);
    res.setHeader("Content-Type", type);
    if (!isPartial || !upstream.headers.get("content-range")) {
      res.setHeader("Content-Length", String(buffer.length));
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Range");
    res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Content-Type");
    res.setHeader("Accept-Ranges", "bytes");
    if (upstream.headers.get("content-range")) res.setHeader("Content-Range", upstream.headers.get("content-range"));
    res.setHeader("Cache-Control", "public, max-age=604800, immutable");
    res.send(buffer);
  } catch (err) {
    res.status(502).send(`Proxy gagal: ${err?.message || err}`);
  }
}
