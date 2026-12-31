import type { Kind, PlatformId } from './types'

export const PLATFORMS: {
  id: PlatformId
  name: string
  hosts: string[]
  example: string
}[] = [
  {
    id: 'youtube',
    name: 'YouTube',
    hosts: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
    example: 'https://www.youtube.com/watch?v=…',
  },
  {
    id: 'instagram',
    name: 'Instagram',
    hosts: ['instagram.com'],
    example: 'https://www.instagram.com/reel/…',
  },
  {
    id: 'facebook',
    name: 'Facebook',
    hosts: ['facebook.com', 'fb.watch', 'fb.com'],
    example: 'https://www.facebook.com/reel/…',
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    hosts: ['tiktok.com'],
    example: 'https://www.tiktok.com/@nama/video/…',
  },
  {
    id: 'external',
    name: 'Eksternal',
    hosts: [],
    example: 'https://situs.com/foto.jpg',
  },
]

/** Situs di luar daftar hanya didukung untuk gambar. */
export const platformsFor = (kind: Kind) =>
  PLATFORMS.filter(p => p.id !== 'external' || kind === 'image')

export const platformName = (id: PlatformId) =>
  PLATFORMS.find(p => p.id === id)!.name

/** Menerima link polos, tanpa https://, atau teks hasil "Bagikan" yang memuat link. */
export function extractUrl(text: string): URL | null {
  const candidate =
    text.match(/https?:\/\/[^\s"'<>]+/i)?.[0] ??
    text.match(/(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s"'<>]+/i)?.[0]
  if (!candidate) return null
  try {
    return new URL(
      /^https?:/i.test(candidate) ? candidate : `https://${candidate}`
    )
  } catch {
    return null
  }
}

export function detectPlatform(url: URL): PlatformId | null {
  const host = url.hostname.toLowerCase()
  const match = PLATFORMS.find(p =>
    p.hosts.some(h => host === h || host.endsWith(`.${h}`))
  )
  return match?.id ?? null
}

/** Sumber yang cocok untuk link ini, atau null bila tidak didukung. */
export const sourceFor = (url: URL, kind: Kind): PlatformId | null =>
  detectPlatform(url) ?? (kind === 'image' ? 'external' : null)
