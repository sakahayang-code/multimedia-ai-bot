/**
 * web_forms_portal.js - Dashboard Portal Klien Ber-PIN untuk Formulir Web (#90)
 * Memungkinkan admin menyewakan/menyerahkan formulir web (#49) ke klien/panitia/instansi lain:
 * - Tiap formulir punya Dashboard Web khusus klien (GET /f/<slug>/portal) berproteksi PIN + Cookie HMAC HttpOnly
 * - Klien bisa memantau statistik real-time, grafik pilihan dropdown, cari/lihat tabel data, & download Excel (CSV)
 * - Izin granular (Buka/Tutup Form, Hapus Data), Masa Aktif (7h/30h/90h/Selamanya), & Nama Brand Klien
 * - Kartu Serah-Terima siap teruskan ke klien via WhatsApp/Telegram
 */

import { sendText, answerCallback } from "./telegram.js";
import { deleteFormFilesByEntryCode } from "./web_forms_files.js";

const PORTAL_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 jam

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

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

function randomHex(byteLen = 16) {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return Array.from(buf, b => b.toString(16).padStart(2, "0")).join("");
}

export function generateRandomPin6() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(100000 + (buf[0] % 900000));
}

export function sanitizePortalPin(raw) {
  return String(raw || "").replace(/[^A-Za-z0-9@#._-]/g, "").trim().slice(0, 20);
}

export function maskPortalPin(pin) {
  const s = String(pin || "");
  if (s.length <= 2) return "••••";
  return `${"•".repeat(Math.max(2, s.length - 2))}${s.slice(-2)}`;
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text || ""));
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

export async function hashPortalPin(formId, pin) {
  return sha256Hex(`wf_pin_v1:${String(formId)}:${String(pin)}`);
}

async function signPortalSession(secret, formId, expiresAtMs) {
  return sha256Hex(`wf_sess_v1:${String(secret)}:${String(formId)}:${String(expiresAtMs)}`);
}

function parseCookies(cookieHeader) {
  const map = {};
  for (const part of String(cookieHeader || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = v;
  }
  return map;
}

function formatWibDate(ms) {
  return new Date(Number(ms)).toLocaleDateString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function formatWibDateTime(ms) {
  const d = new Date(Number(ms || Date.now()));
  const dp = d.toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric" });
  const tp = d.toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit" });
  return `${dp} ${tp} WIB`;
}

export function isPortalExpired(portal) {
  return Boolean(portal?.expiresAtMs && Number(portal.expiresAtMs) > 0 && Date.now() > Number(portal.expiresAtMs));
}

export async function getFormPortalConfig(env, formId) {
  const def = {
    enabled: false,
    pinHash: "",
    pinHint: "",
    clientName: "",
    allowToggle: true,
    allowDeleteEntry: false,
    expiresAtMs: 0,
    sessionSecret: ""
  };
  if (!env?.DB || !formId) return def;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(`web_form_portal_${formId}`).first();
    if (!row?.value) return def;
    const parsed = JSON.parse(row.value);
    return {
      enabled: Boolean(parsed?.enabled),
      pinHash: String(parsed?.pinHash || ""),
      pinHint: String(parsed?.pinHint || ""),
      clientName: String(parsed?.clientName || "").slice(0, 64),
      allowToggle: parsed?.allowToggle !== false,
      allowDeleteEntry: Boolean(parsed?.allowDeleteEntry),
      expiresAtMs: Number(parsed?.expiresAtMs || 0),
      sessionSecret: String(parsed?.sessionSecret || "")
    };
  } catch {
    return def;
  }
}

export async function saveFormPortalConfig(env, formId, patch = {}) {
  const cur = await getFormPortalConfig(env, formId);
  const next = {
    ...cur,
    ...patch
  };
  if (!next.sessionSecret) next.sessionSecret = randomHex(16);
  if (env?.DB && formId) {
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`web_form_portal_${formId}`, JSON.stringify(next)).run().catch(() => {});
  }
  return next;
}

export async function deleteFormPortalConfig(env, formId) {
  if (!env?.DB || !formId) return;
  await env.DB.prepare("DELETE FROM settings WHERE key=?")
    .bind(`web_form_portal_${formId}`).run().catch(() => {});
}

export async function verifyPortalRequestAuth(request, formId, portal) {
  if (!portal?.enabled || !portal.pinHash || !portal.sessionSecret || isPortalExpired(portal)) {
    return false;
  }
  const cookies = parseCookies(request.headers.get("cookie") || "");
  const raw = cookies[`wf_portal_${formId}`] || "";
  const dot = raw.indexOf(".");
  if (dot <= 0) return false;
  const expStr = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expMs = Number(expStr);
  if (!expMs || Number.isNaN(expMs) || Date.now() > expMs) return false;
  const expected = await signPortalSession(portal.sessionSecret, formId, expMs);
  return timingSafeEqualStr(sig, expected);
}

// ============================================================================
// TELEGRAM ADMIN MENU UNTUK PORTAL KLIEN
// ============================================================================

export async function sendFormPortalAdminMenu(env, chatId, form, workerOrigin, portalOverride = null) {
  const portal = portalOverride || (await getFormPortalConfig(env, form.id));
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const portalUrl = `${origin}/f/${form.slug}/portal`;
  const expired = isPortalExpired(portal);

  const statusTxt = !portal.enabled
    ? "⚪ *NONAKTIF*"
    : (expired ? "⏰ *KEDALUWARSA*" : "🟢 *AKTIF*");
  const expTxt = portal.expiresAtMs > 0
    ? `${formatWibDate(portal.expiresAtMs)}${expired ? " (Sudah berakhir)" : ""}`
    : "Selamanya (Tanpa batas)";

  const text =
    `💼 *Portal Klien Formulir Web*\n\n` +
    `• 📝 *Formulir:* ${escapeMd(form.title)}\n` +
    `• 📌 *Status Portal:* ${statusTxt}\n` +
    `• 🏢 *Nama Klien / Brand:* \`${escapeMd(portal.clientName || "(default bot)")}\`\n` +
    `• 🔑 *PIN Akses:* \`${escapeMd(portal.pinHint || "(belum dibuat)")}\`\n` +
    `• ⏳ *Masa Aktif:* ${escapeMd(expTxt)}\n` +
    `• 🔐 *Izin Klien:* Buka/Tutup Form ${portal.allowToggle ? "✅" : "⚪"} | Hapus Data ${portal.allowDeleteEntry ? "✅" : "⚪"}\n` +
    (portal.enabled ? `• 🔗 *Link Portal:* ${portalUrl}\n` : "") +
    `\nDengan Portal Klien, panitia/klien Anda bisa memantau data masuk, melihat grafik pilihan, dan mengunduh Excel/CSV sendiri memakai PIN tanpa mengakses Telegram Admin Anda.`;

  const kb = [];
  if (!portal.enabled) {
    kb.push([{ text: "✅ Aktifkan Portal Klien (PIN 6 Digit)", callback_data: `wf_pt_on_${form.id}` }]);
  } else {
    kb.push([
      { text: "🔗 Buka Portal Klien", url: portalUrl },
      { text: "📤 Kartu Serah-Terima", callback_data: `wf_pt_card_${form.id}` }
    ]);
    kb.push([
      { text: "🔑 Ganti / Reset PIN", callback_data: `wf_pt_pin_${form.id}` },
      { text: "🏢 Nama Klien / Brand", callback_data: `wf_pt_name_${form.id}` }
    ]);
    kb.push([
      { text: "⏳ Atur Masa Aktif", callback_data: `wf_pt_exp_${form.id}` },
      { text: "🔴 Nonaktifkan Portal", callback_data: `wf_pt_off_${form.id}` }
    ]);
    kb.push([
      { text: `${portal.allowToggle ? "✅" : "⚪"} Izin Buka/Tutup`, callback_data: `wf_pt_itog_${form.id}` },
      { text: `${portal.allowDeleteEntry ? "✅" : "⚪"} Izin Hapus Data`, callback_data: `wf_pt_idel_${form.id}` }
    ]);
  }
  kb.push([{ text: "🔙 Kembali ke Detail Formulir", callback_data: `wf_view_${form.id}` }]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: kb }
  });
}

