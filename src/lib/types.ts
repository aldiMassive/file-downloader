export type Kind = 'image' | 'audio' | 'video'
export type PlatformId = 'youtube' | 'instagram' | 'facebook' | 'tiktok'

/** Bitrate MP3 dalam bit per detik, atau 'original' untuk M4A tanpa konversi. */
export type AudioQuality = number | 'original'

/** Cara menghasilkan file akhir dari satu atau beberapa URL sumber. */
export type Recipe =
  /** Simpan apa adanya. URL berikutnya adalah cadangan bila yang pertama gagal. */
  | { type: 'file'; urls: string[] }
  /** Gabungkan trek video dan audio yang terpisah menjadi satu MP4. */
  | { type: 'merge'; video: string; audio: string }
  /** Ambil audionya saja, sebagai MP3 atau dalam bentuk aslinya. */
  | { type: 'audio'; urls: string[]; quality?: AudioQuality }
  /** Ambil satu frame sebagai JPG, untuk video yang tidak punya gambar sampul. */
  | { type: 'frame'; urls: string[] }

export interface MediaItem {
  /** Nama file tanpa ekstensi. */
  name: string
  /** Keterangan singkat, misalnya "1080p60" atau "Foto 2". */
  label?: string
  thumb?: string
  recipe: Recipe
}

/** Pilihan kualitas. Saat ini hanya berlaku untuk YouTube. */
export interface Options {
  /** Resolusi video tertinggi yang diinginkan. */
  maxHeight: number
  audioQuality: AudioQuality
}

export type Resolver = (
  url: URL,
  kind: Kind,
  signal: AbortSignal,
  options: Options
) => Promise<MediaItem[]>

/** Error yang pesannya aman dan berguna untuk ditampilkan ke pengguna. */
export class UserError extends Error {}
