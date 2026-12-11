/**
 * cs_ai_saas.js - Sewa "CS AI Pintar" untuk UMKM, Sekolah & Klinik (#161)
 *
 * Fitur monetisasi SaaS terintegrasi langsung dengan Ruang Materi AI (#132):
 * - White-Label Public Chat Page (`GET /cs/<slug>`) + Optional PIN Gate (HMAC HttpOnly Cookie)
 * - Poster QR Siap Cetak A4 (`GET /cs/<slug>/qr`) untuk dipasang di kasir/loket TU/klinik
 * - Embed Floating Chat Widget 1-Baris (`GET /cs/<slug>/widget.js`) untuk website klien (WordPress/Blogger/HTML)
 * - Grounded AI CS (`POST /api/cs/<slug>/chat`) yang hanya menjawab dari Ruang Materi klien (anti-halusinasi, bersih tanpa tag sitasi kurung siku)
 * - Lead Capture (`POST /api/cs/<slug>/lead`) langsung meneruskan prospek pelanggan ke WhatsApp klien & Telegram Admin
 * - Kontrol Langganan & Penagihan Otomatis (MRR Dashboard, Perpanjang +30/+90 Hari, Auto-Pause saat Expired, Cron WIB H-7/H-3/H-1/Hari-H/Expired, Kartu Serah Terima Klien, Analitik Pertanyaan Belum Terjawab, & Ekspor CSV Omzet)
 */

import { deleteTenantWaSession } from "./wa_tenant_gateway.js";
import { sendText, answerCallback, sendDocument } from "./telegram.js";
import { askGemini } from "./gemini.js";
import {
  ensureNotebookTables,
  createNotebook,
  getNotebookById,
  listNotebooks,
  getNotebookChunks,
  scoreAndRetrieveChunks,
  formatAiPlainForTelegram
} from "./notebook_ai.js";

const TENANTS_PER_PAGE = 6;
const DEFAULT_MONTHLY_PRICE = 100000;
const DEFAULT_DURATION_DAYS = 30;
const DEFAULT_DAILY_LIMIT = 200;

export const CS_THEME_COLORS = {
  blue: { key: "blue", label: "🔵 Biru Modern", hex: "#2563eb" },
  emerald: { key: "emerald", label: "🟢 Hijau Emerald", hex: "#059669" },
  indigo: { key: "indigo", label: "🟣 Ungu Indigo", hex: "#4f46e5" },
  amber: { key: "amber", label: "🟠 Oranye Hangat", hex: "#d97706" },
  rose: { key: "rose", label: "🔴 Merah Rose", hex: "#e11d48" },
  teal: { key: "teal", label: "🩵 Teal Klinik", hex: "#0d9488" }
};

const INDO_MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function sanitizeHexColor(hex) {
  const s = String(hex || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : "#2563eb";
}

function generateShortId() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function truncateText(text, maxLen = 40) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function getWibNowParts(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const ymd = d.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const hourStr = d.toLocaleTimeString("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", hour12: false });
  return { ymd, hour: parseInt(hourStr, 10) || 0 };
}

export function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = String(ymd || "2026-01-01").split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(deltaDays || 0)));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function diffDaysYmd(fromYmd, toYmd) {
  const p1 = String(fromYmd || "").split("-").map(Number);
  const p2 = String(toYmd || "").split("-").map(Number);
  if (p1.length !== 3 || p2.length !== 3) return 0;
  const t1 = Date.UTC(p1[0], p1[1] - 1, p1[2]);
  const t2 = Date.UTC(p2[0], p2[1] - 1, p2[2]);
  return Math.round((t2 - t1) / 86400000);
}

export function formatIndoYmd(ymd) {
  const m = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(ymd || "-");
  return `${Number(m[3])} ${INDO_MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}`;
}

export function formatRupiah(amount) {
  const n = Math.max(0, Math.round(Number(amount) || 0));
  return "Rp " + n.toLocaleString("id-ID");
}

export function sanitizeSlug(raw, fallbackPrefix = "cs") {
  const base = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base.length >= 2 ? base : `${fallbackPrefix}-${generateShortId().slice(0, 4)}`;
}

export function normalizeIndoPhone(raw) {
  let digits = String(raw || "").replace(/[^0-9]/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) digits = "62" + digits.slice(1);
  else if (digits.startsWith("8")) digits = "62" + digits;
  return digits.length >= 9 && digits.length <= 16 ? digits : "";
}

export function parseRupiahAmount(raw, defaultVal = DEFAULT_MONTHLY_PRICE) {
  const s = String(raw || "").toLowerCase().replace(/\s+/g, "").replace(/^rp\.?/, "");
  if (!s) return defaultVal;
  const juta = s.match(/^(\d+(?:[.,]\d+)?)(?:jt|juta)$/);
  if (juta) return Math.round(parseFloat(juta[1].replace(",", ".")) * 1000000);
  const ribu = s.match(/^(\d+(?:[.,]\d+)?)(?:rb|ribu|k)$/);
  if (ribu) return Math.round(parseFloat(ribu[1].replace(",", ".")) * 1000);
  const digits = s.replace(/[^0-9]/g, "");
  const num = parseInt(digits, 10);
  return Number.isFinite(num) && num >= 0 ? num : defaultVal;
}

function csvSafeCell(val) {
  let s = String(val ?? "").replace(/\r\n/g, " ").replace(/[\r\n]/g, " ");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

function csCorsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With"
  };
}

function csCorsJson(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...csCorsHeaders(),
      ...extraHeaders
    }
  });
}

/* ============================================================================
 * HMAC-SHA256 COOKIE AUTH (Untuk PIN Opsional pada CS AI Internal/Privat)
 * ========================================================================== */

async function signCsPinCookie(env, tenant) {
  const secret = String(env.TELEGRAM_WEBHOOK_SECRET || env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!secret) throw new Error("Secret penandatanganan sesi portal belum dikonfigurasi.");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const payload = `cs_pin_v1:${tenant.id}:${tenant.slug}:${tenant.pin_code}`;
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualStr(a, b) {
  const sa = String(a || "");
  const sb = String(b || "");
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

function getCookieValue(request, name) {
  const cookieHeader = request.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0 && part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return "";
}

async function isRequestPinAuthorized(request, env, tenant) {
  if (!tenant?.pin_code) return true;
  const cookieVal = getCookieValue(request, `cs_pin_${tenant.id}`);
  if (!cookieVal) return false;
  const expected = await signCsPinCookie(env, tenant);
  return timingSafeEqualStr(cookieVal, expected);
}

/* ============================================================================
 * DATABASE LAYER (Self-Bootstrapping D1 Tables)
 * ========================================================================== */

export async function ensureCsSaasTables(env) {
  await ensureNotebookTables(env);

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS cs_ai_tenants (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      notebook_id TEXT NOT NULL,
      brand_name TEXT NOT NULL,
      client_name TEXT DEFAULT '',
      client_wa TEXT DEFAULT '',
      welcome_msg TEXT DEFAULT '',
      quick_prompts TEXT DEFAULT '[]',
      accent_color TEXT DEFAULT '#2563eb',
      pin_code TEXT DEFAULT '',
      plan_name TEXT DEFAULT 'Bulanan',
      monthly_price INTEGER DEFAULT 100000,
      expires_at TEXT NOT NULL,
      daily_limit INTEGER DEFAULT 200,
      is_active INTEGER DEFAULT 1,
      lead_capture INTEGER DEFAULT 1,
      last_alert_stage TEXT DEFAULT '',
      total_chats INTEGER DEFAULT 0,
      total_leads INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS cs_ai_chat_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id TEXT NOT NULL,
      day_ymd TEXT NOT NULL,
      visitor_question TEXT NOT NULL,
      ai_reply TEXT NOT NULL,
      was_answered INTEGER DEFAULT 1,
      created_at_ms INTEGER NOT NULL
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS cs_ai_leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id TEXT NOT NULL,
      visitor_name TEXT NOT NULL,
      visitor_phone TEXT NOT NULL,
      visitor_note TEXT DEFAULT '',
      created_at_ms INTEGER NOT NULL
    )
  `).run();

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_cs_logs_tenant_day
    ON cs_ai_chat_logs(tenant_id, day_ymd)
  `).run();

  // Kolom Portal Klien & WhatsApp CS AI (ditambahkan sekali per isolat Worker)
  if (!csPortalColumnsEnsured) {
    const extraCols = [
      "portal_key TEXT DEFAULT ''",
      "wa_session TEXT DEFAULT ''",
      "wa_phone TEXT DEFAULT ''",
      "wa_enabled INTEGER DEFAULT 1"
    ];
    for (const colDef of extraCols) {
      try {
        await env.DB.prepare(`ALTER TABLE cs_ai_tenants ADD COLUMN ${colDef}`).run();
      } catch {
        // Kolom sudah ada
      }
    }
    csPortalColumnsEnsured = true;
  }
}

let csPortalColumnsEnsured = false;

export function generatePortalKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  const bytes2 = crypto.getRandomValues(new Uint8Array(6));
  let out2 = "";
  for (const b of bytes2) out2 += alphabet[b % alphabet.length];
  return `${out}-${out2}`;
}

async function withPortalKey(env, tenant) {
  if (!tenant) return tenant;
  if (!tenant.portal_key) {
    const key = generatePortalKey();
    await env.DB.prepare("UPDATE cs_ai_tenants SET portal_key=? WHERE id=? AND (portal_key IS NULL OR portal_key='')").bind(key, tenant.id).run();
    const fresh = await env.DB.prepare("SELECT * FROM cs_ai_tenants WHERE id=?").bind(tenant.id).first();
    return fresh || tenant;
  }
  return tenant;
}

async function setSetting(env, key, value) {
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
  ).bind(key, String(value ?? "")).run();
}

async function deleteSetting(env, key) {
  await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(key).run();
}

function parseQuickPrompts(raw) {
  if (Array.isArray(raw)) return raw.map(s => String(s || "").trim()).filter(Boolean).slice(0, 4);
  try {
    const arr = JSON.parse(String(raw || "[]"));
    return Array.isArray(arr) ? arr.map(s => String(s || "").trim()).filter(Boolean).slice(0, 4) : [];
  } catch {
    return [];
  }
}

export function getTenantSubscriptionStatus(tenant, nowMs = Date.now()) {
  const { ymd: todayYmd } = getWibNowParts(nowMs);
  const daysLeft = diffDaysYmd(todayYmd, tenant.expires_at);
  const isPaused = Number(tenant.is_active) !== 1;
  const isExpired = daysLeft < 0;
  const isLive = !isPaused && !isExpired;

  let badge = "🟢 Aktif";
  if (isPaused) badge = "⏸️ Dijeda";
  else if (isExpired) badge = `🔴 Expired (${Math.abs(daysLeft)} hr lalu)`;
  else if (daysLeft === 0) badge = "🔴 Habis Hari Ini";
  else if (daysLeft <= 7) badge = `🟡 Sisa ${daysLeft} hari`;
  else badge = `🟢 Aktif (${daysLeft} hr)`;

  return { todayYmd, daysLeft, isPaused, isExpired, isLive, badge };
}

