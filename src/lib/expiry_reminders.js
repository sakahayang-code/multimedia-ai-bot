/**
 * expiry_reminders.js - Pengingat Jatuh Tempo Aset, Pajak, Domain, Kontrak & Servis Rutin (#102)
 * Memanfaatkan Cron 5 Menit Cloudflare Worker (Asia/Jakarta WIB):
 * - Pengingat otomatis H-30, H-7, H-1, Hari-H, dan peringatan terlambat (H+1, H+3, H+7) — 100% anti-duplikat
 * - Tambah super cepat pakai bahasa sehari-hari (AI / parser tanggal Indonesia), format cepat `|`, atau Template Kategori
 * - 1-klik "Selesai / Perpanjang" otomatis memajukan tanggal ke periode berikutnya (Bulanan/3 Bln/6 Bln/Tahunan)
 * - Notifikasi ke Telegram Admin & opsional WhatsApp (nomor/grup) + Export CSV/Excel
 */

import { sendText, answerCallback, sendDocument } from "./telegram.js";
import { askGemini } from "./gemini.js";

export const EXPIRY_CATEGORIES = {
  pajak: { key: "pajak", icon: "🚗", label: "Pajak & STNK", defaultRepeat: "yearly" },
  domain: { key: "domain", icon: "🌐", label: "Domain & Hosting", defaultRepeat: "yearly" },
  servis: { key: "servis", icon: "🛠️", label: "Servis Rutin (AC/Printer/Alat)", defaultRepeat: "quarterly" },
  tagihan: { key: "tagihan", icon: "💳", label: "Tagihan / Sewa / Langganan", defaultRepeat: "monthly" },
  dokumen: { key: "dokumen", icon: "📄", label: "Kontrak, Lisensi & Garansi", defaultRepeat: "yearly" },
  lainnya: { key: "lainnya", icon: "🔔", label: "Pengingat Lainnya", defaultRepeat: "none" }
};

export const REPEAT_CYCLES = {
  none: { key: "none", label: "Sekali Saja", months: 0 },
  monthly: { key: "monthly", label: "Tiap 1 Bulan", months: 1 },
  quarterly: { key: "quarterly", label: "Tiap 3 Bulan", months: 3 },
  semiannual: { key: "semiannual", label: "Tiap 6 Bulan", months: 6 },
  yearly: { key: "yearly", label: "Tiap 1 Tahun", months: 12 }
};

const INDO_MONTHS = {
  jan: 1, januari: 1, january: 1,
  feb: 2, februari: 2, pebruari: 2, february: 2,
  mar: 3, maret: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  agu: 8, agt: 8, agustus: 8, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  okt: 10, oct: 10, oktober: 10, october: 10,
  nov: 11, nop: 11, november: 11,
  des: 12, dec: 12, desember: 12, december: 12
};

const INDO_MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function getWibNowParts(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const ymd = d.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }); // YYYY-MM-DD
  const hourStr = d.toLocaleTimeString("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", hour12: false });
  const hour = parseInt(hourStr, 10) || 0;
  return { ymd, hour };
}

export function isValidYmd(ymd) {
  const m = String(ymd || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, mo - 1, d));
  return check.getUTCFullYear() === y && (check.getUTCMonth() + 1) === mo && check.getUTCDate() === d;
}

export function diffDaysYmd(fromYmd, toYmd) {
  if (!isValidYmd(fromYmd) || !isValidYmd(toYmd)) return 0;
  const [y1, m1, d1] = fromYmd.split("-").map(Number);
  const [y2, m2, d2] = toYmd.split("-").map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86400000);
}

export function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(deltaDays || 0)));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function addMonthsSafeYmd(ymd, deltaMonths) {
  const [y, m, d] = ymd.split("-").map(Number);
  const totalMonths = (y * 12 + (m - 1)) + Number(deltaMonths || 0);
  const targetY = Math.floor(totalMonths / 12);
  const targetM = (totalMonths % 12) + 1;
  const lastDayOfTarget = new Date(Date.UTC(targetY, targetM, 0)).getUTCDate();
  const safeD = Math.min(d, lastDayOfTarget);
  return `${targetY}-${pad2(targetM)}-${pad2(safeD)}`;
}

