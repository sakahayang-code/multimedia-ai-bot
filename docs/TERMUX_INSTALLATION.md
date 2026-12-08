# Instalasi Termux — Multimedia AI Bot

Dokumen ini menjelaskan pemasangan **Termux Local Recovery Agent** pada HP Android baru.

## Peran Termux

Bot Telegram utama tetap berjalan di Cloudflare Workers dan menggunakan D1 serta Gemini sesuai konfigurasi server. Termux hanya menjalankan agent lokal opsional untuk memeriksa layanan pada HP tersebut. Memasang agent ini tidak memindahkan bot utama ke HP.

Agent saat ini bersifat **read-only**: memeriksa status layanan dan menampilkan laporan. Agent tidak menerima perintah jarak jauh, tidak memperbaiki layanan, dan tidak melakukan restart otomatis.

## 1. Persiapan HP

1. Pasang aplikasi Termux dari sumber resmi yang direkomendasikan proyek Termux.
2. Buka Termux dan jalankan:

```bash
pkg update && pkg upgrade -y
pkg install -y git nodejs
node --version
npm --version
git --version
```

Agent membutuhkan Node.js versi 20 atau lebih baru.

## 2. Akses repository privat

Pasang GitHub CLI dan autentikasi:

```bash
pkg install -y gh
gh auth login
gh auth status
```

Pilih GitHub.com, HTTPS, lalu selesaikan autentikasi melalui browser/kode yang ditampilkan Termux. Jangan membagikan token atau kode autentikasi kepada siapa pun.

Clone repository:

```bash
mkdir -p ~/Multimediatama
cd ~/Multimediatama
gh repo clone sakahayang-code/multimedia-ai-bot
cd multimedia-ai-bot
```

## 3. Jalankan installer otomatis

Dari folder root repository:

```bash
bash install-termux.sh
```

Installer akan:
- memeriksa bahwa skrip dijalankan di Termux;
- memperbarui indeks paket dan memasang Git/Node.js jika belum tersedia;
- memeriksa versi Node.js;
- membuat `local-agent/config/services.json` dari contoh hanya jika konfigurasi lokal belum ada;
- memeriksa sintaks dan menjalankan tes satu kali;
- menawarkan untuk menjalankan agent di terminal.

Pilihan:
- `bash install-termux.sh --start` — instalasi lalu langsung menjalankan agent.
- `bash install-termux.sh --no-start` — instalasi dan tes tanpa menjalankan agent.
- `bash install-termux.sh --help` — bantuan.

Installer tidak mengubah konfigurasi yang sudah ada dan tidak memasang autostart.

## 4. Menjalankan dan menghentikan agent

```bash
cd ~/Multimediatama/multimedia-ai-bot/local-agent
npm start
```

Agent berjalan di foreground. Untuk menghentikannya tekan `CTRL+C`.

Perintah pemeriksaan:

```bash
npm run check
npm run once
```

## 5. Konfigurasi layanan yang dipantau

Buka konfigurasi lokal:

```bash
nano ~/Multimediatama/multimedia-ai-bot/local-agent/config/services.json
```

Konfigurasi contoh memeriksa port TCP `127.0.0.1:3000`. Ini hanya contoh WhatsApp Gateway lokal. Jika layanan tersebut tidak dipasang pada HP baru, hasil pemeriksaan akan menunjukkan layanan tidak tersedia; itu tidak otomatis berarti agent gagal.

Sesuaikan daftar `services` dengan layanan yang benar-benar berjalan pada perangkat. Jangan memasukkan API key, token Telegram, password, atau rahasia lain ke file konfigurasi pemeriksaan.

## 6. Memperbarui kode

```bash
cd ~/Multimediatama/multimedia-ai-bot
git pull origin main
cd local-agent
npm run check
npm run once
```

Simpan salinan konfigurasi lokal sebelum melakukan perubahan manual. Installer tidak menimpa `services.json` yang sudah ada.


## Akses perintah dari Telegram

Setelah perubahan panduan Termux di Pull Request disetujui, di-merge, dan bot ter-deploy, administrator dapat mengirim:

```text
/termux
/termux install
/termux run
/termux update
/termux config
/termux status
```

Bot akan membalas dengan pesan berisi blok perintah yang dapat disalin ke Termux. Akses ini dibatasi untuk administrator bot. Perintah Telegram hanya menampilkan panduan; bot tidak menjalankan perintah shell di HP dari jarak jauh.

## Pemecahan masalah

- **Node.js terlalu lama:** jalankan `pkg update && pkg upgrade -y`, lalu periksa `node --version`.
- **Repository tidak dapat di-clone:** periksa internet dan status `gh auth status`; pastikan akun memiliki akses ke repository privat.
- **Pemeriksaan port gagal:** pastikan layanan yang dipantau memang terpasang dan berjalan, lalu periksa host/port di `services.json`.
- **Agent berhenti saat layar mati:** Android dapat membatasi proses latar belakang. Untuk pengujian awal, biarkan Termux terbuka dan jangan mengandalkan autostart. Perilaku background perlu diuji terpisah pada perangkat yang digunakan.

## Batasan keamanan dan operasional

- Jangan mengirim file konfigurasi lokal yang berisi data rahasia.
- Jangan mengaktifkan boot automation atau akses remote tanpa rancangan keamanan dan persetujuan terpisah.
- Instalasi ini tidak mengubah Cloudflare Worker, database D1, webhook Telegram, atau deployment produksi.
