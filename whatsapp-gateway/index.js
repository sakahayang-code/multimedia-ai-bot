/**
 * WhatsApp Multi-Device Gateway Microservice (Multi-Session Support)
 * Powered by @whiskeysockets/baileys
 * 
 * Fitur Stabilitas & Anti-Logout:
 * 1. Persistent Auth: Tidak pernah menghapus sesi tersimpan pada error jaringan (408 Timeout, 428, dll).
 * 2. Active Heartbeat & Presence Keeper: Mengirim presence update berkala setiap 50 detik agar server WhatsApp tidak memutus sesi idle.
 * 3. Official Browser Signature: Menggunakan Browsers.ubuntu("Chrome") agar tidak terdeteksi bot oleh WhatsApp Web.
 * 4. Cloudflare D1 Remote Backup & Restore: Otomatis mem-backup dan memulihkan sesi creds jika perangkat restart.
 * 5. Aggressive Keep-Alive: Ping socket interval 20 detik untuk mencegah timeout NAT/jaringan seluler.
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
  fetchLatestBaileysVersion,
  Browsers,
  makeCacheableSignalKeyStore,
  downloadMediaMessage
} = require("@whiskeysockets/baileys");

const PORT = process.env.PORT || 7860;
const GATEWAY_SECRET = process.env.GATEWAY_SECRET || "multimedia-wa-secret-2026";
const WORKER_WEBHOOK_URL = process.env.WORKER_WEBHOOK_URL || "https://multimedia-ai-bot.info-sakahayang.workers.dev/whatsapp/webhook";

const logger = pino({ level: process.env.LOG_LEVEL || "info" });

// In-memory cache pesan untuk menjawab retry request enkripsi (mencegah "Menunggu pesan ini / Waiting for this message")
const messageCache = new Map();
function saveMessageToCache(keyId, message) {
  if (!keyId || !message) return;
  messageCache.set(keyId, message);
  if (messageCache.size > 3000) {
    const oldestKey = messageCache.keys().next().value;
    messageCache.delete(oldestKey);
  }
}

// In-memory mapping JID Phone <-> LID untuk resolusi routing pesan keluar yang konsisten (mencegah session mismatch)
const phoneToLid = new Map();
const lidToPhone = new Map();

// In-memory retry counter cache (diperlukan Baileys untuk menangani retry receipt enkripsi E2EE)
const retryCounterMap = new Map();
const msgRetryCounterCache = {
  get(key) {
    return retryCounterMap.get(key);
  },
  set(key, value) {
    retryCounterMap.set(key, value);
    if (retryCounterMap.size > 3000) {
      const first = retryCounterMap.keys().next().value;
      retryCounterMap.delete(first);
    }
  },
  del(key) {
    retryCounterMap.delete(key);
  },
  flushAll() {
    retryCounterMap.clear();
  }
};

// In-memory buffer untuk melacak 30 event pesan terakhir (untuk diagnostik /diag)
const recentUpsertEvents = [];
function recordUpsert(info) {
  try {
    recentUpsertEvents.push({ time: new Date().toISOString(), ...info });
    if (recentUpsertEvents.length > 30) recentUpsertEvents.shift();
  } catch {}
}

// Deduplikasi ID pesan agar reconnect tidak pernah membalas pesan yang sama dua kali
const processedMessageIds = new Set();
function markMessageProcessed(msgId) {
  if (!msgId) return true;
  if (processedMessageIds.has(msgId)) return false;
  processedMessageIds.add(msgId);
  if (processedMessageIds.size > 2000) {
    const oldest = processedMessageIds.values().next().value;
    processedMessageIds.delete(oldest);
  }
  return true;
}

// Pembungkus timeout agar operasi socket/WebSocket tidak pernah macet selamanya
function withTimeout(promise, ms, label = "Operasi") {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timeout (${ms}ms)`)), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

// Pelindung proses: cegah unhandledRejection / uncaughtException dari Baileys mematikan gateway
process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason?.message || String(reason) }, "Unhandled Promise Rejection tertangkap (proses tetap aman berjalan)");
});
process.on("uncaughtException", (err) => {
  logger.error({ err: err?.message || String(err) }, "Uncaught Exception tertangkap (proses tetap aman berjalan)");
});

/**
 * Notifikasi event ke Cloudflare Worker Webhook (dengan retry otomatis pada gangguan jaringan seluler)
 */
async function notifyWorker(eventData) {
  if (!WORKER_WEBHOOK_URL) return null;
  const maxAttempts = eventData?.event === "message" ? 2 : 1;
  const timeoutMs = eventData?.event === "message" ? 45000 : 25000;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(WORKER_WEBHOOK_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-gateway-secret": GATEWAY_SECRET
        },
        body: JSON.stringify(eventData),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (res.ok) {
        return await res.json().catch(() => ({}));
      }
      logger.warn({ status: res.status, event: eventData.event, session: eventData.session, attempt }, "Worker webhook returned non-200 status");
      if (res.status < 500) break;
    } catch (err) {
      logger.error({ err: err.message, event: eventData.event, session: eventData.session, attempt }, "Gagal menghubungi Worker Webhook");
    }
    if (attempt < maxAttempts) {
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  return null;
}

// ==========================================
// RESOLUSI VERSI WHATSAPP WEB LIVE (ANTI 405)
// ==========================================
// Meta menolak versi WhatsApp Web yang sudah usang dengan HTTP 405 (Connection Failure).
// fetchLatestBaileysVersion() di Baileys 6.7 sering mengembalikan versi lama dari repo GitHub,
// sedangkan fetchLatestWaWebVersion() di Baileys 6.7 masih memakai endpoint /check-update yang usang.
// Oleh karena itu kita ambil client_revision langsung dari web.whatsapp.com/sw.js (dengan fallback Worker proxy).
const FALLBACK_WA_VERSION = [2, 3000, 1056643362];
const MIN_VALID_WA_REVISION = 1050000000;
const WA_VERSION_CACHE_MS = 30 * 60 * 1000;
let waVersionCache = null;
let lastGoodWaVersion = null;

