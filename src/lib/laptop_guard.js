/**
 * laptop_guard.js - Modul Kunci, Installer Aplikasi & Kontrol Daya Laptop Jarak Jauh (Windows 10)
 * Mendukung Kunci/Buka Layar (Telegram), Lock Windows, Sleep, Shutdown, Install Aplikasi 1-Klik & Bebas (WinGet),
 * serta Scan & Update Driver Resmi Windows Update.
 */

import { sendText, answerCallback, sendDocument } from "./telegram.js";
import {
  APP_BUNDLES,
  APP_CATEGORIES,
  POPULAR_APPS,
  getAppsByCategory,
  isValidWingetId,
  sanitizeSearchQuery,
  renderWindowsTaskRunnerPs1
} from "./laptop_software.js";
import {
  MAX_TG_TO_LAPTOP_BYTES,
  formatBytes,
  sanitizeFileName,
  sanitizeFileSearchQuery,
  ensureLaptopPathCacheTable,
  cacheLaptopPath,
  getCachedLaptopPath,
  sendLaptopFileManagerHome,
  sendFileListTelegramResult,
  sendFileSearchTelegramResult,
  extractTelegramMediaInfo,
  handleLaptopFileUpload,
  handleLaptopFileDownload
} from "./laptop_files.js";
import {
  MAX_PRINT_FILE_BYTES,
  getLaptopPrintPrefs,
  setLaptopPrintPrefs,
  extractTelegramPrintableMedia,
  sendLaptopPrintHome,
  sendPrinterListTelegramResult
} from "./laptop_print.js";
import {
  sendWifiScanTelegramResult,
  trustLastScannedWifiDevices,
  resetKnownWifiDevices
} from "./laptop_wifi.js";
import {
  LAPTOP_FEATURES,
  LAPTOP_FEATURE_PRESETS,
  sanitizeLaptopAlias,
  getLaptopProfile,
  saveLaptopProfile,
  deleteLaptopProfile,
  getLaptopDisplayName,
  buildLaptopActionKeyboardRows,
  sendLaptopDevicePanel,
  sendLaptopConfigMenu,
  sendLaptopBulkMenu
} from "./laptop_fleet.js";
import {
  parseTunnelTarget,
  clampTunnelDuration,
  formatDurationId,
  getLaptopTunnelPrefs,
  setLaptopTunnelPrefs,
  sendLaptopTunnelHome,
  sendTunnelTelegramResult
} from "./laptop_tunnel.js";

export { renderWindowsTaskRunnerPs1 };

const ONLINE_THRESHOLD_MS = 45 * 1000;
const COMMAND_TTL_MS = 90 * 1000;

