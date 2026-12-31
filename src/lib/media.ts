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
} from 'mediabunny'
import type { OnProgress } from './http'
import { UserError } from './types'

const open = (blob: Blob) =>
  new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })

/** Menyatukan trek video dan audio tanpa encode ulang, jadi cepat dan kualitasnya utuh. */
export async function mergeToMp4(
  video: Blob,
  audio: Blob,
  signal: AbortSignal
): Promise<Blob> {
  const videoTrack = await open(video).getPrimaryVideoTrack()
  const audioTrack = await open(audio).getPrimaryAudioTrack()
  const videoCodec = await videoTrack?.getCodec()
  const audioCodec = await audioTrack?.getCodec()
  if (!videoTrack || !audioTrack || !videoCodec || !audioCodec) {
    throw new UserError('File dari server sumber rusak. Coba unduh ulang.')
  }

  const target = new BufferTarget()
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target,
  })
  const videoSource = new EncodedVideoPacketSource(videoCodec)
  const audioSource = new EncodedAudioPacketSource(audioCodec)
  output.addVideoTrack(videoSource)
  output.addAudioTrack(audioSource)
  await output.start()

  const copyVideo = async () => {
    const decoderConfig = (await videoTrack.getDecoderConfig()) ?? undefined
    for await (const packet of new EncodedPacketSink(videoTrack).packets()) {
      signal.throwIfAborted()
      await videoSource.add(packet, { decoderConfig })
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
    throw error
  }
  return new Blob([target.buffer!], { type: 'video/mp4' })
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

export async function toMp3(
  source: Blob,
  title: string,
  signal: AbortSignal,
  onProgress: OnProgress
): Promise<Blob> {
  const input = open(source)
  if (!(await input.getPrimaryAudioTrack()))
    throw new UserError('Postingan ini tidak punya suara.')

  if (!(await canEncodeAudio('mp3'))) {
    const { registerMp3Encoder } = await import('@mediabunny/mp3-encoder')
    registerMp3Encoder()
  }

  const target = new BufferTarget()
  const conversion = await Conversion.init({
    input,
    output: new Output({ format: new Mp3OutputFormat(), target }),
    tracks: 'primary',
    video: { discard: true },
    audio: { codec: 'mp3', bitrate: 192_000 },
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
  return new Blob([target.buffer!], { type: 'audio/mpeg' })
}
