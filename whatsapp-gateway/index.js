/**
 * WhatsApp Multi-Device Gateway Microservice (Multi-Session Support)
 * Powered by @whiskeysockets/baileys
 * 
 * Mendukung beberapa akun WhatsApp sekaligus (Bot Utama, Bot Ke-2, dst.)
 * Menghubungkan nomor-nomor WhatsApp Anda ke Cloudflare Worker AI Bot via Webhook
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

const logger = pino({ level: process.env.LOG_LEVEL || "info" });

/**
 * Notifikasi event ke Cloudflare Worker Webhook
 */
async function notifyWorker(eventData) {
  if (!WORKER_WEBHOOK_URL) return null;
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
      logger.warn({ status: res.status, event: eventData.event, session: eventData.session }, "Worker webhook returned non-200 status");
    }
  } catch (err) {
    logger.error({ err: err.message, event: eventData.event, session: eventData.session }, "Gagal menghubungi Worker Webhook");
  }
  return null;
}

/**
 * Kelas Pengelola Sesi Akun WhatsApp
 */
class WhatsAppSession {
  constructor(config) {
    this.id = config.id;
    this.name = config.name;
    this.dir = config.dir;
    this.sock = null;
    this.isConnected = false;
    this.connectionStatus = "initializing";
    this.connectedUser = null;
    this.currentQr = null;
    this.currentQrBuffer = null;
    this.reconnectTimer = null;

    if (!fs.existsSync(this.dir)) {
      fs.mkdirSync(this.dir, { recursive: true });
    }
  }

