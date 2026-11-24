/**
 * WhatsApp Multi-Device Gateway Microservice
 * Powered by @whiskeysockets/baileys
 * 
 * Menghubungkan nomor WhatsApp Anda ke Cloudflare Worker AI Bot via Webhook
 */

require("dotenv").config();
const express = require("express");
const cors = require("cors");
const qrcode = require("qrcode");
const fs = require("fs");
const path = require("path");
const pino = require("pino");

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} = require("@whiskeysockets/baileys");

const PORT = process.env.PORT || 7860;
const GATEWAY_SECRET = process.env.GATEWAY_SECRET || "multimedia-wa-secret-2026";
const WORKER_WEBHOOK_URL = process.env.WORKER_WEBHOOK_URL || "https://multimedia-ai-bot.info-sakahayang.workers.dev/whatsapp/webhook";
const SESSION_DIR = process.env.SESSION_DIR || path.join(__dirname, "auth_info_baileys");

const logger = pino({ level: process.env.LOG_LEVEL || "info" });

let sock = null;
let currentQr = null;
let currentQrBuffer = null;
let isConnected = false;
let connectedUser = null;
let connectionStatus = "initializing"; // "initializing" | "waiting_qr" | "connected" | "disconnected"

// Pastikan direktori sesi ada
if (!fs.existsSync(SESSION_DIR)) {
  fs.mkdirSync(SESSION_DIR, { recursive: true });
}

/**
 * Notifikasi event ke Cloudflare Worker Webhook
 */
async function notifyWorker(eventData) {
  if (!WORKER_WEBHOOK_URL) return;
  try {
    const res = await fetch(WORKER_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-gateway-secret": GATEWAY_SECRET
      },
      body: JSON.stringify(eventData)
    });
    if (res.ok) {
      return await res.json().catch(() => ({}));
    } else {
      logger.warn({ status: res.status }, "Worker webhook returned non-200 status");
    }
  } catch (err) {
    logger.error({ err: err.message }, "Gagal menghubungi Worker Webhook");
  }
  return null;
}

/**
 * Inisialisasi koneksi WhatsApp Baileys
 */
