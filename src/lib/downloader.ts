import { detectType, extensionOf } from './filetype'
import { download, type OnProgress } from './http'
import { fitImage, loadImage } from './image'
import { resolveExternal } from './sources/external'
import { resolveFacebook } from './sources/facebook'
import { resolveInstagram } from './sources/instagram'
import { resolveTiktok } from './sources/tiktok'
import { resolveYoutube } from './sources/youtube'
import {
  UserError,
  type MediaItem,
  type PlatformId,
  type Quality,
  type Resolver,
} from './types'
import type { OnSharpen } from './upscale'

export const RESOLVERS: Record<PlatformId, Resolver> = {
  youtube: resolveYoutube,
  instagram: resolveInstagram,
  facebook: resolveFacebook,
  tiktok: resolveTiktok,
  external: resolveExternal,
}

export interface Progress {
  label: string
  ratio: number | null
}

export interface Produced {
  file: File
  detail?: string
}

/** Mengunduh dan mengolah satu item sampai siap disimpan. */
export async function produce(
  item: MediaItem,
  image: { size: Quality; sharpen: boolean },
  signal: AbortSignal,
  report: (progress: Progress) => void
): Promise<Produced> {
  const source = await build(item, signal, report)
  const type = await detectType(source)
  if (type === 'text/html')
    throw new UserError('Server sumber mengirim halaman web, bukan file media.')

  let blob = new Blob([source], { type })
  let { detail } = item
  if (type.startsWith('image/')) {
    report({ label: 'Menyiapkan gambar', ratio: null })
    const sharpen: OnSharpen = (ratio, cpu) =>
      report({
        label: cpu
          ? 'Mempertajam dengan AI di CPU, lebih lama'
          : 'Mempertajam dengan AI',
        ratio,
      })
    ;({ blob, detail } = await fitImage(
      blob,
      image.size,
      signal,
      image.sharpen ? sharpen : undefined
    ))
  }
  const name = `${item.name}.${extensionOf(blob.type)}`
  return { file: new File([blob], name, { type: blob.type }), detail }
}

async function build(
  { recipe, name }: MediaItem,
  signal: AbortSignal,
  report: (progress: Progress) => void
): Promise<Blob> {
  const step =
    (label: string): OnProgress =>
    ratio =>
      report({ label, ratio })

  if (recipe.type === 'local') {
    const { file } = recipe
    const url = URL.createObjectURL(file)
    try {
      await loadImage(url)
    } catch {
      throw new UserError(
        `${file.name} tidak bisa dibuka sebagai gambar. Pakai JPG, PNG, atau WebP.`
      )
    } finally {
      URL.revokeObjectURL(url)
    }
    return file
  }

  if (recipe.type === 'file') {
    return download(recipe.urls, signal, step('Mengunduh'))
  }

  // mediabunny hanya dimuat saat benar-benar perlu mengolah media.
  const media = import('./media')

  if (recipe.type === 'audio') {
    const { quality = 192_000 } = recipe
    const source = await download(recipe.urls, signal, step('Mengunduh audio'))
    const { extractAudio } = await media
    return extractAudio(
      source,
      name,
      quality,
      signal,
      step(quality === 'original' ? 'Menyiapkan M4A' : 'Mengubah ke MP3')
    )
  }

  if (recipe.type === 'frame') {
    const source = await download(recipe.urls, signal, step('Mengunduh video'))
    report({ label: 'Mengambil gambar', ratio: null })
    const { grabFrame } = await media
    return grabFrame(source)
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
  return mergeToMp4(video, audio, signal, step('Menggabungkan video dan audio'))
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
