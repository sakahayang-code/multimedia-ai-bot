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
const os = require("os");
const net = require("net");
const crypto = require("crypto");
const http = require("http");
const https = require("https");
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

// Helper normalisasi base ID (hapus @s.whatsapp.net / @lid dan :device) agar perbandingan JID/LID selalu akurat
function extractJidBase(jid) {
  if (!jid) return "";
  return String(jid).split("@")[0].split(":")[0].trim();
}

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

// Daftar ID pesan keluar yang BENAR-BENAR dikirim oleh bot ini (terpisah dari messageCache inbound!)
// Mencegah pesan self-chat pengguna sendiri salah terdeteksi sebagai echo balasan bot.
const botOutboundIds = new Set();
function markBotOutbound(keyId) {
  if (!keyId) return;
  botOutboundIds.add(keyId);
  if (botOutboundIds.size > 3000) {
    const oldest = botOutboundIds.values().next().value;
    botOutboundIds.delete(oldest);
  }
}

// In-memory mapping JID Phone <-> LID untuk resolusi routing pesan keluar yang konsisten (mencegah session mismatch)
const phoneToLid = new Map();
const lidToPhone = new Map();

// Cache nama grup WhatsApp (TTL 6 jam, diisi pasif dari event Baileys + cooldown IQ 15 detik agar anti rate-limit WA)
const groupMetaCache = new Map();
const groupMetaInFlight = new Map();
const GROUP_META_TTL_MS = 6 * 60 * 60 * 1000;
const GROUP_META_IQ_COOLDOWN_MS = 15000;
let lastGroupMetaIqAt = 0;

function cacheGroupName(groupJid, subject) {
  if (!groupJid || !String(groupJid).endsWith("@g.us")) return;
  const cleanSubject = String(subject || "").trim();
  if (!cleanSubject) return;
  groupMetaCache.set(groupJid, { subject: cleanSubject, fetchedAt: Date.now() });
  if (groupMetaCache.size > 600) {
    const first = groupMetaCache.keys().next().value;
    groupMetaCache.delete(first);
  }
}

async function resolveGroupName(sock, groupJid) {
  if (!groupJid) return "Grup WhatsApp";
  const cached = groupMetaCache.get(groupJid);
  if (cached && (Date.now() - cached.fetchedAt) < GROUP_META_TTL_MS) {
    return cached.subject;
  }
  if (groupMetaInFlight.has(groupJid)) {
    return groupMetaInFlight.get(groupJid);
  }
  // Cegah banjir IQ groupMetadata yang bisa memicu disconnect 428/503 dari server WhatsApp
  if ((Date.now() - lastGroupMetaIqAt) < GROUP_META_IQ_COOLDOWN_MS) {
    return cached?.subject || extractJidBase(groupJid) || "Grup WhatsApp";
  }
  const lookupPromise = (async () => {
    try {
      if (sock && typeof sock.groupMetadata === "function") {
        lastGroupMetaIqAt = Date.now();
        const meta = await withTimeout(sock.groupMetadata(groupJid), 4500, "groupMetadata");
        const subject = (meta?.subject || "").trim() || extractJidBase(groupJid);
        cacheGroupName(groupJid, subject);
        return subject;
      }
    } catch {}
    return cached?.subject || extractJidBase(groupJid) || "Grup WhatsApp";
  })().finally(() => {
    groupMetaInFlight.delete(groupJid);
  });
  groupMetaInFlight.set(groupJid, lookupPromise);
  return lookupPromise;
}

// Antrean terbatas untuk penerusan AI Radar agar grup sangat ramai tidak pernah membebani Termux/Worker
const MAX_CONCURRENT_RADAR = 2;
const MAX_RADAR_QUEUE = 15;
let radarInFlight = 0;
const radarQueue = [];

function enqueueRadarTask(taskFn) {
  if (radarQueue.length >= MAX_RADAR_QUEUE) {
    radarQueue.shift(); // buang item terlama saat banjir spam grup
  }
  radarQueue.push(taskFn);
  drainRadarQueue();
}

function drainRadarQueue() {
  while (radarInFlight < MAX_CONCURRENT_RADAR && radarQueue.length > 0) {
    const fn = radarQueue.shift();
    radarInFlight++;
    Promise.resolve()
      .then(fn)
      .catch((err) => {
        logger.debug({ err: err?.message }, "Radar queued task warning");
      })
      .finally(() => {
        radarInFlight = Math.max(0, radarInFlight - 1);
        drainRadarQueue();
      });
  }
}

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
 * Notifikasi event ke Cloudflare Worker Webhook (dengan retry cerdas pada gangguan jaringan seluler)
 */
