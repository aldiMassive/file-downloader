/**
 * Membuat model di public/models/ dari bobot resmi Real-ESRGAN
 * (realesr-general-wdn-x4v3, lisensi BSD-3-Clause): upscaler.bin untuk GPU dan
 * upscaler.onnx untuk CPU. Hanya perlu dijalankan ulang bila modelnya ingin
 * diubah: node scripts/build-upscaler.mjs [file.pth]
 *
 * File .pth adalah zip berisi tensor mentah. Isinya dibaca langsung sebagai angka,
 * tanpa menjalankan pickle di dalamnya.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'

const WEIGHTS =
  'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-wdn-x4v3.pth'
const OUTPUT = 'public/models'
/** Porsi tekstur foto asli yang dikembalikan bila terhapus oleh model (0–1). */
const FIDELITY = 0.7
const FEATURES = 64
const BODY_CONVS = 32
const SCALE = 4
/** Sisi masukan, sama dengan TILE di src/lib/upscale-math.ts. */
const TILE = 256

async function loadWeights(file) {
  const zip = file
    ? await readFile(file)
    : Buffer.from(await (await fetch(WEIGHTS)).arrayBuffer())
  const end = zip.lastIndexOf('PK\x05\x06', undefined, 'latin1')
  let at = zip.readUInt32LE(end + 16)
  const tensors = []
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    const nameLength = zip.readUInt16LE(at + 28)
    const entry = zip.toString('utf8', at + 46, at + 46 + nameLength)
    const local = zip.readUInt32LE(at + 42)
    const start =
      local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const raw = zip.subarray(start, start + zip.readUInt32LE(at + 20))
    const index = entry.match(/\/data\/(\d+)$/)?.[1]
    if (index) {
      const bytes = zip.readUInt16LE(at + 10) ? inflateRawSync(raw) : raw
      tensors[index] = new Float32Array(new Uint8Array(bytes).buffer)
    }
    at +=
      46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return tensors
}

// Penulis protobuf secukupnya untuk format ONNX.
const varint = value => {
  const bytes = []
  for (let n = BigInt(value); ; n >>= 7n) {
    if (n < 128n) return Buffer.from([...bytes, Number(n)])
    bytes.push(Number(n & 127n) | 128)
  }
}
const int = (field, value) => Buffer.concat([varint(field << 3), varint(value)])
const bytes = (field, value) => {
  const data = Buffer.from(value)
  return Buffer.concat([varint((field << 3) | 2), varint(data.length), data])
}
const message = (field, ...parts) => bytes(field, Buffer.concat(parts))

const attribute = (name, value) => {
  const [type, body] = Array.isArray(value)
    ? [7, value.map(v => int(8, v))]
    : typeof value === 'string'
      ? [3, [bytes(4, value)]]
      : [2, [int(3, value)]]
  return message(5, bytes(1, name), ...body, int(20, type))
}
const node = (op, inputs, output, attributes = {}) =>
  message(
    1,
    ...inputs.map(name => bytes(1, name)),
    bytes(2, output),
    bytes(4, op),
    ...Object.entries(attributes).map(([k, v]) => attribute(k, v))
  )

function toFloat16(values) {
  const out = new Uint16Array(values.length)
  const f32 = new Float32Array(1)
  const u32 = new Uint32Array(f32.buffer)
  values.forEach((value, i) => {
    f32[0] = value
    const sign = (u32[0] >>> 16) & 0x8000
    const magnitude = Math.abs(value)
    if (magnitude >= 65520) out[i] = sign | 0x7c00
    else if (magnitude < 2 ** -14)
      out[i] = sign | Math.round(magnitude * 2 ** 24)
    else {
      const exponent = Math.floor(Math.log2(magnitude))
      const mantissa = Math.round((magnitude / 2 ** exponent - 1) * 1024)
      out[i] = sign | (((exponent + 15) << 10) + mantissa)
    }
  })
  return out
}

const FLOAT = 1
const FLOAT16 = 10