async function resolveLatestWaWebVersion(forceRefresh = false) {
  if (!forceRefresh && waVersionCache && (Date.now() - waVersionCache.fetchedAt) < WA_VERSION_CACHE_MS) {
    return waVersionCache;
  }

  // 1. Ambil langsung client_revision live dari web.whatsapp.com/sw.js
  try {
    const resp = await fetch("https://web.whatsapp.com/sw.js", {
      method: "GET",
      headers: {
        "sec-fetch-site": "none",
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      },
      signal: AbortSignal.timeout(8000)
    });
    if (resp.ok) {
      const text = await resp.text();
      const match = text.match(/\\?"client_revision\\?":\s*(\d+)/);
      const rev = match?.[1] ? parseInt(match[1], 10) : 0;
      if (rev >= MIN_VALID_WA_REVISION) {
        waVersionCache = { version: [2, 3000, rev], source: "wa_web_sw_js", fetchedAt: Date.now() };
        return waVersionCache;
      }
    }
  } catch (err) {
    logger.warn({ err: err.message }, "Gagal ambil client_revision langsung dari web.whatsapp.com/sw.js");
  }

  // 2. Fallback melalui Cloudflare Worker proxy (/wa/wa-version) agar kebal kendala jaringan operator seluler
  try {
    const workerBase = WORKER_WEBHOOK_URL.replace(/\/whatsapp\/webhook.*$/, "");
    const resp = await fetch(`${workerBase}/wa/wa-version`, {
      method: "GET",
      signal: AbortSignal.timeout(8000)
    });
    if (resp.ok) {
      const data = await resp.json().catch(() => null);
      if (Array.isArray(data?.version) && data.version.length === 3 && Number(data.version[2]) >= MIN_VALID_WA_REVISION) {
        waVersionCache = {
          version: data.version.map(Number),
          source: data.source || "worker_proxy",
          fetchedAt: Date.now()
        };
        return waVersionCache;
      }
    }
  } catch (err) {
    logger.warn({ err: err.message }, "Gagal ambil versi WA Web dari Worker proxy");
  }

  // 3. Fallback ke fetchLatestBaileysVersion hanya jika isLatest true dan revisinya cukup baru
  try {
    const bRes = await fetchLatestBaileysVersion();
    if (bRes?.isLatest && Array.isArray(bRes.version) && Number(bRes.version[2]) >= MIN_VALID_WA_REVISION) {
      waVersionCache = { version: bRes.version.map(Number), source: "baileys_repo", fetchedAt: Date.now() };
      return waVersionCache;
    }
  } catch {}

  // 4. Gunakan versi terakhir yang terbukti berhasil, atau fallback terverifikasi terbaru
  const fallbackVer = lastGoodWaVersion || FALLBACK_WA_VERSION;
  return { version: fallbackVer, source: lastGoodWaVersion ? "last_good" : "verified_fallback", fetchedAt: Date.now() };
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
    this.keepAliveTimer = null;
    this.backupTimer = null;
    this.logoutAttempts = 0;
    this.sockToken = 0;
    this.lastDisconnect = null;
    this.lastStartAt = 0;
    this.lastQrAt = 0;
    this.waVersion = null;
    this.waVersionSource = null;
    this.consecutive405 = 0;
    this.lastPongAt = 0;
    this.lastInboundAt = 0;
    this.missedPings = 0;
    this.pingInFlight = false;

    if (!fs.existsSync(this.dir)) {
      fs.mkdirSync(this.dir, { recursive: true });
    }
  }

  /**
   * Cek apakah sudah ada sesi kredensial login yang tersimpan di disk
   */
  hasSavedSession() {
    try {
      const credsPath = path.join(this.dir, "creds.json");
      if (!fs.existsSync(credsPath)) return false;
      const data = JSON.parse(fs.readFileSync(credsPath, "utf-8"));
      return Boolean(data && (data.registered || data.me?.id));
    } catch {
      return false;
    }
  }

  /**
   * Periksa status WebSocket mentah Baileys (1 = OPEN, 2 = CLOSING, 3 = CLOSED)
   */
  getWsReadyState() {
    const ws = this.sock?.ws;
    if (!ws) return null;
    if (typeof ws.readyState === "number") return ws.readyState;
    if (typeof ws.socket?.readyState === "number") return ws.socket.readyState;
    if (typeof ws.isOpen === "boolean") return ws.isOpen ? 1 : 3;
    return null;
  }

  /**
   * Jalankan Health Watchdog dua arah (IQ Ping-Pong + Presence) agar koneksi zombie/half-open
   * di jaringan seluler Android/Termux langsung terdeteksi dan dipulihkan otomatis!
   */
  startKeepAlive() {
    this.stopKeepAlive();
    this.lastPongAt = Date.now();
    this.missedPings = 0;
    this.pingInFlight = false;

    this.keepAliveTimer = setInterval(async () => {
      if (!this.isConnected || !this.sock || this.pingInFlight) return;
      this.pingInFlight = true;
      const myToken = this.sockToken;

      try {
        const wsState = this.getWsReadyState();
        if (wsState !== null && wsState !== 1) {
          throw new Error(`WebSocket tidak OPEN (readyState=${wsState})`);
        }

        // Kirim ping IQ dua arah ke server WhatsApp untuk memastikan jalur TCP/Noise benar-benar hidup
        if (typeof this.sock.query === "function") {
          await withTimeout(
            this.sock.query({
              tag: "iq",
              attrs: { to: "@s.whatsapp.net", type: "get", xmlns: "w:p" },
              content: [{ tag: "ping", attrs: {} }]
            }),
            15000,
            "WA IQ Ping"
          );
        } else {
          await withTimeout(this.sock.sendPresenceUpdate("available"), 12000, "WA Presence");
        }

        if (myToken !== this.sockToken) return;
        this.missedPings = 0;
        this.lastPongAt = Date.now();

        // Pertahankan presence online (non-fatal jika gagal sesaat)
        withTimeout(this.sock.sendPresenceUpdate("available"), 10000, "WA Presence").catch(() => {});
        logger.debug({ session: this.id }, `[${this.name}] Ping-pong sehat & presence aktif`);
      } catch (e) {
        if (myToken !== this.sockToken) return;
        this.missedPings = (this.missedPings || 0) + 1;
        logger.warn({ session: this.id, missedPings: this.missedPings, err: e.message }, `[${this.name}] Health ping gagal (${this.missedPings}/2)`);

        if (this.missedPings >= 2) {
          logger.error({ session: this.id }, `🚨 [${this.name}] Koneksi zombie/macet terdeteksi! Memulihkan koneksi WhatsApp otomatis...`);
          this.stopKeepAlive();
          this.isConnected = false;
          this.connectionStatus = "reconnecting";
          this.lastDisconnect = { statusCode: 408, message: `Zombie WebSocket (${e.message})`, at: new Date().toISOString() };
          this.missedPings = 0;
          this.pingInFlight = false;
          this.start();
          return;
        }
      } finally {
        this.pingInFlight = false;
      }
    }, 45000); // Setiap 45 detik
  }

  stopKeepAlive() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    this.pingInFlight = false;
  }

  /**
   * Kirim pesan WhatsApp dengan batas waktu & 1x retry otomatis agar tidak macet di socket setengah-terputus
   */
  async sendMessageSafe(targetJid, content, timeoutMs = 25000) {
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        if (!this.sock) throw new Error("Socket WhatsApp belum aktif");
        const sent = await withTimeout(this.sock.sendMessage(targetJid, content), timeoutMs, "sendMessage");
        if (sent?.key?.id && sent.message) saveMessageToCache(sent.key.id, sent.message);
        this.lastPongAt = Date.now();
        this.missedPings = 0;
        return sent;
      } catch (err) {
        lastErr = err;
        logger.warn({ session: this.id, to: targetJid, attempt, err: err.message }, `[${this.name}] sendMessage percobaan ${attempt} gagal`);
        if (attempt < 2) {
          await new Promise(r => setTimeout(r, 2500));
        }
      }
    }
    const errMsg = String(lastErr?.message || "");
    if (/timeout|closed|connection|socket|stream|not open/i.test(errMsg) && this.hasSavedSession()) {
      logger.warn({ session: this.id, err: errMsg }, `[${this.name}] Pengiriman gagal karena socket tidak sehat, menjadwalkan reconnect...`);
      this.stopKeepAlive();
      this.isConnected = false;
      this.connectionStatus = "reconnecting";
      this.reconnectTimer = setTimeout(() => this.start(), 2000);
    }
    throw lastErr;
  }

  /**
   * Backup kredensial ke Cloudflare D1 secara otomatis (debounced)
   */
  debounceBackupCreds() {
    if (this.backupTimer) clearTimeout(this.backupTimer);
    this.backupTimer = setTimeout(async () => {
      try {
        const credsPath = path.join(this.dir, "creds.json");
        if (fs.existsSync(credsPath)) {
          const credsData = fs.readFileSync(credsPath, "utf-8");
          if (credsData && credsData.length > 50) {
            await notifyWorker({
              event: "backup_creds",
              session: this.id,
              credsJson: credsData
            });
            logger.info({ session: this.id }, `[${this.name}] 💾 Kredensial sesi berhasil di-backup ke Cloudflare D1`);
          }
        }
      } catch (err) {
        logger.warn({ session: this.id, err: err.message }, `[${this.name}] Gagal backup kredensial`);
      }
    }, 5000);
  }

  async start() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Tutup socket lama agar tidak ada dua koneksi bersaing (penyebab QR tidak pernah muncul)
    const myToken = ++this.sockToken;
    this.lastStartAt = Date.now();
    if (this.sock) {
      try { this.sock.end(new Error("Replaced by new socket")); } catch {}
      this.sock = null;
    }
    this.connectionStatus = "connecting";

    // 1. Jika folder lokal kosong/hilang, coba restore otomatis dari backup Cloudflare D1
    if (!this.hasSavedSession()) {
      try {
        logger.info({ session: this.id }, `[${this.name}] Memeriksa ketersediaan backup sesi di Cloudflare D1...`);
        const remoteData = await notifyWorker({
          event: "restore_creds",
          session: this.id
        });
        if (remoteData?.ok && remoteData?.credsJson) {
          const credsPath = path.join(this.dir, "creds.json");
          fs.writeFileSync(credsPath, remoteData.credsJson, "utf-8");
          logger.info({ session: this.id }, `🎉 [${this.name}] Sesi WhatsApp berhasil dipulihkan otomatis dari Cloudflare D1! Tidak perlu scan QR ulang.`);
        }
      } catch (err) {
        logger.debug({ session: this.id, err: err.message }, "Restore check skipped");
      }
    }

    try {
      const { state, saveCreds } = await useMultiFileAuthState(this.dir);
      const { version, source } = await resolveLatestWaWebVersion(this.consecutive405 > 0);
      if (myToken !== this.sockToken) return; // dibatalkan karena sudah ada start() yang lebih baru
      this.waVersion = version;
      this.waVersionSource = source;
      logger.info({ session: this.id, name: this.name, version, source }, `[${this.name}] Memulai sesi Baileys`);

      // Browser signature standar resmi (Ubuntu Chrome) agar WhatsApp tidak memutus linked device
      const browserSig = (typeof Browsers !== "undefined" && Browsers.ubuntu)
        ? Browsers.ubuntu("Chrome")
        : ["Ubuntu", "Chrome", "122.0.6261.111"];

      this.sock = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, logger)
        },
        msgRetryCounterCache,
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
        browser: browserSig,
        syncFullHistory: false, // JANGAN download riwayat lama agar stabil dan hemat RAM
        markOnlineOnConnect: true, // Pastikan WhatsApp server mencatat status online
        keepAliveIntervalMs: 20000, // Ping Baileys WS setiap 20 detik agar koneksi TCP tidak putus
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        retryRequestDelayMs: 250,
        generateHighQualityLinkPreview: false,
        emitOwnEvents: true,
        getMessage: async (key) => {
          if (key?.id && messageCache.has(key.id)) {
            return messageCache.get(key.id);
          }
          return undefined;
        }
      });

      this.sock.ev.on("creds.update", async () => {
        try {
          await saveCreds();
          this.debounceBackupCreds();
        } catch (e) {
          logger.warn({ session: this.id, err: e.message }, "saveCreds warning");
        }
      });

      this.sock.ev.on("connection.update", async (update) => {
        if (myToken !== this.sockToken) return; // abaikan event dari socket lama
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.lastQrAt = Date.now();
          this.currentQr = qr;
          this.connectionStatus = "waiting_qr";
          this.consecutive405 = 0;
          this.lastDisconnect = null;
          if (this.waVersion) lastGoodWaVersion = this.waVersion;
          try {
            this.currentQrBuffer = await qrcode.toBuffer(qr, {
              type: "png",
              margin: 2,
              width: 380,
              color: { dark: "#000000", light: "#ffffff" }
            });
            logger.info({ session: this.id, name: this.name, version: this.waVersion }, `[${this.name}] QR Code baru berhasil digenerate, siap discan`);
          } catch (qrErr) {
            logger.error({ session: this.id, qrErr: qrErr.message }, `[${this.name}] Gagal membuat buffer QR`);
          }
        }

        if (connection === "close") {
          this.stopKeepAlive();
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const errMessage = lastDisconnect?.error?.message || "";
          const isSaved = this.hasSavedSession();
          const wasConnected = this.isConnected;
          this.isConnected = false;
          this.connectedUser = null;
          this.connectionStatus = "disconnected";

          this.lastDisconnect = { statusCode: statusCode || null, message: errMessage, at: new Date().toISOString() };
          logger.warn({ session: this.id, statusCode, errMessage, isSaved, wasConnected, waVersion: this.waVersion }, `[${this.name}] Koneksi tertutup`);

          // Jika ditolak dengan 405 / 428, buang cache versi WA Web agar percobaan berikutnya mengambil revisi live terbaru
          if (statusCode === 405 || statusCode === 428) {
            waVersionCache = null;
            this.consecutive405 = (this.consecutive405 || 0) + 1;
          } else {
            this.consecutive405 = 0;
          }

          if (wasConnected && statusCode !== 515 && statusCode !== DisconnectReason.restartRequired) {
            await notifyWorker({
              event: "disconnected",
              session: this.id,
              sessionName: this.name,
              reason: errMessage || "Connection closed",
              statusCode
            });
          }

          // 1. Restart required / 515 (stream restart normal setelah pairing atau update)
          if (statusCode === 515 || statusCode === DisconnectReason.restartRequired) {
            logger.info({ session: this.id }, `[${this.name}] Restart diperlukan, menghubungkan kembali...`);
            this.reconnectTimer = setTimeout(() => this.start(), 1500);
            return;
          }

          // 2. Jika sesi SUDAH TERSIMPAN (User sudah pernah login dan akun tercatat)
          if (isSaved) {
            // Jika WhatsApp melaporkan 401 (logged out)
            if (statusCode === DisconnectReason.loggedOut) {
              this.logoutAttempts = (this.logoutAttempts || 0) + 1;
              // Toleransi 2 kali retry jika ada glitch handshake token
              if (this.logoutAttempts <= 2) {
                logger.warn({ session: this.id, attempt: this.logoutAttempts }, `[${this.name}] Status 401 terdeteksi, mencoba verifikasi ulang (${this.logoutAttempts}/2)...`);
                this.reconnectTimer = setTimeout(() => this.start(), 4000);
                return;
              }

              logger.error({ session: this.id }, `[${this.name}] Sesi WhatsApp telah resmi diputus/dikeluarkan dari HP.`);
              this.currentQr = null;
              this.currentQrBuffer = null;
              this.logoutAttempts = 0;

              // Backup direktori daripada menghapus permanen
              try {
                const bakDir = `${this.dir}_bak_${Date.now()}`;
                fs.renameSync(this.dir, bakDir);
                fs.mkdirSync(this.dir, { recursive: true });
              } catch {}

              await notifyWorker({
                event: "logged_out",
                session: this.id,
                sessionName: this.name,
                reason: "Perangkat WhatsApp telah dikeluarkan dari aplikasi HP"
              });

              this.reconnectTimer = setTimeout(() => this.start(), 3000);
              return;
            }

            // UNTUK SEMUA STATUS LAINNYA (408 Timeout, 428 Connection Closed, 503, ETIMEDOUT, ECONNRESET, dll):
            // JANGAN PERNAH MENGHAPUS SESI! SELALU OTOMATIS RECONNECT!
            this.logoutAttempts = 0;
            const delay = statusCode === 405
              ? Math.min(30000, 4000 * Math.max(1, this.consecutive405))
              : Math.min(25000, 3000 + Math.floor(Math.random() * 2000));
            logger.info({ session: this.id, delay: Math.round(delay/1000) }, `[${this.name}] Koneksi terputus sementara (${statusCode || errMessage}). Memulihkan sesi dalam ${Math.round(delay/1000)} detik...`);
            this.reconnectTimer = setTimeout(() => this.start(), delay);
            return;
          }

          // 3. Kasus belum pernah login, dan waktu scan QR kedaluwarsa (408 / QR refs ended)
          if (errMessage.includes("QR refs attempts ended") || statusCode === 408) {
            logger.info({ session: this.id }, `[${this.name}] QR scan kedaluwarsa. Menyiapkan QR baru...`);
            this.currentQr = null;
            this.currentQrBuffer = null;
            try {
              fs.rmSync(this.dir, { recursive: true, force: true });
              fs.mkdirSync(this.dir, { recursive: true });
            } catch {}
            this.reconnectTimer = setTimeout(() => this.start(), 2000);
            return;
          }

          // 4. Kasus default
          const defaultDelay = statusCode === 405
            ? Math.min(30000, 4000 * Math.max(1, this.consecutive405))
            : 4000;
          this.reconnectTimer = setTimeout(() => this.start(), defaultDelay);
        } else if (connection === "open") {
          this.isConnected = true;
          this.currentQr = null;
          this.currentQrBuffer = null;
          this.connectionStatus = "connected";
          this.logoutAttempts = 0;
          this.consecutive405 = 0;
          this.lastDisconnect = null;
          if (this.waVersion) lastGoodWaVersion = this.waVersion;

          // Aktifkan presence keep-alive otomatis
          this.startKeepAlive();

          const phone = (this.sock.user?.id || "").split(":")[0] || (this.sock.user?.id || "").split("@")[0];
          const lid = (this.sock.user?.lid || "").split(":")[0] || (this.sock.user?.lid || "").split("@")[0];
          this.connectedUser = {
            id: this.sock.user?.id,
            phone,
            lid,
            name: this.sock.user?.name || this.name
          };

          logger.info({ session: this.id, connectedUser: this.connectedUser }, `🎉 [${this.name}] WhatsApp berhasil terhubung & stabil! (+${phone})`);

          await notifyWorker({
            event: "connected",
            session: this.id,
            sessionName: this.name,
            phone,
            lid,
            id: this.sock.user?.id,
            name: this.sock.user?.name || this.name
          });

          // Backup kredensial ke D1 saat koneksi berhasil dibuka
          this.debounceBackupCreds();
        }
      });

      // Menerima pesan masuk dari pengguna WhatsApp untuk sesi ini
      this.sock.ev.on("messages.upsert", async (upsertEvent) => {
        if (myToken !== this.sockToken) return; // abaikan event dari socket lama
        this.lastInboundAt = Date.now();
        this.lastPongAt = Date.now();
        this.missedPings = 0;

        const evType = upsertEvent?.type;
        const msgList = upsertEvent?.messages || [];
        recordUpsert({
          session: this.id,
          step: "event_received",
          type: evType,
          count: msgList.length,
          messages: msgList.map(m => ({
            id: m.key?.id,
            fromMe: m.key?.fromMe,
            remoteJid: m.key?.remoteJid,
            hasMessage: Boolean(m.message),
            msgTypes: m.message ? Object.keys(m.message) : [],
            stubType: m.messageStubType
          }))
        });

        if (evType !== "notify" && evType !== "append") return;

        for (const m of msgList) {
          try {
          const remoteBase = m.key?.remoteJid ? m.key.remoteJid.split("@")[0].split(":")[0] : "";
          const altBase = m.key?.remoteJidAlt ? m.key.remoteJidAlt.split("@")[0].split(":")[0] : "";
          const isSelfChat = Boolean(
            m.key?.remoteJid && (
              m.key.remoteJid === this.sock?.user?.id ||
              (this.connectedUser?.phone && (remoteBase === this.connectedUser.phone || altBase === this.connectedUser.phone)) ||
              (this.connectedUser?.lid && (remoteBase === this.connectedUser.lid || altBase === this.connectedUser.lid))
            )
          );
          if (m.key?.fromMe) {
            if (!isSelfChat) {
              recordUpsert({ session: this.id, step: "skipped_from_me", id: m.key?.id, jid: m.key?.remoteJid });
              continue;
            }
            if (m.key?.id && messageCache.has(m.key.id)) {
              recordUpsert({ session: this.id, step: "skipped_cached_outbound", id: m.key?.id });
              continue;
            }
          }
          const jid = m.key?.remoteJid;
          if (!jid || jid.endsWith("@g.us") || jid.endsWith("@broadcast") || jid.endsWith("@newsletter")) {
            recordUpsert({ session: this.id, step: "skipped_group_or_channel", jid });
            continue;
          }

          // PENTING: Jangan tandai processedMessageIds jika pesan masih terenkripsi (stub2/CIPHERTEXT),
          // karena Baileys akan mengirim ulang pesan yang sudah terdekripsi 1 detik kemudian dengan m.key.id yang SAMA!
          if (!m.message) {
            if (m.messageStubType === 2) {
              this.stub2Count = (this.stub2Count || 0) + 1;
              recordUpsert({ session: this.id, step: "ciphertext_stub_waiting_retry", id: m.key?.id, fromMe: Boolean(m.key?.fromMe), stub2Count: this.stub2Count });
              const now = Date.now();
              if (this.stub2Count >= 6 && (!this.lastAutoRepairAt || (now - this.lastAutoRepairAt) > 600000)) {
                this.lastAutoRepairAt = now;
                this.stub2Count = 0;
                logger.warn({ session: this.id }, `[${this.name}] Terdeteksi 6x gagal dekripsi (stub2) berturut-turut, menjalankan auto-repair sesi Signal...`);
                this.cleanSessionKeys();
                setTimeout(() => this.restart(), 1500);
              }
            }
            continue;
          }

          // Reset counter stub2 begitu ada pesan yang berhasil terdekripsi
          this.stub2Count = 0;
          if (m.key?.id && m.message) saveMessageToCache(m.key.id, m.message);

          // Buka pembungkus pesan (ephemeralMessage / viewOnce / documentWithCaption)
          let rawMsg = m.message;
          while (
            rawMsg?.ephemeralMessage?.message ||
            rawMsg?.viewOnceMessage?.message ||
            rawMsg?.viewOnceMessageV2?.message ||
            rawMsg?.viewOnceMessageV2Extension?.message ||
            rawMsg?.documentWithCaptionMessage?.message
          ) {
            rawMsg =
              rawMsg.ephemeralMessage?.message ||
              rawMsg.viewOnceMessage?.message ||
              rawMsg.viewOnceMessageV2?.message ||
              rawMsg.viewOnceMessageV2Extension?.message ||
              rawMsg.documentWithCaptionMessage?.message;
          }

          // Deteksi Pesanan Katalog WhatsApp (Cart Order atau Product Message, baik pesan langsung maupun balasan produk)
          const contextInfo =
            rawMsg?.extendedTextMessage?.contextInfo ||
            rawMsg?.contextInfo;
          const quotedMsg = contextInfo?.quotedMessage;
          const quotedOrder = quotedMsg?.orderMessage;
          const quotedProd = quotedMsg?.productMessage?.product || quotedMsg?.productMessage;
          const rawProd = rawMsg?.productMessage?.product || rawMsg?.productMessage;
          const rawOrder = rawMsg?.orderMessage;

          let orderData = null;
          if (rawOrder || quotedOrder) {
            const o = rawOrder || quotedOrder;
            const rawTotal = Number(o.totalAmount1000 || 0);
            const amount = rawTotal > 0 ? Math.round(rawTotal / 1000) : (Number(o.amount || o.price || 0) || 0);
            orderData = {
              orderId: o.orderId || "",
              orderTitle: o.orderTitle || "Pesanan Katalog",
              itemCount: o.itemCount || 1,
              amount: amount,
              currency: o.totalCurrencyCode || "IDR",
              note: o.message || rawMsg?.extendedTextMessage?.text || "",
              token: o.token || ""
            };
          } else if (rawProd || quotedProd) {
            const p = rawProd || quotedProd;
            let amount = 0;
            if (p.priceAmount1000) {
              const rawTotal = Number(p.priceAmount1000 || 0);
              amount = rawTotal > 0 ? Math.round(rawTotal / 1000) : 0;
            } else if (p.price) {
              amount = Number(p.price) || 0;
            }
            orderData = {
              orderId: p.productId || "",
              orderTitle: p.title || p.productTitle || "Produk Katalog",
              itemCount: 1,
              amount: amount,
              currency: p.currencyCode || "IDR",
              note: rawMsg?.conversation || rawMsg?.extendedTextMessage?.text || p.description || "",
              token: ""
            };
          } else if (contextInfo?.externalAdReply) {
            const ad = contextInfo.externalAdReply;
            if (ad.title || ad.body) {
              const priceMatch = `${ad.body || ""} ${ad.title || ""}`.match(/rp\s*([0-9.,]+)/i);
              let adAmount = 0;
              if (priceMatch) {
                adAmount = parseInt(priceMatch[1].replace(/\D/g, ""), 10) || 0;
              }
              orderData = {
                orderId: "",
                orderTitle: ad.title || "Produk Katalog",
                itemCount: 1,
                amount: adAmount,
                currency: "IDR",
                note: rawMsg?.conversation || rawMsg?.extendedTextMessage?.text || "",
                token: ""
              };
            }
          }

          const isImageMsg = Boolean(rawMsg?.imageMessage);
          const isDocImage = Boolean(
            rawMsg?.documentMessage &&
            String(rawMsg.documentMessage.mimetype || "").startsWith("image/")
          );
          let imagePayload = null;
          let imageDownloadError = null;

          if ((isImageMsg || isDocImage) && typeof downloadMediaMessage === "function") {
            try {
              const msgToDownload = {
                key: m.key,
                message: rawMsg
              };
              const buffer = await downloadMediaMessage(
                msgToDownload,
                "buffer",
                {},
                {
                  logger,
                  reuploadRequest: this.sock?.updateMediaMessage ? this.sock.updateMediaMessage.bind(this.sock) : undefined
                }
              );
              if (buffer && buffer.length > 0) {
                const mime = (isImageMsg ? rawMsg.imageMessage?.mimetype : rawMsg.documentMessage?.mimetype) || "image/jpeg";
                imagePayload = {
                  base64: buffer.toString("base64"),
                  mimeType: mime
                };
              }
            } catch (err) {
              imageDownloadError = err.message || "Gagal mengunduh gambar";
              logger.warn({ session: this.id, err: err.message }, "Gagal mendownload media gambar WhatsApp");
            }
          }

          if (!imagePayload && (isImageMsg || isDocImage)) {
            imagePayload = {
              failed: true,
              error: imageDownloadError || "Unduh media gambar tidak menghasilkan data"
            };
          }

          let messageText =
            rawMsg?.conversation ||
            rawMsg?.extendedTextMessage?.text ||
            rawMsg?.imageMessage?.caption ||
            rawMsg?.videoMessage?.caption ||
            rawMsg?.documentMessage?.caption ||
            rawMsg?.orderMessage?.message ||
            (orderData ? `[PESANAN_KATALOG] ${orderData.orderTitle} (${orderData.itemCount} item)`.trim() : "") ||
            "";

          if (!messageText.trim() && !orderData && !imagePayload) continue;

          // Deduplikasi hanya dilakukan SETELAH pesan benar-benar terdekripsi dan punya isi
          if (m.key?.id && !markMessageProcessed(m.key.id)) {
            recordUpsert({ session: this.id, step: "skipped_duplicate", id: m.key?.id });
            continue;
          }

          // Resolusi nomor telepon asli vs LID
          let realPhone = "";
          let senderLid = "";

          if (jid.endsWith("@s.whatsapp.net")) {
            realPhone = jid.split("@")[0].split(":")[0];
          } else if (jid.endsWith("@lid")) {
            senderLid = jid.split("@")[0].split(":")[0];
          }

          const altJid = m.key?.remoteJidAlt || m.key?.participantAlt;
          if (altJid) {
            if (altJid.includes("@s.whatsapp.net")) {
              realPhone = altJid.split("@")[0].split(":")[0];
            } else if (altJid.includes("@lid") && !senderLid) {
              senderLid = altJid.split("@")[0].split(":")[0];
            }
          }

          const pnJid = m.key?.senderPn || m.senderPn || m.key?.participantPn || m.participantPn;
          if (pnJid && !realPhone) {
            realPhone = pnJid.split("@")[0].split(":")[0];
          }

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
          logger.info({ session: this.id, from: phone, realPhone, lid: senderLid, jid, text: messageText, isOrder: !!orderData, hasImage: !!imagePayload }, `[${this.name}] Pesan WhatsApp masuk`);

          // Catat pemetaan phone <-> LID untuk pengiriman pesan keluar berikutnya
          if (realPhone && senderLid) {
            phoneToLid.set(realPhone, `${senderLid}@lid`);
            lidToPhone.set(`${senderLid}@lid`, realPhone);
          }

          // PENTING: Untuk membalas pesan masuk, SELALU kirim ke JID asal (m.key.remoteJid)!
          // JANGAN PERNAH mengubah @lid menjadi @s.whatsapp.net saat membalas pesan masuk!
          // Mengubah JID menyebabkan Signal session mismatch pada pesan kedua dan seterusnya sehingga penerima
          // melihat 'Menunggu pesan ini / Waiting for this message' (Baileys Issue #1744 / #1739).
          const targetJid = jid;

          // Simpan creds sebelum proses async untuk mengamankan state ratchet terbaru
          try { await saveCreds(); } catch {}

          // Kirim indikator sedang mengetik (dengan timeout singkat agar tidak pernah macet)
          try {
            await withTimeout(this.sock.sendPresenceUpdate("composing", targetJid), 8000, "Composing");
          } catch {}

          // Teruskan ke Cloudflare Worker AI Bot
          recordUpsert({ session: this.id, step: "calling_worker", from: phone, realPhone, lid: senderLid, jid: targetJid, text: messageText, hasImage: !!imagePayload });
          const workerRes = await notifyWorker({
            event: "message",
            session: this.id,
            sessionName: this.name,
            botPhone: this.connectedUser?.phone,
            from: phone,
            realPhone: realPhone || undefined,
            lid: senderLid || undefined,
            jid,
            targetJid,
            name: pushName,
            text: messageText,
            image: imagePayload || undefined,
            order: orderData || undefined,
            timestamp: m.messageTimestamp
          });
          recordUpsert({ session: this.id, step: "worker_response", hasReply: Boolean(workerRes?.reply), replyLen: workerRes?.reply?.length, hasFile: Boolean(workerRes?.file) });

          // Hentikan indikator mengetik
          try {
            await withTimeout(this.sock.sendPresenceUpdate("paused", targetJid), 6000, "Paused");
          } catch {}

          // Simpan creds kembali jika ada perubahan setelah pemanggilan worker
          try { await saveCreds(); } catch {}

          // Jika worker mengembalikan berkas dokumen fisik:
          if (workerRes?.file) {
            try {
              const fileInfo = workerRes.file;
              let fileBuffer = null;

              if (fileInfo.url) {
                const fileResp = await fetch(fileInfo.url, { signal: AbortSignal.timeout(30000) });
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

                await this.sendMessageSafe(targetJid, {
                  document: fileBuffer,
                  mimetype: mime,
                  fileName: name,
                  caption: caption
                }, 40000);
                try { await saveCreds(); } catch {}
                recordUpsert({ session: this.id, step: "sent_file_to_wa", to: targetJid, file: name });
                logger.info({ session: this.id, to: targetJid, file: name, bytes: fileBuffer.length }, `🎉 [${this.name}] Berkas fisik dokumen berhasil dikirim ke WhatsApp!`);
              } else if (workerRes.reply) {
                const sentMsg = await this.sendMessageSafe(targetJid, { text: workerRes.reply });
                try { await saveCreds(); } catch {}
                recordUpsert({ session: this.id, step: "sent_to_wa", to: targetJid, msgId: sentMsg?.key?.id });
              }
            } catch (fileErr) {
              logger.error({ session: this.id, err: fileErr.message, to: targetJid }, `[${this.name}] Gagal mengirim berkas fisik ke WhatsApp`);
              recordUpsert({ session: this.id, step: "file_send_error", to: targetJid, err: fileErr.message });
              if (workerRes.reply) {
                try {
                  await this.sendMessageSafe(targetJid, { text: workerRes.reply });
                  try { await saveCreds(); } catch {}
                } catch {}
              }
            }
          } else if (workerRes?.reply) {
            try {
              const sentMsg = await this.sendMessageSafe(targetJid, { text: workerRes.reply });
              try { await saveCreds(); } catch {}
              recordUpsert({ session: this.id, step: "sent_to_wa", to: targetJid, msgId: sentMsg?.key?.id });
              logger.info({ session: this.id, to: targetJid }, `[${this.name}] Jawaban AI berhasil dikirim ke WhatsApp`);
            } catch (sendErr) {
              recordUpsert({ session: this.id, step: "send_error", to: targetJid, err: sendErr.message });
              logger.error({ session: this.id, sendErr: sendErr.message, to: targetJid }, `[${this.name}] Gagal mengirim balasan ke WhatsApp`);
            }
          } else {
            recordUpsert({ session: this.id, step: "no_reply_from_worker" });
            logger.warn({ session: this.id, workerRes }, `[${this.name}] Worker tidak mengembalikan reply untuk pesan WhatsApp`);
          }
          } catch (msgErr) {
            logger.error({ session: this.id, err: msgErr?.message || String(msgErr), id: m?.key?.id }, `[${this.name}] Error saat memproses pesan masuk (dilewati dengan aman)`);
            recordUpsert({ session: this.id, step: "msg_process_error", id: m?.key?.id, err: msgErr?.message || String(msgErr) });
          }
        }
      });

    } catch (err) {
      logger.error({ session: this.id, err: err.message }, `[${this.name}] Gagal menghubungkan Baileys`);
      this.lastDisconnect = { statusCode: null, message: err.message, at: new Date().toISOString() };
      this.reconnectTimer = setTimeout(() => this.start(), 7000);
    }
  }

  /**
   * Bersihkan file session dan sender-key yang korup tanpa menghapus login (creds.json tetap aman!)
   * Ini menyelesaikan masalah 'Menunggu pesan ini' jika sebelumnya terjadi session mismatch/collision.
   */
  cleanSessionKeys() {
    try {
      if (!fs.existsSync(this.dir)) return { ok: false, count: 0 };
      const files = fs.readdirSync(this.dir);
      let deletedCount = 0;
      for (const file of files) {
        if (file === "creds.json") continue;
        if (
          file.startsWith("session-") ||
          file.startsWith("sender-key-") ||
          file.startsWith("app-state-sync-key-")
        ) {
          try {
            fs.unlinkSync(path.join(this.dir, file));
            deletedCount++;
          } catch {}
        }
      }
      logger.info({ session: this.id, deletedCount }, `[${this.name}] 🧹 Pembersihan session keys selesai (${deletedCount} file dibersihkan, creds.json tetap utuh)`);
      return { ok: true, count: deletedCount };
    } catch (err) {
      logger.error({ session: this.id, err: err.message }, `[${this.name}] Gagal membersihkan session keys`);
      return { ok: false, error: err.message };
    }
  }

  async logout() {
    this.stopKeepAlive();
    await notifyWorker({
      event: "logged_out",
      session: this.id,
      sessionName: this.name,
      reason: "Sesi WhatsApp di-reset manual untuk pembaruan enkripsi"
    }).catch(() => {});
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
    this.stopKeepAlive();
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
 * Health check & Ping Keep-Alive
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
    status: def?.connectionStatus || "disconnected",
    connected: def?.isConnected || false,
    phone: def?.connectedUser?.phone || null,
    hasQr: list.some(s => s.hasQr)
  });
});