  async start() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    try {
      const { state, saveCreds } = await useMultiFileAuthState(this.dir);
      const { version, isLatest } = await fetchLatestBaileysVersion();
      logger.info({ session: this.id, name: this.name, version, isLatest }, `[${this.name}] Memulai sesi Baileys`);

      this.sock = makeWASocket({
        version,
        auth: state,
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
        browser: ["Multimediatama AI Bot", "Chrome", "20.0.04"]
      });

      this.sock.ev.on("creds.update", saveCreds);

      this.sock.ev.on("connection.update", async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.currentQr = qr;
          this.connectionStatus = "waiting_qr";
          try {
            this.currentQrBuffer = await qrcode.toBuffer(qr, {
              type: "png",
              margin: 2,
              width: 380,
              color: { dark: "#000000", light: "#ffffff" }
            });
            logger.info({ session: this.id, name: this.name }, `[${this.name}] QR Code baru berhasil digenerate, siap discan`);
          } catch (qrErr) {
            logger.error({ session: this.id, qrErr: qrErr.message }, `[${this.name}] Gagal membuat buffer QR`);
          }
        }

        if (connection === "close") {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const errMessage = lastDisconnect?.error?.message || "";
          const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
          const wasConnected = this.isConnected;
          this.isConnected = false;
          this.connectedUser = null;
          this.connectionStatus = "disconnected";
          logger.warn({ session: this.id, statusCode, errMessage, shouldReconnect, wasConnected }, `[${this.name}] Koneksi tertutup`);

          if (wasConnected && statusCode !== 515 && statusCode !== DisconnectReason.restartRequired) {
            await notifyWorker({
              event: "disconnected",
              session: this.id,
              sessionName: this.name,
              reason: errMessage || "Connection closed",
              statusCode
            });
          }

          if (statusCode === 515 || statusCode === DisconnectReason.restartRequired) {
            logger.info({ session: this.id }, `[${this.name}] Pairing berhasil / restart diperlukan, menghubungkan kembali...`);
            this.reconnectTimer = setTimeout(() => this.start(), 1000);
          } else if (errMessage.includes("QR refs attempts ended") || statusCode === 408) {
            logger.info({ session: this.id }, `[${this.name}] QR scan kedaluwarsa. Menyiapkan sesi baru...`);
            this.currentQr = null;
            this.currentQrBuffer = null;
            try {
              fs.rmSync(this.dir, { recursive: true, force: true });
              fs.mkdirSync(this.dir, { recursive: true });
            } catch {}
            this.reconnectTimer = setTimeout(() => this.start(), 2000);
          } else if (shouldReconnect) {
            logger.info({ session: this.id }, `[${this.name}] Mencoba menghubungkan ulang dalam 5 detik...`);
            this.reconnectTimer = setTimeout(() => this.start(), 5000);
          } else {
            logger.info({ session: this.id }, `[${this.name}] Sesi telah logout. Silakan scan QR baru dari Telegram.`);
            this.currentQr = null;
            this.currentQrBuffer = null;
            try {
              fs.rmSync(this.dir, { recursive: true, force: true });
              fs.mkdirSync(this.dir, { recursive: true });
            } catch {}
            this.reconnectTimer = setTimeout(() => this.start(), 3000);
          }
        } else if (connection === "open") {
          this.isConnected = true;
          this.currentQr = null;
          this.currentQrBuffer = null;
          this.connectionStatus = "connected";

          const phone = (this.sock.user?.id || "").split(":")[0] || (this.sock.user?.id || "").split("@")[0];
          const lid = (this.sock.user?.lid || "").split(":")[0] || (this.sock.user?.lid || "").split("@")[0];
          this.connectedUser = {
            id: this.sock.user?.id,
            phone,
            lid,
            name: this.sock.user?.name || this.name
          };

          logger.info({ session: this.id, connectedUser: this.connectedUser }, `🎉 [${this.name}] WhatsApp berhasil terhubung! (+${phone})`);

          await notifyWorker({
            event: "connected",
            session: this.id,
            sessionName: this.name,
            phone,
            lid,
            id: this.sock.user?.id,
            name: this.sock.user?.name || this.name
          });
        }
      });

      // Menerima pesan masuk dari pengguna WhatsApp untuk sesi ini
      this.sock.ev.on("messages.upsert", async ({ messages, type }) => {
        if (type !== "notify") return;

        for (const m of messages) {
          if (m.key.fromMe) continue;
          const jid = m.key.remoteJid;
          if (!jid || jid.endsWith("@g.us") || jid.endsWith("@broadcast")) continue;

          const messageText =
            m.message?.conversation ||
            m.message?.extendedTextMessage?.text ||
            m.message?.imageMessage?.caption ||
            m.message?.videoMessage?.caption ||
            "";

          if (!messageText.trim()) continue;

          // Resolusi nomor telepon asli vs LID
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
          if (!realPhone && senderLid && this.sock.signalRepository?.lidMapping?.getPNForLID) {
            try {
              const mappedPn = await this.sock.signalRepository.lidMapping.getPNForLID(jid);
              if (mappedPn) {
                realPhone = mappedPn.split("@")[0].split(":")[0];
              }
            } catch {}
          }

          const phone = realPhone || senderLid || jid.split("@")[0].split(":")[0];
          const pushName = m.pushName || "Pengguna WhatsApp";
          logger.info({ session: this.id, from: phone, realPhone, lid: senderLid, text: messageText }, `[${this.name}] Pesan WhatsApp masuk`);

          // Kirim indikator sedang mengetik
          try {
            await this.sock.sendPresenceUpdate("composing", jid);
          } catch {}

          // Teruskan ke Cloudflare Worker AI Bot
          const workerRes = await notifyWorker({
            event: "message",
            session: this.id,
            sessionName: this.name,
            botPhone: this.connectedUser?.phone,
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
            await this.sock.sendPresenceUpdate("paused", jid);
          } catch {}

          // Jika worker mengembalikan berkas dokumen fisik:
          if (workerRes?.file) {
            try {
              const fileInfo = workerRes.file;
              let fileBuffer = null;

              if (fileInfo.url) {
                const fileResp = await fetch(fileInfo.url);
                if (fileResp.ok) {
                  fileBuffer = Buffer.from(await fileResp.arrayBuffer());
                } else {
                  logger.error({ status: fileResp.status }, `[${this.name}] Gagal mengunduh berkas dari Worker`);
                }
              } else if (fileInfo.base64) {
                fileBuffer = Buffer.from(fileInfo.base64, "base64");
              }

              if (fileBuffer && fileBuffer.length > 0) {
                const mime = fileInfo.mimeType || fileInfo.mimetype || "application/octet-stream";
                const name = fileInfo.fileName || fileInfo.filename || "dokumen";
                const caption = fileInfo.caption || workerRes.reply || "";

                await this.sock.sendMessage(jid, {
                  document: fileBuffer,
                  mimetype: mime,
                  fileName: name,
                  caption: caption
                }, { quoted: m });
                logger.info({ session: this.id, to: phone, file: name, bytes: fileBuffer.length }, `🎉 [${this.name}] Berkas fisik dokumen berhasil dikirim ke WhatsApp!`);
              } else if (workerRes.reply) {
                await this.sock.sendMessage(jid, { text: workerRes.reply }, { quoted: m });
              }
            } catch (fileErr) {
              logger.error({ session: this.id, err: fileErr.message, to: phone }, `[${this.name}] Gagal mengirim berkas fisik ke WhatsApp`);
              if (workerRes.reply) {
                try {
                  await this.sock.sendMessage(jid, { text: workerRes.reply }, { quoted: m });
                } catch {}
              }
            }
          } else if (workerRes?.reply) {
            try {
              await this.sock.sendMessage(jid, { text: workerRes.reply }, { quoted: m });
              logger.info({ session: this.id, to: phone }, `[${this.name}] Jawaban AI berhasil dikirim ke WhatsApp`);
            } catch (sendErr) {
              logger.error({ session: this.id, sendErr: sendErr.message, to: phone }, `[${this.name}] Gagal mengirim balasan ke WhatsApp`);
            }
          } else {
            logger.warn({ session: this.id, workerRes }, `[${this.name}] Worker tidak mengembalikan reply untuk pesan WhatsApp`);
          }
        }
      });

    } catch (err) {
      logger.error({ session: this.id, err: err.message }, `[${this.name}] Gagal menghubungkan Baileys`);
      this.reconnectTimer = setTimeout(() => this.start(), 7000);
    }
  }

  async logout() {
    try {
      if (this.sock) await this.sock.logout();
    } catch {}
    try {
      fs.rmSync(this.dir, { recursive: true, force: true });
      fs.mkdirSync(this.dir, { recursive: true });
    } catch {}
    this.isConnected = false;
    this.connectedUser = null;
    this.connectionStatus = "disconnected";
    this.currentQr = null;
    this.currentQrBuffer = null;
    setTimeout(() => this.start(), 2000);
  }

  async restart() {
    try {
      if (this.sock) this.sock.end(new Error("Manual restart"));
    } catch {}
    setTimeout(() => this.start(), 2000);
  }
}