function timingSafeEqualStr(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  if (!s1 || !s2 || s1.length !== s2.length) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function generateSecureToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

const laptopSchemaInitByDb = new WeakMap();

export async function ensureLaptopTables(env) {
  if (!env.DB) return;
  const db = env.DB;
  const cached = laptopSchemaInitByDb.get(db);
  if (cached) return cached;

  const init = (async () => {
    try {
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS laptop_devices (
          device_id TEXT PRIMARY KEY,
          hostname TEXT NOT NULL,
          username TEXT,
          os_info TEXT,
          battery_pct INTEGER,
          is_charging INTEGER DEFAULT 0,
          local_ip TEXT,
          shield_locked INTEGER DEFAULT 0,
          is_admin INTEGER DEFAULT 0,
          last_seen INTEGER NOT NULL DEFAULT 0,
          last_action TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `).run();
      await env.DB.prepare(
        "ALTER TABLE laptop_devices ADD COLUMN shield_locked INTEGER DEFAULT 0"
      ).run().catch(() => {});
      await env.DB.prepare(
        "ALTER TABLE laptop_devices ADD COLUMN is_admin INTEGER DEFAULT 0"
      ).run().catch(() => {});
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS laptop_commands (
          id TEXT PRIMARY KEY,
          device_id TEXT NOT NULL,
          action TEXT NOT NULL,
          payload TEXT,
          status TEXT NOT NULL DEFAULT 'PENDING',
          requested_by TEXT,
          result_msg TEXT,
          created_at_ms INTEGER NOT NULL,
          expires_at_ms INTEGER NOT NULL,
          executed_at_ms INTEGER
        )
      `).run();
      await env.DB.prepare(
        "ALTER TABLE laptop_commands ADD COLUMN payload TEXT"
      ).run().catch(() => {});
      await env.DB.prepare(
        "CREATE INDEX IF NOT EXISTS idx_laptop_cmd_dev_status ON laptop_commands(device_id, status, expires_at_ms)"
      ).run().catch(() => {});
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS laptop_search_cache (
          code TEXT PRIMARY KEY,
          device_id TEXT NOT NULL,
          pkg_id TEXT NOT NULL,
          pkg_name TEXT NOT NULL,
          created_at_ms INTEGER NOT NULL
        )
      `).run().catch(() => {});
      await ensureLaptopPathCacheTable(env);
    } catch (e) {
      console.warn("ensureLaptopTables warning:", e?.message || e);
      laptopSchemaInitByDb.delete(db);
    }
  })();
  laptopSchemaInitByDb.set(db, init);
  return init;
}

export async function getOrCreateLaptopToken(env) {
  if (!env.DB) return "";
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='laptop_agent_token'").first();
    if (row?.value && String(row.value).trim().length >= 24) {
      return String(row.value).trim();
    }
    const token = generateSecureToken();
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('laptop_agent_token', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(token).run();
    return token;
  } catch (e) {
    console.error("getOrCreateLaptopToken error:", e);
    return "";
  }
}

export async function rotateLaptopToken(env) {
  const token = generateSecureToken();
  await env.DB.prepare(`
    INSERT INTO settings(key, value) VALUES('laptop_agent_token', ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `).bind(token).run();
  return token;
}

export async function verifyLaptopToken(env, incomingToken) {
  if (!incomingToken) return false;
  const saved = await getOrCreateLaptopToken(env);
  if (!saved) return false;
  return timingSafeEqualStr(String(incomingToken).trim(), saved);
}

export async function listLaptopDevices(env) {
  await ensureLaptopTables(env);
  if (!env.DB) return [];
  const { results } = await env.DB.prepare(
    "SELECT * FROM laptop_devices ORDER BY last_seen DESC"
  ).all();
  const now = Date.now();
  return (results || []).map(d => {
    const lastSeenMs = Number(d.last_seen || 0);
    const agoSec = lastSeenMs > 0 ? Math.max(0, Math.round((now - lastSeenMs) / 1000)) : null;
    return {
      ...d,
      online: lastSeenMs > 0 && (now - lastSeenMs) <= ONLINE_THRESHOLD_MS,
      agoSec
    };
  });
}

export async function getLaptopDevice(env, deviceId) {
  await ensureLaptopTables(env);
  if (!env.DB || !deviceId) return null;
  const d = await env.DB.prepare("SELECT * FROM laptop_devices WHERE device_id = ?").bind(String(deviceId)).first();
  if (!d) return null;
  const now = Date.now();
  const lastSeenMs = Number(d.last_seen || 0);
  return {
    ...d,
    online: lastSeenMs > 0 && (now - lastSeenMs) <= ONLINE_THRESHOLD_MS,
    agoSec: lastSeenMs > 0 ? Math.max(0, Math.round((now - lastSeenMs) / 1000)) : null
  };
}

export async function deleteLaptopDevice(env, deviceId) {
  await ensureLaptopTables(env);
  if (!env.DB || !deviceId) return false;
  const id = String(deviceId);
  await env.DB.prepare("DELETE FROM laptop_commands WHERE device_id = ?").bind(id).run().catch(() => {});
  await env.DB.prepare("DELETE FROM laptop_search_cache WHERE device_id = ?").bind(id).run().catch(() => {});
  await env.DB.prepare("DELETE FROM laptop_path_cache WHERE device_id = ?").bind(id).run().catch(() => {});
  await deleteLaptopProfile(env, id);
  await env.DB.prepare("DELETE FROM settings WHERE key IN (?, ?, ?, ?, ?)")
    .bind(
      `laptop_print_prefs_${id}`,
      `laptop_wifi_known_${id}`,
      `laptop_wifi_last_${id}`,
      `laptop_tunnel_prefs_${id}`,
      `laptop_tunnel_state_${id}`
    )
    .run().catch(() => {});
  await env.DB.prepare("DELETE FROM laptop_devices WHERE device_id = ?").bind(id).run();
  return true;
}

function formatAgoIndonesian(agoSec) {
  if (agoSec === null || agoSec === undefined) return "belum pernah aktif";
  if (agoSec < 60) return `${agoSec} detik lalu`;
  if (agoSec < 3600) return `${Math.floor(agoSec / 60)} menit lalu`;
  if (agoSec < 86400) return `${Math.floor(agoSec / 3600)} jam lalu`;
  return `${Math.floor(agoSec / 86400)} hari lalu`;
}

function actionLabel(action) {
  if (action === "shield") return "🛡️ Kunci Layar (Telegram)";
  if (action === "unlock") return "🔓 Buka Kunci Layar";
  if (action === "lock") return "🔒 Lock Windows";
  if (action === "sleep") return "💤 Sleep (Tidur)";
  if (action === "shutdown") return "⏻ Shutdown (Matikan)";
  if (action === "app_install") return "📥 Instalasi Aplikasi";
  if (action === "app_bundle") return "📦 Instalasi Paket Aplikasi";
  if (action === "app_search") return "🔍 Pencarian Aplikasi WinGet";
  if (action === "app_upgrade_all") return "⬆️ Update Semua Aplikasi";
  if (action === "driver_scan") return "🔍 Pemindaian Driver Resmi";
  if (action === "driver_update") return "🧩 Update Driver Resmi";
  if (action === "sys_health") return "📊 Cek Kondisi Laptop";
  if (action === "file_list") return "📂 Buka Folder Laptop";
  if (action === "file_search") return "🔍 Pencarian File Laptop";
  if (action === "file_upload") return "📥 Ambil File Laptop → Telegram";
  if (action === "file_download") return "📤 Kirim File Telegram → Laptop";
  if (action === "print_printers") return "📋 Cek Daftar Printer";
  if (action === "print_file") return "🖨️ Cetak Dokumen / Foto";
  if (action === "print_clear_queue") return "🧹 Bersihkan Antrean Cetak";
  if (action === "wifi_scan") return "📡 Scan Perangkat Wi-Fi";
  if (action === "tunnel_start") return "🌐 Nyalakan Mini-Tunnel";
  if (action === "tunnel_stop") return "🛑 Matikan Mini-Tunnel";
  if (action === "tunnel_status") return "🔄 Cek Status Mini-Tunnel";
  if (action === "tunnel_scan") return "🔍 Scan Port Web Aktif";
  return action;
}

/**
 * Buat antrean perintah untuk laptop (dengan TTL 90 detik & validasi payload ketat).
 */
export async function queueLaptopCommand(env, deviceId, action, requestedByChatId, payloadObj = null) {
  await ensureLaptopTables(env);
  const allowed = [
    "shield", "unlock", "lock", "sleep", "shutdown",
    "app_install", "app_bundle", "app_search", "app_upgrade_all",
    "driver_scan", "driver_update", "sys_health",
    "file_list", "file_search", "file_upload", "file_download",
    "print_printers", "print_file", "print_clear_queue", "wifi_scan",
    "tunnel_start", "tunnel_stop", "tunnel_status", "tunnel_scan"
  ];
  if (!allowed.includes(action)) {
    return { ok: false, error: "Aksi tidak dikenali." };
  }

  let cleanPayload = null;
  if (action === "app_install") {
    const pkgId = String(payloadObj?.id || "").trim();
    if (!isValidWingetId(pkgId)) {
      return { ok: false, error: "ID paket WinGet tidak valid." };
    }
    cleanPayload = { id: pkgId, name: String(payloadObj?.name || pkgId).trim().slice(0, 64) };
  } else if (action === "app_bundle") {
    const ids = Array.isArray(payloadObj?.ids)
      ? payloadObj.ids.map(x => String(x || "").trim()).filter(isValidWingetId).slice(0, 12)
      : [];
    if (ids.length === 0) {
      return { ok: false, error: "Daftar paket bundel kosong atau tidak valid." };
    }
    cleanPayload = {
      bundleId: String(payloadObj?.bundleId || "custom").slice(0, 32),
      name: String(payloadObj?.name || "Paket Aplikasi").slice(0, 64),
      ids
    };
  } else if (action === "app_search") {
    const q = sanitizeSearchQuery(payloadObj?.query);
    if (q.length < 2) {
      return { ok: false, error: "Kata kunci pencarian minimal 2 karakter." };
    }
    cleanPayload = { query: q };
  } else if (action === "file_list") {
    const p = String(payloadObj?.path || "DESKTOP").trim().slice(0, 420);
    const pg = Math.max(0, parseInt(payloadObj?.page, 10) || 0);
    cleanPayload = { path: p || "DESKTOP", page: pg };
  } else if (action === "file_search") {
    const q = sanitizeFileSearchQuery(payloadObj?.query);
    if (q.length < 2) {
      return { ok: false, error: "Kata kunci pencarian file minimal 2 karakter." };
    }
    const root = String(payloadObj?.root || "USER").trim().slice(0, 420);
    cleanPayload = { root: root || "USER", query: q };
  } else if (action === "file_upload") {
    const p = String(payloadObj?.path || "").trim().slice(0, 500);
    if (!p) {
      return { ok: false, error: "Lokasi file tidak valid." };
    }
    cleanPayload = { path: p, name: sanitizeFileName(payloadObj?.name || "file_laptop", "file_laptop") };
  } else if (action === "file_download") {
    const fileId = String(payloadObj?.fileId || "").trim().slice(0, 200);
    if (!fileId) {
      return { ok: false, error: "ID file Telegram tidak valid." };
    }
    const destDir = String(payloadObj?.destDir || "DESKTOP").trim().slice(0, 420);
    const destCode = String(payloadObj?.destCode || "").trim().slice(0, 16);
    const fileName = sanitizeFileName(payloadObj?.fileName || "file_telegram", "file_telegram");
    cleanPayload = { destDir: destDir || "DESKTOP", destCode, fileName, fileId };
  } else if (action === "print_file") {
    const fileId = String(payloadObj?.fileId || "").trim().slice(0, 200);
    if (!fileId) {
      return { ok: false, error: "ID file cetak Telegram tidak valid." };
    }
    const fileName = sanitizeFileName(payloadObj?.fileName || "dokumen.pdf", "dokumen.pdf");
    const printerName = String(payloadObj?.printerName || "").trim().slice(0, 140);
    const copies = Math.min(10, Math.max(1, parseInt(payloadObj?.copies, 10) || 1));
    cleanPayload = { fileId, fileName, printerName, copies };
  } else if (action === "print_clear_queue") {
    const printerName = String(payloadObj?.printerName || "").trim().slice(0, 140);
    cleanPayload = { printerName };
  } else if (action === "tunnel_start") {
    const parsed = parseTunnelTarget(payloadObj?.targetUrl || payloadObj?.port || "");
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    cleanPayload = {
      targetUrl: parsed.targetUrl,
      host: parsed.host,
      port: parsed.port,
      label: String(payloadObj?.label || parsed.label).slice(0, 64),
      durationMin: clampTunnelDuration(payloadObj?.durationMin)
    };
  }

  const dev = await getLaptopDevice(env, deviceId);
  if (!dev) {
    return { ok: false, error: "Perangkat laptop tidak ditemukan." };
  }
  const now = Date.now();
  const staleMs = now - Number(dev.last_seen || 0);
  if (staleMs > 90 * 1000) {
    return {
      ok: false,
      offline: true,
      device: dev,
      error: `Laptop *${escapeMd(dev.hostname)}* sedang OFFLINE (terakhir aktif ${formatAgoIndonesian(dev.agoSec)}). Perintah dibatalkan agar laptop tidak mengeksekusi perintah lama saat nanti dinyalakan.`
    };
  }

  // Batalkan perintah pending lama yang mungkin masih menggantung agar tidak menumpuk
  await env.DB.prepare(
    "UPDATE laptop_commands SET status = 'EXPIRED' WHERE device_id = ? AND status = 'PENDING'"
  ).bind(dev.device_id).run().catch(() => {});

  const cmdId = crypto.randomUUID();
  const payloadJson = cleanPayload ? JSON.stringify(cleanPayload) : null;
  await env.DB.prepare(`
    INSERT INTO laptop_commands (id, device_id, action, payload, status, requested_by, created_at_ms, expires_at_ms)
    VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?)
  `).bind(
    cmdId,
    dev.device_id,
    action,
    payloadJson,
    String(requestedByChatId || ""),
    now,
    now + COMMAND_TTL_MS
  ).run();

  return { ok: true, commandId: cmdId, device: dev, action, payload: cleanPayload };
}

/**
 * Endpoint HTTP POST /api/laptop/poll (agen Windows 10; default polling 15 detik).
 */
export async function handleLaptopPoll(request, env, notifyAdminFn) {
  const token = request.headers.get("x-laptop-token") || "";
  if (!(await verifyLaptopToken(env, token))) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: "Invalid JSON" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const deviceId = String(body.deviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  const hostname = String(body.hostname || "Windows-PC").trim().slice(0, 64);
  if (!deviceId) {
    return new Response(JSON.stringify({ ok: false, error: "Missing deviceId" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  await ensureLaptopTables(env);
  const now = Date.now();
  const isHeartbeat = Boolean(body.heartbeat);

  const existing = await env.DB.prepare("SELECT device_id, last_seen, shield_locked, is_admin FROM laptop_devices WHERE device_id = ?")
    .bind(deviceId).first();
  const isNewDevice = !existing;
  const hasShieldField = Object.prototype.hasOwnProperty.call(body, "shieldLocked");
  const shieldLockedVal = body.shieldLocked ? 1 : 0;
  const hasAdminField = Object.prototype.hasOwnProperty.call(body, "isAdmin");
  const isAdminVal = body.isAdmin ? 1 : 0;
  const shieldChanged = hasShieldField && existing && Number(existing.shield_locked || 0) !== shieldLockedVal;
  const adminChanged = hasAdminField && existing && Number(existing.is_admin || 0) !== isAdminVal;
  const shouldWriteDevice = isNewDevice || isHeartbeat || shieldChanged || adminChanged || (now - Number(existing?.last_seen || 0)) >= 20000;

  if (shouldWriteDevice) {
    const username = String(body.username || "").trim().slice(0, 64);
    const osInfo = String(body.osInfo || "Windows 10").trim().slice(0, 96);
    const hasBatteryField = isHeartbeat || Object.prototype.hasOwnProperty.call(body, "batteryPct");
    const batteryPct = (body.batteryPct !== null && body.batteryPct !== undefined && !Number.isNaN(Number(body.batteryPct)))
      ? Math.max(0, Math.min(100, Math.round(Number(body.batteryPct))))
      : null;
    const isCharging = body.isCharging ? 1 : 0;
    const localIp = String(body.localIp || "").trim().slice(0, 45);

    await env.DB.prepare(`
      INSERT INTO laptop_devices (device_id, hostname, username, os_info, battery_pct, is_charging, local_ip, shield_locked, is_admin, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        hostname = excluded.hostname,
        username = CASE WHEN excluded.username != '' THEN excluded.username ELSE laptop_devices.username END,
        os_info = CASE WHEN excluded.os_info != '' THEN excluded.os_info ELSE laptop_devices.os_info END,
        battery_pct = CASE WHEN ? = 1 THEN excluded.battery_pct ELSE laptop_devices.battery_pct END,
        is_charging = CASE WHEN ? = 1 THEN excluded.is_charging ELSE laptop_devices.is_charging END,
        local_ip = CASE WHEN excluded.local_ip != '' THEN excluded.local_ip ELSE laptop_devices.local_ip END,
        shield_locked = CASE WHEN ? = 1 THEN excluded.shield_locked ELSE laptop_devices.shield_locked END,
        is_admin = CASE WHEN ? = 1 THEN excluded.is_admin ELSE laptop_devices.is_admin END,
        last_seen = excluded.last_seen
    `).bind(
      deviceId, hostname, username, osInfo, batteryPct, isCharging, localIp, shieldLockedVal, isAdminVal, now,
      hasBatteryField ? 1 : 0, hasBatteryField ? 1 : 0, hasShieldField ? 1 : 0, hasAdminField ? 1 : 0
    ).run();

    if (isNewDevice && typeof notifyAdminFn === "function") {
      await notifyAdminFn(
        `💻 *Laptop Windows Baru Berhasil Terhubung!*\n\n` +
        `• *Nama Perangkat:* \`${escapeMd(hostname)}\`\n` +
        (username ? `• *Pengguna:* \`${escapeMd(username)}\`\n` : "") +
        `• *OS:* ${escapeMd(osInfo)}\n` +
        `• *Mode:* ${isAdminVal ? "👑 Administrator (Auto-Install Aktif)" : "👤 User Biasa"}\n` +
        `• *Status:* 🟢 *ONLINE*\n\n` +
        `Anda sekarang dapat mengontrol layar, daya, instalasi aplikasi, dan pembaruan driver langsung dari Telegram.`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "🛡️ Kunci Layar", callback_data: `laptop_act_shield_${deviceId}` },
                { text: "🔓 Buka Kunci", callback_data: `laptop_act_unlock_${deviceId}` }
              ],
              [
                { text: "📦 Install Aplikasi", callback_data: `laptop_apps_${deviceId}` },
                { text: "🧩 Driver & Update", callback_data: `laptop_drv_${deviceId}` }
              ],
              [
                { text: "🔒 Lock Win", callback_data: `laptop_act_lock_${deviceId}` },
                { text: "💤 Sleep", callback_data: `laptop_act_sleep_${deviceId}` },
                { text: "⏻ Shutdown", callback_data: `laptop_confirm_shutdown_${deviceId}` }
              ],
              [
                { text: "💻 Menu Kunci Laptop", callback_data: "menu_admin_laptop" }
              ]
            ]
          }
        }
      ).catch(() => {});
    }
  }

  // Pembersihan antrean hanya pada heartbeat (sekitar 20 detik), bukan setiap polling.
  // Query pengambilan perintah tetap menyaring expires_at_ms sehingga perintah kedaluwarsa tidak pernah dikirim.
  if (isHeartbeat) {
    await env.DB.prepare(
      "UPDATE laptop_commands SET status = 'EXPIRED' WHERE device_id = ? AND status = 'PENDING' AND expires_at_ms < ?"
    ).bind(deviceId, now).run().catch(() => {});
  }

  // Ambil 1 perintah aktif tertua dan tandai DISPATCHED secara atomik (at-most-once agar Sleep/Shutdown tidak pernah jalan 2x)
  let dispatchedCmd = null;
  const cmd = await env.DB.prepare(`
    SELECT id, action, payload FROM laptop_commands
    WHERE device_id = ? AND status = 'PENDING' AND expires_at_ms >= ?
    ORDER BY created_at_ms ASC LIMIT 1
  `).bind(deviceId, now).first();

  if (cmd) {
    const claim = await env.DB.prepare(
      "UPDATE laptop_commands SET status = 'DISPATCHED' WHERE id = ? AND status = 'PENDING'"
    ).bind(cmd.id).run();
    if ((claim?.meta?.changes ?? 1) > 0) {
      let parsedPayload = null;
      if (cmd.payload) {
        try { parsedPayload = JSON.parse(cmd.payload); } catch { parsedPayload = null; }
      }
      const agentVer = Number(body.agentVer || 1);
      const compatV1Actions = [
        "sys_health", "file_list", "file_search", "file_upload", "file_download",
        "print_printers", "print_file", "print_clear_queue", "wifi_scan",
        "tunnel_start", "tunnel_stop", "tunnel_status", "tunnel_scan"
      ];
      if (compatV1Actions.includes(cmd.action) && agentVer < 2) {
        dispatchedCmd = { id: cmd.id, action: "driver_scan", payload: { mode: cmd.action, data: parsedPayload } };
      } else {
        dispatchedCmd = { id: cmd.id, action: cmd.action, payload: parsedPayload };
      }
    }
  }

  return new Response(JSON.stringify({
    ok: true,
    serverTime: now,
    command: dispatchedCmd
  }), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

/**
 * Endpoint HTTP POST /api/laptop/ack (agen melapor status RUNNING / DONE / FAILED)
 */
export async function handleLaptopAck(request, env) {
  const token = request.headers.get("x-laptop-token") || "";
  if (!(await verifyLaptopToken(env, token))) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: "Invalid JSON" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const commandId = String(body.commandId || "").trim();
  const deviceId = String(body.deviceId || "").trim();
  const status = body.status === "FAILED" ? "FAILED" : (body.status === "RUNNING" ? "RUNNING" : "DONE");
  const message = String(body.message || "").trim().slice(0, 2400);
  if (!commandId) {
    return new Response(JSON.stringify({ ok: false, error: "Missing commandId" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  await ensureLaptopTables(env);
  const cmd = await env.DB.prepare("SELECT * FROM laptop_commands WHERE id = ?").bind(commandId).first();
  if (!cmd) {
    return new Response(JSON.stringify({ ok: false, error: "Command not found" }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const now = Date.now();
  const targetDevId = deviceId || cmd.device_id;

  // Status RUNNING: kirim update progres ke Telegram tanpa menutup perintah
  if (status === "RUNNING") {
    await env.DB.prepare(
      "UPDATE laptop_commands SET status = 'RUNNING', result_msg = ? WHERE id = ? AND status IN ('PENDING', 'DISPATCHED')"
    ).bind(message, commandId).run().catch(() => {});
    if (cmd.requested_by && message) {
      const dev = await env.DB.prepare("SELECT hostname FROM laptop_devices WHERE device_id = ?")
        .bind(cmd.device_id).first().catch(() => null);
      const devName = dev?.hostname || cmd.device_id;
      await sendText(env, cmd.requested_by,
        `⚙️ *Sedang Diproses di* \`${escapeMd(devName)}\`\n\n${escapeMd(message)}`,
        { parse_mode: "Markdown" }
      ).catch(() => {});
    }
    return new Response(JSON.stringify({ ok: true, status: "RUNNING" }), {
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const updateRes = await env.DB.prepare(
    "UPDATE laptop_commands SET status = ?, result_msg = ?, executed_at_ms = ? WHERE id = ? AND status IN ('PENDING', 'DISPATCHED', 'RUNNING')"
  ).bind(status, message, now, commandId).run();

  const newlyCompleted = (updateRes?.meta?.changes ?? 1) > 0;
  const timeWib = new Date(now).toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  const actionSummary = `${cmd.action} (${status === "DONE" ? "sukses" : "gagal"} ${timeWib} WIB)`;
  if (targetDevId) {
    if (status === "DONE" && cmd.action === "shield") {
      await env.DB.prepare(
        "UPDATE laptop_devices SET last_action = ?, last_seen = ?, shield_locked = 1 WHERE device_id = ?"
      ).bind(actionSummary, now, targetDevId).run().catch(() => {});
    } else if (status === "DONE" && ["unlock", "lock", "sleep", "shutdown"].includes(cmd.action)) {
      await env.DB.prepare(
        "UPDATE laptop_devices SET last_action = ?, last_seen = ?, shield_locked = 0 WHERE device_id = ?"
      ).bind(actionSummary, now, targetDevId).run().catch(() => {});
    } else {
      await env.DB.prepare(
        "UPDATE laptop_devices SET last_action = ?, last_seen = ? WHERE device_id = ?"
      ).bind(actionSummary, now, targetDevId).run().catch(() => {});
    }
  }

  if (newlyCompleted && cmd.requested_by) {
    const dev = await env.DB.prepare("SELECT hostname FROM laptop_devices WHERE device_id = ?")
      .bind(cmd.device_id).first().catch(() => null);
    const devName = dev?.hostname || cmd.device_id;

    if (status === "DONE" && cmd.action === "file_list" && body.fileList) {
      await sendFileListTelegramResult(env, cmd.requested_by, cmd.device_id, devName, body.fileList).catch(() => {});
    } else if (status === "DONE" && cmd.action === "file_search" && body.fileSearch) {
      await sendFileSearchTelegramResult(env, cmd.requested_by, cmd.device_id, devName, body.fileSearch).catch(() => {});
    } else if (status === "DONE" && cmd.action === "print_printers" && body.printerList) {
      await sendPrinterListTelegramResult(env, cmd.requested_by, cmd.device_id, devName, body.printerList).catch(() => {});
    } else if (status === "DONE" && cmd.action === "wifi_scan" && body.wifiScan) {
      await sendWifiScanTelegramResult(env, cmd.requested_by, cmd.device_id, devName, body.wifiScan).catch(() => {});
    } else if (["tunnel_start", "tunnel_stop", "tunnel_status", "tunnel_scan"].includes(cmd.action)) {
      await sendTunnelTelegramResult(env, cmd.requested_by, cmd.device_id, devName, cmd.action, status, message, body.tunnelInfo).catch(() => {});
    } else {
      const icon = status === "DONE" ? "✅" : "⚠️";
      let statusText = status === "DONE"
        ? `${icon} *${actionLabel(cmd.action)} Selesai!*\n\n` +
          `• 💻 *Laptop:* \`${escapeMd(devName)}\`\n` +
          `• 🕒 *Waktu:* ${timeWib} WIB\n` +
          (message ? `\n${escapeMd(message)}` : "")
        : `${icon} *Gagal Menjalankan ${actionLabel(cmd.action)}*\n\n` +
          `• 💻 *Laptop:* \`${escapeMd(devName)}\`\n` +
          `• Keterangan: ${escapeMd(message || "Kesalahan sistem Windows")}`;

      const ackKb = [];

      // Jika hasil pencarian aplikasi WinGet, simpan ke cache pendek & buat tombol klik langsung
      if (status === "DONE" && cmd.action === "app_search" && Array.isArray(body.searchResults)) {
        const results = body.searchResults.filter(r => r && isValidWingetId(String(r.id || ""))).slice(0, 6);
        if (results.length > 0) {
          await env.DB.prepare("DELETE FROM laptop_search_cache WHERE created_at_ms < ?")
            .bind(now - 24 * 60 * 60 * 1000).run().catch(() => {});
          const lines = [];
          for (let i = 0; i < results.length; i++) {
            const item = results[i];
            const pkgId = String(item.id).trim();
            const pkgName = String(item.name || pkgId).trim().slice(0, 42);
            const pkgVer = String(item.version || "").trim().slice(0, 20);
            const code = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
            await env.DB.prepare(
              "INSERT OR REPLACE INTO laptop_search_cache (code, device_id, pkg_id, pkg_name, created_at_ms) VALUES (?, ?, ?, ?, ?)"
            ).bind(code, cmd.device_id, pkgId, pkgName, now).run().catch(() => {});
            lines.push(`${i + 1}. *${escapeMd(pkgName)}* (\`${escapeMd(pkgId)}\`${pkgVer ? ` v${escapeMd(pkgVer)}` : ""})`);
            ackKb.push([{ text: `📥 Pasang ${pkgName.slice(0, 34)}`, callback_data: `laptop_si_${code}` }]);
          }
          statusText =
            `🔍 *Hasil Pencarian WinGet di* \`${escapeMd(devName)}\`\n` +
            `Kata kunci: \`${escapeMd(body.searchQuery || "")}\`\n\n` +
            lines.join("\n") +
            `\n\nTekan salah satu tombol di bawah untuk langsung memasang di laptop:`;
        }
        ackKb.push([{ text: "🔍 Cari Aplikasi Lain", callback_data: `laptop_srch_${cmd.device_id}` }]);
      } else if (status === "DONE" && cmd.action === "file_download") {
        let dlPayload = {};
        try { dlPayload = JSON.parse(cmd.payload || "{}"); } catch {}
        if (dlPayload.destCode) {
          ackKb.push([
            { text: "📤 Kirim File Lagi", callback_data: `laptop_fp_${dlPayload.destCode}` },
            { text: "📂 Lihat Isi Folder", callback_data: `laptop_fd_${dlPayload.destCode}_0` }
          ]);
        }
        ackKb.push([{ text: "📁 Beranda File Manager", callback_data: `laptop_fm_${cmd.device_id}` }]);
      } else if (cmd.action === "print_file" || cmd.action === "print_clear_queue") {
        ackKb.push([
          { text: "🖨️ Cetak File Lagi", callback_data: `laptop_pr_go_${cmd.device_id}` },
          { text: "📋 Daftar Printer", callback_data: `laptop_pr_ls_${cmd.device_id}` }
        ]);
        ackKb.push([{ text: "🖨️ Menu Cetak Jarak Jauh", callback_data: `laptop_pr_${cmd.device_id}` }]);
      } else if (status === "DONE" && cmd.action === "sys_health") {
        ackKb.push([
          { text: "🔄 Cek Ulang Kondisi", callback_data: `laptop_hlth_${cmd.device_id}` },
          { text: "🧩 Driver & Update", callback_data: `laptop_drv_${cmd.device_id}` }
        ]);
      } else if (status === "DONE" && cmd.action === "driver_scan" && Number(body.driverCount || 0) > 0) {
        ackKb.push([{ text: `⬇️ Pasang Semua (${body.driverCount} Driver)`, callback_data: `laptop_drvupd_${cmd.device_id}` }]);
      } else if (status === "DONE" && cmd.action === "shield") {
        ackKb.push([{ text: "🔓 Buka Kunci Sekarang", callback_data: `laptop_act_unlock_${cmd.device_id}` }]);
      } else if (status === "DONE" && cmd.action === "unlock") {
        ackKb.push([{ text: "🛡️ Kunci Layar Lagi", callback_data: `laptop_act_shield_${cmd.device_id}` }]);
      }

      ackKb.push([{ text: "💻 Menu Kunci & Aplikasi Laptop", callback_data: "menu_admin_laptop" }]);
      await sendText(env, cmd.requested_by, statusText, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: ackKb }
      }).catch(() => {});
    }
  }

  return new Response(JSON.stringify({ ok: true, status }), {
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

/**
 * Generator skrip PowerShell layar kunci penuh Windows 10 (GET /laptop/shield.ps1)
 * Menampilkan layar kunci fullscreen selalu-di-atas di semua monitor dan otomatis terbuka saat perintah unlock diterima.
 */
export function renderWindowsShieldPs1() {
  return [
    "# Multimediatama Laptop Guard - Fullscreen Lock Shield (Windows 10 Native WinForms)",
    "$ErrorActionPreference = 'SilentlyContinue'",
    "",
    "$mutexCreated = $false",
    "$mutex = New-Object System.Threading.Mutex($true, 'Local\\MultimediatamaLaptopGuardShield', [ref]$mutexCreated)",
    "if (-not $mutexCreated) { exit 0 }",
    "",
    "$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path",
    "$FlagPath = Join-Path $ScriptDir 'shield.active'",
    "$PidPath = Join-Path $ScriptDir 'shield.pid'",
    "if (-not (Test-Path $FlagPath)) { exit 0 }",
    "try { Set-Content -Path $PidPath -Value ([string]$PID) -Encoding ASCII } catch {}",
    "",
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "[System.Windows.Forms.Application]::EnableVisualStyles()",
    "",
    "$script:AllowClose = $false",
    "$bgDark = [System.Drawing.Color]::FromArgb(10, 15, 30)",
    "$cardBg = [System.Drawing.Color]::FromArgb(20, 30, 52)",
    "$accentRed = [System.Drawing.Color]::FromArgb(239, 68, 68)",
    "$accentBlue = [System.Drawing.Color]::FromArgb(56, 189, 248)",
    "$textWhite = [System.Drawing.Color]::FromArgb(248, 250, 252)",
    "$textMuted = [System.Drawing.Color]::FromArgb(148, 163, 184)",
    "",
    "$screens = [System.Windows.Forms.Screen]::AllScreens",
    "$primaryForm = $null",
    "$secondaryForms = @()",
    "",
    "foreach ($scr in $screens) {",
    "  $f = New-Object System.Windows.Forms.Form",
    "  $f.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None",
    "  $f.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual",
    "  $f.Bounds = $scr.Bounds",
    "  $f.BackColor = $bgDark",
    "  $f.TopMost = $true",
    "  $f.ShowInTaskbar = $false",
    "  $f.ControlBox = $false",
    "  $f.KeyPreview = $true",
    "  $f.Add_FormClosing({ param($s, $e) if (-not $script:AllowClose) { $e.Cancel = $true } })",
    "  $f.Add_KeyDown({ param($s, $e) $e.Handled = $true; $e.SuppressKeyPress = $true })",
    "  if ($scr.Primary -or (-not $primaryForm)) {",
    "    $primaryForm = $f",
    "  } else {",
    "    $secondaryForms += $f",
    "  }",
    "}",
    "",
    "$cardW = [Math]::Min(740, [Math]::Max(380, $primaryForm.Width - 60))",
    "$cardH = 340",
    "$card = New-Object System.Windows.Forms.Panel",
    "$card.Size = New-Object System.Drawing.Size($cardW, $cardH)",
    "$card.Location = New-Object System.Drawing.Point(([int](($primaryForm.Width - $cardW) / 2)), ([int](($primaryForm.Height - $cardH) / 2)))",
    "$card.BackColor = $cardBg",
    "$primaryForm.Controls.Add($card)",
    "",
    "$bar = New-Object System.Windows.Forms.Panel",
    "$bar.Size = New-Object System.Drawing.Size($cardW, 6)",
    "$bar.Location = New-Object System.Drawing.Point(0, 0)",
    "$bar.BackColor = $accentRed",
    "$card.Controls.Add($bar)",
    "",
    "$lblBadge = New-Object System.Windows.Forms.Label",
    "$lblBadge.Text = '[  LAYAR TERKUNCI / LOCKED  ]'",
    "$lblBadge.Font = New-Object System.Drawing.Font('Segoe UI', 24, [System.Drawing.FontStyle]::Bold)",
    "$lblBadge.ForeColor = $accentRed",
    "$lblBadge.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter",
    "$lblBadge.Size = New-Object System.Drawing.Size($cardW, 56)",
    "$lblBadge.Location = New-Object System.Drawing.Point(0, 42)",
    "$card.Controls.Add($lblBadge)",
    "",
    "$lblClock = New-Object System.Windows.Forms.Label",
    "$lblClock.Text = (Get-Date).ToString('HH:mm:ss')",
    "$lblClock.Font = New-Object System.Drawing.Font('Segoe UI', 36, [System.Drawing.FontStyle]::Bold)",
    "$lblClock.ForeColor = $accentBlue",
    "$lblClock.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter",
    "$lblClock.Size = New-Object System.Drawing.Size($cardW, 72)",
    "$lblClock.Location = New-Object System.Drawing.Point(0, 114)",
    "$card.Controls.Add($lblClock)",
    "",
    "$lblHost = New-Object System.Windows.Forms.Label",
    "$lblHost.Text = \"Perangkat: $env:COMPUTERNAME  |  Pengguna: $env:USERNAME\"",
    "$lblHost.Font = New-Object System.Drawing.Font('Segoe UI', 10.5, [System.Drawing.FontStyle]::Regular)",
    "$lblHost.ForeColor = $textMuted",
    "$lblHost.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter",
    "$lblHost.Size = New-Object System.Drawing.Size($cardW, 28)",
    "$lblHost.Location = New-Object System.Drawing.Point(0, 206)",
    "$card.Controls.Add($lblHost)",
    "",
    "$lblSub = New-Object System.Windows.Forms.Label",
    "$lblSub.Text = 'Buka kunci layar ini melalui Bot Telegram Multimediatama AI'",
    "$lblSub.Font = New-Object System.Drawing.Font('Segoe UI', 11.5, [System.Drawing.FontStyle]::Bold)",
    "$lblSub.ForeColor = $textWhite",
    "$lblSub.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter",
    "$lblSub.Size = New-Object System.Drawing.Size($cardW, 34)",
    "$lblSub.Location = New-Object System.Drawing.Point(0, 256)",
    "$card.Controls.Add($lblSub)",
    "",
    "$timer = New-Object System.Windows.Forms.Timer",
    "$timer.Interval = 300",
    "$timer.Add_Tick({",
    "  if (-not (Test-Path $FlagPath)) {",
    "    $script:AllowClose = $true",
    "    $timer.Stop()",
    "    foreach ($sf in $secondaryForms) { try { $sf.Close() } catch {} }",
    "    try { $primaryForm.Close() } catch {}",
    "    [System.Windows.Forms.Application]::Exit()",
    "    return",
    "  }",
    "  $lblClock.Text = (Get-Date).ToString('HH:mm:ss')",
    "  foreach ($sf in $secondaryForms) { try { $sf.TopMost = $true } catch {} }",
    "  try {",
    "    $primaryForm.TopMost = $true",
    "    $primaryForm.BringToFront()",
    "    $primaryForm.Activate()",
    "  } catch {}",
    "})",
    "$timer.Start()",
    "",
    "foreach ($sf in $secondaryForms) { $sf.Show() }",
    "[System.Windows.Forms.Application]::Run($primaryForm)",
    "try { Remove-Item -Path $PidPath -Force -ErrorAction SilentlyContinue } catch {}",
    ""
  ].join("\r\n");
}

/**
 * Generator skrip PowerShell agen Windows 10 (GET /laptop/agent.ps1)
 * Kompatibel penuh dengan Windows 10 PowerShell 5.1 tanpa dependensi tambahan.
 */
export function renderWindowsAgentPs1() {
  return [
    "# Multimediatama Laptop Guard Agent (Windows 10 Native PowerShell)",
    "# Mendukung: Kunci/Buka Layar, Lock Win, Sleep, Shutdown, Install Aplikasi (WinGet) & Update Driver",
    "$ErrorActionPreference = 'SilentlyContinue'",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 3072",
    "",
    "# Pastikan hanya 1 instance agen berjalan di laptop ini",
    "$mutexCreated = $false",
    "$mutex = New-Object System.Threading.Mutex($true, 'Local\\MultimediatamaLaptopGuardAgent', [ref]$mutexCreated)",
    "if (-not $mutexCreated) { exit 0 }",
    "",
    "$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path",
    "$ConfigPath = Join-Path $ScriptDir 'config.json'",
    "$LogPath = Join-Path $ScriptDir 'agent.log'",
    "$ShieldPath = Join-Path $ScriptDir 'shield.ps1'",
    "$TaskRunnerPath = Join-Path $ScriptDir 'task_runner.ps1'",
    "$LockFlagPath = Join-Path $ScriptDir 'shield.active'",
    "$ShieldPidPath = Join-Path $ScriptDir 'shield.pid'",
    "",
    "function Write-AgentLog([string]$msg) {",
    "  try {",
    "    $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')",
    "    Add-Content -Path $LogPath -Value \"[$ts] $msg\" -Encoding UTF8",
    "    if ((Test-Path $LogPath) -and ((Get-Item $LogPath).Length -gt 262144)) {",
    "      $tail = Get-Content $LogPath -Tail 120",
    "      Set-Content -Path $LogPath -Value $tail -Encoding UTF8",
    "    }",
    "  } catch {}",
    "}",
    "",
    "if (-not (Test-Path $ConfigPath)) {",
    "  Write-AgentLog 'config.json tidak ditemukan. Agen berhenti.'",
    "  exit 1",
    "}",
    "",
    "# Bersihkan sisa flag kunci saat Windows baru menyala agar tidak terkunci permanen setelah restart",
    "try { Remove-Item -Path $LockFlagPath -Force -ErrorAction SilentlyContinue } catch {}",
    "try { Remove-Item -Path $ShieldPidPath -Force -ErrorAction SilentlyContinue } catch {}",
    "",
    "$cfg = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json",
    "$WorkerOrigin = ([string]$cfg.workerOrigin).TrimEnd('/')",
    "$Token = [string]$cfg.token",
    "$DeviceId = [string]$cfg.deviceId",
    "$PollSec = if ($cfg.pollIntervalSec -and [int]$cfg.pollIntervalSec -ge 3) { [Math]::Min(60, [int]$cfg.pollIntervalSec) } else { 15 }",
    "",
    "function Test-IsAdmin {",
    "  try {",
    "    return ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    "  } catch { return $false }",
    "}",
    "$IsAdminMode = Test-IsAdmin",
    "",
    "function Test-ShieldRunning {",
    "  if (-not (Test-Path $LockFlagPath)) { return $false }",
    "  try {",
    "    if (Test-Path $ShieldPidPath) {",
    "      $spid = [int]((Get-Content $ShieldPidPath -Raw).Trim())",
    "      if ($spid -gt 0 -and (Get-Process -Id $spid -ErrorAction SilentlyContinue)) { return $true }",
    "    }",
    "  } catch {}",
    "  try {",
    "    $p = Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*MultimediatamaLaptopGuard*shield.ps1*' }",
    "    if ($p) { return $true }",
    "  } catch {}",
    "  return $false",
    "}",
    "",
    "function Start-ShieldScreen {",
    "  try {",
    "    $sUrl = \"$WorkerOrigin/laptop/shield.ps1?token=$Token\"",
    "    Invoke-WebRequest -Uri $sUrl -OutFile $ShieldPath -UseBasicParsing -TimeoutSec 20",
    "  } catch {",
    "    if (-not (Test-Path $ShieldPath)) {",
    "      Write-AgentLog \"Gagal mengunduh shield.ps1: $($_.Exception.Message)\"",
    "      return $false",
    "    }",
    "  }",
    "  Set-Content -Path $LockFlagPath -Value (Get-Date).ToString('o') -Encoding ASCII",
    "  if (-not (Test-ShieldRunning)) {",
    "    $shArgs = \"-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File `\"$ShieldPath`\"\"",
    "    Start-Process -FilePath 'powershell.exe' -ArgumentList $shArgs -WindowStyle Hidden",
    "    Start-Sleep -Milliseconds 600",
    "  }",
    "  return $true",
    "}",
    "",
    "function Stop-ShieldScreen {",
    "  try { Remove-Item -Path $LockFlagPath -Force -ErrorAction SilentlyContinue } catch {}",
    "  Start-Sleep -Milliseconds 500",
    "  try {",
    "    if (Test-Path $ShieldPidPath) {",
    "      $spid = [int]((Get-Content $ShieldPidPath -Raw).Trim())",
    "      if ($spid -gt 0) { Stop-Process -Id $spid -Force -ErrorAction SilentlyContinue }",
    "      Remove-Item -Path $ShieldPidPath -Force -ErrorAction SilentlyContinue",
    "    }",
    "  } catch {}",
    "  try {",
    "    Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*MultimediatamaLaptopGuard*shield.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    "  } catch {}",
    "}",
    "",
    "function Start-BackgroundTask([string]$CommandId, [string]$Action, $CmdPayload) {",
    "  try {",
    "    $tUrl = \"$WorkerOrigin/laptop/task_runner.ps1?token=$Token\"",
    "    Invoke-WebRequest -Uri $tUrl -OutFile $TaskRunnerPath -UseBasicParsing -TimeoutSec 20",
    "  } catch {",
    "    if (-not (Test-Path $TaskRunnerPath)) {",
    "      Write-AgentLog \"Gagal mengunduh task_runner.ps1: $($_.Exception.Message)\"",
    "      try { Invoke-WorkerJson '/api/laptop/ack' @{ commandId = $CommandId; deviceId = $DeviceId; status = 'FAILED'; message = 'Gagal mengunduh modul task_runner.ps1.' } | Out-Null } catch {}",
    "      return",
    "    }",
    "  }",
    "  $safeCmdId = ($CommandId -replace '[^a-zA-Z0-9_-]', '')",
    "  $taskFile = Join-Path $ScriptDir \"task_${safeCmdId}.json\"",
    "  $taskObj = @{ commandId = $CommandId; action = $Action; payload = $CmdPayload }",
    "  $taskJson = $taskObj | ConvertTo-Json -Depth 6",
    "  Set-Content -Path $taskFile -Value $taskJson -Encoding UTF8",
    "  $trArgs = \"-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `\"$TaskRunnerPath`\" -TaskFile `\"$taskFile`\"\"",
    "  Start-Process -FilePath 'powershell.exe' -ArgumentList $trArgs -WindowStyle Hidden",
    "}",
    "",
    "function Get-SysSnapshot {",
    "  $osCaption = 'Windows 10'",
    "  try {",
    "    $osObj = Get-CimInstance -ClassName Win32_OperatingSystem",
    "    if ($osObj -and $osObj.Caption) { $osCaption = $osObj.Caption.Trim() }",
    "  } catch {}",
    "  $batPct = $null",
    "  $charging = $false",
    "  try {",
    "    $bat = Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1",
    "    if ($bat) {",
    "      $batPct = [int]$bat.EstimatedChargeRemaining",
    "      $charging = ($bat.BatteryStatus -eq 2 -or $bat.BatteryStatus -eq 6 -or $bat.BatteryStatus -eq 7 -or $bat.BatteryStatus -eq 8)",
    "    }",
    "  } catch {}",
    "  $localIp = ''",
    "  try {",
    "    $ipObj = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } | Select-Object -First 1",
    "    if ($ipObj) { $localIp = $ipObj.IPAddress }",
    "  } catch {}",
    "  return @{",
    "    hostname = $env:COMPUTERNAME",
    "    username = $env:USERNAME",
    "    osInfo = $osCaption",
    "    batteryPct = $batPct",
    "    isCharging = $charging",
    "    localIp = $localIp",
    "  }",
    "}",
    "",
    "function Invoke-WorkerJson([string]$Path, [hashtable]$Payload) {",
    "  $uri = \"$WorkerOrigin$Path\"",
    "  $json = $Payload | ConvertTo-Json -Compress -Depth 4",
    "  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)",
    "  $headers = @{ 'x-laptop-token' = $Token }",
    "  return Invoke-RestMethod -Uri $uri -Method Post -Headers $headers -Body $bytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 12 -UseBasicParsing",
    "}",
    "",
    "function Execute-LaptopAction([string]$CommandId, [string]$Action, $CmdPayload) {",
    "  Write-AgentLog \"Menerima perintah: $Action (id=$CommandId)\"",
    "  if ($Action -notin @('shield', 'unlock', 'lock', 'sleep', 'shutdown')) {",
    "    Start-BackgroundTask -CommandId $CommandId -Action $Action -CmdPayload $CmdPayload",
    "    return",
    "  }",
    "  if ($Action -eq 'shield') {",
    "    $ok = Start-ShieldScreen",
    "    $st = if ($ok) { 'DONE' } else { 'FAILED' }",
    "    $msg = if ($ok) { 'Layar dikunci penuh (mode Telegram). Tekan Buka Kunci di Telegram kapan saja untuk membuka kembali.' } else { 'Gagal menampilkan layar kunci shield.ps1.' }",
    "    try { Invoke-WorkerJson '/api/laptop/ack' @{ commandId = $CommandId; deviceId = $DeviceId; status = $st; message = $msg } | Out-Null } catch {}",
    "    return",
    "  }",
    "  if ($Action -eq 'unlock') {",
    "    Stop-ShieldScreen",
    "    try { Invoke-WorkerJson '/api/laptop/ack' @{ commandId = $CommandId; deviceId = $DeviceId; status = 'DONE'; message = 'Layar laptop berhasil dibuka kembali.' } | Out-Null } catch {}",
    "    return",
    "  }",
    "  $ackMsg = ''",
    "  switch ($Action) {",
    "    'lock'     { $ackMsg = 'Layar Windows 10 langsung dikunci (LockWorkStation).' }",
    "    'sleep'    { $ackMsg = 'Laptop masuk mode Sleep (Tidur).' }",
    "    'shutdown' { $ackMsg = 'Laptop akan mati (Shutdown) dalam 5 detik.' }",
    "    default    {",
    "      try { Invoke-WorkerJson '/api/laptop/ack' @{ commandId = $CommandId; deviceId = $DeviceId; status = 'FAILED'; message = \"Aksi tidak dikenal: $Action\" } | Out-Null } catch {}",
    "      return",
    "    }",
    "  }",
    "  # Kirim ACK terlebih dahulu SEBELUM Sleep/Shutdown memutus jaringan agar perintah tidak pernah terulang",
    "  try {",
    "    Invoke-WorkerJson '/api/laptop/ack' @{ commandId = $CommandId; deviceId = $DeviceId; status = 'DONE'; message = $ackMsg } | Out-Null",
    "  } catch {",
    "    Write-AgentLog \"Peringatan ACK gagal: $($_.Exception.Message)\"",
    "  }",
    "  Start-Sleep -Milliseconds 600",
    "",
    "  try {",
    "    Stop-ShieldScreen",
    "    if ($Action -eq 'lock') {",
    "      & rundll32.exe 'user32.dll,LockWorkStation'",
    "    } elseif ($Action -eq 'sleep') {",
    "      try {",
    "        Add-Type -AssemblyName System.Windows.Forms",
    "        $okSleep = [System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)",
    "        if (-not $okSleep) {",
    "          & rundll32.exe 'powrprof.dll,SetSuspendState' '0,1,0'",
    "        }",
    "      } catch {",
    "        & rundll32.exe 'powrprof.dll,SetSuspendState' '0,1,0'",
    "      }",
    "    } elseif ($Action -eq 'shutdown') {",
    "      & shutdown.exe /s /t 5 /f /c 'Dimatikan jarak jauh melalui Multimediatama AI Bot Telegram'",
    "    }",
    "    Write-AgentLog \"Eksekusi $Action selesai.\"",
    "  } catch {",
    "    Write-AgentLog \"Gagal eksekusi ${Action}: $($_.Exception.Message)\"",
    "  }",
    "}",
    "",
    "Write-AgentLog \"Agen Laptop Guard aktif (DeviceId=$DeviceId, Admin=$IsAdminMode, Poll=${PollSec}s)\"",
    "$sysInfo = Get-SysSnapshot",
    "$lastSysRefresh = Get-Date",
    "$lastHeartbeat = (Get-Date).AddMinutes(-5)",
    "",
    "while ($true) {",
    "  try {",
    "    $now = Get-Date",
    "    if (($now - $lastSysRefresh).TotalSeconds -ge 60) {",
    "      $sysInfo = Get-SysSnapshot",
    "      $lastSysRefresh = $now",
    "    }",
    "    $sendHb = (($now - $lastHeartbeat).TotalSeconds -ge 20)",
    "    $payload = @{",
    "      deviceId = $DeviceId",
    "      hostname = $sysInfo.hostname",
    "      heartbeat = $sendHb",
    "      shieldLocked = (Test-ShieldRunning)",
    "      isAdmin = $IsAdminMode",
    "      agentVer = 2",
    "    }",
    "    if ($sendHb) {",
    "      $payload.username = $sysInfo.username",
    "      $payload.osInfo = $sysInfo.osInfo",
    "      $payload.batteryPct = $sysInfo.batteryPct",
    "      $payload.isCharging = $sysInfo.isCharging",
    "      $payload.localIp = $sysInfo.localIp",
    "    }",
    "    $resp = Invoke-WorkerJson '/api/laptop/poll' $payload",
    "    if ($sendHb) { $lastHeartbeat = $now }",
    "    if ($resp -and $resp.ok -and $resp.command -and $resp.command.id) {",
    "      Execute-LaptopAction -CommandId ([string]$resp.command.id) -Action ([string]$resp.command.action) -CmdPayload $resp.command.payload",
    "      $lastHeartbeat = (Get-Date).AddMinutes(-5)",
    "    }",
    "    Start-Sleep -Seconds $PollSec",
    "  } catch {",
    "    Start-Sleep -Seconds 10",
    "  }",
    "}",
    ""
  ].join("\r\n");
}

/**
 * Generator skrip installer 1-perintah untuk Windows 10 (GET /laptop/install.ps1?token=...)
 * Otomatis meminta UAC 1x untuk memasang Scheduled Task Mode Administrator (Auto-Install Aplikasi & Driver tanpa UAC),
 * dan otomatis fallback ke Mode User Biasa jika UAC dibatalkan.
 */
export function renderWindowsInstallPs1(workerOrigin, token) {
  const cleanOrigin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const safeToken = String(token || "").replace(/[^a-fA-F0-9_-]/g, "");
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 3072",
    "",
    `$WorkerOrigin = '${cleanOrigin}'`,
    `$Token = '${safeToken}'`,
    "$InstallDir = if ($global:MLG_INSTALL_DIR) { [string]$global:MLG_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'MultimediatamaLaptopGuard' }",
    "$TargetUser = if ($global:MLG_TARGET_USER) { [string]$global:MLG_TARGET_USER } else { [System.Security.Principal.WindowsIdentity]::GetCurrent().Name }",
    "if (-not (Test-Path $InstallDir)) { New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null }",
    "",
    "$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    "",
    "# Minta izin Administrator (UAC) 1x secara otomatis agar Install Aplikasi & Update Driver berjalan 100% tanpa pop-up",
    "if ((-not $isAdmin) -and (-not $global:MLG_ELEVATION_TRIED)) {",
    "  Write-Host ''",
    "  Write-Host '================================================================' -ForegroundColor Cyan",
    "  Write-Host '  Multimediatama Laptop Guard (Windows 10 Installer)' -ForegroundColor Cyan",
    "  Write-Host '  Fitur: Kunci/Buka Layar, Lock, Sleep, Shutdown, App & Driver' -ForegroundColor Cyan",
    "  Write-Host '================================================================' -ForegroundColor Cyan",
    "  Write-Host ''",
    "  Write-Host '[Info] Meminta izin Administrator (UAC) 1x agar Auto-Install Aplikasi & Driver aktif penuh...' -ForegroundColor Yellow",
    "  Write-Host '       Klik YES pada jendela UAC (atau klik NO untuk Mode User Biasa).' -ForegroundColor Gray",
    "  $elevRun = Join-Path $InstallDir 'install-elev.ps1'",
    "  $elevWrap = Join-Path $InstallDir 'elev-wrap.ps1'",
    "  $elevMarker = Join-Path $InstallDir 'elev.ok'",
    "  try { Remove-Item -Path $elevMarker -Force -ErrorAction SilentlyContinue } catch {}",
    "  try {",
    "    Invoke-WebRequest -Uri \"$WorkerOrigin/laptop/install.ps1?token=$Token\" -OutFile $elevRun -UseBasicParsing -TimeoutSec 20",
    "    $safeDir = $InstallDir.Replace(\"'\", \"''\")",
    "    $safeUser = $TargetUser.Replace(\"'\", \"''\")",
    "    $safeRun = $elevRun.Replace(\"'\", \"''\")",
    "    $wrapLines = @(",
    "      \"`$global:MLG_INSTALL_DIR = '$safeDir'\",",
    "      \"`$global:MLG_TARGET_USER = '$safeUser'\",",
    "      \"`$global:MLG_ELEVATION_TRIED = `$true\",",
    "      \"& '$safeRun'\"",
    "    )",
    "    Set-Content -Path $elevWrap -Value ($wrapLines -join \"`r`n\") -Encoding UTF8",
    "    $wArgs = \"-NoProfile -ExecutionPolicy Bypass -File `\"$elevWrap`\"\"",
    "    Start-Process -FilePath 'powershell.exe' -ArgumentList $wArgs -Verb RunAs -Wait",
    "    if (Test-Path $elevMarker) {",
    "      try { Remove-Item -Path $elevMarker, $elevWrap, $elevRun -Force -ErrorAction SilentlyContinue } catch {}",
    "      Write-Host ''",
    "      Write-Host 'SELESAI! Laptop Windows 10 terhubung dalam MODE ADMINISTRATOR.' -ForegroundColor Green",
    "      Write-Host \"Folder : $InstallDir\" -ForegroundColor Gray",
    "      Write-Host 'Auto-Install Aplikasi (WinGet) & Update Driver Resmi aktif 100% otomatis!' -ForegroundColor Cyan",
    "      Write-Host 'Buka Telegram -> ketik /laptop untuk mulai mencoba.' -ForegroundColor White",
    "      return",
    "    }",
    "  } catch {",
    "    Write-Host '[Info] UAC dibatalkan -> melanjutkan pemasangan Mode User Biasa...' -ForegroundColor Yellow",
    "  }",
    "  try { Remove-Item -Path $elevWrap, $elevRun -Force -ErrorAction SilentlyContinue } catch {}",
    "}",
    "",
    "Write-Host ''",
    "Write-Host '================================================================' -ForegroundColor Cyan",
    "Write-Host '  Multimediatama Laptop Guard (Windows 10 Installer)' -ForegroundColor Cyan",
    "if ($isAdmin) {",
    "  Write-Host '  Mode: ADMINISTRATOR (Auto-Install Aplikasi & Driver Aktif)' -ForegroundColor Green",
    "} else {",
    "  Write-Host '  Mode: USER BIASA (Lock, Sleep, Shutdown & Shield Aktif)' -ForegroundColor Yellow",
    "}",
    "Write-Host '================================================================' -ForegroundColor Cyan",
    "Write-Host ''",
    "",
    "# 1. Hentikan proses agen lama, layar kunci lama, dan task runner lama",
    "Write-Host '[1/5] Memeriksa instalasi sebelumnya...' -ForegroundColor Yellow",
    "try {",
    "  Remove-Item -Path (Join-Path $InstallDir 'shield.active') -Force -ErrorAction SilentlyContinue",
    "  Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*MultimediatamaLaptopGuard*agent.ps1*' -or $_.CommandLine -like '*MultimediatamaLaptopGuard*shield.ps1*' -or $_.CommandLine -like '*MultimediatamaLaptopGuard*task_runner.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    "} catch {}",
    "Start-Sleep -Milliseconds 500",
    "",
    "# 2. Buat Device ID stabil berdasarkan nama komputer & user target",
    "$leafUser = ($TargetUser -split '\\\\')[-1]",
    "if (-not $leafUser) { $leafUser = $env:USERNAME }",
    "$rawHost = ($env:COMPUTERNAME -replace '[^a-zA-Z0-9]', '').ToLower()",
    "if (-not $rawHost) { $rawHost = 'win10' }",
    "if ($rawHost.Length -gt 20) { $rawHost = $rawHost.Substring(0, 20) }",
    "$sha = [System.Security.Cryptography.SHA256]::Create()",
    "$hashBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes(\"$env:COMPUTERNAME-$leafUser\"))",
    "$shortHash = ([System.BitConverter]::ToString($hashBytes) -replace '-', '').Substring(0, 6).ToLower()",
    "$DeviceId = \"win_${rawHost}_${shortHash}\"",
    "",
    "# 3. Simpan konfigurasi",
    "Write-Host '[2/5] Menyimpan konfigurasi aman...' -ForegroundColor Yellow",
    "$cfgObj = @{ workerOrigin = $WorkerOrigin; token = $Token; deviceId = $DeviceId; pollIntervalSec = 5 }",
    "$cfgJson = $cfgObj | ConvertTo-Json",
    "Set-Content -Path (Join-Path $InstallDir 'config.json') -Value $cfgJson -Encoding UTF8",
    "",
    "# 4. Unduh agen utama, modul layar kunci, dan task runner aplikasi/driver",
    "Write-Host '[3/5] Mengunduh modul agen, layar kunci & installer aplikasi/driver...' -ForegroundColor Yellow",
    "$AgentPath = Join-Path $InstallDir 'agent.ps1'",
    "$ShieldPath = Join-Path $InstallDir 'shield.ps1'",
    "$TaskRunnerPath = Join-Path $InstallDir 'task_runner.ps1'",
    "Invoke-WebRequest -Uri \"$WorkerOrigin/laptop/agent.ps1?token=$Token\" -OutFile $AgentPath -UseBasicParsing -TimeoutSec 20",
    "Invoke-WebRequest -Uri \"$WorkerOrigin/laptop/shield.ps1?token=$Token\" -OutFile $ShieldPath -UseBasicParsing -TimeoutSec 20",
    "Invoke-WebRequest -Uri \"$WorkerOrigin/laptop/task_runner.ps1?token=$Token\" -OutFile $TaskRunnerPath -UseBasicParsing -TimeoutSec 20",
    "",
    "# 5. Buat peluncur senyap + uninstaller + Auto-Start (Scheduled Task Highest jika Admin, HKCU Run jika User)",
    "Write-Host '[4/5] Memasang auto-start saat login Windows 10...' -ForegroundColor Yellow",
    "$VbsPath = Join-Path $InstallDir 'run-hidden.vbs'",
    "$vbsLines = @(",
    "  'Set shell = CreateObject(\"WScript.Shell\")',",
    "  'scriptDir = CreateObject(\"Scripting.FileSystemObject\").GetParentFolderName(WScript.ScriptFullName)',",
    "  'cmd = \"powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \"\"\" & scriptDir & \"\\agent.ps1\"\"\"',",
    "  'shell.Run cmd, 0, False'",
    ")",
    "Set-Content -Path $VbsPath -Value ($vbsLines -join \"`r`n\") -Encoding ASCII",
    "",
    "$UninstallPath = Join-Path $InstallDir 'uninstall.ps1'",
    "$unLines = @(",
    "  'try { Unregister-ScheduledTask -TaskName \"MultimediatamaLaptopGuard\" -Confirm:$false -ErrorAction SilentlyContinue } catch {}',",
    "  'try { & schtasks.exe /Delete /TN \"MultimediatamaLaptopGuard\" /F 2>$null | Out-Null } catch {}',",
    "  'Remove-ItemProperty -Path \"HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\" -Name \"MultimediatamaLaptopGuard\" -ErrorAction SilentlyContinue',",
    "  'Remove-Item -Path (Join-Path $env:LOCALAPPDATA \"MultimediatamaLaptopGuard\\shield.active\") -Force -ErrorAction SilentlyContinue',",
    "  'Get-CimInstance Win32_Process -Filter \"Name=''powershell.exe''\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like ''*MultimediatamaLaptopGuard*agent.ps1*'' -or $_.CommandLine -like ''*MultimediatamaLaptopGuard*shield.ps1*'' -or $_.CommandLine -like ''*MultimediatamaLaptopGuard*task_runner.ps1*'' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',",
    "  'Start-Sleep -Milliseconds 600',",
    "  'Remove-Item -Path (Join-Path $env:LOCALAPPDATA \"MultimediatamaLaptopGuard\") -Recurse -Force -ErrorAction SilentlyContinue',",
    "  'Write-Host \"Multimediatama Laptop Guard berhasil dicopot.\" -ForegroundColor Green'",
    ")",
    "Set-Content -Path $UninstallPath -Value ($unLines -join \"`r`n\") -Encoding UTF8",
    "",
    "$RunKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'",
    "$TaskName = 'MultimediatamaLaptopGuard'",
    "",
    "# 6. Daftarkan & jalankan agen di latar belakang",
    "Write-Host '[5/5] Menjalankan agen di latar belakang...' -ForegroundColor Yellow",
    "if ($isAdmin) {",
    "  try { Remove-ItemProperty -Path $RunKey -Name 'MultimediatamaLaptopGuard' -ErrorAction SilentlyContinue } catch {}",
    "  $tAct = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument \"`\"$VbsPath`\"\"",
    "  $tTrg = New-ScheduledTaskTrigger -AtLogOn -User $TargetUser",
    "  $tPrn = New-ScheduledTaskPrincipal -UserId $TargetUser -LogonType Interactive -RunLevel Highest",
    "  $tSet = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew",
    "  Register-ScheduledTask -TaskName $TaskName -Action $tAct -Trigger $tTrg -Principal $tPrn -Settings $tSet -Force | Out-Null",
    "  Start-ScheduledTask -TaskName $TaskName",
    "  Start-Sleep -Seconds 2",
    "  $running = $null",
    "  try { $running = Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*MultimediatamaLaptopGuard*agent.ps1*' } } catch {}",
    "  if (-not $running) {",
    "    $psArgs = \"-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `\"$AgentPath`\"\"",
    "    $tAct2 = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $psArgs",
    "    Register-ScheduledTask -TaskName $TaskName -Action $tAct2 -Trigger $tTrg -Principal $tPrn -Settings $tSet -Force | Out-Null",
    "    Start-ScheduledTask -TaskName $TaskName",
    "    Start-Sleep -Seconds 2",
    "  }",
    "  if ($global:MLG_ELEVATION_TRIED) {",
    "    Set-Content -Path (Join-Path $InstallDir 'elev.ok') -Value 'ok' -Encoding ASCII",
    "  }",
    "} else {",
    "  $RunVal = \"wscript.exe `\"$VbsPath`\"\"",
    "  Set-ItemProperty -Path $RunKey -Name 'MultimediatamaLaptopGuard' -Value $RunVal",
    "  try { Start-Process -FilePath 'wscript.exe' -ArgumentList \"`\"$VbsPath`\"\" -WindowStyle Hidden } catch {}",
    "  Start-Sleep -Seconds 2",
    "  $running = $null",
    "  try { $running = Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*MultimediatamaLaptopGuard*agent.ps1*' } } catch {}",
    "  if (-not $running) {",
    "    $psArgs = \"-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `\"$AgentPath`\"\"",
    "    Start-Process -FilePath 'powershell.exe' -ArgumentList $psArgs -WindowStyle Hidden",
    "    Set-ItemProperty -Path $RunKey -Name 'MultimediatamaLaptopGuard' -Value \"powershell.exe $psArgs\"",
    "    Start-Sleep -Seconds 2",
    "  }",
    "}",
    "",
    "Write-Host ''",
    "Write-Host 'SELESAI! Laptop Windows 10 berhasil dihubungkan ke Bot Telegram.' -ForegroundColor Green",
    "Write-Host \"Device ID : $DeviceId\" -ForegroundColor White",
    "Write-Host \"Mode      : $(if ($isAdmin) { 'Administrator (Auto-Install Aktif)' } else { 'User Biasa' })\" -ForegroundColor Cyan",
    "Write-Host \"Folder    : $InstallDir\" -ForegroundColor Gray",
    "Write-Host 'Buka Telegram -> ketik /laptop untuk mencoba Kunci/Buka Layar, Install Aplikasi & Update Driver.' -ForegroundColor Cyan",
    ""
  ].join("\r\n");
}

/**
 * Tampilkan Menu Utama Kunci & Kontrol Laptop di Telegram (Khusus Admin)
 * - 1 laptop: tampilkan panel kontrol langsung sesuai fitur aktif laptop tsb (+ tombol pengaturan alias & fungsi)
 * - 2+ laptop: tampilkan direktori berhalaman (10/halaman) -> pilih laptop untuk panel masing-masing, + menu Aksi Massal
 */
export async function sendAdminLaptopMenu(env, chatId, page = 0) {
  const devices = await listLaptopDevices(env);

  let text = "💻 *Kunci, Aplikasi & Kontrol Laptop (Windows 10)*\n\n";
  const kb = [];

  if (devices.length === 0) {
    text +=
      "⚠️ *Belum ada laptop yang terhubung.*\n\n" +
      "Fitur yang tersedia:\n" +
      "• 🛡️ *Kunci Layar & 🔓 Buka Kunci* (dari Telegram)\n" +
      "• 🔒 *Lock Windows*, 💤 *Sleep*, & ⏻ *Shutdown*\n" +
      "• 📦 *Install Aplikasi 1-Klik & Cari Bebas* (WinGet resmi)\n" +
      "• 🧩 *Update Driver Resmi & Update Semua Aplikasi*\n" +
      "• 📊 *Cek Kondisi Laptop Lengkap* (CPU, RAM, SSD/SMART, Baterai, Suhu, Wi-Fi, Defender)\n" +
      "• 📁 *Transfer File 2 Arah* (Laptop ↔ Telegram, jelajah folder/drive & kirim/ambil file)\n" +
      "• 🖨️ *Cetak Jarak Jauh* (kirim PDF/Word/Excel/Foto dari Telegram langsung ke printer laptop)\n" +
      "• 📡 *Scan Perangkat Wi-Fi* (deteksi seluruh HP/laptop/device di jaringan Wi-Fi yang sama)\n" +
      "• 🧩 *Multi-Laptop & Fungsi Kustom* (daftar banyak laptop dengan nama label & tombol fungsi berbeda tiap laptop)\n\n" +
      "Tekan tombol *📥 Pasang / Update Agen* di bawah untuk mendapatkan 1 baris perintah instalasi otomatis.";
  } else if (devices.length === 1) {
    const d = devices[0];
    const profile = await getLaptopProfile(env, d.device_id);
    const displayName = getLaptopDisplayName(d, profile);
    const badge = d.online ? "🟢 *ONLINE*" : "🔴 *OFFLINE*";
    const shieldBadge = d.shield_locked ? " | 🛡️ *LAYAR TERKUNCI*" : "";
    const modeBadge = d.is_admin ? "👑 Admin (Auto-Install)" : "👤 User Biasa";
    const batText = (d.battery_pct !== null && d.battery_pct !== undefined)
      ? ` | 🔋 ${d.battery_pct}%${d.is_charging ? "⚡" : ""}`
      : "";
    const enabledCount = LAPTOP_FEATURES.filter(ft => profile.features[ft.key]).length;
    const hostLine = profile.alias ? `• 🏷️ Hostname Asli: \`${escapeMd(d.hostname)}\`\n` : "";

    text +=
      `*1. ${escapeMd(displayName)}* (${badge}${shieldBadge})\n` +
      hostLine +
      `• 👤 User: \`${escapeMd(d.username || "-")}\`${batText}\n` +
      `• 🔐 Mode: ${modeBadge} | 🌐 \`${escapeMd(d.local_ip || "-")}\`\n` +
      `• ⏱️ Sinyal: ${formatAgoIndonesian(d.agoSec)}\n` +
      `• ⚙️ Fungsi Aktif: *${enabledCount}/${LAPTOP_FEATURES.length} modul*\n` +
      (d.last_action ? `• 📝 Aksi terakhir: ${escapeMd(d.last_action)}\n` : "") +
      "\n" +
      "💡 _Ketuk Nama & Fungsi Laptop Ini untuk memberi label khusus atau memilih tombol fitur yang aktif di laptop ini._";

    kb.push(...buildLaptopActionKeyboardRows(d, profile));
    kb.push([{ text: "⚙️ Nama & Fungsi Laptop Ini", callback_data: `laptop_cfg_${d.device_id}` }]);
  } else {
    const profiles = await Promise.all(devices.map(d => getLaptopProfile(env, d.device_id)));
    const onlineCount = devices.filter(d => d.online).length;
    const PAGE_SIZE = 10;
    const totalPages = Math.max(1, Math.ceil(devices.length / PAGE_SIZE));
    const safePage = Math.min(totalPages - 1, Math.max(0, Number(page) || 0));
    const start = safePage * PAGE_SIZE;
    const end = Math.min(devices.length, start + PAGE_SIZE);

    text +=
      `📊 *Ringkasan Armada:* *${devices.length} laptop* (🟢 ${onlineCount} Online | 🔴 ${devices.length - onlineCount} Offline)` +
      (totalPages > 1 ? ` — Hal. *${safePage + 1}/${totalPages}*` : "") +
      `\n\n`;

    for (let i = start; i < end; i++) {
      const d = devices[i];
      const p = profiles[i];
      const displayName = getLaptopDisplayName(d, p);
      const enabledCount = LAPTOP_FEATURES.filter(ft => p.features[ft.key]).length;
      const badge = d.online ? "🟢 ONLINE" : "🔴 OFFLINE";
      const shieldMark = d.shield_locked ? " 🛡️" : "";
      const batShort = (d.battery_pct !== null && d.battery_pct !== undefined)
        ? ` 🔋${d.battery_pct}%`
        : "";

      text +=
        `*${i + 1}. ${escapeMd(displayName)}* — ${badge}${shieldMark}\n` +
        `   👤 \`${escapeMd(d.username || "-")}\` | ⚙️ ${enabledCount}/${LAPTOP_FEATURES.length} fungsi | ⏱️ ${formatAgoIndonesian(d.agoSec)}\n`;

      kb.push([
        {
          text: `${d.online ? "🟢" : "🔴"} ${i + 1}. ${displayName.slice(0, 26)}${shieldMark}${batShort}`,
          callback_data: `laptop_dev_${d.device_id}`
        }
      ]);
    }

    text += "\n_Ketuk salah satu laptop di bawah untuk membuka tombol kontrol khusus laptop tersebut atau mengatur nama & fungsinya._";

    if (totalPages > 1) {
      const navRow = [];
      if (safePage > 0) navRow.push({ text: `⬅️ Hal. ${safePage}`, callback_data: `laptop_pg_${safePage - 1}` });
      if (safePage < totalPages - 1) navRow.push({ text: `Hal. ${safePage + 2} ➡️`, callback_data: `laptop_pg_${safePage + 1}` });
      if (navRow.length > 0) kb.push(navRow);
    }

    kb.push([{ text: `⚡ Aksi Massal (${onlineCount} Online)`, callback_data: "laptop_bulk_menu" }]);
  }

  kb.push([
    { text: "🔄 Refresh Status", callback_data: "menu_admin_laptop" },
    { text: "📥 Pasang / Update Agen", callback_data: "laptop_setup_guide" }
  ]);
  kb.push([
    { text: "💾 Buat File .cmd Siap Klik (Flashdisk)", callback_data: "laptop_dl_cmd" }
  ]);
  if (devices.length > 0) {
    kb.push([
      { text: "🔑 Reset Token Agen", callback_data: "laptop_reset_token_confirm" },
      { text: "🗑️ Kelola Perangkat", callback_data: "laptop_manage_devices" }
    ]);
  }
  kb.push([
    { text: "👑 Panel Admin", callback_data: "menu_admin" },
    { text: "🔙 Menu Utama", callback_data: "menu_home" }
  ]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Menu Installer Aplikasi (Bundel 1-Klik, Kategori Populer, & Pencarian Bebas WinGet)
 */
export async function sendLaptopAppsMenu(env, chatId, dev) {
  const modeNote = dev.is_admin
    ? "👑 *Mode Administrator aktif* — instalasi berjalan 100% otomatis tanpa pop-up UAC."
    : "⚠️ *Mode User Biasa* — beberapa aplikasi mungkin menampilkan pop-up UAC di laptop. Untuk 100% otomatis, jalankan ulang perintah pasang di *📥 Pasang / Update Agen* lalu klik *Yes*.";

  const kb = [
    [{ text: APP_BUNDLES.standar.label, callback_data: `laptop_pb_standar_${dev.device_id}` }],
    [{ text: APP_BUNDLES.teknisi.label, callback_data: `laptop_pb_teknisi_${dev.device_id}` }],
    [{ text: APP_BUNDLES.komunikasi.label, callback_data: `laptop_pb_komunikasi_${dev.device_id}` }],
    [{ text: APP_BUNDLES.runtime.label, callback_data: `laptop_pb_runtime_${dev.device_id}` }],
    [
      { text: APP_CATEGORIES.web.label, callback_data: `laptop_cat_web_${dev.device_id}` },
      { text: APP_CATEGORIES.doc.label, callback_data: `laptop_cat_doc_${dev.device_id}` }
    ],
    [
      { text: APP_CATEGORIES.util.label, callback_data: `laptop_cat_util_${dev.device_id}` },
      { text: APP_CATEGORIES.media.label, callback_data: `laptop_cat_media_${dev.device_id}` }
    ],
    [
      { text: APP_CATEGORIES.comm.label, callback_data: `laptop_cat_comm_${dev.device_id}` },
      { text: "🔍 Cari Aplikasi Bebas", callback_data: `laptop_srch_${dev.device_id}` }
    ],
    [{ text: "⬆️ Update Semua Aplikasi (WinGet)", callback_data: `laptop_upg_${dev.device_id}` }],
    [{ text: "🔙 Kembali ke Menu Laptop", callback_data: "menu_admin_laptop" }]
  ];

  await sendText(env, chatId,
    `📦 *Installer Aplikasi Jarak Jauh (WinGet Resmi)*\n\n` +
    `• 💻 *Target:* \`${escapeMd(dev.hostname)}\` (${dev.online ? "🟢 ONLINE" : "🔴 OFFLINE"})\n` +
    `• ${modeNote}\n\n` +
    `*Paket Bundel 1-Klik:*\n` +
    `• *Standar Kantor:* ${APP_BUNDLES.standar.description}\n` +
    `• *Teknisi & Remote:* ${APP_BUNDLES.teknisi.description}\n` +
    `• *Meeting & Konten:* ${APP_BUNDLES.komunikasi.description}\n` +
    `• *Runtime Windows:* ${APP_BUNDLES.runtime.description}\n\n` +
    `Pilih paket bundel, kategori aplikasi satuan, atau tekan *🔍 Cari Aplikasi Bebas* (bisa juga ketik \`/laptop cari nama_app\`):`,
    {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: kb }
    }
  );
}

/**
 * Menu Daftar Aplikasi Satuan per Kategori
 */
async function sendLaptopCategoryMenu(env, chatId, dev, catKey) {
  const cat = APP_CATEGORIES[catKey];
  if (!cat) return;
  const apps = getAppsByCategory(catKey);
  const kb = [];
  for (let i = 0; i < apps.length; i += 2) {
    const row = [{ text: `📥 ${apps[i].name}`, callback_data: `laptop_pi_${apps[i].key}_${dev.device_id}` }];
    if (apps[i + 1]) {
      row.push({ text: `📥 ${apps[i + 1].name}`, callback_data: `laptop_pi_${apps[i + 1].key}_${dev.device_id}` });
    }
    kb.push(row);
  }
  kb.push([{ text: "🔙 Kembali ke Installer Aplikasi", callback_data: `laptop_apps_${dev.device_id}` }]);

  await sendText(env, chatId,
    `${cat.label} — *Pasang Aplikasi di* \`${escapeMd(dev.hostname)}\`\n\n` +
    `Tekan salah satu aplikasi di bawah ini untuk memasang secara otomatis dari repositori resmi Microsoft WinGet:`,
    {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: kb }
    }
  );
}

/**
 * Menu Update Driver Resmi (Windows Update) & Upgrade Semua Aplikasi
 */
export async function sendLaptopDriversMenu(env, chatId, dev) {
  const modeNote = dev.is_admin
    ? "👑 *Mode Administrator aktif* — siap memindai & memasang driver otomatis."
    : "⚠️ *Mode User Biasa* — pemindaian bisa jalan, tetapi *Update Driver otomatis* memerlukan Mode Administrator (jalankan ulang perintah di *📥 Pasang / Update Agen* lalu klik *Yes* pada UAC).";

  await sendText(env, chatId,
    `🧩 *Driver Resmi & Pembaruan Sistem*\n\n` +
    `• 💻 *Target:* \`${escapeMd(dev.hostname)}\` (${dev.online ? "🟢 ONLINE" : "🔴 OFFLINE"})\n` +
    `• ${modeNote}\n\n` +
    `Menggunakan *Microsoft Windows Update API* resmi bawaan Windows 10 (aman, bebas iklan/bloatware) untuk VGA, Wi-Fi, Audio, Chipset, dan Printer.`,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🔍 Cek Driver Tersedia (Scan)", callback_data: `laptop_drvscan_${dev.device_id}` }],
          [{ text: "⬇️ Update Semua Driver Resmi", callback_data: `laptop_drvupd_${dev.device_id}` }],
          [{ text: "⬆️ Update Semua Aplikasi (WinGet)", callback_data: `laptop_upg_${dev.device_id}` }],
          [{ text: "🔙 Kembali ke Menu Laptop", callback_data: "menu_admin_laptop" }]
        ]
      }
    }
  );
}

/**
 * Generator file batch siap klik (.cmd) untuk pemasangan cepat di beberapa laptop milik sendiri/lab via Flashdisk/LAN Share
 */
export function renderWindowsInstallerCmd(workerOrigin, token) {
  const cleanOrigin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev")
    .replace(/[^a-zA-Z0-9.:/_-]/g, "")
    .replace(/\/+$/, "");
  const safeToken = String(token || "").replace(/[^a-fA-F0-9_-]/g, "");
  const installUrl = `${cleanOrigin}/laptop/install.ps1?token=${safeToken}`;
  return [
    "@echo off",
    "title Pemasangan Agen Laptop Guard - Multimediatama Ai Bot",
    "color 0B",
    "echo ==========================================================",
    "echo   MULTIMEDIATAMA LAPTOP GUARD - INSTALLER WINDOWS 10",
    "echo ==========================================================",
    "echo.",
    "echo [i] Memasang / memperbarui agen di laptop ini...",
    "echo [i] Jika muncul jendela UAC (User Account Control), klik YES 1x.",
    "echo.",
    `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 3072; iex (irm -UseBasicParsing '${installUrl}')"`,
    "echo.",
    "if %ERRORLEVEL% NEQ 0 (",
    "  echo [!] Terjadi kendala saat memasang. Pastikan internet aktif lalu coba jalankan ulang.",
    ") else (",
    "  echo [OK] Proses selesai! Buka Telegram dan ketik /laptop untuk cek status.",
    ")",
    "echo.",
    "pause",
    ""
  ].join("\r\n");
}

/**
 * Kirim file Pasang-LaptopGuard.cmd siap klik ke Telegram Admin (untuk disimpan di Flashdisk / Shared Folder LAN)
 */
export async function sendLaptopInstallerCmd(env, chatId, workerOrigin) {
  const token = await getOrCreateLaptopToken(env);
  const cmdContent = renderWindowsInstallerCmd(workerOrigin, token);
  const bytes = new TextEncoder().encode(cmdContent);
  const caption =
    "💾 *File Installer Siap Klik* (`Pasang-LaptopGuard.cmd`)\n\n" +
    "*Cara Pemakaian di Banyak Laptop (Lab / Kantor / Pribadi):*\n" +
    "1. Simpan file ini ke *Flashdisk* atau *Shared Folder LAN*.\n" +
    "2. Di setiap laptop Windows 10 yang ingin dihubungkan, cukup *klik 2x* file ini.\n" +
    "3. Jika muncul *Windows SmartScreen*, klik *More info* → *Run anyway*, lalu klik *Yes* pada jendela *UAC* 1x.\n" +
    "4. Setiap laptop otomatis mendapat ID unik dan muncul terpisah di menu `/laptop`.\n\n" +
    "🔒 *Keamanan:* Hanya pasang pada perangkat milik Anda/instansi yang berwenang. File ini berisi token rahasia agen Anda — jika flashdisk hilang, tekan *🔑 Reset Token* di `/laptop` agar file lama langsung tidak berlaku.";

  await sendDocument(
    env,
    chatId,
    { bytes, filename: "Pasang-LaptopGuard.cmd", mimeType: "application/octet-stream" },
    caption,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🔄 Cek Status Laptop Terhubung", callback_data: "menu_admin_laptop" }],
          [
            { text: "🔑 Reset Token", callback_data: "laptop_reset_token_confirm" },
            { text: "📥 Panduan Manual", callback_data: "laptop_setup_guide" }
          ]
        ]
      }
    }
  );
}

/**
 * Kirim Panduan Pemasangan / Update 1-Perintah untuk Windows 10 (Otomatis Mode Administrator)
 */
export async function sendLaptopSetupGuide(env, chatId, workerOrigin) {
  const token = await getOrCreateLaptopToken(env);
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const installUrl = `${origin}/laptop/install.ps1?token=${token}`;
  const oneLiner = `[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; iex (irm -UseBasicParsing "${installUrl}")`;

  const msg =
    "📥 *Cara Pasang / Update Agen Laptop Windows 10 (1 Menit)*\n\n" +
    "✅ Mendukung penuh: *Kunci/Buka Layar*, *Lock Win*, *Sleep*, *Shutdown*, *Install Aplikasi 1-Klik (WinGet)*, *Update Driver Resmi*, *Cek Kondisi*, dan *Transfer File 2 Arah*.\n\n" +
    "*Langkah Pemasangan (Copy-Paste):*\n" +
    "1. Di laptop Windows 10 Anda, tekan tombol *Windows + R*.\n" +
    "2. Ketik *powershell* lalu tekan *Enter*.\n" +
    "3. Salin *(tap/klik)* 1 baris perintah instalasi di bawah ini, tempel *(klik kanan)* di PowerShell, lalu tekan *Enter*:\n\n" +
    "```powershell\n" + oneLiner + "\n```\n\n" +
    "4. Saat muncul jendela *User Account Control (UAC)*, klik *Yes* sekali saja agar fitur *Auto-Install Aplikasi & Update Driver* berjalan 100% otomatis tanpa pop-up lagi *(jika klik No, agen tetap terpasang dalam Mode User Biasa)*.\n" +
    "5. Tunggu hingga muncul pesan *SELESAI!* dan cek status di `/laptop`.\n\n" +
    "💡 *Pasang di banyak laptop?* Tekan tombol *💾 Buat File .cmd Siap Klik (Flashdisk)* di bawah agar cukup klik 2x per laptop tanpa mengetik PowerShell.\n\n" +
    "🔒 *Keamanan:* Perintah di atas memuat token rahasia khusus bot Anda. Jangan bagikan ke orang lain.";

  await sendText(env, chatId, msg, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [{ text: "💾 Buat File .cmd Siap Klik (Flashdisk)", callback_data: "laptop_dl_cmd" }],
        [{ text: "🔄 Cek Status Terhubung", callback_data: "menu_admin_laptop" }],
        [
          { text: "🔑 Reset Token", callback_data: "laptop_reset_token_confirm" },
          { text: "🗑️ Cara Copot (Uninstall)", callback_data: "laptop_uninstall_guide" }
        ],
        [{ text: "💻 Kembali ke Menu Laptop", callback_data: "menu_admin_laptop" }]
      ]
    }
  });
}

