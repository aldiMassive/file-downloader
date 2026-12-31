import type { RunTile } from './upscale-gpu'
import { createGpuModel } from './upscale-gpu'
import {
  isPlausible,
  mirror,
  planSteps,
  resampler,
  SCALE,
  splitAxis,
  TILE,
  type Size,
} from './upscale-math'

export interface UpscaleRequest extends Size {
  blob: Blob
  type: string
}

export type UpscaleReply =
  { ratio: number; cpu: boolean } | { blob: Blob } | { error: string }

/** Piksel tetangga di tiap sisi, supaya sambungan antarpotongan tidak terlihat. */
const PAD = 12
const CORE = TILE - 2 * PAD
/** Sisi keluaran model. */
const OUT = TILE * SCALE

const reply = (message: UpscaleReply) => postMessage(message)
const modelUrl = (file: string) => `${import.meta.env.BASE_URL}models/${file}`

/**
 * GPU dipakai lebih dulu. Bila tidak ada, terlalu lambat, berhenti di tengah
 * jalan, atau hasilnya rusak karena driver lama, potongan itu diulang dan sisanya
 * dikerjakan di CPU.
 */
function createModel() {
  let gpu: Promise<RunTile | null> = createGpuModel(
    modelUrl('upscaler.bin')
  ).catch(giveUp)
  let cpu: Promise<RunTile> | undefined
  function giveUp(reason: unknown) {
    console.warn('GPU tidak dipakai:', reason)
    return null
  }
  const run: RunTile = async tile => {
    const runOnGpu = await gpu
    if (runOnGpu) {
      const output = await runOnGpu(tile).catch(giveUp)
      const usable = output !== null && isPlausible(tile, output)
      if (output && !usable) giveUp('hasilnya rusak')
      if (usable) return output
      gpu = Promise.resolve(null)
    }
    cpu ??= import('./upscale-cpu').then(({ createCpuModel }) =>
      createCpuModel(modelUrl('upscaler.onnx'))
    )
    return (await cpu)(tile)
  }
  return { run, usesCpu: () => cpu !== undefined }
}

function createContext({ width, height }: Size) {
  const context = new OffscreenCanvas(width, height).getContext('2d', {
    willReadFrequently: true,
  })
  if (!context) throw new Error('Canvas tidak tersedia')
  return context
}

/**
 * Memperbesar gambar potongan demi potongan. Tiap potongan diperbesar 4× oleh
 * model, lalu langsung ditempatkan pada ukuran tujuannya.
 */
async function enlarge(
  run: RunTile,
  source: ImageData,
  target: Size,
  onTile: () => void
): Promise<OffscreenCanvasRenderingContext2D> {
  const context = createContext(target)
  const columns = splitAxis(source.width, target.width, CORE)
  const rows = splitAxis(source.height, target.height, CORE)

  for (const row of rows) {
    const vertical = resampler(row, PAD)
    for (const column of columns) {
      const horizontal = resampler(column, PAD)
      const pixels = await run(
        readTile(source, column.start - PAD, row.start - PAD)
      )
      const width = column.to - column.from
      const height = row.to - row.from
      const image = new ImageData(width, height)
      const lines = new Float32Array(OUT * width)
      for (let channel = 0; channel < 3; channel++) {
        for (let y = vertical.first; y < vertical.last; y++)
          for (let x = 0; x < width; x++) {
            let sum = 0
            const { start, weights } = horizontal.taps[x]
            for (let i = 0; i < weights.length; i++)
              sum += weights[i] * pixels[(y * OUT + start + i) * 4 + channel]
            lines[y * width + x] = sum
          }
        for (let y = 0; y < height; y++) {
          const { start, weights } = vertical.taps[y]
          for (let x = 0; x < width; x++) {
            let sum = 0
            for (let i = 0; i < weights.length; i++)
              sum += weights[i] * lines[(start + i) * width + x]
            image.data[(y * width + x) * 4 + channel] = sum
          }
        }
      }
      for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255
      context.putImageData(image, column.from, row.from)
      onTile()
    }
  }
  return context
}

/** Di luar batas gambar, pikselnya dicerminkan agar tepinya tidak bergaris. */
function readTile(source: ImageData, left: number, top: number) {
  const tile = new Uint8ClampedArray(TILE * TILE * 4)
  let to = 0
  for (let y = 0; y < TILE; y++) {
    const line = mirror(top + y, source.height) * source.width
    for (let x = 0; x < TILE; x++) {
      const from = (line + mirror(left + x, source.width)) * 4
      for (let channel = 0; channel < 4; channel++)
        tile[to++] = source.data[from + channel]
    }
  }
  return tile
}

/** Memisahkan transparansi menjadi gambar abu-abu, atau null bila gambarnya solid. */
function splitAlpha(
  bitmap: ImageBitmap,
  context: OffscreenCanvasRenderingContext2D
): ImageData | null {
  const { width, height } = bitmap
  const alpha = context.getImageData(0, 0, width, height)
  const { data } = alpha
  let solid = true
  for (let i = 0; i < data.length; i += 4) {
    data[i] = data[i + 1] = data[i + 2] = data[i + 3]
    if (data[i + 3] < 255) solid = false
    data[i + 3] = 255
  }
  if (solid) return null

  // Warna tepi dilebarkan ke area transparan supaya tidak muncul garis gelap.
  context.globalCompositeOperation = 'destination-over'
  for (let size = 2; size < Math.max(width, height); size *= 2) {
    const small = createContext({
      width: Math.ceil(width / size),
      height: Math.ceil(height / size),
    })
    small.drawImage(bitmap, 0, 0, small.canvas.width, small.canvas.height)
    context.drawImage(small.canvas, 0, 0, width, height)
  }
  context.fillRect(0, 0, width, height)
  return alpha
}

async function upscale({ blob, type, width, height }: UpscaleRequest) {
  const model = createModel()
  const bitmap = await createImageBitmap(blob)
  const original = createContext(bitmap)
  original.drawImage(bitmap, 0, 0)
  const alpha = splitAlpha(bitmap, original)
  const steps = planSteps(bitmap, { width, height })

  const layers = alpha ? 2 : 1
  let total = 0
  let from: Size = bitmap
  for (const step of steps) {
    total +=
      layers * Math.ceil(from.width / CORE) * Math.ceil(from.height / CORE)
    from = step
  }
  let done = 0
  const onTile = () => reply({ ratio: ++done / total, cpu: model.usesCpu() })
  const enlargeAll = async (image: ImageData) => {
    let context: OffscreenCanvasRenderingContext2D | undefined
    for (const step of steps) {
      if (context) {
        const { canvas } = context
        image = context.getImageData(0, 0, canvas.width, canvas.height)
      }
      context = await enlarge(model.run, image, step, onTile)
    }
    return context!
  }

  const result = await enlargeAll(
    original.getImageData(0, 0, bitmap.width, bitmap.height)
  )
  if (alpha) {
    const mask = await enlargeAll(alpha)
    const strip = 512
    for (let y = 0; y < height; y += strip) {
      const rows = Math.min(strip, height - y)
      const image = result.getImageData(0, y, width, rows)
      const { data } = mask.getImageData(0, y, width, rows)
      for (let i = 0; i < data.length; i += 4) image.data[i + 3] = data[i]
      result.putImageData(image, 0, y)
    }
  }
  return result.canvas.convertToBlob({ type, quality: 0.95 })
}

addEventListener('message', async (event: MessageEvent<UpscaleRequest>) => {
  try {
    reply({ blob: await upscale(event.data) })
  } catch (error) {
    reply({ error: String(error) })
  }
})