// Inisialisasi daftar sesi:
// 1. "default": Bot Utama (menggunakan direktori auth_info_baileys yang sudah ada, tanpa perlu scan ulang!)
// 2. "bot2": Bot Tambahan Ke-2 (menggunakan direktori sessions/bot2)
const sessionConfigs = [
  {
    id: "default",
    name: "Bot Utama",
    dir: path.join(__dirname, "auth_info_baileys")
  },
  {
    id: "bot2",
    name: "Bot Kedua",
    dir: path.join(__dirname, "sessions", "bot2")
  }
];

const sessions = new Map();
sessionConfigs.forEach(cfg => {
  sessions.set(cfg.id, new WhatsAppSession(cfg));
});

function getSession(req) {
  const reqId = req.query?.session || req.body?.session || req.headers["x-session-id"];
  if (reqId && sessions.has(reqId)) {
    return sessions.get(reqId);
  }
  return sessions.get("default");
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
  const list = Array.from(sessions.values()).map(s => ({
    id: s.id,
    name: s.name,
    status: s.connectionStatus,
    connected: s.isConnected,
    phone: s.connectedUser?.phone || null,
    hasQr: Boolean(s.currentQr)
  }));
  const def = sessions.get("default");
  res.json({
    app: "Multimediatama AI - WhatsApp Gateway (Multi-Session)",
    sessions: list,
    // Backwards compatibility:
    status: def?.connectionStatus || "disconnected",
    connected: def?.isConnected || false,
    phone: def?.connectedUser?.phone || null,
    hasQr: list.some(s => s.hasQr)
  });
});

/**
 * Cek status detail WhatsApp (Semua sesi atau sesi spesifik ?session=bot2)
 */
app.get("/status", requireSecret, (req, res) => {
  const reqSession = req.query.session;
  if (reqSession && sessions.has(reqSession)) {
    const s = sessions.get(reqSession);
    return res.json({
      ok: true,
      id: s.id,
      name: s.name,
      status: s.connectionStatus,
      connected: s.isConnected,
      user: s.connectedUser,
      hasQr: Boolean(s.currentQr)
    });
  }

  const list = Array.from(sessions.values()).map(s => ({
    id: s.id,
    name: s.name,
    status: s.connectionStatus,
    connected: s.isConnected,
    user: s.connectedUser,
    hasQr: Boolean(s.currentQr)
  }));

  const def = sessions.get("default");
  res.json({
    ok: true,
    sessions: list,
    // Backwards compatibility:
    status: def?.connectionStatus || "disconnected",
    connected: def?.isConnected || false,
    user: def?.connectedUser || null,
    hasQr: list.some(s => s.hasQr)
  });
});

/**
 * Ambil gambar QR code langsung (format PNG)
 * Contoh: /qr.png?session=bot2 atau /qr.png
 */
app.get("/qr.png", requireSecret, async (req, res) => {
  let sess = null;
  const reqSess = req.query.session;
  if (reqSess && sessions.has(reqSess)) {
    sess = sessions.get(reqSess);
  } else {
    // Otomatis pilih sesi yang belum terhubung dan memiliki QR
    const all = Array.from(sessions.values());
    sess = all.find(s => !s.isConnected && s.currentQrBuffer) ||
           all.find(s => !s.isConnected) ||
           sessions.get("default");
  }

  if (sess.isConnected) {
    return res.status(400).send(`${sess.name} sudah terhubung (+${sess.connectedUser?.phone}). Tidak memerlukan scan QR.`);
  }

  if (!sess.currentQrBuffer) {
    if (sess.currentQr) {
      sess.currentQrBuffer = await qrcode.toBuffer(sess.currentQr, { type: "png", margin: 2, width: 380 });
    } else {
      if (!sess.sock || sess.connectionStatus === "disconnected") {
        sess.start();
      }
      return res.status(404).send(`QR Code untuk ${sess.name} sedang dibuat. Silakan klik tombol Minta QR lagi dalam beberapa detik.`);
    }
  }

  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.send(sess.currentQrBuffer);
});

