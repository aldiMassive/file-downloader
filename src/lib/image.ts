import { isAnimated } from './filetype'
import type { OnProgress } from './http'
import type { Quality } from './types'
import { upscale } from './upscale'

/** Angka "p" dihitung dari sisi terpendek, jadi berlaku untuk foto tegak dan mendatar. */
export const IMAGE_SIZES: { value: Quality; name: string }[] = [
  { value: 'original', name: 'Asli' },
  { value: 720, name: '720p' },
  { value: 1080, name: '1080p' },
  { value: 1440, name: '1440p (2K)' },
  { value: 2160, name: '2160p (4K)' },
  { value: 4320, name: '4320p (8K)' },
]

/** Format yang didukung semua aplikasi. Selain ini, misalnya WebP, diubah ke JPG. */
const COMMON = ['image/jpeg', 'image/png', 'image/svg+xml']

/** Membaca ukuran gambar tanpa perlu izin CORS dari server asalnya. */
export async function loadImage(url: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.referrerPolicy = 'no-referrer'
  image.src = url
  await image.decode()
  return image
}

/** Batas aman sisi terpanjang canvas di semua browser. */
const MAX_SIDE = 16_384

/** Dicek di salinan kecil; titik transparan ikut menurunkan alpha rata-ratanya. */
function isTransparent(source: HTMLCanvasElement): boolean {
  const probe = document.createElement('canvas')
  probe.width = Math.min(source.width, 256)
  probe.height = Math.min(source.height, 256)
  const context = probe.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, probe.width, probe.height)
  const { data } = context.getImageData(0, 0, probe.width, probe.height)
  return data.some((value, i) => i % 4 === 3 && value < 255)
}

/**
 * Menyiapkan gambar sesuai resolusi pilihan dalam format yang umum. Saat
 * diperbesar, detailnya ditambah AI bila `sharpen` diisi. Ukuran aslinya selalu
 * disebut di keterangan.
 */
export async function fitImage(
  blob: Blob,
  size: Quality,
  signal: AbortSignal,
  sharpen?: OnProgress
): Promise<{ blob: Blob; detail?: string }> {
  const url = URL.createObjectURL(blob)
  try {
    const image = await loadImage(url).catch(() => null)
    if (!image?.naturalWidth) {
      if (size === 'original') return { blob }
      return { blob, detail: 'ukuran asli, format ini tidak bisa diubah' }
    }

    const { naturalWidth: width, naturalHeight: height } = image
    const shortSide = Math.min(width, height)
    const dimensions = `${width}×${height}`
    const common = COMMON.includes(blob.type)
    const resize = size !== 'original' && size !== shortSide
    if (common && !resize) return { blob, detail: dimensions }
    if (await isAnimated(blob))
      return {
        blob,
        detail: resize
          ? `${dimensions}, ukuran asli supaya tetap bergerak`
          : dimensions,
      }

    const scale = resize
      ? Math.min(size / shortSide, MAX_SIDE / Math.max(width, height))
      : 1
    const canvas = document.createElement('canvas')
    const draw = () => {
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
      const context = canvas.getContext('2d')!
      context.imageSmoothingQuality = 'high'
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
    }
    draw()

    // SVG tidak punya resolusi tetap, jadi tetap tajam di ukuran berapa pun.
    const vector = blob.type === 'image/svg+xml'
    const png =
      vector || blob.type === 'image/png' || (!common && isTransparent(canvas))
    const type = png ? 'image/png' : 'image/jpeg'
    const target = { width: canvas.width, height: canvas.height }
    const newDimensions = `${target.width}×${target.height}`
    const enlarged = scale > 1 && !vector
    let note = enlarged ? `, diperbesar dari ${dimensions}` : ''
    if (enlarged && sharpen) {
      // Lepaskan memori canvas ini selama AI bekerja; isinya digambar ulang bila gagal.
      canvas.width = canvas.height = 0
      try {
        return {
          blob: await upscale({ blob, type, ...target }, signal, sharpen),
          detail: `${newDimensions}, dipertajam AI dari ${dimensions}`,
        }
      } catch (error) {
        signal.throwIfAborted()
        console.error(error)
        note += ' tanpa AI karena AI gagal berjalan di perangkat ini'
        draw()
      }
    }

    const result = await new Promise<Blob | null>(done =>
      canvas.toBlob(done, type, 0.95)
    )
    if (!result)
      return { blob, detail: `${dimensions}, terlalu besar untuk diubah` }
    return { blob: result, detail: newDimensions + note }
  } finally {
    URL.revokeObjectURL(url)
  }
}
