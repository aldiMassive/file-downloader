import type { UpscaleReply, UpscaleRequest } from './upscale.worker'

/** Porsi selesai (0–1), dan apakah terpaksa memakai CPU. */
export type OnSharpen = (ratio: number, cpu: boolean) => void

/**
 * Memperbesar gambar dengan AI di perangkat ini; gambarnya tidak dikirim ke mana
 * pun. Satu worker per gambar, jadi membatalkan atau selesai langsung melepas
 * semua memori GPU-nya.
 */
export async function upscale(
  request: UpscaleRequest,
  signal: AbortSignal,
  onProgress: OnSharpen
): Promise<Blob> {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./upscale.worker.ts', import.meta.url), {
    type: 'module',
  })
  try {
    return await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      })
      worker.onerror = event => reject(new Error(event.message))
      worker.onmessage = ({ data }: MessageEvent<UpscaleReply>) => {
        if ('ratio' in data) onProgress(data.ratio, data.cpu)
        else if ('blob' in data) resolve(data.blob)
        else reject(new Error(data.error))
      }
      worker.postMessage(request)
    })
  } finally {
    worker.terminate()
  }
}