async function sendClientHandoverCard(env, chatId, form, portal, workerOrigin, plainPin = null) {
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const formUrl = `${origin}/f/${form.slug}`;
  const qrUrl = `${origin}/f/${form.slug}/qr`;
  const portalUrl = `${origin}/f/${form.slug}/portal`;
  const pinLine = plainPin
    ? `• 🔑 *PIN Dashboard:* \`${escapeMd(plainPin)}\`\n`
    : `• 🔑 *PIN Dashboard:* \`${escapeMd(portal.pinHint)}\` _(tekan Ganti/Reset PIN jika lupa)_\n`;
  const expLine = portal.expiresAtMs > 0
    ? `• ⏳ *Berlaku hingga:* ${formatWibDate(portal.expiresAtMs)}\n`
    : "";

  const msg =
    `📤 *KARTU AKSES KLIEN (Siap Diteruskan ke WA/Telegram Klien)*\n\n` +
    `Halo${portal.clientName ? ` *${escapeMd(portal.clientName)}*` : ""}, berikut akses lengkap untuk formulir online Anda:\n\n` +
    `📝 *${escapeMd(form.title)}*\n` +
    `• 🌐 *Link Formulir (Bagikan ke Pengisi):*\n  ${formUrl}\n` +
    `• 📱 *Poster QR Siap Cetak:*\n  ${qrUrl}\n` +
    `• 💼 *Dashboard Pantau & Download Excel:*\n  ${portalUrl}\n` +
    pinLine +
    expLine +
    `\n_Harap simpan PIN Dashboard dengan aman dan jangan dibagikan ke publik._`;

  await sendText(env, chatId, msg, {
    parse_mode: "Markdown",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [{ text: "🔗 Buka Dashboard Klien", url: portalUrl }],
        [{ text: "💼 Pengaturan Portal Klien", callback_data: `wf_pt_${form.id}` }]
      ]
    }
  });
}

/**
 * Handler callback tombol Portal Klien (wf_pt_*) — dipanggil dari web_forms.js
 */
