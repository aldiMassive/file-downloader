import { request } from '../http'
import { fileName } from '../text'
import { UserError, type Kind, type MediaItem, type Resolver } from '../types'

interface Media {
  code?: string
  caption?: { text?: string } | null
  user?: { username?: string }
  image_versions2?: { candidates?: { url: string }[] }
  video_versions?: { url: string }[] | null
  carousel_media?: Media[] | null
}

/** Halaman publik Instagram menyimpan data postingan sebagai JSON di dalam tag script. */
export function parseInstagram(html: string): Media | null {
  for (const [, json] of html.matchAll(
    /<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g
  )) {
    if (!json.includes('image_versions2')) continue
    try {
      const media = findPost(JSON.parse(json))
      if (media) return media
    } catch {
      // Blok JSON lain yang tidak relevan.
    }
  }
  return null
}

function findPost(node: unknown): Media | null {
  if (!node || typeof node !== 'object') return null
  const record = node as Record<string, unknown>
  const wrapper = record.xig_polaris_media as
    { if_not_gated_logged_out?: Media } | undefined
  if (wrapper?.if_not_gated_logged_out?.image_versions2)
    return wrapper.if_not_gated_logged_out
  for (const child of Object.values(record)) {
    const found = findPost(child)
    if (found) return found
  }
  return null
}

/**
 * CDN regional me-redirect ke video.xx.fbcdn.net tanpa header CORS, sehingga browser
 * menolaknya. Langsung ke tujuan akhirnya; alamat asli tetap jadi cadangan.
 */
export function metaVideoUrls(url: string): string[] {
  const direct = new URL(url)
  direct.host = 'video.xx.fbcdn.net'
  return [...new Set([direct.href, url])]
}

export function instagramItems(post: Media, kind: Kind): MediaItem[] {
  const base = fileName(
    post.caption?.text,
    `instagram-${post.user?.username ?? ''}-${post.code ?? 'post'}`
  )
  const all = post.carousel_media?.length ? post.carousel_media : [post]
  const wanted =
    kind === 'image' ? all : all.filter(m => m.video_versions?.length)

  return wanted.flatMap((media, i): MediaItem[] => {
    const image = media.image_versions2?.candidates?.[0]?.url
    const name = wanted.length > 1 ? `${base} ${i + 1}` : base
    if (kind === 'image') {
      return image
        ? [
            {
              name,
              label: `Foto ${i + 1}`,
              thumb: image,
              recipe: { type: 'file', urls: [image] },
            },
          ]
        : []
    }
    const urls = metaVideoUrls(media.video_versions![0].url)
    return [
      {
        name,
        label: `Video ${i + 1}`,
        thumb: image,
        recipe:
          kind === 'audio' ? { type: 'audio', urls } : { type: 'file', urls },
      },
    ]
  })
}

export function instagramPath(url: URL): string | null {
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] === 'share') return url.pathname
  const at = parts.findIndex(p => ['p', 'reel', 'reels', 'tv'].includes(p))
  const code = at >= 0 ? parts[at + 1] : undefined
  return code && /^[\w-]+$/.test(code) ? `/p/${code}/` : null
}

export const resolveInstagram: Resolver = async (url, kind, signal) => {
  const path = instagramPath(url)
  if (!path)
    throw new UserError(
      'Pakai link postingan atau Reel Instagram. Profil dan Story tidak bisa diunduh.'
    )

  const response = await request(`/_ig${path}`, signal)
  if (response.status === 429) {
    throw new UserError(
      'Instagram sedang membatasi permintaan. Tunggu beberapa menit, lalu coba lagi.'
    )
  }
  const post = parseInstagram(await response.text())
  if (!post) {
    throw new UserError(
      'Postingan Instagram tidak bisa dibaca. Pastikan link benar dan akunnya publik.'
    )
  }
  const items = instagramItems(post, kind)
  if (!items.length)
    throw new UserError(
      'Postingan Instagram ini hanya berisi foto. Pilih Gambar.'
    )
  return items
}