/**
 * Dedicated Keep-Alive Ping Endpoint
 */
app.get("/ping", (req, res) => {
  const now = Date.now();
  // Trigger presence pada sesi aktif & otomatis pulihkan sesi yang macet terputus
  for (const s of sessions.values()) {
    if (s.isConnected && s.sock) {
      const wsState = s.getWsReadyState();
      if (wsState !== null && wsState !== 1) {
        logger.warn({ session: s.id, wsState }, `[${s.name}] /ping mendeteksi WebSocket mati (state=${wsState}), memulihkan...`);
        s.stopKeepAlive();
        s.isConnected = false;
        s.connectionStatus = "reconnecting";
        s.start();
      } else {
        withTimeout(s.sock.sendPresenceUpdate("available"), 8000, "Ping Presence").catch(() => {});
      }
    } else if (s.hasSavedSession() && !s.isConnected && !s.reconnectTimer && (now - (s.lastStartAt || 0)) > 60000) {
      logger.warn({ session: s.id }, `[${s.name}] /ping mendeteksi sesi tersimpan terhenti >60 detik, memulihkan otomatis...`);
      s.start();
    }
  }
  res.json({
    ok: true,
    timestamp: now,
    uptime: Math.round(process.uptime()),
    activeSessions: Array.from(sessions.values()).filter(s => s.isConnected).map(s => s.id),
    health: Array.from(sessions.values()).map(s => ({
      id: s.id,
      status: s.connectionStatus,
      connected: s.isConnected,
      wsReadyState: s.getWsReadyState(),
      missedPings: s.missedPings || 0,
      lastPongAgoSec: s.lastPongAt ? Math.round((now - s.lastPongAt) / 1000) : null
    }))
  });
});

