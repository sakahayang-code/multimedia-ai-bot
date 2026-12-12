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
const dgram = require("dgram");
const crypto = require("crypto");
const http = require("http");
const https = require("https");
const { spawn, execFileSync } = require("child_process");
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
const GATEWAY_SECRET = String(process.env.GATEWAY_SECRET || "").trim();
if (GATEWAY_SECRET.length < 32 || /^REPLACE_/i.test(GATEWAY_SECRET)) {
  console.error("GATEWAY_SECRET wajib diatur dengan secret acak minimal 32 karakter. Gateway tidak dijalankan.");
  process.exit(1);
}
const WORKER_WEBHOOK_URL = process.env.WORKER_WEBHOOK_URL || "https://multimedia-ai-bot.info-sakahayang.workers.dev/whatsapp/webhook";

const logger = pino({ level: process.env.LOG_LEVEL || "info" });

// Saring dump internal libsignal ("Closing session: SessionEntry { rootKey: <Buffer...> }")
// agar gateway.log tidak penuh oleh ratusan baris buffer kunci ratchet & tetap mudah dibaca.
(function filterLibsignalConsoleNoise() {
  const isSignalNoise = (args) => {
    if (!args || args.length === 0) return false;
    const first = typeof args[0] === "string" ? args[0] : "";
    if (/^(?:Closing|Opening|Removing old closed|Migrating)\s+(?:open\s+)?session/i.test(first)) {
      return true;
    }
    if (first.includes("SessionEntry")) return true;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a && typeof a === "object" && a.constructor && a.constructor.name === "SessionEntry") {
        return true;
      }
    }
    return false;
  };
  for (const fnName of ["log", "info"]) {
    const orig = console[fnName].bind(console);
    console[fnName] = (...args) => {
      if (isSignalNoise(args)) return;
      return orig(...args);
    };
  }
})();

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

// Buffer diagnostik stanza CB:message mentah & warning/error internal Baileys (agar kegagalan dekripsi/mutex tidak pernah tersembunyi)
const recentRawMessages = [];
function recordRawMessage(info) {
  try {
    recentRawMessages.push({ time: new Date().toISOString(), ...info });
    if (recentRawMessages.length > 20) recentRawMessages.shift();
  } catch {}
}

const recentBaileysLogs = [];
function recordBaileysLog(level, sessionId, args) {
  try {
    let msg = "";
    let detail = "";
    for (const a of args) {
      if (typeof a === "string") {
        msg = msg ? `${msg} ${a}` : a;
      } else if (a && typeof a === "object") {
        const errText = a?.err?.message || a?.error?.message || a?.message || "";
        const code = a?.statusCode || a?.err?.output?.statusCode || a?.code || "";
        const parts = [];
        if (errText) parts.push(String(errText).slice(0, 140));
        if (code) parts.push(`code=${code}`);
        if (a?.key?.remoteJid) parts.push(`jid=${a.key.remoteJid}`);
        if (a?.msgId) parts.push(`id=${a.msgId}`);
        if (a?.node?.tag) parts.push(`tag=${a.node.tag}`);
        if (parts.length > 0) detail = parts.join(" ");
        else if (!msg) {
          try { detail = JSON.stringify(a).slice(0, 160); } catch {}
        }
      }
    }
    const entry = { time: new Date().toISOString(), session: sessionId, level, msg: (msg || detail || "baileys").slice(0, 180), detail: (msg && detail) ? detail.slice(0, 180) : undefined };
    recentBaileysLogs.push(entry);
    if (recentBaileysLogs.length > 30) recentBaileysLogs.shift();
    if (level === "error" || level === "fatal") {
      logger.warn({ session: sessionId, baileysLevel: level, detail: entry.detail }, `[Baileys] ${entry.msg}`);
    }
  } catch {}
}

function createBaileysLogger(sessionId) {
  const noop = () => {};
  const make = (lvl = "warn") => {
    const obj = {
      level: lvl,
      trace: noop,
      debug: noop,
      info: noop,
      warn: (...args) => recordBaileysLog("warn", sessionId, args),
      error: (...args) => recordBaileysLog("error", sessionId, args),
      fatal: (...args) => recordBaileysLog("fatal", sessionId, args),
      child: () => make(lvl)
    };
    return obj;
  };
  return make("warn");
}

function getBaileysPackageVersion() {
  try {
    const pkgPath = require.resolve("@whiskeysockets/baileys/package.json");
    return JSON.parse(fs.readFileSync(pkgPath, "utf8")).version || null;
  } catch {
    return null;
  }
}

function getSafeAuthStats(dir) {
  try {
    if (!fs.existsSync(dir)) return null;
    const files = fs.readdirSync(dir);
    const counts = { total: files.length, session: 0, senderKey: 0, preKey: 0, appStateKey: 0, appStateVer: 0, other: 0 };
    for (const f of files) {
      if (f.startsWith("session-")) counts.session++;
      else if (f.startsWith("sender-key-")) counts.senderKey++;
      else if (f.startsWith("pre-key-")) counts.preKey++;
      else if (f.startsWith("app-state-sync-key-")) counts.appStateKey++;
      else if (f.startsWith("app-state-sync-version-")) counts.appStateVer++;
      else counts.other++;
    }
    let credsMeta = null;
    const credsPath = path.join(dir, "creds.json");
    if (fs.existsSync(credsPath)) {
      const c = JSON.parse(fs.readFileSync(credsPath, "utf8"));
      credsMeta = {
        registered: Boolean(c.registered),
        nextPreKeyId: c.nextPreKeyId ?? null,
        firstUnuploadedPreKeyId: c.firstUnuploadedPreKeyId ?? null,
        accountSyncCounter: c.accountSyncCounter ?? null,
        processedHistoryCount: Array.isArray(c.processedHistoryMessages) ? c.processedHistoryMessages.length : 0,
        lastAccountSyncTs: c.lastAccountSyncTimestamp ?? null,
        hasMyAppStateKeyId: Boolean(c.myAppStateKeyId)
      };
    }
    return { counts, credsMeta };
  } catch {
    return null;
  }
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
  // Jangan lanjutkan proses setelah exception yang tidak tertangani: state socket,
  // timer, atau transaksi dapat sudah tidak konsisten. Supervisor runit akan restart.
  const addressInUse = err?.code === "EADDRINUSE";
  logger.fatal(
    { err: err?.stack || err?.message || String(err), port: addressInUse ? PORT : undefined },
    addressInUse
      ? "Port gateway sudah dipakai; menghentikan proses agar supervisor dapat menangani restart"
      : "Uncaught exception; menghentikan proses untuk mencegah gateway berjalan dalam state rusak"
  );
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 100).unref?.();
});

/**
 * Notifikasi event ke Cloudflare Worker Webhook (dengan retry cerdas pada gangguan jaringan seluler)
 */
