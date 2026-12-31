import react from '@vitejs/plugin-react'
import { defineConfig, type ProxyOptions } from 'vite'
import { externalImages } from './vite.external.ts'

/**
 * Instagram dan Facebook tidak mengirim header CORS untuk halaman postingannya,
 * jadi browser tidak boleh membacanya langsung. Proxy bawaan Vite meneruskan
 * satu request halaman itu; file medianya tetap diambil browser langsung dari CDN.
 */
const PAGES: Record<string, string> = {
  '/_ig': 'https://www.instagram.com',
  '/_fb': 'https://www.facebook.com',
  '/_fbwatch': 'https://fb.watch',
}

/** Redirect antar-halaman diarahkan balik ke proxy supaya tetap satu origin. */
function toLocalPath(location: string, target: string): string | undefined {
  const url = new URL(location, target)
  const prefix = Object.keys(PAGES).find(
    key => new URL(PAGES[key]).host === url.host
  )
  return prefix && prefix + url.pathname + url.search
}

function pageProxy(prefix: string, target: string): ProxyOptions {
  return {
    target,
    changeOrigin: true,
    rewrite: path => path.slice(prefix.length) || '/',
    configure(proxy) {
      proxy.on('proxyReq', req => {
        for (const name of ['origin', 'referer', 'cookie'])
          req.removeHeader(name)
        req.setHeader('accept', 'text/html,application/xhtml+xml')
        req.setHeader('accept-language', 'en-US,en;q=0.9')
        req.setHeader('sec-fetch-dest', 'document')
        req.setHeader('sec-fetch-mode', 'navigate')
        req.setHeader('sec-fetch-site', 'none')
      })
      proxy.on('proxyRes', res => {
        delete res.headers['set-cookie']
        const { location } = res.headers
        if (location)
          res.headers.location = toLocalPath(location, target) ?? location
      })
    },
  }
}

// Kunci berupa regex agar "/_fb" tidak ikut menangkap "/_fbwatch".
const proxy = Object.fromEntries(
  Object.entries(PAGES).map(([prefix, target]) => [
    `^${prefix}/`,
    pageProxy(prefix, target),
  ])
)

export default defineConfig({
  plugins: [react(), externalImages()],
  server: { port: 2000, strictPort: true, proxy },
  preview: { proxy },
  worker: { format: 'es' },
  // Dipakai AI di jalur CPU. Tanpa ini Vite memuat ulang halaman saat jalur itu
  // pertama kali dipakai di mode dev.
  optimizeDeps: { exclude: ['onnxruntime-web'] },
})
