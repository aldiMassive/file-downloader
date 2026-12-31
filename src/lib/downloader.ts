import { download, type OnProgress } from './http'
import { resolveFacebook } from './sources/facebook'
import { resolveInstagram } from './sources/instagram'
import { resolveTiktok } from './sources/tiktok'
import { resolveYoutube } from './sources/youtube'
import type { MediaItem, PlatformId, Resolver } from './types'

export const RESOLVERS: Record<PlatformId, Resolver> = {
  youtube: resolveYoutube,
  instagram: resolveInstagram,
  facebook: resolveFacebook,
  tiktok: resolveTiktok,
}

export interface Progress {
  label: string
  ratio: number | null
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'video/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
}

function toFile(blob: Blob, name: string): File {
  const type = blob.type.split(';')[0].trim().toLowerCase()
  return new File([blob], `${name}.${EXTENSIONS[type] ?? 'bin'}`, { type })
}

export async function produce(
  item: MediaItem,
  signal: AbortSignal,
  report: (progress: Progress) => void
): Promise<File> {
  const { recipe, name } = item
  const step =
    (label: string): OnProgress =>
    ratio =>
      report({ label, ratio })

  if (recipe.type === 'file') {
    return toFile(await download(recipe.urls, signal, step('Mengunduh')), name)
  }

  // mediabunny hanya dimuat saat benar-benar perlu mengolah media.
  const media = import('./media')

  if (recipe.type === 'audio') {
    const { quality = 192_000 } = recipe
    const source = await download(recipe.urls, signal, step('Mengunduh audio'))
    const { extractAudio } = await media
    return toFile(
      await extractAudio(
        source,
        name,
        quality,
        signal,
        step(quality === 'original' ? 'Menyiapkan M4A' : 'Mengubah ke MP3')
      ),
      name
    )
  }

  if (recipe.type === 'frame') {
    const source = await download(recipe.urls, signal, step('Mengunduh video'))
    report({ label: 'Mengambil gambar', ratio: null })
    const { grabFrame } = await media
    return toFile(await grabFrame(source), name)
  }

  // Bila salah satu gagal, hentikan juga yang lain.
  const stop = new AbortController()
  const both = AbortSignal.any([signal, stop.signal])
  const [audio, video] = await Promise.all([
    download([recipe.audio], both, () => {}),
    download([recipe.video], both, step('Mengunduh video')),
  ]).catch(error => {
    stop.abort()
    throw error
  })
  report({ label: 'Menggabungkan video dan audio', ratio: null })
  const { mergeToMp4 } = await media
  return toFile(
    await mergeToMp4(
      video,
      audio,
      signal,
      step('Menggabungkan video dan audio')
    ),
    name
  )
}

export function save(file: File): void {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.click()
  // Beri waktu browser mulai menulis file sebelum URL-nya dilepas.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