export function formatIndoYmd(ymd) {
  if (!isValidYmd(ymd)) return String(ymd || "-");
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${INDO_MONTH_NAMES[m - 1]} ${y}`;
}

export function formatRupiah(amount) {
  const n = Math.max(0, Math.round(Number(amount) || 0));
  if (!n) return "-";
  return "Rp " + n.toLocaleString("id-ID");
}

export function formatCountdownLabel(daysLeft) {
  if (daysLeft < 0) return `🚨 Terlambat ${Math.abs(daysLeft)} hari!`;
  if (daysLeft === 0) return "🔴 HARI INI!";
  if (daysLeft === 1) return "🟠 Besok (H-1)";
  if (daysLeft <= 7) return `🟠 ${daysLeft} hari lagi`;
  if (daysLeft <= 30) return `🟡 ${daysLeft} hari lagi`;
  return `🟢 ${daysLeft} hari lagi`;
}

/**
 * Parse berbagai format tanggal Indonesia & relatif menjadi YYYY-MM-DD
 * Contoh: "2026-12-25", "25/12/2026", "25 Desember 2026", "5 Jan 2027", "+30 hari", "+3 bulan", "+1 tahun", "besok"
 */
export function parseIndoDate(raw, refTodayYmd = null) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const today = refTodayYmd || getWibNowParts().ymd;
  const curYear = Number(today.slice(0, 4));
  const low = s.toLowerCase();

  if (low === "hari ini" || low === "today") return today;
  if (low === "besok" || low === "tomorrow") return addDaysYmd(today, 1);

  const relDay = low.match(/^\+?\s*(\d{1,4})\s*(hari|hr|days?)\b/);
  if (relDay) return addDaysYmd(today, Number(relDay[1]));
  const relMonth = low.match(/^\+?\s*(\d{1,3})\s*(bulan|bln|months?)\b/);
  if (relMonth) return addMonthsSafeYmd(today, Number(relMonth[1]));
  const relYear = low.match(/^\+?\s*(\d{1,2})\s*(tahun|thn|years?)\b/);
  if (relYear) return addMonthsSafeYmd(today, Number(relYear[1]) * 12);

  // YYYY-MM-DD atau YYYY/MM/DD
  const iso = s.match(/\b(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})\b/);
  if (iso) {
    const cand = `${iso[1]}-${pad2(iso[2])}-${pad2(iso[3])}`;
    if (isValidYmd(cand)) return cand;
  }

  // DD-MM-YYYY atau DD/MM/YYYY
  const dmy = s.match(/\b(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})\b/);
  if (dmy) {
    const cand = `${dmy[3]}-${pad2(dmy[2])}-${pad2(dmy[1])}`;
    if (isValidYmd(cand)) return cand;
  }

  // "25 Desember 2026" atau "25 Des 26" atau "25 Des"
  const txt = low.match(/\b(\d{1,2})\s+([a-z]{3,10})(?:\s+(\d{2,4}))?\b/);
  if (txt && INDO_MONTHS[txt[2]]) {
    const day = Number(txt[1]);
    const month = INDO_MONTHS[txt[2]];
    let year = curYear;
    if (txt[3]) {
      year = txt[3].length === 2 ? 2000 + Number(txt[3]) : Number(txt[3]);
    } else {
      const candThis = `${curYear}-${pad2(month)}-${pad2(day)}`;
      if (isValidYmd(candThis) && diffDaysYmd(today, candThis) < 0) year = curYear + 1;
    }
    const cand = `${year}-${pad2(month)}-${pad2(day)}`;
    if (isValidYmd(cand)) return cand;
  }

  return "";
}

export function parseIndoRupiah(raw) {
  const s = String(raw || "").toLowerCase().trim();
  if (!s) return 0;
  const jt = s.match(/(\d+(?:[.,]\d+)?)\s*(?:jt|juta)\b/);
  if (jt) return Math.round(parseFloat(jt[1].replace(",", ".")) * 1000000);
  const rb = s.match(/(\d+(?:[.,]\d+)?)\s*(?:rb|ribu|k)\b/);
  if (rb) return Math.round(parseFloat(rb[1].replace(",", ".")) * 1000);
  const rp = s.match(/(?:rp\.?\s*)?(\d{1,3}(?:[.,]\d{3})+|\d{4,10})\b/);
  if (rp) return parseInt(rp[1].replace(/[.,]/g, ""), 10) || 0;
  return 0;
}

export function inferCategoryFromText(text) {
  const low = String(text || "").toLowerCase();
  if (/\b(pajak|stnk|sim|kir|motor|mobil|kendaraan|bpkb|pbb)\b/.test(low)) return "pajak";
  if (/\b(domain|hosting|vps|ssl|server|cloudflare|website|web|\.com|\.id|\.my\.id)\b/.test(low)) return "domain";
  if (/\b(servis|service|oli|ac|printer|tinta|perawatan|maintenance|aki|ban)\b/.test(low)) return "servis";
  if (/\b(tagihan|wifi|internet|indihome|listrik|pln|pdam|sewa|kontrakan|langganan|cicilan|iuran|bpjs)\b/.test(low)) return "tagihan";
  if (/\b(kontrak|garansi|lisensi|izin|sertifikat|asuransi|dokumen|mou|kerjasama)\b/.test(low)) return "dokumen";
  return "lainnya";
}

export function normalizeRepeatCycle(raw) {
  const low = String(raw || "").toLowerCase().trim();
  if (["monthly", "bulanan", "bulan", "tiap bulan", "1 bulan", "1bln"].includes(low)) return "monthly";
  if (["quarterly", "3 bulan", "3bln", "triwulan", "3 bulanan"].includes(low)) return "quarterly";
  if (["semiannual", "6 bulan", "6bln", "semester", "6 bulanan"].includes(low)) return "semiannual";
  if (["yearly", "tahunan", "tahun", "tiap tahun", "1 tahun", "1thn"].includes(low)) return "yearly";
  if (["none", "sekali", "tidak", "no", "off", "0"].includes(low)) return "none";
  return "";
}

// ============================================================================
// DATABASE & PENGATURAN
// ============================================================================

export async function ensureExpiryRemindersTable(env) {
  if (!env?.DB) return;
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS expiry_reminders (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'lainnya',
        due_date TEXT NOT NULL,
        repeat_cycle TEXT NOT NULL DEFAULT 'none',
        remind_days TEXT NOT NULL DEFAULT '30,7,1,0',
        estimated_cost INTEGER DEFAULT 0,
        notes TEXT DEFAULT '',
        notify_tg INTEGER NOT NULL DEFAULT 1,
        notify_wa_phone TEXT DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1,
        sent_stages_json TEXT DEFAULT '{}',
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
    await env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS idx_expiry_active_due ON expiry_reminders(is_active, due_date ASC)"
    ).run().catch(() => {});
  } catch (e) {
    console.warn("ensureExpiryRemindersTable warning:", e?.message || e);
  }
}

export async function getExpiryPrefs(env) {
  const def = { notifyHourWib: 8, defaultWaPhone: "" };
  if (!env?.DB) return def;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='expiry_reminder_prefs'").first();
    if (!row?.value) return def;
    const p = JSON.parse(row.value);
    const hr = parseInt(p?.notifyHourWib, 10);
    return {
      notifyHourWib: (!Number.isNaN(hr) && hr >= 5 && hr <= 22) ? hr : 8,
      defaultWaPhone: String(p?.defaultWaPhone || "").trim().slice(0, 64)
    };
  } catch {
    return def;
  }
}

export async function saveExpiryPrefs(env, patch = {}) {
  const cur = await getExpiryPrefs(env);
  const hr = patch.notifyHourWib !== undefined ? parseInt(patch.notifyHourWib, 10) : cur.notifyHourWib;
  const next = {
    notifyHourWib: (!Number.isNaN(hr) && hr >= 5 && hr <= 22) ? hr : cur.notifyHourWib,
    defaultWaPhone: patch.defaultWaPhone !== undefined ? String(patch.defaultWaPhone || "").trim().slice(0, 64) : cur.defaultWaPhone
  };
  if (env?.DB) {
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES('expiry_reminder_prefs', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(JSON.stringify(next)).run().catch(() => {});
  }
  return next;
}

export async function createExpiryReminder(env, spec) {
  await ensureExpiryRemindersTable(env);
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const title = String(spec.title || "Pengingat Jatuh Tempo").trim().slice(0, 96);
  const cat = EXPIRY_CATEGORIES[spec.category] ? spec.category : inferCategoryFromText(title);
  const dueDate = String(spec.dueDate || "").trim();
  if (!isValidYmd(dueDate)) {
    throw new Error("Tanggal jatuh tempo tidak valid. Gunakan format seperti `2026-12-25` atau `25 Des 2026`.");
  }
  const repeatCycle = REPEAT_CYCLES[spec.repeatCycle] ? spec.repeatCycle : EXPIRY_CATEGORIES[cat].defaultRepeat;
  const remindDays = String(spec.remindDays || "30,7,1,0");
  const estimatedCost = Math.max(0, Math.round(Number(spec.estimatedCost || 0)));
  const notes = String(spec.notes || "").trim().slice(0, 280);
  const prefs = await getExpiryPrefs(env);
  const notifyWa = spec.notifyWaPhone !== undefined ? String(spec.notifyWaPhone || "").trim().slice(0, 64) : prefs.defaultWaPhone;
  const createdBy = String(spec.createdBy || "");

  await env.DB.prepare(`
    INSERT INTO expiry_reminders (id, title, category, due_date, repeat_cycle, remind_days, estimated_cost, notes, notify_tg, notify_wa_phone, is_active, sent_stages_json, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, '{}', ?)
  `).bind(id, title, cat, dueDate, repeatCycle, remindDays, estimatedCost, notes, notifyWa, createdBy).run();

  return await getExpiryReminderById(env, id);
}

export async function listExpiryReminders(env, includeInactive = false) {
  await ensureExpiryRemindersTable(env);
  if (!env?.DB) return [];
  const sql = includeInactive
    ? "SELECT * FROM expiry_reminders ORDER BY is_active DESC, due_date ASC"
    : "SELECT * FROM expiry_reminders WHERE is_active = 1 ORDER BY due_date ASC";
  const { results } = await env.DB.prepare(sql).all();
  return results || [];
}

export async function getExpiryReminderById(env, id) {
  await ensureExpiryRemindersTable(env);
  if (!env?.DB || !id) return null;
  return await env.DB.prepare("SELECT * FROM expiry_reminders WHERE id = ?").bind(String(id)).first();
}

export async function deleteExpiryReminder(env, id) {
  await ensureExpiryRemindersTable(env);
  if (!env?.DB || !id) return false;
  await env.DB.prepare("DELETE FROM expiry_reminders WHERE id = ?").bind(String(id)).run();
  return true;
}

export async function completeOrRenewReminder(env, id) {
  const item = await getExpiryReminderById(env, id);
  if (!item) return { ok: false, error: "Pengingat tidak ditemukan." };
  const cycle = REPEAT_CYCLES[item.repeat_cycle] || REPEAT_CYCLES.none;
  if (cycle.months > 0) {
    const today = getWibNowParts().ymd;
    let nextDue = addMonthsSafeYmd(item.due_date, cycle.months);
    // Jika tanggal lama sudah jauh tertinggal di masa lalu, majukan dari hari ini + siklus agar relevan
    if (diffDaysYmd(today, nextDue) <= 0) {
      nextDue = addMonthsSafeYmd(today, cycle.months);
    }
    await env.DB.prepare(
      "UPDATE expiry_reminders SET due_date = ?, sent_stages_json = '{}', is_active = 1 WHERE id = ?"
    ).bind(nextDue, item.id).run();
    const updated = await getExpiryReminderById(env, item.id);
    return { ok: true, renewed: true, nextDue, item: updated };
  }
  await env.DB.prepare("UPDATE expiry_reminders SET is_active = 0 WHERE id = ?").bind(item.id).run();
  const updated = await getExpiryReminderById(env, item.id);
  return { ok: true, renewed: false, nextDue: null, item: updated };
}

export async function snoozeExpiryReminder(env, id, extraDays = 3) {
  const item = await getExpiryReminderById(env, id);
  if (!item) return { ok: false, error: "Pengingat tidak ditemukan." };
  const today = getWibNowParts().ymd;
  const baseDate = diffDaysYmd(today, item.due_date) < 0 ? today : item.due_date;
  const nextDue = addDaysYmd(baseDate, extraDays);
  await env.DB.prepare(
    "UPDATE expiry_reminders SET due_date = ?, sent_stages_json = '{}', is_active = 1 WHERE id = ?"
  ).bind(nextDue, item.id).run();
  return { ok: true, nextDue, item: await getExpiryReminderById(env, item.id) };
}

/**
 * Parse kalimat bebas bahasa Indonesia (atau format `|`) menjadi spesifikasi pengingat
 */
export async function parseReminderInput(env, rawText, forcedCategory = "") {
  const text = String(rawText || "").trim();
  const today = getWibNowParts().ymd;

  // Format cepat pakai pipe: "Nama | Tanggal | Siklus? | Biaya? | Catatan?"
  if (text.includes("|")) {
    const parts = text.split("|").map(s => s.trim());
    const title = parts[0] || "";
    const dueDate = parseIndoDate(parts[1] || "", today);
    const repeatCycle = normalizeRepeatCycle(parts[2] || "");
    const cost = parseIndoRupiah(parts[3] || "");
    const notes = parts.slice(4).join(" | ").trim();
    const category = forcedCategory || inferCategoryFromText(`${title} ${notes}`);
    return {
      ok: Boolean(title && dueDate),
      title,
      dueDate,
      category,
      repeatCycle: repeatCycle || EXPIRY_CATEGORIES[category].defaultRepeat,
      estimatedCost: cost,
      notes
    };
  }

  // Heuristik cepat langsung dari kalimat biasa
  const directDate = parseIndoDate(text, today);
  const directCost = parseIndoRupiah(text);
  let directRepeat = "";
  if (/\b(tiap bulan|bulanan|per bulan)\b/i.test(text)) directRepeat = "monthly";
  else if (/\b(3 bulan|triwulan|tiap 3 bulan)\b/i.test(text)) directRepeat = "quarterly";
  else if (/\b(6 bulan|semester|tiap 6 bulan)\b/i.test(text)) directRepeat = "semiannual";
  else if (/\b(tahunan|tiap tahun|per tahun)\b/i.test(text)) directRepeat = "yearly";
  else if (/\b(sekali saja|sekali)\b/i.test(text)) directRepeat = "none";

  // Coba AI agar judul & catatan super rapi (fallback otomatis ke heuristik bila AI sibuk)
  try {
    const prompt =
      `Hari ini (WIB): ${today}. Ekstrak pengingat jatuh tempo dari kalimat pengguna ke JSON valid SAJA (tanpa markdown fence):\n` +
      `{"title":"Judul rapi max 60 char","category":"pajak|domain|servis|tagihan|dokumen|lainnya","dueDate":"YYYY-MM-DD","repeatCycle":"none|monthly|quarterly|semiannual|yearly","estimatedCost":0,"notes":"catatan singkat opsional"}\n` +
      `Aturan: dueDate wajib YYYY-MM-DD valid. estimatedCost angka integer Rupiah (0 jika tidak disebut).\n` +
      `Kalimat pengguna: ${text.slice(0, 400)}`;
    const raw = await askGemini(env, { prompt, tier: "light" });
    const jm = String(raw || "").match(/\{[\s\S]*\}/);
    if (jm) {
      const p = JSON.parse(jm[0]);
      if (p.title && isValidYmd(p.dueDate)) {
        const cat = forcedCategory || (EXPIRY_CATEGORIES[p.category] ? p.category : inferCategoryFromText(p.title));
        const cyc = REPEAT_CYCLES[p.repeatCycle] ? p.repeatCycle : (directRepeat || EXPIRY_CATEGORIES[cat].defaultRepeat);
        return {
          ok: true,
          title: String(p.title).trim().slice(0, 96),
          category: cat,
          dueDate: p.dueDate,
          repeatCycle: cyc,
          estimatedCost: Math.max(0, Math.round(Number(p.estimatedCost || directCost || 0))),
          notes: String(p.notes || "").trim().slice(0, 240)
        };
      }
    }
  } catch (e) {
    console.warn("parseReminderInput AI fallback:", e?.message || e);
  }

  // Fallback deterministik murni (bekerja 100% tanpa AI!)
  if (directDate) {
    const cat = forcedCategory || inferCategoryFromText(text);
    const cleanedTitle = text
      .replace(/\b(\d{4}[-\/]\d{1,2}[-\/]\d{1,2}|\d{1,2}[-\/]\d{1,2}[-\/]\d{4})\b/g, "")
      .replace(/\b\d{1,2}\s+(jan(?:uari)?|feb(?:ruari)?|peb(?:ruari)?|mar(?:et)?|apr(?:il)?|mei|jun(?:i)?|jul(?:i)?|agu(?:stus)?|agt|sep(?:t(?:ember)?)?|okt(?:ober)?|nov(?:ember)?|nop|des(?:ember)?)(?:\s+\d{2,4})?\b/ig, "")
      .replace(/\b(jatuh tempo|tempo|tanggal|tgl|biaya|estimasi|sekitar|rp\.?\s*[\d.,]+\s*(?:rb|ribu|jt|juta)?|[\d.,]+\s*(?:rb|ribu|jt|juta)|tahunan|bulanan|triwulan|semester|sekali saja)\b/ig, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    return {
      ok: Boolean(cleanedTitle),
      title: cleanedTitle || "Pengingat Jatuh Tempo",
      category: cat,
      dueDate: directDate,
      repeatCycle: directRepeat || EXPIRY_CATEGORIES[cat].defaultRepeat,
      estimatedCost: directCost,
      notes: ""
    };
  }

  return { ok: false, error: "Tanggal jatuh tempo tidak terbaca. Sertakan tanggal seperti `25 Des 2026`, `2026-12-25`, atau `+30 hari`." };
}

export function buildExpiryRemindersCsv(items) {
  const today = getWibNowParts().ymd;
  const csvCell = (val) => {
    let s = String(val ?? "").replace(/[\r\n]+/g, " ");
    if (/^[=@\t]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const headers = ["No", "Nama Pengingat", "Kategori", "Jatuh Tempo", "Sisa Hari", "Siklus Ulang", "Estimasi Biaya (Rp)", "Notif WA", "Catatan"];
  const lines = [headers.map(csvCell).join(",")];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const cat = EXPIRY_CATEGORIES[it.category] || EXPIRY_CATEGORIES.lainnya;
    const cyc = REPEAT_CYCLES[it.repeat_cycle] || REPEAT_CYCLES.none;
    const daysLeft = diffDaysYmd(today, it.due_date);
    lines.push([
      i + 1,
      it.title,
      cat.label,
      it.due_date,
      daysLeft,
      cyc.label,
      Number(it.estimated_cost || 0),
      it.notify_wa_phone || "-",
      it.notes || ""
    ].map(csvCell).join(","));
  }
  return "\uFEFF" + lines.join("\r\n");
}

// ============================================================================
// CRON ENGINE OTOMATIS (DIPANGGIL TIAP 5 MENIT DARI scheduled() DI index.js)
// ============================================================================

function buildAlertMessage(item, daysLeft, isTest = false) {
  const cat = EXPIRY_CATEGORIES[item.category] || EXPIRY_CATEGORIES.lainnya;
  const cyc = REPEAT_CYCLES[item.repeat_cycle] || REPEAT_CYCLES.none;
  let headBadge = "🔔 *PENGINGAT JATUH TEMPO*";
  if (daysLeft < 0) headBadge = `🚨 *TERLAMBAT ${Math.abs(daysLeft)} HARI!*`;
  else if (daysLeft === 0) headBadge = "🔴 *JATUH TEMPO HARI INI!*";
  else if (daysLeft === 1) headBadge = "🟠 *BESOK JATUH TEMPO (H-1)!*";
  else if (daysLeft <= 7) headBadge = `⚠️ *JATUH TEMPO ${daysLeft} HARI LAGI (H-${daysLeft})*`;
  else headBadge = `🔔 *PENGINGAT JATUH TEMPO (H-${daysLeft})*`;

  const costLine = Number(item.estimated_cost || 0) > 0
    ? `• 💰 *Estimasi Biaya:* ${formatRupiah(item.estimated_cost)}\n`
    : "";
  const noteLine = item.notes ? `• 📝 *Catatan:* ${escapeMd(item.notes)}\n` : "";

  const tgText =
    `${headBadge}${isTest ? " _(Tes)_" : ""}\n\n` +
    `• ${cat.icon} *Item:* *${escapeMd(item.title)}*\n` +
    `• 📂 *Kategori:* ${escapeMd(cat.label)}\n` +
    `• 📅 *Tanggal Tempo:* *${formatIndoYmd(item.due_date)}* (${formatCountdownLabel(daysLeft)})\n` +
    `• 🔁 *Siklus:* ${cyc.label}\n` +
    costLine +
    noteLine +
    `\nTekan *✅ Sudah Selesai / Perpanjang* di bawah setelah dibayar/dikerjakan.`;

  const waText =
    `${headBadge.replace(/\*/g, "")}\n\n` +
    `${cat.icon} *${item.title}*\n` +
    `Kategori: ${cat.label}\n` +
    `Jatuh Tempo: *${formatIndoYmd(item.due_date)}* (${formatCountdownLabel(daysLeft)})\n` +
    `Siklus: ${cyc.label}\n` +
    (Number(item.estimated_cost || 0) > 0 ? `Estimasi Biaya: ${formatRupiah(item.estimated_cost)}\n` : "") +
    (item.notes ? `Catatan: ${item.notes}\n` : "");

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: "✅ Sudah Selesai / Perpanjang", callback_data: `exp_done_${item.id}` },
        { text: "⏰ Tunda +3 Hari", callback_data: `exp_snz_${item.id}` }
      ],
      [{ text: "📋 Lihat Detail & Semua Tempo", callback_data: `exp_view_${item.id}` }]
    ]
  };
  return { tgText, waText, replyMarkup };
}

/**
 * Evaluasi seluruh pengingat aktif & kirim notifikasi H-30 / H-7 / H-1 / Hari-H / Terlambat (anti-duplikat!)
 */
export async function runExpiryRemindersCron(env, { notifyAdminFn, sendWaFn, nowMs = Date.now(), forceRun = false } = {}) {
  await ensureExpiryRemindersTable(env);
  if (!env?.DB) return { checked: 0, sent: 0 };

  const prefs = await getExpiryPrefs(env);
  const { ymd: todayWib, hour: hourWib } = getWibNowParts(nowMs);

  // Jangan mengganggu tengah malam/dini hari: kirim hanya saat >= jam notifikasi (default 08:00 WIB)
  if (!forceRun && hourWib < prefs.notifyHourWib) {
    return { checked: 0, sent: 0, skippedBeforeHour: true };
  }

  const items = await listExpiryReminders(env, false);
  let sentCount = 0;

  for (const item of items) {
    const daysLeft = diffDaysYmd(todayWib, item.due_date);
    const stages = String(item.remind_days || "30,7,1,0")
      .split(",")
      .map(x => parseInt(x.trim(), 10))
      .filter(n => !Number.isNaN(n) && n >= 0);

    let matchedStage = "";
    if (daysLeft >= 0 && stages.includes(daysLeft)) {
      matchedStage = `${item.due_date}:H-${daysLeft}`;
    } else if (daysLeft < 0 && [1, 3, 7].includes(Math.abs(daysLeft))) {
      matchedStage = `${item.due_date}:LATE-${Math.abs(daysLeft)}`;
    }
    if (!matchedStage) continue;

    let sentMap = {};
    try { sentMap = JSON.parse(item.sent_stages_json || "{}"); } catch { sentMap = {}; }
    if (sentMap[matchedStage]) continue; // Sudah pernah dikirim untuk tahap ini!

    // Tandai dulu sebelum kirim untuk mencegah duplikasi bila 2 cron tumpang tindih
    sentMap[matchedStage] = nowMs;
    await env.DB.prepare("UPDATE expiry_reminders SET sent_stages_json = ? WHERE id = ?")
      .bind(JSON.stringify(sentMap), item.id).run().catch(() => {});

    const { tgText, waText, replyMarkup } = buildAlertMessage(item, daysLeft, false);
    if (item.notify_tg && typeof notifyAdminFn === "function") {
      await notifyAdminFn(tgText, { parse_mode: "Markdown", reply_markup: replyMarkup }).catch(() => {});
    }
    const waTarget = String(item.notify_wa_phone || prefs.defaultWaPhone || "").trim();
    if (waTarget && typeof sendWaFn === "function") {
      await sendWaFn(waTarget, waText).catch(() => {});
    }
    sentCount++;
  }

  return { checked: items.length, sent: sentCount, todayWib };
}

// ============================================================================
// TELEGRAM ADMIN UI (/tempo, /jatuh, /pengingat, menu_admin_expiry, exp_*)
// ============================================================================

export async function sendAdminExpiryMenu(env, chatId, page = 0) {
  const items = await listExpiryReminders(env, false);
  const prefs = await getExpiryPrefs(env);
  const today = getWibNowParts().ymd;

  let urgentCount = 0;
  let cost30Days = 0;
  for (const it of items) {
    const dl = diffDaysYmd(today, it.due_date);
    if (dl <= 7) urgentCount++;
    if (dl <= 30) cost30Days += Number(it.estimated_cost || 0);
  }

  const kb = [
    [
      { text: "✨ Tambah Pengingat (AI / Cepat)", callback_data: "exp_new_ai" },
      { text: "⚡ Pilih Kategori", callback_data: "exp_tpl_menu" }
    ]
  ];

  let text = "🔔 *Pengingat Jatuh Tempo Aset, Pajak, Domain & Servis*\n\n";
  if (items.length === 0) {
    text +=
      "Belum ada jadwal pengingat aktif.\n\n" +
      "Catat tanggal penting Anda (Pajak STNK, Domain/Hosting, Servis AC/Printer, Tagihan Internet, Kontrak/Garansi) — bot akan otomatis mengingatkan via Telegram & WA di *H-30, H-7, H-1, dan Hari-H* setiap pukul *" + pad2(prefs.notifyHourWib) + ":00 WIB*.\n\n" +
      "Tekan *✨ Tambah Pengingat* atau ketik langsung:\n" +
      "`/tempo Pajak STNK Motor 25 Des 2026 350rb tahunan`";
  } else {
    const PAGE_SIZE = 8;
    const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    const safePage = Math.min(totalPages - 1, Math.max(0, Number(page) || 0));
    const slice = items.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

    text +=
      `📊 *Ringkasan:* *${items.length} aktif* | ⚠️ *${urgentCount} mendesak (≤7h)*` +
      (cost30Days > 0 ? `\n💰 *Estimasi Biaya ≤30 Hari:* *${formatRupiah(cost30Days)}*` : "") +
      `\n⏰ *Jam Kirim Otomatis:* ${pad2(prefs.notifyHourWib)}:00 WIB` +
      (totalPages > 1 ? ` — Hal. *${safePage + 1}/${totalPages}*` : "") +
      `\n\n`;

    for (let i = 0; i < slice.length; i++) {
      const it = slice[i];
      const cat = EXPIRY_CATEGORIES[it.category] || EXPIRY_CATEGORIES.lainnya;
      const dl = diffDaysYmd(today, it.due_date);
      const badge = dl < 0 ? "🚨" : (dl <= 7 ? "⚠️" : (dl <= 30 ? "🟡" : "🟢"));
      const idx = safePage * PAGE_SIZE + i + 1;
      text += `${idx}. ${badge} ${cat.icon} *${escapeMd(it.title)}*\n   📅 ${formatIndoYmd(it.due_date)} — ${formatCountdownLabel(dl)}${Number(it.estimated_cost || 0) > 0 ? ` | ${formatRupiah(it.estimated_cost)}` : ""}\n`;
      kb.push([
        {
          text: `${badge} ${it.title.slice(0, 24)} (${dl < 0 ? `H+${Math.abs(dl)}` : (dl === 0 ? "HARI INI" : `H-${dl}`)})`,
          callback_data: `exp_view_${it.id}`
        }
      ]);
    }

    if (totalPages > 1) {
      const nav = [];
      if (safePage > 0) nav.push({ text: `⬅️ Hal. ${safePage}`, callback_data: `exp_pg_${safePage - 1}` });
      if (safePage < totalPages - 1) nav.push({ text: `Hal. ${safePage + 2} ➡️`, callback_data: `exp_pg_${safePage + 1}` });
      if (nav.length > 0) kb.push(nav);
    }
  }

  kb.push([
    { text: "⚙️ Jam & WA Default", callback_data: "exp_prefs" },
    { text: "📥 Export CSV", callback_data: "exp_csv" }
  ]);
  kb.push([
    { text: "🔍 Cek Mendesak Sekarang", callback_data: "exp_check_now" }
  ]);
  kb.push([
    { text: "👑 Panel Admin", callback_data: "menu_admin" },
    { text: "🔙 Menu Utama", callback_data: "menu_home" }
  ]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

export async function sendExpiryDetailMenu(env, chatId, item) {
  const cat = EXPIRY_CATEGORIES[item.category] || EXPIRY_CATEGORIES.lainnya;
  const cyc = REPEAT_CYCLES[item.repeat_cycle] || REPEAT_CYCLES.none;
  const today = getWibNowParts().ymd;
  const dl = diffDaysYmd(today, item.due_date);

  const text =
    `${cat.icon} *${escapeMd(item.title)}*\n\n` +
    `• 📂 *Kategori:* ${escapeMd(cat.label)}\n` +
    `• 📅 *Jatuh Tempo:* *${formatIndoYmd(item.due_date)}* (${formatCountdownLabel(dl)})\n` +
    `• 🔁 *Siklus Ulang:* ${cyc.label}\n` +
    `• 🔔 *Tahap Ingatkan:* H-30, H-7, H-1, & Hari-H\n` +
    `• 💰 *Estimasi Biaya:* ${formatRupiah(item.estimated_cost)}\n` +
    `• 💬 *Notif WA:* \`${escapeMd(item.notify_wa_phone || "Ikuti Default / Nonaktif")}\`\n` +
    (item.notes ? `• 📝 *Catatan:* ${escapeMd(item.notes)}\n` : "") +
    `• 📌 *Status:* ${item.is_active ? "🟢 Aktif" : "⚪ Selesai / Arsip"}`;

  const kb = [
    [
      { text: "✅ Sudah Selesai / Perpanjang", callback_data: `exp_done_${item.id}` },
      { text: "⏰ Tunda +3 Hari", callback_data: `exp_snz_${item.id}` }
    ],
    [
      { text: "📅 Ubah Tanggal", callback_data: `exp_edate_${item.id}` },
      { text: "🔁 Ubah Siklus", callback_data: `exp_ecyc_${item.id}` }
    ],
    [
      { text: "💰 Ubah Biaya", callback_data: `exp_ecost_${item.id}` },
      { text: "💬 Atur Notif WA", callback_data: `exp_ewa_${item.id}` }
    ],
    [
      { text: "📤 Tes Notif Ini", callback_data: `exp_test_${item.id}` },
      { text: "🗑️ Hapus", callback_data: `exp_delc_${item.id}` }
    ],
    [{ text: "📋 Daftar Semua Pengingat", callback_data: "menu_admin_expiry" }]
  ];

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

async function sendExpiryPrefsMenu(env, chatId) {
  const prefs = await getExpiryPrefs(env);
  const text =
    `⚙️ *Pengaturan Pengingat Jatuh Tempo*\n\n` +
    `• ⏰ *Jam Kirim Otomatis:* *${pad2(prefs.notifyHourWib)}:00 WIB*\n` +
    `• 💬 *WhatsApp Default:* \`${escapeMd(prefs.defaultWaPhone || "Nonaktif (Telegram saja)")}\`\n\n` +
    `Pilih jam kirim harian atau atur nomor/grup WhatsApp default untuk seluruh pengingat:`;

  const kb = [
    [
      { text: `${prefs.notifyHourWib === 7 ? "✅ " : "⏰ "}07:00 WIB`, callback_data: "exp_sethr_7" },
      { text: `${prefs.notifyHourWib === 8 ? "✅ " : "⏰ "}08:00 WIB`, callback_data: "exp_sethr_8" },
      { text: `${prefs.notifyHourWib === 9 ? "✅ " : "⏰ "}09:00 WIB`, callback_data: "exp_sethr_9" }
    ],
    [
      { text: `${prefs.notifyHourWib === 13 ? "✅ " : "⏰ "}13:00 WIB`, callback_data: "exp_sethr_13" },
      { text: `${prefs.notifyHourWib === 19 ? "✅ " : "⏰ "}19:00 WIB`, callback_data: "exp_sethr_19" }
    ],
    [{ text: "💬 Atur Nomor / Grup WA Default", callback_data: "exp_defwa" }],
    [{ text: "🔙 Kembali ke Pengingat", callback_data: "menu_admin_expiry" }]
  ];

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Handler callback tombol Pengingat Jatuh Tempo (menu_admin_expiry & exp_*)
 */
export async function handleExpiryCallback(env, query, chatId, admin, { sendWaFn } = {}) {
  const data = query?.data || "";
  if (data !== "menu_admin_expiry" && !data.startsWith("exp_")) {
    return false;
  }
  if (!admin) {
    await answerCallback(env, query.id, "Fitur Pengingat Jatuh Tempo khusus administrator!", true);
    return true;
  }
  const userId = String(query?.from?.id || chatId);

  if (data === "menu_admin_expiry") {
    await answerCallback(env, query.id, "Memuat pengingat jatuh tempo...");
    await sendAdminExpiryMenu(env, chatId, 0);
    return true;
  }

  if (data.startsWith("exp_pg_")) {
    const pg = Math.max(0, parseInt(data.slice("exp_pg_".length), 10) || 0);
    await answerCallback(env, query.id, `Halaman ${pg + 1}`);
    await sendAdminExpiryMenu(env, chatId, pg);
    return true;
  }

  if (data === "exp_tpl_menu") {
    await answerCallback(env, query.id, "Pilih kategori pengingat");
    const kb = [
      [
        { text: "🚗 Pajak & STNK", callback_data: "exp_cat_pajak" },
        { text: "🌐 Domain & Hosting", callback_data: "exp_cat_domain" }
      ],
      [
        { text: "🛠️ Servis Rutin", callback_data: "exp_cat_servis" },
        { text: "💳 Tagihan / Sewa", callback_data: "exp_cat_tagihan" }
      ],
      [
        { text: "📄 Kontrak & Garansi", callback_data: "exp_cat_dokumen" },
        { text: "🔔 Lainnya", callback_data: "exp_cat_lainnya" }
      ],
      [{ text: "🔙 Kembali", callback_data: "menu_admin_expiry" }]
    ];
    await sendText(env, chatId,
      "⚡ *Pilih Kategori Pengingat Baru*\n\nSetiap kategori otomatis mengatur siklus ulang yang paling umum (tetap bisa diubah):",
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: kb } }
    );
    return true;
  }

  if (data === "exp_new_ai" || data.startsWith("exp_cat_")) {
    const catKey = data.startsWith("exp_cat_") ? data.slice("exp_cat_".length) : "";
    const catObj = EXPIRY_CATEGORIES[catKey];
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, catObj ? `awaiting_exp_new_${catKey}` : "awaiting_exp_new_auto").run();
    await answerCallback(env, query.id, "Ketik detail pengingat...");
    await sendText(env, chatId,
      `✨ *Tambah Pengingat Baru*${catObj ? ` (${catObj.icon} ${catObj.label})` : ""}\n\n` +
      `Cukup ketik santai dengan bahasa sehari-hari, *contoh:*\n` +
      `• \`Pajak STNK Motor Vario 25 Des 2026 biaya 350rb tahunan\`\n` +
      `• \`Perpanjang domain sekolah.sch.id 15 Jan 2027 250rb\`\n` +
      `• \`Servis AC Ruang TU +3 bulan 150rb\`\n\n` +
      `Atau pakai format \`|\`: \`Nama | YYYY-MM-DD | tahunan/bulanan/3 bulan/sekali | Biaya | Catatan\`\n` +
      `Ketik \`/cancel\` untuk batal.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data === "exp_prefs") {
    await answerCallback(env, query.id, "Pengaturan jam & WA");
    await sendExpiryPrefsMenu(env, chatId);
    return true;
  }

  if (data.startsWith("exp_sethr_")) {
    const hr = parseInt(data.slice("exp_sethr_".length), 10) || 8;
    await saveExpiryPrefs(env, { notifyHourWib: hr });
    await answerCallback(env, query.id, `Jam kirim diatur ke ${pad2(hr)}:00 WIB`);
    await sendExpiryPrefsMenu(env, chatId);
    return true;
  }

  if (data === "exp_defwa") {
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, "awaiting_exp_defwa").run();
    await answerCallback(env, query.id, "Ketik nomor/grup WA default...");
    await sendText(env, chatId,
      "💬 *Atur WhatsApp Default Pengingat*\n\nKetik nomor WA (`6281234567890`) atau ID Grup WA (`120363...@g.us`) yang akan menerima notifikasi otomatis.\nKetik `off` untuk menonaktifkan, atau `/cancel` untuk batal.",
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data === "exp_csv") {
    const items = await listExpiryReminders(env, false);
    if (items.length === 0) {
      await answerCallback(env, query.id, "Belum ada data pengingat aktif", true);
      return true;
    }
    await answerCallback(env, query.id, "Menyiapkan CSV/Excel...");
    const csv = buildExpiryRemindersCsv(items);
    const bytes = new TextEncoder().encode(csv);
    await sendDocument(
      env,
      chatId,
      { bytes, filename: "daftar-jatuh-tempo.csv", mimeType: "text/csv; charset=utf-8" },
      `📥 *Rekap Pengingat Jatuh Tempo* (${items.length} item aktif). Siap dibuka di Excel.`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔔 Menu Pengingat", callback_data: "menu_admin_expiry" }]] }
      }
    );
    return true;
  }

  if (data === "exp_check_now") {
    await answerCallback(env, query.id, "Memeriksa item mendekati jatuh tempo...");
    const items = await listExpiryReminders(env, false);
    const today = getWibNowParts().ymd;
    const dueSoon = items.filter(it => diffDaysYmd(today, it.due_date) <= 30);
    if (dueSoon.length === 0) {
      await sendText(env, chatId,
        "✅ *Semua Aman!* Tidak ada aset, pajak, domain, atau servis yang jatuh tempo dalam 30 hari ke depan.",
        { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "🔔 Menu Pengingat", callback_data: "menu_admin_expiry" }]] } }
      );
      return true;
    }
    const lines = dueSoon.slice(0, 15).map((it, i) => {
      const cat = EXPIRY_CATEGORIES[it.category] || EXPIRY_CATEGORIES.lainnya;
      const dl = diffDaysYmd(today, it.due_date);
      return `${i + 1}. ${cat.icon} *${escapeMd(it.title)}* — ${formatIndoYmd(it.due_date)} (${formatCountdownLabel(dl)})`;
    });
    await sendText(env, chatId,
      `🔍 *Jatuh Tempo dalam ≤ 30 Hari (${dueSoon.length} item):*\n\n${lines.join("\n")}`,
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "🔔 Kelola Pengingat", callback_data: "menu_admin_expiry" }]] } }
    );
    return true;
  }

  if (data.startsWith("exp_view_")) {
    const id = data.slice("exp_view_".length);
    const item = await getExpiryReminderById(env, id);
    if (!item) {
      await answerCallback(env, query.id, "Pengingat tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, item.title.slice(0, 32));
    await sendExpiryDetailMenu(env, chatId, item);
    return true;
  }

  if (data.startsWith("exp_done_")) {
    const id = data.slice("exp_done_".length);
    const res = await completeOrRenewReminder(env, id);
    if (!res.ok) {
      await answerCallback(env, query.id, res.error, true);
      return true;
    }
    await answerCallback(env, query.id, res.renewed ? "Diperpanjang ke periode berikutnya!" : "Ditandai selesai!");
    await sendText(env, chatId,
      res.renewed
        ? `✅ *${escapeMd(res.item.title)} Selesai & Diperpanjang!*\n📅 Jadwal jatuh tempo berikutnya otomatis diatur ke *${formatIndoYmd(res.nextDue)}*.`
        : `✅ *${escapeMd(res.item.title)} Ditandai Selesai!*\nPengingat sekali jalan ini telah diarsipkan.`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔔 Daftar Pengingat", callback_data: "menu_admin_expiry" }]] }
      }
    );
    return true;
  }

  if (data.startsWith("exp_snz_")) {
    const id = data.slice("exp_snz_".length);
    const res = await snoozeExpiryReminder(env, id, 3);
    if (!res.ok) {
      await answerCallback(env, query.id, res.error, true);
      return true;
    }
    await answerCallback(env, query.id, "Ditunda +3 hari");
    await sendText(env, chatId,
      `⏰ *${escapeMd(res.item.title)}* ditunda ke tanggal *${formatIndoYmd(res.nextDue)}*.`,
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "📋 Lihat Detail", callback_data: `exp_view_${id}` }]] } }
    );
    return true;
  }

  if (data.startsWith("exp_test_")) {
    const id = data.slice("exp_test_".length);
    const item = await getExpiryReminderById(env, id);
    if (!item) {
      await answerCallback(env, query.id, "Pengingat tidak ditemukan", true);
      return true;
    }
    const today = getWibNowParts().ymd;
    const dl = diffDaysYmd(today, item.due_date);
    const { tgText, waText, replyMarkup } = buildAlertMessage(item, dl, true);
    await answerCallback(env, query.id, "Mengirim simulasi notifikasi...");
    await sendText(env, chatId, tgText, { parse_mode: "Markdown", reply_markup: replyMarkup });
    const prefs = await getExpiryPrefs(env);
    const waTarget = String(item.notify_wa_phone || prefs.defaultWaPhone || "").trim();
    if (waTarget && typeof sendWaFn === "function") {
      await sendWaFn(waTarget, `[TES] ${waText}`).catch(() => {});
    }
    return true;
  }

  if (data.startsWith("exp_edate_")) {
    const id = data.slice("exp_edate_".length);
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_exp_date_${id}`).run();
    await answerCallback(env, query.id, "Ketik tanggal baru...");
    await sendText(env, chatId,
      "📅 *Ubah Tanggal Jatuh Tempo*\n\nKetik tanggal baru (contoh: `2027-01-15`, `15 Jan 2027`, atau `+30 hari`). Ketik `/cancel` untuk batal.",
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("exp_ecyc_")) {
    const id = data.slice("exp_ecyc_".length);
    const item = await getExpiryReminderById(env, id);
    if (!item) {
      await answerCallback(env, query.id, "Pengingat tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Pilih siklus ulang");
    const kb = Object.values(REPEAT_CYCLES).map(c => [
      {
        text: `${item.repeat_cycle === c.key ? "✅ " : "🔁 "}${c.label}`,
        callback_data: `exp_setcyc_${c.key}_${id}`
      }
    ]);
    kb.push([{ text: "🔙 Kembali", callback_data: `exp_view_${id}` }]);
    await sendText(env, chatId, `🔁 *Pilih Siklus Perulangan:* ${escapeMd(item.title)}`, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: kb }
    });
    return true;
  }

  if (data.startsWith("exp_setcyc_")) {
    const rest = data.slice("exp_setcyc_".length);
    const sep = rest.indexOf("_");
    const cycKey = sep > 0 ? rest.slice(0, sep) : "";
    const id = sep > 0 ? rest.slice(sep + 1) : "";
    if (!REPEAT_CYCLES[cycKey]) {
      await answerCallback(env, query.id, "Siklus tidak valid", true);
      return true;
    }
    await env.DB.prepare("UPDATE expiry_reminders SET repeat_cycle = ? WHERE id = ?").bind(cycKey, id).run();
    const updated = await getExpiryReminderById(env, id);
    await answerCallback(env, query.id, `Siklus: ${REPEAT_CYCLES[cycKey].label}`);
    if (updated) await sendExpiryDetailMenu(env, chatId, updated);
    return true;
  }

  if (data.startsWith("exp_ecost_")) {
    const id = data.slice("exp_ecost_".length);
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_exp_cost_${id}`).run();
    await answerCallback(env, query.id, "Ketik estimasi biaya...");
    await sendText(env, chatId,
      "💰 *Ubah Estimasi Biaya*\n\nKetik nominal Rupiah (contoh: `350rb`, `1.5jt`, `250000`, atau `0` untuk hapus). Ketik `/cancel` untuk batal.",
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("exp_ewa_")) {
    const id = data.slice("exp_ewa_".length);
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_exp_wa_${id}`).run();
    await answerCallback(env, query.id, "Ketik nomor/grup WA...");
    await sendText(env, chatId,
      "💬 *Atur Notif WhatsApp Khusus Item Ini*\n\nKetik nomor WA (`6281234567890`) atau ID Grup WA (`120363...@g.us`). Ketik `off` untuk hapus, `/cancel` untuk batal.",
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("exp_delc_")) {
    const id = data.slice("exp_delc_".length);
    const item = await getExpiryReminderById(env, id);
    if (!item) {
      await answerCallback(env, query.id, "Pengingat tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Konfirmasi hapus");
    await sendText(env, chatId,
      `⚠️ *Hapus Pengingat?*\n\nHapus *${escapeMd(item.title)}* (${formatIndoYmd(item.due_date)}) secara permanen?`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🗑️ Ya, Hapus", callback_data: `exp_deld_${id}` },
              { text: "❌ Batal", callback_data: `exp_view_${id}` }
            ]
          ]
        }
      }
    );
    return true;
  }

  if (data.startsWith("exp_deld_")) {
    const id = data.slice("exp_deld_".length);
    await answerCallback(env, query.id, "Pengingat dihapus");
    await deleteExpiryReminder(env, id);
    await sendText(env, chatId, "✅ Pengingat telah dihapus.", {
      reply_markup: { inline_keyboard: [[{ text: "🔔 Daftar Pengingat", callback_data: "menu_admin_expiry" }]] }
    });
    return true;
  }

  return false;
}

