# Multimediatama Ai Bot

Telegram AI bot berbasis Cloudflare Workers + D1 + Gemini API. Source code dikelola melalui GitHub.

## Fitur starter
- Telegram webhook dengan secret-token validation
- Gemini Flash untuk chat
- Memori percakapan pendek dan ringkasan memori jangka panjang per pengguna
- Perintah `/start`, `/help`, `/reset`, `/forget`, `/usage`
- Fitur "Daftar Website": Website Utama dan Website Katalog via inline keyboard & perintah admin
- Penggantian API Key Gemini langsung via chat admin (`/setkey`, `/getkey`, `/resetkey`)
- Pengaturan kuota harian pengguna langsung via chat admin (`/setkuota`, `/getkuota`, `/resetkuota`, `/resetuser`)
- Kuota pesan harian dan daftar admin
- Analisis foto, PDF, dan pesan suara melalui input multimodal Gemini
- Dashboard admin dasar: statistik, daftar pengguna, broadcast
- GitHub Actions untuk deployment otomatis

## Penting sebelum produksi
1. Periksa model Gemini yang tersedia pada akun Google AI Studio. Default `gemini-3.8-flash` dapat diganti melalui `GEMINI_MODEL`.
2. Starter ini membatasi lampiran default ke 2 MB agar lebih realistis pada batas CPU Workers Free. Telegram Bot API cloud memiliki batas unduh file tersendiri; jangan menganggap semua ukuran file Telegram bisa diunduh.
3. Pada Workers Free, CPU per request terbatas; file besar dapat gagal saat konversi base64. Untuk file lebih besar, naikkan paket/CPU limit dan rancang alur R2 + Queues atau Gemini Files API. Memori diringkas tiap 10 pesan pengguna. Pengguna bisa menghapusnya dengan `/forget`.
4. Tambahkan rate-limit per menit, antrean Cloudflare Queues, moderation, backup, dan pengujian beban sebelum membuka ke publik dalam skala besar.
5. Dashboard admin dasar memakai HTTP Basic Auth. Gunakan password panjang, jangan bagikan URL admin, dan tambahkan Cloudflare Access sebelum penggunaan publik yang serius.
6. Jangan pernah memasukkan token/API key ke repository.

## A. Siapkan akun
- GitHub
- Cloudflare
- Telegram
- Google AI Studio (Gemini API key)

## B. Buat bot Telegram
1. Buka Telegram, cari `@BotFather`.
2. Jalankan `/newbot`.
3. Isi nama `Multimediatama Ai Bot` dan username bot yang berakhiran `bot`.
4. Simpan token yang diberikan sebagai secret Cloudflare `TELEGRAM_BOT_TOKEN`.

## C. Buat D1
1. Cloudflare Dashboard > Workers & Pages > D1 SQL Database > Create.
2. Nama database: `multimedia-ai-db`.
3. Salin Database ID.
4. Edit `wrangler.jsonc`, ganti `GANTI_DENGAN_DATABASE_ID_DARI_CLOUDFLARE` dengan ID asli.

## D. Upload ke GitHub dari Android
1. Ekstrak ZIP.
2. Buat repository baru bernama `multimedia-ai-bot`.
3. Di browser Android, buka repository > Add file > Upload files.
4. Unggah isi folder proyek (bukan file ZIP-nya).
5. Commit ke branch `main`.

Jika upload folder banyak sulit lewat browser HP, gunakan aplikasi GitHub atau editor seperti Acode dan fitur Git yang mendukung push ke repository.

## E. Hubungkan repository ke Cloudflare
1. Cloudflare Dashboard > Workers & Pages > Create > Connect to Git.
2. Hubungkan GitHub dan pilih repository `multimedia-ai-bot`.
3. Atur build/deploy sesuai konfigurasi Wrangler atau gunakan GitHub Actions yang tersedia.
4. Alternatif: tambahkan GitHub repository secrets `CLOUDFLARE_API_TOKEN` dan `CLOUDFLARE_ACCOUNT_ID`, lalu workflow akan deploy setiap push ke `main`.

## F. Atur secrets Worker
Di Worker > Settings > Variables and Secrets, tambahkan sebagai **Secret**:
- `TELEGRAM_BOT_TOKEN` = token dari BotFather
- `TELEGRAM_WEBHOOK_SECRET` = string acak 32+ karakter, hanya huruf/angka/underscore/dash
- `GEMINI_API_KEY` = API key Google AI Studio
- `ADMIN_PASSWORD` = password dashboard yang panjang
- `ADMIN_TELEGRAM_IDS` = ID Telegram admin, bisa beberapa ID dipisahkan koma

Variabel biasa:
- `GEMINI_MODEL` = `gemini-3.8-flash` (atau model Flash aktif di akun)
- `DAILY_FREE_LIMIT` = `30`
- `MAX_FILE_MB` = `2`

## G. Pasang webhook
Setelah Worker ter-deploy, salin URL `workers.dev`, lalu buka URL berikut di browser (ganti nilai placeholder):
`https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<WORKER>.<SUBDOMAIN>.workers.dev/webhook&secret_token=<WEBHOOK_SECRET>`

Periksa status:
`https://api.telegram.org/bot<TOKEN>/getWebhookInfo`

Jangan bagikan URL yang berisi token Telegram kepada orang lain. Lebih aman jalankan setWebhook melalui terminal/secret manager jika tersedia.

## H. Tes
- Buka `https://<WORKER>.<SUBDOMAIN>.workers.dev/health`
- Buka bot Telegram, kirim `/start`
- Kirim pertanyaan teks
- Coba kirim foto, PDF kecil, dan voice note
- Buka `https://<WORKER>.<SUBDOMAIN>.workers.dev/admin` untuk dashboard admin

## I. Catatan Android-only
Pembuatan repository, pengaturan secrets, D1, dan deployment dapat dilakukan melalui browser HP. Untuk perubahan source code besar, editor Android seperti Acode membantu. GitHub Actions menjalankan deployment di cloud sehingga tidak perlu laptop atau server pribadi.