/**
 * Cek status detail WhatsApp (Semua sesi atau sesi spesifik ?session=bot2)
 */
app.get("/status", requireSecret, (req, res) => {
  const now = Date.now();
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
      hasQr: Boolean(s.currentQr),
      hasSavedSession: s.hasSavedSession(),
      waVersion: s.waVersion ? s.waVersion.join(".") : null,
      waVersionSource: s.waVersionSource || null,
      wsReadyState: s.getWsReadyState(),
      lastPongAgoSec: s.lastPongAt ? Math.round((now - s.lastPongAt) / 1000) : null,
      missedPings: s.missedPings || 0,
      lastDisconnect: s.lastDisconnect
    });
  }

  const list = Array.from(sessions.values()).map(s => ({
    id: s.id,
    name: s.name,
    status: s.connectionStatus,
    connected: s.isConnected,
    user: s.connectedUser,
    hasQr: Boolean(s.currentQr),
    hasSavedSession: s.hasSavedSession(),
    waVersion: s.waVersion ? s.waVersion.join(".") : null,
    waVersionSource: s.waVersionSource || null,
    wsReadyState: s.getWsReadyState(),
    lastPongAgoSec: s.lastPongAt ? Math.round((now - s.lastPongAt) / 1000) : null,
    missedPings: s.missedPings || 0,
    lastDisconnect: s.lastDisconnect
  }));

  const def = sessions.get("default");
  res.json({
    ok: true,
    sessions: list,
    status: def?.connectionStatus || "disconnected",
    connected: def?.isConnected || false,
    user: def?.connectedUser || null,
    hasQr: list.some(s => s.hasQr)
  });
});

