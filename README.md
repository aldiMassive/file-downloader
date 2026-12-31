# Download Anything

Tempel link YouTube, Instagram, Facebook, atau TikTok, lalu unduh sebagai
gambar, MP3, atau MP4. Vite + React + TypeScript, tanpa backend, login, atau API
key.

## Menjalankan

Butuh Node 22 (`nvm use 22.17.0`).

```sh
npm install
npm run dev       # http://localhost:2000
```

| Perintah          | Fungsi                                    |
| ----------------- | ----------------------------------------- |
| `npm run build`   | Type-check dan build produksi ke `dist/`  |
| `npm run preview` | Menjalankan hasil build di localhost:4173 |
| `npm test`        | Unit test parser                          |
| `npm run format`  | Merapikan semua file dengan Prettier      |

## Dari mana datanya

| Platform  | Membaca postingan                               | File media             |
| --------- | ----------------------------------------------- | ---------------------- |
| YouTube   | Invidious (`yt.chocolatemoo53.com`, API publik) | Lewat server Invidious |
| TikTok    | `tikwm.com` (API publik)                        | CDN TikTok             |
| Instagram | Halaman publiknya, lewat proxy Vite             | CDN Instagram          |
| Facebook  | Halaman publiknya, lewat proxy Vite             | CDN Facebook           |

Penggabungan video + audio YouTube dan konversi MP3 berjalan di browser
(`src/lib/media.ts`).

Instagram dan Facebook tidak mengizinkan situs lain membaca halamannya (CORS),
jadi satu request halaman diteruskan oleh proxy di `vite.config.ts`. Proxy ini
hanya ada di `npm run dev` dan `npm run preview`. Bila `dist/` ditaruh di
hosting statis, YouTube dan TikTok tetap jalan, tetapi Instagram dan Facebook
butuh aturan rewrite `/_ig/*`, `/_fb/*`, dan `/_fbwatch/*` di hosting tersebut.

## Batasan

- Hanya postingan publik. Story, akun privat, dan konten yang meminta login
  tidak bisa.
- Resolusi YouTube bisa dipilih dari 720p sampai 4K. Sampai 1080p memakai H.264;
  2K dan 4K memakai AV1 atau VP9 karena YouTube tidak menyediakan H.264 di atas
  1080p. Bila totalnya melebihi 2 GB, resolusi diturunkan dan keterangannya
  ditampilkan.
- Audio YouTube bisa dipilih: MP3 128, 192, atau 320 kbps, atau Asli (M4A) tanpa
  konversi. Lossless tidak ditawarkan karena sumber di YouTube sendiri sudah
  terkompresi, sekitar 130 kbps.
- MP3 butuh browser dengan WebCodecs dan halaman yang dibuka lewat `localhost`
  atau HTTPS.
- Bila satu platform tiba-tiba gagal, biasanya sumbernya berubah. Perbaikannya
  ada di `src/lib/sources/<platform>.ts`.