export async function handleFormPortalCallback(env, query, chatId, userId, data, workerOrigin, getFormByIdFn) {
  if (!data.startsWith("wf_pt_")) return false;
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");

  if (data.startsWith("wf_pt_on_")) {
    const formId = data.slice("wf_pt_on_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const cur = await getFormPortalConfig(env, formId);
    let plainPin = null;
    let patch = { enabled: true };
    if (!cur.pinHash) {
      plainPin = generateRandomPin6();
      patch.pinHash = await hashPortalPin(formId, plainPin);
      patch.pinHint = maskPortalPin(plainPin);
      patch.sessionSecret = randomHex(16);
    }
    const updated = await saveFormPortalConfig(env, formId, patch);
    await answerCallback(env, query.id, "Portal Klien AKTIF!");
    await sendFormPortalAdminMenu(env, chatId, form, origin, updated);
    if (plainPin) {
      await sendClientHandoverCard(env, chatId, form, updated, origin, plainPin);
    }
    return true;
  }

  if (data.startsWith("wf_pt_off_")) {
    const formId = data.slice("wf_pt_off_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const updated = await saveFormPortalConfig(env, formId, { enabled: false, sessionSecret: randomHex(16) });
    await answerCallback(env, query.id, "Portal Klien dinonaktifkan");
    await sendFormPortalAdminMenu(env, chatId, form, origin, updated);
    return true;
  }

  if (data.startsWith("wf_pt_card_")) {
    const formId = data.slice("wf_pt_card_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const portal = await getFormPortalConfig(env, formId);
    await answerCallback(env, query.id, "Kartu serah-terima siap");
    await sendClientHandoverCard(env, chatId, form, portal, origin, null);
    return true;
  }

  if (data.startsWith("wf_pt_pin_")) {
    const formId = data.slice("wf_pt_pin_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_wf_ptpin_${formId}`).run();
    await answerCallback(env, query.id, "Ketik PIN baru...");
    await sendText(env, chatId,
      `🔑 *Ganti PIN Portal Klien:* ${escapeMd(form.title)}\n\n` +
      `Ketik *PIN baru* (4–20 karakter huruf/angka, contoh: \`202699\` atau \`TU-2026\`), atau ketik \`acak\` untuk membuat PIN 6 digit otomatis.\n` +
      `_(Semua sesi login klien sebelumnya otomatis keluar saat PIN diganti.)_\n` +
      `Ketik \`/cancel\` untuk batal.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("wf_pt_name_")) {
    const formId = data.slice("wf_pt_name_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_wf_ptname_${formId}`).run();
    await answerCallback(env, query.id, "Ketik nama klien/instansi...");
    await sendText(env, chatId,
      `🏢 *Atur Nama Klien / Instansi:* ${escapeMd(form.title)}\n\n` +
      `Ketik nama instansi/panitia/klien yang akan ditampilkan di header Portal Klien & footer formulir (contoh: \`SMAN 1 Sukabumi\` atau \`Panitia HUT RI\`).\n` +
      `Ketik \`reset\` untuk kembali ke nama default, atau \`/cancel\` untuk batal.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("wf_pt_exp_")) {
    const formId = data.slice("wf_pt_exp_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Pilih masa aktif portal");
    await sendText(env, chatId,
      `⏳ *Atur Masa Aktif Portal Klien:* ${escapeMd(form.title)}\n\n` +
      `Pilih berapa lama klien dapat mengakses dashboard datanya (cocok untuk sewa/acara berbatas waktu):`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "📅 7 Hari", callback_data: `wf_pt_setexp_7_${formId}` },
              { text: "📅 30 Hari", callback_data: `wf_pt_setexp_30_${formId}` }
            ],
            [
              { text: "📅 90 Hari", callback_data: `wf_pt_setexp_90_${formId}` },
              { text: "♾️ Selamanya", callback_data: `wf_pt_setexp_0_${formId}` }
            ],
            [{ text: "🔙 Kembali", callback_data: `wf_pt_${formId}` }]
          ]
        }
      }
    );
    return true;
  }

  if (data.startsWith("wf_pt_setexp_")) {
    const rest = data.slice("wf_pt_setexp_".length);
    const sep = rest.indexOf("_");
    const days = sep > 0 ? Math.max(0, parseInt(rest.slice(0, sep), 10) || 0) : 0;
    const formId = sep > 0 ? rest.slice(sep + 1) : "";
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const expiresAtMs = days > 0 ? Date.now() + days * 24 * 60 * 60 * 1000 : 0;
    const updated = await saveFormPortalConfig(env, formId, { expiresAtMs });
    await answerCallback(env, query.id, days > 0 ? `Aktif ${days} hari` : "Masa aktif: Selamanya");
    await sendFormPortalAdminMenu(env, chatId, form, origin, updated);
    return true;
  }

  if (data.startsWith("wf_pt_itog_")) {
    const formId = data.slice("wf_pt_itog_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const cur = await getFormPortalConfig(env, formId);
    const updated = await saveFormPortalConfig(env, formId, { allowToggle: !cur.allowToggle });
    await answerCallback(env, query.id, `Izin Buka/Tutup: ${updated.allowToggle ? "Aktif" : "Nonaktif"}`);
    await sendFormPortalAdminMenu(env, chatId, form, origin, updated);
    return true;
  }

  if (data.startsWith("wf_pt_idel_")) {
    const formId = data.slice("wf_pt_idel_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const cur = await getFormPortalConfig(env, formId);
    const updated = await saveFormPortalConfig(env, formId, { allowDeleteEntry: !cur.allowDeleteEntry });
    await answerCallback(env, query.id, `Izin Hapus Data: ${updated.allowDeleteEntry ? "Aktif" : "Nonaktif"}`);
    await sendFormPortalAdminMenu(env, chatId, form, origin, updated);
    return true;
  }

  // Generic wf_pt_<formId> (HARUS paling akhir!)
  const formId = data.slice("wf_pt_".length);
  const form = await getFormByIdFn(env, formId);
  if (!form) {
    await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
    return true;
  }
  await answerCallback(env, query.id, "Portal Klien");
  await sendFormPortalAdminMenu(env, chatId, form, origin);
  return true;
}

/**
 * Handler input teks admin untuk Portal Klien (awaiting_wf_ptpin_* & awaiting_wf_ptname_*)
 */
export async function handleFormPortalAdminInput(env, chatId, adminState, rawText, workerOrigin, getFormByIdFn) {
  const text = String(rawText || "").trim();
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");

  if (adminState.startsWith("awaiting_wf_ptpin_")) {
    const formId = adminState.slice("awaiting_wf_ptpin_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await sendText(env, chatId, "⚠️ Formulir tidak ditemukan.");
      return true;
    }
    const plainPin = text.toLowerCase() === "acak" ? generateRandomPin6() : sanitizePortalPin(text);
    if (plainPin.length < 4) {
      await sendText(env, chatId, "⚠️ PIN minimal 4 karakter (huruf/angka). Silakan ulangi dari menu Portal Klien.");
      await sendFormPortalAdminMenu(env, chatId, form, origin);
      return true;
    }
    const pinHash = await hashPortalPin(formId, plainPin);
    const updated = await saveFormPortalConfig(env, formId, {
      enabled: true,
      pinHash,
      pinHint: maskPortalPin(plainPin),
      sessionSecret: randomHex(16)
    });
    await sendText(env, chatId, `✅ *PIN Portal Klien berhasil diperbarui!*`, { parse_mode: "Markdown" });
    await sendClientHandoverCard(env, chatId, form, updated, origin, plainPin);
    return true;
  }

  if (adminState.startsWith("awaiting_wf_ptname_")) {
    const formId = adminState.slice("awaiting_wf_ptname_".length);
    const form = await getFormByIdFn(env, formId);
    if (!form) {
      await sendText(env, chatId, "⚠️ Formulir tidak ditemukan.");
      return true;
    }
    const low = text.toLowerCase();
    const cleanName = (low === "reset" || low === "-")
      ? ""
      : text.replace(/[*_`\[\]\r\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, 64);
    const updated = await saveFormPortalConfig(env, formId, { clientName: cleanName });
    await sendText(env, chatId,
      cleanName
        ? `✅ *Nama Klien disimpan:* \`${escapeMd(cleanName)}\``
        : "✅ *Nama Klien direset* ke default.",
      { parse_mode: "Markdown" }
    );
    await sendFormPortalAdminMenu(env, chatId, form, origin, updated);
    return true;
  }

  return false;
}

// ============================================================================
// PUBLIC CLIENT PORTAL HTML & PROTECTED APIs (/f/<slug>/portal & /api/forms/<slug>/portal/*)
// ============================================================================

export function renderClientPortalHtml(form, portal, workerOrigin, isAuthed, appName = "Multimediatama Ai Bot") {
  const accent = String(form.accent_color || "#2563eb");
  const origin = String(workerOrigin || "").replace(/\/+$/, "");
  const formUrl = `${origin}/f/${form.slug}`;
  const qrUrl = `${origin}/f/${form.slug}/qr`;
  const brand = portal.clientName || appName;
  const expired = isPortalExpired(portal);

  if (!portal.enabled || expired) {
    return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Portal Klien — ${escapeHtml(form.title)}</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif;background:#f1f5f9;color:#0f172a}
  .box{max-width:440px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:20px;padding:34px 26px;text-align:center;box-shadow:0 12px 32px rgba(15,23,42,.08)}
  .ico{width:62px;height:62px;border-radius:50%;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;background:#fef2f2;font-size:28px}
  h1{margin:0 0 8px;font-size:21px} p{margin:0;color:#475569;font-size:14.5px;line-height:1.55}
</style>
</head>
<body>
  <div class="box">
    <div class="ico">${expired ? "⏳" : "🔒"}</div>
    <h1>${expired ? "Masa Aktif Portal Berakhir" : "Portal Klien Belum Aktif"}</h1>
    <p>${expired ? "Akses dashboard untuk formulir ini telah melewati masa berlakunya. Silakan hubungi administrator untuk perpanjangan." : "Portal Klien untuk formulir ini saat ini dinonaktifkan oleh administrator."}</p>
  </div>
</body>
</html>`;
  }

  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dashboard Klien — ${escapeHtml(form.title)}</title>
<style>
  :root{--accent:${escapeHtml(accent)};--bg:#f1f5f9;--card:#ffffff;--ink:#0f172a;--muted:#64748b;--line:#e2e8f0;--ok:#059669;--danger:#dc2626;}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif;background:var(--bg);color:var(--ink);line-height:1.5}
  .login-wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px}
  .login-card{max-width:410px;width:100%;background:#fff;border:1px solid var(--line);border-radius:20px;overflow:hidden;box-shadow:0 14px 36px rgba(15,23,42,.08)}
  .accent-strip{height:6px;background:var(--accent)}
  .login-body{padding:28px 26px 26px}
  .brand-pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:700;color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,#fff);padding:4px 11px;border-radius:999px;margin-bottom:10px}
  h1{margin:0 0 6px;font-size:21px;line-height:1.25}
  .muted{color:var(--muted);font-size:14px}
  input[type="password"],input[type="search"]{width:100%;font:inherit;font-size:15px;padding:11px 14px;border:1.5px solid #cbd5e1;border-radius:11px;background:#fff;color:var(--ink)}
  input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 18%,transparent)}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;border:0;border-radius:10px;padding:10px 15px;font:inherit;font-size:13.5px;font-weight:700;cursor:pointer;text-decoration:none;transition:opacity .15s,background .15s}
  .btn-p{background:var(--accent);color:#fff}
  .btn-p:hover{opacity:.92}
  .btn-s{background:#fff;color:var(--ink);border:1px solid #cbd5e1}
  .btn-s:hover{background:#f8fafc}
  .btn-d{background:#fef2f2;color:var(--danger);border:1px solid #fecaca}
  .btn-ok{background:#ecfdf5;color:var(--ok);border:1px solid #a7f3d0}
  .err{display:none;margin:12px 0;padding:10px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:13.5px}
  .app{max-width:1120px;margin:0 auto;padding:20px 16px 48px}
  .topbar{background:#fff;border:1px solid var(--line);border-radius:16px;padding:18px 20px;display:flex;flex-wrap:wrap;gap:14px;align-items:center;justify-content:space-between;box-shadow:0 4px 16px rgba(15,23,42,.04);margin-bottom:16px}
  .status-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:999px;font-size:12px;font-weight:700}
  .st-open{background:#ecfdf5;color:#047857}
  .st-closed{background:#fef2f2;color:#b91c1c}
  .actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:16px}
  .kpi{background:#fff;border:1px solid var(--line);border-radius:14px;padding:16px 18px}
  .kpi-lbl{font-size:12.5px;color:var(--muted);font-weight:600;margin-bottom:4px}
  .kpi-val{font-size:26px;font-weight:800;letter-spacing:-.02em}
  .kpi-sub{font-size:12px;color:var(--muted);margin-top:4px}
  .bar-track{height:6px;background:#e2e8f0;border-radius:999px;overflow:hidden;margin-top:8px}
  .bar-fill{height:100%;background:var(--accent);border-radius:999px}
  .panel{background:#fff;border:1px solid var(--line);border-radius:16px;padding:18px 20px;margin-bottom:16px}
  .panel-head{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-bottom:14px}
  .panel-title{margin:0;font-size:16px;font-weight:700}
  .charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}
  .chart-item{background:#f8fafc;border:1px solid var(--line);border-radius:12px;padding:12px 14px}
  .chart-row{margin-top:8px;font-size:13px}
  .chart-meta{display:flex;justify-content:space-between;margin-bottom:3px}
  .tbl-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:12px}
  table{width:100%;border-collapse:collapse;font-size:13.5px;min-width:620px}
  th{background:#f8fafc;color:#334155;font-weight:700;text-align:left;padding:11px 12px;border-bottom:1px solid var(--line);white-space:nowrap}
  td{padding:11px 12px;border-bottom:1px solid #f1f5f9;vertical-align:top;max-width:260px;word-break:break-word}
  tr:last-child td{border-bottom:0}
  tr:hover td{background:#f8fafc}
  .code-tag{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;font-weight:700;color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,#fff);padding:3px 7px;border-radius:6px;white-space:nowrap}
  .pager{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-top:14px;font-size:13px;color:var(--muted)}
  .toast{position:fixed;bottom:20px;right:20px;background:#0f172a;color:#fff;padding:10px 16px;border-radius:10px;font-size:13.5px;display:none;z-index:99;box-shadow:0 8px 24px rgba(0,0,0,.2)}
  .foot{text-align:center;color:var(--muted);font-size:12.5px;margin-top:20px}
</style>
</head>
<body>
<div id="loginView" class="login-wrap" style="${isAuthed ? "display:none" : ""}">
  <div class="login-card">
    <div class="accent-strip"></div>
    <div class="login-body">
      <div class="brand-pill">💼 ${escapeHtml(brand)}</div>
      <h1>Dashboard Klien</h1>
      <p class="muted" style="margin:0 0 18px">Masukkan PIN untuk membuka data formulir <strong>${escapeHtml(form.title)}</strong>.</p>
      <div id="loginErr" class="err"></div>
      <form id="loginForm">
        <input id="pinInput" type="password" placeholder="Masukkan PIN Akses" autocomplete="current-password" required autofocus>
        <button id="loginBtn" class="btn btn-p" type="submit" style="width:100%;margin-top:12px;padding:12px">🔓 Masuk ke Dashboard</button>
      </form>
      <div style="text-align:center;margin-top:16px">
        <a href="${escapeHtml(formUrl)}" style="font-size:13px;color:var(--accent);text-decoration:none;font-weight:600">← Kembali ke Halaman Formulir</a>
      </div>
    </div>
  </div>
</div>

<div id="dashView" class="app" style="${isAuthed ? "" : "display:none"}">
  <div class="topbar">
    <div>
      <div class="brand-pill">💼 ${escapeHtml(brand)}</div>
      <h1 id="dTitle">${escapeHtml(form.title)}</h1>
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:6px">
        <span id="dStatus" class="status-pill st-open">🟢 Menerima Isian</span>
        <span id="dExp" class="muted" style="font-size:12.5px"></span>
      </div>
    </div>
    <div class="actions">
      <button class="btn btn-s" type="button" onclick="copyFormLink()">📋 Salin Link</button>
      <a class="btn btn-s" href="${escapeHtml(formUrl)}" target="_blank">🔗 Form</a>
      <a class="btn btn-s" href="${escapeHtml(qrUrl)}" target="_blank">📱 QR Cetak</a>
      <a class="btn btn-p" href="/api/forms/${escapeHtml(form.slug)}/portal/csv">📥 Excel (CSV)</a>
      <button id="toggleBtn" class="btn btn-s" type="button" style="display:none" onclick="toggleFormState()">Tutup Form</button>
      <button class="btn btn-d" type="button" onclick="logoutPortal()">Keluar</button>
    </div>
  </div>

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-lbl">Total Data Masuk</div>
      <div class="kpi-val" id="kTotal">-</div>
      <div class="kpi-sub" id="kQuota">Memuat...</div>
      <div id="kQuotaBar" class="bar-track" style="display:none"><div id="kQuotaFill" class="bar-fill" style="width:0%"></div></div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Masuk Hari Ini (WIB)</div>
      <div class="kpi-val" id="kToday">-</div>
      <div class="kpi-sub">Data terekam hari ini</div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Terakhir Masuk</div>
      <div class="kpi-val" style="font-size:18px;margin-top:6px" id="kLast">-</div>
      <div class="kpi-sub" id="kLastCode">&nbsp;</div>
    </div>
    <div class="kpi">
      <div class="kpi-lbl">Pembaruan Live</div>
      <div style="margin-top:8px;display:flex;gap:8px;align-items:center">
        <button class="btn btn-s" type="button" onclick="loadData()">🔄 Refresh</button>
        <label style="font-size:12.5px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;cursor:pointer">
          <input id="autoRef" type="checkbox" checked> Auto 15d
        </label>
      </div>
    </div>
  </div>

  <div id="chartsPanel" class="panel" style="display:none">
    <div class="panel-head"><h2 class="panel-title">📊 Ringkasan Pilihan</h2></div>
    <div id="chartsGrid" class="charts"></div>
  </div>

  <div class="panel">
    <div class="panel-head">
      <h2 class="panel-title">📋 Daftar Data Masuk</h2>
      <div style="min-width:230px;flex:1;max-width:340px">
        <input id="searchBox" type="search" placeholder="🔍 Cari nama, kode bukti, nomor WA..." oninput="onSearchInput()">
      </div>
    </div>
    <div class="tbl-wrap">
      <table>
        <thead id="tblHead"></thead>
        <tbody id="tblBody"><tr><td style="text-align:center;padding:24px;color:var(--muted)">Memuat data...</td></tr></tbody>
      </table>
    </div>
    <div class="pager">
      <div id="pageInfo">-</div>
      <div style="display:flex;gap:8px">
        <button id="prevBtn" class="btn btn-s" type="button" onclick="changePage(-1)">⬅️ Sebelumnya</button>
        <button id="nextBtn" class="btn btn-s" type="button" onclick="changePage(1)">Berikutnya ➡️</button>
      </div>
    </div>
  </div>

  <div class="foot">Portal Klien oleh <strong>${escapeHtml(brand)}</strong></div>
</div>
<div id="toast" class="toast"></div>

<script>
(function(){
  const slug = ${JSON.stringify(form.slug)};
  const formUrl = ${JSON.stringify(formUrl)};
  let curPage = 0, totalPages = 1, curQuery = '', searchTimer = null, liveTimer = null;

  function showToast(msg){
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.style.display = 'block';
    clearTimeout(t._tm);
    t._tm = setTimeout(() => { t.style.display = 'none'; }, 2400);
  }
  window.copyFormLink = function(){
    if (navigator.clipboard) navigator.clipboard.writeText(formUrl).then(() => showToast('Link formulir disalin!'));
    else showToast(formUrl);
  };
  function esc(s){
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  document.getElementById('loginForm').addEventListener('submit', async function(ev){
    ev.preventDefault();
    const err = document.getElementById('loginErr');
    const btn = document.getElementById('loginBtn');
    const pin = document.getElementById('pinInput').value.trim();
    err.style.display = 'none';
    btn.disabled = true; btn.textContent = 'Memeriksa PIN...';
    try {
      const r = await fetch('/api/forms/' + encodeURIComponent(slug) + '/portal/login', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin })
      });
      const j = await r.json().catch(() => ({ ok: false, error: 'Gagal menghubungi server.' }));
      if (!r.ok || !j.ok) {
        err.textContent = j.error || 'PIN salah.';
        err.style.display = 'block';
        btn.disabled = false; btn.textContent = '🔓 Masuk ke Dashboard';
        return;
      }
      document.getElementById('loginView').style.display = 'none';
      document.getElementById('dashView').style.display = 'block';
      loadData();
      startAutoRefresh();
    } catch {
      err.textContent = 'Koneksi gagal, coba lagi.';
      err.style.display = 'block';
      btn.disabled = false; btn.textContent = '🔓 Masuk ke Dashboard';
    }
  });

  window.logoutPortal = async function(){
    await fetch('/api/forms/' + encodeURIComponent(slug) + '/portal/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  };

  window.onSearchInput = function(){
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      curQuery = document.getElementById('searchBox').value.trim();
      curPage = 0;
      loadData();
    }, 280);
  };

  window.changePage = function(delta){
    const nxt = curPage + delta;
    if (nxt < 0 || nxt >= totalPages) return;
    curPage = nxt;
    loadData();
  };

  window.toggleFormState = async function(){
    const r = await fetch('/api/forms/' + encodeURIComponent(slug) + '/portal/toggle', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) {
      showToast(j.isOpen ? 'Formulir DIBUKA kembali' : 'Formulir DITUTUP sementara');
      loadData();
    } else {
      showToast(j.error || 'Gagal mengubah status');
    }
  };

  window.deleteEntry = async function(entryId, code){
    if (!confirm('Hapus data #' + code + ' secara permanen?')) return;
    const r = await fetch('/api/forms/' + encodeURIComponent(slug) + '/portal/entries/' + encodeURIComponent(entryId), { method: 'DELETE' });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) {
      showToast('Data #' + code + ' dihapus');
      loadData();
    } else {
      showToast(j.error || 'Gagal menghapus data');
    }
  };

  window.loadData = async function(){
    const qs = new URLSearchParams({ page: String(curPage), q: curQuery });
    const r = await fetch('/api/forms/' + encodeURIComponent(slug) + '/portal/data?' + qs.toString());
    if (r.status === 401 || r.status === 403) {
      document.getElementById('dashView').style.display = 'none';
      document.getElementById('loginView').style.display = 'flex';
      return;
    }
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) return;

    document.getElementById('kTotal').textContent = j.stats.totalEntries;
    document.getElementById('kToday').textContent = j.stats.todayEntries;
    document.getElementById('kLast').textContent = j.stats.lastSubmittedWib || 'Belum ada';
    document.getElementById('kLastCode').textContent = j.stats.lastEntryCode ? ('Kode #' + j.stats.lastEntryCode) : 'Menunggu pengisi pertama';

    if (j.form.maxEntries > 0) {
      const pct = Math.min(100, Math.round((j.stats.totalEntries / j.form.maxEntries) * 100));
      document.getElementById('kQuota').textContent = j.stats.totalEntries + ' / ' + j.form.maxEntries + ' kuota (' + pct + '%)';
      document.getElementById('kQuotaBar').style.display = 'block';
      document.getElementById('kQuotaFill').style.width = pct + '%';
    } else {
      document.getElementById('kQuota').textContent = 'Kuota tanpa batas';
      document.getElementById('kQuotaBar').style.display = 'none';
    }

    const stEl = document.getElementById('dStatus');
    const isFull = j.form.maxEntries > 0 && j.stats.totalEntries >= j.form.maxEntries;
    if (!j.form.isOpen) { stEl.className = 'status-pill st-closed'; stEl.textContent = '🔴 Ditutup'; }
    else if (isFull) { stEl.className = 'status-pill st-closed'; stEl.textContent = '🔴 Kuota Penuh'; }
    else { stEl.className = 'status-pill st-open'; stEl.textContent = '🟢 Menerima Isian'; }

    document.getElementById('dExp').textContent = j.portal.expiresAtWib ? ('Portal aktif s/d ' + j.portal.expiresAtWib) : '';

    const tBtn = document.getElementById('toggleBtn');
    if (j.portal.allowToggle) {
      tBtn.style.display = 'inline-flex';
      tBtn.className = j.form.isOpen ? 'btn btn-d' : 'btn btn-ok';
      tBtn.textContent = j.form.isOpen ? '🔴 Tutup Form' : '🟢 Buka Form';
    } else {
      tBtn.style.display = 'none';
    }

    const chartsPanel = document.getElementById('chartsPanel');
    const chartsGrid = document.getElementById('chartsGrid');
    if (j.breakdowns && j.breakdowns.length > 0 && j.stats.totalEntries > 0) {
      chartsPanel.style.display = 'block';
      chartsGrid.innerHTML = j.breakdowns.map(b => {
        const rows = b.items.map(it =>
          '<div class="chart-row"><div class="chart-meta"><span>' + esc(it.option) + '</span><strong>' + it.count + ' (' + it.pct + '%)</strong></div>' +
          '<div class="bar-track" style="margin-top:2px"><div class="bar-fill" style="width:' + it.pct + '%"></div></div></div>'
        ).join('');
        return '<div class="chart-item"><div style="font-weight:700;font-size:13.5px">' + esc(b.label) + '</div>' + rows + '</div>';
      }).join('');
    } else {
      chartsPanel.style.display = 'none';
    }

    const fields = j.form.fields || [];
    const canDel = Boolean(j.portal.allowDeleteEntry);
    document.getElementById('tblHead').innerHTML =
      '<tr><th>Kode</th><th>Waktu (WIB)</th>' +
      fields.map(f => '<th>' + esc(f.label) + '</th>').join('') +
      (canDel ? '<th>Aksi</th>' : '') + '</tr>';

    const tbody = document.getElementById('tblBody');
    if (!j.entries || j.entries.length === 0) {
      tbody.innerHTML = '<tr><td colspan="' + (fields.length + (canDel ? 3 : 2)) + '" style="text-align:center;padding:28px;color:var(--muted)">' + (curQuery ? 'Tidak ditemukan data yang cocok.' : 'Belum ada data masuk.') + '</td></tr>';
    } else {
      tbody.innerHTML = j.entries.map(e => {
        const cols = fields.map(f => {
          const v = e.data[f.key];
          if (v && typeof v === 'object' && v.__wf_file && v.id) {
            const sz = Number(v.size || 0);
            const szTxt = sz < 1024 ? (sz + ' B') : (sz < 1048576 ? (sz / 1024).toFixed(1) + ' KB' : (sz / 1048576).toFixed(2) + ' MB');
            const dlHref = '/api/forms/' + encodeURIComponent(slug) + '/files/' + encodeURIComponent(v.id);
            return '<td><a class="btn btn-s" style="padding:5px 10px;font-size:12px;white-space:nowrap" href="' + dlHref + '">📎 ' + esc(String(v.name || 'File').slice(0, 26)) + ' (' + esc(szTxt) + ')</a></td>';
          }
          return '<td>' + esc(v || '-') + '</td>';
        }).join('');
        const safeCode = String(e.entryCode || '').replace(/[^A-Za-z0-9_-]/g, '');
        const delTd = canDel ? '<td><button class="btn btn-d" style="padding:5px 9px;font-size:12px" onclick="deleteEntry(' + Number(e.id) + ',\\'' + safeCode + '\\')">🗑️</button></td>' : '';
        return '<tr><td><span class="code-tag">#' + esc(e.entryCode) + '</span></td><td style="white-space:nowrap">' + esc(e.submittedAtWib) + '</td>' + cols + delTd + '</tr>';
      }).join('');
    }

    totalPages = Math.max(1, j.pagination.totalPages || 1);
    document.getElementById('pageInfo').textContent = 'Menampilkan ' + j.entries.length + ' dari ' + j.pagination.filteredCount + ' data (Hal. ' + (j.pagination.page + 1) + '/' + totalPages + ')';
    document.getElementById('prevBtn').disabled = j.pagination.page <= 0;
    document.getElementById('nextBtn').disabled = j.pagination.page >= totalPages - 1;
  };

  function startAutoRefresh(){
    clearInterval(liveTimer);
    liveTimer = setInterval(() => {
      if (document.getElementById('autoRef')?.checked && document.getElementById('dashView').style.display !== 'none') {
        loadData();
      }
    }, 15000);
  }

  if (${isAuthed ? "true" : "false"}) {
    loadData();
    startAutoRefresh();
  }
})();
</script>
</body>
</html>`;
}

/**
 * Handler HTTP GET /f/<slug>/portal
 */
export async function handleClientPortalPageRoute(request, env, slug, workerOrigin, getFormBySlugFn) {
  const form = await getFormBySlugFn(env, slug);
  if (!form) {
    return new Response("404 — Formulir tidak ditemukan.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const portal = await getFormPortalConfig(env, form.id);
  const isAuthed = await verifyPortalRequestAuth(request, form.id, portal);
  const html = renderClientPortalHtml(form, portal, workerOrigin, isAuthed, env?.APP_NAME || "Multimediatama Ai Bot");
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
  });
}

/**
 * Handler HTTP API Portal Klien:
 * - POST /api/forms/<slug>/portal/login
 * - POST /api/forms/<slug>/portal/logout
 * - GET  /api/forms/<slug>/portal/data
 * - GET  /api/forms/<slug>/portal/csv
 * - POST /api/forms/<slug>/portal/toggle
 * - DELETE /api/forms/<slug>/portal/entries/<entryId>
 */
export async function handleClientPortalApiRoute(request, env, pathname, url, { getFormBySlugFn, buildCsvFn }) {
  const m = pathname.match(/^\/api\/forms\/([a-z0-9_-]{1,64})\/portal\/(login|logout|data|csv|toggle|entries\/(\d+))\/?$/i);
  if (!m) return null;
  const slug = m[1].toLowerCase();
  const action = m[2].toLowerCase();
  const entryIdParam = m[3] ? parseInt(m[3], 10) : 0;

  const jsonRes = (obj, status = 200, extraHeaders = {}) => new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders }
  });

  const form = await getFormBySlugFn(env, slug);
  if (!form) return jsonRes({ ok: false, error: "Formulir tidak ditemukan." }, 404);
  const portal = await getFormPortalConfig(env, form.id);

  if (action === "logout" && request.method === "POST") {
    return jsonRes({ ok: true }, 200, {
      "set-cookie": `wf_portal_${form.id}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`
    });
  }

  if (!portal.enabled) {
    return jsonRes({ ok: false, error: "Portal Klien tidak aktif." }, 403);
  }
  if (isPortalExpired(portal)) {
    return jsonRes({ ok: false, error: "Masa aktif Portal Klien telah berakhir." }, 403);
  }

  if (action === "login" && request.method === "POST") {
    let body = {};
    try { body = await request.json(); } catch {}
    const pin = String(body?.pin || "").trim();
    if (!pin) return jsonRes({ ok: false, error: "Masukkan PIN akses." }, 400);
    const incomingHash = await hashPortalPin(form.id, pin);
    if (!timingSafeEqualStr(incomingHash, portal.pinHash)) {
      return jsonRes({ ok: false, error: "PIN tidak cocok. Periksa kembali PIN Anda." }, 401);
    }
    const expMs = Date.now() + PORTAL_SESSION_TTL_MS;
    const sig = await signPortalSession(portal.sessionSecret, form.id, expMs);
    const maxAgeSec = Math.floor(PORTAL_SESSION_TTL_MS / 1000);
    return jsonRes({ ok: true }, 200, {
      "set-cookie": `wf_portal_${form.id}=${expMs}.${sig}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${maxAgeSec}`
    });
  }

  // Semua endpoint selain login/logout wajib punya cookie sesi valid
  const authed = await verifyPortalRequestAuth(request, form.id, portal);
  if (!authed) {
    return jsonRes({ ok: false, error: "Sesi belum aktif atau kedaluwarsa. Silakan login ulang dengan PIN." }, 401);
  }

  if (action === "toggle" && request.method === "POST") {
    if (!portal.allowToggle) {
      return jsonRes({ ok: false, error: "Izin buka/tutup formulir tidak diaktifkan oleh Administrator." }, 403);
    }
    const nextOpen = form.is_open ? 0 : 1;
    await env.DB.prepare("UPDATE web_forms SET is_open = ? WHERE id = ?").bind(nextOpen, form.id).run();
    return jsonRes({ ok: true, isOpen: Boolean(nextOpen) }, 200);
  }

  if (action.startsWith("entries/") && request.method === "DELETE") {
    if (!portal.allowDeleteEntry) {
      return jsonRes({ ok: false, error: "Izin hapus data tidak diaktifkan oleh Administrator." }, 403);
    }
    if (!entryIdParam) return jsonRes({ ok: false, error: "ID data tidak valid." }, 400);
    const existingRow = await env.DB.prepare("SELECT entry_code FROM web_form_entries WHERE id = ? AND form_id = ?")
      .bind(entryIdParam, form.id).first().catch(() => null);
    await env.DB.prepare("DELETE FROM web_form_entries WHERE id = ? AND form_id = ?")
      .bind(entryIdParam, form.id).run();
    if (existingRow?.entry_code) {
      await deleteFormFilesByEntryCode(env, form.id, existingRow.entry_code);
    }
    return jsonRes({ ok: true, deletedId: entryIdParam }, 200);
  }

  if (action === "csv" && request.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT * FROM web_form_entries WHERE form_id = ? ORDER BY created_at_ms ASC, id ASC"
    ).bind(form.id).all();
    const csvStr = buildCsvFn(form, results || []);
    return new Response(csvStr, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="rekap-${form.slug}.csv"`,
        "cache-control": "no-store"
      }
    });
  }

  if (action === "data" && request.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT * FROM web_form_entries WHERE form_id = ? ORDER BY created_at_ms DESC, id DESC LIMIT 1000"
    ).bind(form.id).all();
    const allRows = (results || []).map(e => {
      let dataObj = {};
      try { dataObj = JSON.parse(e.data_json || "{}"); } catch {}
      return {
        id: e.id,
        entryCode: e.entry_code,
        createdAtMs: Number(e.created_at_ms || 0),
        submittedAtWib: formatWibDateTime(e.created_at_ms),
        data: dataObj
      };
    });

    const todayKey = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
    const todayEntries = allRows.filter(r =>
      new Date(r.createdAtMs).toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }) === todayKey
    ).length;

    // Breakdown otomatis untuk kolom dropdown (select)
    const breakdowns = [];
    for (const f of (form.fields || [])) {
      if (f.type === "select" && Array.isArray(f.options) && f.options.length > 0) {
        const counts = new Map(f.options.map(o => [o, 0]));
        for (const row of allRows) {
          const val = String(row.data[f.key] || "");
          if (counts.has(val)) counts.set(val, counts.get(val) + 1);
        }
        const total = allRows.length || 1;
        breakdowns.push({
          key: f.key,
          label: f.label,
          items: [...counts.entries()].map(([option, count]) => ({
            option,
            count,
            pct: Math.round((count / total) * 100)
          }))
        });
      }
    }

    const q = String(url?.searchParams?.get("q") || "").trim().toLowerCase();
    const filtered = q
      ? allRows.filter(r =>
          String(r.entryCode || "").toLowerCase().includes(q) ||
          Object.values(r.data).some(v => {
            if (v && typeof v === "object" && v.__wf_file) {
              return String(v.name || "").toLowerCase().includes(q);
            }
            return String(v || "").toLowerCase().includes(q);
          })
        )
      : allRows;

    const PAGE_SIZE = 20;
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const page = Math.min(totalPages - 1, Math.max(0, parseInt(url?.searchParams?.get("page") || "0", 10) || 0));
    const pageEntries = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

    return jsonRes({
      ok: true,
      form: {
        id: form.id,
        slug: form.slug,
        title: form.title,
        isOpen: Boolean(form.is_open),
        maxEntries: Number(form.max_entries || 0),
        fields: form.fields || []
      },
      portal: {
        clientName: portal.clientName || "",
        allowToggle: Boolean(portal.allowToggle),
        allowDeleteEntry: Boolean(portal.allowDeleteEntry),
        expiresAtWib: portal.expiresAtMs > 0 ? formatWibDate(portal.expiresAtMs) : ""
      },
      stats: {
        totalEntries: form.entry_count,
        todayEntries,
        lastSubmittedWib: allRows[0]?.submittedAtWib || "",
        lastEntryCode: allRows[0]?.entryCode || ""
      },
      breakdowns,
      entries: pageEntries,
      pagination: {
        page,
        pageSize: PAGE_SIZE,
        filteredCount: filtered.length,
        totalPages
      }
    }, 200);
  }

  return null;
}
