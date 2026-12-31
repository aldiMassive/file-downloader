# Download Anything

Tempel link YouTube, Instagram, Facebook, atau TikTok, lalu unduh sebagai
gambar, MP3, atau MP4. Gambar dari perangkat sendiri juga bisa diunggah untuk
diperbesar. Vite + React + TypeScript, tanpa backend, login, atau API key.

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
| `npm test`        | Unit test parser dan pembesaran gambar    |
| `npm run format`  | Merapikan semua file dengan Prettier      |

## Dari mana datanya

| Platform  | Membaca postingan                                         | File media                       |
| --------- | --------------------------------------------------------- | -------------------------------- |
| YouTube   | Invidious (`yt.chocolatemoo53.com`, API publik)           | Lewat server Invidious           |
| TikTok    | `tikwm.com` (API publik)                                  | CDN TikTok                       |
| Instagram | Halaman publiknya, lewat proxy Vite                       | CDN Instagram                    |
| Facebook  | Halaman publiknya, lewat proxy Vite                       | CDN Facebook                     |
| Eksternal | Link gambar atau halaman web mana pun, hanya untuk gambar | Langsung, atau lewat server Vite |

Penggabungan video + audio YouTube dan konversi MP3 berjalan di browser
(`src/lib/media.ts`).

Instagram, Facebook, dan kebanyakan situs lain tidak mengizinkan halamannya
dibaca dari situs lain (CORS). Karena itu permintaannya diteruskan oleh server
Vite, yang hanya ada di `npm run dev` dan `npm run preview`:

- `vite.config.ts` meneruskan halaman Instagram (`/_ig`) dan Facebook (`/_fb`,
  `/_fbwatch`).
- `vite.external.ts` meneruskan link eksternal (`/_ext`). Jalur ini hanya bisa
  dipanggil dari halaman aplikasi dan menolak alamat jaringan lokal.

Bila `dist/` ditaruh di hosting statis, YouTube dan TikTok tetap jalan.
Instagram dan Facebook butuh aturan rewrite di hosting tersebut, dan link
eksternal hanya berhasil untuk situs yang mengizinkan CORS.

## Unggah gambar

Pilih tab Gambar dan sumber Eksternal, lalu unggah satu atau beberapa gambar,
atau tarik gambarnya ke halaman. Hasilnya diberi nama sesuai resolusinya,
misalnya `foto-2160p.jpg`.

## Pertajam dengan AI

Gambar yang lebih kecil dari resolusi pilihan diperbesar oleh model
[Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) (BSD-3-Clause, lisensinya
di `public/models/LICENSE.txt`) langsung di perangkat ini, dalam Web Worker.
Gambarnya tidak dikirim ke server mana pun.

- Memakai GPU lewat WebGL2 (`src/lib/upscale-gpu.ts`), bukan WebGPU, supaya GPU
  lama ikut terpakai. Di Windows syaratnya Direct3D feature level 10.1,
  kira-kira Intel HD 2000, GeForce GT 205 atau GTX 400, dan Radeon HD 3000,
  masing-masing ke atas, selama browser masih mendukung driver-nya.
- Bila GPU tidak ada, terlalu lambat, atau hasilnya rusak, pekerjaannya pindah
  ke CPU (`src/lib/upscale-cpu.ts`, ONNX Runtime Web), sekitar 10 kali lebih
  lama.
- Di Intel UHD 630, 552×574 ke 8K butuh sekitar 30 detik.
- Di laptop dengan dua GPU, browser yang menentukan GPU mana yang dipakai. Untuk
  memaksanya, buka Settings > System > Display > Graphics di Windows, lalu atur
  browsernya ke High performance.
- Detail tambahannya tebakan AI. Tekstur halus seperti anyaman kain, tulisan
  kecil, atau wajah yang sangat kecil bisa berbeda dari aslinya. Hilangkan
  centangnya untuk pembesaran biasa.
- Foto yang memang buram dari kameranya, karena gerak atau tidak fokus, tetap
  buram. Yang terbantu adalah gambar yang jelas tetapi kecil.
- Modelnya (sekitar 5 MB, atau 17 MB untuk jalur CPU) baru dimuat saat pertama
  kali dipakai.
- `scripts/build-upscaler.mjs` membuat ulang file model dari bobot resminya.

## Batasan

- Hanya postingan publik. Story, akun privat, dan konten yang meminta login
  tidak bisa.
- Resolusi gambar bisa dipilih dari 720p sampai 8K untuk semua sumber, dihitung
  dari sisi terpendek. Gambar yang lebih kecil diperbesar dan dipertajam AI;
  ukuran aslinya ditulis di hasil. Pilih Asli untuk ukuran sumbernya.
- WebP, AVIF, dan format lain yang kurang umum disimpan sebagai JPG, atau PNG
  bila gambarnya transparan. JPG, PNG, SVG, dan gambar bergerak tetap di format
  aslinya. SVG yang diubah resolusinya menjadi PNG.
- Link halaman web hanya memunculkan gambar yang ada di HTML-nya, maksimal 60,
  dengan sisi terpendek minimal 200 piksel.
- Resolusi video YouTube bisa dipilih dari 720p sampai 4K. Sampai 1080p memakai
  H.264; 2K dan 4K memakai AV1 atau VP9 karena YouTube tidak menyediakan H.264
  di atas 1080p. Bila totalnya melebihi 2 GB, resolusi diturunkan dan
  keterangannya ditampilkan.
- Audio YouTube bisa dipilih: MP3 128, 192, atau 320 kbps, atau Asli (M4A) tanpa
  konversi. Lossless tidak ditawarkan karena sumber di YouTube sendiri sudah
  terkompresi, sekitar 130 kbps.
- MP3 butuh browser dengan WebCodecs dan halaman yang dibuka lewat `localhost`
  atau HTTPS.
- Bila satu platform tiba-tiba gagal, biasanya sumbernya berubah. Perbaikannya
  ada di `src/lib/sources/<platform>.ts`.
