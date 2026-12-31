/**
 * Penyimpanan sementara di disk (Origin Private File System) untuk hasil
 * penggabungan, supaya video 4K tidak perlu ditampung di RAM.
 */
const FOLDER = 'hasil'
const MAX_AGE_MS = 60 * 60 * 1000

export const hasDiskStorage = () =>
  typeof navigator.storage?.getDirectory === 'function'

let previous: string | undefined

async function folder() {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(FOLDER, { create: true })
}

/** Menghapus sisa file lama. Yang baru dibiarkan, mungkin milik tab lain. */
export async function sweepTemp(): Promise<void> {
  if (!hasDiskStorage()) return
  const dir = await folder()
  for await (const name of dir.keys()) {
    const createdAt = Number.parseInt(name, 10)
    if (Date.now() - createdAt > MAX_AGE_MS)
      await dir.removeEntry(name).catch(() => {})
  }
}

export async function createTempFile() {
  const dir = await folder()
  if (previous) await dir.removeEntry(previous).catch(() => {})
  const name = `${Date.now()}-${crypto.randomUUID()}.mp4`
  const handle = await dir.getFileHandle(name, { create: true })
  previous = name
  return {
    writable: await handle.createWritable(),
    read: () => handle.getFile(),
    remove: () => dir.removeEntry(name).catch(() => {}),
  }
}