async function notifyWorker(eventData) {
  if (!WORKER_WEBHOOK_URL) return { ok: false, _workerError: "WORKER_WEBHOOK_URL tidak dikonfigurasi" };
  const isPrivateMsg = eventData?.event === "message";
  const maxAttempts = isPrivateMsg ? 2 : 1;
  const timeoutMs = isPrivateMsg ? 45000 : 20000;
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
    this.connectedAt = 0;
    this.lastRawMessageAt = 0;
    this.lastAnyServerPushAt = 0;
    this.pendingRawMessages = 0;
    this.deafRecoveries = 0;
    this.lastSilentRefreshAt = 0;
    this.lastPresenceAt = 0;
    this.silentReconnect = false;
    this.bufferFlushTimer = null;
    this.bufferingSinceAt = 0;
    this.bufferFlushCount = 0;
    this.missedPings = 0;
    this.pingInFlight = false;
    // Pelacak protokol offline_batch (#2810) & ACK stanza (#2858 / #1910)
    this.offlineDraining = false;
    this.offlineComplete = false;
    this.offlineBatchSent = 0;
    this.offlineNodesInBatch = 0;
    this.offlineTotalNodesSeen = 0;
    this.lastOfflineNodeAt = 0;
    this.offlinePreview = null;
    this.offlineCompletedCount = null;
    this.offlineBatchTimer = null;
    this.pendingAckNodes = new Map();
    this.statusAckedCount = 0;
    this.msgAckedCount = 0;
    this.poisonAckedCount = 0;
    this.lastProbeAt = 0;
    this.consecutiveProbeFails = 0;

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
   * FIX UPSTREAM BUG @whiskeysockets/baileys@6.7.24 (Utils/event-buffer.js:90-99):
   * ev.createBufferedFunction() mengaktifkan isBuffering = true setiap kali upsertMessage()
   * dipanggil (mis. dari offlineNodeProcessor / handleNotification), tetapi blok finally{} tidak
   * pernah memanggil flush() sehingga seluruh event messages.upsert tertahan selamanya di RAM!
   * Guard ini otomatis memaksa ev.flush() bila buffer tertahan >= 1.5 detik saat sesi terhubung.
   */
  startBufferFlushGuard(myToken) {
    this.stopBufferFlushGuard();
    this.bufferingSinceAt = 0;
    this.bufferFlushTimer = setInterval(() => {
      if (myToken !== this.sockToken || !this.sock?.ev) {
        this.stopBufferFlushGuard();
        return;
      }
      try {
        const isBuf = typeof this.sock.ev.isBuffering === "function" && this.sock.ev.isBuffering();
        if (isBuf) {
          const now = Date.now();
          if (!this.bufferingSinceAt) {
            this.bufferingSinceAt = now;
          } else if (this.isConnected && (now - this.bufferingSinceAt) >= 1500) {
            const flushed = typeof this.sock.ev.flush === "function" ? this.sock.ev.flush() : false;
            this.bufferingSinceAt = 0;
            if (flushed) {
              this.bufferFlushCount = (this.bufferFlushCount || 0) + 1;
              logger.info(
                { session: this.id, flushCount: this.bufferFlushCount },
                `⚡ [${this.name}] Anti-BufferStall: memaksa ev.flush() pada event buffer Baileys yang tertahan`
              );
            }
          }
        } else {
          this.bufferingSinceAt = 0;
        }
      } catch {}
    }, 1000);
  }

  stopBufferFlushGuard() {
    if (this.bufferFlushTimer) {
      clearInterval(this.bufferFlushTimer);
      this.bufferFlushTimer = null;
    }
    this.bufferingSinceAt = 0;
  }

  /**
   * FIX UPSTREAM BUG @whiskeysockets/baileys (#2810 / waha#2349):
   * Baileys hanya mengirim SATU kali <ib><offline_batch count="100"/></ib> saat menerima offline_preview.
   * Jika antrean offline akun > 100 item (grup/status/receipt), server WhatsApp TIDAK PERNAH mengirim
   * <ib><offline> dan menahan SEMUA pesan real-time di belakang antrean offline sampai reconnect berikutnya!
   * Drainer ini terus meminta batch 100 berikutnya sampai server mengirim <ib><offline>.
   */
  startOfflineBatchDrainer(myToken) {
    this.stopOfflineBatchDrainer();
    this.offlineBatchTimer = setInterval(() => {
      if (myToken !== this.sockToken || !this.sock || !this.offlineDraining || this.offlineComplete) {
        this.stopOfflineBatchDrainer();
        return;
      }
      if (!this.sock.ws?.isOpen) {
        this.stopOfflineBatchDrainer();
        return;
      }
      if (this.offlineBatchSent >= 50) {
        this.offlineDraining = false;
        this.stopOfflineBatchDrainer();
        logger.warn({ session: this.id, batches: this.offlineBatchSent, seen: this.offlineTotalNodesSeen }, `⚠️ [${this.name}] Batas 50 batch offline tercapai, menghentikan drainer`);
        return;
      }
      const quietMs = Date.now() - (this.lastOfflineNodeAt || 0);
      const batchFullPause = this.offlineNodesInBatch >= 95 && quietMs >= 1200;
      const idlePause = quietMs >= 4500;
      if (batchFullPause || idlePause) {
        this.offlineBatchSent += 1;
        this.offlineNodesInBatch = 0;
        this.lastOfflineNodeAt = Date.now();
        logger.info(
          { session: this.id, batch: this.offlineBatchSent, totalSeen: this.offlineTotalNodesSeen },
          `📦 [${this.name}] Menguras antrean offline WhatsApp batch #${this.offlineBatchSent} (count=100)...`
        );
        if (typeof this.sock.sendNode === "function") {
          this.sock.sendNode({
            tag: "ib",
            attrs: {},
            content: [{ tag: "offline_batch", attrs: { count: "100" } }]
          }).catch((err) => {
            logger.warn({ session: this.id, err: err?.message }, `[${this.name}] Gagal mengirim offline_batch`);
          });
        }
      }
    }, 1500);
  }

  stopOfflineBatchDrainer() {
    if (this.offlineBatchTimer) {
      clearInterval(this.offlineBatchTimer);
      this.offlineBatchTimer = null;
    }
  }

  clearPendingAcks() {
    if (!this.pendingAckNodes) return;
    for (const entry of this.pendingAckNodes.values()) {
      if (entry?.timer) clearTimeout(entry.timer);
    }
    this.pendingAckNodes.clear();
  }

  /**
   * FIX UPSTREAM BUG @whiskeysockets/baileys@6.7.20-6.7.24 (#1910):
   * Baileys menghapus sendMessageAck(node) dari jalur sukses handleMessage dan mengirim NACK error=487
   * pada pesan offline "Key used already", sehingga server WA menahan pesan offline selamanya &
   * memutus stream setiap 50 menit (Stream Errored (ack)).
   */
  ackMessageNode(msgId, reason = "decrypted") {
    if (!msgId || !this.pendingAckNodes) return;
    const entry = this.pendingAckNodes.get(msgId);
    if (!entry || entry.acked) return;
    entry.acked = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.pendingAckNodes.delete(msgId);
    if (this.sock?.ws?.isOpen && typeof this.sock.sendMessageAck === "function") {
      if (reason === "decrypted") {
        this.msgAckedCount = (this.msgAckedCount || 0) + 1;
      } else {
        this.poisonAckedCount = (this.poisonAckedCount || 0) + 1;
      }
      this.sock.sendMessageAck(entry.node).catch((err) => {
        logger.debug({ session: this.id, msgId, reason, err: err?.message }, "sendMessageAck warning");
      });
    }
  }

  trackMessageForAck(node, myToken) {
    const attrs = node?.attrs || {};
    const msgId = attrs.id;
    const fromJid = String(attrs.from || "");
    if (!msgId || !fromJid || fromJid === "status@broadcast") return;
    const children = Array.isArray(node?.content) ? node.content : [];
    const encChild = children.find(c => c?.tag === "enc");
    // Baileys sudah mengirim ACK langsung untuk msmsg & unavailable tanpa enc
    if (encChild && encChild.attrs?.type === "msmsg") return;
    if (children.some(c => c?.tag === "unavailable") && !encChild) return;

    const existing = this.pendingAckNodes.get(msgId);
    if (existing?.timer) clearTimeout(existing.timer);

    const isOffline = attrs.offline !== undefined;
    // Pesan offline yang gagal dekripsi (Key used already / Invalid PreKey ID) segera di-ACK polos setelah 6d
    // agar dibersihkan permanen dari antrean server WA; pesan live diberi waktu 25d untuk mekanisme retry E2EE.
    const fallbackMs = isOffline ? 6000 : 25000;
    const entry = {
      node,
      offline: isOffline,
      acked: false,
      at: Date.now(),
      timer: setTimeout(() => {
        if (myToken !== this.sockToken) return;
        this.ackMessageNode(msgId, isOffline ? "offline_fallback" : "live_fallback");
      }, fallbackMs)
    };
    this.pendingAckNodes.set(msgId, entry);
    if (this.pendingAckNodes.size > 600) {
      const oldestKey = this.pendingAckNodes.keys().next().value;
      const oldest = this.pendingAckNodes.get(oldestKey);
      if (oldest?.timer) clearTimeout(oldest.timer);
      this.pendingAckNodes.delete(oldestKey);
    }
  }

  /**
   * Pulihkan "Deaf Session" Baileys secara senyap (tanpa spam Telegram & tanpa hapus creds.json).
   * Jika mutex internal Baileys tetap macet setelah soft-refresh, lakukan clean process recycle
   * agar daemon.sh segera menyalakan ulang proses baru yang benar-benar bersih (<15 detik).
   */
  triggerSilentDeafRecovery(reason, forceProcessRecycle = false) {
    const now = Date.now();
    this.deafRecoveries = (this.deafRecoveries || 0) + 1;
    this.lastSilentRefreshAt = now;
    const inboundAgoSec = this.lastInboundAt ? Math.round((now - this.lastInboundAt) / 1000) : null;
    const rawAgoSec = this.lastRawMessageAt ? Math.round((now - this.lastRawMessageAt) / 1000) : null;

    if (forceProcessRecycle) {
      logger.warn(
        { session: this.id, reason, inboundAgoSec, rawAgoSec, pendingRawMessages: this.pendingRawMessages, deafRecoveries: this.deafRecoveries },
        `🔄 [${this.name}] Anti-Deaf: mendeteksi deadlock/deaf persisten (${reason}), melakukan clean process recycle agar mutex Baileys segar...`
      );
      setTimeout(() => process.exit(0), 600);
      return;
    }

    logger.warn(
      { session: this.id, reason, inboundAgoSec, rawAgoSec, pendingRawMessages: this.pendingRawMessages, deafRecoveries: this.deafRecoveries },
      `🔄 [${this.name}] Anti-Deaf: menyegarkan socket WhatsApp secara senyap (${reason}) tanpa scan QR ulang...`
    );
    this.silentReconnect = true;
    this.pendingRawMessages = 0;
    this.stopKeepAlive();
    this.stopBufferFlushGuard();
    this.stopOfflineBatchDrainer();
    this.clearPendingAcks();
    this.isConnected = false;
    this.connectionStatus = "reconnecting";
    this.lastDisconnect = { statusCode: 408, message: `Anti-Deaf silent refresh (${reason})`, at: new Date().toISOString() };
    this.start();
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

        // Pertahankan presence online dengan batas maksimal 1x tiap 3 menit (hindari spam presence ke WA)
        if ((Date.now() - (this.lastPresenceAt || 0)) >= 180000) {
          this.lastPresenceAt = Date.now();
          withTimeout(this.sock.sendPresenceUpdate("available"), 10000, "WA Presence").catch(() => {});
        }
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
  async sendMessageSafe(targetJid, content, timeoutMs = 25000, maxAttempts = 2) {
    let lastErr = null;
    // Hindari dynamic import('link-preview-js') pada pesan teks yang memuat URL (paket opsional tidak dipasang di Termux)
    const safeContent = (content && typeof content === "object" && "text" in content && typeof content.linkPreview === "undefined")
      ? { ...content, linkPreview: null }
      : content;
    // sendMessage bukan operasi idempoten. Timeout/putus koneksi tidak membuktikan
    // pesan gagal terkirim; retry otomatis dapat mengirim pesan yang sama dua kali.
    try {
      if (!this.sock) throw new Error("Socket WhatsApp belum aktif");
      const sent = await withTimeout(this.sock.sendMessage(targetJid, safeContent), timeoutMs, "sendMessage");
      if (sent?.key?.id) {
        markBotOutbound(sent.key.id);
        if (sent.message) saveMessageToCache(sent.key.id, sent.message);
      }
      this.lastPongAt = Date.now();
      this.missedPings = 0;
      return sent;
    } catch (err) {
      lastErr = err;
      logger.warn({ session: this.id, to: targetJid, err: err.message }, `[${this.name}] sendMessage gagal; tidak diulang otomatis untuk mencegah duplikasi`);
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
    if (this.disposed) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Tutup socket lama agar tidak ada dua koneksi bersaing (penyebab QR tidak pernah muncul)
    const myToken = ++this.sockToken;
    this.lastStartAt = Date.now();
    this.stopOfflineBatchDrainer();
    this.clearPendingAcks();
    this.offlineDraining = false;
    this.offlineComplete = false;
    this.offlineBatchSent = 0;
    this.offlineNodesInBatch = 0;
    this.offlineTotalNodesSeen = 0;
    this.lastOfflineNodeAt = 0;
    this.offlinePreview = null;
    this.offlineCompletedCount = null;
    this.consecutiveProbeFails = 0;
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

      const baileysLog = createBaileysLogger(this.id);
      this.sock = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, baileysLog)
        },
        msgRetryCounterCache,
        printQRInTerminal: false,
        logger: baileysLog,
        browser: browserSig,
        syncFullHistory: false, // JANGAN download riwayat lama agar stabil dan hemat RAM
        shouldSyncHistoryMessage: () => false, // Matikan history sync buffer 20 detik agar SyncState langsung Online & tidak menjebak ev.buffer()
        fireInitQueries: false, // Hindari fetchProps(protocol:2) yang selalu timeout 408 di Baileys 6.7.24 (#2477); fetchBlocklist+fetchPrivacySettings dijalankan manual saat open
        markOnlineOnConnect: true, // Pastikan WhatsApp server mencatat status online
        keepAliveIntervalMs: 20000, // Ping Baileys WS setiap 20 detik agar koneksi TCP tidak putus
        connectTimeoutMs: 45000,
        defaultQueryTimeoutMs: 25000, // Batas tegas agar query/prekey inside messageMutex tidak pernah hang 60d
        transactionOpts: { maxCommitRetries: 3, delayBetweenTriesMs: 400 }, // Cegah lock transaksi Signal terlalu lama di Termux
        retryRequestDelayMs: 250,
        generateHighQualityLinkPreview: false,
        emitOwnEvents: true,
        shouldIgnoreJid: (jid) => !jid || jid === "status@broadcast", // Abaikan ratusan status@broadcast terenkripsi agar tidak memicu deadlock messageMutex
        getMessage: async (key) => {
          if (key?.id && messageCache.has(key.id)) {
            return messageCache.get(key.id);
          }
          return undefined;
        }
      });

      // Aktifkan guard pemaksa ev.flush() (fix bug Baileys 6.7.24 event-buffer.js:97)
      this.startBufferFlushGuard(myToken);

      // Lapisan Perbaikan Protokol WhatsApp Web 2026 & Detektor "Deaf Session":
      // 1. Kuras seluruh antrean offline > 100 item via offline_batch (#2810 / waha#2349) agar live push terbuka.
      // 2. ACK stanza top-level <status> (#2858) agar tidak menahan delivery & memutus stream tiap 50 menit.
      // 3. Kembalikan <ack class="message"> untuk pesan terdekripsi & offline poison (#1910).
      if (this.sock.ws && typeof this.sock.ws.on === "function") {
        this.sock.ws.on("frame", (frame) => {
          if (myToken !== this.sockToken) return;
          if (frame && typeof frame === "object" && !(frame instanceof Uint8Array) && frame.attrs && frame.attrs.offline !== undefined) {
            this.lastOfflineNodeAt = Date.now();
            this.offlineNodesInBatch = (this.offlineNodesInBatch || 0) + 1;
            this.offlineTotalNodesSeen = (this.offlineTotalNodesSeen || 0) + 1;
          }
        });
        this.sock.ws.on("CB:ib,,offline_preview", (node) => {
          if (myToken !== this.sockToken) return;
          const previewChild = Array.isArray(node?.content)
            ? node.content.find(c => c?.tag === "offline_preview")
            : null;
          this.offlinePreview = previewChild?.attrs || {};
          this.offlineDraining = true;
          this.offlineComplete = false;
          this.offlineBatchSent = 1; // Baileys sudah mengirim batch #1 bawaan
          this.offlineNodesInBatch = 0;
          this.offlineTotalNodesSeen = 0;
          this.lastOfflineNodeAt = Date.now();
          logger.info(
            { session: this.id, preview: this.offlinePreview },
            `📦 [${this.name}] Menerima offline_preview dari WhatsApp, memantau pengurasan antrean offline...`
          );
          this.startOfflineBatchDrainer(myToken);
        });
        this.sock.ws.on("CB:ib,,offline", (node) => {
          if (myToken !== this.sockToken) return;
          const offlineChild = Array.isArray(node?.content)
            ? node.content.find(c => c?.tag === "offline")
            : null;
          const count = Number(offlineChild?.attrs?.count || 0);
          this.offlineDraining = false;
          this.offlineComplete = true;
          this.offlineCompletedCount = count;
          this.stopOfflineBatchDrainer();
          this.lastAnyServerPushAt = Date.now();
          logger.info(
            { session: this.id, count, batches: this.offlineBatchSent, seen: this.offlineTotalNodesSeen },
            `✅ [${this.name}] Antrean offline WhatsApp tuntas (${count} item, ${this.offlineBatchSent} batch) — jalur pesan real-time AKTIF!`
          );
          setTimeout(() => {
            if (myToken === this.sockToken && this.sock?.ev?.isBuffering?.()) {
              this.sock.ev.flush();
              this.bufferFlushCount = (this.bufferFlushCount || 0) + 1;
            }
          }, 300);
        });
        // FIX Baileys #2858: ACK stanza <status> top-level agar server WA tidak membekukan aliran pesan & memutus koneksi tiap 50 menit
        this.sock.ws.on("CB:status", (node) => {
          if (myToken !== this.sockToken) return;
          this.lastAnyServerPushAt = Date.now();
          this.statusAckedCount = (this.statusAckedCount || 0) + 1;
          if (typeof this.sock?.sendMessageAck === "function") {
            this.sock.sendMessageAck(node).catch((err) => {
              logger.debug({ session: this.id, err: err?.message }, "CB:status ack warning");
            });
          }
        });
        this.sock.ws.on("CB:message", (node) => {
          if (myToken !== this.sockToken) return;
          const attrs = node?.attrs || {};
          const fromJid = String(attrs.from || "");
          if (fromJid === "status@broadcast") return;
          const ts = Date.now();
          this.lastRawMessageAt = ts;
          this.lastAnyServerPushAt = ts;
          // Lacak node pesan untuk pengiriman <ack class="message"> yang hilang di Baileys 6.7.24 (#1910)
          this.trackMessageForAck(node, myToken);
          // Hanya hitung pesan real-time online (bukan batch offline saat baru connect) sebagai indikator deadlock mutex
          if (attrs.offline === undefined && this.connectedAt && (ts - this.connectedAt) > 15000) {
            this.pendingRawMessages = (this.pendingRawMessages || 0) + 1;
          }
          const encTypes = Array.isArray(node?.content)
            ? node.content.map(c => c?.tag === "enc" ? `enc:${c?.attrs?.type || "?"}` : String(c?.tag || "?")).slice(0, 6)
            : [];
          recordRawMessage({
            session: this.id,
            id: attrs.id || null,
            from: fromJid || null,
            participant: attrs.participant || null,
            type: attrs.type || null,
            offline: attrs.offline ?? null,
            t: attrs.t || null,
            children: encTypes
          });
        });
        this.sock.ws.on("CB:receipt", () => {
          if (myToken !== this.sockToken) return;
          this.lastAnyServerPushAt = Date.now();
        });
        this.sock.ws.on("CB:notification", () => {
          if (myToken !== this.sockToken) return;
          this.lastAnyServerPushAt = Date.now();
        });
      }
      this.sock.ev.on("messages.update", () => {
        if (myToken !== this.sockToken) return;
        this.lastAnyServerPushAt = Date.now();
      });
      this.sock.ev.on("message-receipt.update", () => {
        if (myToken !== this.sockToken) return;
        this.lastAnyServerPushAt = Date.now();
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
          this.stopBufferFlushGuard();
          this.stopOfflineBatchDrainer();
          this.clearPendingAcks();
          this.offlineDraining = false;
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

          if (wasConnected && !this.silentReconnect && statusCode !== 515 && statusCode !== DisconnectReason.restartRequired) {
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
              this.silentReconnect = false;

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
            this.currentQr = null;
            this.currentQrBuffer = null;
            try {
              fs.rmSync(this.dir, { recursive: true, force: true });
              fs.mkdirSync(this.dir, { recursive: true });
            } catch {}
            // Untuk sesi sekunder (bot2) yang tidak pernah dipairing, berhenti idle agar tidak spam QR tiap 20 detik
            if (this.id !== "default") {
              this.connectionStatus = "idle";
              this.sock = null;
              logger.info({ session: this.id }, `[${this.name}] QR scan selesai tanpa pairing — masuk mode idle (siap diaktifkan saat diminta QR).`);
              return;
            }
            logger.info({ session: this.id }, `[${this.name}] QR scan kedaluwarsa. Menyiapkan QR baru...`);
            this.reconnectTimer = setTimeout(() => this.start(), 2000);
            return;
          }

          // 4. Kasus default
          const defaultDelay = statusCode === 405
            ? Math.min(30000, 4000 * Math.max(1, this.consecutive405))
            : 4000;
          this.reconnectTimer = setTimeout(() => this.start(), defaultDelay);
        } else if (connection === "open") {
          const nowOpen = Date.now();
          const wasSilent = Boolean(this.silentReconnect);
          this.silentReconnect = false;
          this.isConnected = true;
          this.connectedAt = nowOpen;
          this.lastAnyServerPushAt = nowOpen;
          this.pendingRawMessages = 0;
          this.consecutiveProbeFails = 0;
          this.currentQr = null;
          this.currentQrBuffer = null;
          this.connectionStatus = "connected";
          this.logoutAttempts = 0;
          this.consecutive405 = 0;
          this.lastDisconnect = null;
          if (this.waVersion) lastGoodWaVersion = this.waVersion;

          // Jalankan init queries yang valid (blocklist + privacy) tanpa fetchProps(protocol:2) yg selalu 408 (#2477)
          Promise.allSettled([
            typeof this.sock.fetchBlocklist === "function" ? withTimeout(this.sock.fetchBlocklist(), 10000, "fetchBlocklist") : null,
            typeof this.sock.fetchPrivacySettings === "function" ? withTimeout(this.sock.fetchPrivacySettings(), 10000, "fetchPrivacySettings") : null
          ]).catch(() => {});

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

          logger.info({ session: this.id, connectedUser: this.connectedUser, silent: wasSilent }, `🎉 [${this.name}] WhatsApp berhasil terhubung & stabil! (+${phone})`);

          await notifyWorker({
            event: "connected",
            session: this.id,
            sessionName: this.name,
            phone,
            lid,
            id: rawUserId,
            name: this.connectedUser.name,
            silent: wasSilent
          });

          // Backup kredensial ke D1 saat koneksi berhasil dibuka
          this.debounceBackupCreds();
        }
      });

      // Menerima pesan masuk dari pengguna WhatsApp untuk sesi ini
      this.sock.ev.on("messages.upsert", async (upsertEvent) => {
        if (myToken !== this.sockToken) return; // abaikan event dari socket lama
        const nowMsg = Date.now();
        this.lastInboundAt = nowMsg;
        this.lastAnyServerPushAt = nowMsg;
        this.lastPongAt = nowMsg;
        this.missedPings = 0;
        this.pendingRawMessages = 0;
        this.deafRecoveries = 0;
        this.consecutiveProbeFails = 0;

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
          // Segera kirim <ack class="message"> polos untuk setiap pesan yang berhasil didekripsi (#1910)
          if (m.message && m.key?.id) {
            this.ackMessageNode(m.key.id, "decrypted");
          }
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
              if (evType === "notify") {
                this.stub2Count = (this.stub2Count || 0) + 1;
              }
              recordUpsert({ session: this.id, step: "ciphertext_stub_waiting_retry", type: evType, id: m.key?.id, fromMe: Boolean(m.key?.fromMe), stub2Count: this.stub2Count || 0 });
              const now = Date.now();
              if (evType === "notify" && this.stub2Count >= 10 && (!this.lastAutoRepairAt || (now - this.lastAutoRepairAt) > 1800000)) {
                this.lastAutoRepairAt = now;
                this.stub2Count = 0;
                logger.warn({ session: this.id }, `[${this.name}] Terdeteksi 10x gagal dekripsi live (stub2) berturut-turut, menjalankan auto-repair sesi Signal...`);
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
          file.startsWith("sender-key-")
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
    this.stopBufferFlushGuard();
    this.stopOfflineBatchDrainer();
    this.clearPendingAcks();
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
    this.stopBufferFlushGuard();
    this.stopOfflineBatchDrainer();
    this.clearPendingAcks();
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

// ==========================================
// SESI DINAMIS PER-KLIEN (CS AI Portal Klien): ID "cs_<tenantId>", dir sessions/<id>
// ==========================================
const TENANT_SESSION_ID_RE = /^cs_[A-Za-z0-9_-]{3,40}$/;
const TENANT_SESSIONS_DIR = path.join(__dirname, "sessions");

function isTenantSessionId(id) {
  return typeof id === "string" && TENANT_SESSION_ID_RE.test(id);
}

function tenantSessionMetaPath(id) {
  return path.join(TENANT_SESSIONS_DIR, id, "meta.json");
}

function registerTenantSession(id, name) {
  if (!isTenantSessionId(id)) return null;
  if (sessions.has(id)) return sessions.get(id);
  const dir = path.join(TENANT_SESSIONS_DIR, id);
  const sess = new WhatsAppSession({ id, name: name || id, dir });
  sessions.set(id, sess);
  try {
    fs.writeFileSync(tenantSessionMetaPath(id), JSON.stringify({ id, name: sess.name }));
  } catch {}
  return sess;
}

// Pulihkan sesi klien yang tersimpan di disk saat gateway restart
try {
  if (fs.existsSync(TENANT_SESSIONS_DIR)) {
    for (const entry of fs.readdirSync(TENANT_SESSIONS_DIR)) {
      if (!isTenantSessionId(entry)) continue;
      let name = entry;
      try {
        name = JSON.parse(fs.readFileSync(tenantSessionMetaPath(entry), "utf8")).name || entry;
      } catch {}
      registerTenantSession(entry, name);
    }
  }
} catch (err) {
  logger.warn({ err: err?.message }, "Gagal memuat sesi klien tersimpan");
}

// Sesi tanpa parameter (admin) tidak boleh jatuh ke sesi milik klien
function isAdminSession(s) {
  return !isTenantSessionId(s.id);
}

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
  const supplied = Buffer.from(String(req.headers["x-gateway-secret"] || ""));
  const expected = Buffer.from(GATEWAY_SECRET);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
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
  // Cek kesehatan sesi aktif (batasi presence update maksimal 1x tiap 3 menit agar tidak spam WA setiap 15d)
  for (const s of sessions.values()) {
    if (s.isConnected && s.sock) {
      const wsState = s.getWsReadyState();
      if (wsState !== null && wsState !== 1) {
        logger.warn({ session: s.id, wsState }, `[${s.name}] /ping mendeteksi WebSocket mati (state=${wsState}), memulihkan...`);
        s.stopKeepAlive();
        s.isConnected = false;
        s.connectionStatus = "reconnecting";
        s.start();
      } else if ((now - (s.lastPresenceAt || 0)) >= 180000) {
        s.lastPresenceAt = now;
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
      lastPongAgoSec: s.lastPongAt ? Math.round((now - s.lastPongAt) / 1000) : null,
      lastInboundAgoSec: s.lastInboundAt ? Math.round((now - s.lastInboundAt) / 1000) : null,
      pendingRawMessages: s.pendingRawMessages || 0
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
    const all = Array.from(sessions.values()).filter(isAdminSession);
    sess = all.find(s => !s.isConnected && s.currentQrBuffer) ||
           all.find(s => !s.isConnected) ||
           sessions.get("default");
  }

  if (sess.isConnected) {
    return res.status(400).send(`${sess.name} sudah terhubung (+${sess.connectedUser?.phone}). Tidak memerlukan scan QR.`);
  }

  // Pastikan sesi benar-benar berjalan; jika idle/macet >25 detik tanpa QR, mulai ulang bersih
  const stuckMs = Date.now() - (sess.lastStartAt || 0);
  if (!sess.currentQr && !sess.currentQrBuffer) {
    if (!sess.sock || sess.connectionStatus === "idle" || sess.connectionStatus === "disconnected" || sess.connectionStatus === "initializing") {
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
    const all = Array.from(sessions.values()).filter(isAdminSession);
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

  if (!sess.currentQr && (!sess.sock || sess.connectionStatus === "idle" || sess.connectionStatus === "disconnected" || sess.connectionStatus === "initializing")) {
    sess.start();
    for (let i = 0; i < 12 && !sess.currentQr && !sess.isConnected; i++) {
      await new Promise(r => setTimeout(r, 500));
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
 * Baca baris log terakhir untuk diagnostik gateway (menyaring dump internal SessionEntry/Buffer agar bersih & aman)
 */
app.get("/logs", requireSecret, (req, res) => {
  try {
    const maxLines = Math.max(20, Math.min(500, parseInt(req.query.lines || "120", 10) || 120));
    const possiblePaths = [
      path.join(process.env.HOME || "/data/data/com.termux/files/home", "wa-gateway", "gateway.log"),
      path.join(__dirname, "gateway.log"),
      path.join(process.cwd(), "gateway.log")
    ];
    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        const content = fs.readFileSync(p, "utf8");
        const rawLines = content.trim().split("\n");
        const cleaned = [];
        let skipSignalBlock = false;
        for (const line of rawLines) {
          if (/^(?:Closing|Opening|Removing old closed|Migrating)\s+(?:open\s+)?session:/i.test(line) || line.includes("SessionEntry {")) {
            skipSignalBlock = true;
            continue;
          }
          if (skipSignalBlock) {
            if (line.trim() === "}") {
              skipSignalBlock = false;
            }
            continue;
          }
          if (/<Buffer\s+[0-9a-f\s]+>/i.test(line) || /^\s*(?:privKey|pubKey|rootKey|baseKey|remoteIdentityKey|ephemeralKeyPair|pendingPreKey|currentRatchet|indexInfo|_chains):/i.test(line)) {
            continue;
          }
          cleaned.push(line);
        }
        return res.type("text/plain").send(cleaned.slice(-maxLines).join("\n"));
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
    baileysPkgVersion: getBaileysPackageVersion(),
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
      connectedAgoSec: s.connectedAt ? Math.round((now - s.connectedAt) / 1000) : null,
      lastPongAgoSec: s.lastPongAt ? Math.round((now - s.lastPongAt) / 1000) : null,
      lastInboundAgoSec: s.lastInboundAt ? Math.round((now - s.lastInboundAt) / 1000) : null,
      lastRawMessageAgoSec: s.lastRawMessageAt ? Math.round((now - s.lastRawMessageAt) / 1000) : null,
      lastAnyServerPushAgoSec: s.lastAnyServerPushAt ? Math.round((now - s.lastAnyServerPushAt) / 1000) : null,
      pendingRawMessages: s.pendingRawMessages || 0,
      deafRecoveries: s.deafRecoveries || 0,
      evIsBuffering: Boolean(s.sock?.ev?.isBuffering?.()),
      bufferFlushCount: s.bufferFlushCount || 0,
      offlineSync: {
        draining: Boolean(s.offlineDraining),
        complete: Boolean(s.offlineComplete),
        batchesSent: s.offlineBatchSent || 0,
        totalNodesSeen: s.offlineTotalNodesSeen || 0,
        completedCount: s.offlineCompletedCount,
        preview: s.offlinePreview
      },
      ackStats: {
        msgAcked: s.msgAckedCount || 0,
        statusAcked: s.statusAckedCount || 0,
        poisonAcked: s.poisonAckedCount || 0,
        pendingAcks: s.pendingAckNodes ? s.pendingAckNodes.size : 0
      },
      authStats: getSafeAuthStats(s.dir),
      lastDisconnect: s.lastDisconnect
    })),
    recentRawMessages: recentRawMessages.slice(-15),
    recentBaileysLogs: recentBaileysLogs.slice(-25),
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

  const { to, text, jid: explicitJid, noRetry } = req.body;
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
    const result = await sess.sendMessageSafe(targetJid, { text: String(text) }, 25000, noRetry ? 1 : 2);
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
    const resp = await fetch(`${workerBase}/wa/files/index.js`, {
      signal: AbortSignal.timeout(20000)
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} saat mengunduh update`);
    const newCode = await resp.text();
    if (newCode && newCode.length > 10000 && newCode.includes("@whiskeysockets/baileys")) {
      fs.writeFileSync(__filename, newCode, "utf8");
      res.json({ ok: true, message: "Gateway berhasil diperbarui! Memulai ulang proses..." });
      logger.info("Gateway index.js diperbarui dari worker. Memulai ulang...");
      setTimeout(() => process.exit(0), 1000);
      return;
    }
    res.status(500).json({ ok: false, error: "Isi file update tidak valid atau terpotong" });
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
 * Buat sesi WhatsApp baru untuk klien CS AI (idempoten)
 */
app.post("/sessions/create", requireSecret, (req, res) => {
  const id = String(req.body?.id || "");
  if (!isTenantSessionId(id)) {
    return res.status(400).json({ ok: false, error: "ID sesi tidak valid (format: cs_<id>)." });
  }
  const existed = sessions.has(id);
  const sess = registerTenantSession(id, String(req.body?.name || id).slice(0, 60));
  res.json({ ok: true, id: sess.id, existed, connected: sess.isConnected });
});

/**
 * Hapus sesi klien (logout dari WhatsApp + hapus file kredensial)
 */
app.post("/sessions/delete", requireSecret, async (req, res) => {
  const id = String(req.body?.id || "");
  if (!isTenantSessionId(id)) {
    return res.status(400).json({ ok: false, error: "ID sesi tidak valid." });
  }
  const sess = sessions.get(id);
  if (sess) {
    try {
      sess.stopKeepAlive();
      sess.stopBufferFlushGuard();
      sess.stopOfflineBatchDrainer();
      sess.clearPendingAcks();
      if (sess.reconnectTimer) clearTimeout(sess.reconnectTimer);
      sess.disposed = true;
      sess.sockToken++;
      try { await sess.sock?.logout?.(); } catch {}
      try { sess.sock?.end?.(new Error("Sesi klien dihapus")); } catch {}
    } catch {}
    sessions.delete(id);
  }
  try {
    fs.rmSync(path.join(TENANT_SESSIONS_DIR, id), { recursive: true, force: true });
  } catch {}
  res.json({ ok: true, id });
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
    if (s.id === "default" || s.hasSavedSession() || s.isConnected) {
      s.restart();
    }
  }
  res.json({ ok: true, message: "Semua sesi WhatsApp aktif sedang direstart." });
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
  // Coba baca gateway sebenarnya dari tabel routing Linux/Android Termux (untuk kasus gateway .254 atau bukan .1)
  if (wifiIface) {
    try {
      const routeOut = execFileSync("ip", ["route", "show", "dev", wifiIface], { timeout: 1500, encoding: "utf8" });
      const gm = routeOut.match(/default\s+via\s+(\d+\.\d+\.\d+\.\d+)/);
      if (gm && isAllowedModemHost(gm[1])) guessedGateway = gm[1];
    } catch {}
  }
  return {
    onWifi: Boolean(wifiIp),
    wifiIface,
    wifiIp,
    guessedGateway,
    allPrivate,
    cellularOnly: !wifiIp && cellularOnly
  };
}

// Cache bind IP Wi-Fi (wlan0) per target host jika Android memiliki dual Wi-Fi + Data Seluler
const activeModemBindMap = new Map();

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
  const maxRedirects = Number(opts.followRedirects ? (opts.maxRedirects ?? 2) : 0);
  const attemptReq = (curUrl, curCookies, hopsLeft, useLegacyTls) => new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(curUrl);
    } catch (e) {
      return reject(new Error("URL modem tidak valid"));
    }
    if (!isAllowedModemHost(parsed.hostname)) {
      return reject(new Error(`Host '${parsed.hostname}' ditolak: hanya IP/domain jaringan Wi-Fi lokal (LAN) yang diizinkan.`));
    }

    const isHttps = parsed.protocol === "https:";
    const mod = isHttps ? https : http;
    const jar = { ...(curCookies || {}) };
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

    const bindIp = opts.localAddress !== undefined
      ? opts.localAddress
      : (activeModemBindMap.get(parsed.hostname) || "");

    const legacySslOpts = isHttps
      ? (useLegacyTls
        ? {
            rejectUnauthorized: false,
            minVersion: "TLSv1",
            ciphers: "DEFAULT:@SECLEVEL=0",
            secureOptions: (crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT || 0) | (crypto.constants.SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION || 0)
          }
        : {
            rejectUnauthorized: false,
            secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT || 0
          })
      : {};

    const reqOpts = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: opts.method || "GET",
      headers,
      timeout: opts.timeoutMs || 8000,
      ...(bindIp ? { localAddress: bindIp } : {}),
      ...legacySslOpts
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
        const status = res.statusCode || 0;
        const loc = res.headers?.location;
        if (hopsLeft > 0 && [301, 302, 303, 307, 308].includes(status) && loc) {
          try {
            const nextUrl = new URL(loc, curUrl).toString();
            const nextParsed = new URL(nextUrl);
            if (nextParsed.hostname === parsed.hostname) {
              return attemptReq(nextUrl, jar, hopsLeft - 1, useLegacyTls).then(resolve, reject);
            }
          } catch {}
        }
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          status,
          headers: res.headers,
          body: text,
          cookies: jar,
          url: curUrl
        });
      });
    });

    req.on("timeout", () => {
      req.destroy(new Error(`Modem tidak merespons dalam ${opts.timeoutMs || 8000}ms`));
    });
    req.on("error", (err) => {
      // Jika OpenSSL tidak menerima @SECLEVEL=0, coba ulang dengan TLS standar rejectUnauthorized:false
      if (isHttps && useLegacyTls && /cipher|seclevel|ssl|tls/i.test(String(err.message || ""))) {
        return attemptReq(curUrl, curCookies, hopsLeft, false).then(resolve, reject);
      }
      reject(err);
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });

  return attemptReq(urlStr, opts.cookies || {}, maxRedirects, true);
}

function quickTcpProbe(host, port, timeoutMs = 2200, localAddress = "") {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve({ ok, port, localAddress });
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
    try {
      const connectOpts = { host, port };
      if (localAddress) connectOpts.localAddress = localAddress;
      sock.connect(connectOpts);
    } catch {
      finish(false);
    }
  });
}

function measureTcpLatency(host, port = 80, count = 3, timeoutMs = 3000) {
  return new Promise(async (resolve) => {
    const samples = [];
    let lost = 0;
    const bindIp = activeModemBindMap.get(host) || "";
    for (let i = 0; i < count; i++) {
      const start = Date.now();
      const probe = await quickTcpProbe(host, port, timeoutMs, bindIp);
      if (probe.ok) samples.push(Date.now() - start);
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

async function detectModemBrand(baseUrl, localNet = null) {
  const parsedInit = new URL(baseUrl);
  const host = parsedInit.hostname;
  const initProto = parsedInit.protocol === "https:" ? "https" : "http";
  const initPort = parsedInit.port ? Number(parsedInit.port) : (initProto === "https" ? 443 : 80);

  // Fast parallel TCP port check (port pilihan + 80, 443, 8080, 8443), coba rute default & ikat ke IP Wi-Fi (wlan0) jika ada
  const portsToCheck = [...new Set([initPort, 80, 443, 8080, 8443])];
  const bindCandidates = [""];
  if (localNet?.wifiIp) bindCandidates.push(localNet.wifiIp);

  const tcpTasks = [];
  for (const bp of bindCandidates) {
    for (const p of portsToCheck) {
      tcpTasks.push(quickTcpProbe(host, p, 2200, bp));
    }
  }
  const tcpResults = await Promise.all(tcpTasks);
  const openHits = tcpResults.filter(r => r.ok);

  // Urutkan kandidat URL yang benar-benar terbuka di port TCP-nya (prioritaskan port & protokol pilihan pengguna)
  const candidateAttempts = [];
  const pushAttempt = (proto, port, localAddr) => {
    const portSuf = ((proto === "http" && port === 80) || (proto === "https" && port === 443)) ? "" : `:${port}`;
    const u = `${proto}://${host}${portSuf}`;
    if (!candidateAttempts.some(c => c.url === u && c.localAddress === localAddr)) {
      candidateAttempts.push({ url: u, proto, port, localAddress: localAddr });
    }
  };

  if (openHits.length > 0) {
    // Prioritaskan kecocokan port awal dulu, lalu 80/443, lalu 8080/8443
    openHits.sort((a, b) => {
      const score = (x) => (x.port === initPort ? 0 : (x.port === 80 ? 1 : (x.port === 443 ? 2 : 3))) * 10 + (x.localAddress ? 1 : 0);
      return score(a) - score(b);
    });
    for (const hit of openHits) {
      const preferredProto = (hit.port === 443 || hit.port === 8443) ? "https" : (hit.port === initPort ? initProto : "http");
      const altProto = preferredProto === "https" ? "http" : "https";
      pushAttempt(preferredProto, hit.port, hit.localAddress);
      pushAttempt(altProto, hit.port, hit.localAddress);
    }
  } else {
    // Fallback langsung jika TCP probe diblokir sementara
    pushAttempt(initProto, initPort, "");
    pushAttempt(initProto === "https" ? "http" : "https", initProto === "https" ? 80 : 443, "");
  }

  let res = null;
  let activeBase = baseUrl;
  let activeProto = initProto;
  let activePort = "";
  let lastErr = null;

  for (const cand of candidateAttempts.slice(0, 6)) {
    try {
      res = await modemHttp(`${cand.url}/`, {
        timeoutMs: 4500,
        localAddress: cand.localAddress,
        followRedirects: true
      });
      // Tolak respon 400 "plain HTTP sent to HTTPS port" agar otomatis lanjut ke protokol yang benar
      if (res.status === 400 && /plain http.*https|sent to https port|ssl required/i.test(res.body || "")) {
        lastErr = new Error("Port membutuhkan HTTPS");
        res = null;
        continue;
      }
      activeBase = cand.url;
      activeProto = cand.proto;
      activePort = ((cand.proto === "http" && cand.port === 80) || (cand.proto === "https" && cand.port === 443)) ? "" : String(cand.port);
      if (cand.localAddress) activeModemBindMap.set(host, cand.localAddress);
      else activeModemBindMap.delete(host);
      break;
    } catch (e) {
      lastErr = e;
    }
  }

  if (!res) {
    throw lastErr || new Error("Port web modem (80/443/8080/8443) tidak merespons");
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
    activeProtocol: activeProto,
    activePort,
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

// --- ADAPTER 3: HUAWEI ONT (HG8245H / EG8145V5 / HG8145V5 / HG8245W5) ---
const huaweiOntAdapter = {
  async login(baseUrl, username, password, probe = null) {
    let cookies = { ...(probe?.initialCookies || {}), "body:Language:english:id": "-1" };
    try {
      // Ambil x.X_HW_Token dari GetRandCount.asp (coba POST lalu GET, bersihkan BOM UTF-8)
      let rand = "";
      for (const method of ["POST", "GET"]) {
        try {
          const randRes = await modemHttp(`${baseUrl}/asp/GetRandCount.asp`, {
            method,
            cookies,
            headers: { "Referer": `${baseUrl}/`, "X-Requested-With": "XMLHttpRequest" }
          });
          cookies = { ...cookies, ...randRes.cookies };
          const cleaned = String(randRes.body || "").replace(/^\uFEFF/, "").replace(/<[^>]*>/g, "").trim();
          if (cleaned && cleaned.length >= 4 && cleaned.length <= 128 && !/\s/.test(cleaned)) {
            rand = cleaned;
            break;
          }
        } catch {}
      }
      if (!rand && probe?.initialBody) {
        rand = probe.initialBody.match(/Onttoken["']?\s*[:=]\s*["']([^"']+)["']/i)?.[1]
          || probe.initialBody.match(/name=["']x\.X_HW_Token["'][^>]*value=["']([^"']+)["']/i)?.[1]
          || "";
      }

      const b64Pass = Buffer.from(String(password || "")).toString("base64");
      const shaPass = crypto.createHash("sha256").update(String(password || "")).digest("hex");
      const attempts = [
        { PassWord: b64Pass, label: "Base64" },
        { PassWord: shaPass, label: "SHA-256" }
      ];

      for (const att of attempts) {
        const form = new URLSearchParams({
          UserName: username,
          PassWord: att.PassWord,
          Language: "english",
          "x.X_HW_Token": rand
        });
        const lres = await modemHttp(`${baseUrl}/login.cgi`, {
          method: "POST",
          cookies,
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Referer": `${baseUrl}/`,
            "Origin": baseUrl
          },
          body: form.toString()
        });
        cookies = { ...cookies, ...lres.cookies };
        const loc = String(lres.headers?.location || "");
        const hasSessionCookie = Object.keys(cookies).some(k => /cookie|session|sid|hw/i.test(k) && k !== "body:Language:english:id");
        const loginRejected = /login\.asp|incorrect|invalid|errcode|errortype|fail/i.test(`${loc} ${lres.body.slice(0, 1500)}`);
        if ((lres.status === 200 || lres.status === 302) && (hasSessionCookie || /index\.asp|mainpage/i.test(`${loc} ${lres.body}`)) && !loginRejected) {
          return { ok: true, proto: "huawei_ont", cookies, message: `Login Huawei ONT (${att.label}) berhasil!` };
        }
      }
      return { ok: false, proto: "huawei_ont", cookies, message: "Login Huawei ONT ditolak — cek username/password (contoh umum: admin/admin, telecomadmin/admintelecom, atau user/user1234)." };
    } catch (e) {
      return { ok: false, proto: "huawei_ont", cookies, message: `Gagal login Huawei ONT: ${e.message}` };
    }
  },
  async getStatus(baseUrl, cookies, _proto, probe = null) {
    const info = { brand: "Huawei ONT", model: probe?.modelGuess || "Huawei ONT", clients: [], wifi: {} };
    try {
      const dev = await modemHttp(`${baseUrl}/html/ssmp/deviceinfo/deviceinfo.asp`, { cookies });
      const mdl = dev.body.match(/ModelName["']?\s*[:=]\s*["']([^"']+)["']/i)?.[1]
        || dev.body.match(/Description["']?\s*[:=]\s*["']([^"']+)["']/i)?.[1];
      if (mdl) info.model = mdl.trim();
    } catch {}
    try {
      const opt = await modemHttp(`${baseUrl}/html/amp/opticinfo/opticinfo.asp`, { cookies });
      const rx = opt.body.match(/rxPower["']?\s*[:=]\s*["']?(-?\d+(?:\.\d+)?)/i)?.[1];
      const tx = opt.body.match(/txPower["']?\s*[:=]\s*["']?(-?\d+(?:\.\d+)?)/i)?.[1];
      const temp = opt.body.match(/temperature["']?\s*[:=]\s*["']?(-?\d+(?:\.\d+)?)/i)?.[1];
      if (rx || tx) info.optical = { rxPowerDbm: rx ? Number(rx) : null, txPowerDbm: tx ? Number(tx) : null, tempC: temp ? Number(temp) : null };
    } catch {}
    try {
      const lan = await modemHttp(`${baseUrl}/html/bbsp/common/GetLanUserDevInfo.asp`, { cookies });
      const matches = [...String(lan.body || "").matchAll(/new\s+USERDevice\s*\(([^)]+)\)/gi)];
      for (const m of matches.slice(0, 40)) {
        const fields = [...m[1].matchAll(/"([^"]*)"/g)].map(x => x[1]);
        const ip = fields.find(f => /^\d+\.\d+\.\d+\.\d+$/.test(f)) || "";
        const mac = fields.find(f => /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(f)) || "";
        const name = fields.find(f => f && f !== ip && f !== mac && !/^(online|offline|eth|wifi|auto|\d+)$/i.test(f) && f.length <= 40) || "Perangkat";
        if (ip || mac) info.clients.push({ name, ip, mac });
      }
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
    const probe = await detectModemBrand(target.baseUrl, localNet);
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
      activeProtocol: probe.activeProtocol || target.protocol,
      activePort: probe.activePort || "",
      detectedBrand: probe.brand,
      activeBrand: chosenBrand,
      modelGuess: probe.modelGuess,
      pageTitle: probe.pageTitle,
      loginOk: Boolean(loginResult?.ok),
      loginProto: loginResult?.proto || null,
      loginMessage: loginResult?.message || "Modem berhasil dijangkau di jaringan Wi-Fi lokal."
    });
  } catch (err) {
    let suggestedGateway = "";
    let suggestedBaseUrl = "";
    if (localNet.onWifi && localNet.guessedGateway && localNet.guessedGateway !== target.host) {
      try {
        const altProbe = await detectModemBrand(`http://${localNet.guessedGateway}`, localNet);
        if (altProbe?.reachable) {
          suggestedGateway = localNet.guessedGateway;
          suggestedBaseUrl = altProbe.activeBaseUrl;
        }
      } catch {}
    }
    const diagParts = [];
    if (!localNet.onWifi) {
      diagParts.push("HP Termux sedang tidak terhubung ke Wi-Fi (memakai data seluler), sehingga IP modem lokal tidak dapat dijangkau.");
    } else {
      diagParts.push(`Modem di ${target.baseUrl} tidak dapat dijangkau (${err.message}).`);
      diagParts.push(`IP Wi-Fi HP Termux saat ini: ${localNet.wifiIp || "-"} (Gateway: ${localNet.guessedGateway || "-"}).`);
      if (suggestedGateway) {
        diagParts.push(`Gateway Wi-Fi lokal yang AKTIF terdeteksi di ${suggestedBaseUrl}!`);
      } else if (localNet.guessedGateway && localNet.guessedGateway !== target.host) {
        diagParts.push(`Subnet Wi-Fi HP berbeda dengan ${target.host}. Pastikan HP tersambung langsung ke Wi-Fi modem tersebut (atau matikan Data Seluler sementara jika Android memblokir routing LAN).`);
      } else {
        diagParts.push("Pastikan halaman admin web modem aktif di Wi-Fi lokal, atau coba matikan Data Seluler di HP sementara saat tes login.");
      }
    }
    return res.json({
      ok: false,
      localNet,
      host: target.host,
      suggestedGateway,
      suggestedBaseUrl,
      awayFromWifi: !localNet.onWifi,
      error: diagParts.join("\n")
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
    const probe = await detectModemBrand(target.baseUrl, localNet);
    const chosenBrand = req.body?.brand && req.body.brand !== "auto" ? req.body.brand : probe.brand;
    const adapter = pickModemAdapter(chosenBrand);
    const effectivePort = Number(probe.activePort) || (probe.activeProtocol === "https" ? 443 : 80);

    const [loginResult, netQuality] = await Promise.all([
      (req.body?.username || req.body?.password)
        ? adapter.login(probe.activeBaseUrl, req.body.username || "", req.body.password || "", probe)
        : Promise.resolve({ ok: false, proto: "no_creds", cookies: {}, message: "Kredensial login modem belum diisi." }),
      measureConnectionQuality(target.host, effectivePort)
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
      activeProtocol: probe.activeProtocol || target.protocol,
      activePort: probe.activePort || "",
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
        : `Tidak dapat menjangkau modem ${target.baseUrl} dari Wi-Fi ${localNet.wifiIp || "-"} (Gateway: ${localNet.guessedGateway || "-"}): ${err.message}`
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

    const probe = await detectModemBrand(target.baseUrl, localNet);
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

// ==========================================
// UNIVERSAL MULTI-BRAND CCTV MONITOR & AI SECURITY PATROL
// Mendukung semua merek CCTV di jaringan Wi-Fi lokal (LAN):
// TP-Link Tapo, Hikvision/HiLook, Dahua/Imou, EZVIZ, Reolink,
// V380/Bardi/Tuya ONVIF, Xiaomi/Yi, IP Webcam/ESP32-CAM, NVR/DVR & ONVIF Universal.
// ==========================================

let cachedFfmpegPath = null;
let cachedFfmpegCheckedAt = 0;

function findFfmpegBinary(forceRefresh = false) {
  if (!forceRefresh && cachedFfmpegCheckedAt && (Date.now() - cachedFfmpegCheckedAt) < 5 * 60 * 1000) {
    return cachedFfmpegPath;
  }
  cachedFfmpegCheckedAt = Date.now();
  const candidates = [
    "/data/data/com.termux/files/usr/bin/ffmpeg",
    "/usr/bin/ffmpeg",
    "/usr/local/bin/ffmpeg"
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        cachedFfmpegPath = p;
        return p;
      }
    } catch {}
  }
  try {
    const out = execFileSync("which", ["ffmpeg"], { encoding: "utf8", timeout: 2500 }).trim();
    if (out) {
      cachedFfmpegPath = out;
      return out;
    }
  } catch {}
  cachedFfmpegPath = null;
  return null;
}

function isAllowedCctvUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (!["http:", "https:", "rtsp:", "rtsps:"].includes(u.protocol)) return false;
    return isAllowedModemHost(u.hostname);
  } catch {
    return false;
  }
}

function injectUrlCredentials(rawUrl, username, password) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (!u.username && username) {
      u.username = String(username);
      if (password !== undefined && password !== null) u.password = String(password);
    }
    return u.toString();
  } catch {
    return String(rawUrl || "").trim();
  }
}

function buildDigestAuthHeader(wwwAuth, method, uriPath, username, password) {
  const getParam = (name) => {
    const m = wwwAuth.match(new RegExp(`${name}="([^"]+)"`, "i")) || wwwAuth.match(new RegExp(`${name}=([^,\\s]+)`, "i"));
    return m ? m[1] : "";
  };
  const realm = getParam("realm");
  const nonce = getParam("nonce");
  const opaque = getParam("opaque");
  const qopRaw = getParam("qop");
  const algo = (getParam("algorithm") || "MD5").toUpperCase();
  const hashFn = algo.startsWith("SHA-256") ? "sha256" : "md5";
  const h = (s) => crypto.createHash(hashFn).update(s).digest("hex");

  const ha1 = h(`${username}:${realm}:${password}`);
  const ha2 = h(`${method}:${uriPath}`);
  const nc = "00000001";
  const cnonce = crypto.randomBytes(8).toString("hex");
  let qop = "";
  let response = "";
  if (qopRaw) {
    qop = qopRaw.split(",").map(s => s.trim()).includes("auth") ? "auth" : qopRaw.split(",")[0].trim();
    response = h(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`);
  } else {
    response = h(`${ha1}:${nonce}:${ha2}`);
  }

  let header = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uriPath}", response="${response}"`;
  if (qop) header += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (opaque) header += `, opaque="${opaque}"`;
  if (algo !== "MD5") header += `, algorithm=${algo}`;
  return header;
}

function cctvHttpRaw(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      return reject(new Error("URL CCTV tidak valid"));
    }
    if (!["http:", "https:"].includes(parsed.protocol) || !isAllowedModemHost(parsed.hostname)) {
      return reject(new Error("Host CCTV ditolak: hanya IP/domain Wi-Fi lokal (LAN) yang diizinkan."));
    }
    const isHttps = parsed.protocol === "https:";
    const mod = isHttps ? https : http;
    const headers = {
      "User-Agent": "Multimediatama-CCTV-Bridge/1.0",
      ...(opts.headers || {})
    };
    let bodyBuf = null;
    if (opts.body !== undefined && opts.body !== null) {
      bodyBuf = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(String(opts.body), "utf8");
      if (!headers["Content-Length"] && !headers["content-length"]) {
        headers["Content-Length"] = String(bodyBuf.length);
      }
    }
    const req = mod.request({
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: opts.method || "GET",
      headers,
      timeout: opts.timeoutMs || 7000,
      ...(isHttps ? { rejectUnauthorized: false } : {})
    }, (res) => {
      const chunks = [];
      let total = 0;
      const maxBytes = opts.maxBytes || 5 * 1024 * 1024;
      res.on("data", (chunk) => {
        total += chunk.length;
        if (total <= maxBytes) chunks.push(chunk);
      });
      res.on("end", () => {
        resolve({
          status: res.statusCode || 0,
          headers: res.headers || {},
          buffer: Buffer.concat(chunks)
        });
      });
    });
    req.on("timeout", () => {
      req.destroy(new Error("CCTV HTTP timeout"));
    });
    req.on("error", reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function cctvHttpWithAuth(urlStr, username = "", password = "", opts = {}) {
  const method = opts.method || "GET";
  const parsed = new URL(urlStr);
  const uriPath = `${parsed.pathname}${parsed.search}`;
  const cleanUrl = `${parsed.protocol}//${parsed.host}${uriPath}`;
  const user = username || decodeURIComponent(parsed.username || "");
  const pass = password || decodeURIComponent(parsed.password || "");

  const baseHeaders = { ...(opts.headers || {}) };
  if (user && !baseHeaders.Authorization) {
    baseHeaders.Authorization = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
  }
  let res = await cctvHttpRaw(cleanUrl, { ...opts, method, headers: baseHeaders });
  if (res.status === 401 && user && res.headers["www-authenticate"]) {
    const wwwAuth = String(res.headers["www-authenticate"]);
    if (/^digest\s/i.test(wwwAuth)) {
      const digestHeader = buildDigestAuthHeader(wwwAuth, method, uriPath, user, pass);
      res = await cctvHttpRaw(cleanUrl, {
        ...opts,
        method,
        headers: { ...(opts.headers || {}), Authorization: digestHeader }
      });
    }
  }
  return res;
}

function isJpegBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length > 512 && buf[0] === 0xff && buf[1] === 0xd8;
}

function isPngBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length > 512 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

function buildOnvifSoapEnvelope(bodyXml, username = "", password = "") {
  let securityHeader = "";
  if (username) {
    const nonceBuf = crypto.randomBytes(16);
    const created = new Date().toISOString();
    const digest = crypto.createHash("sha1")
      .update(Buffer.concat([nonceBuf, Buffer.from(created, "utf8"), Buffer.from(String(password || ""), "utf8")]))
      .digest("base64");
    const safeUser = String(username).replace(/[<>&"]/g, "");
    securityHeader = `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"><UsernameToken><Username>${safeUser}</Username><Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password><Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonceBuf.toString("base64")}</Nonce><Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created></UsernameToken></Security></s:Header>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">${securityHeader}<s:Body>${bodyXml}</s:Body></s:Envelope>`;
}

async function onvifSoapCall(serviceUrl, soapAction, bodyXml, username = "", password = "", timeoutMs = 4500) {
  if (!isAllowedCctvUrl(serviceUrl)) return null;
  const xml = buildOnvifSoapEnvelope(bodyXml, username, password);
  const res = await cctvHttpWithAuth(serviceUrl, username, password, {
    method: "POST",
    timeoutMs,
    maxBytes: 512 * 1024,
    headers: {
      "Content-Type": soapAction
        ? `application/soap+xml; charset=utf-8; action="${soapAction}"`
        : "application/soap+xml; charset=utf-8"
    },
    body: xml
  });
  const text = res.buffer.toString("utf8");
  return { status: res.status, text };
}

const onvifProfileCache = new Map();
const cctvWorkingUrls = new Map();

async function discoverOnvifCamera(host, portHint, username = "", password = "") {
  const cacheKey = `${host}:${portHint || ""}:${username || ""}`;
  const cached = onvifProfileCache.get(cacheKey);
  if (cached && (Date.now() - cached.at) < 30 * 60 * 1000) return cached.data;

  const ports = [];
  const pushPort = (p) => {
    const n = Number(p);
    if (n > 0 && n <= 65535 && !ports.includes(n)) ports.push(n);
  };
  if (portHint) pushPort(portHint);
  [2020, 8899, 80, 8080, 8000, 5000].forEach(pushPort);

  for (const p of ports) {
    const devUrl = `http://${host}:${p}/onvif/device_service`;
    try {
      const cap = await onvifSoapCall(
        devUrl,
        "http://www.onvif.org/ver10/device/wsdl/GetCapabilities",
        `<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>`,
        username,
        password,
        2800
      );
      if (!cap || cap.status >= 500 || !cap.text.includes("Capabilities")) continue;

      const mediaMatch = cap.text.match(/<[^>]*Media[^>]*>[\s\S]*?<[^>]*XAddr[^>]*>([^<]+)<\/[^>]*XAddr>/i);
      const ptzMatch = cap.text.match(/<[^>]*PTZ[^>]*>[\s\S]*?<[^>]*XAddr[^>]*>([^<]+)<\/[^>]*XAddr>/i);
      const mediaUrl = (mediaMatch?.[1] || `http://${host}:${p}/onvif/media_service`).replace(/&amp;/g, "&").trim();
      const ptzUrl = (ptzMatch?.[1] || `http://${host}:${p}/onvif/ptz_service`).replace(/&amp;/g, "&").trim();

      const prof = await onvifSoapCall(
        mediaUrl,
        "http://www.onvif.org/ver10/media/wsdl/GetProfiles",
        `<trt:GetProfiles/>`,
        username,
        password,
        3500
      );
      const tokenMatch = prof?.text?.match(/<[^>]*Profiles[^>]*token="([^"]+)"/i);
      const profileToken = tokenMatch?.[1] || "";

      let snapshotUri = "";
      let streamUri = "";
      if (profileToken) {
        const snapRes = await onvifSoapCall(
          mediaUrl,
          "http://www.onvif.org/ver10/media/wsdl/GetSnapshotUri",
          `<trt:GetSnapshotUri><trt:ProfileToken>${profileToken}</trt:ProfileToken></trt:GetSnapshotUri>`,
          username,
          password,
          3000
        ).catch(() => null);
        const sMatch = snapRes?.text?.match(/<[^>]*Uri[^>]*>([^<]+)<\/[^>]*Uri>/i);
        if (sMatch?.[1]) snapshotUri = sMatch[1].replace(/&amp;/g, "&").trim();

        const stRes = await onvifSoapCall(
          mediaUrl,
          "http://www.onvif.org/ver10/media/wsdl/GetStreamUri",
          `<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup><trt:ProfileToken>${profileToken}</trt:ProfileToken></trt:GetStreamUri>`,
          username,
          password,
          3000
        ).catch(() => null);
        const rMatch = stRes?.text?.match(/<[^>]*Uri[^>]*>([^<]+)<\/[^>]*Uri>/i);
        if (rMatch?.[1]) streamUri = rMatch[1].replace(/&amp;/g, "&").trim();
      }

      const data = { onvifPort: p, deviceUrl: devUrl, mediaUrl, ptzUrl, profileToken, snapshotUri, streamUri };
      onvifProfileCache.set(cacheKey, { at: Date.now(), data });
      return data;
    } catch {}
  }
  return null;
}

const CCTV_BRAND_PROFILES = {
  tapo: {
    label: "TP-Link Tapo",
    onvifPorts: [2020],
    httpSnapshots: [],
    rtspPaths: ["/stream1", "/stream2"]
  },
  hikvision: {
    label: "Hikvision / HiLook",
    onvifPorts: [80, 8000],
    httpSnapshots: ["/ISAPI/Streaming/channels/101/picture", "/ISAPI/Streaming/channels/102/picture", "/Streaming/channels/1/picture"],
    rtspPaths: ["/Streaming/Channels/101", "/Streaming/Channels/102", "/h264/ch1/main/av_stream"]
  },
  dahua: {
    label: "Dahua / Imou",
    onvifPorts: [80, 37777],
    httpSnapshots: ["/cgi-bin/snapshot.cgi?channel=1", "/cgi-bin/snapshot.cgi"],
    rtspPaths: ["/cam/realmonitor?channel=1&subtype=0", "/cam/realmonitor?channel=1&subtype=1"]
  },
  ezviz: {
    label: "EZVIZ",
    onvifPorts: [80, 8000],
    httpSnapshots: ["/ISAPI/Streaming/channels/101/picture"],
    rtspPaths: ["/h264_stream", "/Streaming/Channels/101", "/Streaming/Channels/102"]
  },
  reolink: {
    label: "Reolink",
    onvifPorts: [8000, 80],
    httpSnapshots: ["/cgi-bin/api.cgi?cmd=Snap&channel=0&rs=1&user={user}&password={pass}"],
    rtspPaths: ["/h264Preview_01_main", "/h264Preview_01_sub"]
  },
  v380: {
    label: "V380 / Bardi / Tuya ONVIF",
    onvifPorts: [8899, 8080, 80],
    httpSnapshots: ["/snapshot.jpg", "/snap.jpg", "/image.jpg"],
    rtspPaths: ["/live/ch00_1", "/live/ch00_0", "/onvif1", "/stream0", "/stream1", "/11"]
  },
  xiaomi: {
    label: "Xiaomi / Yi / Wyze RTSP",
    onvifPorts: [80, 8080],
    httpSnapshots: ["/cgi-bin/snapshot.sh", "/snapshot.jpg"],
    rtspPaths: ["/live", "/ch0_0.h264", "/ch0_1.h264", "/unicast"]
  },
  ipwebcam: {
    label: "IP Webcam HP / ESP32-CAM",
    onvifPorts: [8080, 80],
    httpSnapshots: ["/shot.jpg", "/photo.jpg", "/capture", "/jpg/image.jpg", "/snap.jpg", "/snapshot.jpg"],
    rtspPaths: ["/h264_ulaw.sdp", "/h264_pcm.sdp", "/video"]
  },
  generic: {
    label: "Universal / NVR / DVR",
    onvifPorts: [80, 8080, 2020, 8899, 8000],
    httpSnapshots: ["/snapshot.jpg", "/snap.jpg", "/shot.jpg", "/cgi-bin/snapshot.cgi?channel=1", "/ISAPI/Streaming/channels/101/picture", "/jpg/image.jpg"],
    rtspPaths: ["/stream1", "/stream2", "/live/ch00_1", "/live/ch00_0", "/Streaming/Channels/101", "/cam/realmonitor?channel=1&subtype=0", "/onvif1", "/h264_stream", "/live", "/11", "/0"]
  }
};

function buildCameraCandidates(cam) {
  const brand = String(cam.brand || "auto").toLowerCase();
  const host = String(cam.host || "").trim().replace(/^https?:\/\//i, "").replace(/^rtsps?:\/\//i, "").split("/")[0].split(":")[0];
  const rtspPort = Number(cam.port) || 554;
  const httpPort = Number(cam.httpPort || (brand === "ipwebcam" ? 8080 : (Number(cam.port) && Number(cam.port) !== 554 && Number(cam.port) !== 8554 ? Number(cam.port) : 80)));
  const user = String(cam.username || "");
  const pass = String(cam.password || "");
  const camKey = cam.id || `${host}:${rtspPort}:${brand}`;

  const httpUrls = [];
  const rtspUrls = [];
  const addHttp = (u) => {
    if (!u || !isAllowedCctvUrl(u)) return;
    if (!httpUrls.includes(u)) httpUrls.push(u);
  };
  const addRtsp = (u) => {
    if (!u || !isAllowedCctvUrl(u)) return;
    const withCreds = injectUrlCredentials(u, user, pass);
    if (!rtspUrls.includes(withCreds)) rtspUrls.push(withCreds);
  };

  const cached = cctvWorkingUrls.get(camKey);
  if (cached?.url) {
    if (cached.type === "http") addHttp(cached.url);
    if (cached.type === "rtsp") addRtsp(cached.url);
  }
  if (cam.snapshotUrl) addHttp(cam.snapshotUrl);
  if (cam.rtspUrl) addRtsp(cam.rtspUrl);

  if (host && isAllowedModemHost(host)) {
    const profile = CCTV_BRAND_PROFILES[brand] || CCTV_BRAND_PROFILES.generic;
    const httpPortList = [...new Set([httpPort, 80, 8080])];
    for (const p of (profile.httpSnapshots || [])) {
      const filled = p
        .replace(/\{user\}/g, encodeURIComponent(user))
        .replace(/\{pass\}/g, encodeURIComponent(pass));
      addHttp(`http://${host}:${httpPort}${filled}`);
      if (brand === "ipwebcam" && httpPort !== 8080) addHttp(`http://${host}:8080${filled}`);
    }
    for (const rp of (profile.rtspPaths || [])) {
      addRtsp(`rtsp://${host}:${rtspPort}${rp}`);
    }
    if (brand === "auto" || brand === "generic") {
      for (const hp of httpPortList.slice(0, 2)) {
        addHttp(`http://${host}:${hp}/shot.jpg`);
        addHttp(`http://${host}:${hp}/snapshot.jpg`);
      }
      for (const rp of CCTV_BRAND_PROFILES.generic.rtspPaths) {
        addRtsp(`rtsp://${host}:${rtspPort}${rp}`);
      }
    }
  }
  return { camKey, host, user, pass, httpUrls: httpUrls.slice(0, 10), rtspUrls: rtspUrls.slice(0, 12) };
}

function runFfmpegToBuffer(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const bin = findFfmpegBinary();
    if (!bin) return reject(new Error("FFMPEG_MISSING"));
    const timeoutMs = Number(opts.timeoutMs || 13000);
    const maxBytes = Number(opts.maxBytes || 5 * 1024 * 1024);
    const proc = spawn(bin, args, { stdio: [opts.stdinBuffer ? "pipe" : "ignore", "pipe", "pipe"] });
    const outChunks = [];
    const errChunks = [];
    let total = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill("SIGTERM"); } catch {}
      setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} }, 1000);
      reject(new Error(`ffmpeg timeout (${timeoutMs}ms)`));
    }, timeoutMs);

    proc.stdout.on("data", (c) => {
      total += c.length;
      if (total <= maxBytes) outChunks.push(c);
    });
    proc.stderr.on("data", (c) => {
      if (errChunks.length < 20) errChunks.push(c);
    });
    proc.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const outBuf = Buffer.concat(outChunks);
      if (code === 0 && outBuf.length > 0) {
        return resolve(outBuf);
      }
      const errText = Buffer.concat(errChunks)
        .toString("utf8")
        .replace(/rtsps?:\/\/[^@\s]+@/gi, "rtsp://***@")
        .trim()
        .slice(-240);
      reject(new Error(errText || `ffmpeg exited with code ${code}`));
    });
    if (opts.stdinBuffer && proc.stdin) {
      proc.stdin.on("error", () => {});
      proc.stdin.end(opts.stdinBuffer);
    }
  });
}

async function grabRtspSnapshotFfmpeg(rtspUrl, opts = {}) {
  const maxWidth = Number(opts.maxWidth || 1280);
  const buildArgs = (transport) => [
    "-hide_banner",
    "-loglevel", "error",
    ...(transport ? ["-rtsp_transport", transport] : []),
    "-i", rtspUrl,
    "-frames:v", "1",
    "-q:v", String(opts.quality || 4),
    "-vf", `scale='min(${maxWidth},iw)':-2`,
    "-f", "image2pipe",
    "-vcodec", "mjpeg",
    "pipe:1"
  ];
  const timeoutMs = Number(opts.timeoutMs || 10000);
  try {
    const buf = await runFfmpegToBuffer(buildArgs("tcp"), { timeoutMs, maxBytes: 4 * 1024 * 1024 });
    if (isJpegBuffer(buf)) return buf;
  } catch (tcpErr) {
    const msg = String(tcpErr?.message || "");
    // Jika 401/403/404, tidak perlu coba UDP karena bukan masalah transport
    if (/401|403|404|Unauthorized|Not Found|Connection refused|No route/i.test(msg)) {
      throw tcpErr;
    }
    // Fallback otomatis ke UDP untuk kamera RTSP tertentu yang menolak TCP interleaved
    const buf = await runFfmpegToBuffer(buildArgs("udp"), { timeoutMs: Math.min(timeoutMs, 8000), maxBytes: 4 * 1024 * 1024 });
    if (isJpegBuffer(buf)) return buf;
    throw tcpErr;
  }
  throw new Error("Frame RTSP bukan gambar JPEG valid");
}

async function recordRtspClipFfmpeg(sourceUrl, durationSec = 8) {
  const bin = findFfmpegBinary();
  if (!bin) throw new Error("FFMPEG_MISSING");
  const sec = Math.max(3, Math.min(15, Number(durationSec) || 8));
  const tmpFile = path.join(os.tmpdir(), `cctv_clip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`);
  const isRtsp = /^rtsps?:\/\//i.test(sourceUrl);

  const runToFile = (codecArgs, transport = "tcp") => new Promise((resolve, reject) => {
    const inputArgs = isRtsp
      ? ["-rtsp_transport", transport, "-i", sourceUrl]
      : ["-i", sourceUrl];
    const args = [
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      ...inputArgs,
      "-t", String(sec),
      ...codecArgs,
      "-an",
      "-movflags", "+faststart",
      tmpFile
    ];
    const proc = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    const errChunks = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill("SIGTERM"); } catch {}
      setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} }, 1000);
      reject(new Error("Rekam klip video timeout"));
    }, (sec + 14) * 1000);

    proc.stderr.on("data", (c) => { if (errChunks.length < 20) errChunks.push(c); });
    proc.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0 && fs.existsSync(tmpFile) && fs.statSync(tmpFile).size > 2048) {
        return resolve();
      }
      const errTxt = Buffer.concat(errChunks)
        .toString("utf8")
        .replace(/rtsps?:\/\/[^@\s]+@/gi, "rtsp://***@")
        .trim()
        .slice(-240);
      reject(new Error(errTxt || `ffmpeg clip exit ${code}`));
    });
  });

  try {
    try {
      await runToFile(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-vf", "scale='min(720,iw)':-2"], "tcp");
    } catch (e1) {
      try {
        await runToFile(["-c:v", "copy"], "tcp");
      } catch {
        await runToFile(["-c:v", "copy"], "udp");
      }
    }
    const stat = fs.statSync(tmpFile);
    if (stat.size > 12 * 1024 * 1024) {
      throw new Error("Ukuran klip terlalu besar (>12 MB). Kurangi durasi rekaman.");
    }
    return fs.readFileSync(tmpFile);
  } finally {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
  }
}

async function captureCctvSnapshot(cam, opts = {}) {
  const { camKey, host, user, pass, httpUrls, rtspUrls } = buildCameraCandidates(cam);
  const ffmpegBin = findFfmpegBinary();
  let lastErr = "Tidak dapat mengambil gambar dari kamera.";

  // 1. Coba HTTP Snapshot langsung (paling cepat, 0 beban CPU, tidak butuh ffmpeg)
  for (const url of httpUrls) {
    try {
      const res = await cctvHttpWithAuth(url, user, pass, { timeoutMs: 4000, maxBytes: 4 * 1024 * 1024 });
      if (res.status === 200 && (isJpegBuffer(res.buffer) || isPngBuffer(res.buffer))) {
        const mimeType = isPngBuffer(res.buffer) ? "image/png" : "image/jpeg";
        cctvWorkingUrls.set(camKey, { type: "http", url, at: Date.now() });
        return {
          ok: true,
          buffer: res.buffer,
          mimeType,
          method: "http_snapshot",
          resolvedUrl: url.replace(/\/\/[^@]+@/, "//***@"),
          ffmpegAvailable: Boolean(ffmpegBin)
        };
      }
      if (res.status === 401 || res.status === 403) {
        lastErr = "Username atau password CCTV ditolak (HTTP 401/403).";
      }
    } catch (e) {
      lastErr = e.message || lastErr;
    }
  }

  // 2. Coba ONVIF GetSnapshotUri / GetStreamUri jika host tersedia
  let onvifStreamUrl = "";
  if (host && isAllowedModemHost(host)) {
    try {
      const onvif = await discoverOnvifCamera(host, cam.onvifPort, user, pass);
      if (onvif?.snapshotUri && isAllowedCctvUrl(onvif.snapshotUri)) {
        const res = await cctvHttpWithAuth(onvif.snapshotUri, user, pass, { timeoutMs: 4500, maxBytes: 4 * 1024 * 1024 });
        if (res.status === 200 && (isJpegBuffer(res.buffer) || isPngBuffer(res.buffer))) {
          const mimeType = isPngBuffer(res.buffer) ? "image/png" : "image/jpeg";
          cctvWorkingUrls.set(camKey, { type: "http", url: onvif.snapshotUri, at: Date.now() });
          return {
            ok: true,
            buffer: res.buffer,
            mimeType,
            method: "onvif_snapshot",
            resolvedUrl: onvif.snapshotUri.replace(/\/\/[^@]+@/, "//***@"),
            ffmpegAvailable: Boolean(ffmpegBin)
          };
        }
      }
      if (onvif?.streamUri && isAllowedCctvUrl(onvif.streamUri)) {
        onvifStreamUrl = injectUrlCredentials(onvif.streamUri, user, pass);
      }
    } catch {}
  }

  // 3. Coba RTSP Stream via ffmpeg
  const allRtsp = onvifStreamUrl ? [onvifStreamUrl, ...rtspUrls.filter(u => u !== onvifStreamUrl)] : rtspUrls;
  if (allRtsp.length > 0) {
    // Periksa port RTSP sekali sebelum mencoba banyak variasi path yang memakai host/port sama.
    // Connection refused adalah masalah layanan/port/jaringan, bukan autentikasi RTSP.
    try {
      const firstRtsp = new URL(allRtsp[0]);
      const rtspHost = firstRtsp.hostname;
      const rtspPort = Number(firstRtsp.port) || (firstRtsp.protocol === "rtsps:" ? 322 : 554);
      const portOpen = await tcpProbePort(rtspHost, rtspPort, 1200);
      if (!portOpen) {
        return {
          ok: false,
          ffmpegAvailable: Boolean(ffmpegBin),
          rtspPortClosed: true,
          host: rtspHost,
          port: rtspPort,
          error: "Kamera " + rtspHost + " menolak koneksi pada port RTSP " + rtspPort + " (Connection refused). Periksa apakah IP kamera benar, HP dan kamera berada pada Wi-Fi/LAN yang sama, serta layanan RTSP sudah diaktifkan pada kamera. Jika kamera memakai port RTSP lain, sesuaikan port/URL RTSP pada konfigurasi kamera. Username/password belum dapat diuji karena port RTSP belum menerima koneksi."
        };
      }
    } catch (probeErr) {
      logger.debug({ err: probeErr?.message }, "[CCTV] RTSP port preflight dilewati");
    }
    if (!ffmpegBin) {
      return {
        ok: false,
        ffmpegMissing: true,
        ffmpegAvailable: false,
        error: "Kamera RTSP membutuhkan paket ffmpeg di Termux. Klik tombol Install FFmpeg atau jalankan di Termux: pkg install ffmpeg -y"
      };
    }
    const perPathTimeout = allRtsp.length > 2 ? 7000 : 12000;
    for (const rUrl of allRtsp.slice(0, 10)) {
      try {
        const buf = await grabRtspSnapshotFfmpeg(rUrl, { ...opts, timeoutMs: opts.timeoutMs || perPathTimeout });
        cctvWorkingUrls.set(camKey, { type: "rtsp", url: rUrl, at: Date.now() });
        return {
          ok: true,
          buffer: buf,
          mimeType: "image/jpeg",
          method: "rtsp_ffmpeg",
          resolvedUrl: rUrl.replace(/\/\/[^@]+@/, "//***@"),
          ffmpegAvailable: true
        };
      } catch (e) {
        lastErr = e.message || lastErr;
        if (/401|Unauthorized/i.test(lastErr)) {
          return {
            ok: false,
            ffmpegAvailable: true,
            error: "Login RTSP ditolak (401 Unauthorized). Periksa Username/Password akun kamera (mis. Camera Account di aplikasi Tapo/Hikvision/V380)."
          };
        }
      }
    }
  }

  return {
    ok: false,
    ffmpegAvailable: Boolean(ffmpegBin),
    error: `Gagal mengambil foto dari CCTV (${lastErr}). Pastikan IP, username/password, dan RTSP/ONVIF aktif di kamera.`
  };
}

function discoverOnvifWsMulticast(timeoutMs = 2400) {
  return new Promise((resolve) => {
    const found = new Map();
    let sock;
    try {
      sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    } catch {
      return resolve([]);
    }
    const msgId = `urn:uuid:${crypto.randomUUID()}`;
    const probeXml =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl">` +
      `<e:Header><w:MessageID>${msgId}</w:MessageID><w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>` +
      `<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>`;

    sock.on("message", (msg, rinfo) => {
      try {
        const ip = rinfo?.address;
        if (!ip || !isAllowedModemHost(ip)) return;
        const xml = msg.toString("utf8");
        const xaddrsMatch = xml.match(/<[^>]*XAddrs[^>]*>([^<]+)<\/[^>]*XAddrs>/i);
        const scopesMatch = xml.match(/<[^>]*Scopes[^>]*>([^<]+)<\/[^>]*Scopes>/i);
        const xaddrs = (xaddrsMatch?.[1] || "").trim();
        const scopes = decodeURIComponent((scopesMatch?.[1] || "").replace(/\+/g, " "));
        let onvifPort = 80;
        const pMatch = xaddrs.match(/https?:\/\/[^/:]+:(\d+)/i);
        if (pMatch) onvifPort = Number(pMatch[1]);

        let brand = "auto";
        let hint = "Kamera ONVIF";
        const low = `${scopes} ${xaddrs} ${xml}`.toLowerCase();
        if (low.includes("tapo") || low.includes("tp-link")) { brand = "tapo"; hint = "TP-Link Tapo"; }
        else if (low.includes("hikvision") || low.includes("hilook")) { brand = "hikvision"; hint = "Hikvision / HiLook"; }
        else if (low.includes("dahua") || low.includes("imou")) { brand = "dahua"; hint = "Dahua / Imou"; }
        else if (low.includes("ezviz")) { brand = "ezviz"; hint = "EZVIZ"; }
        else if (low.includes("reolink")) { brand = "reolink"; hint = "Reolink"; }
        else if (low.includes("v380") || low.includes("tuya") || low.includes("bardi") || onvifPort === 8899) { brand = "v380"; hint = "V380 / Tuya ONVIF"; }
        else if (low.includes("xiaomi") || low.includes("yi")) { brand = "xiaomi"; hint = "Xiaomi / Yi"; }

        const nameMatch = scopes.match(/onvif:\/\/www\.onvif\.org\/name\/([^\s]+)/i) || scopes.match(/onvif:\/\/www\.onvif\.org\/hardware\/([^\s]+)/i);
        if (nameMatch?.[1]) hint = `${hint} (${nameMatch[1].slice(0, 28)})`;

        found.set(ip, { ip, onvif: true, onvifPort, brand, hint, ports: [onvifPort] });
      } catch {}
    });

    sock.on("error", () => {});
    try {
      sock.bind(0, () => {
        try {
          sock.setBroadcast(true);
          const buf = Buffer.from(probeXml, "utf8");
          sock.send(buf, 0, buf.length, 3702, "239.255.255.250", () => {});
          setTimeout(() => {
            try { sock.send(buf, 0, buf.length, 3702, "239.255.255.250", () => {}); } catch {}
          }, 450);
        } catch {}
      });
    } catch {}

    setTimeout(() => {
      try { sock.close(); } catch {}
      resolve(Array.from(found.values()));
    }, timeoutMs);
  });
}

function tcpProbePort(ip, port, timeoutMs = 300) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { s.destroy(); } catch {}
      resolve(ok);
    };
    s.setTimeout(timeoutMs);
    s.once("connect", () => finish(true));
    s.once("timeout", () => finish(false));
    s.once("error", () => finish(false));
    try {
      s.connect(port, ip);
    } catch {
      finish(false);
    }
  });
}

async function scanWifiCctv() {
  const localNet = getLocalNetworkInfo();
  const ffmpegAvailable = Boolean(findFfmpegBinary());
  if (!localNet.onWifi || !localNet.wifiIp) {
    return {
      ok: false,
      awayFromWifi: true,
      ffmpegAvailable,
      localNet,
      error: "HP Termux sedang tidak terhubung ke jaringan Wi-Fi lokal (memakai data seluler). Sambungkan HP ke Wi-Fi CCTV untuk auto-scan."
    };
  }

  const parts = localNet.wifiIp.split(".");
  const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const gatewayIp = localNet.guessedGateway || `${prefix}.1`;
  const selfIp = localNet.wifiIp;

  // 1. Jalankan ONVIF WS-Discovery + TCP Port Scan paralel di subnet Wi-Fi /24
  const onvifPromise = discoverOnvifWsMulticast(2600);
  const cctvPorts = [554, 8554, 2020, 8899, 8000, 37777, 8080];
  const hostMap = new Map();

  const tasks = [];
  for (let i = 1; i <= 254; i++) {
    const ip = `${prefix}.${i}`;
    if (ip === selfIp) continue;
    tasks.push(ip);
  }

  const CONCURRENCY = 48;
  let cursor = 0;
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (cursor < tasks.length) {
      const ip = tasks[cursor++];
      const openPorts = [];
      const resArr = await Promise.all(cctvPorts.map(p => tcpProbePort(ip, p, 260).then(ok => ok ? p : 0)));
      for (const p of resArr) if (p) openPorts.push(p);
      if (openPorts.length > 0) {
        // Jika hanya port 8080 di gateway router, pastikan memang CCTV/IP Webcam
        hostMap.set(ip, { ip, ports: openPorts, onvif: false, brand: "auto", hint: "" });
      }
    }
  });

  const [onvifDevices] = await Promise.all([onvifPromise, Promise.all(workers)]);

  for (const dev of onvifDevices) {
    const existing = hostMap.get(dev.ip);
    if (existing) {
      existing.onvif = true;
      existing.onvifPort = dev.onvifPort;
      existing.brand = dev.brand !== "auto" ? dev.brand : existing.brand;
      existing.hint = dev.hint || existing.hint;
      if (dev.onvifPort && !existing.ports.includes(dev.onvifPort)) existing.ports.push(dev.onvifPort);
    } else {
      hostMap.set(dev.ip, dev);
    }
  }

  // 2. Identifikasi merek tambahan dari port & banner HTTP ringan
  const devices = [];
  for (const item of hostMap.values()) {
    if (item.ip === gatewayIp && !item.onvif && !item.ports.some(p => [554, 8554, 2020, 8899, 37777].includes(p))) {
      continue; // lewati router Wi-Fi biasa
    }
    if (item.brand === "auto") {
      if (item.ports.includes(2020)) { item.brand = "tapo"; item.hint = "TP-Link Tapo (RTSP/ONVIF)"; }
      else if (item.ports.includes(37777)) { item.brand = "dahua"; item.hint = "Dahua / Imou"; }
      else if (item.ports.includes(8899)) { item.brand = "v380"; item.hint = "V380 / Tuya ONVIF"; }
      else if (item.ports.includes(8000)) { item.brand = "hikvision"; item.hint = "Hikvision / HiLook / Reolink"; }
      else if (item.ports.includes(8080) && !item.ports.includes(554)) { item.brand = "ipwebcam"; item.hint = "IP Webcam / HTTP Cam"; }
      else if (item.ports.includes(554) || item.ports.includes(8554)) { item.brand = "generic"; item.hint = "Kamera RTSP / DVR"; }
    }

    // Cek banner HTTP singkat pada port 80 / 8080 jika brand masih auto/generic
    if (item.brand === "auto" || item.brand === "generic" || item.brand === "ipwebcam") {
      const probePort = item.ports.includes(8080) ? 8080 : 80;
      try {
        const hRes = await cctvHttpRaw(`http://${item.ip}:${probePort}/`, { timeoutMs: 1200, maxBytes: 16384 });
        const sig = `${hRes.headers?.server || ""} ${hRes.headers?.["www-authenticate"] || ""} ${hRes.buffer.toString("utf8").slice(0, 1200)}`.toLowerCase();
        if (sig.includes("hikvision") || sig.includes("dnvrs-webs") || sig.includes("app-webs")) { item.brand = "hikvision"; item.hint = "Hikvision / HiLook"; }
        else if (sig.includes("dahua") || sig.includes("imou")) { item.brand = "dahua"; item.hint = "Dahua / Imou"; }
        else if (sig.includes("reolink")) { item.brand = "reolink"; item.hint = "Reolink"; }
        else if (sig.includes("tapo")) { item.brand = "tapo"; item.hint = "TP-Link Tapo"; }
        else if (sig.includes("ip webcam") || sig.includes("shot.jpg")) { item.brand = "ipwebcam"; item.hint = "IP Webcam Android"; }
        else if (sig.includes("esp32") || sig.includes("ov2640")) { item.brand = "ipwebcam"; item.hint = "ESP32-CAM"; }
      } catch {}
    }

    devices.push({
      ip: item.ip,
      brand: item.brand || "auto",
      hint: item.hint || "Perangkat CCTV/RTSP",
      ports: item.ports.sort((a, b) => a - b),
      rtspPort: item.ports.includes(554) ? 554 : (item.ports.includes(8554) ? 8554 : 554),
      onvif: Boolean(item.onvif),
      onvifPort: item.onvifPort || (item.ports.includes(2020) ? 2020 : (item.ports.includes(8899) ? 8899 : 80))
    });
  }

  devices.sort((a, b) => Number(b.onvif) - Number(a.onvif) || a.ip.localeCompare(b.ip));
  return {
    ok: true,
    subnet: `${prefix}.0/24`,
    wifiIp: selfIp,
    ffmpegAvailable,
    count: devices.length,
    devices
  };
}