/**
 * Handler input teks pencarian aplikasi dari state interaktif (awaiting_laptop_search_<devId>)
 */
export async function handleLaptopSearchInput(env, chatId, devId, rawQuery) {
  const query = sanitizeSearchQuery(rawQuery);
  if (query.length < 2) {
    await sendText(env, chatId, "⚠️ Kata kunci terlalu pendek (minimal 2 huruf/angka). Contoh: `winrar` atau `chrome`.", {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }]] }
    });
    return;
  }
  const res = await queueLaptopCommand(env, devId, "app_search", chatId, { query });
  if (!res.ok) {
    await sendText(env, chatId, `⚠️ ${res.error}`, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "🔄 Refresh Status", callback_data: "menu_admin_laptop" }]] }
    });
    return;
  }
  await sendText(env, chatId,
    `🔍 *Mencari* \`${escapeMd(query)}\` *di WinGet...*\n\n` +
    `• 💻 *Laptop:* \`${escapeMd(res.device.hostname)}\`\n` +
    `• ⏳ Hasil pencarian beserta tombol instalasi akan dikirim dalam ~5–15 detik.`,
    { parse_mode: "Markdown" }
  );
}

/**
 * Handler callback tombol menu Laptop di Telegram (return true jika ditangani)
 */
export async function handleLaptopCallback(env, query, chatId, admin, workerOrigin) {
  const data = query?.data || "";
  if (data !== "menu_admin_laptop" && !data.startsWith("laptop_")) {
    return false;
  }
  if (!admin) {
    await answerCallback(env, query.id, "Fitur Kunci Laptop khusus administrator!", true);
    return true;
  }
  const userId = String(query?.from?.id || chatId);

  if (data === "menu_admin_laptop") {
    await answerCallback(env, query.id, "Memuat status laptop...");
    await sendAdminLaptopMenu(env, chatId);
    return true;
  }

  if (data === "laptop_setup_guide") {
    await answerCallback(env, query.id, "Menyiapkan perintah instalasi Windows 10...");
    await sendLaptopSetupGuide(env, chatId, workerOrigin);
    return true;
  }

  if (data === "laptop_dl_cmd") {
    await answerCallback(env, query.id, "Membuat file Pasang-LaptopGuard.cmd...");
    await sendLaptopInstallerCmd(env, chatId, workerOrigin);
    return true;
  }

  if (data === "laptop_uninstall_guide") {
    await answerCallback(env, query.id, "Panduan copot agen");
    await sendText(env, chatId,
      "🗑️ *Cara Mencopot Agen Laptop Guard dari Windows 10*\n\n" +
      "Buka PowerShell (*Windows + R* → ketik *powershell* → Enter), lalu jalankan perintah ini:\n\n" +
      "```powershell\npowershell -ExecutionPolicy Bypass -File \"$env:LOCALAPPDATA\\MultimediatamaLaptopGuard\\uninstall.ps1\"\n```\n\n" +
      "Perintah ini akan menghentikan agen, menghapus Scheduled Task & auto-start, serta menghapus folder instalasi secara bersih.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "📥 Kembali ke Panduan Pasang", callback_data: "laptop_setup_guide" }],
            [{ text: "💻 Menu Kunci Laptop", callback_data: "menu_admin_laptop" }]
          ]
        }
      }
    );
    return true;
  }

  if (data === "laptop_manage_devices") {
    await answerCallback(env, query.id, "Daftar perangkat");
    const devices = await listLaptopDevices(env);
    if (devices.length === 0) {
      await sendAdminLaptopMenu(env, chatId);
      return true;
    }
    const profiles = await Promise.all(devices.map(d => getLaptopProfile(env, d.device_id)));
    const kb = devices.slice(0, 40).map((d, idx) => {
      const label = getLaptopDisplayName(d, profiles[idx]).slice(0, 28);
      return [
        { text: `🗑️ Hapus ${label} (${d.online ? "Online" : "Offline"})`, callback_data: `laptop_del_${d.device_id}` }
      ];
    });
    kb.push([{ text: "🔙 Kembali ke Menu Laptop", callback_data: "menu_admin_laptop" }]);
    await sendText(env, chatId, "🗑️ *Kelola Perangkat Laptop*\n\nPilih perangkat yang ingin dihapus dari daftar bot:", {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: kb }
    });
    return true;
  }

  if (data.startsWith("laptop_del_")) {
    const devId = data.slice("laptop_del_".length);
    await answerCallback(env, query.id, "Menghapus perangkat...");
    await deleteLaptopDevice(env, devId);
    await sendText(env, chatId, "✅ Perangkat berhasil dihapus dari daftar.", {
      reply_markup: { inline_keyboard: [[{ text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }]] }
    });
    return true;
  }

  if (data === "laptop_reset_token_confirm") {
    await answerCallback(env, query.id, "Konfirmasi reset token");
    await sendText(env, chatId,
      "🔑 *Reset Token Keamanan Agen Laptop?*\n\n" +
      "Jika di-reset, semua laptop yang sebelumnya terpasang akan langsung terputus dan perlu menjalankan ulang 1 baris perintah instalasi baru.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✅ Ya, Reset Token", callback_data: "laptop_reset_token_do" },
              { text: "❌ Batal", callback_data: "menu_admin_laptop" }
            ]
          ]
        }
      }
    );
    return true;
  }

  if (data === "laptop_reset_token_do") {
    await answerCallback(env, query.id, "Token di-reset!");
    await rotateLaptopToken(env);
    await sendText(env, chatId, "✅ *Token Agen Laptop berhasil diperbarui!* Token lama sudah tidak berlaku.", {
      parse_mode: "Markdown"
    });
    await sendLaptopSetupGuide(env, chatId, workerOrigin);
    return true;
  }

  // --- MANAJEMEN MULTI-LAPTOP (HALAMAN, PANEL PER-LAPTOP, ALIAS, FUNGSI PER-LAPTOP, & AKSI MASSAL) ---
  if (data.startsWith("laptop_pg_")) {
    const page = Math.max(0, parseInt(data.slice("laptop_pg_".length), 10) || 0);
    await answerCallback(env, query.id, `Halaman ${page + 1}`);
    await sendAdminLaptopMenu(env, chatId, page);
    return true;
  }

  if (data.startsWith("laptop_dev_")) {
    const devId = data.slice("laptop_dev_".length);
    const devices = await listLaptopDevices(env);
    const dev = devices.find(d => d.device_id === devId) || (await getLaptopDevice(env, devId));
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Membuka panel laptop...");
    await sendLaptopDevicePanel(env, chatId, dev, Math.max(1, devices.length));
    return true;
  }

  if (data.startsWith("laptop_cfg_")) {
    const devId = data.slice("laptop_cfg_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Membuka pengaturan laptop...");
    await sendLaptopConfigMenu(env, chatId, dev);
    return true;
  }

  if (data.startsWith("laptop_ren_")) {
    const devId = data.slice("laptop_ren_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    const profile = await getLaptopProfile(env, devId);
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_laptop_alias_${devId}`).run();
    await answerCallback(env, query.id, "Ketik nama alias baru...");
    await sendText(env, chatId,
      `✏️ *Ubah Nama Alias Laptop*\n\n` +
      `• 💻 *Hostname Asli:* \`${escapeMd(dev.hostname)}\`\n` +
      `• 🏷️ *Alias Saat Ini:* \`${escapeMd(profile.alias || "(belum diatur)")}\`\n\n` +
      `Ketik *nama label baru* untuk laptop ini (maks. 42 karakter), contoh: \`Laptop Operator Dapodik\`, \`PC TU Printer\`, atau \`Lab Komputer 01\`.\n` +
      `Ketik \`reset\` untuk kembali ke hostname asli, atau \`/cancel\` untuk batal.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("laptop_ft_")) {
    const rest = data.slice("laptop_ft_".length);
    const sep = rest.indexOf("_");
    const featKey = sep > 0 ? rest.slice(0, sep) : "";
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    const validFeat = LAPTOP_FEATURES.find(f => f.key === featKey);
    const dev = await getLaptopDevice(env, devId);
    if (!validFeat || !dev) {
      await answerCallback(env, query.id, "Fitur atau laptop tidak ditemukan", true);
      return true;
    }
    const cur = await getLaptopProfile(env, devId);
    const nextVal = !cur.features[featKey];
    const updated = await saveLaptopProfile(env, devId, { features: { [featKey]: nextVal } });
    await answerCallback(env, query.id, `${validFeat.short}: ${nextVal ? "Aktif" : "Nonaktif"}`);
    await sendLaptopConfigMenu(env, chatId, dev, updated);
    return true;
  }

  if (data.startsWith("laptop_fpst_")) {
    const rest = data.slice("laptop_fpst_".length);
    const sep = rest.indexOf("_");
    const presetKey = sep > 0 ? rest.slice(0, sep) : "";
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    const preset = LAPTOP_FEATURE_PRESETS[presetKey];
    const dev = await getLaptopDevice(env, devId);
    if (!preset || !dev) {
      await answerCallback(env, query.id, "Preset atau laptop tidak ditemukan", true);
      return true;
    }
    const updated = await saveLaptopProfile(env, devId, { features: preset.features });
    await answerCallback(env, query.id, `Preset diterapkan: ${preset.name.slice(0, 32)}`);
    await sendLaptopConfigMenu(env, chatId, dev, updated);
    return true;
  }

  if (data === "laptop_bulk_menu") {
    const devices = await listLaptopDevices(env);
    await answerCallback(env, query.id, "Menu Aksi Massal");
    if (devices.length === 0) {
      await sendAdminLaptopMenu(env, chatId);
      return true;
    }
    await sendLaptopBulkMenu(env, chatId, devices);
    return true;
  }

  if (data === "laptop_bulk_shutdown_confirm") {
    const devices = await listLaptopDevices(env);
    const profiles = await Promise.all(devices.map(d => getLaptopProfile(env, d.device_id)));
    const eligible = [];
    for (let i = 0; i < devices.length; i++) {
      if (devices[i].online && profiles[i].features.power) {
        eligible.push(getLaptopDisplayName(devices[i], profiles[i]));
      }
    }
    await answerCallback(env, query.id, "Konfirmasi Shutdown Massal");
    if (eligible.length === 0) {
      await sendText(env, chatId,
        "⚠️ Tidak ada laptop *ONLINE* dengan fitur Daya (Lock/Sleep/Shutdown) aktif saat ini.",
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: "⚡ Kembali ke Aksi Massal", callback_data: "laptop_bulk_menu" }]] }
        }
      );
      return true;
    }
    const preview = eligible.slice(0, 12).map(n => `• \`${escapeMd(n)}\``).join("\n") +
      (eligible.length > 12 ? `\n• _...dan ${eligible.length - 12} laptop lainnya_` : "");
    await sendText(env, chatId,
      `⚠️ *KONFIRMASI SHUTDOWN MASSAL*\n\n` +
      `Anda akan mematikan *${eligible.length} laptop ONLINE* berikut:\n` +
      `${preview}\n\n` +
      `Pastikan tidak ada pekerjaan penting yang belum disimpan.`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: `⏻ Ya, Matikan ${eligible.length} Laptop`, callback_data: "laptop_bulk_shutdown" },
              { text: "❌ Batal", callback_data: "laptop_bulk_menu" }
            ]
          ]
        }
      }
    );
    return true;
  }

  if (data.startsWith("laptop_bulk_")) {
    const bulkKey = data.slice("laptop_bulk_".length);
    const bulkSpecs = {
      shield: { featKey: "shield", cmdAction: "shield", label: "🛡️ Kunci Layar Massal" },
      unlock: { featKey: "shield", cmdAction: "unlock", label: "🔓 Buka Kunci Massal" },
      lock: { featKey: "power", cmdAction: "lock", label: "🔒 Lock Windows Massal" },
      sleep: { featKey: "power", cmdAction: "sleep", label: "💤 Sleep Massal" },
      health: { featKey: "health", cmdAction: "sys_health", label: "📊 Cek Kondisi Massal" },
      shutdown: { featKey: "power", cmdAction: "shutdown", label: "⏻ Shutdown Massal" }
    };
    const spec = bulkSpecs[bulkKey];
    if (!spec) {
      await answerCallback(env, query.id, "Aksi massal tidak dikenali", true);
      return true;
    }
    await answerCallback(env, query.id, `Mengirim ${spec.label}...`);
    const devices = await listLaptopDevices(env);
    const profiles = await Promise.all(devices.map(d => getLaptopProfile(env, d.device_id)));
    const sentNames = [];
    let skippedDisabled = 0;
    let offlineCount = 0;
    let failedCount = 0;

    for (let i = 0; i < devices.length; i++) {
      const d = devices[i];
      const p = profiles[i];
      if (!d.online) {
        offlineCount++;
        continue;
      }
      if (!p.features[spec.featKey]) {
        skippedDisabled++;
        continue;
      }
      const res = await queueLaptopCommand(env, d.device_id, spec.cmdAction, chatId);
      if (res.ok) {
        sentNames.push(getLaptopDisplayName(d, p));
      } else {
        failedCount++;
      }
    }

    const listText = sentNames.length > 0
      ? `\n*Target terkirim:*\n` +
        sentNames.slice(0, 15).map(n => `• \`${escapeMd(n)}\``).join("\n") +
        (sentNames.length > 15 ? `\n• _...dan ${sentNames.length - 15} laptop lainnya_` : "")
      : "";

    await sendText(env, chatId,
      `⚡ *${spec.label}*\n\n` +
      `• ✅ *Terkirim:* *${sentNames.length} laptop*\n` +
      (skippedDisabled > 0 ? `• ⚪ *Dilewati (fitur nonaktif di laptop tsb):* ${skippedDisabled} laptop\n` : "") +
      (offlineCount > 0 ? `• 🔴 *Offline:* ${offlineCount} laptop\n` : "") +
      (failedCount > 0 ? `• ⚠️ *Gagal antre:* ${failedCount} laptop\n` : "") +
      listText +
      (sentNames.length > 0 ? `\n\n⏳ Setiap laptop akan menjalankan perintah dalam ~1–5 detik dan melapor ke sini.` : ""),
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "⚡ Aksi Massal Lain", callback_data: "laptop_bulk_menu" },
              { text: "📋 Daftar Laptop", callback_data: "menu_admin_laptop" }
            ]
          ]
        }
      }
    );
    return true;
  }

  // --- SUBMENU INSTALLER APLIKASI & DRIVER ---
  if (data.startsWith("laptop_apps_")) {
    const devId = data.slice("laptop_apps_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Membuka Installer Aplikasi...");
    await sendLaptopAppsMenu(env, chatId, dev);
    return true;
  }

  if (data.startsWith("laptop_cat_")) {
    const rest = data.slice("laptop_cat_".length);
    const sep = rest.indexOf("_");
    const catKey = sep > 0 ? rest.slice(0, sep) : "";
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    const dev = await getLaptopDevice(env, devId);
    if (!dev || !APP_CATEGORIES[catKey]) {
      await answerCallback(env, query.id, "Kategori atau laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, APP_CATEGORIES[catKey].label);
    await sendLaptopCategoryMenu(env, chatId, dev, catKey);
    return true;
  }

  if (data.startsWith("laptop_drv_")) {
    const devId = data.slice("laptop_drv_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Membuka menu Driver & Update...");
    await sendLaptopDriversMenu(env, chatId, dev);
    return true;
  }

  if (data.startsWith("laptop_srch_")) {
    const devId = data.slice("laptop_srch_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_laptop_search_${devId}`).run();
    await answerCallback(env, query.id, "Ketik nama aplikasi...");
    await sendText(env, chatId,
      `🔍 *Cari & Pasang Aplikasi Bebas*\n\n` +
      `Target: \`${escapeMd(dev.hostname)}\`\n\n` +
      `Silakan ketik **nama aplikasi** yang ingin dicari di katalog resmi WinGet (contoh: \`winrar\`, \`vlc\`, \`python\`, \`capcut\`, \`vscode\`, \`telegram\`).\n\n` +
      `_Ketik \`/cancel\` untuk membatalkan._`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Install paket bundel 1-klik (laptop_pb_<bundleKey>_<devId>)
  if (data.startsWith("laptop_pb_")) {
    const rest = data.slice("laptop_pb_".length);
    const sep = rest.indexOf("_");
    const bundleKey = sep > 0 ? rest.slice(0, sep) : "";
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    const bundle = APP_BUNDLES[bundleKey];
    if (!bundle || !devId) {
      await answerCallback(env, query.id, "Paket bundel tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, `Mengirim ${bundle.shortLabel}...`);
    const res = await queueLaptopCommand(env, devId, "app_bundle", chatId, {
      bundleId: bundle.key,
      name: bundle.shortLabel,
      ids: bundle.apps.map(a => a.id)
    });
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔄 Refresh Status", callback_data: "menu_admin_laptop" }]] }
      });
      return true;
    }
    await sendText(env, chatId,
      `⏳ *Instalasi ${escapeMd(bundle.label)} Dikirim!*\n\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• 📋 *Isi Paket:* ${escapeMd(bundle.description)}\n` +
      `• ⚡ Agen akan mengunduh & memasang otomatis di latar belakang (1–5 menit) lalu mengirim laporan lengkap ke sini.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Install aplikasi satuan dari katalog (laptop_pi_<appKey>_<devId>)
  if (data.startsWith("laptop_pi_")) {
    const rest = data.slice("laptop_pi_".length);
    const sep = rest.indexOf("_");
    const appKey = sep > 0 ? rest.slice(0, sep) : "";
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    const app = POPULAR_APPS[appKey];
    if (!app || !devId) {
      await answerCallback(env, query.id, "Aplikasi tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, `Memasang ${app.name}...`);
    const res = await queueLaptopCommand(env, devId, "app_install", chatId, {
      id: app.id,
      name: app.name
    });
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔄 Refresh Status", callback_data: "menu_admin_laptop" }]] }
      });
      return true;
    }
    await sendText(env, chatId,
      `⏳ *Perintah Pasang* \`${escapeMd(app.name)}\` *Dikirim!*\n\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• 🆔 *WinGet ID:* \`${escapeMd(app.id)}\`\n` +
      `• ⚡ Instalasi berjalan senyap di latar belakang, bot akan melapor saat selesai.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Install aplikasi dari hasil pencarian bebas (laptop_si_<8charCode>)
  if (data.startsWith("laptop_si_")) {
    const code = data.slice("laptop_si_".length).trim();
    await ensureLaptopTables(env);
    const row = await env.DB.prepare(
      "SELECT device_id, pkg_id, pkg_name FROM laptop_search_cache WHERE code = ?"
    ).bind(code).first().catch(() => null);
    if (!row || !isValidWingetId(row.pkg_id)) {
      await answerCallback(env, query.id, "Hasil pencarian sudah kedaluwarsa, silakan cari ulang.", true);
      return true;
    }
    await answerCallback(env, query.id, `Memasang ${row.pkg_name}...`);
    const res = await queueLaptopCommand(env, row.device_id, "app_install", chatId, {
      id: row.pkg_id,
      name: row.pkg_name
    });
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return true;
    }
    await sendText(env, chatId,
      `⏳ *Perintah Pasang* \`${escapeMd(row.pkg_name)}\` *Dikirim!*\n\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• 🆔 *WinGet ID:* \`${escapeMd(row.pkg_id)}\`\n` +
      `• ⚡ Instalasi berjalan otomatis di latar belakang, bot akan mengirim hasil begitu selesai.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Upgrade semua aplikasi (laptop_upg_<devId>)
  if (data.startsWith("laptop_upg_")) {
    const devId = data.slice("laptop_upg_".length);
    await answerCallback(env, query.id, "Mengirim perintah Update Semua Aplikasi...");
    const res = await queueLaptopCommand(env, devId, "app_upgrade_all", chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return true;
    }
    await sendText(env, chatId,
      `⏳ *Perintah Update Semua Aplikasi Dikirim!*\n\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• ⚡ WinGet akan memeriksa dan memperbarui aplikasi yang terpasang lalu melapor ke sini.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Scan driver resmi Windows Update (laptop_drvscan_<devId>)
  if (data.startsWith("laptop_drvscan_")) {
    const devId = data.slice("laptop_drvscan_".length);
    await answerCallback(env, query.id, "Memindai driver resmi Windows Update...");
    const res = await queueLaptopCommand(env, devId, "driver_scan", chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return true;
    }
    await sendText(env, chatId,
      `🔍 *Pemindaian Driver Windows Update Dikirim!*\n\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• ⏳ Daftar driver resmi yang tersedia akan dikirim dalam ~15–60 detik.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Update semua driver resmi Windows Update (laptop_drvupd_<devId>)
  if (data.startsWith("laptop_drvupd_")) {
    const devId = data.slice("laptop_drvupd_".length);
    await answerCallback(env, query.id, "Mengirim perintah Update Driver Resmi...");
    const res = await queueLaptopCommand(env, devId, "driver_update", chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return true;
    }
    await sendText(env, chatId,
      `⏳ *Perintah Update Driver Resmi Dikirim!*\n\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• ⚡ Laptop akan mengunduh & memasang driver resmi dari Microsoft Windows Update lalu mengirim laporan lengkap ke sini.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Cek seluruh kondisi laptop (laptop_hlth_<devId>)
  if (data.startsWith("laptop_hlth_")) {
    const devId = data.slice("laptop_hlth_".length);
    await answerCallback(env, query.id, "Memeriksa seluruh kondisi laptop...");
    const res = await queueLaptopCommand(env, devId, "sys_health", chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔄 Refresh Status", callback_data: "menu_admin_laptop" }]] }
      });
      return true;
    }
    await sendText(env, chatId,
      `📊 *Memeriksa Seluruh Kondisi Laptop...*\n\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• ⏳ Mengambil data CPU, RAM, Disk/SMART, Baterai, Suhu, Wi-Fi, Top Aplikasi & Defender (~5–15 detik).`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // --- FILE MANAGER 2 ARAH (LAPTOP <-> TELEGRAM) ---
  if (data.startsWith("laptop_fm_")) {
    const devId = data.slice("laptop_fm_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Membuka File Manager...");
    await sendLaptopFileManagerHome(env, chatId, dev);
    return true;
  }

  // Pintasan folder cepat / cari file (laptop_fq_<shortcut>_<devId>)
  if (data.startsWith("laptop_fq_")) {
    const rest = data.slice("laptop_fq_".length);
    const sep = rest.indexOf("_");
    const sc = sep > 0 ? rest.slice(0, sep) : "";
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    if (sc === "fnd") {
      await env.DB.prepare(
        "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).bind(`admin_state_${userId}`, `awaiting_laptop_fsearch_DEV:${devId}`).run();
      await answerCallback(env, query.id, "Ketik nama file yang dicari...");
      await sendText(env, chatId,
        `🔍 *Cari File di* \`${escapeMd(dev.hostname)}\`\n\n` +
        `Ketik *nama atau ekstensi file* yang ingin dicari di Desktop, Documents & Downloads (contoh: \`dapodik\`, \`raport\`, \`.pdf\`, \`surat\`).\n\n` +
        `_Ketik \`/cancel\` untuk batal._`,
        { parse_mode: "Markdown" }
      );
      return true;
    }
    const scMap = { dsk: "DESKTOP", doc: "DOCUMENTS", dl: "DOWNLOADS", pic: "PICTURES", drv: "DRIVES" };
    const targetPath = scMap[sc];
    if (!targetPath) {
      await answerCallback(env, query.id, "Pintasan tidak dikenali", true);
      return true;
    }
    await answerCallback(env, query.id, `Membuka ${targetPath}...`);
    const res = await queueLaptopCommand(env, devId, "file_list", chatId, { path: targetPath, page: 0 });
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return true;
    }
    await sendText(env, chatId, `📂 *Membuka ${targetPath}* di \`${escapeMd(res.device.hostname)}\`...\n⏳ Tunggu ~3–8 detik.`, { parse_mode: "Markdown" });
    return true;
  }

  // Pintasan kirim file Telegram -> Laptop (laptop_fup_<dsk|dl>_<devId>)
  if (data.startsWith("laptop_fup_")) {
    const rest = data.slice("laptop_fup_".length);
    const sep = rest.indexOf("_");
    const sc = sep > 0 ? rest.slice(0, sep) : "";
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    const destSpec = sc === "dl" ? "DOWNLOADS" : "DESKTOP";
    const destLabel = sc === "dl" ? "Downloads" : "Desktop";
    const code = await cacheLaptopPath(env, devId, destSpec, 1, destLabel);
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_laptop_upload_${code}`).run();
    await answerCallback(env, query.id, `Siap menerima file untuk ${destLabel}`);
    await sendText(env, chatId,
      `📤 *Kirim File dari Telegram → Laptop*\n\n` +
      `• 💻 *Target:* \`${escapeMd(dev.hostname)}\`\n` +
      `• 📂 *Folder Tujuan:* \`${destLabel}\`\n\n` +
      `Silakan langsung *kirim/lampirkan file* (Dokumen, Foto, Video, atau Audio — maks. *20 MB*) di chat ini.\n` +
      `_Ketik \`/cancel\` untuk membatalkan._`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Buka folder dari cache (laptop_fd_<code>_<page>)
  if (data.startsWith("laptop_fd_")) {
    const rest = data.slice("laptop_fd_".length);
    const sep = rest.lastIndexOf("_");
    const code = sep > 0 ? rest.slice(0, sep) : rest;
    const page = sep > 0 ? Math.max(0, parseInt(rest.slice(sep + 1), 10) || 0) : 0;
    const cached = await getCachedLaptopPath(env, code);
    if (!cached) {
      await answerCallback(env, query.id, "Sesi folder kedaluwarsa, buka ulang File Manager.", true);
      return true;
    }
    await answerCallback(env, query.id, "Membuka folder...");
    const res = await queueLaptopCommand(env, cached.device_id, "file_list", chatId, { path: cached.path, page });
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return true;
    }
    await sendText(env, chatId, `📂 *Memuat isi folder* \`${escapeMd(cached.name)}\`...`, { parse_mode: "Markdown" });
    return true;
  }

  // Ambil file dari Laptop -> Telegram (laptop_fg_<code>)
  if (data.startsWith("laptop_fg_")) {
    const code = data.slice("laptop_fg_".length);
    const cached = await getCachedLaptopPath(env, code);
    if (!cached) {
      await answerCallback(env, query.id, "Sesi file kedaluwarsa, silakan buka ulang folder.", true);
      return true;
    }
    await answerCallback(env, query.id, `Mengambil ${cached.name}...`);
    const res = await queueLaptopCommand(env, cached.device_id, "file_upload", chatId, { path: cached.path, name: cached.name });
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return true;
    }
    await sendText(env, chatId,
      `📥 *Mengambil File dari Laptop...*\n\n` +
      `• 💻 *Laptop:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• 📄 *File:* \`${escapeMd(cached.name)}\`\n` +
      `• ⏳ File akan langsung dikirim ke chat ini begitu unggahan selesai.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Kirim file dari Telegram -> folder cached di Laptop (laptop_fp_<code>)
  if (data.startsWith("laptop_fp_")) {
    const code = data.slice("laptop_fp_".length);
    const cached = await getCachedLaptopPath(env, code);
    if (!cached) {
      await answerCallback(env, query.id, "Sesi folder kedaluwarsa, silakan buka ulang folder.", true);
      return true;
    }
    const dev = await getLaptopDevice(env, cached.device_id);
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_laptop_upload_${code}`).run();
    await answerCallback(env, query.id, "Kirim file ke chat ini...");
    await sendText(env, chatId,
      `📤 *Kirim File dari Telegram → Laptop*\n\n` +
      `• 💻 *Target:* \`${escapeMd(dev?.hostname || cached.device_id)}\`\n` +
      `• 📂 *Folder Tujuan:* \`${escapeMd(cached.path)}\`\n\n` +
      `Silakan langsung *kirim/lampirkan file* (Dokumen, Foto, Video, atau Audio — maks. *20 MB*) di chat ini.\n` +
      `_Ketik \`/cancel\` untuk membatalkan._`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // Cari file di dalam folder cached (laptop_fs_<code>)
  if (data.startsWith("laptop_fs_")) {
    const code = data.slice("laptop_fs_".length);
    const cached = await getCachedLaptopPath(env, code);
    if (!cached) {
      await answerCallback(env, query.id, "Sesi folder kedaluwarsa, buka ulang File Manager.", true);
      return true;
    }
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_laptop_fsearch_PATH:${code}`).run();
    await answerCallback(env, query.id, "Ketik kata kunci file...");
    await sendText(env, chatId,
      `🔍 *Cari File di Folder:* \`${escapeMd(cached.path)}\`\n\n` +
      `Ketik *nama atau ekstensi file* yang ingin dicari (contoh: \`dapodik\`, \`.xlsx\`, \`.pdf\`).\n` +
      `_Ketik \`/cancel\` untuk membatalkan._`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  // --- CETAK JARAK JAUH (TELEGRAM -> PRINTER LAPTOP) ---
  if (data.startsWith("laptop_pr_go_")) {
    const devId = data.slice("laptop_pr_go_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    const prefs = await getLaptopPrintPrefs(env, devId);
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_laptop_print_${devId}`).run();
    await answerCallback(env, query.id, "Kirim dokumen/foto untuk dicetak...");
    await sendText(env, chatId,
      `🖨️ *Siap Menerima File untuk Dicetak*\n\n` +
      `• 💻 *Laptop:* \`${escapeMd(dev.hostname)}\`\n` +
      `• 🖨️ *Printer:* \`${escapeMd(prefs.printerName || "Otomatis (Printer Fisik Default)")}\`\n` +
      `• 🔢 *Jumlah:* *${prefs.copies}x*\n\n` +
      `Silakan langsung *kirim/teruskan file* (PDF, Word, Excel, PowerPoint, Foto JPG/PNG, atau TXT — maks. *20 MB*) ke chat ini.\n` +
      `_Ketik \`/cancel\` untuk membatalkan._`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("laptop_pr_ls_")) {
    const devId = data.slice("laptop_pr_ls_".length);
    await answerCallback(env, query.id, "Memeriksa daftar printer...");
    const res = await queueLaptopCommand(env, devId, "print_printers", chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return true;
    }
    await sendText(env, chatId,
      `📋 *Memeriksa Daftar Printer di* \`${escapeMd(res.device.hostname)}\`...\n⏳ Tunggu ~3–8 detik.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("laptop_pr_cp_")) {
    const rest = data.slice("laptop_pr_cp_".length);
    const sep = rest.indexOf("_");
    const copies = sep > 0 ? Math.min(10, Math.max(1, parseInt(rest.slice(0, sep), 10) || 1)) : 1;
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    const nextPrefs = await setLaptopPrintPrefs(env, devId, { copies });
    await answerCallback(env, query.id, `Jumlah cetak diatur ke ${nextPrefs.copies}x`);
    await sendLaptopPrintHome(env, chatId, dev, nextPrefs);
    return true;
  }

  if (data.startsWith("laptop_pr_def_")) {
    const devId = data.slice("laptop_pr_def_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    const nextPrefs = await setLaptopPrintPrefs(env, devId, { printerName: "" });
    await answerCallback(env, query.id, "Printer diatur ke Default Otomatis");
    await sendLaptopPrintHome(env, chatId, dev, nextPrefs);
    return true;
  }

  if (data.startsWith("laptop_pr_set_")) {
    const code = data.slice("laptop_pr_set_".length);
    const cached = await getCachedLaptopPath(env, code);
    if (!cached) {
      await answerCallback(env, query.id, "Sesi daftar printer kedaluwarsa, silakan cek ulang.", true);
      return true;
    }
    const dev = await getLaptopDevice(env, cached.device_id);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    const nextPrefs = await setLaptopPrintPrefs(env, cached.device_id, { printerName: cached.path });
    await answerCallback(env, query.id, `Printer dipilih: ${cached.name.slice(0, 32)}`);
    await sendLaptopPrintHome(env, chatId, dev, nextPrefs);
    return true;
  }

  if (data.startsWith("laptop_pr_clr_")) {
    const devId = data.slice("laptop_pr_clr_".length);
    const prefs = await getLaptopPrintPrefs(env, devId);
    await answerCallback(env, query.id, "Membersihkan antrean cetak...");
    const res = await queueLaptopCommand(env, devId, "print_clear_queue", chatId, { printerName: prefs.printerName });
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return true;
    }
    await sendText(env, chatId,
      `🧹 *Membersihkan Antrean Cetak di* \`${escapeMd(res.device.hostname)}\`...\n⏳ Tunggu ~3–8 detik.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("laptop_pr_")) {
    const devId = data.slice("laptop_pr_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Membuka menu cetak...");
    await sendLaptopPrintHome(env, chatId, dev);
    return true;
  }

  // --- SCAN PERANGKAT WI-FI / LAN LOKAL ---
  if (data.startsWith("laptop_wf_scan_")) {
    const devId = data.slice("laptop_wf_scan_".length);
    await answerCallback(env, query.id, "Memindai perangkat di Wi-Fi...");
    const res = await queueLaptopCommand(env, devId, "wifi_scan", chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔄 Refresh Status", callback_data: "menu_admin_laptop" }]] }
      });
      return true;
    }
    await sendText(env, chatId,
      `📡 *Memindai Perangkat di Wi-Fi / LAN yang Sama...*\n\n` +
      `• 💻 *Pemindai:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• ⏳ Memeriksa seluruh perangkat aktif (IP, MAC, merek, & perangkat baru) dalam ~5–10 detik.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("laptop_wf_trust_")) {
    const devId = data.slice("laptop_wf_trust_".length);
    const added = await trustLastScannedWifiDevices(env, devId);
    await answerCallback(env, query.id, "Semua perangkat ditandai dikenal");
    await sendText(env, chatId,
      `✅ *Daftar Perangkat Dikenal Diperbarui!*\n\n` +
      `${added > 0 ? `*${added} perangkat baru* telah ditambahkan ke daftar dikenal.` : "Semua perangkat dari hasil scan terakhir sudah tercatat sebagai dikenal."}\n` +
      `Scan berikutnya hanya akan memberi peringatan jika muncul perangkat baru lainnya.`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 Scan Ulang Wi-Fi", callback_data: `laptop_wf_scan_${devId}` }],
            [{ text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }]
          ]
        }
      }
    );
    return true;
  }

  if (data.startsWith("laptop_wf_reset_")) {
    const devId = data.slice("laptop_wf_reset_".length);
    await resetKnownWifiDevices(env, devId);
    await answerCallback(env, query.id, "Daftar perangkat dikenal direset");
    await sendText(env, chatId,
      "🗑️ *Daftar Perangkat Wi-Fi Dikenal Telah Direset.*\n\nScan berikutnya akan mencatat perangkat yang sedang terhubung saat itu sebagai daftar awal (baseline) baru.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "📡 Scan Wi-Fi Sekarang", callback_data: `laptop_wf_scan_${devId}` }],
            [{ text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }]
          ]
        }
      }
    );
    return true;
  }

  // --- MINI-TUNNEL (AKSES WEB LOKAL / LOCALHOST DARI HP VIA CLOUDFLARE QUICK TUNNEL) ---
  if (data.startsWith("laptop_tn_scan_")) {
    const devId = data.slice("laptop_tn_scan_".length);
    await answerCallback(env, query.id, "Memindai port web aktif...");
    const res = await queueLaptopCommand(env, devId, "tunnel_scan", chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${devId}` }]] }
      });
      return true;
    }
    await sendText(env, chatId,
      `🔍 *Memindai Port Web Lokal Aktif di* \`${escapeMd(res.device.hostname)}\`...\n⏳ Tunggu ~3–8 detik.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("laptop_tn_stat_")) {
    const devId = data.slice("laptop_tn_stat_".length);
    await answerCallback(env, query.id, "Memeriksa status tunnel...");
    const res = await queueLaptopCommand(env, devId, "tunnel_status", chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${devId}` }]] }
      });
      return true;
    }
    await sendText(env, chatId,
      `🔄 *Memeriksa Status Asli Mini-Tunnel di* \`${escapeMd(res.device.hostname)}\`...\n⏳ Tunggu ~3–6 detik.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("laptop_tn_stop_")) {
    const devId = data.slice("laptop_tn_stop_".length);
    await answerCallback(env, query.id, "Mematikan Mini-Tunnel...");
    const res = await queueLaptopCommand(env, devId, "tunnel_stop", chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${devId}` }]] }
      });
      return true;
    }
    await sendText(env, chatId,
      `🛑 *Mengirim Perintah Matikan Mini-Tunnel ke* \`${escapeMd(res.device.hostname)}\`...\n⏳ Tunggu ~2–6 detik.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("laptop_tn_cust_")) {
    const devId = data.slice("laptop_tn_cust_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_laptop_tunnel_${devId}`).run();
    await answerCallback(env, query.id, "Ketik port atau IP lokal...");
    await sendText(env, chatId,
      `✏️ *Target Mini-Tunnel Kustom —* \`${escapeMd(dev.hostname)}\`\n\n` +
      `Ketik *nomor port* di laptop atau *IP perangkat LAN lokal* yang ingin dibuka dari HP:\n` +
      `• Contoh port lokal: \`5774\` (Dapodik), \`3000\`, \`5173\`, \`8000\`\n` +
      `• Contoh perangkat LAN/Modem: \`192.168.100.1\` atau \`https://192.168.100.1\`\n\n` +
      `Ketik \`/cancel\` untuk membatalkan.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("laptop_tn_dur_")) {
    const rest = data.slice("laptop_tn_dur_".length);
    const sep = rest.indexOf("_");
    const durMin = sep > 0 ? clampTunnelDuration(rest.slice(0, sep)) : 60;
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    const nextPrefs = await setLaptopTunnelPrefs(env, devId, { durationMin: durMin });
    await answerCallback(env, query.id, `Durasi otomatis mati: ${formatDurationId(nextPrefs.durationMin)}`);
    await sendLaptopTunnelHome(env, chatId, dev, nextPrefs);
    return true;
  }

  if (data.startsWith("laptop_tn_p_")) {
    const rest = data.slice("laptop_tn_p_".length);
    const sep = rest.indexOf("_");
    const portStr = sep > 0 ? rest.slice(0, sep) : "";
    const devId = sep > 0 ? rest.slice(sep + 1) : "";
    await answerCallback(env, query.id, `Menyalakan tunnel port ${portStr}...`);
    await handleLaptopTunnelInput(env, chatId, devId, portStr);
    return true;
  }

  if (data.startsWith("laptop_tn_")) {
    const devId = data.slice("laptop_tn_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Membuka menu Mini-Tunnel...");
    await sendLaptopTunnelHome(env, chatId, dev);
    return true;
  }

  if (data.startsWith("laptop_confirm_shutdown_")) {
    const devId = data.slice("laptop_confirm_shutdown_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Konfirmasi Shutdown");
    await sendText(env, chatId,
      `⚠️ *KONFIRMASI SHUTDOWN LAPTOP*\n\n` +
      `Apakah Anda yakin ingin *mematikan (Shutdown)* laptop \`${escapeMd(dev.hostname)}\` sekarang?\n` +
      `_(Status saat ini: ${dev.online ? "🟢 ONLINE" : "🔴 OFFLINE — " + formatAgoIndonesian(dev.agoSec)})_\n\n` +
      `Pastikan tidak ada pekerjaan penting yang belum disimpan.`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "⏻ Ya, Matikan Sekarang", callback_data: `laptop_act_shutdown_${devId}` },
              { text: "❌ Batal", callback_data: "menu_admin_laptop" }
            ]
          ]
        }
      }
    );
    return true;
  }

  if (data.startsWith("laptop_act_")) {
    const rest = data.slice("laptop_act_".length);
    const sep = rest.indexOf("_");
    if (sep <= 0) {
      await answerCallback(env, query.id, "Format perintah tidak valid", true);
      return true;
    }
    const action = rest.slice(0, sep);
    const devId = rest.slice(sep + 1);
    await answerCallback(env, query.id, `Mengirim ${actionLabel(action)}...`);
    const res = await queueLaptopCommand(env, devId, action, chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔄 Refresh Status", callback_data: "menu_admin_laptop" }]] }
      });
      return true;
    }
    await sendText(env, chatId,
      `⏳ *Perintah ${actionLabel(action)} Dikirim!*\n\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• ⚡ Laptop akan mengeksekusi dalam ~1–5 detik lalu mengirim konfirmasi ke sini.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  return false;
}

/**
 * Handler input teks pencarian file (awaiting_laptop_fsearch_<DEV:devId|PATH:code>)
 */
export async function handleLaptopFileSearchInput(env, chatId, spec, rawQuery) {
  const query = sanitizeFileSearchQuery(rawQuery);
  if (query.length < 2) {
    await sendText(env, chatId, "⚠️ Kata kunci minimal 2 karakter (contoh: `dapodik` atau `.pdf`).", { parse_mode: "Markdown" });
    return;
  }
  let devId = "";
  let root = "USER";
  if (spec.startsWith("PATH:")) {
    const cached = await getCachedLaptopPath(env, spec.slice("PATH:".length));
    if (!cached) {
      await sendText(env, chatId, "⚠️ Sesi folder sudah kedaluwarsa. Buka kembali `/laptop file`.", { parse_mode: "Markdown" });
      return;
    }
    devId = cached.device_id;
    root = cached.path;
  } else {
    devId = spec.startsWith("DEV:") ? spec.slice("DEV:".length) : spec;
  }
  const res = await queueLaptopCommand(env, devId, "file_search", chatId, { root, query });
  if (!res.ok) {
    await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
    return;
  }
  await sendText(env, chatId,
    `🔍 *Mencari file* \`${escapeMd(query)}\` *di* \`${escapeMd(res.device.hostname)}\`...\n⏳ Tunggu ~5–15 detik.`,
    { parse_mode: "Markdown" }
  );
}

