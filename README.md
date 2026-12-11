# Multimediatama Ai Bot

Telegram AI bot berbasis Cloudflare Workers + D1 + Gemini API. Source code dikelola melalui GitHub.

## Fitur Utama
- **UI Modern**: Hero banner visual & tombol menu grid 2-kolom yang interaktif
- **Chat AI (Mode Asisten Umum)**: Mode default untuk tanya jawab harian, analisis gambar, dokumen PDF, transkripsi audio, dan coding
- **Divisi Karyawan AI (6 Staf Spesialis)**:
  - 🎵 **Konten TikTok Affiliate**: Hook FYP, naskah video review, copywriting keranjang kuning, hashtag tren
  - 🛍️ **Konten Shopee Affiliate**: Copywriting racun Shopee, promo diskon/voucher/gratis ongkir, Shopee Video & Live
  - 📱 **Konten Facebook**: Postingan feed interaktif/viral, Facebook Stories, FB Reels & storytelling
  - 💻 **Tim IT**: Full-stack coding, debugging, arsitektur Cloudflare Workers/D1, panduan API
  - 📝 **Sekretaris**: Draf surat dinas resmi (PUEBI/KBBI), email bisnis baku, notula rapat, agenda kerja
  - 💰 **Staff Keuangan**: Kalkulasi HPP, margin profit, estimasi cash flow, simulasi anggaran (budgeting)
- **Telegram Webhook**: Secret-token validation & pemrosesan cepat
- **Gemini AI**: Model multimodal dengan fallback otomatis & retry loop
- **Memori Percakapan**: Memori konteks aktif dan ringkasan jangka panjang per pengguna
- **Menu & Navigasi**: `/start`, `/help`, `/karyawan`, `/website`, `/reset`, `/forget`, `/usage`, `/myid`, dan `/admin` (khusus admin: `/setkey`, `/setkuota`, dll)
- **Fitur "Daftar Website" & Tambah Website**: Website Utama, Website Katalog, dan Tambah Website Lain langsung dari dashboard web admin atau bot Telegram (`/tambahweb`, `/hapusweb`, `/setweb`)
- **Penggantian API Key Gemini**: Langsung via chat admin (`/setkey`, `/getkey`, `/resetkey`)
- **Pengaturan Kuota Harian**: Langsung via chat admin (`/setkuota`, `/getkuota`, `/resetkuota`, `/resetuser`)
- **Pengaturan Sandi Admin Web**: Langsung via chat admin (`/getpass`, `/setpass`, `/resetpass`)
- **Analisis Multimodal**: Foto, dokumen PDF, dan pesan suara
- **Portal Klien CS AI** (`/portal/<slug>`): klien login dengan Kunci Portal (ditampilkan admin di detail klien CS AI), mengisi materi sendiri (teks, link, upload PDF/Word/Excel/PPT/TXT), dan menautkan WhatsApp mereka via QR Code sebagai WhatsApp CS AI (sesi gateway `cs_<id>`). **Gateway WhatsApp harus di-update** ke versi terbaru agar mendukung `/sessions/create`.
- **Dashboard Admin**: Statistik, daftar pengguna, broadcast pesan, link website
- **CI/CD Otomatis**: GitHub Actions untuk migrasi D1 dan deployment ke Cloudflare Workers
- **Pengingat Waktu Sholat Otomatis** (`/sholat`): jadwal Subuh, Dzuhur, Ashar, Maghrib, dan Isya dihitung per koordinat penerima; notifikasi dikirim ke WhatsApp dan Telegram pribadi. Pengaturan penerima, zona waktu Indonesia, metode perhitungan, mazhab, jeda, dan hapus tersedia dari menu Kelola WhatsApp.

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
- Google AI Studio (Gemini API key: https://aistudio.google.com/)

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
3. Atur build sesuai konfigurasi Wrangler.
4. Deployment produksi repository ini **tidak berjalan otomatis saat PR di-merge atau saat push ke `main`**. Jalankan workflow manual `.github/workflows/deploy.yml` hanya setelah mendapat persetujuan pemilik repository, dengan input `confirm_production_deploy=YES`.
5. Workflow menerapkan migrasi D1 remote terlebih dahulu, lalu men-deploy Worker. Pastikan GitHub repository secrets `CLOUDFLARE_API_TOKEN` dan `CLOUDFLARE_ACCOUNT_ID` sudah tersedia, serta environment GitHub `production` dikonfigurasi sesuai kebijakan persetujuan.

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
- Buka `https://<WORKER>.<SUBDOMAIN>.workers.dev/admin` untuk dashboard admin (Username: `Multimediatama Ai Bot` otomatis terisi, Sandi tidak ditampilkan kembali melalui bot; atur sandi kuat via `/setpass <sandi>` atau Cloudflare Secret `ADMIN_PASSWORD`)

## J. Instalasi Termux Local Recovery Agent

Untuk memasang agent pemantau lokal opsional pada HP Android, clone repository lalu jalankan `bash install-termux.sh` dari folder root. Panduan lengkap tersedia di [docs/TERMUX_INSTALLATION.md](docs/TERMUX_INSTALLATION.md).

Agent Termux saat ini hanya melakukan pemeriksaan read-only. Bot Telegram utama tetap berjalan di Cloudflare Workers; installer ini tidak mengubah atau men-deploy layanan produksi.

## I. Catatan Android-only
Pembuatan repository, pengaturan secrets, D1, dan deployment dapat dilakukan melalui browser HP. Untuk perubahan source code besar, editor Android seperti Acode membantu. GitHub Actions menjalankan deployment di cloud sehingga tidak perlu laptop atau server pribadi.


## Pengingat waktu sholat otomatis

Administrator membuka **Kelola WhatsApp → Pengingat Sholat Otomatis** atau mengirim `/sholat`. Pilih **Tambah Penerima**, lalu kirim delapan kolom dengan urutan: `Nama | Nomor WA | Telegram Chat ID | Latitude | Longitude | Zona Waktu | Metode | Mazhab`.

Contoh: `Budi | 081234567890 | 123456789 | -7.3274 | 108.2207 | Asia/Jakarta | 20 | 0`.

- Metode `20` menggunakan parameter Kementerian Agama Republik Indonesia pada penyedia jadwal Aladhan; metode lain `0–23` dapat dipilih sesuai kebutuhan.
- Mazhab `0` = Syafi'i dan `1` = Hanafi (terutama untuk perhitungan Ashar).
- Zona waktu yang didukung: `Asia/Jakarta`, `Asia/Makassar`, `Asia/Jayapura`.
- Kelima waktu sholat aktif otomatis. Penerima harus memiliki WhatsApp aktif pada Gateway dan sudah membuka bot Telegram dengan `/start` agar bot dapat mengirim pesan pribadi.
- Worker Cron yang sudah ada memeriksa jadwal setiap lima menit. Jadwal harian disimpan per penerima; pengiriman yang gagal pada salah satu kanal dicoba ulang tanpa sengaja mengulang kanal yang sudah tercatat berhasil.
- Untuk mencegah pesan menumpuk, notifikasi hanya dikirim sampai 10 menit setelah waktu sholat; jadwal yang terlambat lebih dari itu dilewati. Cron memproses maksimal 100 penerima per putaran dengan 10 pekerja paralel; pengiriman WhatsApp dan Telegram untuk penerima yang sama dilakukan paralel. Antrean menggunakan nomor urut rotasi monoton agar penerima tidak terus tertahan oleh timestamp yang sama.
- Perintah pengelolaan: `/sholat daftar`, `/sholat jeda ID`, `/sholat aktif ID`, `/sholat hapus ID`.