export async function createCsTenant(env, opts = {}) {
  await ensureCsSaasTables(env);
  const brandName = String(opts.brandName || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!brandName) throw new Error("Nama brand/instansi klien tidak boleh kosong.");

  let notebookId = String(opts.notebookId || "").trim();
  if (notebookId) {
    const nb = await getNotebookById(env, notebookId);
    if (!nb) throw new Error("Ruang Materi tidak ditemukan.");
  } else {
    const nb = await createNotebook(env, {
      title: `CS: ${brandName}`,
      description: `Basis pengetahuan CS AI untuk ${brandName}`,
      createdBy: String(opts.createdBy || "")
    });
    notebookId = nb.id;
  }

  let slug = sanitizeSlug(opts.slug || brandName);
  const existingSlug = await env.DB.prepare("SELECT id FROM cs_ai_tenants WHERE slug=?").bind(slug).first();
  if (existingSlug) {
    slug = `${slug.slice(0, 34)}-${generateShortId().slice(0, 4)}`;
  }

  const id = generateShortId();
  const { ymd: todayYmd } = getWibNowParts(opts.nowMs || Date.now());
  const durationDays = Math.max(1, Math.min(3650, parseInt(opts.durationDays, 10) || DEFAULT_DURATION_DAYS));
  const expiresAt = opts.expiresAt || addDaysYmd(todayYmd, durationDays);
  const monthlyPrice = parseRupiahAmount(opts.monthlyPrice, DEFAULT_MONTHLY_PRICE);
  const clientName = String(opts.clientName || "").trim().slice(0, 80);
  const clientWa = normalizeIndoPhone(opts.clientWa || "");
  const planName = String(opts.planName || (durationDays <= 7 ? "Trial" : durationDays >= 360 ? "Tahunan" : "Bulanan")).trim().slice(0, 40);
  const welcomeMsg = String(opts.welcomeMsg || `Halo! Selamat datang di layanan CS AI *${brandName}*. Ada yang bisa saya bantu hari ini?`).trim().slice(0, 400);
  const quickPrompts = parseQuickPrompts(opts.quickPrompts?.length ? opts.quickPrompts : [
    "Informasi layanan & prosedur",
    "Daftar harga / tarif terbaru",
    "Jam operasional & kontak"
  ]);
  const accentColor = sanitizeHexColor(opts.accentColor || "#2563eb");
  const pinCode = String(opts.pinCode || "").replace(/[^0-9A-Za-z]/g, "").slice(0, 12);
  const dailyLimit = Math.max(10, Math.min(5000, parseInt(opts.dailyLimit, 10) || DEFAULT_DAILY_LIMIT));

  await env.DB.prepare(`
    INSERT INTO cs_ai_tenants (
      id, slug, notebook_id, brand_name, client_name, client_wa,
      welcome_msg, quick_prompts, accent_color, pin_code,
      plan_name, monthly_price, expires_at, daily_limit, is_active, lead_capture
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)
  `).bind(
    id, slug, notebookId, brandName, clientName, clientWa,
    welcomeMsg, JSON.stringify(quickPrompts), accentColor, pinCode,
    planName, monthlyPrice, expiresAt, dailyLimit
  ).run();

  return await getCsTenantById(env, id);
}

export async function getCsTenantById(env, id) {
  await ensureCsSaasTables(env);
  return await withPortalKey(env, await env.DB.prepare("SELECT * FROM cs_ai_tenants WHERE id=?").bind(id).first());
}

export async function getCsTenantBySlug(env, slug) {
  await ensureCsSaasTables(env);
  return await withPortalKey(env, await env.DB.prepare("SELECT * FROM cs_ai_tenants WHERE slug=?").bind(String(slug || "").toLowerCase().trim()).first());
}

export async function getCsTenantByNotebookId(env, notebookId) {
  await ensureCsSaasTables(env);
  return await env.DB.prepare("SELECT * FROM cs_ai_tenants WHERE notebook_id=? ORDER BY created_at DESC LIMIT 1").bind(notebookId).first();
}

export async function listCsTenants(env) {
  await ensureCsSaasTables(env);
  const { results } = await env.DB.prepare("SELECT * FROM cs_ai_tenants ORDER BY created_at DESC, id DESC").all();
  return results || [];
}

export async function updateCsTenant(env, id, patch = {}) {
  await ensureCsSaasTables(env);
  const allowed = [
    "slug", "brand_name", "client_name", "client_wa", "welcome_msg", "quick_prompts",
    "accent_color", "pin_code", "plan_name", "monthly_price", "expires_at",
    "daily_limit", "is_active", "lead_capture", "last_alert_stage",
    "portal_key", "wa_session", "wa_phone", "wa_enabled"
  ];
  const sets = [];
  const binds = [];
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      sets.push(`${key}=?`);
      binds.push(patch[key]);
    }
  }
  if (sets.length === 0) return await getCsTenantById(env, id);
  binds.push(id);
  await env.DB.prepare(`UPDATE cs_ai_tenants SET ${sets.join(", ")} WHERE id=?`).bind(...binds).run();
  return await getCsTenantById(env, id);
}

export async function renewCsTenant(env, id, addDays = 30, nowMs = Date.now()) {
  const tenant = await getCsTenantById(env, id);
  if (!tenant) throw new Error("Klien CS AI tidak ditemukan.");
  const { ymd: todayYmd } = getWibNowParts(nowMs);
  // Jika sudah expired, perpanjang dari hari ini; jika masih aktif, tambahkan dari tanggal expired saat ini!
  const baseDate = diffDaysYmd(todayYmd, tenant.expires_at) >= 0 ? tenant.expires_at : todayYmd;
  const nextExpiry = addDaysYmd(baseDate, addDays);
  return await updateCsTenant(env, id, {
    expires_at: nextExpiry,
    is_active: 1,
    last_alert_stage: ""
  });
}

export async function deleteCsTenant(env, id) {
  await ensureCsSaasTables(env);
  try {
    const t = await env.DB.prepare("SELECT wa_session FROM cs_ai_tenants WHERE id=?").bind(id).first();
    if (t?.wa_session) await deleteTenantWaSession(env, t.wa_session);
  } catch {}
  await env.DB.prepare("DELETE FROM cs_ai_chat_logs WHERE tenant_id=?").bind(id).run();
  await env.DB.prepare("DELETE FROM cs_ai_leads WHERE tenant_id=?").bind(id).run();
  await env.DB.prepare("DELETE FROM cs_ai_tenants WHERE id=?").bind(id).run();
}

async function getTenantTodayChatCount(env, tenantId, todayYmd) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM cs_ai_chat_logs WHERE tenant_id=? AND day_ymd=?"
  ).bind(tenantId, todayYmd).first();
  return Number(row?.cnt || 0);
}

async function getTenantRecentLogsAndLeads(env, tenantId) {
  const logsRes = await env.DB.prepare(
    "SELECT visitor_question, ai_reply, was_answered, created_at_ms FROM cs_ai_chat_logs WHERE tenant_id=? ORDER BY created_at_ms DESC LIMIT 8"
  ).bind(tenantId).all();
  const unansweredRes = await env.DB.prepare(
    "SELECT visitor_question, created_at_ms FROM cs_ai_chat_logs WHERE tenant_id=? AND was_answered=0 ORDER BY created_at_ms DESC LIMIT 5"
  ).bind(tenantId).all();
  const leadsRes = await env.DB.prepare(
    "SELECT visitor_name, visitor_phone, visitor_note, created_at_ms FROM cs_ai_leads WHERE tenant_id=? ORDER BY created_at_ms DESC LIMIT 6"
  ).bind(tenantId).all();
  return {
    logs: logsRes?.results || [],
    unanswered: unansweredRes?.results || [],
    leads: leadsRes?.results || []
  };
}

/* ============================================================================
 * GROUNDED CLIENT CS AI ENGINE
 * ========================================================================== */

