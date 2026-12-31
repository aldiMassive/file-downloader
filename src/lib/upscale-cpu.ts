import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import type { RunTile } from './upscale-gpu'
import { TILE } from './upscale-math'

/** Jalan di semua perangkat, tetapi sekitar 10 kali lebih lama daripada GPU. */
export async function createCpuModel(url: string): Promise<RunTile> {
  ort.env.wasm.wasmPaths = { wasm: wasmUrl }
  const session = await ort.InferenceSession.create(url)
  return async tile => {
    const pixels = TILE * TILE
    const input = new Float32Array(3 * pixels)
    for (let i = 0; i < pixels; i++)
      for (let channel = 0; channel < 3; channel++)
        input[channel * pixels + i] = tile[i * 4 + channel] / 255
    const { output } = await session.run({
      input: new ort.Tensor('float32', input, [1, 3, TILE, TILE]),
    })
    const planes = output.data as Float32Array
    const size = planes.length / 3
    const result = new Uint8ClampedArray(size * 4)
    for (let i = 0; i < size; i++)
      for (let channel = 0; channel < 3; channel++)
        result[i * 4 + channel] = planes[channel * size + i] * 255
    return new Uint8Array(result.buffer)
  }
}