async function connectToWhatsApp() {
  try {
    const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
    const { version, isLatest } = await fetchLatestBaileysVersion();
    logger.info({ version, isLatest }, "Menggunakan versi Baileys");

    sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      logger: pino({ level: "silent" }),
      browser: ["Multimediatama AI Bot", "Chrome", "20.0.04"]
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        currentQr = qr;
        connectionStatus = "waiting_qr";
        try {
          currentQrBuffer = await qrcode.toBuffer(qr, {
            type: "png",
            margin: 2,
            width: 380,
            color: { dark: "#000000", light: "#ffffff" }
          });
          logger.info("QR Code baru berhasil digenerate, siap discan dari Telegram");
        } catch (qrErr) {
          logger.error({ qrErr }, "Gagal membuat gambar QR buffer");
        }
      }

      if (connection === "close") {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const errMessage = lastDisconnect?.error?.message || "";
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        const wasConnected = isConnected;
        isConnected = false;
        connectedUser = null;
        connectionStatus = "disconnected";
        logger.warn({ statusCode, errMessage, shouldReconnect, wasConnected }, "Koneksi WhatsApp tertutup");

        // Hanya kirim notifikasi disconnected ke Telegram JIKA bot sebelumnya memang sudah aktif terhubung
        // Jangan kirim notifikasi jika hanya sesi QR kedaluwarsa atau saat restart pairing (515)
        if (wasConnected && statusCode !== 515 && statusCode !== DisconnectReason.restartRequired) {
          await notifyWorker({
            event: "disconnected",
            reason: errMessage || "Connection closed",
            statusCode
          });
        }

        if (statusCode === 515 || statusCode === DisconnectReason.restartRequired) {
          logger.info("Pairing berhasil / restart diperlukan, menghubungkan kembali langsung...");
          setTimeout(connectToWhatsApp, 1000);
        } else if (errMessage.includes("QR refs attempts ended") || statusCode === 408) {
          logger.info("QR scan kedaluwarsa. Membersihkan dan menyiapkan sesi baru...");
          currentQr = null;
          currentQrBuffer = null;
          try {
            fs.rmSync(SESSION_DIR, { recursive: true, force: true });
            fs.mkdirSync(SESSION_DIR, { recursive: true });
          } catch {}
          setTimeout(connectToWhatsApp, 2000);
        } else if (shouldReconnect) {
          logger.info("Mencoba menghubungkan ulang ke WhatsApp dalam 5 detik...");
          setTimeout(connectToWhatsApp, 5000);
        } else {
          logger.info("Sesi telah logout. Silakan scan QR baru dari Telegram.");
          currentQr = null;
          currentQrBuffer = null;
          // Bersihkan direktori sesi
          try {
            fs.rmSync(SESSION_DIR, { recursive: true, force: true });
            fs.mkdirSync(SESSION_DIR, { recursive: true });
          } catch {}
          setTimeout(connectToWhatsApp, 3000);
        }
      } else if (connection === "open") {
        isConnected = true;
        currentQr = null;
        currentQrBuffer = null;
        connectionStatus = "connected";

        const phone = (sock.user?.id || "").split(":")[0] || (sock.user?.id || "").split("@")[0];
        const lid = (sock.user?.lid || "").split(":")[0] || (sock.user?.lid || "").split("@")[0];
        connectedUser = {
          id: sock.user?.id,
          phone,
          lid,
          name: sock.user?.name || "WhatsApp User"
        };

        logger.info({ connectedUser }, "🎉 WhatsApp berhasil terhubung!");

        await notifyWorker({
          event: "connected",
          phone,
          lid,
          id: sock.user?.id,
          name: sock.user?.name || "Admin WhatsApp"
        });
      }
    });

    // Menerima pesan masuk dari pengguna WhatsApp
    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;

      for (const m of messages) {
        // Abaikan pesan broadcast, status, atau pesan dari bot sendiri
        if (m.key.fromMe) continue;
        const jid = m.key.remoteJid;
        if (!jid || jid.endsWith("@g.us") || jid.endsWith("@broadcast")) continue;

        // Ambil isi teks pesan
        const messageText =
          m.message?.conversation ||
          m.message?.extendedTextMessage?.text ||
          m.message?.imageMessage?.caption ||
          m.message?.videoMessage?.caption ||
          "";

        if (!messageText.trim()) continue;

        // Resolusi nomor telepon asli vs LID (Linked Identity JID)
        let realPhone = "";
        let senderLid = "";

        if (jid.endsWith("@s.whatsapp.net")) {
          realPhone = jid.split("@")[0].split(":")[0];
        } else if (jid.endsWith("@lid")) {
          senderLid = jid.split("@")[0].split(":")[0];
        }

        // 1. Cek remoteJidAlt / participantAlt di m.key (Baileys v6.7+/v7)
        const altJid = m.key?.remoteJidAlt || m.key?.participantAlt;
        if (altJid) {
          if (altJid.includes("@s.whatsapp.net")) {
            realPhone = altJid.split("@")[0].split(":")[0];
          } else if (altJid.includes("@lid") && !senderLid) {
            senderLid = altJid.split("@")[0].split(":")[0];
          }
        }

        // 2. Cek senderPn / participantPn jika tersedia
        const pnJid = m.key?.senderPn || m.senderPn || m.key?.participantPn || m.participantPn;
        if (pnJid && !realPhone) {
          realPhone = pnJid.split("@")[0].split(":")[0];
        }

        // 3. Cek lidMapping jika ada dan remoteJid adalah @lid
        if (!realPhone && senderLid && sock.signalRepository?.lidMapping?.getPNForLID) {
          try {
            const mappedPn = await sock.signalRepository.lidMapping.getPNForLID(jid);
            if (mappedPn) {
              realPhone = mappedPn.split("@")[0].split(":")[0];
            }
          } catch {}
        }

        const phone = realPhone || senderLid || jid.split("@")[0].split(":")[0];
        const pushName = m.pushName || "Pengguna WhatsApp";
        logger.info({ from: phone, realPhone, lid: senderLid, text: messageText }, "Pesan WhatsApp masuk");

        // Kirim indikator sedang mengetik (typing indicator)
        try {
          await sock.sendPresenceUpdate("composing", jid);
        } catch {}

        // Teruskan ke Cloudflare Worker AI Bot
        const workerRes = await notifyWorker({
          event: "message",
          from: phone,
          realPhone: realPhone || undefined,
          lid: senderLid || undefined,
          jid,
          name: pushName,
          text: messageText,
          timestamp: m.messageTimestamp
        });

        // Hentikan indikator mengetik
        try {
          await sock.sendPresenceUpdate("paused", jid);
        } catch {}

        // Jika worker mengembalikan berkas dokumen fisik:
        if (workerRes?.file) {
          try {
            const fileInfo = workerRes.file;
            let fileBuffer = null;
            if (fileInfo.url) {
              logger.info({ url: fileInfo.url }, "Mengunduh berkas fisik untuk dikirim ke WhatsApp...");
              const fileResp = await fetch(fileInfo.url);
              if (fileResp.ok) {
                fileBuffer = Buffer.from(await fileResp.arrayBuffer());
              } else {
                logger.error({ status: fileResp.status }, "Gagal mengunduh berkas dari Worker");
              }
            } else if (fileInfo.base64) {
              fileBuffer = Buffer.from(fileInfo.base64, "base64");
            }

            if (fileBuffer && fileBuffer.length > 0) {
              const mime = fileInfo.mimeType || fileInfo.mimetype || "application/octet-stream";
              const name = fileInfo.fileName || fileInfo.filename || "dokumen";
              const caption = fileInfo.caption || workerRes.reply || "";

              await sock.sendMessage(jid, {
                document: fileBuffer,
                mimetype: mime,
                fileName: name,
                caption: caption
              }, { quoted: m });
              logger.info({ to: phone, file: name, bytes: fileBuffer.length }, "🎉 Berkas fisik dokumen berhasil dikirim ke WhatsApp!");
            } else if (workerRes.reply) {
              await sock.sendMessage(jid, { text: workerRes.reply }, { quoted: m });
            }
          } catch (fileErr) {
            logger.error({ err: fileErr.message, to: phone }, "Gagal mengirim berkas fisik ke WhatsApp");
            if (workerRes.reply) {
              try {
                await sock.sendMessage(jid, { text: workerRes.reply }, { quoted: m });
              } catch {}
            }
          }
        } else if (workerRes?.reply) {
          try {
            await sock.sendMessage(jid, { text: workerRes.reply }, { quoted: m });
            logger.info({ to: phone }, "Jawaban AI berhasil dikirim ke WhatsApp");
          } catch (sendErr) {
            logger.error({ sendErr: sendErr.message, to: phone }, "Gagal mengirim balasan ke WhatsApp");
          }
        } else {
          logger.warn({ workerRes }, "Worker tidak mengembalikan reply untuk pesan WhatsApp");
        }
      }
    });

  } catch (err) {
    logger.error({ err: err.message }, "Gagal menghubungkan Baileys");
    setTimeout(connectToWhatsApp, 7000);
  }
}

