import { request } from '../http'
import { fileName } from '../text'
import { UserError, type MediaItem, type Resolver } from '../types'

/**
 * Invidious adalah frontend YouTube open source. Hanya instance yang secara resmi
 * menandai API dan CORS-nya terbuka untuk publik yang dipakai di sini.
 */
const PRIMARY_INSTANCE = 'https://yt.chocolatemoo53.com'
const INSTANCE_LIST = 'https://api.invidious.io/instances.json'

/** Batas gabungan video + audio, karena penggabungan berlangsung di memori browser. */
const MAX_MERGE_BYTES = 600 * 1024 * 1024

export interface Format {
  url: string
  itag: string
  type: string
  clen?: string
  bitrate?: string
  qualityLabel?: string
}

interface VideoInfo {
  title: string
  lengthSeconds: number
  adaptiveFormats: Format[]
  error?: string
}

export function youtubeId(url: URL): string | null {
  const parts = url.pathname.split('/').filter(Boolean)
  const id = url.hostname.endsWith('youtu.be')
    ? parts[0]
    : ['shorts', 'live', 'embed', 'v'].includes(parts[0])
      ? parts[1]
      : url.searchParams.get('v')
  return id && /^[\w-]{11}$/.test(id) ? id : null
}

async function backupInstances(signal: AbortSignal): Promise<string[]> {
  const response = await request(INSTANCE_LIST, signal, 8_000)
  const list: [
    string,
    { api: boolean | null; cors: boolean | null; type: string; uri: string },
  ][] = await response.json()
  return list
    .filter(([, i]) => i.api && i.cors && i.type === 'https')
    .map(([, i]) => i.uri)
    .filter(uri => uri !== PRIMARY_INSTANCE)
}

async function fetchInfo(
  instance: string,
  id: string,
  signal: AbortSignal
): Promise<VideoInfo> {
  const response = await request(
    `${instance}/api/v1/videos/${id}?local=true`,
    signal
  )
  const info = (await response.json().catch(() => ({}))) as Partial<VideoInfo>
  if (!response.ok || info.error || !info.adaptiveFormats?.length) {
    throw new UserError(
      info.error
        ? `YouTube menolak video ini: ${info.error}`
        : 'Server YouTube sedang bermasalah. Coba lagi beberapa menit lagi.'
    )
  }
  return info as VideoInfo
}

async function videoInfo(id: string, signal: AbortSignal): Promise<VideoInfo> {
  try {
    return await fetchInfo(PRIMARY_INSTANCE, id, signal)
  } catch (failure) {
    if (signal.aborted) throw failure
    for (const instance of await backupInstances(signal).catch(() => [])) {
      try {
        return await fetchInfo(instance, id, signal)
      } catch {
        if (signal.aborted) throw failure
      }
    }
    throw failure
  }
}

const height = (f: Format) => Number.parseInt(f.qualityLabel ?? '0', 10)
const size = (f: Format) => Number(f.clen ?? 0)
const xtags = (f: Format) => new URL(f.url).searchParams.get('xtags') ?? ''

/** AAC berbitrate tertinggi, mendahulukan suara asli dari hasil sulih suara atau DRC. */
export function pickAudio(formats: Format[]): Format | undefined {
  const rank = (f: Format) =>
    (/acont=dubbed/.test(xtags(f)) ? -2 : 0) + (/drc=1/.test(xtags(f)) ? -1 : 0)
  return formats
    .filter(f => f.type.startsWith('audio/mp4'))
    .sort(
      (a, b) =>
        rank(b) - rank(a) || Number(b.bitrate ?? 0) - Number(a.bitrate ?? 0)
    )[0]
}

/** H.264 sampai 1080p: bisa diputar di semua perangkat tanpa codec tambahan. */
export function pickVideo(
  formats: Format[],
  audioBytes: number
): Format | undefined {
  const usable = formats
    .filter(f => f.type.startsWith('video/mp4') && f.type.includes('avc1'))
    .sort((a, b) => height(b) - height(a) || size(b) - size(a))
  return usable.find(f => size(f) + audioBytes <= MAX_MERGE_BYTES)
}

export const resolveYoutube: Resolver = async (url, kind, signal) => {
  const id = youtubeId(url)
  if (!id)
    throw new UserError(
      'Link ini bukan link video YouTube. Buka videonya, lalu salin link dari sana.'
    )
  const thumb = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`

  if (kind === 'image') {
    const meta = await request(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
      signal
    )
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null)
    const urls = ['maxresdefault', 'sddefault', 'hqdefault'].map(
      q => `https://i.ytimg.com/vi/${id}/${q}.jpg`
    )
    return [
      {
        name: fileName(meta?.title, `youtube-${id}`),
        thumb,
        recipe: { type: 'file', urls },
      },
    ]
  }

  const info = await videoInfo(id, signal)
  const audio = pickAudio(info.adaptiveFormats)
  if (!audio)
    throw new UserError(
      'Audio video ini tidak tersedia. Siaran langsung baru bisa diunduh setelah selesai.'
    )

  const item: MediaItem = {
    name: fileName(info.title, `youtube-${id}`),
    thumb,
    recipe: { type: 'mp3', urls: [audio.url] },
  }
  if (kind === 'audio') return [item]

  const video = pickVideo(info.adaptiveFormats, size(audio))
  if (!video)
    throw new UserError(
      'Video ini terlalu panjang untuk diproses di browser. Coba unduh MP3-nya saja.'
    )
  return [
    {
      ...item,
      label: video.qualityLabel,
      recipe: { type: 'merge', video: video.url, audio: audio.url },
    },
  ]
}
