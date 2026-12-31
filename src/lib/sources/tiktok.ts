import { request } from '../http'
import { fileName } from '../text'
import { UserError, type Kind, type MediaItem, type Resolver } from '../types'

const API = 'https://www.tikwm.com/api/'

export interface TikTokPost {
  id: string
  title?: string
  cover?: string
  origin_cover?: string
  ai_dynamic_cover?: string
  /** Video H.264 tanpa watermark, atau file audio bila postingannya slideshow foto. */
  play?: string
  images?: string[]
}

export function tiktokItems(post: TikTokPost, kind: Kind): MediaItem[] {
  const name = fileName(post.title, `tiktok-${post.id}`)
  const thumb = post.cover ?? post.origin_cover
  const slides = post.images ?? []

  if (kind === 'image') {
    if (slides.length) {
      return slides.map((url, i) => ({
        name: slides.length > 1 ? `${name} ${i + 1}` : name,
        label: `Foto ${i + 1}`,
        thumb: url,
        recipe: { type: 'file', urls: [url] },
      }))
    }
    const urls = [post.ai_dynamic_cover, post.origin_cover, post.cover].filter(
      u => u !== undefined
    )
    return urls.length ? [{ name, thumb, recipe: { type: 'file', urls } }] : []
  }

  if (!post.play) return []
  if (kind === 'audio')
    return [{ name, thumb, recipe: { type: 'audio', urls: [post.play] } }]
  if (slides.length) {
    throw new UserError(
      'Postingan TikTok ini berisi foto, bukan video. Pilih Gambar atau MP3.'
    )
  }
  // "hdplay" sengaja tidak dipakai: isinya HEVC yang sering tidak bisa diputar di Windows.
  return [{ name, thumb, recipe: { type: 'file', urls: [post.play] } }]
}

const wait = (ms: number) => new Promise(done => setTimeout(done, ms))

export const resolveTiktok: Resolver = async (url, kind, signal) => {
  const query = new URLSearchParams({ url: url.href, hd: '1' })
  for (let attempt = 0; ; attempt++) {
    const response = await request(`${API}?${query}`, signal)
    const body: { code: number; msg?: string; data?: TikTokPost } =
      await response.json().catch(() => ({ code: -1 }))
    if (body.code === 0 && body.data) return tiktokItems(body.data, kind)
    // Layanan ini membatasi satu request per detik.
    if (/limit/i.test(body.msg ?? '') && attempt < 2) {
      await wait(1_300)
      signal.throwIfAborted()
      continue
    }
    throw new UserError(
      'Postingan TikTok tidak ditemukan. Pastikan link benar dan postingannya publik.'
    )
  }
}
