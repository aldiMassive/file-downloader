import { SCALE, TILE } from './upscale-math'

/**
 * Menjalankan model lewat WebGL2, bukan WebGPU, supaya GPU lama dari Intel,
 * NVIDIA, dan AMD tetap terpakai. Hanya memakai batas minimum yang dijamin
 * standar WebGL2: 4 keluaran per gambar, blok uniform 16 KB, tekstur 2048.
 *
 * 64 kanal fitur disimpan sebagai 16 lapis tekstur RGBA. Satu konvolusi adalah
 * empat kali gambar, masing-masing mengisi empat lapis.
 */
const FEATURE_LAYERS = 16
const OUTPUT = TILE * SCALE
/** Tata letak upscaler.bin, sama dengan scripts/build-upscaler.mjs. */
const WEIGHT_BYTES = 9216
const EXTRA_BYTES = 32
const BLOCK_BYTES = 9472
const BODY_CONVS = 32
/** Porsi tekstur asli yang dikembalikan, sama dengan scripts/build-upscaler.mjs. */
const FIDELITY = 0.7
/** Jumlah konvolusi yang boleh mengantre di GPU, supaya GPU lambat tidak diputus. */
const MAX_QUEUED = 3
/** GPU yang butuh lebih lama dari ini per potongan kalah cepat dari CPU. */
const MAX_TIME = 12_000