export async function answerFromCsTenant(env, tenant, question, history = [], nowMs = Date.now()) {
  const { ymd: todayYmd } = getWibNowParts(nowMs);
  const status = getTenantSubscriptionStatus(tenant, nowMs);
  if (!status.isLive) {
    return {
      ok: false,
      code: status.isPaused ? "PAUSED" : "EXPIRED",
      error: status.isPaused
        ? `Layanan CS AI ${tenant.brand_name} sedang dijeda sementara oleh pengelola.`
        : `Masa aktif layanan CS AI ${tenant.brand_name} telah berakhir. Hubungi admin untuk mengaktifkan kembali.`
    };
  }

  const todayCount = await getTenantTodayChatCount(env, tenant.id, todayYmd);
  if (todayCount >= Number(tenant.daily_limit || DEFAULT_DAILY_LIMIT)) {
    return {
      ok: false,
      code: "RATE_LIMIT",
      error: "Kuota chat harian layanan CS AI ini telah tercapai. Silakan hubungi admin melalui WhatsApp atau coba lagi besok."
    };
  }

  const cleanQ = String(question || "").trim().slice(0, 800);
  if (!cleanQ) {
    return { ok: false, code: "EMPTY", error: "Pertanyaan tidak boleh kosong." };
  }

  const allChunks = await getNotebookChunks(env, tenant.notebook_id);
  if (allChunks.length === 0) {
    const emptyReply = tenant.client_wa
      ? `Halo! Saat ini materi informasi ${tenant.brand_name} sedang dalam tahap pembaruan. Silakan klik tombol Hubungi WhatsApp untuk terhubung langsung dengan admin kami.`
      : `Halo! Saat ini materi informasi ${tenant.brand_name} sedang dalam tahap pembaruan. Silakan coba beberapa saat lagi.`;
    return { ok: true, reply: emptyReply, wasAnswered: false };
  }

  // Gabungkan konteks pertanyaan sebelumnya jika pertanyaan lanjutan sangat pendek
  const safeHistory = (Array.isArray(history) ? history : [])
    .slice(-6)
    .filter(h => h && (h.text || h.content))
    .map(h => ({
      role: h.role === "model" || h.role === "assistant" ? "model" : "user",
      text: String(h.text || h.content).slice(0, 600)
    }));

  let retrievalQuery = cleanQ;
  if (cleanQ.split(/\s+/).length <= 5 && safeHistory.length > 0) {
    const lastUser = [...safeHistory].reverse().find(h => h.role === "user")?.text || "";
    if (lastUser) retrievalQuery = `${cleanQ} ${lastUser.slice(0, 120)}`;
  }

  const selectedChunks = scoreAndRetrieveChunks(allChunks, retrievalQuery, {
    topK: 8,
    maxTotalChars: 11000
  });

  const contextBlock = selectedChunks
    .map(c => `=== DOKUMEN: ${c.source_title} ===\n${c.content}`)
    .join("\n\n");

  const waHint = tenant.client_wa
    ? "Sarankan pengunjung mengklik tombol Hubungi WhatsApp atau Minta Dihubungi agar dibantu langsung oleh staf kami."
    : "Sarankan pengunjung meninggalkan kontak melalui tombol Minta Dihubungi agar dibantu oleh admin.";

  const systemPrompt = [
    `Anda adalah Customer Service AI resmi untuk "${tenant.brand_name}".`,
    "ATURAN KETAT LAYANAN PELANGGAN (WAJIB DIPATUHI):",
    "1. Jawablah dengan ramah, sopan, komunikatif, ringkas, dan rapi dalam Bahasa Indonesia.",
    "2. Jawab HANYA berdasarkan informasi resmi pada DOKUMEN PENGETAHUAN di bawah ini. Jika pengunjung hanya menyapa (halo/selamat pagi/terima kasih), balas sapaan dengan ramah dan tawarkan bantuan.",
    "3. DILARANG KERAS mengarang harga, promo, syarat, jadwal, alamat, atau kebijakan yang tidak tertulis di dokumen.",
    "4. JANGAN menulis tag kurung siku seperti [NamaFile, Bag. 1], [Sumber: ...], atau [Foto Dokumen (...)] di dalam jawaban.",
    `5. Jika pertanyaan pelanggan TIDAK ADA jawabannya di dokumen, awali secara jujur dengan: "Mohon maaf, informasi detail mengenai hal tersebut belum tersedia di panduan kami saat ini." lalu ${waHint}`,
    "6. Gunakan poin bullet (•) yang rapi bila menjelaskan syarat, langkah, atau daftar harga."
  ].join("\n");

  const prompt = [
    `DOKUMEN PENGETAHUAN RESMI "${tenant.brand_name}":`,
    contextBlock,
    "",
    `PERTANYAAN PENGUNJUNG:\n${cleanQ}`
  ].join("\n");

  const rawReply = await askGemini(env, {
    prompt,
    systemPrompt,
    history: safeHistory,
    tier: "standard"
  });

  const cleanReply = formatAiPlainForTelegram(rawReply);
  const wasAnswered = !/belum tersedia di panduan|tidak ditemukan di dalam materi/i.test(cleanReply);

  await env.DB.prepare(`
    INSERT INTO cs_ai_chat_logs (tenant_id, day_ymd, visitor_question, ai_reply, was_answered, created_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(tenant.id, todayYmd, cleanQ.slice(0, 500), cleanReply.slice(0, 1200), wasAnswered ? 1 : 0, nowMs).run();

  await env.DB.prepare("UPDATE cs_ai_tenants SET total_chats = total_chats + 1 WHERE id=?").bind(tenant.id).run();

  return {
    ok: true,
    reply: cleanReply,
    wasAnswered,
    remainingToday: Math.max(0, Number(tenant.daily_limit || DEFAULT_DAILY_LIMIT) - (todayCount + 1))
  };
}

/* ============================================================================
 * PUBLIC WEB UI: CHAT PAGE (/cs/<slug>), QR POSTER (/cs/<slug>/qr), WIDGET (/cs/<slug>/widget.js)
 * ========================================================================== */

function renderCsSuspendedHtml(tenant, status) {
  const brand = escapeHtml(tenant.brand_name);
  const color = sanitizeHexColor(tenant.accent_color);
  const waBtn = tenant.client_wa
    ? `<a class="btn" href="https://wa.me/${escapeHtml(tenant.client_wa)}" target="_blank" rel="noopener">💬 Hubungi Admin via WhatsApp</a>`
    : "";
  const titleText = status.isPaused ? "Layanan CS AI Sedang Dijeda" : "Masa Aktif Layanan CS AI Berakhir";
  const descText = status.isPaused
    ? `Asisten AI untuk ${brand} sedang dinonaktifkan sementara oleh pengelola.`
    : `Masa langganan Asisten AI untuk ${brand} telah berakhir pada ${formatIndoYmd(tenant.expires_at)}. Silakan hubungi pengelola layanan untuk mengaktifkan kembali.`;

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${brand} — CS AI</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background: #f8fafc; color: #0f172a; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .card { background: #fff; max-width: 440px; width: 100%; border-radius: 20px; padding: 32px 24px; text-align: center; box-shadow: 0 12px 32px rgba(15,23,42,.08); border-top: 5px solid ${color}; }
    .icon { font-size: 46px; margin-bottom: 12px; }
    h1 { font-size: 1.25rem; margin-bottom: 10px; }
    p { color: #475569; font-size: 0.94rem; line-height: 1.6; margin-bottom: 20px; }
    .btn { display: inline-block; background: #16a34a; color: #fff; text-decoration: none; padding: 12px 20px; border-radius: 12px; font-weight: 600; font-size: 0.92rem; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${status.isPaused ? "⏸️" : "⏳"}</div>
    <h1>${escapeHtml(titleText)}</h1>
    <p>${escapeHtml(descText)}</p>
    ${waBtn}
  </div>
</body>
</html>`;
}

function renderCsPinGateHtml(tenant) {
  const brand = escapeHtml(tenant.brand_name);
  const color = sanitizeHexColor(tenant.accent_color);
  const slug = encodeURIComponent(tenant.slug);

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Akses CS AI — ${brand}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background: #f1f5f9; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .card { background: #fff; max-width: 390px; width: 100%; border-radius: 20px; padding: 30px 24px; box-shadow: 0 12px 32px rgba(15,23,42,.08); text-align: center; border-top: 5px solid ${color}; }
    h1 { font-size: 1.2rem; color: #0f172a; margin-bottom: 6px; }
    p { font-size: 0.9rem; color: #64748b; margin-bottom: 20px; }
    input { width: 100%; padding: 13px 14px; border: 1.5px solid #cbd5e1; border-radius: 12px; font-size: 1rem; text-align: center; letter-spacing: 3px; margin-bottom: 12px; outline: none; }
    input:focus { border-color: ${color}; }
    button { width: 100%; padding: 13px; border: 0; border-radius: 12px; background: ${color}; color: #fff; font-weight: 600; font-size: 0.96rem; cursor: pointer; }
    .err { color: #dc2626; font-size: 0.86rem; margin-top: 10px; min-height: 20px; }
  </style>
</head>
<body>
  <div class="card">
    <div style="font-size:38px;margin-bottom:8px;">🔐</div>
    <h1>${brand}</h1>
    <p>Masukkan PIN akses untuk menggunakan layanan Asisten AI.</p>
    <form id="pinForm">
      <input id="pinInput" type="password" inputmode="numeric" autocomplete="off" placeholder="Masukkan PIN" required />
      <button type="submit" id="btnSub">Buka Asisten AI</button>
      <div class="err" id="errMsg"></div>
    </form>
  </div>
  <script>
    const form = document.getElementById("pinForm");
    const err = document.getElementById("errMsg");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      const pin = document.getElementById("pinInput").value.trim();
      try {
        const r = await fetch("/api/cs/${slug}/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin })
        });
        const j = await r.json();
        if (r.ok && j.ok) { location.reload(); }
        else { err.textContent = j.error || "PIN tidak valid."; }
      } catch {
        err.textContent = "Gagal menghubungi server.";
      }
    });
  </script>
</body>
</html>`;
}

function renderCsPublicChatHtml(tenant, isEmbed = false) {
  const brand = escapeHtml(tenant.brand_name);
  const color = sanitizeHexColor(tenant.accent_color);
  const quickPrompts = parseQuickPrompts(tenant.quick_prompts);
  const welcomeClean = String(tenant.welcome_msg || `Halo! Selamat datang di layanan CS AI ${tenant.brand_name}. Ada yang bisa kami bantu?`)
    .replace(/\*/g, "");

  const bootData = safeJsonForScript({
    slug: tenant.slug,
    brandName: tenant.brand_name,
    welcomeMsg: welcomeClean,
    quickPrompts,
    clientWa: tenant.client_wa || "",
    leadCapture: Number(tenant.lead_capture) === 1
  });

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
  <title>${brand} — CS AI 24/7</title>
  <style>
    :root { --accent: ${color}; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { height: 100%; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background: ${isEmbed ? "#ffffff" : "#f1f5f9"}; color: #0f172a; }
    .shell { display: flex; flex-direction: column; height: 100%; max-width: ${isEmbed ? "100%" : "760px"}; margin: 0 auto; background: #fff; ${isEmbed ? "" : "box-shadow: 0 10px 35px rgba(15,23,42,.08);"} }
    .hdr { background: var(--accent); color: #fff; padding: 14px 16px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-shrink: 0; }
    .hdr-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .avatar { width: 38px; height: 38px; border-radius: 50%; background: rgba(255,255,255,.22); display: flex; align-items: center; justify-content: center; font-size: 20px; flex-shrink: 0; }
    .title { font-size: 1rem; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sub { font-size: 0.76rem; opacity: .92; display: flex; align-items: center; gap: 5px; margin-top: 2px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #4ade80; display: inline-block; }
    .hdr-actions { display: flex; gap: 6px; flex-shrink: 0; }
    .hbtn { background: rgba(255,255,255,.18); color: #fff; border: 1px solid rgba(255,255,255,.3); border-radius: 10px; padding: 6px 10px; font-size: 0.76rem; font-weight: 600; cursor: pointer; text-decoration: none; white-space: nowrap; }
    .hbtn:hover { background: rgba(255,255,255,.28); }
    .chat { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; background: #f8fafc; }
    .msg { max-width: 86%; padding: 11px 14px; border-radius: 16px; font-size: 0.93rem; line-height: 1.55; white-space: pre-wrap; word-wrap: break-word; }
    .msg.bot { align-self: flex-start; background: #fff; color: #0f172a; border: 1px solid #e2e8f0; border-bottom-left-radius: 4px; box-shadow: 0 2px 6px rgba(15,23,42,.04); }
    .msg.user { align-self: flex-end; background: var(--accent); color: #fff; border-bottom-right-radius: 4px; }
    .chips { display: flex; flex-wrap: wrap; gap: 7px; padding: 2px 0 4px; }
    .chip { background: #fff; color: var(--accent); border: 1px solid color-mix(in srgb, var(--accent) 40%, #cbd5e1); border-radius: 999px; padding: 7px 12px; font-size: 0.82rem; font-weight: 500; cursor: pointer; text-align: left; }
    .chip:hover { background: color-mix(in srgb, var(--accent) 8%, #fff); }
    .typing { font-size: 0.83rem; color: #64748b; padding: 4px 10px; font-style: italic; }
    .bar { padding: 10px 12px; background: #fff; border-top: 1px solid #e2e8f0; display: flex; gap: 8px; align-items: flex-end; flex-shrink: 0; }
    .bar textarea { flex: 1; resize: none; border: 1.5px solid #cbd5e1; border-radius: 14px; padding: 10px 13px; font-family: inherit; font-size: 0.94rem; max-height: 110px; outline: none; line-height: 1.4; }
    .bar textarea:focus { border-color: var(--accent); }
    .send { background: var(--accent); color: #fff; border: 0; border-radius: 14px; padding: 11px 16px; font-weight: 700; font-size: 0.9rem; cursor: pointer; flex-shrink: 0; }
    .send:disabled { opacity: .55; cursor: not-allowed; }
    .modal-bg { position: fixed; inset: 0; background: rgba(15,23,42,.5); display: none; align-items: center; justify-content: center; padding: 16px; z-index: 50; }
    .modal-bg.open { display: flex; }
    .modal { background: #fff; width: 100%; max-width: 390px; border-radius: 18px; padding: 22px 20px; box-shadow: 0 20px 45px rgba(15,23,42,.2); }
    .modal h2 { font-size: 1.05rem; margin-bottom: 6px; }
    .modal p { font-size: 0.84rem; color: #64748b; margin-bottom: 14px; }
    .modal input, .modal textarea { width: 100%; padding: 10px 12px; border: 1.5px solid #cbd5e1; border-radius: 10px; font-family: inherit; font-size: 0.9rem; margin-bottom: 10px; outline: none; }
    .modal-btns { display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px; }
    .btn-sec { background: #e2e8f0; color: #334155; border: 0; border-radius: 10px; padding: 9px 14px; font-weight: 600; cursor: pointer; }
    .btn-pri { background: var(--accent); color: #fff; border: 0; border-radius: 10px; padding: 9px 16px; font-weight: 600; cursor: pointer; }
    .lead-st { font-size: 0.83rem; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="shell">
    <div class="hdr">
      <div class="hdr-left">
        <div class="avatar">🤖</div>
        <div style="min-width:0;">
          <div class="title">${brand}</div>
          <div class="sub"><span class="dot"></span> CS AI Online 24 Jam</div>
        </div>
      </div>
      <div class="hdr-actions">
        ${Number(tenant.lead_capture) === 1 ? `<button type="button" class="hbtn" id="openLeadBtn">📩 Minta Dihubungi</button>` : ""}
        ${tenant.client_wa ? `<a class="hbtn" href="https://wa.me/${escapeHtml(tenant.client_wa)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ""}
      </div>
    </div>

    <div class="chat" id="chatBox"></div>

    <form class="bar" id="chatForm">
      <textarea id="msgInput" rows="1" placeholder="Ketik pertanyaan Anda di sini..." maxlength="800"></textarea>
      <button type="submit" class="send" id="sendBtn">Kirim</button>
    </form>
  </div>

  <div class="modal-bg" id="leadModal">
    <div class="modal">
      <h2>📩 Minta Dihubungi Admin</h2>
      <p>Tinggalkan nama dan nomor WhatsApp Anda agar tim ${brand} dapat menghubungi Anda segera.</p>
      <form id="leadForm">
        <input id="leadName" type="text" placeholder="Nama lengkap Anda" maxlength="80" required />
        <input id="leadPhone" type="tel" placeholder="Nomor WhatsApp (mis. 0812xxxx)" maxlength="25" required />
        <textarea id="leadNote" rows="2" placeholder="Keperluan / pertanyaan singkat (opsional)" maxlength="300"></textarea>
        <div class="modal-btns">
          <button type="button" class="btn-sec" id="closeLeadBtn">Tutup</button>
          <button type="submit" class="btn-pri" id="submitLeadBtn">Kirim Kontak</button>
        </div>
        <div class="lead-st" id="leadStatus"></div>
      </form>
    </div>
  </div>

  <script>
    const CFG = ${bootData};
    const chatBox = document.getElementById("chatBox");
    const msgInput = document.getElementById("msgInput");
    const sendBtn = document.getElementById("sendBtn");
    const chatForm = document.getElementById("chatForm");
    const history = [];
    let busy = false;

    function addBubble(role, text) {
      const div = document.createElement("div");
      div.className = "msg " + role;
      div.textContent = text;
      chatBox.appendChild(div);
      chatBox.scrollTop = chatBox.scrollHeight;
      return div;
    }

    addBubble("bot", CFG.welcomeMsg);

    if (CFG.quickPrompts && CFG.quickPrompts.length > 0) {
      const wrap = document.createElement("div");
      wrap.className = "chips";
      CFG.quickPrompts.forEach(q => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.textContent = q;
        b.addEventListener("click", () => {
          wrap.remove();
          sendQuestion(q);
        });
        wrap.appendChild(b);
      });
      chatBox.appendChild(wrap);
    }

    async function sendQuestion(text) {
      const q = String(text || "").trim();
      if (!q || busy) return;
      busy = true;
      sendBtn.disabled = true;
      addBubble("user", q);
      msgInput.value = "";

      const tip = document.createElement("div");
      tip.className = "typing";
      tip.textContent = "Asisten AI sedang menyiapkan jawaban...";
      chatBox.appendChild(tip);
      chatBox.scrollTop = chatBox.scrollHeight;

      try {
        const res = await fetch("/api/cs/" + encodeURIComponent(CFG.slug) + "/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: q, history: history.slice(-6) })
        });
        const data = await res.json();
        tip.remove();
        if (res.ok && data.ok) {
          addBubble("bot", data.reply);
          history.push({ role: "user", text: q }, { role: "model", text: data.reply });
        } else {
          addBubble("bot", "⚠️ " + (data.error || "Terjadi kendala sementara. Silakan coba lagi."));
        }
      } catch {
        tip.remove();
        addBubble("bot", "⚠️ Koneksi terputus. Silakan periksa internet Anda dan coba kirim ulang.");
      } finally {
        busy = false;
        sendBtn.disabled = false;
        msgInput.focus();
      }
    }

    chatForm.addEventListener("submit", (e) => {
      e.preventDefault();
      sendQuestion(msgInput.value);
    });
    msgInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendQuestion(msgInput.value);
      }
    });

    const openLeadBtn = document.getElementById("openLeadBtn");
    const leadModal = document.getElementById("leadModal");
    const closeLeadBtn = document.getElementById("closeLeadBtn");
    const leadForm = document.getElementById("leadForm");
    const leadStatus = document.getElementById("leadStatus");

    if (openLeadBtn) {
      openLeadBtn.addEventListener("click", () => {
        leadStatus.textContent = "";
        leadModal.classList.add("open");
      });
    }
    if (closeLeadBtn) {
      closeLeadBtn.addEventListener("click", () => leadModal.classList.remove("open"));
    }
    if (leadForm) {
      leadForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        leadStatus.style.color = "#475569";
        leadStatus.textContent = "Mengirim kontak...";
        try {
          const r = await fetch("/api/cs/" + encodeURIComponent(CFG.slug) + "/lead", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: document.getElementById("leadName").value.trim(),
              phone: document.getElementById("leadPhone").value.trim(),
              note: document.getElementById("leadNote").value.trim()
            })
          });
          const j = await r.json();
          if (r.ok && j.ok) {
            leadStatus.style.color = "#15803d";
            leadStatus.textContent = "✅ Terima kasih! Kontak Anda sudah diteruskan ke admin.";
            leadForm.reset();
            setTimeout(() => leadModal.classList.remove("open"), 1600);
          } else {
            leadStatus.style.color = "#dc2626";
            leadStatus.textContent = j.error || "Gagal mengirim kontak.";
          }
        } catch {
          leadStatus.style.color = "#dc2626";
          leadStatus.textContent = "Koneksi gagal. Coba lagi.";
        }
      });
    }
  </script>
