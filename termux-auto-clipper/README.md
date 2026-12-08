# AI Auto Clipper (Telegram + Termux)

Fitur ini menambahkan perintah Telegram `/clip` dengan mesin rendering di Android/Termux. Worker hanya mengelola antrean; unduhan, analisis audio Gemini, dan rendering FFmpeg berjalan di HP.

## Alur penggunaan

1. Kirim `/clip` lalu unggah video Telegram (maksimum unduhan Bot API 20 MB), atau kirim `/clip https://youtu.be/...`.
2. Worker memasukkan pekerjaan ke antrean D1.
3. Worker Termux mengambil pekerjaan, mengunduh sumber, mengekstrak audio, dan meminta Gemini memilih momen.
4. FFmpeg membuat video vertikal 9:16 dan membakar teks subtitle yang dihasilkan AI.
5. Setiap klip dikirim kembali ke chat Telegram.

## Persyaratan

- Android dengan Termux (versi F-Droid/GitHub disarankan).
- Bot Telegram yang webhook-nya mengarah ke Worker ini.
- Cloudflare D1 binding `DB` yang sudah digunakan aplikasi.
- Gemini API key.
- Termux harus tetap berjalan dan tidak dibatasi optimasi baterai selama pemrosesan.
- Gunakan hanya video yang Anda miliki atau memiliki izin untuk diproses.

## Setup Termux

Salin folder `termux-auto-clipper` ke HP atau clone repository, lalu jalankan:

```bash
pkg update -y
pkg install python ffmpeg git -y
python -m pip install --upgrade pip yt-dlp
```

Atur variabel lingkungan (jangan masukkan token ke repository):

```bash
export CLIPPER_WORKER_URL="https://YOUR-WORKER.workers.dev"
export CLIPPER_AGENT_TOKEN="TOKEN_ACAK_PANJANG"
export TELEGRAM_BOT_TOKEN="TOKEN_BOT_TELEGRAM"
export GEMINI_API_KEY="GEMINI_API_KEY"
export GEMINI_MODEL="gemini-2.5-flash"
```

Jalankan agent:

```bash
python worker.py
```

Agar tetap aktif, jalankan Termux dengan wake lock:

```bash
termux-wake-lock
python worker.py
```

## Konfigurasi Cloudflare

Tambahkan secret Worker bernama `CLIPPER_AGENT_TOKEN` dengan nilai yang sama seperti di Termux:

```bash
wrangler secret put CLIPPER_AGENT_TOKEN
```

Deploy Worker setelah PR ditinjau dan di-merge oleh pemilik repository. Tidak ada secret/token yang disimpan di source code.

## Endpoint internal agent

Semua endpoint agent memerlukan header `Authorization: Bearer <CLIPPER_AGENT_TOKEN>`.

- `GET /api/clipper/agent/jobs` — klaim satu pekerjaan antrean.
- `POST /api/clipper/agent/complete` — unggah satu klip MP4 (multipart: `jobId`, `caption`, `video`).
- `POST /api/clipper/agent/finish` — tandai pekerjaan selesai setelah semua klip terkirim.
- `POST /api/clipper/agent/fail` — laporkan kegagalan.

Pekerjaan yang macet akan dikembalikan ke antrean setelah enam jam.

## Batasan MVP

- Telegram Bot API standar membatasi unduhan file bot hingga 20 MB; untuk video lebih besar gunakan YouTube.
- Analisis audio Gemini dibatasi 18 MB setelah kompresi. Video panjang dapat ditolak dan perlu dipotong dahulu.
- Maksimum 8 klip per video, masing-masing 10–60 detik.
- Subtitle MVP berupa teks ringkas hasil AI pada klip, bukan subtitle kata-per-kata dengan sinkronisasi presisi.
- Video hasil dibatasi 48 MB per klip.
- Termux harus online, memiliki ruang penyimpanan cukup, dan tetap aktif. Proses berhenti jika Android mematikan Termux.

## Troubleshooting

- `Unauthorized`: pastikan `CLIPPER_AGENT_TOKEN` sama di Worker dan Termux.
- Tidak ada job diproses: pastikan webhook Telegram menuju Worker dan kirim perintah `/clip`.
- `ffmpeg`/ `ffprobe` tidak ditemukan: jalankan `pkg install ffmpeg`.
- `yt-dlp` tidak ditemukan: jalankan `python -m pip install -U yt-dlp`.
- Gemini gagal: periksa API key, kuota, dan model yang tersedia di akun Anda.
