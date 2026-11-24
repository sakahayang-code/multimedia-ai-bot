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
- **Multi-Device Support:** Menggunakan `@whiskeysockets/baileys` terbaru. Tidak perlu HP selalu online setelah tertaut.
- **Auto-Reply AI Gemini:** Pesan masuk di WhatsApp diteruskan ke Cloudflare Worker AI Bot dan dibalas otomatis menggunakan model Gemini dan memori percakapan yang sama.
- **REST API Terproteksi:** Dilengkapi dengan secret key (`X-Gateway-Secret`) untuk keamanan akses API.

---

## 🚀 Panduan Deploy (Pilih Salah Satu)

### Pilihan 1: Deploy di Railway.app (Sangat Mudah & Cepat)
1. Buka [railway.app](https://railway.app/) dan login dengan akun GitHub Anda.
2. Klik **+ New Project** > **Deploy from GitHub repo**.
3. Pilih repository `sakahayang-code/multimedia-ai-bot`.
4. Di bagian **Root Directory**, set ke `/whatsapp-gateway`.
5. Tambahkan **Variables** di Railway:
   - `PORT`: `3000`
   - `GATEWAY_SECRET`: `multimedia-wa-secret-2026` (atau sandi rahasia Anda sendiri)
   - `WORKER_WEBHOOK_URL`: `https://multimedia-ai-bot.info-sakahayang.workers.dev/whatsapp/webhook`
6. Di tab **Settings** Railway, klik **Generate Domain** (contoh: `https://multimedia-wa-production.up.railway.app`).
7. Selesai! Simpan domain tersebut untuk disambungkan ke bot Telegram.

---

### Pilihan 2: Deploy di Render.com (Gratis)
1. Buka [render.com](https://render.com/) dan login dengan GitHub.
2. Klik **New +** > **Web Service**.
3. Hubungkan repository ini.
4. Pengaturan:
   - **Root Directory:** `whatsapp-gateway`
   - **Runtime:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
5. Tambahkan **Environment Variables**:
   - `GATEWAY_SECRET`: `multimedia-wa-secret-2026`
   - `WORKER_WEBHOOK_URL`: `https://multimedia-ai-bot.info-sakahayang.workers.dev/whatsapp/webhook`
6. Klik **Create Web Service**. Anda akan mendapatkan URL gratis (contoh: `https://multimedia-wa.onrender.com`).

---

### Pilihan 3: Deploy di VPS Sendiri (Docker Compose)
Jika Anda memiliki VPS Ubuntu/Debian:
```bash
cd whatsapp-gateway
docker compose up -d
```
Sesi WhatsApp akan tersimpan otomatis di volume Docker `wa_session_data`.

---

## 📱 Cara Menghubungkan ke Bot Telegram
1. Setelah gateway aktif dan mendapatkan URL (misal: `https://multimedia-wa.up.railway.app`):
2. Buka bot Telegram Anda sebagai admin.
3. Ketik perintah:
   ```text
   /setwaurl https://multimedia-wa.up.railway.app multimedia-wa-secret-2026
   ```
4. Masuk ke menu **/admin** > klik tombol **📱 Kelola WhatsApp**.
5. Klik tombol **📷 Scan QR Code**.
6. Buka WhatsApp di HP Anda > **Titik Tiga / Pengaturan** > **Perangkat Tertaut** > **Tautkan Perangkat**.
7. Arahkan kamera HP ke gambar QR Code yang dikirim oleh bot Telegram.
8. Selesai! Bot Telegram akan mengirimkan notifikasi bahwa WhatsApp Anda telah berhasil terhubung!