</body>
</html>`;
}

function renderCsQrPosterHtml(tenant, workerOrigin) {
  const brand = escapeHtml(tenant.brand_name);
  const color = sanitizeHexColor(tenant.accent_color);
  const chatUrl = `${workerOrigin}/cs/${encodeURIComponent(tenant.slug)}`;
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=360x360&margin=12&data=${encodeURIComponent(chatUrl)}`;

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Poster QR CS AI — ${brand}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background: #e2e8f0; min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 20px; }
    .poster { background: #fff; width: 100%; max-width: 460px; border-radius: 26px; overflow: hidden; box-shadow: 0 20px 50px rgba(15,23,42,.15); text-align: center; }
    .top { background: ${color}; color: #fff; padding: 28px 22px; }
    .badge { display: inline-block; background: rgba(255,255,255,.2); padding: 5px 14px; border-radius: 999px; font-size: 0.78rem; font-weight: 700; letter-spacing: .5px; margin-bottom: 10px; }
    .top h1 { font-size: 1.5rem; margin-bottom: 6px; }
    .top p { font-size: 0.92rem; opacity: .94; }
    .body { padding: 28px 24px 30px; }
    .qr-wrap { display: inline-block; padding: 14px; border-radius: 20px; border: 2px dashed ${color}; background: #fff; margin-bottom: 16px; }
    .qr-wrap img { width: 250px; height: 250px; display: block; }
    .cta { font-size: 1.05rem; font-weight: 700; color: #0f172a; margin-bottom: 6px; }
    .hint { font-size: 0.88rem; color: #475569; line-height: 1.5; margin-bottom: 14px; }
    .url { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.78rem; background: #f1f5f9; color: #334155; padding: 8px 12px; border-radius: 10px; word-break: break-all; }
    .print-bar { margin-top: 18px; display: flex; gap: 10px; }
    .btn { background: ${color}; color: #fff; border: 0; border-radius: 12px; padding: 11px 20px; font-weight: 700; cursor: pointer; font-size: 0.92rem; text-decoration: none; }
    .btn.sec { background: #334155; }
    @media print { body { background: #fff; padding: 0; } .poster { box-shadow: none; border: 1px solid #cbd5e1; } .print-bar { display: none; } }
  </style>
</head>
<body>
  <div class="poster">
    <div class="top">
      <div class="badge">🤖 LAYANAN INFORMASI 24 JAM</div>
      <h1>${brand}</h1>
      <p>Scan QR Code untuk langsung tanya jawab dengan Asisten AI Resmi</p>
    </div>
    <div class="body">
      <div class="qr-wrap">
        <img src="${qrUrl}" alt="QR Code ${brand}" />
      </div>
      <div class="cta">Arahkan Kamera HP ke QR di Atas</div>
      <div class="hint">Tanyakan prosedur, syarat, daftar harga, jadwal, atau informasi lainnya — dijawab instan & akurat 24/7 tanpa antre!</div>
      <div class="url">${escapeHtml(chatUrl)}</div>
    </div>
  </div>
  <div class="print-bar">
    <button class="btn" onclick="window.print()">🖨️ Cetak Poster / Simpan PDF</button>
    <a class="btn sec" href="${escapeHtml(chatUrl)}">💬 Buka Chat</a>
  </div>
</body>
</html>`;
}

function renderCsWidgetJs(tenant, workerOrigin) {
  const color = sanitizeHexColor(tenant.accent_color);
  const iframeUrl = `${workerOrigin}/cs/${encodeURIComponent(tenant.slug)}?embed=1`;
  const brandJson = safeJsonForScript(tenant.brand_name);
  const iframeUrlJson = safeJsonForScript(iframeUrl);
  const colorJson = safeJsonForScript(color);

  return `(function(){
  if (window.__csAiWidgetLoaded_${tenant.id}) return;
  window.__csAiWidgetLoaded_${tenant.id} = true;
  var accent = ${colorJson};
  var title = ${brandJson};
  var iframeSrc = ${iframeUrlJson};

  var btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("aria-label", "Buka Chat CS AI " + title);
  btn.textContent = "💬 Tanya " + title.slice(0, 18);
  Object.assign(btn.style, {
    position: "fixed", right: "18px", bottom: "18px", zIndex: "2147483000",
    background: accent, color: "#fff", border: "0", borderRadius: "999px",
    padding: "12px 18px", fontFamily: "system-ui,-apple-system,sans-serif",
    fontSize: "14px", fontWeight: "700", cursor: "pointer",
    boxShadow: "0 10px 26px rgba(15,23,42,.25)"
  });

  var box = document.createElement("div");
  Object.assign(box.style, {
    position: "fixed", right: "18px", bottom: "76px", zIndex: "2147483001",
    width: "min(380px, calc(100vw - 24px))", height: "min(560px, calc(100vh - 104px))",
    borderRadius: "18px", overflow: "hidden", display: "none",
    boxShadow: "0 20px 50px rgba(15,23,42,.28)", border: "1px solid #cbd5e1", background: "#fff"
  });

  var iframe = document.createElement("iframe");
  iframe.title = "CS AI " + title;
  iframe.style.width = "100%";
  iframe.style.height = "100%";
  iframe.style.border = "0";
  box.appendChild(iframe);

  var open = false;
  btn.addEventListener("click", function(){
    open = !open;
    if (open && !iframe.src) iframe.src = iframeSrc;
    box.style.display = open ? "block" : "none";
    btn.textContent = open ? "✕ Tutup Chat" : ("💬 Tanya " + title.slice(0, 18));
  });

  document.body.appendChild(box);
  document.body.appendChild(btn);
})();`;
}

/* ============================================================================
 * HTTP ROUTE HANDLERS (GET /cs/* & POST /api/cs/*)
 * ========================================================================== */

export async function handleCsSaasPageRoute(request, env, pathname, workerOrigin) {
  if (!pathname.startsWith("/cs/")) return null;
  const parts = pathname.slice(4).split("/").filter(Boolean);
  if (parts.length === 0) return null;

  const slug = decodeURIComponent(parts[0]).toLowerCase();
  const sub = parts[1] || "";
  const tenant = await getCsTenantBySlug(env, slug);
  if (!tenant) {
    return new Response("Layanan CS AI tidak ditemukan.", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }

  if (sub === "widget.js") {
    return new Response(renderCsWidgetJs(tenant, workerOrigin), {
      status: 200,
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "public, max-age=300",
        ...csCorsHeaders()
      }
    });
  }

  if (sub === "qr") {
    return new Response(renderCsQrPosterHtml(tenant, workerOrigin), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store"
      }
    });
  }

  if (sub !== "") return null;

  const status = getTenantSubscriptionStatus(tenant);
  if (!status.isLive) {
    return new Response(renderCsSuspendedHtml(tenant, status), {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
    });
  }

  if (tenant.pin_code && !(await isRequestPinAuthorized(request, env, tenant))) {
    return new Response(renderCsPinGateHtml(tenant), {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
    });
  }

  const url = new URL(request.url);
  const isEmbed = url.searchParams.get("embed") === "1";
  return new Response(renderCsPublicChatHtml(tenant, isEmbed), {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

export async function handleCsSaasApiRoute(request, env, pathname, deps = {}) {
  if (!pathname.startsWith("/api/cs/")) return null;
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: csCorsHeaders() });
  }
  if (request.method !== "POST") {
    return csCorsJson({ ok: false, error: "Method not allowed" }, 405);
  }

  const parts = pathname.slice(8).split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const slug = decodeURIComponent(parts[0]).toLowerCase();
  const action = parts[1];

  const tenant = await getCsTenantBySlug(env, slug);
  if (!tenant) return csCorsJson({ ok: false, error: "Layanan CS AI tidak ditemukan." }, 404);

  let body = {};
  try {
    body = await request.json();
  } catch {
    return csCorsJson({ ok: false, error: "Format JSON tidak valid." }, 400);
  }

  // 1. Verifikasi PIN akses (jika diaktifkan)
  if (action === "auth") {
    if (!tenant.pin_code) return csCorsJson({ ok: true });
    const pin = String(body.pin || "").trim();
    if (!timingSafeEqualStr(pin, tenant.pin_code)) {
      return csCorsJson({ ok: false, error: "PIN salah. Silakan coba lagi." }, 401);
    }
    const sig = await signCsPinCookie(env, tenant);
    return csCorsJson({ ok: true }, 200, {
      "Set-Cookie": `cs_pin_${tenant.id}=${encodeURIComponent(sig)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`
    });
  }

  // Cek otorisasi PIN untuk chat & lead
  if (tenant.pin_code && !(await isRequestPinAuthorized(request, env, tenant))) {
    return csCorsJson({ ok: false, error: "Akses memerlukan PIN terlebih dahulu." }, 401);
  }

  // 2. Chat CS AI grounded dari Ruang Materi klien
  if (action === "chat") {
    try {
      const res = await answerFromCsTenant(env, tenant, body.message, body.history || []);
      if (!res.ok) {
        const httpStatus = res.code === "RATE_LIMIT" ? 429 : res.code === "EMPTY" ? 400 : 403;
        return csCorsJson({ ok: false, error: res.error, code: res.code }, httpStatus);
      }
      return csCorsJson({
        ok: true,
        reply: res.reply,
        wasAnswered: res.wasAnswered,
        remainingToday: res.remainingToday
      });
    } catch (err) {
      console.error("CS AI chat error:", err);
      return csCorsJson({ ok: false, error: "Maaf, sistem AI sedang sibuk. Silakan coba beberapa saat lagi." }, 500);
    }
  }

  // 3. Lead Capture -> Simpan D1 + Teruskan ke WhatsApp Klien & Telegram Admin!
  if (action === "lead") {
    const status = getTenantSubscriptionStatus(tenant);
    if (!status.isLive) {
      return csCorsJson({ ok: false, error: "Layanan CS AI sedang tidak aktif." }, 403);
    }
    const name = String(body.name || "").trim().slice(0, 80);
    const phone = String(body.phone || "").trim().slice(0, 30);
    const note = String(body.note || "").trim().slice(0, 300);
    if (!name || !phone) {
      return csCorsJson({ ok: false, error: "Nama dan nomor WhatsApp wajib diisi." }, 400);
    }

    await env.DB.prepare(`
      INSERT INTO cs_ai_leads (tenant_id, visitor_name, visitor_phone, visitor_note, created_at_ms)
      VALUES (?, ?, ?, ?, ?)
    `).bind(tenant.id, name, phone, note, Date.now()).run();

    await env.DB.prepare("UPDATE cs_ai_tenants SET total_leads = total_leads + 1 WHERE id=?").bind(tenant.id).run();

    const waDigits = normalizeIndoPhone(phone);
    const alertText =
      `📩 *PROSPEK BARU DARI CS AI: ${escapeMd(tenant.brand_name)}*\n\n` +
      `👤 Nama: *${escapeMd(name)}*\n` +
      `📱 WhatsApp: \`${escapeMd(phone)}\`${waDigits ? ` (https://wa.me/${waDigits})` : ""}\n` +
      (note ? `📝 Keperluan: ${escapeMd(note)}\n` : "") +
      `\n_Segera hubungi pelanggan tersebut agar peluang transaksi maksimal!_`;

    if (typeof deps.notifyAdminFn === "function") {
      await deps.notifyAdminFn(alertText, { parse_mode: "Markdown" }).catch(() => {});
    }
    if (tenant.client_wa && typeof deps.sendWaFn === "function") {
      const waPlain =
        `📩 PROSPEK BARU CS AI (${tenant.brand_name})\n\n` +
        `Nama: ${name}\n` +
        `WhatsApp: ${phone}\n` +
        (note ? `Keperluan: ${note}\n` : "") +
        `\nBalas segera via WhatsApp: ${waDigits ? `https://wa.me/${waDigits}` : phone}`;
      await deps.sendWaFn(tenant.client_wa, waPlain).catch(() => {});
    }

    return csCorsJson({ ok: true });
  }

  return null;
}

/* ============================================================================
 * CRON PENAGIHAN & PERPANJANGAN OTOMATIS (WIB, ANTI-DUPLIKAT)
 * ========================================================================== */

export async function runCsSaasCron(env, deps = {}) {
  const nowMs = deps.nowMs || Date.now();
  const { ymd: todayYmd, hour } = getWibNowParts(nowMs);
  if (!deps.force && hour < 8) {
    return { checked: 0, alertsSent: 0 };
  }

  const tenants = await listCsTenants(env);
  let alertsSent = 0;

  for (const t of tenants) {
    if (Number(t.is_active) !== 1) continue;
    const daysLeft = diffDaysYmd(todayYmd, t.expires_at);

    let stage = "";
    let heading = "";
    let clientNotice = "";
    if (daysLeft === 7) {
      stage = "H7";
      heading = "🟡 Pengingat H-7 Masa Aktif CS AI";
      clientNotice = `Halo ${t.client_name || t.brand_name}, layanan CS AI "${t.brand_name}" akan berakhir dalam 7 hari (${formatIndoYmd(t.expires_at)}). Biaya perpanjangan: ${formatRupiah(t.monthly_price)}/bulan. Silakan hubungi kami untuk perpanjangan tanpa jeda.`;
    } else if (daysLeft === 3) {
      stage = "H3";
      heading = "🟠 Pengingat H-3 Masa Aktif CS AI";
      clientNotice = `Halo ${t.client_name || t.brand_name}, masa aktif CS AI "${t.brand_name}" tinggal 3 hari lagi (${formatIndoYmd(t.expires_at)}). Tagihan perpanjangan: ${formatRupiah(t.monthly_price)}.`;
    } else if (daysLeft === 1) {
      stage = "H1";
      heading = "🟠 Besok Habis! Masa Aktif CS AI (H-1)";
      clientNotice = `Halo ${t.client_name || t.brand_name}, layanan CS AI "${t.brand_name}" berakhir BESOK (${formatIndoYmd(t.expires_at)}). Segera perpanjang (${formatRupiah(t.monthly_price)}) agar layanan chat 24 jam tidak berhenti.`;
    } else if (daysLeft === 0) {
      stage = "H0";
      heading = "🔴 HARI INI Masa Aktif CS AI Berakhir";
      clientNotice = `Halo ${t.client_name || t.brand_name}, hari ini (${formatIndoYmd(t.expires_at)}) adalah hari terakhir layanan CS AI "${t.brand_name}". Hubungi admin kami untuk perpanjangan (${formatRupiah(t.monthly_price)}).`;
    } else if (daysLeft === -1) {
      stage = "EXP";
      heading = "⛔ Masa Aktif CS AI Berakhir (Otomatis Dijeda)";
      clientNotice = `Halo ${t.client_name || t.brand_name}, masa aktif CS AI "${t.brand_name}" telah berakhir pada ${formatIndoYmd(t.expires_at)} dan layanan otomatis dijeda sementara. Hubungi kami kapan saja untuk mengaktifkan kembali.`;
    }

    if (!stage) continue;
    const stageKey = `${todayYmd}:${stage}`;
    if (t.last_alert_stage === stageKey) continue;

    await updateCsTenant(env, t.id, { last_alert_stage: stageKey });
    alertsSent++;

    if (typeof deps.notifyAdminFn === "function") {
      const adminMsg =
        `${heading}\n\n` +
        `🤖 Brand: *${escapeMd(t.brand_name)}*\n` +
        (t.client_name ? `👤 Klien: *${escapeMd(t.client_name)}*\n` : "") +
        (t.client_wa ? `📱 WA Klien: \`${t.client_wa}\`\n` : "") +
        `💰 Tagihan: *${escapeMd(formatRupiah(t.monthly_price))}* _(${escapeMd(t.plan_name)})_\n` +
        `📅 Jatuh Tempo: *${escapeMd(formatIndoYmd(t.expires_at))}*\n` +
        `📊 Statistik: ${t.total_chats} chat • ${t.total_leads} prospek`;
      await deps.notifyAdminFn(adminMsg, {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[
            { text: "💳 Perpanjang +30 Hr", callback_data: `cs_ren30_${t.id}` },
            { text: "📋 Detail Klien", callback_data: `cs_view_${t.id}` }
          ]]
        }
      }).catch(() => {});
    }

    if (t.client_wa && typeof deps.sendWaFn === "function") {
      await deps.sendWaFn(t.client_wa, clientNotice).catch(() => {});
    }
  }

  return { checked: tenants.length, alertsSent };
}

/* ============================================================================
 * TELEGRAM ADMIN SAAS DASHBOARD & INTERACTIVE FLOWS
 * ========================================================================== */

export async function sendAdminCsMenu(env, chatId, page = 0, workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev") {
  const tenants = await listCsTenants(env);
  let activeCount = 0;
  let expiringSoon = 0;
  let mrr = 0;
  let totalChats = 0;
  let totalLeads = 0;

  for (const t of tenants) {
    const st = getTenantSubscriptionStatus(t);
    totalChats += Number(t.total_chats || 0);
    totalLeads += Number(t.total_leads || 0);
    if (st.isLive) {
      activeCount++;
      mrr += Number(t.monthly_price || 0);
      if (st.daysLeft <= 7) expiringSoon++;
    }
  }

  const totalPages = Math.max(1, Math.ceil(tenants.length / TENANTS_PER_PAGE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = tenants.slice(safePage * TENANTS_PER_PAGE, (safePage + 1) * TENANTS_PER_PAGE);

  let msg = "🤖 *SEWA CS AI PINTAR (SaaS UMKM/Sekolah/Klinik)*\n";
  msg += "_Ubah Ruang Materi AI menjadi layanan CS Web, QR Poster & Widget Website berlangganan bulanan!_\n\n";
  msg += `💰 *Estimasi Omzet (MRR):* *${escapeMd(formatRupiah(mrr))}/bln*\n`;
  msg += `🟢 Aktif: *${activeCount}* • 🟡 H-7: *${expiringSoon}* • 📦 Total Klien: *${tenants.length}*\n`;
  msg += `💬 Total Chat: *${totalChats}* • 📩 Total Prospek: *${totalLeads}*\n\n`;

  if (tenants.length === 0) {
    msg += "Belum ada klien CS AI.\n";
    msg += "Klik *➕ Tambah Klien CS AI* atau ketik:\n";
    msg += "`/cs buat Klinik Sehat | dr. Andi | 08123456789 | 150000 | 30`";
  } else {
    msg += `*Daftar Klien (Hal. ${safePage + 1}/${totalPages}):*\n`;
    for (const t of slice) {
      const st = getTenantSubscriptionStatus(t);
      msg += `• *${escapeMd(t.brand_name)}* — ${st.badge}\n`;
      msg += `  💰 ${escapeMd(formatRupiah(t.monthly_price))}/bln • 💬 ${t.total_chats} chat • \`/cs/${escapeMd(t.slug)}\`\n`;
    }
  }

  const keyboard = [
    [
      { text: "➕ Tambah Klien CS AI", callback_data: "cs_new" },
      { text: "📥 Export CSV Omzet", callback_data: "cs_csv" }
    ]
  ];

  for (const t of slice) {
    const st = getTenantSubscriptionStatus(t);
    const dot = st.isPaused ? "⏸️" : st.isExpired ? "🔴" : st.daysLeft <= 7 ? "🟡" : "🟢";
    keyboard.push([{
      text: `${dot} ${truncateText(t.brand_name, 26)} (${formatRupiah(t.monthly_price)})`,
      callback_data: `cs_view_${t.id}`
    }]);
  }

  if (totalPages > 1) {
    const navRow = [];
    if (safePage > 0) navRow.push({ text: "⬅️ Sebelumnya", callback_data: `cs_pg_${safePage - 1}` });
    if (safePage + 1 < totalPages) navRow.push({ text: "Berikutnya ➡️", callback_data: `cs_pg_${safePage + 1}` });
    if (navRow.length) keyboard.push(navRow);
  }

  keyboard.push([
    { text: "📚 Buka Ruang Materi AI", callback_data: "menu_admin_notebooks" },
    { text: "🔙 Panel Admin", callback_data: "menu_admin" }
  ]);

  await sendText(env, chatId, msg, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function sendCsTenantDetailMenu(env, chatId, tenantId, workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev") {
  const t = await getCsTenantById(env, tenantId);
  if (!t) {
    await sendText(env, chatId, "⚠️ Klien CS AI tidak ditemukan.", {
      reply_markup: { inline_keyboard: [[{ text: "🤖 Daftar Klien CS AI", callback_data: "menu_admin_cs" }]] }
    });
    return;
  }

  const st = getTenantSubscriptionStatus(t);
  const nb = await getNotebookById(env, t.notebook_id);
  const todayChats = await getTenantTodayChatCount(env, t.id, st.todayYmd);
  const chatUrl = `${workerOrigin}/cs/${t.slug}`;
  const qrUrl = `${workerOrigin}/cs/${t.slug}/qr`;

  let msg = `🤖 *DETAIL KLIEN CS AI: ${escapeMd(t.brand_name)}*\n`;
  msg += `Status: *${escapeMd(st.badge)}*\n`;
  msg += `📅 Masa Aktif s.d.: *${escapeMd(formatIndoYmd(t.expires_at))}*\n`;
  msg += `💰 Tarif Paket: *${escapeMd(formatRupiah(t.monthly_price))}* _(${escapeMd(t.plan_name)})_\n`;
  if (t.client_name) msg += `👤 PIC Klien: *${escapeMd(t.client_name)}*\n`;
  if (t.client_wa) msg += `📱 WA Klien: \`${t.client_wa}\`\n`;
  if (t.pin_code) msg += `🔐 PIN Akses: \`${escapeMd(t.pin_code)}\`\n`;
  msg += `📚 Basis Materi: *${escapeMd(nb?.title || "Ruang Terhapus")}* (${nb?.source_count || 0} sumber)\n`;
  msg += `📊 Pemakaian: *${todayChats}/${t.daily_limit}* chat hari ini • Total *${t.total_chats}* chat • *${t.total_leads}* prospek\n\n`;
  msg += `🧑‍💼 *Portal Klien (isi materi & scan WA):*\n${workerOrigin}/portal/${t.slug}\n🔑 Kunci Login: \`${t.portal_key || "-"}\`${t.wa_phone ? `\n📲 WA CS AI: \`+${t.wa_phone}\`` : "\n📲 WA CS AI: _belum dihubungkan_"}\n\n`;
  msg += `🌐 *Link Chat Publik:*\n${chatUrl}\n`;
  msg += `🖨️ *Poster QR Siap Cetak:*\n${qrUrl}`;

  if ((nb?.source_count || 0) === 0) {
    msg += "\n\n⚠️ _Basis materi klien masih kosong! Klik_ *📚 Isi Materi Klien* _untuk mengunggah PDF/Word/Foto/Link klien._";
  }

  const toggleBtn = Number(t.is_active) === 1
    ? { text: "⏸️ Jeda", callback_data: `cs_tog_${t.id}` }
    : { text: "▶️ Aktifkan", callback_data: `cs_tog_${t.id}` };

  const keyboard = [
    [
      { text: "💳 +30 Hari", callback_data: `cs_ren30_${t.id}` },
      { text: "📅 +90 Hari", callback_data: `cs_ren90_${t.id}` },
      toggleBtn
    ],
    [
      { text: "📄 Kartu Serah Terima", callback_data: `cs_hand_${t.id}` },
      { text: "🧩 Kode Widget Web", callback_data: `cs_wid_${t.id}` }
    ],
    [
      { text: "📚 Isi Materi Klien", callback_data: `nb_view_${t.notebook_id}` },
      { text: "📊 Log & Prospek", callback_data: `cs_log_${t.id}` }
    ],
    [
      { text: "🎨 Warna Tema", callback_data: `cs_col_${t.id}` },
      { text: "✏️ Edit Info/WA/PIN", callback_data: `cs_edit_${t.id}` }
    ],
    [
      { text: "🗑️ Hapus Klien", callback_data: `cs_delc_${t.id}` },
      { text: "🔙 Daftar Klien", callback_data: "menu_admin_cs" }
    ]
  ];

  await sendText(env, chatId, msg, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function handleCsSaasCallback(env, query, chatId, admin, workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev") {
  const data = String(query?.data || "");
  if (data !== "menu_admin_cs" && !data.startsWith("cs_")) {
    return false;
  }

  if (!admin) {
    await answerCallback(env, query.id, "Khusus administrator!", true);
    return true;
  }

  const userId = String(query.from?.id || chatId);

  if (data === "menu_admin_cs") {
    await deleteSetting(env, `admin_state_${userId}`);
    await answerCallback(env, query.id, "Membuka Sewa CS AI Klien...");
    await sendAdminCsMenu(env, chatId, 0, workerOrigin);
    return true;
  }

  if (data.startsWith("cs_pg_")) {
    const page = parseInt(data.slice("cs_pg_".length), 10) || 0;
    await answerCallback(env, query.id, `Halaman ${page + 1}`);
    await sendAdminCsMenu(env, chatId, page, workerOrigin);
    return true;
  }

  if (data === "cs_new") {
    const notebooks = await listNotebooks(env);
    await answerCallback(env, query.id, "Pilih sumber materi klien");
    const keyboard = [
      [{ text: "✨ Buat Klien + Ruang Materi Baru", callback_data: "cs_picknb_new" }]
    ];
    for (const nb of notebooks.slice(0, 8)) {
      keyboard.push([{
        text: `📚 Pakai: ${truncateText(nb.title, 26)} (${nb.source_count} doc)`,
        callback_data: `cs_picknb_${nb.id}`
      }]);
    }
    keyboard.push([{ text: "❌ Batal", callback_data: "menu_admin_cs" }]);

    await sendText(env, chatId,
      "➕ *TAMBAH KLIEN SEWA CS AI BARU*\n\n" +
      "Pilih *Ruang Materi AI* yang akan dijadikan otak CS AI klien, atau buat ruang baru sekalian:",
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: keyboard }
      }
    );
    return true;
  }

  if (data.startsWith("cs_fromnb_")) {
    const nbId = data.slice("cs_fromnb_".length);
    const existing = await getCsTenantByNotebookId(env, nbId);
    if (existing) {
      await answerCallback(env, query.id, "Membuka CS AI klien...");
      await sendCsTenantDetailMenu(env, chatId, existing.id, workerOrigin);
      return true;
    }
    const nb = await getNotebookById(env, nbId);
    if (!nb) {
      await answerCallback(env, query.id, "Ruang Materi tidak ditemukan", true);
      return true;
    }
    await setSetting(env, `admin_state_${userId}`, `awaiting_cs_new_${nbId}`);
    await answerCallback(env, query.id, "Isi data klien CS AI");
    await sendText(env, chatId,
      `🤖 *PUBLIKASIKAN RUANG "${escapeMd(nb.title)}" JADI CS AI KLIEN*\n\n` +
      "Kirim data klien dengan format (cukup ketik nama brand saja juga bisa!):\n" +
      "`Nama Brand | Nama Klien | No WA | Harga/Bln | Durasi Hari`\n\n" +
      "Contoh:\n" +
      `\`${escapeMd(nb.title)} | Admin TU | 08123456789 | 150000 | 30\`\n\n` +
      "_Ketik_ `/cancel` _untuk membatalkan._",
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "❌ Batal", callback_data: `nb_view_${nbId}` }]] }
      }
    );
    return true;
  }

  if (data.startsWith("cs_picknb_")) {
    const nbKey = data.slice("cs_picknb_".length);
    await setSetting(env, `admin_state_${userId}`, `awaiting_cs_new_${nbKey}`);
    await answerCallback(env, query.id, "Masukkan data klien");
    await sendText(env, chatId,
      "🤖 *DATA KLIEN CS AI BARU*\n\n" +
      "Ketik format berikut dalam 1 baris:\n" +
      "`Nama Brand | Nama Klien | No WA | Harga/Bln | Durasi Hari`\n\n" +
      "Contoh:\n" +
      "• `Klinik Sehat Bandung | dr. Andi | 08123456789 | 150000 | 30`\n" +
      "• `SMPN 1 Layanan TU | Pak Budi | 08571234567 | 100000 | 90`\n" +
      "• `Percetakan Maju` _(otomatis Rp 100.000 / 30 hari)_\n\n" +
      "_Ketik_ `/cancel` _untuk membatalkan._",
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "❌ Batal", callback_data: "menu_admin_cs" }]] }
      }
    );
    return true;
  }

  if (data.startsWith("cs_view_")) {
    const id = data.slice("cs_view_".length);
    await deleteSetting(env, `admin_state_${userId}`);
    await answerCallback(env, query.id, "Membuka detail klien...");
    await sendCsTenantDetailMenu(env, chatId, id, workerOrigin);
    return true;
  }

  if (data.startsWith("cs_ren30_") || data.startsWith("cs_ren90_")) {
    const days = data.startsWith("cs_ren90_") ? 90 : 30;
    const id = data.replace(/^cs_ren(30|90)_/, "");
    try {
      const updated = await renewCsTenant(env, id, days);
      await answerCallback(env, query.id, `Diperpanjang +${days} hari!`);
      await sendText(env, chatId,
        `✅ Langganan *${escapeMd(updated.brand_name)}* berhasil diperpanjang *+${days} hari*!\n` +
        `📅 Masa aktif baru s.d.: *${escapeMd(formatIndoYmd(updated.expires_at))}*`,
        { parse_mode: "Markdown" }
      );
      await sendCsTenantDetailMenu(env, chatId, id, workerOrigin);
    } catch (err) {
      await answerCallback(env, query.id, err?.message || "Gagal memperpanjang", true);
    }
    return true;
  }

  if (data.startsWith("cs_tog_")) {
    const id = data.slice("cs_tog_".length);
    const t = await getCsTenantById(env, id);
    if (!t) {
      await answerCallback(env, query.id, "Klien tidak ditemukan", true);
      return true;
    }
    const nextActive = Number(t.is_active) === 1 ? 0 : 1;
    await updateCsTenant(env, id, { is_active: nextActive });
    await answerCallback(env, query.id, nextActive ? "CS AI diaktifkan!" : "CS AI dijeda!");
    await sendCsTenantDetailMenu(env, chatId, id, workerOrigin);
    return true;
  }

  if (data.startsWith("cs_hand_")) {
    const id = data.slice("cs_hand_".length);
    const t = await getCsTenantById(env, id);
    if (!t) {
      await answerCallback(env, query.id, "Klien tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Kartu serah terima siap diteruskan!");
    const chatUrl = `${workerOrigin}/cs/${t.slug}`;
    const qrUrl = `${workerOrigin}/cs/${t.slug}/qr`;
    const widgetTag = `<script src="${workerOrigin}/cs/${t.slug}/widget.js" defer></script>`;

    const handover =
      `🎉 LAYANAN CS AI RESMI "${t.brand_name}" SUDAH AKTIF!\n\n` +
      `Halo ${t.client_name || t.brand_name}, berikut akses lengkap Asisten CS AI 24 Jam Anda:\n\n` +
      `🌐 Link Chat Publik (bisa dipasang di Bio IG / WA / Profil):\n${chatUrl}\n\n` +
      `🖨️ Poster QR Siap Cetak (tempel di meja layanan / kasir):\n${qrUrl}\n\n` +
      `🧩 Kode Widget Chat Website (tempel sebelum </body>):\n${widgetTag}\n\n` +
      (t.pin_code ? `🔐 PIN Akses Privat: ${t.pin_code}\n` : "") +
      `📅 Masa Aktif Paket (${t.plan_name}): s.d. ${formatIndoYmd(t.expires_at)}\n` +
      `💰 Biaya Langganan: ${formatRupiah(t.monthly_price)}/bulan\n\n` +
      `Jika ingin menambah/memperbarui PDF brosur, daftar harga, atau FAQ, cukup kirim filenya ke kami — CS AI langsung terupdate dalam hitungan detik!`;

    await sendText(env, chatId, handover, {
      reply_markup: { inline_keyboard: [[{ text: "🔙 Kembali ke Detail Klien", callback_data: `cs_view_${t.id}` }]] }
    });
    return true;
  }

  if (data.startsWith("cs_wid_")) {
    const id = data.slice("cs_wid_".length);
    const t = await getCsTenantById(env, id);
    if (!t) {
      await answerCallback(env, query.id, "Klien tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Kode embed widget siap disalin!");
    const snippet = `<script src="${workerOrigin}/cs/${t.slug}/widget.js" defer></script>`;
    await sendText(env, chatId,
      `🧩 *KODE WIDGET WEBSITE — ${escapeMd(t.brand_name)}*\n\n` +
      "Tempelkan 1 baris kode berikut di website klien (WordPress, Blogger, HTML, atau sebelum tag `</body>`):\n\n" +
      `\`${snippet}\`\n\n` +
      "_Gelembung chat AI otomatis muncul di pojok kanan bawah website klien dengan warna tema brand mereka!_",
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔙 Detail Klien", callback_data: `cs_view_${t.id}` }]] }
      }
    );
    return true;
  }

  if (data.startsWith("cs_log_")) {
    const id = data.slice("cs_log_".length);
    const t = await getCsTenantById(env, id);
    if (!t) {
      await answerCallback(env, query.id, "Klien tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Memuat log & prospek...");
    const { logs, unanswered, leads } = await getTenantRecentLogsAndLeads(env, t.id);

    let msg = `📊 *LOG CHAT & PROSPEK — ${escapeMd(t.brand_name)}*\n\n`;
    msg += `📩 *Prospek Terbaru (${leads.length}):*\n`;
    if (leads.length === 0) {
      msg += "_Belum ada pengunjung yang meninggalkan kontak._\n";
    } else {
      for (const ld of leads) {
        msg += `• *${escapeMd(ld.visitor_name)}* — \`${escapeMd(ld.visitor_phone)}\`${ld.visitor_note ? ` _(${escapeMd(truncateText(ld.visitor_note, 45))})_` : ""}\n`;
      }
    }

    msg += `\n⚠️ *Pertanyaan Belum Ada di Materi (${unanswered.length}):*\n`;
    if (unanswered.length === 0) {
      msg += "_Semua pertanyaan terakhir berhasil dijawab dari materi!_\n";
    } else {
      for (const u of unanswered) {
        msg += `• ${escapeMd(truncateText(u.visitor_question, 75))}\n`;
      }
      msg += "_💡 Tambahkan info di atas ke Ruang Materi klien agar CS makin pintar!_\n";
    }

    msg += `\n💬 *Chat Terakhir (${logs.length}):*\n`;
    if (logs.length === 0) {
      msg += "_Belum ada percakapan._";
    } else {
      for (const lg of logs.slice(0, 5)) {
        const icon = Number(lg.was_answered) === 1 ? "✅" : "⚠️";
        msg += `${icon} ${escapeMd(truncateText(lg.visitor_question, 70))}\n`;
      }
    }

    await sendText(env, chatId, msg, {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [[
          { text: "📚 Tambah Materi", callback_data: `nb_add_${t.notebook_id}` },
          { text: "🔙 Detail Klien", callback_data: `cs_view_${t.id}` }
        ]]
      }
    });
    return true;
  }

  if (data.startsWith("cs_col_")) {
    const id = data.slice("cs_col_".length);
    await answerCallback(env, query.id, "Pilih warna tema brand");
    const rows = [];
    const entries = Object.values(CS_THEME_COLORS);
    for (let i = 0; i < entries.length; i += 2) {
      const r = [{ text: entries[i].label, callback_data: `cs_sc_${id}_${entries[i].key}` }];
      if (entries[i + 1]) r.push({ text: entries[i + 1].label, callback_data: `cs_sc_${id}_${entries[i + 1].key}` });
      rows.push(r);
    }
    rows.push([{ text: "🔙 Kembali", callback_data: `cs_view_${id}` }]);
    await sendText(env, chatId, "🎨 *Pilih Warna Tema Halaman & Widget CS AI:*", {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: rows }
    });
    return true;
  }

  if (data.startsWith("cs_sc_")) {
    const rest = data.slice("cs_sc_".length);
    const sep = rest.indexOf("_");
    if (sep > 0) {
      const id = rest.slice(0, sep);
      const colKey = rest.slice(sep + 1);
      const spec = CS_THEME_COLORS[colKey] || CS_THEME_COLORS.blue;
      await updateCsTenant(env, id, { accent_color: spec.hex });
      await answerCallback(env, query.id, `Warna tema: ${spec.label}`);
      await sendCsTenantDetailMenu(env, chatId, id, workerOrigin);
    }
    return true;
  }

  if (data.startsWith("cs_edit_")) {
    const id = data.slice("cs_edit_".length);
    const t = await getCsTenantById(env, id);
    if (!t) {
      await answerCallback(env, query.id, "Klien tidak ditemukan", true);
      return true;
    }
    await setSetting(env, `admin_state_${userId}`, `awaiting_cs_edit_${id}`);
    await answerCallback(env, query.id, "Kirim perubahan data klien");
    await sendText(env, chatId,
      `✏️ *EDIT KLIEN CS AI: ${escapeMd(t.brand_name)}*\n\n` +
      "Kirim 1 atau beberapa baris perintah edit berikut:\n" +
      "• `brand: Nama Brand Baru`\n" +
      "• `klien: Nama Pemilik/PIC`\n" +
      "• `wa: 08123456789` atau `wa: hapus`\n" +
      "• `harga: 150000`\n" +
      "• `kuota: 300`\n" +
      "• `pin: 1234` atau `pin: hapus`\n" +
      "• `slug: nama-link-baru`\n" +
      "• `sambutan: Halo, selamat datang di ...`\n" +
      "• `pertanyaan: Syarat Daftar; Harga Paket; Jam Buka`\n\n" +
      "_Ketik_ `/cancel` _untuk membatalkan._",
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "❌ Batal", callback_data: `cs_view_${id}` }]] }
      }
    );
    return true;
  }

  if (data === "cs_csv") {
    await answerCallback(env, query.id, "Menyiapkan CSV laporan klien...");
    const tenants = await listCsTenants(env);
    const header = ["ID", "Brand", "Slug", "PIC Klien", "WhatsApp", "Paket", "Harga/Bln (Rp)", "Masa Aktif", "Status", "Total Chat", "Total Prospek"];
    const lines = [header.map(csvSafeCell).join(",")];
    for (const t of tenants) {
      const st = getTenantSubscriptionStatus(t);
      lines.push([
        t.id, t.brand_name, t.slug, t.client_name, t.client_wa,
        t.plan_name, t.monthly_price, t.expires_at, st.isLive ? "Aktif" : (st.isPaused ? "Dijeda" : "Expired"),
        t.total_chats, t.total_leads
      ].map(csvSafeCell).join(","));
    }
    const csvContent = "\uFEFF" + lines.join("\r\n");
    const { ymd } = getWibNowParts();
    await sendDocument(env, chatId, {
      bytes: new TextEncoder().encode(csvContent),
      filename: `laporan_sewa_cs_ai_${ymd}.csv`,
      mimeType: "text/csv; charset=utf-8"
    }, `📊 Laporan Klien & Omzet Sewa CS AI (${tenants.length} klien)`);
    return true;
  }

  if (data.startsWith("cs_delc_")) {
    const id = data.slice("cs_delc_".length);
    const t = await getCsTenantById(env, id);
    if (!t) {
      await answerCallback(env, query.id, "Klien tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Konfirmasi hapus klien CS AI");
    await sendText(env, chatId,
      `⚠️ *KONFIRMASI HAPUS KLIEN CS AI*\n\n` +
      `Yakin menghapus layanan CS AI *${escapeMd(t.brand_name)}* (\`/cs/${escapeMd(t.slug)}\`)?\n` +
      "_Catatan: Dokumen di Ruang Materi AI tetap aman dan tidak ikut terhapus._",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[
            { text: "✅ Ya, Hapus Klien", callback_data: `cs_deld_${id}` },
            { text: "❌ Batal", callback_data: `cs_view_${id}` }
          ]]
        }
      }
    );
    return true;
  }

  if (data.startsWith("cs_deld_")) {
    const id = data.slice("cs_deld_".length);
    await deleteCsTenant(env, id);
    await deleteSetting(env, `admin_state_${userId}`);
    await answerCallback(env, query.id, "Klien CS AI dihapus!");
    await sendAdminCsMenu(env, chatId, 0, workerOrigin);
    return true;
  }

  return false;
}