async function notifyWorker(eventData) {
  if (!WORKER_WEBHOOK_URL) return { ok: false, _workerError: "WORKER_WEBHOOK_URL tidak dikonfigurasi" };
  const isPrivateMsg = eventData?.event === "message";
  const maxAttempts = isPrivateMsg ? 2 : 1;
  const timeoutMs = isPrivateMsg ? 38000 : 20000;
  let lastErrMsg = "Worker tidak merespons";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const attemptStart = Date.now();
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
        const parsed = await res.json().catch(() => ({}));
        return parsed || {};
      }
      const errBody = await res.text().catch(() => "");
      lastErrMsg = `HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 100)}` : ""}`;
      logger.warn({ status: res.status, event: eventData.event, session: eventData.session, attempt }, "Worker webhook returned non-200 status");
      if (res.status < 500) break;
    } catch (err) {
      lastErrMsg = err?.name === "TimeoutError" || err?.name === "AbortError"
        ? `Timeout menghubungi Worker (${Math.round(timeoutMs / 1000)}d)`
        : (err?.message || "Gagal koneksi jaringan ke Worker");
      logger.error({ err: lastErrMsg, event: eventData.event, session: eventData.session, attempt }, "Gagal menghubungi Worker Webhook");
    }
    const elapsed = Date.now() - attemptStart;
    // Hanya retry jika gagal cepat (< 14 detik, mis. glitch TCP/502). Jangan kirim ulang jika sudah timeout penuh!
    if (attempt < maxAttempts && elapsed < 14000) {
      await new Promise(r => setTimeout(r, 1500));
    } else {
      break;
    }
  }
  return { ok: false, _workerError: lastErrMsg };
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
        if (sent?.key?.id) {
          markBotOutbound(sent.key.id);
          if (sent.message) saveMessageToCache(sent.key.id, sent.message);
        }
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

      // Isi cache nama grup secara pasif (0 biaya IQ ke server WhatsApp) agar Radar tidak memicu rate-limit
      this.sock.ev.on("groups.update", (updates) => {
        if (myToken !== this.sockToken || !Array.isArray(updates)) return;
        for (const g of updates) {
          if (g?.id && g?.subject) cacheGroupName(g.id, g.subject);
        }
      });
      this.sock.ev.on("groups.upsert", (groups) => {
        if (myToken !== this.sockToken || !Array.isArray(groups)) return;
        for (const g of groups) {
          if (g?.id && g?.subject) cacheGroupName(g.id, g.subject);
        }
      });
      this.sock.ev.on("chats.upsert", (chats) => {
        if (myToken !== this.sockToken || !Array.isArray(chats)) return;
        for (const c of chats) {
          if (c?.id && c?.name && String(c.id).endsWith("@g.us")) cacheGroupName(c.id, c.name);
        }
      });
      this.sock.ev.on("messaging-history.set", (hist) => {
        if (myToken !== this.sockToken || !hist) return;
        for (const c of (hist.chats || [])) {
          if (c?.id && c?.name && String(c.id).endsWith("@g.us")) cacheGroupName(c.id, c.name);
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

          const rawUserId = this.sock.user?.id || state.creds?.me?.id || "";
          const rawUserLid = this.sock.user?.lid || state.creds?.me?.lid || "";
          const phone = extractJidBase(rawUserId);
          let lid = extractJidBase(rawUserLid);
          if (!lid && phone && this.sock.signalRepository?.lidMapping?.getLIDForPN) {
            try {
              const mappedLid = await withTimeout(
                this.sock.signalRepository.lidMapping.getLIDForPN(`${phone}@s.whatsapp.net`),
                3000,
                "getLIDForPN"
              );
              if (mappedLid) lid = extractJidBase(mappedLid);
            } catch {}
          }
          this.connectedUser = {
            id: rawUserId || undefined,
            phone,
            lid,
            name: this.sock.user?.name || state.creds?.me?.name || this.name
          };

          logger.info({ session: this.id, connectedUser: this.connectedUser }, `🎉 [${this.name}] WhatsApp berhasil terhubung & stabil! (+${phone})`);

          await notifyWorker({
            event: "connected",
            session: this.id,
            sessionName: this.name,
            phone,
            lid,
            id: rawUserId,
            name: this.connectedUser.name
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
          const remoteBase = extractJidBase(m.key?.remoteJid);
          const altBase = extractJidBase(m.key?.remoteJidAlt);
          const selfIds = new Set(
            [
              extractJidBase(this.connectedUser?.phone),
              extractJidBase(this.connectedUser?.lid),
              extractJidBase(this.sock?.user?.id),
              extractJidBase(this.sock?.user?.lid),
              extractJidBase(state.creds?.me?.id),
              extractJidBase(state.creds?.me?.lid)
            ].filter(Boolean)
          );
          const isSelfChat = Boolean(
            m.key?.remoteJid && (
              m.key.remoteJid === this.sock?.user?.id ||
              (remoteBase && selfIds.has(remoteBase)) ||
              (altBase && selfIds.has(altBase))
            )
          );
          if (m.key?.fromMe) {
            if (!isSelfChat) {
              recordUpsert({ session: this.id, step: "skipped_from_me", id: m.key?.id, jid: m.key?.remoteJid });
              continue;
            }
            if (m.key?.id && botOutboundIds.has(m.key.id)) {
              recordUpsert({ session: this.id, step: "skipped_cached_outbound", id: m.key?.id });
              continue;
            }
          }
          const jid = m.key?.remoteJid;
          if (!jid || jid.endsWith("@broadcast")) {
            recordUpsert({ session: this.id, step: "skipped_broadcast", jid });
            continue;
          }

          // Mode Pantau Pasif (AI Radar) untuk Grup WhatsApp (@g.us) & Saluran (@newsletter):
          // HANYA membaca pesan real-time baru & meneruskan secara non-blocking ke Worker -> Telegram Admin.
          // TIDAK PERNAH membalas di grup/saluran dan TIDAK PERNAH memblokir pesan chat pribadi!
          if (jid.endsWith("@g.us") || jid.endsWith("@newsletter")) {
            if (!m.message) continue;
            // Lewati history lama (append / pesan lebih dari 5 menit lalu) agar reconnect tidak banjir notifikasi lama
            const msgTsSec = Number(m.messageTimestamp?.low ?? m.messageTimestamp ?? 0);
            const nowSec = Math.floor(Date.now() / 1000);
            if (evType === "append" && msgTsSec > 0 && (nowSec - msgTsSec) > 300) {
              continue;
            }
            if (msgTsSec > 0 && (nowSec - msgTsSec) > 600) {
              continue;
            }

            let gRaw = m.message;
            while (
              gRaw?.ephemeralMessage?.message ||
              gRaw?.viewOnceMessage?.message ||
              gRaw?.viewOnceMessageV2?.message ||
              gRaw?.viewOnceMessageV2Extension?.message ||
              gRaw?.documentWithCaptionMessage?.message ||
              gRaw?.editedMessage?.message?.protocolMessage?.editedMessage
            ) {
              gRaw =
                gRaw.ephemeralMessage?.message ||
                gRaw.viewOnceMessage?.message ||
                gRaw.viewOnceMessageV2?.message ||
                gRaw.viewOnceMessageV2Extension?.message ||
                gRaw.documentWithCaptionMessage?.message ||
                gRaw.editedMessage?.message?.protocolMessage?.editedMessage;
            }
            const gDocName = gRaw?.documentMessage?.fileName || "";
            const gPollName = gRaw?.pollCreationMessage?.name || gRaw?.pollCreationMessageV3?.name || "";
            const gText =
              gRaw?.conversation ||
              gRaw?.extendedTextMessage?.text ||
              gRaw?.imageMessage?.caption ||
              gRaw?.videoMessage?.caption ||
              gRaw?.documentMessage?.caption ||
              gRaw?.buttonsMessage?.contentText ||
              gRaw?.templateMessage?.hydratedTemplate?.hydratedContentText ||
              gRaw?.interactiveMessage?.body?.text ||
              gRaw?.listMessage?.description ||
              (gPollName ? `[Polling: ${gPollName}]` : "") ||
              (gDocName ? `[Dokumen: ${gDocName}]` : "") ||
              "";
            const gIsImage = Boolean(gRaw?.imageMessage);
            const gMediaType = gIsImage ? "image" : (gRaw?.documentMessage ? "document" : (gRaw?.videoMessage ? "video" : (gRaw?.audioMessage ? "audio" : "text")));

            // Abaikan stiker/reaksi kosong tanpa teks & tanpa gambar/dokumen
            if (!gText.trim() && !gIsImage && !gDocName) continue;
            if (m.key?.id && !markMessageProcessed(m.key.id)) continue;

            const sourceType = jid.endsWith("@g.us") ? "group" : "channel";
            const participantJid = m.key?.participant || m.participant || "";
            const partAlt = m.key?.participantAlt || "";
            let senderPhone = "";
            if (partAlt.includes("@s.whatsapp.net")) senderPhone = partAlt.split("@")[0].split(":")[0];
            else if (participantJid.includes("@s.whatsapp.net")) senderPhone = participantJid.split("@")[0].split(":")[0];
            else if (participantJid) senderPhone = participantJid.split("@")[0].split(":")[0];

            const senderName = m.pushName || senderPhone || (sourceType === "channel" ? "Admin Saluran" : "Anggota Grup");
            const sockRef = this.sock;
            const sessId = this.id;
            const sessName = this.name;
            const msgKey = m.key;
            const msgTs = m.messageTimestamp;

            // Jalankan lewat antrean terbatas non-blocking agar grup ramai tidak membebani Termux/Worker
            enqueueRadarTask(async () => {
              const chatName = sourceType === "group"
                ? await resolveGroupName(sockRef, jid)
                : (m.pushName || extractJidBase(jid) || "Saluran WhatsApp");

              let radarImage = null;
              if (gIsImage && typeof downloadMediaMessage === "function") {
                const fileLen = Number(gRaw.imageMessage?.fileLength || 0);
                if (!fileLen || fileLen <= 2.5 * 1024 * 1024) {
                  try {
                    const buf = await withTimeout(
                      downloadMediaMessage(
                        { key: msgKey, message: gRaw },
                        "buffer",
                        {},
                        {
                          logger,
                          reuploadRequest: sockRef?.updateMediaMessage ? sockRef.updateMediaMessage.bind(sockRef) : undefined
                        }
                      ),
                      10000,
                      "RadarImageDownload"
                    );
                    if (buf && buf.length > 0 && buf.length <= 2.5 * 1024 * 1024) {
                      radarImage = {
                        base64: buf.toString("base64"),
                        mimeType: gRaw.imageMessage?.mimetype || "image/jpeg"
                      };
                    }
                  } catch {}
                }
              }

              recordUpsert({ session: sessId, step: "radar_forwarded", sourceType, jid, chatName, sender: senderName, txt: gText.slice(0, 60) });
              await notifyWorker({
                event: "radar_message",
                session: sessId,
                sessionName: sessName,
                sourceType,
                jid,
                chatName,
                senderJid: participantJid || undefined,
                senderPhone: senderPhone || undefined,
                senderName,
                text: gText,
                mediaType: gMediaType,
                docName: gDocName || undefined,
                image: radarImage || undefined,
                timestamp: msgTs
              });
            });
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
              const buffer = await withTimeout(
                downloadMediaMessage(
                  msgToDownload,
                  "buffer",
                  {},
                  {
                    logger,
                    reuploadRequest: this.sock?.updateMediaMessage ? this.sock.updateMediaMessage.bind(this.sock) : undefined
                  }
                ),
                15000,
                "PrivateImageDownload"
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
              const mappedPn = await withTimeout(
                this.sock.signalRepository.lidMapping.getPNForLID(jid),
                3000,
                "getPNForLID"
              );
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

          // Kirim indikator sedang mengetik secara non-blocking agar tidak pernah menambah jeda 8 detik
          withTimeout(this.sock.sendPresenceUpdate("composing", targetJid), 3000, "Composing").catch(() => {});

          // Teruskan ke Cloudflare Worker AI Bot
          recordUpsert({ session: this.id, step: "calling_worker", from: phone, realPhone, lid: senderLid, jid: targetJid, text: messageText, hasImage: !!imagePayload });
          const workerRes = await notifyWorker({
            event: "message",
            session: this.id,
            sessionName: this.name,
            sourceType: "private",
            fromMe: Boolean(m.key?.fromMe),
            botPhone: this.connectedUser?.phone,
            from: phone,
            realPhone: realPhone || undefined,
            lid: senderLid || undefined,
            jid,
            targetJid,
            name: pushName,
            text: messageText,
            docName: rawMsg?.documentMessage?.fileName || undefined,
            image: imagePayload || undefined,
            order: orderData || undefined,
            timestamp: m.messageTimestamp
          });
          recordUpsert({
            session: this.id,
            step: workerRes?._workerError ? "worker_error" : "worker_response",
            hasReply: Boolean(workerRes?.reply),
            replyLen: workerRes?.reply?.length,
            hasFile: Boolean(workerRes?.file),
            err: workerRes?._workerError || undefined
          });

          // Hentikan indikator mengetik secara non-blocking
          withTimeout(this.sock.sendPresenceUpdate("paused", targetJid), 3000, "Paused").catch(() => {});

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
          } else if (workerRes?._workerError) {
            logger.error({ session: this.id, err: workerRes._workerError }, `[${this.name}] Gagal memperoleh balasan dari Worker`);
            // Jika pengguna secara eksplisit memanggil bot/AI, beri tahu kendala jaringan agar tidak diam tanpa respon
            if (/^(?:\/|!)?(?:tanya\s*ai|menu|help|kuota|cek\s*kuota|topup|beli\s*kuota|katalog)\b/i.test(messageText.trim())) {
              try {
                await this.sendMessageSafe(targetJid, {
                  text: `⚠️ Maaf, koneksi ke server AI sedang terganggu sementara (${workerRes._workerError}). Silakan kirim ulang pesan Anda beberapa detik lagi.`
                });
              } catch {}
            }
          } else {
            recordUpsert({ session: this.id, step: "no_reply_from_worker" });
            logger.info({ session: this.id, text: messageText.slice(0, 40) }, `[${this.name}] Pesan tidak memicu balasan otomatis (mode kata kunci / non-trigger)`);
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
app.use(express.json({ limit: "15mb" }));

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
    const result = await sess.sendMessageSafe(targetJid, { text: String(text) }, 25000);
    if (result?.key?.id && result.message) saveMessageToCache(result.key.id, result.message);
    res.json({ ok: true, session: sess.id, messageId: result?.key?.id, to: targetJid });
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
        },
        signal: AbortSignal.timeout(30000)
      });
      if (!resp.ok) throw new Error("Gagal mengunduh file dari URL: " + resp.statusText);
      buf = Buffer.from(await resp.arrayBuffer());
    } else {
      buf = Buffer.from(base64, "base64");
    }

    const result = await sess.sendMessageSafe(targetJid, {
      document: buf,
      mimetype: mimeType || "application/octet-stream",
      fileName: fileName || "dokumen",
      caption: caption || ""
    }, 35000);
    res.json({ ok: true, session: sess.id, messageId: result?.key?.id, to: targetJid });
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

// ==========================================
// UNIVERSAL WI-FI MODEM MONITOR & OPTIMIZER
// Mendukung semua merek: ZTE (F670L/F609/F660), Huawei ONT & 4G Orbit,
// FiberHome, MikroTik, OpenWrt, TP-Link, Tenda, dan modem generik lainnya.
// ==========================================

function isAllowedModemHost(rawHost) {
  let h = String(rawHost || "").trim().toLowerCase();
  if (!h) return false;
  h = h.replace(/^https?:\/\//, "").split("/")[0].split(":")[0];
  if (!h || h === "localhost" || h.startsWith("127.") || h.startsWith("169.254.")) return false;
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c, d] = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])];
    if ([a, b, c, d].some(n => n < 0 || n > 255)) return false;
    if (a === 192 && b === 168) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    return false;
  }
  const allowedDomains = ["tplinkwifi.net", "tplinklogin.net", "tendawifi.com", "miwifi.com", "router.asus.com", "routerlogin.net", "myrouter.local"];
  if (allowedDomains.includes(h) || h.endsWith(".local") || h.endsWith(".lan")) return true;
  return false;
}

function getLocalNetworkInfo() {
  const ifaces = os.networkInterfaces();
  let wifiIp = null;
  let wifiIface = null;
  let guessedGateway = null;
  let cellularOnly = false;
  const allPrivate = [];

  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of (addrs || [])) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      const ip = addr.address;
      const isPrivate = ip.startsWith("192.168.") || ip.startsWith("10.") || /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip);
      if (isPrivate) allPrivate.push({ iface: name, ip });
      if (/^(wlan|wifi|wl|en|eth|ap)/i.test(name) && isPrivate) {
        wifiIp = ip;
        wifiIface = name;
        const parts = ip.split(".");
        guessedGateway = `${parts[0]}.${parts[1]}.${parts[2]}.1`;
      } else if (/^(rmnet|ccmni|pdp|wwan)/i.test(name)) {
        cellularOnly = true;
      }
    }
  }
  if (!wifiIp && allPrivate.length > 0 && !cellularOnly) {
    wifiIp = allPrivate[0].ip;
    wifiIface = allPrivate[0].iface;
    const parts = wifiIp.split(".");
    guessedGateway = `${parts[0]}.${parts[1]}.${parts[2]}.1`;
  }
  return {
    onWifi: Boolean(wifiIp),
    wifiIface,
    wifiIp,
    guessedGateway,
    cellularOnly: !wifiIp && cellularOnly
  };
}

function parseSetCookies(setCookieHeader, jar = {}) {
  if (!setCookieHeader) return jar;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const item of list) {
    const pair = String(item).split(";")[0];
    const eq = pair.indexOf("=");
    if (eq > 0) {
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      if (k) jar[k] = v;
    }
  }
  return jar;
}

function formatCookieHeader(jar = {}) {
  return Object.entries(jar).filter(([k]) => Boolean(k)).map(([k, v]) => `${k}=${v}`).join("; ");
}

function modemHttp(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (e) {
      return reject(new Error("URL modem tidak valid"));
    }
    if (!isAllowedModemHost(parsed.hostname)) {
      return reject(new Error(`Host '${parsed.hostname}' ditolak: hanya IP/domain jaringan Wi-Fi lokal (LAN) yang diizinkan.`));
    }

    const isHttps = parsed.protocol === "https:";
    const mod = isHttps ? https : http;
    const jar = { ...(opts.cookies || {}) };
    const headers = {
      "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36",
      "Accept": "*/*",
      ...(opts.headers || {})
    };
    const cookieStr = formatCookieHeader(jar);
    if (cookieStr && !headers.Cookie && !headers.cookie) {
      headers.Cookie = cookieStr;
    }

    let bodyBuf = null;
    if (opts.body !== undefined && opts.body !== null) {
      bodyBuf = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(String(opts.body), "utf8");
      if (!headers["Content-Length"] && !headers["content-length"]) {
        headers["Content-Length"] = String(bodyBuf.length);
      }
    }

    const reqOpts = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: opts.method || "GET",
      headers,
      timeout: opts.timeoutMs || 8000,
      ...(isHttps ? { rejectUnauthorized: false } : {})
    };

    const req = mod.request(reqOpts, (res) => {
      parseSetCookies(res.headers["set-cookie"], jar);
      const chunks = [];
      let totalBytes = 0;
      res.on("data", (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes <= 512 * 1024) chunks.push(chunk);
      });
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          body: text,
          cookies: jar,
          url: urlStr
        });
      });
    });

    req.on("timeout", () => {
      req.destroy(new Error(`Modem tidak merespons dalam ${opts.timeoutMs || 8000}ms`));
    });
    req.on("error", (err) => reject(err));
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function measureTcpLatency(host, port = 80, count = 3, timeoutMs = 3000) {
  return new Promise(async (resolve) => {
    const samples = [];
    let lost = 0;
    for (let i = 0; i < count; i++) {
      const start = Date.now();
      const ok = await new Promise((r) => {
        const sock = new net.Socket();
        let done = false;
        const finish = (val) => {
          if (done) return;
          done = true;
          try { sock.destroy(); } catch {}
          r(val);
        };
        sock.setTimeout(timeoutMs);
        sock.once("connect", () => finish(true));
        sock.once("timeout", () => finish(false));
        sock.once("error", () => finish(false));
        try { sock.connect(port, host); } catch { finish(false); }
      });
      if (ok) samples.push(Date.now() - start);
      else lost++;
    }
    if (samples.length === 0) {
      return resolve({ ok: false, avgMs: null, minMs: null, maxMs: null, jitterMs: null, lossPct: 100 });
    }
    const avg = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
    const min = Math.min(...samples);
    const max = Math.max(...samples);
    const jitter = samples.length > 1
      ? Math.round(samples.slice(1).reduce((acc, v, idx) => acc + Math.abs(v - samples[idx]), 0) / (samples.length - 1))
      : 0;
    resolve({ ok: true, avgMs: avg, minMs: min, maxMs: max, jitterMs: jitter, lossPct: Math.round((lost / count) * 100) });
  });
}

async function measureConnectionQuality(modemHost, modemPort = 80) {
  const [lanPing, cfDns, googleDns, quad9Dns] = await Promise.all([
    measureTcpLatency(modemHost, modemPort, 3, 2500),
    measureTcpLatency("1.1.1.1", 443, 3, 3000),
    measureTcpLatency("8.8.8.8", 443, 3, 3000),
    measureTcpLatency("9.9.9.9", 443, 3, 3000)
  ]);

  const dnsBench = [
    { name: "Cloudflare", ip: "1.1.1.1", ...cfDns },
    { name: "Google DNS", ip: "8.8.8.8", ...googleDns },
    { name: "Quad9", ip: "9.9.9.9", ...quad9Dns }
  ].sort((a, b) => (a.avgMs ?? 9999) - (b.avgMs ?? 9999));

  // Uji kecepatan unduh ringan (250 KB) agar cepat dan hemat kuota
  let downloadMbps = null;
  try {
    const t0 = Date.now();
    const sp = await fetch("https://speed.cloudflare.com/__down?bytes=250000", { signal: AbortSignal.timeout(6000) });
    if (sp.ok) {
      const buf = await sp.arrayBuffer();
      const elapsedSec = Math.max(0.05, (Date.now() - t0) / 1000);
      downloadMbps = Number(((buf.byteLength * 8) / elapsedSec / 1_000_000).toFixed(2));
    }
  } catch {}

  return {
    lanPing,
    internetPing: dnsBench[0]?.ok ? dnsBench[0] : cfDns,
    fastestDns: dnsBench[0]?.ok ? `${dnsBench[0].name} (${dnsBench[0].ip} — ${dnsBench[0].avgMs} ms)` : null,
    dnsBenchmark: dnsBench,
    downloadMbps
  };
}

function normalizeModemBaseUrl(host, protocol = "http", port = "") {
  let clean = String(host || "").trim();
  let proto = protocol === "https" ? "https" : "http";
  if (clean.startsWith("https://")) { proto = "https"; clean = clean.slice(8); }
  else if (clean.startsWith("http://")) { proto = "http"; clean = clean.slice(7); }
  clean = clean.split("/")[0];
  let hostOnly = clean;
  let portPart = String(port || "").replace(/\D/g, "");
  if (clean.includes(":")) {
    const sp = clean.split(":");
    hostOnly = sp[0];
    if (!portPart && sp[1]) portPart = sp[1].replace(/\D/g, "");
  }
  const portSuffix = portPart && !((proto === "http" && portPart === "80") || (proto === "https" && portPart === "443")) ? `:${portPart}` : "";
  return {
    baseUrl: `${proto}://${hostOnly}${portSuffix}`,
    host: hostOnly,
    port: portPart ? Number(portPart) : (proto === "https" ? 443 : 80),
    protocol: proto
  };
}