/**
 * Ambil gambar QR code langsung (format PNG)
 */
app.get("/qr.png", requireSecret, async (req, res) => {
  let sess = null;
  const reqSess = req.query.session;
  if (reqSess && sessions.has(reqSess)) {
    sess = sessions.get(reqSess);
  } else {
    const all = Array.from(sessions.values());
    sess = all.find(s => !s.isConnected && s.currentQrBuffer) ||
           all.find(s => !s.isConnected) ||
           sessions.get("default");
  }

  if (sess.isConnected) {
    return res.status(400).send(`${sess.name} sudah terhubung (+${sess.connectedUser?.phone}). Tidak memerlukan scan QR.`);
  }

  // Pastikan sesi benar-benar berjalan; jika macet >25 detik tanpa QR, mulai ulang bersih
  const stuckMs = Date.now() - (sess.lastStartAt || 0);
  if (!sess.currentQr && !sess.currentQrBuffer) {
    if (!sess.sock || sess.connectionStatus === "disconnected" || sess.connectionStatus === "initializing") {
      sess.start();
    } else if (stuckMs > 25000 && !sess.hasSavedSession()) {
      logger.warn({ session: sess.id, stuckMs }, `[${sess.name}] Tidak ada QR >25 detik, memulai ulang sesi...`);
      sess.start();
    }
    // Tunggu hingga ~6 detik agar QR sempat muncul (aman di bawah batas timeout Worker 16 detik)
    for (let i = 0; i < 12 && !sess.currentQr && !sess.isConnected; i++) {
      await new Promise(r => setTimeout(r, 500));
    }
    if (sess.isConnected) {
      return res.status(400).send(`${sess.name} sudah terhubung (+${sess.connectedUser?.phone}). Tidak memerlukan scan QR.`);
    }
  }

  if (!sess.currentQrBuffer && sess.currentQr) {
    sess.currentQrBuffer = await qrcode.toBuffer(sess.currentQr, { type: "png", margin: 2, width: 380 });
  }

  if (!sess.currentQrBuffer) {
    const ld = sess.lastDisconnect;
    const verInfo = sess.waVersion ? `\nVersi protokol: ${sess.waVersion.join(".")} (${sess.waVersionSource || "auto"})` : "";
    const detail = ld ? `\nPenyebab terakhir: ${ld.message || "tidak diketahui"}${ld.statusCode ? ` (kode ${ld.statusCode})` : ""}` : "";
    const savedHint = sess.hasSavedSession()
      ? "\nSesi lama masih tersimpan di HP & sedang dipulihkan. Jika sebelumnya sudah terhubung, tunggu 5-10 detik lalu klik Refresh Status — atau klik Reset Sesi jika ingin scan QR baru."
      : "";
    return res.status(404).send(`QR Code untuk ${sess.name} sedang dibuat (status: ${sess.connectionStatus}). Klik tombol Coba Lagi dalam beberapa detik.${verInfo}${detail}${savedHint}`);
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
 * Baca baris log terakhir untuk diagnostik gateway
 */
app.get("/logs", requireSecret, (req, res) => {
  try {
    const possiblePaths = [
      path.join(process.env.HOME || "/data/data/com.termux/files/home", "wa-gateway", "gateway.log"),
      path.join(__dirname, "gateway.log"),
      path.join(process.cwd(), "gateway.log")
    ];
    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        const content = fs.readFileSync(p, "utf8");
        const lines = content.trim().split("\n").slice(-80).join("\n");
        return res.type("text/plain").send(lines);
      }
    }
    res.type("text/plain").send("Log file gateway.log belum tersedia.");
  } catch (err) {
    res.status(500).type("text/plain").send("Error: " + err.message);
  }
});

/**
 * Diagnostik lengkap event WhatsApp & riwayat upsert
 */
app.get("/diag", requireSecret, (req, res) => {
  const now = Date.now();
  res.json({
    ok: true,
    pid: process.pid,
    uptime: Math.round(process.uptime()),
    sessions: Array.from(sessions.values()).map(s => ({
      id: s.id,
      name: s.name,
      connected: s.isConnected,
      user: s.connectedUser,
      status: s.connectionStatus,
      hasQr: Boolean(s.currentQr),
      hasSavedSession: s.hasSavedSession(),
      waVersion: s.waVersion ? s.waVersion.join(".") : null,
      waVersionSource: s.waVersionSource || null,
      wsReadyState: s.getWsReadyState(),
      missedPings: s.missedPings || 0,
      lastPongAgoSec: s.lastPongAt ? Math.round((now - s.lastPongAt) / 1000) : null,
      lastInboundAgoSec: s.lastInboundAt ? Math.round((now - s.lastInboundAt) / 1000) : null,
      lastDisconnect: s.lastDisconnect
    })),
    recentEvents: recentUpsertEvents.slice(-25)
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

  const { to, text, jid: explicitJid } = req.body;
  if ((!to && !explicitJid) || !text) {
    return res.status(400).json({ ok: false, error: "Parameter 'to' atau 'jid', dan 'text' wajib diisi" });
  }

  let targetJid = explicitJid;
  if (!targetJid) {
    let cleanTo = String(to).replace(/\D/g, "");
    if (cleanTo.startsWith("0")) cleanTo = "62" + cleanTo.slice(1);
    if (phoneToLid.has(cleanTo)) {
      targetJid = phoneToLid.get(cleanTo);
    } else {
      targetJid = cleanTo + "@s.whatsapp.net";
    }
  }

  try {
    const result = await sess.sock.sendMessage(targetJid, { text: String(text) });
    if (result?.key?.id && result.message) saveMessageToCache(result.key.id, result.message);
    res.json({ ok: true, session: sess.id, messageId: result.key.id, to: targetJid });
  } catch (err) {
    logger.error({ session: sess.id, err: err.message, targetJid }, "Gagal mengirim pesan via API /send");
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

  const { to, url, base64, fileName, mimeType, caption, jid: explicitJid } = req.body;
  if ((!to && !explicitJid) || (!url && !base64)) {
    return res.status(400).json({ ok: false, error: "Parameter 'to' atau 'jid', dan salah satu dari 'url' atau 'base64' wajib diisi" });
  }

  let targetJid = explicitJid;
  if (!targetJid) {
    let cleanTo = String(to).replace(/\D/g, "");
    if (cleanTo.startsWith("0")) cleanTo = "62" + cleanTo.slice(1);
    if (phoneToLid.has(cleanTo)) {
      targetJid = phoneToLid.get(cleanTo);
    } else {
      targetJid = cleanTo + "@s.whatsapp.net";
    }
  }

  try {
    let buf = null;
    if (url) {
      const resp = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        }
      });
      if (!resp.ok) throw new Error("Gagal mengunduh file dari URL: " + resp.statusText);
      buf = Buffer.from(await resp.arrayBuffer());
    } else {
      buf = Buffer.from(base64, "base64");
    }

    const result = await sess.sock.sendMessage(targetJid, {
      document: buf,
      mimetype: mimeType || "application/octet-stream",
      fileName: fileName || "dokumen",
      caption: caption || ""
    });
    if (result?.key?.id && result.message) saveMessageToCache(result.key.id, result.message);
    res.json({ ok: true, session: sess.id, messageId: result.key.id, to: targetJid });
  } catch (err) {
    logger.error({ session: sess.id, err: err.message, targetJid }, "Gagal mengirim file via API /send-file");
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
 * Perbaiki sesi enkripsi WhatsApp (Hapus session/sender-keys korup tanpa scan QR ulang!)
 */
app.post("/repair", requireSecret, async (req, res) => {
  const sess = getSession(req);
  logger.info({ session: sess.id }, `[${sess.name}] Permintaan perbaikan sesi enkripsi diterima`);
  const result = sess.cleanSessionKeys();
  await sess.restart();
  res.json({
    ok: true,
    session: sess.id,
    name: sess.name,
    message: `Sesi enkripsi ${sess.name} berhasil diperbaiki (${result.count || 0} session keys disegarkan). Akun tetap terhubung tanpa scan QR ulang!`,
    cleanedFiles: result.count || 0
  });
});

/**
 * Putuskan koneksi / Logout sesi WhatsApp tertentu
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
  logger.info(`🚀 WhatsApp Gateway (Multi-Session Anti-Logout & Anti-Zombie) berjalan di port ${PORT}`);
  for (const s of sessions.values()) {
    s.start();
  }

  // Global Watchdog setiap 60 detik: tangkap sesi macet/zombie & jaga ukuran file log tetap ramping
  setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) {
      try {
        if (s.isConnected) {
          const wsState = s.getWsReadyState();
          const pongStaleMs = s.lastPongAt ? (now - s.lastPongAt) : 0;
          if ((wsState !== null && wsState !== 1) || pongStaleMs > 180000) {
            logger.warn({ session: s.id, wsState, pongStaleSec: Math.round(pongStaleMs / 1000) }, `🚨 [${s.name}] Watchdog mendeteksi koneksi zombie/idle macet, memulihkan otomatis...`);
            s.stopKeepAlive();
            s.isConnected = false;
            s.connectionStatus = "reconnecting";
            s.lastDisconnect = { statusCode: 408, message: "Watchdog zombie recovery", at: new Date().toISOString() };
            s.start();
          }
        } else if (s.hasSavedSession() && !s.reconnectTimer && (now - (s.lastStartAt || 0)) > 75000) {
          logger.warn({ session: s.id }, `🚨 [${s.name}] Watchdog mendeteksi sesi tersimpan tidak aktif >75 detik, menyambungkan ulang...`);
          s.start();
        }
      } catch (wErr) {
        logger.debug({ session: s.id, err: wErr.message }, "Watchdog tick warning");
      }
    }

    // Potong otomatis gateway.log jika melebihi 2 MB agar penyimpanan HP tidak penuh
    try {
      const logPath = path.join(__dirname, "gateway.log");
      if (fs.existsSync(logPath)) {
        const stat = fs.statSync(logPath);
        if (stat.size > 2 * 1024 * 1024) {
          const buf = fs.readFileSync(logPath);
          fs.writeFileSync(logPath, buf.slice(-256 * 1024));
        }
      }
    } catch {}
  }, 60000);
});
