---
title: WhatsApp Gateway
emoji: 📱
colorFrom: green
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

# WhatsApp Multi-Device Gateway (Baileys)

Microservice Node.js untuk menghubungkan nomor WhatsApp pribadi/bisnis Anda ke **Multimediatama Ai Bot** melalui webhook Cloudflare Worker.

---

## 🌟 Fitur Utama
- **Scan QR Langsung dari Telegram:** Admin meminta QR code via tombol bot Telegram, bot mengirimkan foto QR code untuk langsung discan via WhatsApp > *Perangkat Tertaut*.
- **Multi-Device Support:** Menggunakan `@whiskeysockets/baileys`. Tidak perlu HP selalu online setelah tertaut.
- **Auto-Reply AI Gemini:** Pesan masuk di WhatsApp diteruskan ke Cloudflare Worker AI Bot dan dibalas otomatis menggunakan model Gemini dan memori percakapan yang sama.
- **REST API Terproteksi:** Dilengkapi dengan secret key (`X-Gateway-Secret`) untuk keamanan akses API.

---

## 🚀 Metode utama: Jalankan di Termux

Gateway WhatsApp dijalankan sebagai proses Node.js di perangkat Android melalui Termux. Railway tidak diperlukan untuk arsitektur ini.

### 1. Siapkan Termux

Perbarui paket dan pasang dependensi:

```bash
pkg update && pkg upgrade -y
pkg install nodejs-lts git ffmpeg -y
```

### 2. Masuk ke direktori gateway

Jika repository belum ada di perangkat, clone terlebih dahulu:

```bash
git clone https://github.com/sakahayang-code/multimedia-ai-bot.git
cd multimedia-ai-bot/whatsapp-gateway
```

Jika repository sudah ada, cukup masuk ke folder `whatsapp-gateway` pada lokasi clone yang digunakan.

### 3. Pasang dependensi dan konfigurasi

```bash
npm install
cp .env.example .env
nano .env
```

Atur nilai berikut di file `.env`:

- `PORT=7860`
- `GATEWAY_SECRET`: gunakan secret acak yang kuat dan sama dengan secret yang dikonfigurasi pada Cloudflare Worker. Jangan gunakan contoh/default sebagai password produksi.
- `WORKER_WEBHOOK_URL`: URL webhook Cloudflare Worker, misalnya `https://multimedia-ai-bot.info-sakahayang.workers.dev/whatsapp/webhook`.
- `SESSION_DIR=./auth_info_baileys`
- `LOG_LEVEL=info`

Simpan file, lalu jalankan gateway:

```bash
npm start
```

Biarkan proses tetap berjalan. Untuk melihat log saat gateway dijalankan di latar belakang, gunakan:

```bash
nohup npm start > gateway.log 2>&1 &
```

Pantau log dengan:

```bash
tail -f gateway.log
```

Pastikan Android tidak menghentikan Termux di latar belakang. Fitur penghemat baterai dapat perlu dikecualikan untuk Termux.

### 4. Hubungkan gateway ke bot Telegram

Cloudflare Worker harus dapat menjangkau gateway melalui URL HTTPS yang dapat diakses dari internet. Jika gateway berada di Termux di belakang jaringan lokal, gunakan Cloudflare Tunnel atau mekanisme tunnel aman yang sudah disiapkan; alamat LAN seperti `192.168.x.x` tidak dapat diakses langsung oleh Worker di internet.

Setelah URL HTTPS gateway tersedia, jalankan perintah admin di bot Telegram:

```text
/setwaurl https://URL-PUBLIK-GATEWAY multimedia-wa-secret-ANDA
```

Gunakan secret yang sama dengan `GATEWAY_SECRET` di Termux. Setelah itu buka `/admin` > **Kelola WhatsApp** > **Scan QR Code**, lalu tautkan perangkat melalui WhatsApp.

---

## Alternatif hosting

Jika suatu saat gateway ingin dipindahkan dari Termux, gateway juga dapat dijalankan pada layanan Node.js lain atau VPS. Untuk penggunaan saat ini, Termux adalah metode utama dan Railway tidak menjadi dependensi.

---

## 📱 Catatan operasional

- Sesi WhatsApp tersimpan di direktori `SESSION_DIR`; jangan menghapus folder tersebut jika ingin mempertahankan sesi tertaut.
- Jangan membagikan `.env`, `GATEWAY_SECRET`, QR code, atau isi direktori sesi WhatsApp.
- Pastikan hanya satu instance gateway menggunakan direktori sesi yang sama pada satu waktu.
- Bot utama dan webhook tetap berjalan di Cloudflare Workers; Termux menjalankan layanan WhatsApp Gateway.