/**
 * Ambil data QR code (JSON base64 / raw string)
 */
app.get("/qr", requireSecret, async (req, res) => {
  let sess = null;
  const reqSess = req.query.session;
  if (reqSess && sessions.has(reqSess)) {
    sess = sessions.get(reqSess);
  } else {
    const all = Array.from(sessions.values());
    sess = all.find(s => !s.isConnected && s.currentQr) ||
           all.find(s => !s.isConnected) ||
           sessions.get("default");
  }

  if (sess.isConnected) {
    return res.json({
      ok: false,
      session: sess.id,
      name: sess.name,
      connected: true,
      phone: sess.connectedUser?.phone,
      message: `${sess.name} sudah terhubung.`
    });
  }

  if (!sess.currentQr) {
    return res.json({
      ok: false,
      session: sess.id,
      name: sess.name,
      connected: false,
      message: `QR Code untuk ${sess.name} sedang dibuat. Coba beberapa detik lagi.`
    });
  }

  const qrDataUrl = await qrcode.toDataURL(sess.currentQr, { margin: 2, width: 380 });
  res.json({
    ok: true,
    session: sess.id,
    name: sess.name,
    connected: false,
    qrRaw: sess.currentQr,
    qrDataUrl
  });
});

/**
 * Kirim pesan keluar ke nomor WhatsApp tertentu
 */
app.post("/send", requireSecret, async (req, res) => {
  const sess = getSession(req);
  if (!sess.isConnected || !sess.sock) {
    return res.status(503).json({ ok: false, error: `${sess.name} belum terhubung` });
  }

  const { to, text } = req.body;
  if (!to || !text) {
    return res.status(400).json({ ok: false, error: "Parameter 'to' dan 'text' wajib diisi" });
  }

  let cleanTo = String(to).replace(/\D/g, "");
  if (cleanTo.startsWith("0")) cleanTo = "62" + cleanTo.slice(1);
  const jid = cleanTo + "@s.whatsapp.net";

  try {
    const result = await sess.sock.sendMessage(jid, { text: String(text) });
    res.json({ ok: true, session: sess.id, messageId: result.key.id, to: cleanTo });
  } catch (err) {
    logger.error({ session: sess.id, err: err.message, to }, "Gagal mengirim pesan via API /send");
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Kirim file dokumen ke nomor WhatsApp tertentu via REST API
 */
app.post("/send-file", requireSecret, async (req, res) => {
  const sess = getSession(req);
  if (!sess.isConnected || !sess.sock) {
    return res.status(503).json({ ok: false, error: `${sess.name} belum terhubung` });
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

    const result = await sess.sock.sendMessage(jid, {
      document: buf,
      mimetype: mimeType || "application/octet-stream",
      fileName: fileName || "dokumen",
      caption: caption || ""
    });
    res.json({ ok: true, session: sess.id, messageId: result.key.id, to: cleanTo });
  } catch (err) {
    logger.error({ session: sess.id, err: err.message, to }, "Gagal mengirim file via API /send-file");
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
 * Putuskan koneksi / Logout sesi WhatsApp tertentu
 * Contoh: POST /logout?session=bot2 atau POST /logout
 */
app.post("/logout", requireSecret, async (req, res) => {
  const sess = getSession(req);
  await sess.logout();
  res.json({ ok: true, session: sess.id, message: `${sess.name} berhasil diputuskan dan sesi telah dibersihkan.` });
});

/**
 * Restart koneksi sesi tertentu atau semua sesi
 */
app.post("/restart", requireSecret, async (req, res) => {
  const reqSession = req.query.session || req.body?.session;
  if (reqSession && sessions.has(reqSession)) {
    const s = sessions.get(reqSession);
    await s.restart();
    return res.json({ ok: true, session: s.id, message: `${s.name} sedang direstart.` });
  }
  for (const s of sessions.values()) {
    s.restart();
  }
  res.json({ ok: true, message: "Semua sesi WhatsApp sedang direstart." });
});

// Jalankan HTTP Server dan aktifkan semua sesi Baileys
app.listen(PORT, () => {
  logger.info(`🚀 WhatsApp Gateway (Multi-Session) berjalan di port ${PORT}`);
  for (const s of sessions.values()) {
    s.start();
  }
});
