import { describe, expect, it } from 'vitest'
import { detectType, isAnimated } from '../src/lib/filetype'
import {
  detectPlatform,
  extractUrl,
  platformsFor,
  sourceFor,
} from '../src/lib/platforms'
import {
  googleOriginal,
  isImageLink,
  largestInSrcset,
} from '../src/lib/sources/external'
import { findVideo, postId } from '../src/lib/sources/facebook'
import {
  instagramItems,
  instagramPath,
  metaVideoUrls,
  parseInstagram,
} from '../src/lib/sources/instagram'
import { tiktokItems } from '../src/lib/sources/tiktok'
import {
  pickAudio,
  pickVideo,
  youtubeId,
  type Format,
} from '../src/lib/sources/youtube'
import { fileName } from '../src/lib/text'
import { isLocalAddress } from '../vite.external.ts'

const url = (value: string) => new URL(value)

describe('link', () => {
  it('menerima link polos, tanpa skema, dan teks hasil bagikan', () => {
    expect(extractUrl('https://youtu.be/jNQXAC9IVRw')?.host).toBe('youtu.be')
    expect(extractUrl('youtube.com/watch?v=jNQXAC9IVRw')?.href).toBe(
      'https://youtube.com/watch?v=jNQXAC9IVRw'
    )
    expect(
      extractUrl('Lihat ini! https://vt.tiktok.com/ZS123/ seru')?.pathname
    ).toBe('/ZS123/')
    expect(extractUrl('halo dunia')).toBeNull()
    expect(extractUrl('')).toBeNull()
  })

  it('mengenali platform dan menolak domain tiruan', () => {
    expect(detectPlatform(url('https://m.facebook.com/reel/1'))).toBe(
      'facebook'
    )
    expect(detectPlatform(url('https://fb.watch/abc/'))).toBe('facebook')
    expect(detectPlatform(url('https://vm.tiktok.com/abc/'))).toBe('tiktok')
    expect(detectPlatform(url('https://notyoutube.com/watch'))).toBeNull()
    expect(
      detectPlatform(url('https://youtube.com.evil.test/watch'))
    ).toBeNull()
  })
})

describe('youtube', () => {
  it.each([
    'https://www.youtube.com/watch?v=jNQXAC9IVRw&t=3s',
    'https://youtu.be/jNQXAC9IVRw?si=abc',
    'https://www.youtube.com/shorts/jNQXAC9IVRw',
    'https://music.youtube.com/watch?v=jNQXAC9IVRw',
    'https://www.youtube.com/live/jNQXAC9IVRw',
  ])('membaca ID dari %s', link =>
    expect(youtubeId(url(link))).toBe('jNQXAC9IVRw')
  )

  it('menolak link kanal', () =>
    expect(youtubeId(url('https://www.youtube.com/@nama'))).toBeNull())

  const format = (
    itag: string,
    type: string,
    extra: Partial<Format> = {}
  ): Format => ({
    itag,
    type,
    url: `https://x.test/v?itag=${itag}`,
    ...extra,
  })

  it('memilih suara asli, bukan sulih suara atau DRC', () => {
    const formats = [
      format('dub', 'audio/mp4', {
        bitrate: '130000',
        url: 'https://x.test/v?xtags=acont%3Ddubbed%3Alang%3Did',
      }),
      format('drc', 'audio/mp4', {
        bitrate: '130000',
        url: 'https://x.test/v?xtags=drc%3D1',
      }),
      format('low', 'audio/mp4', { bitrate: '48000' }),
      format('asli', 'audio/mp4', { bitrate: '128000' }),
      format('opus', 'audio/webm', { bitrate: '160000' }),
    ]
    expect(pickAudio(formats, 'mp4')?.itag).toBe('asli')
    expect(pickAudio(formats, 'webm')?.itag).toBe('opus')
  })

  it('memilih H.264 tertinggi dan turun kualitas bila terlalu besar', () => {
    const avc = 'video/mp4; codecs="avc1.64002A"'
    const formats = [
      format('401', 'video/mp4; codecs="av01"', {
        qualityLabel: '2160p60',
        clen: '100',
      }),
      format('134', avc, { qualityLabel: '360p', clen: '1000' }),
      format('299', avc, {
        qualityLabel: '1080p60',
        clen: String(700 * 1024 * 1024),
      }),
      format('298', avc, {
        qualityLabel: '720p60',
        clen: String(300 * 1024 * 1024),
      }),
    ]
    const pick = (maxHeight: number, maxMb: number) =>
      pickVideo(formats, maxHeight, maxMb * 1024 * 1024)
    expect(pick(1080, 2048)?.format.itag).toBe('299')
    expect(pick(1080, 2048)?.label).toBe('1080p60')
    expect(pick(1080, 600)?.format.itag).toBe('298')
    expect(pick(1080, 600)?.label).toMatch(/^720p60, karena 1080p60 terlalu/)
    expect(pick(720, 2048)?.format.itag).toBe('298')
    expect(pick(2160, 2048)?.format.itag).toBe('401')
  })

  it('memakai AV1 atau VP9 di atas 1080p dan melewati HDR', () => {
    const vp9 = 'video/webm; codecs="vp9"'
    const formats = [
      format('701', 'video/mp4; codecs="av01.0.13M.10.0.110.09.16.09.0"', {
        qualityLabel: '2160p60',
      }),
      format('337', 'video/webm; codecs="vp9.2"', {
        qualityLabel: '2160p60',
      }),
      format('315', vp9, { qualityLabel: '2160p60' }),
      format('308', vp9, { qualityLabel: '1440p60' }),
      format('400', 'video/mp4; codecs="av01.0.12M.08"', {
        qualityLabel: '1440p60',
      }),
    ]
    expect(pickVideo(formats, 2160, 1)?.format.itag).toBe('315')
    expect(pickVideo(formats, 1440, 1)?.format.itag).toBe('400')
    expect(pickVideo(formats.slice(3), 2160, 1)?.label).toBe(
      '1440p60, resolusi tertinggi video ini'
    )
  })
})