const VERTEX = `#version 300 es
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4(corner * 4.0 - 1.0, 0, 1);
}`

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray source;
`

const each = (count: number, line: (index: number) => string) =>
  Array.from({ length: count }, (_, i) => line(i)).join('\n')

// Tiap blok bobot hanya berisi satu array. Bila digabung dengan nilai lain,
// Direct3D butuh beberapa detik untuk mengompilasi shader ini.
const CONVOLUTION = `${HEADER}
uniform int layers;
${each(
  4,
  i => `layout(std140) uniform Weights${i} { mat4 weights${i}[144]; };
layout(std140) uniform Extra${i} { vec4 bias${i}; vec4 slope${i}; };
layout(location = ${i}) out vec4 result${i};`
)}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 value;
  ${each(4, i => `vec4 sum${i} = bias${i};`)}
  ${each(9, t => `ivec2 at${t} = clamp(at + ivec2(${(t % 3) - 1}, ${Math.floor(t / 3) - 1}), 0, ${TILE - 1});`)}
  for (int layer = 0; layer < layers; layer++) {
    int index = layer * 9;
    ${each(
      9,
      t => `value = texelFetch(source, ivec3(at${t}, layer), 0);
    ${each(4, i => `sum${i} += weights${i}[index + ${t}] * value;`)}`
    )}
  }
  ${each(4, i => `result${i} = max(sum${i}, 0.0) + slope${i} * min(sum${i}, 0.0);`)}
}`

// Rata-rata tambahan detail per piksel masukan: bagian yang menjauh dari foto asli.
const DRIFT = `${HEADER}
out vec4 color;
float total(int first) {
  float sum = 0.0;
  for (int i = 0; i < 4; i++)
    sum += dot(texelFetch(source, ivec3(gl_FragCoord.xy, first + i), 0), vec4(1));
  return sum / 16.0;
}
void main() {
  color = vec4(total(0), total(4), total(8), 1);
}`

const ASSEMBLE = `${HEADER}
uniform sampler2DArray image;
uniform sampler2D drift;
out vec4 color;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  ivec2 pixel = at >> 2;
  ivec2 part = at & 3;
  vec4 pick = vec4(equal(ivec4(part.x), ivec4(0, 1, 2, 3)));
  vec3 detail = vec3(
    dot(texelFetch(source, ivec3(pixel, part.y), 0), pick),
    dot(texelFetch(source, ivec3(pixel, part.y + 4), 0), pick),
    dot(texelFetch(source, ivec3(pixel, part.y + 8), 0), pick)
  );
  vec3 original = texelFetch(image, ivec3(pixel, 0), 0).rgb;
  vec3 excess = texture(drift, gl_FragCoord.xy / ${OUTPUT}.0).rgb;
  color = vec4(original + detail - ${FIDELITY} * excess, 1);
}`

/** Memperbesar satu potongan RGBA TILE×TILE menjadi 4×, juga dalam RGBA. */
export type RunTile = (
  tile: Uint8ClampedArray<ArrayBuffer>
) => Promise<Uint8Array>

/** Mengembalikan null bila perangkat ini tidak punya GPU yang memadai. */
export async function createGpuModel(url: string): Promise<RunTile | null> {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2', {
    // Di laptop dua GPU, pilih NVIDIA atau AMD-nya.
    powerPreference: 'high-performance',
    // Tolak GPU tiruan yang sebenarnya berjalan di CPU.
    failIfMajorPerformanceCaveat: true,
    antialias: false,
    depth: false,
  })
  if (
    !gl ||
    !(
      gl.getExtension('EXT_color_buffer_float') ||
      gl.getExtension('EXT_color_buffer_half_float')
    )
  )
    return null

  const response = await fetch(url)
  if (!response.ok) throw new Error(`Model gagal dimuat: ${response.status}`)
  const weights = gl.createBuffer()
  gl.bindBuffer(gl.UNIFORM_BUFFER, weights)
  gl.bufferData(gl.UNIFORM_BUFFER, await response.arrayBuffer(), gl.STATIC_DRAW)

  const convolution = createProgram(gl, CONVOLUTION)
  const drift = createProgram(gl, DRIFT)
  const assemble = createProgram(gl, ASSEMBLE)
  const layers = gl.getUniformLocation(convolution, 'layers')

  const array = gl.TEXTURE_2D_ARRAY
  const image = createTexture(gl, array, gl.RGBA8, TILE, 1)
  const features = [0, 1].map(() => {
    const texture = createTexture(gl, array, gl.RGBA16F, TILE, FEATURE_LAYERS)
    const targets = [0, 4, 8, 12].map(first =>
      createTarget(gl, 4, i =>
        gl.framebufferTextureLayer(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0 + i,
          texture,
          0,
          first + i
        )
      )
    )
    return { texture, targets }
  })
  const flat = (format: number, size: number) => {
    const texture = createTexture(gl, gl.TEXTURE_2D, format, size)
    const target = createTarget(gl, 1, () =>
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        texture,
        0
      )
    )
    return { texture, target }
  }
  const driftMap = flat(gl.RGBA16F, TILE)
  const result = flat(gl.RGBA8, OUTPUT)

  const bind = (unit: number, target: number, texture: WebGLTexture) => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(target, texture)
  }
  const draw = (target: WebGLFramebuffer, size: number) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target)
    gl.viewport(0, 0, size, size)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  return async tile => {
    bind(1, array, image)
    gl.texSubImage3D(
      array,
      0,
      0,
      0,
      0,
      TILE,
      TILE,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      tile
    )

    gl.useProgram(convolution)
    const queue: WebGLSync[] = []
    let current = image
    let start = 0
    let block = 0
    for (let i = 0; i < BODY_CONVS + 2; i++) {
      const next = features[i % 2]
      // Lapisan terakhir hanya 48 kanal: 3 warna × 16 piksel keluaran.
      const targets = i > BODY_CONVS ? next.targets.slice(0, 3) : next.targets
      gl.uniform1i(layers, i ? FEATURE_LAYERS : 1)
      bind(0, array, current)
      for (const target of targets) {
        for (let k = 0; k < 4; k++) {
          const start = block++ * BLOCK_BYTES
          const range = (index: number, offset: number, size: number) =>
            gl.bindBufferRange(
              gl.UNIFORM_BUFFER,
              index,
              weights,
              start + offset,
              size
            )
          range(k, 0, WEIGHT_BYTES)
          range(k + 4, WEIGHT_BYTES, EXTRA_BYTES)
        }
        draw(target, TILE)
      }
      current = next.texture

      queue.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!)
      gl.flush()
      if (queue.length > MAX_QUEUED) {
        await finished(gl, queue.shift()!)
        // Dihitung setelah konvolusi pertama, jadi kompilasi shader tidak ikut.
        start ||= performance.now()
        if (performance.now() - start > MAX_TIME)
          throw new Error('GPU ini terlalu lambat')
      }
    }

    gl.useProgram(drift)
    bind(0, array, current)
    draw(driftMap.target, TILE)
    gl.useProgram(assemble)
    bind(2, gl.TEXTURE_2D, driftMap.texture)
    draw(result.target, OUTPUT)
    for (const sync of queue) await finished(gl, sync)

    const pixels = new Uint8Array(OUTPUT * OUTPUT * 4)
    gl.readPixels(0, 0, OUTPUT, OUTPUT, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    const error = gl.getError()
    if (error) throw new Error(`WebGL error ${error}`)
    return pixels
  }
}

async function finished(gl: WebGL2RenderingContext, sync: WebGLSync) {
  for (;;) {
    const status = gl.clientWaitSync(sync, 0, 0)
    if (status === gl.WAIT_FAILED || gl.isContextLost())
      throw new Error('GPU berhenti merespons')
    if (status !== gl.TIMEOUT_EXPIRED) return gl.deleteSync(sync)
    await new Promise(done => setTimeout(done))
  }
}

function createProgram(gl: WebGL2RenderingContext, fragment: string) {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(`Shader ditolak: ${gl.getProgramInfoLog(program)}`)

  gl.useProgram(program)
  for (const [unit, name] of ['source', 'image', 'drift'].entries())
    gl.uniform1i(gl.getUniformLocation(program, name), unit)
  for (let i = 0; i < 4; i++)
    for (const [name, binding] of [
      [`Weights${i}`, i],
      [`Extra${i}`, i + 4],
    ] as const) {
      const index = gl.getUniformBlockIndex(program, name)
      if (index !== gl.INVALID_INDEX)
        gl.uniformBlockBinding(program, index, binding)
    }
  return program
}

function createTexture(
  gl: WebGL2RenderingContext,
  target: number,
  format: number,
  size: number,
  layers?: number
) {
  const texture = gl.createTexture()
  gl.bindTexture(target, texture)
  if (layers) gl.texStorage3D(target, 1, format, size, size, layers)
  else gl.texStorage2D(target, 1, format, size, size)
  const filter = layers ? gl.NEAREST : gl.LINEAR
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter)
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter)
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return texture
}

function createTarget(
  gl: WebGL2RenderingContext,
  count: number,
  attach: (index: number) => void
) {
  const target = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, target)
  const buffers = Array.from({ length: count }, (_, i) => {
    attach(i)
    return gl.COLOR_ATTACHMENT0 + i
  })
  gl.drawBuffers(buffers)
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
  if (status !== gl.FRAMEBUFFER_COMPLETE)
    throw new Error(`Framebuffer tidak lengkap: ${status}`)
  return target
}
