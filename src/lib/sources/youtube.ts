import { request } from '../http'
import { hasDiskStorage } from '../temp'
import { fileName } from '../text'
import {
  UserError,
  type MediaItem,
  type Quality,
  type Resolver,
} from '../types'

/**
 * Invidious adalah frontend YouTube open source. Hanya instance yang secara resmi
 * menandai API dan CORS-nya terbuka untuk publik yang dipakai di sini.
 */
const PRIMARY_INSTANCE = 'https://yt.chocolatemoo53.com'
const INSTANCE_LIST = 'https://api.invidious.io/instances.json'

/** Batas gabungan video + audio. Tanpa penyimpanan disk, semuanya harus muat di RAM. */
const mergeLimit = () => (hasDiskStorage() ? 2048 : 600) * 1024 * 1024

export const RESOLUTIONS: { value: Quality; name: string }[] = [
  { value: 720, name: '720p' },
  { value: 1080, name: '1080p' },
  { value: 1440, name: '1440p (2K)' },
  { value: 2160, name: '2160p (4K)' },
]

/**
 * Audio di YouTube sudah terkompresi, sekitar 130 kbps. Karena itu tidak ada opsi
 * lossless: hasilnya hanya file yang lebih besar dengan suara yang sama.
 */
export const AUDIO_QUALITIES: { value: Quality; name: string }[] = [
  { value: 128_000, name: '128 kbps' },
  { value: 192_000, name: '192 kbps' },
  { value: 320_000, name: '320 kbps' },
  { value: 'original', name: 'Asli (M4A)' },
]

export interface Format {
  url: string
  itag: string
  type: string
  clen?: string
  bitrate?: string
  qualityLabel?: string
  colorInfo?: { transferCharacteristics?: string }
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

/** Audio berbitrate tertinggi, mendahulukan suara asli dari hasil sulih suara atau DRC. */
export function pickAudio(
  formats: Format[],
  container: 'mp4' | 'webm'
): Format | undefined {
  const rank = (f: Format) =>
    (/acont=dubbed/.test(xtags(f)) ? -2 : 0) +
    (/(drc|vb)=1/.test(xtags(f)) ? -1 : 0)
  return formats
    .filter(f => f.type.startsWith(`audio/${container}`))
    .sort(
      (a, b) =>
        rank(b) - rank(a) || Number(b.bitrate ?? 0) - Number(a.bitrate ?? 0)
    )[0]
}

/** H.264 paling luas dukungannya, tapi di YouTube hanya ada sampai 1080p. */
const CODECS = ['avc1', 'av01', 'vp9']
const codecRank = (f: Format) => CODECS.findIndex(c => f.type.includes(c))

/** Warna HDR (kurva PQ atau HLG) terlihat pucat di layar dan pemutar biasa. */
const isHdr = (f: Format) =>
  /SMPTEST2084|ARIB_STD_B67/.test(f.colorInfo?.transferCharacteristics ?? '') ||
  /vp9\.2|av01\.\d+\.\w+\.10/.test(f.type)

/** Resolusi tertinggi sampai `maxHeight` yang ukurannya masih di bawah `maxBytes`. */
export function pickVideo(
  formats: Format[],
  maxHeight: number,
  maxBytes: number
): { format: Format; label: string } | undefined {
  const usable = formats
    .filter(f => f.type.startsWith('video/') && codecRank(f) >= 0)
    .filter(f => !isHdr(f) && height(f) > 0 && height(f) <= maxHeight)
    .sort(
      (a, b) =>
        height(b) - height(a) ||
        codecRank(a) - codecRank(b) ||
        size(b) - size(a)
    )
  const format = usable.find(f => size(f) <= maxBytes)
  if (!format) return undefined

  let label = format.qualityLabel!
  if (height(format) < height(usable[0]))
    label += `, karena ${usable[0].qualityLabel} terlalu besar untuk browser`
  else if (height(format) < maxHeight) label += ', resolusi tertinggi video ini'
  return { format, label }
}

export const resolveYoutube: Resolver = async (url, kind, signal, options) => {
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
  const audio = pickAudio(info.adaptiveFormats, 'mp4')
  if (!audio)
    throw new UserError(
      'Audio video ini tidak tersedia. Siaran langsung baru bisa diunduh setelah selesai.'
    )

  const item: MediaItem = {
    name: fileName(info.title, `youtube-${id}`),
    thumb,
    recipe: { type: 'audio', urls: [audio.url] },
  }
  if (kind === 'audio') {
    const quality = options.audioQuality
    if (quality === 'original') {
      const detail = 'audio asli YouTube tanpa konversi'
      return [
        {
          ...item,
          detail,
          recipe: { type: 'audio', urls: [audio.url], quality },
        },
      ]
    }
    // Opus menyimpan rentang frekuensi lebih penuh daripada AAC di bitrate yang sama.
    const opus = pickAudio(info.adaptiveFormats, 'webm')
    const urls = [opus, audio].flatMap(f => f?.url ?? [])
    const detail = `${quality / 1000} kbps`
    return [{ ...item, detail, recipe: { type: 'audio', urls, quality } }]
  }

  const video = pickVideo(
    info.adaptiveFormats,
    options.maxHeight,
    mergeLimit() - size(audio)
  )
  if (!video)
    throw new UserError(
      'Video ini terlalu panjang untuk diproses di browser. Coba unduh MP3-nya saja.'
    )
  return [
    {
      ...item,
      detail: video.label,
      recipe: { type: 'merge', video: video.format.url, audio: audio.url },
    },
  ]
}