describe('instagram', () => {
  it('menormalkan link postingan', () => {
    expect(
      instagramPath(url('https://www.instagram.com/reel/ABC_-1/?igsh=x'))
    ).toBe('/p/ABC_-1/')
    expect(instagramPath(url('https://www.instagram.com/nama/p/ABC/'))).toBe(
      '/p/ABC/'
    )
    expect(instagramPath(url('https://www.instagram.com/nama/'))).toBeNull()
  })

  const image = (name: string) => ({
    candidates: [{ url: `https://cdn.test/${name}.jpg` }],
  })
  const post = {
    code: 'ABC',
    caption: { text: 'Liburan' },
    image_versions2: image('sampul'),
    carousel_media: [
      { image_versions2: image('1') },
      {
        image_versions2: image('2'),
        video_versions: [{ url: 'https://cdn.test/2.mp4' }],
      },
    ],
  }

  it('membaca JSON di halaman dan memisahkan foto dari video', () => {
    const json = JSON.stringify({
      a: [{ xig_polaris_media: { if_not_gated_logged_out: post } }],
    })
    const parsed = parseInstagram(
      `<script type="application/json" data-x>${json}</script>`
    )!
    expect(instagramItems(parsed, 'image').map(i => i.name)).toEqual([
      'Liburan 1',
      'Liburan 2',
    ])
    expect(instagramItems(parsed, 'video').map(i => i.name)).toEqual([
      'Liburan',
    ])
    expect(parseInstagram('<html>login</html>')).toBeNull()
  })

  it('mendahulukan CDN yang mendukung CORS', () => {
    expect(
      metaVideoUrls('https://video.a-1.fna.fbcdn.net/o1/v.mp4?x=1')
    ).toEqual([
      'https://video.xx.fbcdn.net/o1/v.mp4?x=1',
      'https://video.a-1.fna.fbcdn.net/o1/v.mp4?x=1',
    ])
  })
})

describe('facebook', () => {
  it('membaca ID video dan foto', () => {
    expect(postId(url('https://www.facebook.com/reel/730293269054758'))).toBe(
      '730293269054758'
    )
    expect(
      postId(url('https://www.facebook.com/x/videos/judul/883839773514682'))
    ).toBe('883839773514682')
    expect(
      postId(url('https://www.facebook.com/photo/?fbid=1711647800330589'))
    ).toBe('1711647800330589')
  })

  it('mengambil video sesuai ID, bukan video lain di halaman yang sama', () => {
    const video = (id: string) =>
      `"browser_native_sd_url":"https:\\/\\/cdn.test\\/${id}-sd.mp4","browser_native_hd_url":"https:\\/\\/cdn.test\\/${id}-hd.mp4","id":"${id}"`
    const html = `{${video('11111111')}},{${video('22222222')}}`
    expect(findVideo(html, '22222222')).toBe('https://cdn.test/22222222-hd.mp4')
    expect(findVideo(html, undefined)).toBe('https://cdn.test/11111111-hd.mp4')
    expect(findVideo('', '1')).toBeUndefined()
  })
})

