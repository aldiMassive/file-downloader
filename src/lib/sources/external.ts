import { request } from '../http'
import { loadImage } from '../image'
import { fileName } from '../text'
import { UserError, type MediaItem, type Resolver } from '../types'

const MAX_IMAGES = 60
/** Lebih kecil dari ini hampir pasti ikon, avatar, atau piksel pelacak. */
const MIN_SIDE = 200

const COPY_HINT =
  'Coba klik kanan gambarnya, pilih "Salin alamat gambar", lalu tempel di sini.'

const viaServer = (url: string) => `/_ext?url=${encodeURIComponent(url)}`

/** Langsung ke situsnya bila diizinkan CORS, selain itu lewat server Vite. */
async function open(url: string, signal: AbortSignal) {
  const direct = await request(url, signal, 8_000).catch(error => {
    if (signal.aborted) throw error
    return null
  })
  if (direct?.ok) return { response: direct, address: direct.url }

  const response = await request(viaServer(url), signal)
  const problem = response.headers.get('x-ext-error')
  if (problem === 'local')
    throw new UserError('Alamat jaringan lokal tidak bisa dibuka dari sini.')
  if (problem)
    throw new UserError('Situs itu tidak bisa dihubungi. Periksa link-nya.')
  const address = response.headers.get('x-final-url')
  if (!address)
    throw new UserError(
      'Situs itu tidak mengizinkan unduhan langsung dari browser.'
    )
  if (response.status === 404 || response.status === 410)
    throw new UserError('Halaman atau gambar itu tidak ditemukan.')
  if (!response.ok)
    throw new UserError(
      `Situs itu menolak permintaan (${response.status}). ${COPY_HINT}`
    )
  return { response, address }
}

/** URL terbesar dari atribut srcset, misalnya "a.jpg 480w, b.jpg 1600w". */
export function largestInSrcset(srcset: string): string | undefined {
  // URL boleh memuat koma, jadi pemisahnya adalah koma setelah spasi atau deskriptor.
  const entries = [
    ...srcset.matchAll(/(\S*[^\s,])(?:\s+([\d.]+)[wx])?\s*(?:,|$)/g),
  ]
  return entries.sort((a, b) => Number(b[2] ?? 1) - Number(a[2] ?? 1))[0]?.[1]
}

/** Tautan ke file gambar. Titik dua menandai halaman wiki seperti "File:Kucing.jpg". */
export const isImageLink = (href: string) =>
  /\/(?:(?!%3a)[^/:])+\.(jpe?g|png|webp|avif|gif)$/i.test(href)

/**
 * Alamat semua gambar di halaman. Tiap gambar punya beberapa kandidat, berurutan
 * dari yang kemungkinan paling besar.
 */
function findImages(html: string, address: string) {
  // Dokumen hasil DOMParser pasif: skrip tidak berjalan dan gambar tidak dimuat.
  const page = new DOMParser().parseFromString(html, 'text/html')
  const baseHref = page.querySelector('base[href]')?.getAttribute('href')
  const base = new URL(baseHref ?? '', address)
  const found = new Map<string, string[]>()
  const add = (...values: (string | null | undefined)[]) => {
    const urls = values.flatMap(value => {
      if (!value || !URL.canParse(value.trim(), base)) return []
      const { protocol, href } = new URL(value.trim(), base)
      return /^https?:$/.test(protocol) ? [href] : []
    })
    if (urls.length && !found.has(urls[0])) found.set(urls[0], urls)
  }

  for (const meta of page.querySelectorAll(
    'meta[property="og:image"], meta[name="twitter:image"]'
  ))
    add(meta.getAttribute('content'))

  for (const image of page.querySelectorAll('img')) {
    const link = image.closest('a')?.getAttribute('href')
    const sources = image.closest('picture')?.querySelectorAll('source') ?? []
    const srcset = [image, ...sources]
      .flatMap(node => [
        node.getAttribute('srcset'),
        node.getAttribute('data-srcset'),
      ])
      .find(Boolean)
    add(
      link && isImageLink(link) ? link : null,
      srcset && largestInSrcset(srcset),
      // Pemuatan tunda menaruh alamat asli di data-*, sedangkan src hanya pengganti.
      image.getAttribute('data-src'),
      image.getAttribute('data-original'),
      image.getAttribute('data-lazy-src'),
      image.getAttribute('src')
    )
  }
  return { title: page.title, images: [...found.values()] }
}

/** Ukuran kandidat pertama yang benar-benar bisa dimuat sebagai gambar. */
async function measure(candidates: string[]) {
  const deadline = Date.now() + 10_000
  for (const url of candidates) {
    const image = await Promise.race([
      loadImage(url).catch(() => null),
      new Promise<null>(done => setTimeout(done, deadline - Date.now(), null)),
    ])
    if (image?.naturalWidth)
      return { url, width: image.naturalWidth, height: image.naturalHeight }
    if (Date.now() >= deadline) break
  }
  return null
}

const recipe = (url: string): MediaItem['recipe'] => ({
  type: 'file',
  urls: [url, viaServer(url)],
})

function nameFromUrl(address: string): string {
  const { pathname, hostname } = new URL(address)
  const last = pathname.split('/').filter(Boolean).at(-1) ?? ''
  let decoded = last
  try {
    decoded = decodeURIComponent(last)
  } catch {
    // Biarkan apa adanya bila penulisan persennya tidak valid.
  }
  return fileName(decoded.replace(/\.[a-z0-9]{2,5}$/i, ''), hostname)
}

/** Link hasil Google Gambar memuat alamat gambar aslinya di parameter imgurl. */
export function googleOriginal(url: URL): URL | null {
  const isGoogle = /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(url.hostname)
  const original = url.searchParams.get('imgurl')
  if (!isGoogle || url.pathname !== '/imgres' || !original) return null
  return URL.canParse(original) ? new URL(original) : null
}

export const resolveExternal: Resolver = async (url, kind, signal, options) => {
  const { response, address } = await open(url.href, signal)
  const original = googleOriginal(url) ?? googleOriginal(new URL(address))
  if (original) {
    try {
      return await resolveExternal(original, kind, signal, options)
    } catch (error) {
      // Situs asalnya menolak; pakai pratinjau yang ada di halaman Google.
      if (signal.aborted) throw error
    }
  }
  const type = response.headers.get('content-type')?.toLowerCase() ?? ''

  if (!/html/.test(type)) {
    void response.body?.cancel()
    const isImage =
      type.startsWith('image/') ||
      /\.(jpe?g|png|webp|avif|gif|bmp|svg|tiff?|heic)$/i.test(url.pathname)
    if (!isImage) throw new UserError('Link itu bukan gambar atau halaman web.')
    return [{ name: nameFromUrl(address), recipe: recipe(url.href) }]
  }

  const page = findImages(await response.text(), address)
  const measured = await Promise.all(page.images.map(measure))
  signal.throwIfAborted()
  const images = measured
    .filter(image => image !== null)
    .filter(({ width, height }) => Math.min(width, height) >= MIN_SIDE)
    .slice(0, MAX_IMAGES)
  if (!images.length)
    throw new UserError(
      `Tidak ada gambar yang terbaca di halaman itu. ${COPY_HINT}`
    )

  const base = fileName(page.title, new URL(address).hostname)
  return images.map((image, i) => ({
    name: images.length > 1 ? `${base} ${i + 1}` : base,
    label: `${image.width}×${image.height}`,
    thumb: image.url,
    recipe: recipe(image.url),
  }))
}