/**
 * Handler pengiriman file dari Telegram -> Laptop (awaiting_laptop_upload_<pathCode>)
 * Return true jika pesan ditangani.
 */
export async function handleLaptopUploadMediaInput(env, chatId, userId, pathCode, message) {
  const media = extractTelegramMediaInfo(message);
  if (!media) {
    await sendText(env, chatId,
      "📤 Silakan *kirim/lampirkan file* (Dokumen, Foto, Video, atau Audio — maks. *20 MB*) untuk disimpan ke laptop, atau ketik `/cancel` untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return true;
  }
  if (media.fileSize > MAX_TG_TO_LAPTOP_BYTES) {
    await sendText(env, chatId,
      `⚠️ File *${escapeMd(media.fileName)}* terlalu besar (${formatBytes(media.fileSize)}).\nBatas maksimal pengiriman Telegram → Laptop adalah *20 MB* (ketentuan resmi Telegram Bot API).`,
      { parse_mode: "Markdown" }
    );
    return true;
  }
  const cached = await getCachedLaptopPath(env, pathCode);
  await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run().catch(() => {});
  if (!cached) {
    await sendText(env, chatId, "⚠️ Sesi folder tujuan sudah kedaluwarsa. Silakan pilih ulang lewat `/laptop file`.", { parse_mode: "Markdown" });
    return true;
  }
  const res = await queueLaptopCommand(env, cached.device_id, "file_download", chatId, {
    destDir: cached.path,
    destCode: cached.code,
    fileName: media.fileName,
    fileId: media.fileId
  });
  if (!res.ok) {
    await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
    return true;
  }
  await sendText(env, chatId,
    `📤 *Mengirim ${media.kind} ke Laptop...*\n\n` +
    `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
    `• 📄 *File:* \`${escapeMd(media.fileName)}\` (${formatBytes(media.fileSize)})\n` +
    `• 📂 *Tujuan:* \`${escapeMd(cached.path)}\`\n` +
    `• ⚡ Laptop akan mengunduh otomatis dalam ~3–15 detik lalu mengirim konfirmasi ke sini.`,
    { parse_mode: "Markdown" }
  );
  return true;
}

/**
 * Handler pengiriman dokumen/foto cetak dari Telegram -> Printer Laptop (awaiting_laptop_print_<devId>)
 */
export async function handleLaptopPrintMediaInput(env, chatId, userId, devId, message) {
  const media = extractTelegramPrintableMedia(message);
  if (!media) {
    await sendText(env, chatId,
      "🖨️ Silakan *kirim/lampirkan dokumen atau foto* (PDF, Word, Excel, PowerPoint, JPG/PNG, atau TXT — maks. *20 MB*) untuk langsung dicetak ke printer laptop, atau ketik `/cancel` untuk batal.",
      { parse_mode: "Markdown" }
    );
    return true;
  }
  if (!media.supported) {
    await sendText(env, chatId,
      `⚠️ Format file \`${escapeMd(media.ext || "(tanpa ekstensi)")}\` belum didukung untuk cetak otomatis.\n` +
      `Format yang didukung: *PDF, Word (.doc/.docx), Excel (.xls/.xlsx), PowerPoint (.ppt/.pptx), Foto (.jpg/.png/.bmp), dan Teks (.txt)*.\n\n` +
      `_Silakan kirim file dengan format yang didukung atau ketik \`/cancel\` untuk batal._`,
      { parse_mode: "Markdown" }
    );
    return true;
  }
  if (media.fileSize > MAX_PRINT_FILE_BYTES) {
    await sendText(env, chatId,
      `⚠️ File *${escapeMd(media.fileName)}* terlalu besar (${formatBytes(media.fileSize)}).\nBatas maksimal cetak jarak jauh via Telegram adalah *20 MB*.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }
  await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run().catch(() => {});
  const prefs = await getLaptopPrintPrefs(env, devId);
  const res = await queueLaptopCommand(env, devId, "print_file", chatId, {
    fileId: media.fileId,
    fileName: media.fileName,
    printerName: prefs.printerName,
    copies: prefs.copies
  });
  if (!res.ok) {
    await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
    return true;
  }
  await sendText(env, chatId,
    `🖨️ *Mengirim ${media.kind} ke Printer Laptop...*\n\n` +
    `• 💻 *Laptop:* \`${escapeMd(res.device.hostname)}\`\n` +
    `• 📄 *File:* \`${escapeMd(media.fileName)}\` (${formatBytes(media.fileSize)})\n` +
    `• 🖨️ *Printer:* \`${escapeMd(prefs.printerName || "Otomatis (Printer Fisik Default)")}\`\n` +
    `• 🔢 *Jumlah:* *${prefs.copies}x*\n` +
    `• ⚡ Laptop akan mengunduh & langsung mencetak otomatis dalam ~5–20 detik.`,
    { parse_mode: "Markdown" }
  );
  return true;
}

/**
 * Handler input teks perubahan nama alias laptop (awaiting_laptop_alias_<devId>)
 */
export async function handleLaptopAliasInput(env, chatId, devId, rawAlias) {
  const dev = await getLaptopDevice(env, devId);
  if (!dev) {
    await sendText(env, chatId, "⚠️ Laptop tidak ditemukan di daftar.", {
      reply_markup: { inline_keyboard: [[{ text: "📋 Daftar Laptop", callback_data: "menu_admin_laptop" }]] }
    });
    return;
  }
  const trimmed = String(rawAlias || "").trim();
  const lower = trimmed.toLowerCase();
  if (lower === "reset" || lower === "-") {
    const updated = await saveLaptopProfile(env, devId, { alias: "" });
    await sendText(env, chatId,
      `✅ *Nama alias direset!* Laptop kembali menggunakan hostname asli \`${escapeMd(dev.hostname)}\`.`,
      { parse_mode: "Markdown" }
    );
    await sendLaptopConfigMenu(env, chatId, dev, updated);
    return;
  }
  const clean = sanitizeLaptopAlias(trimmed);
  if (!clean) {
    await sendText(env, chatId,
      "⚠️ Nama alias tidak valid. Gunakan huruf/angka (maks. 42 karakter), atau ketik `reset` untuk kembali ke hostname asli.",
      { parse_mode: "Markdown" }
    );
    await sendLaptopConfigMenu(env, chatId, dev);
    return;
  }
  const updated = await saveLaptopProfile(env, devId, { alias: clean });
  await sendText(env, chatId,
    `✅ *Nama Alias Disimpan!*\n• 🏷️ *Label Baru:* \`${escapeMd(updated.alias)}\`\n• 💻 *Hostname Asli:* \`${escapeMd(dev.hostname)}\``,
    { parse_mode: "Markdown" }
  );
  await sendLaptopConfigMenu(env, chatId, dev, updated);
}

/**
 * Handler input teks target Mini-Tunnel kustom (awaiting_laptop_tunnel_<devId>)
 */
export async function handleLaptopTunnelInput(env, chatId, devId, rawTarget) {
  const parsed = parseTunnelTarget(rawTarget);
  if (!parsed.ok) {
    await sendText(env, chatId,
      `⚠️ ${parsed.error}\n\nContoh input valid: \`5774\` (Dapodik), \`3000\`, \`localhost:8080\`, atau \`192.168.100.1\`.`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🌐 Kembali ke Menu Mini-Tunnel", callback_data: `laptop_tn_${devId}` }]] }
      }
    );
    return;
  }
  const prefs = await getLaptopTunnelPrefs(env, devId);
  const res = await queueLaptopCommand(env, devId, "tunnel_start", chatId, {
    targetUrl: parsed.targetUrl,
    host: parsed.host,
    port: parsed.port,
    label: parsed.label,
    durationMin: prefs.durationMin
  });
  if (!res.ok) {
    await sendText(env, chatId, `⚠️ ${res.error}`, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${devId}` }]] }
    });
    return;
  }
  await sendText(env, chatId,
    `🌐 *Menyalakan Mini-Tunnel...*\n\n` +
    `• 💻 *Laptop:* \`${escapeMd(res.device.hostname)}\`\n` +
    `• 🎯 *Target Lokal:* \`${escapeMd(parsed.targetUrl)}\`\n` +
    `• ⏳ *Durasi Otomatis Mati:* *${formatDurationId(prefs.durationMin)}*\n` +
    `• ⚡ Link HTTPS sementara akan dikirim dalam ~5–25 detik _(pertama kali butuh ~15–30 detik untuk unduh cloudflared)_.`,
    { parse_mode: "Markdown" }
  );
}

/**
 * Wrapper HTTP routes untuk src/index.js
 */
export async function handleLaptopFileUploadRoute(request, env) {
  return handleLaptopFileUpload(request, env, verifyLaptopToken, ensureLaptopTables);
}

export async function handleLaptopFileDownloadRoute(request, env) {
  return handleLaptopFileDownload(request, env, verifyLaptopToken, ensureLaptopTables);
}

/**
 * Handler perintah teks /laptop [cek|file|carifile|print|wifi|tunnel|dapodik|bulk|shield|unlock|buka|lock|sleep|shutdown|apps|cari|install|driver|upgrade|setup|cmd|status]
 */
export async function handleLaptopCommand(env, chatId, userId, text, admin, workerOrigin) {
  if (!admin) {
    await sendText(env, chatId, `⚠️ Perintah \`/laptop\` khusus administrator.\nID Telegram Anda: \`${userId}\``, {
      parse_mode: "Markdown"
    });
    return;
  }
  const tokens = text.trim().split(/\s+/);
  const sub = (tokens[1] || "").toLowerCase();
  const restArg = tokens.slice(2).join(" ").trim();

  if (!sub || sub === "menu" || sub === "status") {
    await sendAdminLaptopMenu(env, chatId);
    return;
  }
  if (sub === "setup" || (sub === "pasang" && !restArg) || (sub === "install" && !restArg)) {
    await sendLaptopSetupGuide(env, chatId, workerOrigin);
    return;
  }
  if (sub === "cmd" || sub === "bat" || sub === "flashdisk") {
    await sendLaptopInstallerCmd(env, chatId, workerOrigin);
    return;
  }

  const devices = await listLaptopDevices(env);
  if (devices.length === 0) {
    await sendLaptopSetupGuide(env, chatId, workerOrigin);
    return;
  }
  if (sub === "bulk" || sub === "massal") {
    await sendLaptopBulkMenu(env, chatId, devices);
    return;
  }
  const target = devices.find(d => d.online) || devices[0];

  if (["cek", "health", "kondisi", "info", "spek"].includes(sub)) {
    const res = await queueLaptopCommand(env, target.device_id, "sys_health", chatId);
    await sendText(env, chatId, res.ok
      ? `📊 *Memeriksa Seluruh Kondisi Laptop* \`${escapeMd(res.device.hostname)}\`...\n⏳ Laporan lengkap akan dikirim dalam ~5–15 detik.`
      : `⚠️ ${res.error}`, { parse_mode: "Markdown" });
    return;
  }
  if (["file", "files", "folder", "berkas", "transfer"].includes(sub)) {
    await sendLaptopFileManagerHome(env, chatId, target);
    return;
  }
  if (["print", "cetak", "printer"].includes(sub)) {
    await sendLaptopPrintHome(env, chatId, target);
    return;
  }
  if (["wifi", "scanwifi", "jaringan", "lan"].includes(sub)) {
    const res = await queueLaptopCommand(env, target.device_id, "wifi_scan", chatId);
    await sendText(env, chatId, res.ok
      ? `📡 *Memindai Perangkat di Wi-Fi / LAN yang Sama...*\n\n• 💻 *Pemindai:* \`${escapeMd(res.device.hostname)}\`\n• ⏳ Daftar IP, MAC, merek, dan deteksi perangkat baru akan dikirim dalam ~5–10 detik.`
      : `⚠️ ${res.error}`, { parse_mode: "Markdown" });
    return;
  }
  if (sub === "dapodik") {
    await handleLaptopTunnelInput(env, chatId, target.device_id, "5774");
    return;
  }
  if (["tunnel", "localhost", "web", "akses"].includes(sub)) {
    const argLow = restArg.toLowerCase();
    if (!argLow) {
      await sendLaptopTunnelHome(env, chatId, target);
      return;
    }
    if (["stop", "matikan", "off", "tutup"].includes(argLow)) {
      const res = await queueLaptopCommand(env, target.device_id, "tunnel_stop", chatId);
      await sendText(env, chatId, res.ok
        ? `🛑 *Mematikan Mini-Tunnel di* \`${escapeMd(res.device.hostname)}\`...\n⏳ Tunggu ~3–8 detik.`
        : `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return;
    }
    if (["status", "cek"].includes(argLow)) {
      const res = await queueLaptopCommand(env, target.device_id, "tunnel_status", chatId);
      await sendText(env, chatId, res.ok
        ? `🔄 *Memeriksa Status Mini-Tunnel di* \`${escapeMd(res.device.hostname)}\`...`
        : `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return;
    }
    if (["scan", "port", "ports"].includes(argLow)) {
      const res = await queueLaptopCommand(env, target.device_id, "tunnel_scan", chatId);
      await sendText(env, chatId, res.ok
        ? `🔍 *Memindai Port Web Aktif di* \`${escapeMd(res.device.hostname)}\`...\n⏳ Tunggu ~3–8 detik.`
        : `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return;
    }
    await handleLaptopTunnelInput(env, chatId, target.device_id, restArg);
    return;
  }
  if (sub === "carifile" || sub === "findfile") {
    if (!restArg) {
      await sendText(env, chatId, "🔍 Contoh pemakaian: `/laptop carifile dapodik` atau `/laptop carifile .pdf`.", { parse_mode: "Markdown" });
      return;
    }
    await handleLaptopFileSearchInput(env, chatId, `DEV:${target.device_id}`, restArg);
    return;
  }
  if (sub === "apps" || sub === "aplikasi") {
    await sendLaptopAppsMenu(env, chatId, target);
    return;
  }
  if (sub === "driver" || sub === "drivers") {
    await sendLaptopDriversMenu(env, chatId, target);
    return;
  }
  if (sub === "upgrade" || sub === "update") {
    const res = await queueLaptopCommand(env, target.device_id, "app_upgrade_all", chatId);
    await sendText(env, chatId, res.ok
      ? `⏳ *Update Semua Aplikasi Dikirim* ke \`${escapeMd(res.device.hostname)}\`!`
      : `⚠️ ${res.error}`, { parse_mode: "Markdown" });
    return;
  }
  if (sub === "cari" || sub === "search") {
    if (!restArg) {
      await sendText(env, chatId, "🔍 Contoh pemakaian: `/laptop cari winrar` atau `/laptop cari chrome`.", { parse_mode: "Markdown" });
      return;
    }
    await handleLaptopSearchInput(env, chatId, target.device_id, restArg);
    return;
  }
  if ((sub === "install" || sub === "pasang") && restArg) {
    // Jika argumen cocok dengan key katalog (misal "chrome") atau WinGet ID langsung ("Google.Chrome"), langsung pasang; selain itu cari dulu
    const byKey = POPULAR_APPS[restArg.toLowerCase()];
    if (byKey) {
      const res = await queueLaptopCommand(env, target.device_id, "app_install", chatId, { id: byKey.id, name: byKey.name });
      await sendText(env, chatId, res.ok
        ? `⏳ *Memasang ${escapeMd(byKey.name)}* (\`${escapeMd(byKey.id)}\`) di \`${escapeMd(res.device.hostname)}\`...`
        : `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return;
    }
    if (restArg.includes(".") && isValidWingetId(restArg)) {
      const res = await queueLaptopCommand(env, target.device_id, "app_install", chatId, { id: restArg, name: restArg });
      await sendText(env, chatId, res.ok
        ? `⏳ *Memasang paket* \`${escapeMd(restArg)}\` di \`${escapeMd(res.device.hostname)}\`...`
        : `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return;
    }
    await handleLaptopSearchInput(env, chatId, target.device_id, restArg);
    return;
  }

  const actionMap = {
    shield: "shield",
    "kunci-layar": "shield",
    unlock: "unlock",
    buka: "unlock",
    lock: "lock",
    kunci: "lock",
    sleep: "sleep",
    tidur: "sleep",
    shutdown: "shutdown",
    matikan: "shutdown"
  };
  const normAction = actionMap[sub];
  if (normAction) {
    if (normAction === "shutdown") {
      await sendText(env, chatId,
        `⚠️ *Konfirmasi Shutdown Laptop*\n\nMatikan laptop \`${escapeMd(target.hostname)}\` sekarang?`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "⏻ Ya, Matikan Sekarang", callback_data: `laptop_act_shutdown_${target.device_id}` },
                { text: "❌ Batal", callback_data: "menu_admin_laptop" }
              ]
            ]
          }
        }
      );
      return;
    }
    const res = await queueLaptopCommand(env, target.device_id, normAction, chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return;
    }
    await sendText(env, chatId,
      `⏳ *Perintah ${actionLabel(normAction)} Dikirim!*\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• ⚡ Akan dieksekusi dalam ~1–5 detik.`,
      { parse_mode: "Markdown" }
    );
    return;
  }
  await sendAdminLaptopMenu(env, chatId);
}