// ==========================================
// REST API HTTP SERVER (EXPRESS)
// ==========================================
const app = express();
app.use(cors());
app.use(express.json());

// Middleware validasi secret token untuk keamanan
function requireSecret(req, res, next) {
  const secret = req.headers["x-gateway-secret"] || req.query.secret;
  if (!GATEWAY_SECRET || secret !== GATEWAY_SECRET) {
    return res.status(401).json({ ok: false, error: "Unauthorized: Invalid x-gateway-secret" });
  }
  next();
}

/**
 * Health check
 */
app.get("/", (req, res) => {
  res.json({
    app: "Multimediatama AI - WhatsApp Gateway",
    status: connectionStatus,
    connected: isConnected,
    phone: connectedUser?.phone || null,
    hasQr: Boolean(currentQr)
  });
});

/**
 * Cek status detail WhatsApp
 */
app.get("/status", requireSecret, (req, res) => {
  res.json({
    ok: true,
    status: connectionStatus,
    connected: isConnected,
    user: connectedUser,
    hasQr: Boolean(currentQr)
  });
});

/**
 * Ambil gambar QR code langsung (format PNG)
 */
app.get("/qr.png", requireSecret, async (req, res) => {
  if (isConnected) {
    return res.status(400).send("WhatsApp sudah terhubung. Tidak memerlukan scan QR.");
  }
  if (!currentQrBuffer) {
    if (currentQr) {
      currentQrBuffer = await qrcode.toBuffer(currentQr, { type: "png", margin: 2, width: 380 });
    } else {
      if (!sock || connectionStatus === "disconnected") {
        connectToWhatsApp();
      }
      return res.status(404).send("QR Code sedang dibuat atau diperbarui. Silakan klik tombol Minta QR lagi dalam 3 detik.");
    }
  }
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.send(currentQrBuffer);
});

/**
 * Ambil data QR code (JSON base64 / raw string)
 */
app.get("/qr", requireSecret, async (req, res) => {
  if (isConnected) {
    return res.json({
      ok: false,
      connected: true,
      phone: connectedUser?.phone,
      message: "WhatsApp sudah terhubung."
    });
  }
  if (!currentQr) {
    return res.json({
      ok: false,
      connected: false,
      message: "QR Code sedang dibuat atau sesi sedang menginisialisasi. Coba beberapa detik lagi."
    });
  }

  const qrDataUrl = await qrcode.toDataURL(currentQr, { margin: 2, width: 380 });
  res.json({
    ok: true,
    connected: false,
    qrRaw: currentQr,
    qrDataUrl
  });
});

