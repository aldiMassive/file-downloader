const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'image/x-icon': 'ico',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
}

export const extensionOf = (type: string) => EXTENSIONS[type] ?? 'bin'

/**
 * Jenis gambar dari isi filenya. Banyak server salah menyebut jenis file, misalnya
 * WebP yang dikirim sebagai JPG. Selain gambar, keterangan server dipakai.
 */
export async function detectType(blob: Blob): Promise<string> {
  const start = new Uint8Array(await blob.slice(0, 1024).arrayBuffer())
  const text = String.fromCharCode(...start)
  if (text.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (text.startsWith('\x89PNG')) return 'image/png'
  if (text.startsWith('GIF8')) return 'image/gif'
  if (text.startsWith('RIFF') && text.startsWith('WEBP', 8)) return 'image/webp'
  if (/^.{4}ftypavi[fs]/s.test(text)) return 'image/avif'
  if (/^.{4}ftyp(hei[cx]|mif1)/s.test(text)) return 'image/heic'
  if (/^(II\*\0|MM\0\*)/.test(text)) return 'image/tiff'
  if (text.startsWith('\0\0\x01\0')) return 'image/x-icon'
  if (/^BM.{4}\0{4}/s.test(text)) return 'image/bmp'
  const declared = blob.type.split(';')[0].trim().toLowerCase()
  if (/<svg[\s>]/i.test(text) && !/<html[\s>]/i.test(text))
    return 'image/svg+xml'
  return declared
}

/** GIF, serta WebP dan AVIF yang berisi animasi. */
export async function isAnimated(blob: Blob): Promise<boolean> {
  if (blob.type === 'image/gif') return true
  const start = new Uint8Array(await blob.slice(0, 32).arrayBuffer())
  const text = String.fromCharCode(...start)
  if (text.startsWith('ftypavis', 4)) return true
  return text.startsWith('WEBPVP8X', 8) && (start[20] & 0x02) !== 0
}