export async function handleCsSaasAdminInput(env, chatId, userId, adminState, text, workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev") {
  const uid = String(userId);
  const raw = String(text || "").trim();

  if (adminState.startsWith("awaiting_cs_new_")) {
    const nbKey = adminState.slice("awaiting_cs_new_".length);
    const parts = raw.split("|").map(s => s.trim());
    const brandName = parts[0] || "";
    const clientName = parts[1] || "";
    const clientWa = parts[2] || "";
    const monthlyPrice = parts[3] !== undefined && parts[3] !== "" ? parseRupiahAmount(parts[3], DEFAULT_MONTHLY_PRICE) : DEFAULT_MONTHLY_PRICE;
    const durationDays = parts[4] ? (parseInt(parts[4], 10) || DEFAULT_DURATION_DAYS) : DEFAULT_DURATION_DAYS;

    try {
      const tenant = await createCsTenant(env, {
        notebookId: nbKey === "new" ? "" : nbKey,
        brandName,
        clientName,
        clientWa,
        monthlyPrice,
        durationDays,
        createdBy: uid
      });
      await sendText(env, chatId,
        `✅ *Klien CS AI "${escapeMd(tenant.brand_name)}" Berhasil Dibuat!*\n` +
        `🌐 Link aktif: ${workerOrigin}/cs/${tenant.slug}`,
        { parse_mode: "Markdown" }
      );
      await sendCsTenantDetailMenu(env, chatId, tenant.id, workerOrigin);
    } catch (err) {
      await sendText(env, chatId, `❌ Gagal membuat klien CS AI: ${err?.message || err}`);
    }
    return;
  }

  if (adminState.startsWith("awaiting_cs_edit_")) {
    const id = adminState.slice("awaiting_cs_edit_".length);
    const t = await getCsTenantById(env, id);
    if (!t) {
      await sendText(env, chatId, "⚠️ Klien CS AI tidak ditemukan.");
      return;
    }

    const patch = {};
    const lines = raw.split("\n").map(l => l.trim()).filter(Boolean);
    for (const line of lines) {
      const m = line.match(/^([a-zA-Z_]+)\s*[:=]\s*(.+)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (key === "brand" || key === "nama") patch.brand_name = val.slice(0, 80);
      else if (key === "klien" || key === "pic") patch.client_name = val.slice(0, 80);
      else if (key === "wa" || key === "whatsapp") patch.client_wa = /^(hapus|off|none|-)$/i.test(val) ? "" : normalizeIndoPhone(val);
      else if (key === "harga" || key === "tarif") patch.monthly_price = parseRupiahAmount(val, t.monthly_price);
      else if (key === "paket" || key === "plan") patch.plan_name = val.slice(0, 40);
      else if (key === "kuota" || key === "limit") patch.daily_limit = Math.max(10, Math.min(5000, parseInt(val, 10) || t.daily_limit));
      else if (key === "pin") patch.pin_code = /^(hapus|off|none|-)$/i.test(val) ? "" : val.replace(/[^0-9A-Za-z]/g, "").slice(0, 12);
      else if (key === "sambutan" || key === "welcome") patch.welcome_msg = val.slice(0, 400);
      else if (key === "pertanyaan" || key === "quick") {
        const arr = val.split(/[;|]/).map(s => s.trim()).filter(Boolean).slice(0, 4);
        patch.quick_prompts = JSON.stringify(arr);
      } else if (key === "slug") {
        const nextSlug = sanitizeSlug(val);
        const dup = await getCsTenantBySlug(env, nextSlug);
        if (dup && dup.id !== t.id) {
          await sendText(env, chatId, `⚠️ Slug \`${escapeMd(nextSlug)}\` sudah digunakan klien lain.`, { parse_mode: "Markdown" });
          return;
        }
        patch.slug = nextSlug;
      }
    }

    if (Object.keys(patch).length === 0) {
      await sendText(env, chatId, "⚠️ Format tidak dikenali. Contoh: `harga: 150000` atau `wa: 08123456789`.", { parse_mode: "Markdown" });
      return;
    }

    await updateCsTenant(env, id, patch);
    await sendText(env, chatId, "✅ Data klien CS AI berhasil diperbarui!");
    await sendCsTenantDetailMenu(env, chatId, id, workerOrigin);
  }
}

export async function handleCsSaasCommand(env, chatId, userId, text, admin, workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev") {
  if (!admin) {
    await sendText(env, chatId, `⚠️ Perintah Sewa CS AI khusus administrator.\nID Telegram Anda: \`${userId}\``, {
      parse_mode: "Markdown"
    });
    return;
  }

  const raw = String(text || "").trim();
  const createMatch = raw.match(/^\/(?:cs|csai)\s+(?:buat|baru|new|create)\s+([\s\S]+)$/i);
  if (createMatch) {
    await handleCsSaasAdminInput(env, chatId, userId, "awaiting_cs_new_new", createMatch[1].trim(), workerOrigin);
    return;
  }

  await deleteSetting(env, `admin_state_${userId}`);
  await sendAdminCsMenu(env, chatId, 0, workerOrigin);
}
