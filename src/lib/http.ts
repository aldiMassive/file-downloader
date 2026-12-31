import { UserError } from './types'

/** Dipanggil dengan porsi selesai (0–1), atau null bila ukurannya tidak diketahui. */
export type OnProgress = (ratio: number | null) => void

const isAbort = (error: unknown) =>
  error instanceof DOMException && error.name === 'AbortError'

export async function request(
  url: string,
  signal: AbortSignal,
  timeoutMs = 25_000
): Promise<Response> {
  // Batas waktu hanya untuk menunggu respons awal, bukan lamanya unduhan.
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), timeoutMs)
  try {
    return await fetch(url, {
      signal: AbortSignal.any([signal, timeout.signal]),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })
  } catch (error) {
    if (signal.aborted) throw error
    throw new UserError(
      isAbort(error)
        ? 'Server sumber terlalu lama merespons. Coba lagi sebentar lagi.'
        : 'Tidak bisa terhubung ke server sumber. Periksa koneksi internet, lalu coba lagi.'
    )
  } finally {
    clearTimeout(timer)
  }
}

async function readBody(
  response: Response,
  onProgress: OnProgress
): Promise<Blob> {
  const total = Number(response.headers.get('content-length')) || 0
  const type = response.headers.get('content-type') ?? ''
  if (!response.body) return response.blob()

  const reader = response.body.getReader()
  const parts: Blob[] = []
  let pending: Uint8Array<ArrayBuffer>[] = []
  let pendingBytes = 0
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    pending.push(value)
    pendingBytes += value.byteLength
    received += value.byteLength
    // Lipat ke Blob berkala supaya browser bisa memindahkannya dari RAM ke disk.
    if (pendingBytes > 16 * 1024 * 1024) {
      parts.push(new Blob(pending))
      pending = []
      pendingBytes = 0
    }
    onProgress(total ? Math.min(received / total, 1) : null)
  }
  if (total && received < total)
    throw new UserError('Unduhan terputus di tengah jalan. Coba lagi.')
  return new Blob([...parts, ...pending], { type })
}

/** Mengunduh dari URL pertama yang berhasil. */
export async function download(
  urls: string[],
  signal: AbortSignal,
  onProgress: OnProgress
): Promise<Blob> {
  let failure: unknown = new UserError('File sumber tidak ditemukan.')
  for (const url of urls) {
    try {
      const response = await request(url, signal)
      if (!response.ok)
        throw new UserError(
          `Server sumber menolak unduhan (${response.status}). Coba lagi.`
        )
      return await readBody(response, onProgress)
    } catch (error) {
      if (signal.aborted) throw error
      failure = error
    }
  }
  throw failure instanceof UserError
    ? failure
    : new UserError('Unduhan terputus di tengah jalan. Coba lagi.')
}