async function detectModemBrand(baseUrl) {
  let res = null;
  let activeBase = baseUrl;
  try {
    res = await modemHttp(`${baseUrl}/`, { timeoutMs: 6000 });
  } catch (e) {
    // Coba fallback https <-> http otomatis
    const altBase = baseUrl.startsWith("https://") ? baseUrl.replace("https://", "http://") : baseUrl.replace("http://", "https://");
    res = await modemHttp(`${altBase}/`, { timeoutMs: 6000 });
    activeBase = altBase;
  }

  const serverHdr = String(res.headers["server"] || "");
  const titleMatch = res.body.match(/<title[^>]*>([^<]+)<\/title>/i);
  const pageTitle = titleMatch ? titleMatch[1].trim() : "";
  const combined = `${serverHdr} ${pageTitle} ${res.body.slice(0, 8000)}`.toLowerCase();

  let brand = "generic";
  let modelGuess = pageTitle || serverHdr || "Modem / Router Universal";

  if (/zte|f670l|f609|f660|f680|zxhn|_type=logindata|getpage\.gch|frm_logintoken/i.test(combined)) {
    brand = "zte";
    const m = combined.match(/(f670l|f609|f660|f680|f663n|h108n|zxhn\s*[a-z0-9]+)/i);
    modelGuess = m ? `ZTE ${m[1].toUpperCase()}` : (pageTitle || "ZTE ONT");
  } else if (/hilink|\/api\/webserver\/sestokinfo|huawei.*lte|orbit/i.test(combined)) {
    brand = "huawei_hilink";
    modelGuess = pageTitle || "Huawei 4G / Orbit HiLink";
  } else if (/huawei|hg8245|eg8145|hg8145|getrandcount\.asp|login\.cgi/i.test(combined)) {
    brand = "huawei_ont";
    const m = combined.match(/((?:hg|eg|hs)\d{4}[a-z0-9]*)/i);
    modelGuess = m ? `Huawei ${m[1].toUpperCase()}` : (pageTitle || "Huawei ONT");
  } else if (/fiberhome|hg6243|hg6145|an5506|fh_login|get_refresh_sessionid/i.test(combined)) {
    brand = "fiberhome";
    const m = combined.match(/((?:hg|an)\d{4}[a-z0-9]*)/i);
    modelGuess = m ? `FiberHome ${m[1].toUpperCase()}` : (pageTitle || "FiberHome ONT");
  } else if (/mikrotik|routeros|webfig/i.test(combined)) {
    brand = "mikrotik";
    modelGuess = pageTitle || "MikroTik RouterOS";
  } else if (/openwrt|luci/i.test(combined)) {
    brand = "openwrt";
    modelGuess = pageTitle || "OpenWrt Router";
  } else if (/tp-link|tplink|archer|deco|mercusys/i.test(combined)) {
    brand = "tplink";
    modelGuess = pageTitle || "TP-Link Router";
  } else if (/tenda|\/goform\//i.test(combined)) {
    brand = "tenda";
    modelGuess = pageTitle || "Tenda Router";
  }

  return {
    reachable: true,
    activeBaseUrl: activeBase,
    httpStatus: res.status,
    brand,
    modelGuess,
    pageTitle,
    serverHeader: serverHdr,
    initialCookies: res.cookies,
    initialBody: res.body
  };
}