async function sendCctvPtzCommand(cam, direction) {
  const dir = String(direction || "").toLowerCase();
  const host = String(cam.host || "").trim().replace(/^https?:\/\//i, "").replace(/^rtsps?:\/\//i, "").split("/")[0].split(":")[0];
  const user = String(cam.username || "");
  const pass = String(cam.password || "");
  if (!host || !isAllowedModemHost(host)) {
    return { ok: false, error: "IP kamera tidak valid atau bukan jaringan Wi-Fi lokal." };
  }

  // 1. Coba ONVIF PTZ ContinuousMove / GotoHomePosition (universal Tapo, Hikvision, Dahua, Reolink, V380 ONVIF, dll.)
  const onvif = await discoverOnvifCamera(host, cam.onvifPort, user, pass);
  if (onvif?.ptzUrl && onvif?.profileToken) {
    try {
      if (dir === "home") {
        const res = await onvifSoapCall(
          onvif.ptzUrl,
          "http://www.onvif.org/ver20/ptz/wsdl/GotoHomePosition",
          `<tptz:GotoHomePosition><tptz:ProfileToken>${onvif.profileToken}</tptz:ProfileToken></tptz:GotoHomePosition>`,
          user,
          pass,
          4000
        );
        if (res && res.status < 400) return { ok: true, method: "onvif_ptz", message: "Kamera kembali ke posisi awal (Home)." };
      } else if (dir === "stop") {
        await onvifSoapCall(
          onvif.ptzUrl,
          "http://www.onvif.org/ver20/ptz/wsdl/Stop",
          `<tptz:Stop><tptz:ProfileToken>${onvif.profileToken}</tptz:ProfileToken><tptz:PanTilt>true</tptz:PanTilt><tptz:Zoom>true</tptz:Zoom></tptz:Stop>`,
          user,
          pass,
          3500
        );
        return { ok: true, method: "onvif_ptz", message: "Pergerakan kamera dihentikan." };
      } else {
        const velMap = {
          left: { x: -0.5, y: 0, z: 0 },
          right: { x: 0.5, y: 0, z: 0 },
          up: { x: 0, y: 0.5, z: 0 },
          down: { x: 0, y: -0.5, z: 0 },
          zoom_in: { x: 0, y: 0, z: 0.5 },
          zoom_out: { x: 0, y: 0, z: -0.5 }
        };
        const v = velMap[dir];
        if (!v) return { ok: false, error: `Arah PTZ '${dir}' tidak dikenal.` };
        const velXml = v.z !== 0
          ? `<tt:Zoom x="${v.z}"/>`
          : `<tt:PanTilt x="${v.x}" y="${v.y}"/>`;
        const moveRes = await onvifSoapCall(
          onvif.ptzUrl,
          "http://www.onvif.org/ver20/ptz/wsdl/ContinuousMove",
          `<tptz:ContinuousMove><tptz:ProfileToken>${onvif.profileToken}</tptz:ProfileToken><tptz:Velocity>${velXml}</tptz:Velocity></tptz:ContinuousMove>`,
          user,
          pass,
          4000
        );
        if (moveRes && moveRes.status < 400) {
          await new Promise(r => setTimeout(r, 550));
          await onvifSoapCall(
            onvif.ptzUrl,
            "http://www.onvif.org/ver20/ptz/wsdl/Stop",
            `<tptz:Stop><tptz:ProfileToken>${onvif.profileToken}</tptz:ProfileToken><tptz:PanTilt>true</tptz:PanTilt><tptz:Zoom>true</tptz:Zoom></tptz:Stop>`,
            user,
            pass,
            3000
          ).catch(() => {});
          return { ok: true, method: "onvif_ptz", message: `Kamera digerakkan ke arah: ${dir.toUpperCase()}.` };
        }
      }
    } catch {}
  }

  // 2. Fallback HTTP CGI (Dahua / Hikvision ISAPI)
  const brand = String(cam.brand || "auto").toLowerCase();
  try {
    if (brand === "dahua") {
      const dahuaMap = { left: "Left", right: "Right", up: "Up", down: "Down", zoom_in: "ZoomTele", zoom_out: "ZoomWide" };
      const code = dahuaMap[dir];
      if (code) {
        const startRes = await cctvHttpWithAuth(`http://${host}/cgi-bin/ptz.cgi?action=start&channel=1&code=${code}&arg1=0&arg2=2&arg3=0`, user, pass, { timeoutMs: 3500 });
        if (startRes.status < 400) {
          await new Promise(r => setTimeout(r, 550));
          await cctvHttpWithAuth(`http://${host}/cgi-bin/ptz.cgi?action=stop&channel=1&code=${code}&arg1=0&arg2=2&arg3=0`, user, pass, { timeoutMs: 2500 }).catch(() => {});
          return { ok: true, method: "dahua_cgi", message: `Kamera Dahua digerakkan: ${code}.` };
        }
      }
    }
    if (brand === "hikvision") {
      const hikMap = {
        left: "<PTZData><pan>-50</pan><tilt>0</tilt></PTZData>",
        right: "<PTZData><pan>50</pan><tilt>0</tilt></PTZData>",
        up: "<PTZData><pan>0</pan><tilt>50</tilt></PTZData>",
        down: "<PTZData><pan>0</pan><tilt>-50</tilt></PTZData>",
        zoom_in: "<PTZData><zoom>50</zoom></PTZData>",
        zoom_out: "<PTZData><zoom>-50</zoom></PTZData>"
      };
      if (hikMap[dir]) {
        const hRes = await cctvHttpWithAuth(`http://${host}/ISAPI/PTZCtrl/channels/1/continuous`, user, pass, {
          method: "PUT",
          headers: { "Content-Type": "application/xml" },
          body: hikMap[dir],
          timeoutMs: 3500
        });
        if (hRes.status < 400) {
          await new Promise(r => setTimeout(r, 550));
          await cctvHttpWithAuth(`http://${host}/ISAPI/PTZCtrl/channels/1/continuous`, user, pass, {
            method: "PUT",
            headers: { "Content-Type": "application/xml" },
            body: "<PTZData><pan>0</pan><tilt>0</tilt><zoom>0</zoom></PTZData>",
            timeoutMs: 2500
          }).catch(() => {});
          return { ok: true, method: "hikvision_isapi", message: `Kamera Hikvision digerakkan: ${dir.toUpperCase()}.` };
        }
      }
    }
  } catch {}

  return { ok: false, error: "Kamera ini tidak mendukung PTZ ONVIF/CGI atau akun belum memiliki izin kontrol PTZ." };
}

// ==========================================
// CCTV LOCAL MOTION PATROL ENGINE (RINGAN & HEMAT KUOTA AI)
// ==========================================
const cctvPatrolState = {
  enabled: false,
  intervalSec: 45,
  sensitivity: "medium",
  cooldownSec: 120,
  mutedUntil: 0,
  cameras: [],
  timer: null,
  inFlight: false,
  lastTickAt: null,
  lastMotionAt: null,
  lastScores: {},
  prevFrames: new Map(),
  lastAlertAt: new Map()
};

async function computeFrameSignature(imgBuf) {
  const bin = findFfmpegBinary();
  if (bin) {
    try {
      const raw = await runFfmpegToBuffer(
        ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vf", "scale=32:24,format=gray", "-frames:v", "1", "-f", "rawvideo", "pipe:1"],
        { stdinBuffer: imgBuf, timeoutMs: 4000, maxBytes: 4096 }
      );
      if (raw && raw.length >= 768) {
        return { type: "gray", data: raw.subarray(0, 768) };
      }
    } catch {}
  }
  // Fallback ringan tanpa ffmpeg: histogram 32-bin + ukuran file JPEG
  const hist = new Uint32Array(32);
  const step = Math.max(1, Math.floor(imgBuf.length / 4096));
  for (let i = 0; i < imgBuf.length; i += step) {
    hist[imgBuf[i] >> 3]++;
  }
  return { type: "hist", size: imgBuf.length, data: hist };
}

function compareFrameSignatures(prev, curr) {
  if (!prev || !curr || prev.type !== curr.type) return 0;
  if (prev.type === "gray") {
    const n = Math.min(prev.data.length, curr.data.length);
    if (!n) return 0;
    // Kompensasi perubahan kecerahan global (awan/auto-exposure) agar tidak false alarm
    let meanDiff = 0;
    for (let i = 0; i < n; i++) meanDiff += (curr.data[i] - prev.data[i]);
    meanDiff /= n;
    let absSum = 0;
    for (let i = 0; i < n; i++) {
      const d = Math.abs((curr.data[i] - prev.data[i]) - meanDiff);
      if (d > 14) absSum += d;
    }
    return Number(((absSum / (n * 255)) * 100 * 2.2).toFixed(2));
  }
  const sizeRatio = Math.abs(curr.size - prev.size) / Math.max(1, prev.size);
  let hDiff = 0;
  let hTotal = 0;
  for (let i = 0; i < 32; i++) {
    hDiff += Math.abs(curr.data[i] - prev.data[i]);
    hTotal += prev.data[i] + curr.data[i];
  }
  const histPct = hTotal > 0 ? (hDiff / hTotal) * 100 : 0;
  return Number((sizeRatio * 60 + histPct * 0.8).toFixed(2));
}

function getMotionThreshold(sensitivity) {
  if (sensitivity === "high") return 5.5;
  if (sensitivity === "low") return 17.0;
  return 10.0;
}

async function runCctvPatrolTick() {
  if (!cctvPatrolState.enabled || cctvPatrolState.inFlight) return;
  if (cctvPatrolState.mutedUntil && Date.now() < cctvPatrolState.mutedUntil) return;
  const localNet = getLocalNetworkInfo();
  if (!localNet.onWifi) return;

  const activeCams = (cctvPatrolState.cameras || []).filter(c => c.patrol !== false && (c.host || c.rtspUrl || c.snapshotUrl));
  if (activeCams.length === 0) return;

  cctvPatrolState.inFlight = true;
  cctvPatrolState.lastTickAt = new Date().toISOString();
  const threshold = getMotionThreshold(cctvPatrolState.sensitivity);

  try {
    for (const cam of activeCams) {
      if (!cctvPatrolState.enabled) break;
      try {
        const snap = await captureCctvSnapshot(cam, { maxWidth: 800, quality: 5, timeoutMs: 11000 });
        if (!snap?.ok || !snap.buffer) continue;

        const sig = await computeFrameSignature(snap.buffer);
        const prev = cctvPatrolState.prevFrames.get(cam.id);
        cctvPatrolState.prevFrames.set(cam.id, sig);
        if (!prev) {
          cctvPatrolState.lastScores[cam.id] = 0;
          continue; // frame baseline pertama
        }

        const diffScore = compareFrameSignatures(prev, sig);
        cctvPatrolState.lastScores[cam.id] = diffScore;

        const lastAlert = cctvPatrolState.lastAlertAt.get(cam.id) || 0;
        const cooldownMs = Math.max(30, Number(cctvPatrolState.cooldownSec || 120)) * 1000;
        if (diffScore >= threshold && (Date.now() - lastAlert) >= cooldownMs) {
          cctvPatrolState.lastAlertAt.set(cam.id, Date.now());
          cctvPatrolState.lastMotionAt = new Date().toISOString();
          logger.info({ cameraId: cam.id, cameraName: cam.name, diffScore, threshold }, "🚨 [CCTV Patrol] Gerakan terdeteksi! Mengirim ke AI Worker untuk verifikasi...");
          await notifyWorker({
            event: "cctv_motion",
            cameraId: cam.id,
            cameraName: cam.name || cam.host,
            host: cam.host || "",
            diffScore,
            threshold,
            mimeType: snap.mimeType || "image/jpeg",
            imageBase64: snap.buffer.toString("base64"),
            takenAt: new Date().toISOString()
          });
        }
      } catch (camErr) {
        logger.debug({ cameraId: cam.id, err: camErr?.message }, "CCTV patrol camera tick warning");
      }
    }
  } finally {
    cctvPatrolState.inFlight = false;
  }
}

const CCTV_PATROL_CACHE_PATH = path.join(__dirname, "cctv_patrol_cache.json");
let cctvPatrolConfigHash = "";
let cctvPatrolSyncedAt = 0;
let cctvPatrolPullInFlight = false;

function normalizePatrolConfig(cfg = {}) {
  return {
    patrolEnabled: Boolean(cfg.patrolEnabled),
    patrolIntervalSec: Math.max(20, Math.min(300, Number(cfg.patrolIntervalSec || 45))),
    sensitivity: ["low", "medium", "high"].includes(cfg.sensitivity) ? cfg.sensitivity : "medium",
    cooldownSec: Math.max(30, Math.min(1800, Number(cfg.cooldownSec || 120))),
    mutedUntil: Number(cfg.mutedUntil || 0),
    cameras: Array.isArray(cfg.cameras) ? cfg.cameras : []
  };
}

function computePatrolConfigHash(cfg = {}) {
  try {
    return crypto.createHash("sha256").update(JSON.stringify(normalizePatrolConfig(cfg))).digest("hex");
  } catch {
    return "";
  }
}

function applyCctvPatrolConfig(cfg = {}, persist = true) {
  const normalized = normalizePatrolConfig(cfg);
  const newHash = computePatrolConfigHash(normalized);
  const shouldRunTimer = normalized.patrolEnabled && normalized.cameras.length > 0;
  if (newHash && newHash === cctvPatrolConfigHash && (shouldRunTimer ? Boolean(cctvPatrolState.timer) : !cctvPatrolState.timer)) {
    return false; // konfigurasi identik & timer sudah sesuai, jangan reset baseline frame
  }
  cctvPatrolConfigHash = newHash;

  if (cctvPatrolState.timer) {
    clearInterval(cctvPatrolState.timer);
    cctvPatrolState.timer = null;
  }
  cctvPatrolState.enabled = normalized.patrolEnabled;
  cctvPatrolState.intervalSec = normalized.patrolIntervalSec;
  cctvPatrolState.sensitivity = normalized.sensitivity;
  cctvPatrolState.cooldownSec = normalized.cooldownSec;
  cctvPatrolState.mutedUntil = normalized.mutedUntil;
  cctvPatrolState.cameras = normalized.cameras;

  if (persist) {
    try {
      fs.writeFileSync(CCTV_PATROL_CACHE_PATH, JSON.stringify(normalized), { encoding: "utf8", mode: 0o600 });
    } catch {}
  }

  if (shouldRunTimer) {
    cctvPatrolState.timer = setInterval(() => {
      runCctvPatrolTick().catch(() => {});
    }, cctvPatrolState.intervalSec * 1000);
    // Ambil baseline frame pertama 4 detik kemudian secara non-blocking
    setTimeout(() => { runCctvPatrolTick().catch(() => {}); }, 4000);
    logger.info({ cameras: cctvPatrolState.cameras.length, intervalSec: cctvPatrolState.intervalSec, sensitivity: cctvPatrolState.sensitivity }, "📹 [CCTV Patrol] Mode Patroli Gerak AI AKTIF");
  } else {
    cctvPatrolState.prevFrames.clear();
    logger.info("📹 [CCTV Patrol] Mode Patroli Gerak nonaktif");
  }
  return true;
}

function loadLocalCctvPatrolCache() {
  try {
    if (!fs.existsSync(CCTV_PATROL_CACHE_PATH)) return false;
    const raw = fs.readFileSync(CCTV_PATROL_CACHE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      applyCctvPatrolConfig(parsed, false);
      logger.info({ enabled: Boolean(parsed.patrolEnabled), cameras: (parsed.cameras || []).length }, "📹 [CCTV Patrol] Konfigurasi lokal dimuat otomatis saat startup");
      return true;
    }
  } catch {}
  return false;
}

async function pullCctvPatrolConfigFromWorker() {
  if (cctvPatrolPullInFlight) return false;
  cctvPatrolPullInFlight = true;
  try {
    const res = await notifyWorker({ event: "get_cctv_patrol" });
    if (res?.ok && res?.config) {
      const firstSync = !cctvPatrolSyncedAt;
      cctvPatrolSyncedAt = Date.now();
      const changed = applyCctvPatrolConfig(res.config, true);
      if (firstSync || changed) {
        logger.info({ enabled: Boolean(res.config.patrolEnabled), cameras: (res.config.cameras || []).length, changed }, "📹 [CCTV Patrol] Auto-pull konfigurasi dari Cloudflare D1 berhasil");
      } else {
        logger.debug({ enabled: Boolean(res.config.patrolEnabled), cameras: (res.config.cameras || []).length }, "CCTV patrol auto-pull: konfigurasi identik");
      }
      return true;
    }
    return false;
  } catch (err) {
    logger.debug({ err: err?.message }, "CCTV patrol auto-pull warning");
    return false;
  } finally {
    cctvPatrolPullInFlight = false;
  }
}

// --- REST API CCTV GATEWAY ---
app.get("/cctv/info", requireSecret, (req, res) => {
  const localNet = getLocalNetworkInfo();
  res.json({
    ok: true,
    localNet,
    ffmpegAvailable: Boolean(findFfmpegBinary()),
    patrol: {
      enabled: cctvPatrolState.enabled,
      intervalSec: cctvPatrolState.intervalSec,
      sensitivity: cctvPatrolState.sensitivity,
      cooldownSec: cctvPatrolState.cooldownSec,
      mutedUntil: cctvPatrolState.mutedUntil,
      cameraCount: cctvPatrolState.cameras.length,
      lastTickAt: cctvPatrolState.lastTickAt,
      lastMotionAt: cctvPatrolState.lastMotionAt,
      lastScores: cctvPatrolState.lastScores,
      syncedFromWorkerAt: cctvPatrolSyncedAt ? new Date(cctvPatrolSyncedAt).toISOString() : null
    }
  });
});

app.post("/cctv/scan", requireSecret, async (req, res) => {
  try {
    const result = await scanWifiCctv();
    res.json(result);
  } catch (err) {
    res.json({ ok: false, error: `Gagal memindai CCTV di Wi-Fi: ${err.message}` });
  }
});

app.post("/cctv/snapshot", requireSecret, async (req, res) => {
  const localNet = getLocalNetworkInfo();
  if (!localNet.onWifi) {
    return res.json({
      ok: false,
      awayFromWifi: true,
      ffmpegAvailable: Boolean(findFfmpegBinary()),
      error: "HP Termux sedang tidak terhubung ke Wi-Fi CCTV (sedang memakai data seluler). Sambungkan HP ke Wi-Fi CCTV untuk melihat gambar."
    });
  }
  try {
    const cam = req.body?.camera || req.body || {};
    const snap = await captureCctvSnapshot(cam, { maxWidth: 1280, quality: 4 });
    if (!snap.ok) {
      return res.json(snap);
    }
    res.json({
      ok: true,
      imageBase64: snap.buffer.toString("base64"),
      mimeType: snap.mimeType || "image/jpeg",
      bytes: snap.buffer.length,
      method: snap.method,
      resolvedUrl: snap.resolvedUrl,
      ffmpegAvailable: snap.ffmpegAvailable,
      takenAt: new Date().toISOString()
    });
  } catch (err) {
    res.json({ ok: false, error: `Gagal mengambil foto CCTV: ${err.message}` });
  }
});

app.post("/cctv/clip", requireSecret, async (req, res) => {
  const localNet = getLocalNetworkInfo();
  if (!localNet.onWifi) {
    return res.json({
      ok: false,
      awayFromWifi: true,
      error: "HP Termux sedang tidak terhubung ke Wi-Fi CCTV."
    });
  }
  if (!findFfmpegBinary()) {
    return res.json({
      ok: false,
      ffmpegMissing: true,
      error: "Rekam klip video membutuhkan `ffmpeg` di Termux. Klik Install FFmpeg atau jalankan: pkg install ffmpeg -y"
    });
  }
  try {
    const cam = req.body?.camera || req.body || {};
    const durationSec = Math.max(3, Math.min(15, Number(req.body?.durationSec || 8)));
    const { camKey, host, user, pass, rtspUrls } = buildCameraCandidates(cam);

    let targetRtsp = "";
    const cached = cctvWorkingUrls.get(camKey);
    if (cached?.type === "rtsp" && cached.url) targetRtsp = cached.url;
    if (!targetRtsp && host && isAllowedModemHost(host)) {
      const onvif = await discoverOnvifCamera(host, cam.onvifPort, user, pass).catch(() => null);
      if (onvif?.streamUri && isAllowedCctvUrl(onvif.streamUri)) {
        targetRtsp = injectUrlCredentials(onvif.streamUri, user, pass);
      }
    }
    const candidates = targetRtsp ? [targetRtsp, ...rtspUrls.filter(u => u !== targetRtsp)] : rtspUrls;
    if (candidates.length === 0) {
      return res.json({ ok: false, error: "Kamera belum memiliki URL RTSP/IP yang valid untuk rekam klip video." });
    }

    let lastErr = "Gagal merekam klip RTSP";
    for (const rUrl of candidates.slice(0, 4)) {
      try {
        const videoBuf = await recordRtspClipFfmpeg(rUrl, durationSec);
        cctvWorkingUrls.set(camKey, { type: "rtsp", url: rUrl, at: Date.now() });
        return res.json({
          ok: true,
          videoBase64: videoBuf.toString("base64"),
          mimeType: "video/mp4",
          bytes: videoBuf.length,
          durationSec,
          takenAt: new Date().toISOString()
        });
      } catch (e) {
        lastErr = e.message || lastErr;
      }
    }
    return res.json({ ok: false, error: `Gagal merekam klip video (${lastErr}).` });
  } catch (err) {
    res.json({ ok: false, error: `Gagal merekam klip video: ${err.message}` });
  }
});

app.post("/cctv/ptz", requireSecret, async (req, res) => {
  const localNet = getLocalNetworkInfo();
  if (!localNet.onWifi) {
    return res.json({ ok: false, awayFromWifi: true, error: "HP Termux sedang tidak terhubung ke Wi-Fi CCTV." });
  }
  try {
    const cam = req.body?.camera || req.body || {};
    const direction = req.body?.direction || "stop";
    const result = await sendCctvPtzCommand(cam, direction);
    res.json(result);
  } catch (err) {
    res.json({ ok: false, error: `Gagal kontrol PTZ: ${err.message}` });
  }
});

app.post("/cctv/patrol/sync", requireSecret, (req, res) => {
  try {
    applyCctvPatrolConfig(req.body || {}, true);
    cctvPatrolSyncedAt = Date.now();
    res.json({
      ok: true,
      enabled: cctvPatrolState.enabled,
      intervalSec: cctvPatrolState.intervalSec,
      sensitivity: cctvPatrolState.sensitivity,
      cameraCount: cctvPatrolState.cameras.length,
      ffmpegAvailable: Boolean(findFfmpegBinary()),
      syncedFromWorkerAt: new Date(cctvPatrolSyncedAt).toISOString()
    });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

let ffmpegInstallInProgress = false;
app.post("/cctv/install-ffmpeg", requireSecret, (req, res) => {
  if (findFfmpegBinary(true)) {
    return res.json({ ok: true, alreadyInstalled: true, message: "FFmpeg sudah terpasang dan siap untuk CCTV RTSP & klip video!" });
  }
  if (ffmpegInstallInProgress) {
    return res.json({ ok: true, installing: true, message: "Instalasi FFmpeg sedang berjalan di latar belakang Termux. Tunggu 1-2 menit lalu cek ulang." });
  }
  const pkgBin = "/data/data/com.termux/files/usr/bin/pkg";
  if (!fs.existsSync(pkgBin)) {
    return res.json({ ok: false, error: "Perintah `pkg` Termux tidak ditemukan. Instal ffmpeg manual di sistem ini." });
  }
  ffmpegInstallInProgress = true;
  try {
    const child = spawn(pkgBin, ["install", "ffmpeg", "-y"], { stdio: "ignore", detached: true });
    child.on("close", () => {
      ffmpegInstallInProgress = false;
      findFfmpegBinary(true);
    });
    child.on("error", () => { ffmpegInstallInProgress = false; });
    child.unref();
    res.json({ ok: true, installing: true, message: "Instalasi FFmpeg dimulai di Termux HP Anda (butuh ~1-2 menit). Anda dapat tetap menggunakan bot seperti biasa." });
  } catch (err) {
    ffmpegInstallInProgress = false;
    res.json({ ok: false, error: `Gagal memulai instalasi ffmpeg: ${err.message}` });
  }
});

// Middleware penangkap error global Express agar server tidak pernah mengembalikan stack trace mentah atau crash
app.use((err, req, res, next) => {
  logger.error({ err: err?.message || String(err), path: req?.path }, "Express middleware error");
  if (res.headersSent) return next(err);
  res.status(err?.status || 500).json({ ok: false, error: err?.message || "Internal gateway error" });
});

// Perbaiki otomatis pola lama pgrep/pkill "node index.js" di Termux start.sh & ~/.bashrc
// agar membuka Termux tidak pernah memunculkan proses duplikat EADDRINUSE atau mereset tunnel berulang.
function repairTermuxScriptsIfNeeded() {
  try {
    const homeDir = process.env.HOME || "/data/data/com.termux/files/home";
    const startPath = path.join(homeDir, "wa-gateway", "start.sh");
    if (fs.existsSync(startPath)) {
      const orig = fs.readFileSync(startPath, "utf8");
      let updated = orig;
      if (updated.includes('pkill -f "node index.js"')) {
        updated = updated.replace('pkill -f "node index.js"', 'pkill -f "wa-gateway/index.js|node.*index.js"');
      }
      if (updated.includes("nohup node index.js >")) {
        updated = updated.replace("nohup node index.js >", "sleep 1\nnohup node ~/wa-gateway/index.js >");
      }
      if (updated !== orig) {
        fs.writeFileSync(startPath, updated, "utf8");
        logger.info("🔧 [Self-Repair] start.sh Termux diperbaiki otomatis (anti-EADDRINUSE & anti-duplikat)");
      }
    }
    const bashrcPath = path.join(homeDir, ".bashrc");
    if (fs.existsSync(bashrcPath)) {
      const origRc = fs.readFileSync(bashrcPath, "utf8");
      if (origRc.includes('! pgrep -f "node index.js" > /dev/null')) {
        const updatedRc = origRc.replace(
          '! pgrep -f "node index.js" > /dev/null',
          '! curl -s --max-time 2 http://127.0.0.1:7860/ping > /dev/null 2>&1 && ! pgrep -f "wa-gateway/index.js|node.*index.js" > /dev/null'
        );
        fs.writeFileSync(bashrcPath, updatedRc, "utf8");
        logger.info("🔧 [Self-Repair] ~/.bashrc Termux diperbaiki otomatis (anti-relaunch saat gateway aktif)");
      }
    }
  } catch (err) {
    logger.debug({ err: err?.message }, "Termux script self-repair skipped");
  }
}

// Jalankan HTTP Server dan aktifkan sesi Baileys
const server = app.listen(PORT, () => {
  logger.info(`🚀 WhatsApp Gateway (Multi-Session Anti-Logout, Anti-Zombie & Anti-Deaf) berjalan di port ${PORT}`);
  repairTermuxScriptsIfNeeded();

  for (const s of sessions.values()) {
    // Selalu jalankan Bot Utama; untuk Bot Kedua (bot2), hanya auto-start jika sudah punya sesi tersimpan
    // agar tidak looping spam QR tiap 20 detik ketika tidak digunakan.
    if (s.id === "default" || s.hasSavedSession()) {
      s.start();
    } else {
      s.connectionStatus = "idle";
      logger.info({ session: s.id }, `[${s.name}] Mode idle (belum dipairing — otomatis aktif saat diminta QR).`);
    }
  }

  // Lapisan 1: Muat cache Patroli CCTV lokal seketika saat startup (0 detik recovery setelah restart/update)
  loadLocalCctvPatrolCache();
  // Lapisan 2: Auto-pull konfigurasi Patroli CCTV terbaru dari Cloudflare D1 setelah 4 detik
  setTimeout(() => {
    pullCctvPatrolConfigFromWorker().catch(() => {});
  }, 4000);

  // Global Watchdog setiap 60 detik: tangkap sesi zombie/deaf Baileys, sinkronkan Patroli CCTV & jaga ukuran file log tetap ramping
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
            continue;
          }

          // Anti-Deaf Tier A (Instan): Stanza mentah CB:message online masuk di WebSocket, tapi messages.upsert tidak pernah terpanggil (>25d)
          // Pertama pastikan event buffer Baileys tidak sedang macet; bila sudah tidak buffering namun tetap macet, lakukan pemulihan.
          const lastUpsertOrConn = Math.max(s.lastInboundAt || 0, s.connectedAt || 0);
          if ((s.pendingRawMessages || 0) >= 2 && s.lastRawMessageAt && (now - lastUpsertOrConn) > 25000) {
            if (typeof s.sock?.ev?.isBuffering === "function" && s.sock.ev.isBuffering()) {
              s.sock.ev.flush();
              s.bufferFlushCount = (s.bufferFlushCount || 0) + 1;
              continue;
            }
            const needRecycle = (s.deafRecoveries || 0) >= 1;
            s.triggerSilentDeafRecovery(needRecycle ? "raw_message_mutex_deadlock_persistent" : "raw_message_mutex_deadlock", needRecycle);
            continue;
          }

          // Anti-Deaf Tier B1: Antrean offline_batch macet > 90 detik tanpa <ib><offline>
          if (s.offlineDraining && !s.offlineComplete && s.lastOfflineNodeAt && (now - s.lastOfflineNodeAt) > 90000) {
            s.triggerSilentDeafRecovery("offline_drain_stalled", false);
            continue;
          }

          // Anti-Deaf Tier B2 (Active Liveness Probe — Baileys #2491):
          // Bedakan "sepi tidak ada chat" vs "socket deaf/tuli" dengan probe ringan onWhatsApp(ownPhone)
          // setiap 5 menit saat sunyi >= 3 menit (nol reconnect palsu di malam hari, pemulihan cepat jika tuli).
          const pushSilentMs = now - Math.max(s.lastAnyServerPushAt || 0, s.connectedAt || 0);
          const ownPhone = s.connectedUser?.phone;
          if (
            s.hasSavedSession() &&
            ownPhone &&
            typeof s.sock?.onWhatsApp === "function" &&
            pushSilentMs >= 3 * 60 * 1000 &&
            (now - (s.lastProbeAt || 0)) >= 5 * 60 * 1000
          ) {
            s.lastProbeAt = now;
            const probeToken = s.sockToken;
            withTimeout(s.sock.onWhatsApp(ownPhone), 15000, "LivenessProbe")
              .then(() => {
                if (probeToken !== s.sockToken) return;
                s.consecutiveProbeFails = 0;
                s.lastPongAt = Date.now();
                s.lastAnyServerPushAt = Date.now();
              })
              .catch((probeErr) => {
                if (probeToken !== s.sockToken || !s.isConnected) return;
                s.consecutiveProbeFails = (s.consecutiveProbeFails || 0) + 1;
                logger.warn({ session: s.id, fails: s.consecutiveProbeFails, err: probeErr?.message }, `[${s.name}] Active liveness probe gagal (${s.consecutiveProbeFails}/2)`);
                if (s.consecutiveProbeFails >= 2) {
                  s.consecutiveProbeFails = 0;
                  const needRecycle = (s.deafRecoveries || 0) >= 2 && process.uptime() >= 1800;
                  s.triggerSilentDeafRecovery("active_liveness_probe_failed", needRecycle);
                }
              });
          } else if (
            s.hasSavedSession() &&
            (now - (s.connectedAt || s.lastStartAt || now)) >= 45 * 60 * 1000 &&
            (now - (s.lastSilentRefreshAt || 0)) >= 30 * 60 * 1000 &&
            pushSilentMs >= 45 * 60 * 1000
          ) {
            const needRecycle = (s.deafRecoveries || 0) >= 2 && process.uptime() >= 3600;
            s.triggerSilentDeafRecovery(`no_server_push_${Math.round(pushSilentMs / 60000)}m`, needRecycle);
          }
        } else if (s.hasSavedSession() && !s.reconnectTimer && (now - (s.lastStartAt || 0)) > 75000) {
          logger.warn({ session: s.id }, `🚨 [${s.name}] Watchdog mendeteksi sesi tersimpan tidak aktif >75 detik, menyambungkan ulang...`);
          s.start();
        }
      } catch (wErr) {
        logger.debug({ session: s.id, err: wErr.message }, "Watchdog tick warning");
      }
    }

    // Auto-pull konfigurasi Patroli CCTV dari Cloudflare D1 (retry tiap 60d jika belum tersinkron, lalu refresh tiap 10 menit)
    if (!cctvPatrolSyncedAt || (now - cctvPatrolSyncedAt) >= 10 * 60 * 1000) {
      pullCctvPatrolConfigFromWorker().catch(() => {});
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

server.on("error", (err) => {
  if (err?.code === "EADDRINUSE") {
    logger.error({ port: PORT }, "Port gateway sudah digunakan oleh instance aktif lain — keluar bersih agar tidak menjadi proses zombie.");
    process.exit(1);
  }
  logger.error({ err: err?.message || String(err) }, "HTTP server error");
});
