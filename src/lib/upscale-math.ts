/** Pembesaran model untuk sekali jalan. */
export const SCALE = 4
/** Sisi masukan model, sama dengan TILE di scripts/build-upscaler.mjs. */
export const TILE = 256

export interface Size {
  width: number
  height: number
}

/**
 * Ukuran yang dilewati sampai tujuan. Lebih dari 4× perlu beberapa tahap, dan
 * tahap terakhir selalu tepat 4× supaya setiap piksel hasilnya dibuat oleh model.
 */
export function planSteps(source: Size, target: Size): Size[] {
  const steps = [target]
  // Kelebihan sedikit di atas 4× tidak sepadan dengan satu tahap tambahan.
  while (steps[0].width > source.width * SCALE * 1.2)
    steps.unshift({
      width: Math.ceil(steps[0].width / SCALE),
      height: Math.ceil(steps[0].height / SCALE),
    })
  return steps
}

/** Potongan pada satu sumbu: mulai di `start`, mengisi tujuan dari `from` sampai `to`. */
export interface Segment {
  start: number
  from: number
  to: number
  /** Jumlah piksel keluaran model untuk satu piksel tujuan. */
  ratio: number
}

export function splitAxis(
  source: number,
  target: number,
  core: number
): Segment[] {
  const exact = (source * SCALE) / target
  // Beda tipis akibat pembulatan ukuran dianggap pas, supaya tidak jadi kabur.
  const ratio = Math.abs(exact - 1) < 0.01 ? 1 : exact
  const count = Math.ceil(source / core)
  const edge = (index: number) =>
    index === count
      ? target
      : Math.min(target, Math.round((index * core * SCALE) / ratio))
  return Array.from({ length: count }, (_, i) => ({
    start: i * core,
    from: edge(i),
    to: edge(i + 1),
    ratio,
  }))
}

/** Kernel Catmull-Rom: tajam, dan nilainya nol di semua titik bulat selain 0. */
function kernel(x: number): number {
  const d = Math.abs(x)
  if (d < 1) return (1.5 * d - 2.5) * d * d + 1
  if (d < 2) return ((-0.5 * d + 2.5) * d - 4) * d + 2
  return 0
}

export interface Tap {
  start: number
  weights: number[]
}

/** Bobot piksel keluaran model untuk setiap piksel tujuan di satu potongan. */
export function resampler({ start, from, to, ratio }: Segment, pad: number) {
  const width = Math.max(ratio, 1)
  const taps: Tap[] = []
  for (let target = from; target < to; target++) {
    const center = (target + 0.5) * ratio - 0.5 - (start - pad) * SCALE
    let first = Math.ceil(center - 2 * width)
    let weights: number[] = []
    for (let i = first; i <= center + 2 * width; i++)
      weights.push(kernel((i - center) / width))
    const used = weights.findIndex(weight => Math.abs(weight) > 1e-6)
    const end = weights.findLastIndex(weight => Math.abs(weight) > 1e-6)
    first += used
    weights = weights.slice(used, end + 1)
    const sum = weights.reduce((a, b) => a + b, 0)
    taps.push({ start: first, weights: weights.map(w => w / sum) })
  }
  const last = taps.at(-1)
  return {
    taps,
    first: taps[0]?.start ?? 0,
    last: last ? last.start + last.weights.length : 0,
  }
}

/** Memantulkan indeks di luar 0..size-1 kembali ke dalam. */
export function mirror(index: number, size: number): number {
  if (size === 1) return 0
  const period = 2 * size - 2
  const wrapped = ((index % period) + period) % period
  return wrapped < size ? wrapped : period - wrapped
}

/**
 * Hasil model yang benar, bila dirata-ratakan, warnanya hampir sama dengan
 * masukannya. Driver GPU yang bermasalah biasanya mengisi area hitam atau acak.
 */
export function isPlausible(
  tile: ArrayLike<number>,
  output: ArrayLike<number>
): boolean {
  const area = TILE / 8
  for (let top = 0; top < TILE; top += area)
    for (let left = 0; left < TILE; left += area)
      for (let channel = 0; channel < 3; channel++) {
        const from = average(tile, TILE, left, top, area, channel)
        const to = average(
          output,
          TILE * SCALE,
          left * SCALE,
          top * SCALE,
          area * SCALE,
          channel
        )
        if (Math.abs(from - to) > 32) return false
      }
  return true
}

function average(
  pixels: ArrayLike<number>,
  stride: number,
  left: number,
  top: number,
  size: number,
  channel: number
): number {
  let sum = 0
  for (let y = top; y < top + size; y++)
    for (let x = left; x < left + size; x++)
      sum += pixels[(y * stride + x) * 4 + channel]
  return sum / (size * size)
}