// Helper ekstraksi XML sederhana untuk ZTE / Huawei HiLink
function xmlTag(xml, tag) {
  const m = String(xml || "").match(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, "i"));
  return m ? m[1].trim() : null;
}

function zteParaValue(xml, paraName) {
  const re = new RegExp(`<ParaName>\\s*${paraName}\\s*</ParaName>\\s*<ParaValue>([^<]*)</ParaValue>`, "i");
  const m = String(xml || "").match(re);
  return m ? m[1].trim() : null;
}

function zteAllParaValues(xml, paraName) {
  const re = new RegExp(`<ParaName>\\s*${paraName}\\s*</ParaName>\\s*<ParaValue>([^<]*)</ParaValue>`, "gi");
  const out = [];
  let m;
  while ((m = re.exec(String(xml || ""))) !== null) {
    out.push(m[1].trim());
  }
  return out;
}

// --- ADAPTER 1: ZTE (F670L V9/V10 & Classic F609/F660/F670L V1) ---
const zteAdapter = {
  async login(baseUrl, username, password) {
    let cookies = {};
    // 1. Coba protokol modern ZTE F670L V9/V10 (XML loginData + SHA-256)
    try {
      const entry = await modemHttp(`${baseUrl}/?_type=loginData&_tag=login_entry`, { cookies });
      cookies = entry.cookies;
      const tokenRes = await modemHttp(`${baseUrl}/?_type=loginData&_tag=login_token`, { cookies });
      cookies = tokenRes.cookies;
      const loginToken = xmlTag(tokenRes.body, "ajax_response_xml_root") || tokenRes.body.replace(/<[^>]+>/g, "").trim();

      if (loginToken && /^\d{4,12}$/.test(loginToken)) {
        const hashedPass = crypto.createHash("sha256").update(`${password}${loginToken}`).digest("hex");
        const sessTokMatch = entry.body.match(/Frm_Logintoken[^0-9]*(\d+)/i) || entry.body.match(/"sess_token"\s*:\s*"([^"]+)"/i);
        const form = new URLSearchParams({
          action: "login",
          Username: username,
          Password: hashedPass,
          ...(sessTokMatch ? { Frm_Logintoken: sessTokMatch[1] } : {})
        });
        const loginRes = await modemHttp(`${baseUrl}/?_type=loginData&_tag=login_entry`, {
          method: "POST",
          cookies,
          headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": `${baseUrl}/` },
          body: form.toString()
        });
        cookies = loginRes.cookies;
        const okJson = /"login_need_refresh"\s*:\s*1/i.test(loginRes.body) ||
          (loginRes.status === 200 && !/login_err|err_msg|wrong|failed|invalid/i.test(loginRes.body) && Object.keys(cookies).length > 0);
        if (okJson) {
          return { ok: true, proto: "zte_v9", cookies, message: "Login ZTE F670L (Protokol V9/V10 SHA-256) berhasil!" };
        }
        const errMsg = loginRes.body.match(/"loginErrMsg"\s*:\s*"([^"]+)"/i)?.[1] || "";
        if (errMsg) return { ok: false, proto: "zte_v9", cookies, message: `Login ZTE ditolak: ${errMsg}` };
      }
    } catch {}

    // 2. Fallback protokol ZTE Classic (F609 / F670L V1 / getpage.gch)
    try {
      const root = await modemHttp(`${baseUrl}/`, { cookies: {} });
      cookies = root.cookies;
      const tok = root.body.match(/Frm_Logintoken["']?\s*value=["']?(\d+)/i)?.[1] ||
        root.body.match(/getObj\("Frm_Logintoken"\)\.value\s*=\s*"(\d+)"/i)?.[1] || "";
      const rnd = root.body.match(/Frm_Loginchecktoken["']?\s*value=["']?(\d+)/i)?.[1] ||
        Math.floor(10000000 + Math.random() * 89999999).toString();

      const passCandidates = [
        crypto.createHash("sha256").update(`${password}${rnd}`).digest("hex"),
        password
      ];
      for (const pw of passCandidates) {
        const form = new URLSearchParams({
          action: "login",
          Username: username,
          Password: pw,
          Frm_Logintoken: tok,
          Frm_Loginchecktoken: rnd,
          frashnum: ""
        });
        const lres = await modemHttp(`${baseUrl}/`, {
          method: "POST",
          cookies,
          headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": `${baseUrl}/` },
          body: form.toString()
        });
        cookies = lres.cookies;
        if ((lres.status === 302 || lres.status === 200) && !/Frm_Logintoken|login_err|password.*incorrect|salah/i.test(lres.body)) {
          return { ok: true, proto: "zte_classic", cookies, message: "Login ZTE Classic berhasil!" };
        }
      }
    } catch (e) {
      return { ok: false, proto: "zte", cookies, message: `Gagal login ZTE: ${e.message}` };
    }

    return { ok: false, proto: "zte", cookies, message: "Login ZTE gagal — periksa kembali username/password modem atau sesi admin lain sedang aktif di browser." };
  },

  async getStatus(baseUrl, cookies, proto) {
    const info = {
      brand: "ZTE",
      model: "ZTE F670L / ONT",
      firmware: null,
      uptime: null,
      cpuPct: null,
      memPct: null,
      optical: null,
      wan: null,
      wifi: {},
      clients: []
    };

    if (proto === "zte_v9") {
      const fetchTag = async (tag) => {
        try {
          const r = await modemHttp(`${baseUrl}/?_type=menuData&_tag=${tag}`, { cookies, headers: { "Referer": `${baseUrl}/` } });
          return r.body || "";
        } catch { return ""; }
      };

      const [devXml, optXml, wlanHostXml, lanHostXml, wifiCfgXml, wanXml] = await Promise.all([
        fetchTag("devmgr_statusmgr_lua.lua"),
        fetchTag("optical_info_lua.lua"),
        fetchTag("wlan_wlanbasichost_lua.lua"),
        fetchTag("localnet_lanmgr_lua.lua"),
        fetchTag("wlan_basicadconf_lua.lua"),
        fetchTag("wan_internetstatus_lua.lua")
      ]);

      const model = zteParaValue(devXml, "ModelName") || zteParaValue(devXml, "ProductClass");
      if (model) info.model = `ZTE ${model}`;
      info.firmware = zteParaValue(devXml, "SoftwareVer") || zteParaValue(devXml, "SoftwareVersion");
      const upSec = Number(zteParaValue(devXml, "PowerOnTime") || zteParaValue(devXml, "UpTime") || 0);
      if (upSec > 0) {
        const d = Math.floor(upSec / 86400), h = Math.floor((upSec % 86400) / 3600), m = Math.floor((upSec % 3600) / 60);
        info.uptime = `${d}h ${h}j ${m}m`;
      }
      const cpu = zteParaValue(devXml, "CpuUsage1") || zteParaValue(devXml, "CpuUsage");
      const mem = zteParaValue(devXml, "MemUsage");
      if (cpu !== null) info.cpuPct = parseFloat(cpu);
      if (mem !== null) info.memPct = parseFloat(mem);

      // Redaman optik GPON
      const rxRaw = zteParaValue(optXml, "RxPower");
      const txRaw = zteParaValue(optXml, "TxPower");
      const tempRaw = zteParaValue(optXml, "Temp") || zteParaValue(optXml, "Temperature");
      if (rxRaw !== null || txRaw !== null) {
        const parseDbm = (v) => {
          const n = parseFloat(v);
          if (isNaN(n)) return null;
          // ZTE sering menyimpan dBm dalam skala 1/1000 atau 1/10000 (misal -19500 -> -19.5 dBm)
          if (Math.abs(n) > 100) return Number((n / 1000).toFixed(2));
          return Number(n.toFixed(2));
        };
        const parseTemp = (v) => {
          const n = parseFloat(v);
          if (isNaN(n)) return null;
          return Math.abs(n) > 200 ? Number((n / 1000).toFixed(1)) : Number(n.toFixed(1));
        };
        info.optical = {
          rxPowerDbm: parseDbm(rxRaw),
          txPowerDbm: parseDbm(txRaw),
          tempC: parseTemp(tempRaw)
        };
      }

      // Perangkat tersambung (WLAN + LAN)
      const hostNames = [...zteAllParaValues(wlanHostXml, "HostName"), ...zteAllParaValues(lanHostXml, "HostName")];
      const hostIps = [...zteAllParaValues(wlanHostXml, "IPAddress"), ...zteAllParaValues(lanHostXml, "IPAddress")];
      const hostMacs = [...zteAllParaValues(wlanHostXml, "MACAddress"), ...zteAllParaValues(lanHostXml, "MACAddress")];
      const seenMac = new Set();
      for (let i = 0; i < Math.max(hostIps.length, hostMacs.length); i++) {
        const mac = hostMacs[i] || "";
        const ip = hostIps[i] || "";
        if (!mac && !ip) continue;
        const key = mac || ip;
        if (seenMac.has(key)) continue;
        seenMac.add(key);
        info.clients.push({ name: hostNames[i] || "Perangkat", ip, mac });
      }

      // Konfigurasi Channel Wi-Fi
      const channels = zteAllParaValues(wifiCfgXml, "Channel");
      const bws = zteAllParaValues(wifiCfgXml, "BandWidth") || [];
      if (channels.length > 0) info.wifi.channel24 = channels[0];
      if (channels.length > 1) info.wifi.channel5 = channels[1];
      if (bws.length > 0) info.wifi.bandwidth24 = bws[0];
      if (bws.length > 1) info.wifi.bandwidth5 = bws[1];

      const wanIp = zteParaValue(wanXml, "IPAddress") || zteParaValue(wanXml, "ExternalIPAddress");
      const wanStatus = zteParaValue(wanXml, "ConnStatus") || zteParaValue(wanXml, "Status");
      if (wanIp || wanStatus) info.wan = { ip: wanIp, status: wanStatus };
    } else {
      // Classic ZTE getpage.gch scraping
      try {
        const st = await modemHttp(`${baseUrl}/getpage.gch?pid=1002&nextpage=status_dev_info_t.gch`, { cookies });
        const model = st.body.match(/Frm_ModelName[^>]*>([^<]+)</i)?.[1]?.trim();
        if (model) info.model = `ZTE ${model}`;
      } catch {}
    }

    return info;
  },

  async reboot(baseUrl, cookies, proto) {
    if (proto === "zte_v9") {
      const page = await modemHttp(`${baseUrl}/?_type=menuView&_tag=devmgr_restart_lua.lua`, { cookies, headers: { "Referer": `${baseUrl}/` } });
      const sessTok = page.body.match(/_sessionTOKEN["']?\s*[:=]\s*["']([^"']+)["']/i)?.[1] ||
        page.body.match(/name=["']_sessionTOKEN["'][^>]*value=["']([^"']+)["']/i)?.[1] || "";
      const form = new URLSearchParams({ IF_ACTION: "Restart", ...(sessTok ? { _sessionTOKEN: sessTok } : {}) });
      const res = await modemHttp(`${baseUrl}/?_type=vueData&_tag=devmgr_restart_lua.lua`, {
        method: "POST",
        cookies: page.cookies,
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": `${baseUrl}/` },
        body: form.toString()
      });
      if (res.status >= 200 && res.status < 400 && !/error|denied|login/i.test(res.body)) {
        return { ok: true, message: "Perintah Reboot berhasil dikirim ke ZTE F670L! Modem akan restart (~1-2 menit)." };
      }
      return { ok: false, message: "Gagal reboot ZTE V9/V10 — pastikan menggunakan akun login dengan izin Reboot." };
    }
    const form = new URLSearchParams({ IF_ACTION: "devrestart", IF_ERRORSTR: "SUCC", IF_ERRORPARAM: "SUCC", IF_ERRORTYPE: "-1" });
    const res = await modemHttp(`${baseUrl}/getpage.gch?pid=1002&nextpage=manager_dev_conf_t.gch`, {
      method: "POST",
      cookies,
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": `${baseUrl}/` },
      body: form.toString()
    });
    return res.status >= 200 && res.status < 400
      ? { ok: true, message: "Perintah Reboot berhasil dikirim ke modem ZTE!" }
      : { ok: false, message: `Modem menolak reboot (HTTP ${res.status}).` };
  },

  async setWifiChannel(baseUrl, cookies, proto, band, channel) {
    if (proto !== "zte_v9") {
      return { ok: false, message: "Ubah channel otomatis saat ini mendukung ZTE V9/V10 (F670L). Untuk firmware lama, ubah manual di menu WLAN." };
    }
    const page = await modemHttp(`${baseUrl}/?_type=menuView&_tag=wlan_basicadconf_lua.lua`, { cookies, headers: { "Referer": `${baseUrl}/` } });
    const sessTok = page.body.match(/_sessionTOKEN["']?\s*[:=]\s*["']([^"']+)["']/i)?.[1] || "";
    const chVal = String(channel || "Auto").toLowerCase() === "auto" ? "Auto" : String(channel).replace(/\D/g, "");
    const identity = band === "5g" ? "IGD.LD1.WLAN5" : "IGD.LD1.WLAN1";
    const form = new URLSearchParams({
      IF_ACTION: "Apply",
      _InstID: identity,
      Channel: chVal,
      ...(sessTok ? { _sessionTOKEN: sessTok } : {})
    });
    const res = await modemHttp(`${baseUrl}/?_type=vueData&_tag=wlan_basicadconf_lua.lua`, {
      method: "POST",
      cookies: page.cookies,
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": `${baseUrl}/` },
      body: form.toString()
    });
    if (res.status >= 200 && res.status < 400 && !/IF_ERRORSTR[^>]*>(?!SUCC)/i.test(res.body)) {
      return { ok: true, message: `Channel Wi-Fi ${band === "5g" ? "5 GHz" : "2.4 GHz"} berhasil diubah ke Channel ${chVal}!` };
    }
    return { ok: false, message: "Modem menolak perubahan channel — pastikan akun login memiliki hak ubah WLAN (admin/superadmin)." };
  }
};

// --- ADAPTER 2: MIKROTIK ROUTEROS (REST API) ---
const mikrotikAdapter = {
  async login(baseUrl, username, password) {
    const auth = "Basic " + Buffer.from(`${username}:${password}`).toString("base64");
    const res = await modemHttp(`${baseUrl}/rest/system/resource`, { headers: { Authorization: auth } });
    if (res.status === 200) {
      return { ok: true, proto: "mikrotik_rest", cookies: { _auth: auth }, message: "Login MikroTik REST API berhasil!" };
    }
    return { ok: false, proto: "mikrotik_rest", cookies: {}, message: `Login MikroTik gagal (HTTP ${res.status}). Pastikan REST API (www/www-ssl) aktif di MikroTik v7+.` };
  },
  async getStatus(baseUrl, cookies) {
    const headers = { Authorization: cookies._auth };
    const [resInfo, leasesRes] = await Promise.all([
      modemHttp(`${baseUrl}/rest/system/resource`, { headers }).catch(() => null),
      modemHttp(`${baseUrl}/rest/ip/dhcp-server/lease`, { headers }).catch(() => null)
    ]);
    const info = { brand: "MikroTik", model: "MikroTik RouterOS", clients: [], wifi: {} };
    if (resInfo?.status === 200) {
      try {
        const d = JSON.parse(resInfo.body);
        info.model = `MikroTik ${d["board-name"] || ""}`.trim();
        info.firmware = d.version || null;
        info.uptime = d.uptime || null;
        info.cpuPct = Number(d["cpu-load"] || 0);
        const tot = Number(d["total-memory"] || 0), free = Number(d["free-memory"] || 0);
        if (tot > 0) info.memPct = Math.round(((tot - free) / tot) * 100);
      } catch {}
    }
    if (leasesRes?.status === 200) {
      try {
        const list = JSON.parse(leasesRes.body);
        if (Array.isArray(list)) {
          info.clients = list.filter(x => x.status === "bound" || x["active-address"]).slice(0, 40).map(x => ({
            name: x["host-name"] || x.comment || "Client",
            ip: x["active-address"] || x.address || "",
            mac: x["mac-address"] || ""
          }));
        }
      } catch {}
    }
    return info;
  },
  async reboot(baseUrl, cookies) {
    const res = await modemHttp(`${baseUrl}/rest/system/reboot`, { method: "POST", headers: { Authorization: cookies._auth, "Content-Type": "application/json" }, body: "{}" });
    return res.status >= 200 && res.status < 400
      ? { ok: true, message: "Perintah Reboot berhasil dikirim ke MikroTik!" }
      : { ok: false, message: `Reboot MikroTik ditolak (HTTP ${res.status}).` };
  }
};

// --- ADAPTER 3: HUAWEI ONT (HG8245H / EG8145V5 / HG8145V5) ---
const huaweiOntAdapter = {
  async login(baseUrl, username, password) {
    let cookies = {};
    try {
      const randRes = await modemHttp(`${baseUrl}/asp/GetRandCount.asp`, { method: "POST", cookies });
      cookies = randRes.cookies;
      const rand = randRes.body.trim();
      const form = new URLSearchParams({
        UserName: username,
        PassWord: Buffer.from(password).toString("base64"),
        Language: "english",
        "x.X_HW_Token": rand
      });
      const lres = await modemHttp(`${baseUrl}/login.cgi`, {
        method: "POST",
        cookies,
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": `${baseUrl}/` },
        body: form.toString()
      });
      cookies = lres.cookies;
      if ((lres.status === 200 || lres.status === 302) && Object.keys(cookies).length > 0 && !/login\.asp|incorrect|invalid/i.test(lres.body)) {
        return { ok: true, proto: "huawei_ont", cookies, message: "Login Huawei ONT berhasil!" };
      }
      return { ok: false, proto: "huawei_ont", cookies, message: "Login Huawei ONT gagal — cek username/password." };
    } catch (e) {
      return { ok: false, proto: "huawei_ont", cookies, message: `Gagal login Huawei ONT: ${e.message}` };
    }
  },
  async getStatus(baseUrl, cookies) {
    const info = { brand: "Huawei ONT", model: "Huawei ONT", clients: [], wifi: {} };
    try {
      const opt = await modemHttp(`${baseUrl}/html/amp/opticinfo/opticinfo.asp`, { cookies });
      const rx = opt.body.match(/rxPower["']?\s*[:=]\s*["']?(-?\d+(?:\.\d+)?)/i)?.[1];
      const tx = opt.body.match(/txPower["']?\s*[:=]\s*["']?(-?\d+(?:\.\d+)?)/i)?.[1];
      const temp = opt.body.match(/temperature["']?\s*[:=]\s*["']?(-?\d+(?:\.\d+)?)/i)?.[1];
      if (rx || tx) info.optical = { rxPowerDbm: rx ? Number(rx) : null, txPowerDbm: tx ? Number(tx) : null, tempC: temp ? Number(temp) : null };
    } catch {}
    return info;
  },
  async reboot(baseUrl, cookies) {
    try {
      const p = await modemHttp(`${baseUrl}/html/ssmp/reset/reset.asp`, { cookies });
      const tok = p.body.match(/onttoken["'][^>]*value=["']([^"']+)["']/i)?.[1] || "";
      const form = new URLSearchParams({ "x.X_HW_Token": tok });
      const r = await modemHttp(`${baseUrl}/html/ssmp/reset/set.cgi?x=InternetGatewayDevice.X_HW_DEBUG.SMP.DM.ResetBoard&RequestFile=html/ssmp/reset/reset.asp`, {
        method: "POST", cookies: p.cookies, headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString()
      });
      return r.status >= 200 && r.status < 400
        ? { ok: true, message: "Perintah Reboot berhasil dikirim ke Huawei ONT!" }
        : { ok: false, message: `Gagal reboot Huawei ONT (HTTP ${r.status}).` };
    } catch (e) {
      return { ok: false, message: `Gagal reboot Huawei ONT: ${e.message}` };
    }
  }
};

// --- ADAPTER 4: HUAWEI 4G / TELKOMSEL ORBIT HILINK ---
const huaweiHilinkAdapter = {
  async login(baseUrl, username, password) {
    try {
      const sesRes = await modemHttp(`${baseUrl}/api/webserver/SesTokInfo`);
      const sesInfo = xmlTag(sesRes.body, "SesInfo") || "";
      const tokInfo = xmlTag(sesRes.body, "TokInfo") || "";
      const cookies = parseSetCookies(sesInfo, sesRes.cookies);
      const pwHash = Buffer.from(crypto.createHash("sha256").update(password).digest("hex")).toString("base64");
      const finalHash = Buffer.from(crypto.createHash("sha256").update(`${username}${pwHash}${tokInfo}`).digest("hex")).toString("base64");
      const xmlBody = `<?xml version="1.0" encoding="UTF-8"?><request><Username>${username}</Username><Password>${finalHash}</Password><password_type>4</password_type></request>`;
      const lres = await modemHttp(`${baseUrl}/api/user/login`, {
        method: "POST",
        cookies,
        headers: { "Content-Type": "application/xml", "__RequestVerificationToken": tokInfo },
        body: xmlBody
      });
      if (/<response>\s*OK\s*<\/response>/i.test(lres.body)) {
        return { ok: true, proto: "huawei_hilink", cookies: lres.cookies, message: "Login Huawei 4G / Orbit HiLink berhasil!" };
      }
      return { ok: false, proto: "huawei_hilink", cookies, message: "Login Huawei HiLink ditolak — cek username/password." };
    } catch (e) {
      return { ok: false, proto: "huawei_hilink", cookies: {}, message: `Gagal login Huawei HiLink: ${e.message}` };
    }
  },
  async getStatus(baseUrl, cookies) {
    const info = { brand: "Huawei 4G / Orbit", model: "Huawei HiLink", clients: [], wifi: {} };
    const [devRes, sigRes] = await Promise.all([
      modemHttp(`${baseUrl}/api/device/information`, { cookies }).catch(() => null),
      modemHttp(`${baseUrl}/api/device/signal`, { cookies }).catch(() => null)
    ]);
    if (devRes?.status === 200) {
      info.model = xmlTag(devRes.body, "DeviceName") || info.model;
      info.firmware = xmlTag(devRes.body, "SoftwareVersion");
    }
    if (sigRes?.status === 200) {
      info.cellularSignal = {
        rsrp: xmlTag(sigRes.body, "rsrp"),
        rsrq: xmlTag(sigRes.body, "rsrq"),
        sinr: xmlTag(sigRes.body, "sinr"),
        band: xmlTag(sigRes.body, "band")
      };
    }
    return info;
  },
  async reboot(baseUrl, cookies) {
    const sesRes = await modemHttp(`${baseUrl}/api/webserver/SesTokInfo`, { cookies });
    const tokInfo = xmlTag(sesRes.body, "TokInfo") || "";
    const r = await modemHttp(`${baseUrl}/api/device/control`, {
      method: "POST",
      cookies: sesRes.cookies,
      headers: { "Content-Type": "application/xml", "__RequestVerificationToken": tokInfo },
      body: `<?xml version="1.0" encoding="UTF-8"?><request><Control>1</Control></request>`
    });
    return /<response>\s*OK\s*<\/response>/i.test(r.body)
      ? { ok: true, message: "Perintah Reboot berhasil dikirim ke Modem Huawei 4G / Orbit!" }
      : { ok: false, message: "Gagal reboot Huawei HiLink." };
  }
};

// --- ADAPTER 5: FIBERHOME ONT (HG6243C / HG6145D2) ---
const fiberhomeAdapter = {
  async login(baseUrl, username, password) {
    try {
      const s = await modemHttp(`${baseUrl}/cgi-bin/ajax?ajaxmethod=get_refresh_sessionid`);
      const sid = s.body.match(/"sessionid"\s*:\s*"([^"]+)"/i)?.[1] || "";
      const form = new URLSearchParams({ username, loginpd: password, port: "0", sessionid: sid, ajaxmethod: "do_login" });
      const lres = await modemHttp(`${baseUrl}/cgi-bin/ajax`, {
        method: "POST", cookies: s.cookies, headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString()
      });
      if (/login_result["']?\s*[:=]\s*0/i.test(lres.body)) {
        return { ok: true, proto: "fiberhome", cookies: lres.cookies, message: "Login FiberHome ONT berhasil!" };
      }
      return { ok: false, proto: "fiberhome", cookies: s.cookies, message: "Login FiberHome ditolak — cek username/password." };
    } catch (e) {
      return { ok: false, proto: "fiberhome", cookies: {}, message: `Gagal login FiberHome: ${e.message}` };
    }
  },
  async getStatus(baseUrl, cookies) {
    const info = { brand: "FiberHome", model: "FiberHome ONT", clients: [], wifi: {} };
    try {
      const opt = await modemHttp(`${baseUrl}/cgi-bin/ajax?ajaxmethod=get_base_info`, { cookies });
      const rx = opt.body.match(/"rx_power"\s*:\s*"?(-?\d+(?:\.\d+)?)/i)?.[1];
      const tx = opt.body.match(/"tx_power"\s*:\s*"?(-?\d+(?:\.\d+)?)/i)?.[1];
      if (rx || tx) info.optical = { rxPowerDbm: rx ? Number(rx) : null, txPowerDbm: tx ? Number(tx) : null };
    } catch {}
    return info;
  },
  async reboot(baseUrl, cookies) {
    const r = await modemHttp(`${baseUrl}/cgi-bin/ajax?ajaxmethod=do_reboot`, { method: "POST", cookies });
    return r.status === 200
      ? { ok: true, message: "Perintah Reboot dikirim ke FiberHome ONT!" }
      : { ok: false, message: `Gagal reboot FiberHome (HTTP ${r.status}).` };
  }
};

// --- ADAPTER 6: OPENWRT / LUCI ---
const openwrtAdapter = {
  async login(baseUrl, username, password) {
    try {
      const r = await modemHttp(`${baseUrl}/cgi-bin/luci/rpc/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: 1, method: "login", params: [username, password] })
      });
      const data = JSON.parse(r.body);
      if (data?.result) {
        return { ok: true, proto: "openwrt_rpc", cookies: { _luciToken: data.result }, message: "Login OpenWrt LuCI RPC berhasil!" };
      }
    } catch {}
    try {
      const form = new URLSearchParams({ luci_username: username, luci_password: password });
      const r = await modemHttp(`${baseUrl}/cgi-bin/luci/`, {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString()
      });
      if (r.cookies.sysauth || r.cookies.sysauth_http || r.status === 302) {
        return { ok: true, proto: "openwrt_form", cookies: r.cookies, message: "Login OpenWrt LuCI berhasil!" };
      }
    } catch {}
    return { ok: false, proto: "openwrt", cookies: {}, message: "Login OpenWrt gagal — cek username/password." };
  },
  async getStatus(baseUrl, cookies, proto) {
    const info = { brand: "OpenWrt", model: "OpenWrt Router", clients: [], wifi: {} };
    if (proto === "openwrt_rpc" && cookies._luciToken) {
      try {
        const r = await modemHttp(`${baseUrl}/cgi-bin/luci/rpc/sys?auth=${encodeURIComponent(cookies._luciToken)}`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: 2, method: "uptime", params: [] })
        });
        const d = JSON.parse(r.body);
        if (d?.result) info.uptime = `${Math.round(Number(d.result) / 3600)} jam`;
      } catch {}
    }
    return info;
  },
  async reboot(baseUrl, cookies, proto) {
    if (proto === "openwrt_rpc" && cookies._luciToken) {
      const r = await modemHttp(`${baseUrl}/cgi-bin/luci/rpc/sys?auth=${encodeURIComponent(cookies._luciToken)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: 3, method: "reboot", params: [] })
      });
      return r.status === 200 ? { ok: true, message: "Perintah Reboot dikirim ke OpenWrt!" } : { ok: false, message: "Gagal reboot OpenWrt." };
    }
    return { ok: false, message: "Reboot jarak jauh OpenWrt memerlukan paket luci-mod-rpc." };
  }
};

// --- ADAPTER 7: UNIVERSAL / GENERIC (TP-Link, Tenda, Totolink, D-Link, Asus, Nokia, dll.) ---
const genericAdapter = {
  async login(baseUrl, username, password, probeData) {
    // 1. Coba HTTP Basic Auth (digunakan banyak TP-Link, Totolink, D-Link, router SOHO)
    const basicAuth = "Basic " + Buffer.from(`${username}:${password}`).toString("base64");
    try {
      const res = await modemHttp(`${baseUrl}/`, { headers: { Authorization: basicAuth } });
      if (res.status === 200 && !/401|unauthorized/i.test(res.body.slice(0, 500))) {
        const hasLoginForm = /type=["']password["']/i.test(res.body);
        if (!hasLoginForm) {
          return { ok: true, proto: "generic_basic", cookies: { _auth: basicAuth, ...res.cookies }, message: "Login modem (HTTP Basic Auth) berhasil!" };
        }
      }
    } catch {}

    // 2. Coba Tenda /goform/login
    if (probeData?.brand === "tenda" || /goform/i.test(probeData?.initialBody || "")) {
      try {
        const form = new URLSearchParams({ username, password: Buffer.from(password).toString("base64") });
        const r = await modemHttp(`${baseUrl}/login/Auth`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString() });
        if (r.status === 200 || r.status === 302) {
          return { ok: true, proto: "tenda_form", cookies: r.cookies, message: "Login router Tenda berhasil!" };
        }
      } catch {}
    }

    // 3. Coba form HTML standar otomatis
    const body = probeData?.initialBody || "";
    const formMatch = body.match(/<form[^>]*action=["']([^"']+)["'][^>]*>/i);
    if (formMatch && username && password) {
      try {
        const actionUrl = new URL(formMatch[1], `${baseUrl}/`).toString();
        const form = new URLSearchParams({ username, user: username, password, pass: password });
        const r = await modemHttp(actionUrl, {
          method: "POST", cookies: probeData?.initialCookies || {},
          headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": `${baseUrl}/` },
          body: form.toString()
        });
        if ((r.status === 200 || r.status === 302) && Object.keys(r.cookies).length > 0 && !/invalid|incorrect|salah|gagal/i.test(r.body)) {
          return { ok: true, proto: "generic_form", cookies: r.cookies, message: "Login web modem berhasil!" };
        }
      } catch {}
    }

    return {
      ok: false,
      proto: "generic_monitor_only",
      cookies: {},
      message: "Modem terdeteksi aktif di jaringan lokal, namun protokol login web spesifik merek ini memakai enkripsi khusus. Pemantauan koneksi (Ping LAN, Jitter, DNS tercepat, & Estimasi Speed) tetap berjalan normal!"
    };
  },
  async getStatus(baseUrl, cookies, proto, probeData) {
    return {
      brand: probeData?.brand?.toUpperCase() || "Universal",
      model: probeData?.modelGuess || "Router / Modem Wi-Fi",
      firmware: probeData?.serverHeader || null,
      clients: [],
      wifi: {}
    };
  },
  async reboot() {
    return { ok: false, message: "Reboot otomatis belum tersedia untuk protokol generik merek ini — silakan pilih merek spesifik (ZTE/Huawei/FiberHome/MikroTik/OpenWrt) atau reboot melalui halaman web modem." };
  }
};

function pickModemAdapter(brandKey) {
  const b = String(brandKey || "auto").toLowerCase();
  if (b === "zte") return zteAdapter;
  if (b === "mikrotik") return mikrotikAdapter;
  if (b === "huawei_ont") return huaweiOntAdapter;
  if (b === "huawei_hilink") return huaweiHilinkAdapter;
  if (b === "fiberhome") return fiberhomeAdapter;
  if (b === "openwrt") return openwrtAdapter;
  return genericAdapter;
}

function computeModemHealthAndRecommendations(modemMetrics, netQuality) {
  let score = 100;
  const tips = [];

  if (netQuality?.lanPing?.ok) {
    if (netQuality.lanPing.avgMs > 60 || netQuality.lanPing.jitterMs > 25) {
      score -= 25;
      tips.push(`⚠️ Latensi Wi-Fi lokal ke modem tinggi (${netQuality.lanPing.avgMs} ms, jitter ${netQuality.lanPing.jitterMs} ms). Ubah Channel Wi-Fi 2.4 GHz ke channel 1/6/11 atau pindah ke Wi-Fi 5 GHz untuk mengurangi interferensi.`);
    } else if (netQuality.lanPing.avgMs > 25) {
      score -= 10;
      tips.push(`📶 Sinyal Wi-Fi lokal cukup sibuk (${netQuality.lanPing.avgMs} ms). Pertimbangkan memakai pita 5 GHz untuk perangkat utama.`);
    } else {
      tips.push(`✅ Sinyal Wi-Fi lokal ke modem sangat responsif (${netQuality.lanPing.avgMs} ms).`);
    }
  }

  if (netQuality?.internetPing?.ok) {
    if (netQuality.internetPing.lossPct > 0) {
      score -= 25;
      tips.push(`🚨 Terdeteksi packet loss internet (${netQuality.internetPing.lossPct}%). Lakukan Reboot Modem atau periksa kabel optik/ISP.`);
    } else if (netQuality.internetPing.avgMs > 120) {
      score -= 15;
      tips.push(`🐢 Ping internet cukup tinggi (${netQuality.internetPing.avgMs} ms). Coba Reboot Modem atau ganti DNS ke ${netQuality.fastestDns || "1.1.1.1"}.`);
    }
  } else {
    score -= 40;
    tips.push("🔴 Koneksi internet keluar gagal dijangkau saat pengujian.");
  }

  if (netQuality?.fastestDns) {
    tips.push(`⚡ DNS tercepat dari jaringan Anda saat ini: ${netQuality.fastestDns}.`);
  }

  const rx = modemMetrics?.optical?.rxPowerDbm;
  if (typeof rx === "number") {
    if (rx < -27 || rx > -8) {
      score -= 30;
      tips.push(`🚨 Redaman optik fiber (RX: ${rx} dBm) di luar batas ideal (-15 s/d -25 dBm)! Kabel patchcord mungkin tertekuk/kotor atau gangguan jalur ODP ISP.`);
    } else if (rx < -25) {
      score -= 10;
      tips.push(`⚠️ Redaman optik mulai melemah (RX: ${rx} dBm). Pastikan konektor fiber hijau/biru terpasang rapat dan kabel tidak tertekuk.`);
    } else {
      tips.push(`✅ Redaman optik GPON sangat sehat (RX: ${rx} dBm).`);
    }
  }

  if (typeof modemMetrics?.cpuPct === "number" && modemMetrics.cpuPct > 80) {
    score -= 15;
    tips.push(`🔥 CPU modem tinggi (${modemMetrics.cpuPct}%). Disarankan Reboot Modem agar performa kembali ringan.`);
  }
  if (typeof modemMetrics?.memPct === "number" && modemMetrics.memPct > 85) {
    score -= 10;
    tips.push(`🧠 Penggunaan RAM modem penuh (${modemMetrics.memPct}%). Reboot Modem akan mengosongkan cache memori.`);
  }
  if (Array.isArray(modemMetrics?.clients) && modemMetrics.clients.length >= 15) {
    tips.push(`👥 Terdeteksi ${modemMetrics.clients.length} perangkat aktif. Periksa daftar perangkat di bawah jika ada pengguna asing yang menyedot bandwidth.`);
  }

  return {
    healthScore: Math.max(0, Math.min(100, score)),
    recommendations: tips
  };
}

/**
 * Auto-deteksi IP modem, merek, dan uji login dari jaringan Wi-Fi lokal HP Termux
 */
app.post("/modem/probe", requireSecret, async (req, res) => {
  const localNet = getLocalNetworkInfo();
  const requestedHost = String(req.body?.host || "").trim();
  const hostToUse = requestedHost || localNet.guessedGateway || "192.168.1.1";

  if (!isAllowedModemHost(hostToUse)) {
    return res.status(400).json({ ok: false, localNet, error: `Alamat '${hostToUse}' bukan IP jaringan Wi-Fi lokal (LAN).` });
  }

  const target = normalizeModemBaseUrl(hostToUse, req.body?.protocol || "http", req.body?.port || "");
  try {
    const probe = await detectModemBrand(target.baseUrl);
    const chosenBrand = req.body?.brand && req.body.brand !== "auto" ? req.body.brand : probe.brand;
    let loginResult = null;
    if (req.body?.username || req.body?.password) {
      const adapter = pickModemAdapter(chosenBrand);
      loginResult = await adapter.login(probe.activeBaseUrl, req.body.username || "", req.body.password || "", probe);
    }
    return res.json({
      ok: true,
      localNet,
      host: target.host,
      baseUrl: probe.activeBaseUrl,
      detectedBrand: probe.brand,
      activeBrand: chosenBrand,
      modelGuess: probe.modelGuess,
      pageTitle: probe.pageTitle,
      loginOk: Boolean(loginResult?.ok),
      loginProto: loginResult?.proto || null,
      loginMessage: loginResult?.message || "Modem berhasil dijangkau di jaringan Wi-Fi lokal."
    });
  } catch (err) {
    return res.json({
      ok: false,
      localNet,
      host: target.host,
      awayFromWifi: !localNet.onWifi,
      error: !localNet.onWifi
        ? "HP Termux sedang tidak terhubung ke Wi-Fi (memakai data seluler), sehingga IP modem lokal tidak dapat dijangkau."
        : `Modem di ${target.baseUrl} tidak dapat dijangkau dari Wi-Fi saat ini (${err.message}).`
    });
  }
});

/**
 * Pantau status penuh modem (Login adapter + metrik optik/CPU/RAM/perangkat + benchmark LAN/DNS/kecepatan)
 */
app.post("/modem/status", requireSecret, async (req, res) => {
  const localNet = getLocalNetworkInfo();
  const hostToUse = String(req.body?.host || "").trim() || localNet.guessedGateway || "192.168.1.1";
  if (!isAllowedModemHost(hostToUse)) {
    return res.status(400).json({ ok: false, localNet, error: `Alamat '${hostToUse}' bukan IP jaringan Wi-Fi lokal.` });
  }

  const target = normalizeModemBaseUrl(hostToUse, req.body?.protocol || "http", req.body?.port || "");
  try {
    const probe = await detectModemBrand(target.baseUrl);
    const chosenBrand = req.body?.brand && req.body.brand !== "auto" ? req.body.brand : probe.brand;
    const adapter = pickModemAdapter(chosenBrand);

    const [loginResult, netQuality] = await Promise.all([
      (req.body?.username || req.body?.password)
        ? adapter.login(probe.activeBaseUrl, req.body.username || "", req.body.password || "", probe)
        : Promise.resolve({ ok: false, proto: "no_creds", cookies: {}, message: "Kredensial login modem belum diisi." }),
      measureConnectionQuality(target.host, target.port)
    ]);

    let modemMetrics = { brand: chosenBrand.toUpperCase(), model: probe.modelGuess, clients: [], wifi: {} };
    if (loginResult?.ok) {
      try {
        modemMetrics = await adapter.getStatus(probe.activeBaseUrl, loginResult.cookies, loginResult.proto, probe);
      } catch (mErr) {
        logger.warn({ err: mErr.message, brand: chosenBrand }, "Gagal membaca sebagian metrik modem");
      }
    }

    const analysis = computeModemHealthAndRecommendations(modemMetrics, netQuality);
    return res.json({
      ok: true,
      checkedAt: new Date().toISOString(),
      localNet,
      host: target.host,
      baseUrl: probe.activeBaseUrl,
      detectedBrand: probe.brand,
      activeBrand: chosenBrand,
      loginOk: Boolean(loginResult?.ok),
      loginProto: loginResult?.proto || null,
      loginMessage: loginResult?.message || "",
      modem: modemMetrics,
      network: netQuality,
      healthScore: analysis.healthScore,
      recommendations: analysis.recommendations
    });
  } catch (err) {
    return res.json({
      ok: false,
      localNet,
      host: target.host,
      awayFromWifi: !localNet.onWifi,
      error: !localNet.onWifi
        ? "HP Termux sedang berada di luar jaringan Wi-Fi lokal (memakai data seluler)."
        : `Tidak dapat menjangkau modem ${target.baseUrl}: ${err.message}`
    });
  }
});

/**
 * Jalankan aksi optimasi/kontrol modem (reboot, set_channel, dns_benchmark)
 */
app.post("/modem/action", requireSecret, async (req, res) => {
  const action = String(req.body?.action || "").toLowerCase();
  const localNet = getLocalNetworkInfo();
  const hostToUse = String(req.body?.host || "").trim() || localNet.guessedGateway || "192.168.1.1";
  if (!isAllowedModemHost(hostToUse)) {
    return res.status(400).json({ ok: false, error: `Alamat '${hostToUse}' bukan IP jaringan Wi-Fi lokal.` });
  }

  const target = normalizeModemBaseUrl(hostToUse, req.body?.protocol || "http", req.body?.port || "");
  try {
    if (action === "dns_benchmark") {
      const netQuality = await measureConnectionQuality(target.host, target.port);
      return res.json({ ok: true, action, network: netQuality, message: `Uji koneksi selesai. DNS tercepat: ${netQuality.fastestDns || "-"}` });
    }

    const probe = await detectModemBrand(target.baseUrl);
    const chosenBrand = req.body?.brand && req.body.brand !== "auto" ? req.body.brand : probe.brand;
    const adapter = pickModemAdapter(chosenBrand);
    const loginRes = await adapter.login(probe.activeBaseUrl, req.body?.username || "", req.body?.password || "", probe);

    if (!loginRes?.ok) {
      return res.json({ ok: false, error: loginRes?.message || "Login ke modem gagal." });
    }

    if (action === "reboot") {
      const r = await adapter.reboot(probe.activeBaseUrl, loginRes.cookies, loginRes.proto);
      return res.json(r);
    }

    if (action === "set_channel") {
      if (typeof adapter.setWifiChannel !== "function") {
        return res.json({ ok: false, message: `Ubah channel Wi-Fi otomatis belum didukung langsung untuk adapter ${chosenBrand}.` });
      }
      const r = await adapter.setWifiChannel(probe.activeBaseUrl, loginRes.cookies, loginRes.proto, req.body?.band || "2.4g", req.body?.channel || "Auto");
      return res.json(r);
    }

    return res.status(400).json({ ok: false, error: `Aksi '${action}' tidak dikenal.` });
  } catch (err) {
    return res.json({
      ok: false,
      awayFromWifi: !localNet.onWifi,
      error: !localNet.onWifi
        ? "HP Termux sedang tidak terhubung ke Wi-Fi modem."
        : `Gagal menjalankan aksi modem: ${err.message}`
    });
  }
});

// Middleware penangkap error global Express agar server tidak pernah mengembalikan stack trace mentah atau crash
app.use((err, req, res, next) => {
  logger.error({ err: err?.message || String(err), path: req?.path }, "Express middleware error");
  if (res.headersSent) return next(err);
  res.status(err?.status || 500).json({ ok: false, error: err?.message || "Internal gateway error" });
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
