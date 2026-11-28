import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/* ================================================================== */
/* IMAGE PROXY (dev & preview)                                        */
/* ================================================================== */
/* Banyak host gambar (CDN/blob storage) tidak mengirim header CORS,   */
/* sehingga canvas tidak bisa membaca pikselnya. Middleware ini         */
/* mengambil gambar di sisi server lalu meneruskannya ke browser       */
/* sebagai same-origin response, jadi piksel bisa dibaca & diedit.     */
/* Pemakaian: GET /__img?url=https%3A%2F%2Fcontoh.com%2Ffoto.jpg        */

const IMAGE_PROXY_PATH = '/__img'

function imageProxyPlugin() {
  const handler = async (req, res, next) => {
    let parsed
    try {
      parsed = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`)
    } catch {
      next()
      return
    }

    if (!parsed.pathname.startsWith(IMAGE_PROXY_PATH)) {
      next()
      return
    }

    const target = parsed.searchParams.get('url')
    if (!target || !/^https?:\/\//i.test(target)) {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ error: "Parameter 'url' wajib berupa URL http(s)." }))
      return
    }

    const baseHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 VisorAI/1.0',
      Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,video/*,*/*;q=0.8',
      'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
      ...(req.headers.range ? { Range: req.headers.range } : {}),
    }

    try {
      let upstream = await fetch(target, { headers: baseHeaders, redirect: 'follow' })

      // Sebagian CDN menolak permintaan tanpa Referer/Origin yang cocok.
      if (!upstream.ok) {
        const { origin } = new URL(target)
        upstream = await fetch(target, {
          headers: { ...baseHeaders, Referer: `${origin}/`, Origin: origin },
          redirect: 'follow',
        })
      }

      if (!upstream.ok) {
        res.statusCode = upstream.status
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end(`Upstream merespons ${upstream.status} ${upstream.statusText || ''}`.trim())
        return
      }

      const type = upstream.headers.get('content-type') || 'application/octet-stream'
      const isVideo = /^video\//i.test(type)
      const upstreamStatus = upstream.status
      const isPartial = upstreamStatus === 206

      // Stream response untuk video (hindari buffer file besar di memori)
      const body = upstream.body
      if (body && isVideo) {
        res.statusCode = isPartial ? 206 : 200
        res.setHeader('Content-Type', type)
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Access-Control-Allow-Headers', 'Range')
        res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Type')
        res.setHeader('Accept-Ranges', 'bytes')
        if (upstream.headers.get('content-length'))
          res.setHeader('Content-Length', upstream.headers.get('content-length'))
        if (upstream.headers.get('content-range'))
          res.setHeader('Content-Range', upstream.headers.get('content-range'))
        res.setHeader('Cache-Control', 'public, max-age=604800, immutable')

        // Pipe stream ke client
        const reader = body.getReader()
        const pump = () => {
          reader.read().then(({ done, value }) => {
            if (done) {
              res.end()
              return
            }
            res.write(value)
            pump()
          }).catch((err) => {
            res.end()
          })
        }
        pump()
        return
      }

      // Gambar: buffer seperti biasa
      const buffer = Buffer.from(await upstream.arrayBuffer())

      res.statusCode = 200
      res.setHeader('Content-Type', type)
      res.setHeader('Content-Length', String(buffer.length))
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable')
      res.end(buffer)
    } catch (err) {
      res.statusCode = 502
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end(`Proxy gagal mengambil media: ${err?.message || err}`)
    }
  }

  return {
    name: 'visor-image-proxy',
    configureServer(server) {
      server.middlewares.use(handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler)
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), imageProxyPlugin()],
})

