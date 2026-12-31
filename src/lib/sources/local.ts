import { fileName } from '../text'
import type { MediaItem, Quality } from '../types'

/** Gambar dari perangkat pengguna. Resolusinya ditambahkan ke nama file hasil. */
export function resolveFiles(files: File[], size: Quality): MediaItem[] {
  return files.map(file => {
    const name = fileName(file.name.replace(/\.[^.]+$/, ''), 'gambar')
    return {
      name: size === 'original' ? name : `${name}-${size}p`,
      recipe: { type: 'local', file },
    }
  })
}
