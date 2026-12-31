import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  CanvasSink,
  Conversion,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp3OutputFormat,
  Mp4OutputFormat,
  Output,
  StreamTarget,
} from 'mediabunny'
import type { OnProgress } from './http'
import { createTempFile, hasDiskStorage } from './temp'
import { UserError, type AudioQuality } from './types'

const open = (blob: Blob) =>
  new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })

async function openMp4() {
  if (hasDiskStorage()) {
    const file = await createTempFile()
    return {
      target: new StreamTarget(file.writable, { chunked: true }),
      read: async () => (await file.read()).slice(0, undefined, 'video/mp4'),
      remove: file.remove,
    }
  }
  const target = new BufferTarget()
  return {
    target,
    read: async () => new Blob([target.buffer!], { type: 'video/mp4' }),
    remove: async () => {},
  }
}

/** Menyatukan trek video dan audio tanpa encode ulang, jadi cepat dan kualitasnya utuh. */
export async function mergeToMp4(
  video: Blob,
  audio: Blob,
  signal: AbortSignal,
  onProgress: OnProgress
): Promise<Blob> {
  const videoTrack = await open(video).getPrimaryVideoTrack()
  const audioTrack = await open(audio).getPrimaryAudioTrack()
  const videoCodec = await videoTrack?.getCodec()
  const audioCodec = await audioTrack?.getCodec()
  if (!videoTrack || !audioTrack || !videoCodec || !audioCodec) {
    throw new UserError('File dari server sumber rusak. Coba unduh ulang.')
  }

  const file = await openMp4()
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target: file.target,
  })
  const videoSource = new EncodedVideoPacketSource(videoCodec)
  const audioSource = new EncodedAudioPacketSource(audioCodec)
  output.addVideoTrack(videoSource)
  output.addAudioTrack(audioSource)
  await output.start()

  const copyVideo = async () => {
    const decoderConfig = (await videoTrack.getDecoderConfig()) ?? undefined
    let copied = 0
    let percent = 0
    for await (const packet of new EncodedPacketSink(videoTrack).packets()) {
      signal.throwIfAborted()
      await videoSource.add(packet, { decoderConfig })
      copied += packet.byteLength
      // Lapor per persen saja; ada puluhan ribu paket dalam satu video.
      const now = Math.floor((copied / video.size) * 100)
      if (now > percent) onProgress((percent = now) / 100)
    }
    videoSource.close()
  }
  const copyAudio = async () => {
    const decoderConfig = (await audioTrack.getDecoderConfig()) ?? undefined
    for await (const packet of new EncodedPacketSink(audioTrack).packets()) {
      signal.throwIfAborted()
      await audioSource.add(packet, { decoderConfig })
    }
    audioSource.close()
  }

  try {
    await Promise.all([copyVideo(), copyAudio()])
    await output.finalize()
  } catch (error) {
    await output.cancel().catch(() => {})
    await file.remove()
    if (error instanceof DOMException && error.name === 'QuotaExceededError')
      throw new UserError(
        'Ruang penyimpanan browser tidak cukup. Pilih resolusi yang lebih rendah.'
      )
    throw error
  }
  return file.read()
}

export async function grabFrame(source: Blob): Promise<Blob> {
  const input = open(source)
  const track = await input.getPrimaryVideoTrack()
  if (!track || !(await track.canDecode())) {
    throw new UserError(
      'Browser ini tidak bisa membaca videonya. Coba pakai Chrome atau Edge terbaru.'
    )
  }
  // Detik pertama sering hitam, jadi ambil sedikit ke dalam video.
  const start = await track.getFirstTimestamp()
  const time = start + Math.min(1, (await track.computeDuration()) / 4)
  const frame = await new CanvasSink(track).getCanvas(time)
  if (!frame) throw new UserError('Gambar dari video ini tidak bisa diambil.')
  const { canvas } = frame
  if (canvas instanceof OffscreenCanvas)
    return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('toBlob gagal'))),
      'image/jpeg',
      0.92
    )
  )
}

export async function extractAudio(
  source: Blob,
  title: string,
  quality: AudioQuality,
  signal: AbortSignal,
  onProgress: OnProgress
): Promise<Blob> {
  const input = open(source)
  if (!(await input.getPrimaryAudioTrack()))
    throw new UserError('Postingan ini tidak punya suara.')

  const original = quality === 'original'
  if (!original && !(await canEncodeAudio('mp3'))) {
    const { registerMp3Encoder } = await import('@mediabunny/mp3-encoder')
    registerMp3Encoder()
  }

  const target = new BufferTarget()
  const conversion = await Conversion.init({
    input,
    output: new Output({
      format: original
        ? new Mp4OutputFormat({ fastStart: 'in-memory' })
        : new Mp3OutputFormat(),
      target,
    }),
    tracks: 'primary',
    video: { discard: true },
    // Tanpa codec, paket audionya disalin apa adanya.
    audio: original ? {} : { codec: 'mp3', bitrate: quality },
    tags: { title },
    showWarnings: false,
  })
  if (!conversion.isValid) {
    throw new UserError(
      window.isSecureContext
        ? 'Browser ini tidak bisa mengubah audionya ke MP3. Coba pakai Chrome atau Edge terbaru.'
        : 'MP3 hanya bisa dibuat bila halaman dibuka lewat localhost atau HTTPS.'
    )
  }
  conversion.onProgress = ratio => onProgress(ratio)
  const cancel = () => void conversion.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await conversion.execute()
  } finally {
    signal.removeEventListener('abort', cancel)
  }
  signal.throwIfAborted()
  const type = original ? 'audio/mp4' : 'audio/mpeg'
  return new Blob([target.buffer!], { type })
}