describe('tiktok', () => {
  it('memakai video tanpa watermark dan menolak slideshow sebagai video', () => {
    const [item] = tiktokItems(
      { id: '1', title: 'Halo', play: 'https://cdn.test/play' },
      'video'
    )
    expect(item.recipe).toEqual({
      type: 'file',
      urls: ['https://cdn.test/play'],
    })
    const slides = {
      id: '1',
      play: 'https://cdn.test/audio',
      images: ['https://cdn.test/a', 'https://cdn.test/b'],
    }
    expect(tiktokItems(slides, 'image')).toHaveLength(2)
    expect(() => tiktokItems(slides, 'video')).toThrow(/foto/)
  })
})

describe('eksternal', () => {
  it('hanya tersedia untuk gambar, dan sosmed tetap memakai sumbernya sendiri', () => {
    expect(sourceFor(url('https://situs.test/a.jpg'), 'image')).toBe('external')
    expect(sourceFor(url('https://situs.test/a.jpg'), 'video')).toBeNull()
    expect(sourceFor(url('https://youtu.be/x'), 'image')).toBe('youtube')
    expect(platformsFor('audio').map(p => p.id)).not.toContain('external')
  })

  it('memilih versi terbesar dari srcset, termasuk URL yang memuat koma', () => {
    expect(largestInSrcset('a.jpg 480w, b.jpg 1600w, c.jpg 800w')).toBe('b.jpg')
    expect(largestInSrcset('a.jpg, b.jpg 2x')).toBe('b.jpg')
    expect(
      largestInSrcset('/w_300,h_200/a.jpg 300w, /w_900,h_600/a.jpg 900w')
    ).toBe('/w_900,h_600/a.jpg')
    expect(largestInSrcset('')).toBeUndefined()
  })

  it('membedakan file gambar dari halaman wiki', () => {
    expect(isImageLink('https://situs.test/foto/besar.jpg')).toBe(true)
    expect(isImageLink('/wiki/File:Kucing.jpg')).toBe(false)
    expect(isImageLink('/wiki/Berkas%3AKucing.jpg')).toBe(false)
    expect(isImageLink('/artikel/kucing')).toBe(false)
  })

  it('mengambil alamat gambar asli dari link Google Gambar', () => {
    const query =
      '/imgres?q=kucing&imgurl=https%3A%2F%2Fsitus.test%2Fa.jpg%3Fx%3D1&w=9'
    for (const host of ['www.google.com', 'www.google.co.id', 'google.com'])
      expect(googleOriginal(url(`https://${host}${query}`))?.href).toBe(
        'https://situs.test/a.jpg?x=1'
      )
    expect(
      googleOriginal(url(`https://google.com.jahat.test${query}`))
    ).toBeNull()
    expect(googleOriginal(url('https://www.google.com/search?q=a'))).toBeNull()
  })

  it('mengenali jenis gambar dari isinya, bukan keterangan server', async () => {
    const blob = (text: string, type = 'application/octet-stream') =>
      new Blob([Uint8Array.from(text, c => c.charCodeAt(0))], { type })
    expect(await detectType(blob('\xff\xd8\xff\xe0'))).toBe('image/jpeg')
    expect(await detectType(blob('RIFF1234WEBPVP8 ', 'image/jpeg'))).toBe(
      'image/webp'
    )
    expect(await detectType(blob('\0\0\0 ftypavif'))).toBe('image/avif')
    expect(await detectType(blob('<svg xmlns="x"></svg>', 'text/plain'))).toBe(
      'image/svg+xml'
    )
    expect(
      await detectType(
        blob('<html><svg></svg></html>', 'text/html; charset=utf-8')
      )
    ).toBe('text/html')
    expect(await detectType(blob('\0\0\0 ftypisom', 'video/mp4'))).toBe(
      'video/mp4'
    )
  })

  it('membedakan WebP bergerak dari WebP biasa', async () => {
    const webp = (flags: string) =>
      new Blob([
        Uint8Array.from(`RIFF1234WEBPVP8X\n\0\0\0${flags}`, c =>
          c.charCodeAt(0)
        ),
      ])
    expect(await isAnimated(webp('\x02'))).toBe(true)
    expect(await isAnimated(webp('\x10'))).toBe(false)
    expect(await isAnimated(new Blob([], { type: 'image/gif' }))).toBe(true)
  })

  it('memblokir alamat jaringan lokal', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '192.168.1.1',
      '172.20.0.1',
      '169.254.169.254',
      '0.0.0.0',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
    ])
      expect(isLocalAddress(ip), ip).toBe(true)
    for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1111'])
      expect(isLocalAddress(ip), ip).toBe(false)
  })
})

describe('nama file', () => {
  it('membuang karakter terlarang dan memotong judul panjang', () => {
    expect(fileName('a/b: "c"? #tag https://x.test/1', 'x')).toBe('a b c tag')
    expect(fileName('🎬'.repeat(200), 'x')).toBe('🎬'.repeat(80))
    expect(fileName('???', 'cadangan')).toBe('cadangan')
  })
})