/**
 * Kirim pesan keluar ke nomor WhatsApp tertentu
 */
app.post("/send", requireSecret, async (req, res) => {
  if (!isConnected || !sock) {
    return res.status(503).json({ ok: false, error: "WhatsApp belum terhubung" });
  }

  const { to, text } = req.body;
  if (!to || !text) {
    return res.status(400).json({ ok: false, error: "Parameter 'to' dan 'text' wajib diisi" });
  }

  // Format nomor WhatsApp: bersihkan karakter non-angka dan pastikan diakhiri @s.whatsapp.net
  let cleanTo = String(to).replace(/\D/g, "");
  if (cleanTo.startsWith("0")) cleanTo = "62" + cleanTo.slice(1);
  const jid = cleanTo + "@s.whatsapp.net";

  try {
    const result = await sock.sendMessage(jid, { text: String(text) });
    res.json({ ok: true, messageId: result.key.id, to: cleanTo });
  } catch (err) {
    logger.error({ err: err.message, to }, "Gagal mengirim pesan via API /send");
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Kirim file dokumen ke nomor WhatsApp tertentu via REST API
 */
app.post("/send-file", requireSecret, async (req, res) => {
  if (!isConnected || !sock) {
    return res.status(503).json({ ok: false, error: "WhatsApp belum terhubung" });
  }

  const { to, url, base64, fileName, mimeType, caption } = req.body;
  if (!to || (!url && !base64)) {
    return res.status(400).json({ ok: false, error: "Parameter 'to' dan salah satu dari 'url' atau 'base64' wajib diisi" });
  }

  let cleanTo = String(to).replace(/\D/g, "");
  if (cleanTo.startsWith("0")) cleanTo = "62" + cleanTo.slice(1);
  const jid = cleanTo + "@s.whatsapp.net";

  try {
    let buf = null;
    if (url) {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error("Gagal mengunduh file dari URL: " + resp.statusText);
      buf = Buffer.from(await resp.arrayBuffer());
    } else {
      buf = Buffer.from(base64, "base64");
    }

    const result = await sock.sendMessage(jid, {
      document: buf,
      mimetype: mimeType || "application/octet-stream",
      fileName: fileName || "dokumen",
      caption: caption || ""
    });
    res.json({ ok: true, messageId: result.key.id, to: cleanTo });
  } catch (err) {
    logger.error({ err: err.message, to }, "Gagal mengirim file via API /send-file");
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Pembaruan otomatis script gateway dari Worker
 */
app.post("/update", requireSecret, async (req, res) => {
  try {
    const workerBase = WORKER_WEBHOOK_URL.replace(/\/whatsapp\/webhook.*$/, "");
    const resp = await fetch(`${workerBase}/wa/files/index.js`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status} saat mengunduh update`);
    const newCode = await resp.text();
    if (newCode && newCode.includes("@whiskeysockets/baileys")) {
      fs.writeFileSync(__filename, newCode, "utf8");
      res.json({ ok: true, message: "Gateway berhasil diperbarui! Memulai ulang proses..." });
      logger.info("Gateway index.js diperbarui dari worker. Memulai ulang...");
      setTimeout(() => process.exit(0), 1000);
      return;
    }
    res.status(500).json({ ok: false, error: "Isi file update tidak valid" });
  } catch (err) {
    logger.error({ err: err.message }, "Gagal memperbarui gateway");
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Putuskan koneksi / Logout WhatsApp
 */
app.post("/logout", requireSecret, async (req, res) => {
  try {
    if (sock) {
      await sock.logout();
    }
  } catch {}
  try {
    fs.rmSync(SESSION_DIR, { recursive: true, force: true });
    fs.mkdirSync(SESSION_DIR, { recursive: true });
  } catch {}
  isConnected = false;
  connectedUser = null;
  connectionStatus = "disconnected";
  currentQr = null;
  currentQrBuffer = null;

  res.json({ ok: true, message: "WhatsApp berhasil diputuskan dan sesi telah dibersihkan." });

  setTimeout(connectToWhatsApp, 2000);
});

/**
 * Restart koneksi
 */
app.post("/restart", requireSecret, async (req, res) => {
  try {
    if (sock) sock.end(new Error("Manual restart"));
  } catch {}
  res.json({ ok: true, message: "Koneksi WhatsApp sedang direstart." });
  setTimeout(connectToWhatsApp, 2000);
});

// Jalankan HTTP Server dan Baileys
app.listen(PORT, () => {
  logger.info(`🚀 WhatsApp Gateway berjalan di port ${PORT}`);
  connectToWhatsApp();
});
