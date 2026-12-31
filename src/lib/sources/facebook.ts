import { request } from '../http'
import { fileName } from '../text'
import { UserError, type Kind, type MediaItem, type Resolver } from '../types'
import { metaVideoUrls } from './instagram'

export interface FacebookPost {
  title?: string
  video?: string
  image?: string
}

const unescapeJson = (value: string): string => JSON.parse(`"${value}"`)

function decodeEntities(value: string): string {
  const doc = new DOMParser().parseFromString(value, 'text/html')
  return doc.documentElement.textContent ?? ''
}

function meta(html: string, property: string): string | undefined {
  const content = html.match(
    new RegExp(`<meta property="${property}" content="([^"]*)"`)
  )?.[1]
  return content && decodeEntities(content)
}

/** Halaman Reel memuat beberapa video sekaligus; ambil yang ID-nya sesuai link. */
export function findVideo(
  html: string,
  id: string | undefined
): string | undefined {
  const videos = [
    ...html.matchAll(/"browser_native_(hd|sd)_url":"(https:[^"]+)"/g),
  ].map(match => ({
    hd: match[1] === 'hd',
    url: unescapeJson(match[2]),
    owner: html
      .slice(match.index, match.index + 5_000)
      .match(/"id":"(\d{8,})"/)?.[1],
  }))
  const own = videos.filter(v => v.owner === id)
  const pool = own.length
    ? own
    : videos.filter(v => v.owner === videos[0]?.owner)
  return (pool.find(v => v.hd) ?? pool[0])?.url
}

/** Halaman foto menyertakan ukuran tiap gambar; yang terbesar adalah foto aslinya. */
function findLargestPhoto(html: string): string | undefined {
  const photos = [
    ...html.matchAll(
      /"image":\{"uri":"(https:[^"]+)","width":(\d+),"height":(\d+)/g
    ),
  ]
  const area = (match: RegExpExecArray) => Number(match[2]) * Number(match[3])
  const largest = photos.sort((a, b) => area(b) - area(a))[0]
  return largest && unescapeJson(largest[1])
}

const isPhotoUrl = (url: URL) =>
  url.searchParams.has('fbid') || /\/photos?\//.test(url.pathname)

export function findImage(html: string, url: URL): string | undefined {
  const photo = isPhotoUrl(url) ? findLargestPhoto(html) : undefined
  if (photo) return photo
  const embedded =
    html.match(
      /"preferred_thumbnail":\{"image":\{"uri":"(https:[^"]+)"/
    )?.[1] ?? html.match(/"first_frame_thumbnail":"(https:[^"]+)"/)?.[1]
  return meta(html, 'og:image') ?? (embedded && unescapeJson(embedded))
}

export function postId(url: URL): string | undefined {
  return (
    url.searchParams.get('v') ??
    url.searchParams.get('fbid') ??
    url.pathname.match(/\/(?:reel|videos)\/(?:[^/]+\/)?(\d{8,})/)?.[1]
  )
}

export function parseFacebook(html: string, url: URL): FacebookPost {
  const title = meta(html, 'og:title')
    // "65K views · 1.3K reactions | Judul | Facebook"
    ?.replace(/^[^|]*\b(?:views|reactions)\b[^|]*\|\s*/i, '')
    .replace(/\s*\|\s*Facebook\s*$/i, '')
  return {
    title,
    video: findVideo(html, postId(url)),
    image: findImage(html, url),
  }
}

export function facebookItems(
  post: FacebookPost,
  kind: Kind,
  id: string | undefined
): MediaItem[] {
  const base = {
    name: fileName(post.title, `facebook-${id ?? 'post'}`),
    thumb: post.image,
  }
  if (kind === 'image') {
    if (post.image)
      return [{ ...base, recipe: { type: 'file', urls: [post.image] } }]
    return post.video
      ? [
          {
            ...base,
            recipe: { type: 'frame', urls: metaVideoUrls(post.video) },
          },
        ]
      : []
  }
  if (!post.video) return []
  const urls = metaVideoUrls(post.video)
  return [
    {
      ...base,
      recipe:
        kind === 'audio' ? { type: 'audio', urls } : { type: 'file', urls },
    },
  ]
}

export const resolveFacebook: Resolver = async (url, kind, signal) => {
  const prefix = url.hostname.endsWith('fb.watch') ? '/_fbwatch' : '/_fb'
  const response = await request(prefix + url.pathname + url.search, signal)
  // Link pendek baru punya ID setelah di-redirect ke halaman aslinya.
  const page = postId(url) ? url : new URL(response.url)
  const items = facebookItems(
    parseFacebook(await response.text(), page),
    kind,
    postId(page)
  )
  if (!items.length) {
    throw new UserError(
      kind === 'image'
        ? 'Gambar tidak ditemukan. Pastikan postingan Facebook ini publik.'
        : 'Video tidak ditemukan. Pastikan link mengarah ke video atau Reel Facebook yang publik.'
    )
  }
  return items
}
