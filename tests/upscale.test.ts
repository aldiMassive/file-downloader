import { describe, expect, it } from 'vitest'
import {
  isPlausible,
  mirror,
  planSteps,
  resampler,
  SCALE,
  splitAxis,
  TILE,
} from '../src/lib/upscale-math'

const PAD = 12
const CORE = TILE - 2 * PAD

describe('planSteps', () => {
  it('memakai satu tahap sampai sekitar 4×', () => {
    const target = { width: 4320, height: 5400 }
    expect(planSteps({ width: 1080, height: 1350 }, target)).toEqual([target])
    expect(planSteps({ width: 1000, height: 1250 }, target)).toEqual([target])
  })

  it('menutup pembesaran besar dengan tahap yang tepat 4×', () => {
    expect(
      planSteps({ width: 552, height: 574 }, { width: 4320, height: 4492 })
    ).toEqual([
      { width: 1080, height: 1123 },
      { width: 4320, height: 4492 },
    ])
    expect(
      planSteps({ width: 60, height: 60 }, { width: 4320, height: 4320 })
    ).toHaveLength(3)
  })
})

describe('potongan', () => {
  const sizes = [
    [552, 1080],
    [1080, 4320],
    [1123, 4491],
    [1000, 4320],
    [3000, 4320],
    [4000, 4001],
    [233, 700],
    [60, 180],
  ]

  it.each(sizes)('%i → %i menutup semua piksel tanpa celah', (from, to) => {
    const segments = splitAxis(from, to, CORE)
    expect(segments[0].from).toBe(0)
    expect(segments.at(-1)!.to).toBe(to)
    for (const [i, segment] of segments.slice(1).entries())
      expect(segment.from).toBe(segments[i].to)
  })

  it.each(sizes)('%i → %i hanya membaca piksel milik model', (from, to) => {
    for (const segment of splitAxis(from, to, CORE)) {
      const { taps, first, last } = resampler(segment, PAD)
      expect(taps).toHaveLength(segment.to - segment.from)
      expect(first).toBeGreaterThanOrEqual(0)
      expect(last).toBeLessThanOrEqual(TILE * SCALE)
      for (const { weights } of taps)
        expect(weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1)
    }
  })

  it('menyalin piksel apa adanya saat tepat 4×', () => {
    const [segment] = splitAxis(100, 400, CORE)
    const { taps } = resampler(segment, PAD)
    expect(taps[0]).toEqual({ start: PAD * SCALE, weights: [1] })
    expect(taps[399]).toEqual({ start: PAD * SCALE + 399, weights: [1] })
  })
})

it('mirror memantulkan indeks di luar gambar', () => {
  expect([-2, -1, 0, 3, 4, 5].map(i => mirror(i, 4))).toEqual([
    2, 1, 0, 3, 2, 1,
  ])
  expect(mirror(-7, 1)).toBe(0)
})

describe('isPlausible', () => {
  const tile = new Uint8ClampedArray(TILE * TILE * 4).fill(120)
  const output = () => new Uint8Array((TILE * SCALE) ** 2 * 4).fill(126)

  it('menerima hasil yang warnanya sama dengan masukannya', () => {
    expect(isPlausible(tile, output())).toBe(true)
  })

  it('menolak hasil yang sebagian hitam', () => {
    const broken = output()
    broken.fill(0, broken.length - TILE * SCALE * 4 * 200)
    expect(isPlausible(tile, broken)).toBe(false)
  })
})
