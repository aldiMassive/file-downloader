import dns from 'node:dns'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import net, { type LookupFunction } from 'node:net'
import type { Connect, Plugin } from 'vite'

/**
 * Meneruskan permintaan gambar dari situs mana pun, karena kebanyakan situs tidak
 * mengirim header CORS. Alamatnya bebas, jadi dibatasi ketat: hanya bisa dipanggil
 * oleh fetch dari halaman ini, dan tidak bisa menjangkau jaringan lokal.
 */
const PATH = '/_ext'
const MAX_REDIRECTS = 5
const TIMEOUT_MS = 20_000

const localNetworks = new net.BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const)
  localNetworks.addSubnet(address, bits, 'ipv4')
for (const [address, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  localNetworks.addSubnet(address, bits, 'ipv6')

export function isLocalAddress(address: string): boolean {
  const version = net.isIP(address)
  return (
    version !== 0 &&
    localNetworks.check(address, version === 6 ? 'ipv6' : 'ipv4')
  )
}

class ProxyError extends Error {
  constructor(readonly code: 'local' | 'invalid' | 'unreachable') {
    super(code)
  }
}

// Diperiksa saat menyambung, supaya domain publik yang menunjuk ke IP lokal ikut tertolak.
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, found) => {
    if (error) return callback(error, '')
    const allowed = found.filter(({ address }) => !isLocalAddress(address))
    if (!allowed.length) return callback(new ProxyError('local'), '')
    if (options.all) callback(null, allowed)
    else callback(null, allowed[0].address, allowed[0].family)
  })
}

function get(url: URL, userAgent: string | undefined, signal: AbortSignal) {
  if (!/^https?:$/.test(url.protocol)) throw new ProxyError('invalid')
  if (isLocalAddress(url.hostname.replace(/^\[|\]$/g, '')))
    throw new ProxyError('local')
  return new Promise<IncomingMessage>((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http
    const request = client
      .get(
        url,
        {
          lookup: publicLookup,
          signal,
          timeout: TIMEOUT_MS,
          headers: {
            accept: 'image/*,text/html;q=0.9,*/*;q=0.8',
            'accept-language': 'id,en;q=0.8',
            ...(userAgent && { 'user-agent': userAgent }),
          },
        },
        resolve
      )
      .on('timeout', () => request.destroy(new ProxyError('unreachable')))
      .on('error', reject)
  })
}

async function follow(
  start: URL,
  userAgent: string | undefined,
  signal: AbortSignal
) {
  let url = start
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const upstream = await get(url, userAgent, signal)
    const { statusCode = 0, headers } = upstream
    if (statusCode < 300 || statusCode > 399 || !headers.location)
      return { upstream, url }
    upstream.resume()
    url = new URL(headers.location, url)
  }
  throw new ProxyError('unreachable')
}

const handler: Connect.NextHandleFunction = async (req, res) => {
  // Situs lain dan navigasi langsung ditolak; hanya fetch dari halaman ini yang lolos.
  if (
    req.method !== 'GET' ||
    req.headers['sec-fetch-site'] !== 'same-origin' ||
    req.headers['sec-fetch-dest'] !== 'empty'
  ) {
    res.statusCode = 403
    return void res.end()
  }

  const abort = new AbortController()
  res.on('close', () => abort.abort())
  try {
    const target = new URL(req.url ?? '', 'http://x').searchParams.get('url')
    if (!target || !URL.canParse(target)) throw new ProxyError('invalid')
    const { upstream, url } = await follow(
      new URL(target),
      req.headers['user-agent'],
      abort.signal
    )
    res.statusCode = upstream.statusCode ?? 502
    for (const name of ['content-type', 'content-length', 'content-encoding']) {
      const value = upstream.headers[name]
      if (value) res.setHeader(name, value)
    }
    res.setHeader('x-final-url', url.href)
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('content-security-policy', 'sandbox')
    upstream.on('error', () => res.destroy()).pipe(res)
  } catch (error) {
    if (abort.signal.aborted || res.headersSent) return void res.destroy()
    res.statusCode = 502
    const code = error instanceof ProxyError ? error.code : 'unreachable'
    res.setHeader('x-ext-error', code)
    res.end()
  }
}

export function externalImages(): Plugin {
  return {
    name: 'external-images',
    configureServer: server => void server.middlewares.use(PATH, handler),
    configurePreviewServer: server =>
      void server.middlewares.use(PATH, handler),
  }
}