function buildOnnx(weights) {
  const nodes = []
  const initializers = []
  const tensor = (name, dims, values) => {
    const expected = dims.reduce((a, b) => a * b, 1)
    if (values.length !== expected)
      throw new Error(`${name}: ${values.length} angka, seharusnya ${expected}`)
    const data = toFloat16(values)
    initializers.push(
      message(
        5,
        ...dims.map(d => int(1, d)),
        int(2, FLOAT16),
        bytes(8, name),
        bytes(9, new Uint8Array(data.buffer))
      )
    )
    return name
  }

  let next = 0
  const image = 'half'
  let current = image
  nodes.push(node('Cast', ['input'], image, { to: FLOAT16 }))
  const conv = (id, from, to) => {
    const weight = tensor(`w${id}`, [to, from, 3, 3], weights[next++])
    const bias = tensor(`b${id}`, [to], weights[next++])
    nodes.push(
      node('Conv', [current, weight, bias], `c${id}`, {
        kernel_shape: [3, 3],
        pads: [1, 1, 1, 1],
      })
    )
    current = `c${id}`
  }
  for (let i = 0; i <= BODY_CONVS; i++) {
    conv(i, i ? FEATURES : 3, FEATURES)
    const slope = tensor(`s${i}`, [FEATURES, 1, 1], weights[next++])
    nodes.push(node('PRelu', [current, slope], `a${i}`))
    current = `a${i}`
  }
  conv('out', FEATURES, 3 * SCALE ** 2)
  if (next !== weights.length)
    throw new Error(`${weights.length - next} tensor tidak terpakai`)

  // Menambahkan gambar asli ke tiap kanal sebelum PixelShuffle sama dengan
  // memperbesarnya secara nearest-neighbour sesudahnya, tapi lebih ringan.
  const parts = [0, 1, 2].flatMap(c => Array(SCALE ** 2).fill(`rgb${c}`))
  nodes.push(
    message(
      1,
      bytes(1, image),
      ...[0, 1, 2].map(c => bytes(2, `rgb${c}`)),
      bytes(4, 'Split'),
      attribute('axis', 1),
      attribute('num_outputs', 3)
    ),
    node('Concat', parts, 'base', { axis: 1 }),
    node('Add', [current, 'base'], 'sum'),
    node('DepthToSpace', ['sum'], 'sharp', { blocksize: SCALE, mode: 'CRD' })
  )

  // Hasil model diperkecil lagi lalu dibandingkan dengan masukannya. Selisihnya
  // adalah tekstur asli yang ikut terhapus, jadi ditambahkan kembali.
  tensor('fidelity', [1], new Float32Array([FIDELITY]))
  initializers.push(
    message(
      5,
      int(1, 4),
      int(2, FLOAT),
      bytes(8, 'scales'),
      bytes(9, new Uint8Array(new Float32Array([1, 1, SCALE, SCALE]).buffer))
    )
  )
  nodes.push(
    node('AveragePool', ['sharp'], 'seen', {
      kernel_shape: [SCALE, SCALE],
      strides: [SCALE, SCALE],
    }),
    node('Sub', [image, 'seen'], 'lost'),
    node('Mul', ['lost', 'fidelity'], 'texture'),
    node('Resize', ['texture', '', 'scales'], 'restored', { mode: 'linear' }),
    node('Add', ['sharp', 'restored'], 'large'),
    node('Cast', ['large'], 'output', { to: FLOAT })
  )

  const value = (field, name, size) =>
    message(
      field,
      bytes(1, name),
      message(
        2,
        message(
          1,
          int(1, FLOAT),
          message(2, ...[1, 3, size, size].map(d => message(1, int(1, d))))
        )
      )
    )
  return Buffer.concat([
    int(1, 8),
    bytes(2, 'download-anything'),
    message(
      7,
      ...nodes,
      bytes(2, 'realesr-general-wdn-x4v3'),
      ...initializers,
      value(11, 'input', TILE),
      value(12, 'output', TILE * SCALE)
    ),
    message(8, bytes(1, ''), int(2, 18)),
  ])
}

/**
 * Bobot untuk shader di src/lib/upscale-gpu.ts. Satu blok menghitung 4 kanal
 * keluaran: 144 matriks 4×4 (16 lapis × 9 titik), lalu bias dan kemiringan PReLU,
 * dibulatkan ke kelipatan 256 byte sesuai aturan penempatan buffer uniform.
 */
function buildBlocks(weights) {
  const blocks = []
  let next = 0
  const layer = (from, to, activated) => {
    const weight = weights[next++]
    const bias = weights[next++]
    const slope = activated ? weights[next++] : null
    for (let first = 0; first < to; first += 4) {
      const block = new Float32Array(9472 / 4)
      for (let row = 0; row < 4; row++) {
        const out = first + row
        for (let input = 0; input < from; input++)
          for (let tap = 0; tap < 9; tap++) {
            const matrix = Math.floor(input / 4) * 9 + tap
            block[matrix * 16 + (input % 4) * 4 + row] =
              weight[(out * from + input) * 9 + tap]
          }
        block[9216 / 4 + row] = bias[out]
        block[9216 / 4 + 4 + row] = slope ? slope[out] : 1
      }
      blocks.push(Buffer.from(block.buffer))
    }
  }
  layer(3, FEATURES, true)
  for (let i = 0; i < BODY_CONVS; i++) layer(FEATURES, FEATURES, true)
  layer(FEATURES, 3 * SCALE ** 2, false)
  return Buffer.concat(blocks)
}

const weights = await loadWeights(process.argv[2])
await mkdir(OUTPUT, { recursive: true })
await writeFile(path.join(OUTPUT, 'upscaler.onnx'), buildOnnx(weights))
await writeFile(path.join(OUTPUT, 'upscaler.bin'), buildBlocks(weights))