function normalizeWaTarget(raw) {
  const s = String(raw || "").trim();
  const low = s.toLowerCase();
  if (!s || ["off", "hapus", "-", "0", "nonaktif"].includes(low)) return "";
  if (s.includes("@g.us")) return s.replace(/[^0-9@a-zA-Z._-]/g, "").slice(0, 64);
  let digits = s.replace(/[^0-9]/g, "");
  if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  return digits.slice(0, 20);
}

/**
 * Handler input teks interaktif admin (state awaiting_exp_*)
 */
export async function handleExpiryAdminInput(env, chatId, userId, adminState, rawText) {
  const text = String(rawText || "").trim();

  if (adminState.startsWith("awaiting_exp_new_")) {
    const catHint = adminState.slice("awaiting_exp_new_".length);
    const forcedCat = EXPIRY_CATEGORIES[catHint] ? catHint : "";
    const parsed = await parseReminderInput(env, text, forcedCat);
    if (!parsed.ok) {
      await sendText(env, chatId,
        `⚠️ ${parsed.error || "Format belum lengkap."}\nContoh: \`Pajak STNK Motor 25 Des 2026 350rb tahunan\``,
        { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "🔔 Menu Pengingat", callback_data: "menu_admin_expiry" }]] } }
      );
      return;
    }
    const created = await createExpiryReminder(env, { ...parsed, createdBy: userId });
    await sendText(env, chatId, "✅ *Pengingat Jatuh Tempo Disimpan!* Bot akan mengingatkan otomatis di H-30, H-7, H-1, dan Hari-H.", { parse_mode: "Markdown" });
    await sendExpiryDetailMenu(env, chatId, created);
    return;
  }

  if (adminState === "awaiting_exp_defwa") {
    const wa = normalizeWaTarget(text);
    await saveExpiryPrefs(env, { defaultWaPhone: wa });
    await sendText(env, chatId,
      wa ? `✅ *WhatsApp default disimpan:* \`${escapeMd(wa)}\`` : "✅ *WhatsApp default dinonaktifkan.*",
      { parse_mode: "Markdown" }
    );
    await sendExpiryPrefsMenu(env, chatId);
    return;
  }

  if (adminState.startsWith("awaiting_exp_date_")) {
    const id = adminState.slice("awaiting_exp_date_".length);
    const ymd = parseIndoDate(text);
    if (!ymd) {
      await sendText(env, chatId, "⚠️ Tanggal tidak valid. Contoh: `2027-01-15`, `15 Jan 2027`, atau `+30 hari`.", { parse_mode: "Markdown" });
      return;
    }
    await env.DB.prepare("UPDATE expiry_reminders SET due_date = ?, sent_stages_json = '{}', is_active = 1 WHERE id = ?")
      .bind(ymd, id).run();
    const updated = await getExpiryReminderById(env, id);
    await sendText(env, chatId, `✅ *Tanggal jatuh tempo diperbarui:* *${formatIndoYmd(ymd)}*`, { parse_mode: "Markdown" });
    if (updated) await sendExpiryDetailMenu(env, chatId, updated);
    return;
  }

  if (adminState.startsWith("awaiting_exp_cost_")) {
    const id = adminState.slice("awaiting_exp_cost_".length);
    const cost = text === "0" ? 0 : parseIndoRupiah(text);
    await env.DB.prepare("UPDATE expiry_reminders SET estimated_cost = ? WHERE id = ?").bind(cost, id).run();
    const updated = await getExpiryReminderById(env, id);
    await sendText(env, chatId, `✅ *Estimasi biaya diperbarui:* ${formatRupiah(cost)}`, { parse_mode: "Markdown" });
    if (updated) await sendExpiryDetailMenu(env, chatId, updated);
    return;
  }

  if (adminState.startsWith("awaiting_exp_wa_")) {
    const id = adminState.slice("awaiting_exp_wa_".length);
    const wa = normalizeWaTarget(text);
    await env.DB.prepare("UPDATE expiry_reminders SET notify_wa_phone = ? WHERE id = ?").bind(wa, id).run();
    const updated = await getExpiryReminderById(env, id);
    await sendText(env, chatId,
      wa ? `✅ *Notif WA diatur ke:* \`${escapeMd(wa)}\`` : "✅ *Notif WA khusus item ini dihapus.*",
      { parse_mode: "Markdown" }
    );
    if (updated) await sendExpiryDetailMenu(env, chatId, updated);
  }
}

/**
 * Handler perintah teks /tempo, /jatuh, /pengingat
 */
export async function handleExpiryCommand(env, chatId, userId, text, admin) {
  if (!admin) {
    await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``, { parse_mode: "Markdown" });
    return;
  }
  const rest = String(text || "").replace(/^\/(tempo|jatuh|jatuhtempo|pengingat)\b/i, "").trim();
  if (!rest || ["menu", "list", "daftar"].includes(rest.toLowerCase())) {
    await sendAdminExpiryMenu(env, chatId, 0);
    return;
  }
  await handleExpiryAdminInput(env, chatId, userId, "awaiting_exp_new_auto", rest);
}
