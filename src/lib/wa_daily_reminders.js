import { sendText, answerCallback } from "./telegram.js";

async function ensureTable(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_daily_reminders (id TEXT PRIMARY KEY, phone TEXT NOT NULL, purpose TEXT NOT NULL, message TEXT NOT NULL, send_time TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, last_sent_date TEXT, last_attempt_at TEXT, last_status TEXT, last_error TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_wa_daily_due ON wa_daily_reminders(is_active,send_time)").run();
}
function phoneNumber(raw) {
  let n = String(raw || "").replace(/\D/g, "");
  if (n.startsWith("0")) n = "62" + n.slice(1);
  return n;
}
function kb() {
  return { inline_keyboard: [
    [{ text: "➕ Tambah Pengingat", callback_data: "wa_daily_add" }, { text: "📋 Daftar", callback_data: "wa_daily_list" }],
    [{ text: "📱 Kembali ke Kelola WhatsApp", callback_data: "menu_whatsapp" }]
  ] };
}
async function list(env, chatId) {
  await ensureTable(env);
  const q = await env.DB.prepare("SELECT * FROM wa_daily_reminders ORDER BY is_active DESC,send_time ASC LIMIT 50").all();
  const rows = q.results || [];
  if (!rows.length) {
    await sendText(env, chatId, "Belum ada pengingat WhatsApp harian.", { reply_markup: kb() });
    return;
  }
  for (const r of rows) {
    const status = r.is_active ? "🟢 Aktif" : "⏸ Nonaktif";
    const msg = "🔔 Pengingat #" + r.id + "\n" + status + "\nKontak: " + r.phone + "\nTujuan: " + r.purpose + "\nJam: " + r.send_time + " WIB\nPesan: " + r.message + "\nTerakhir: " + (r.last_sent_date || "Belum terkirim") + " (" + (r.last_status || "-") + ")";
    await sendText(env, chatId, msg, { reply_markup: { inline_keyboard: [[{ text: r.is_active ? "⏸ Jeda" : "▶️ Aktifkan", callback_data: "wa_daily_toggle_" + r.id }, { text: "🗑 Hapus", callback_data: "wa_daily_delete_" + r.id }]] } });
  }
  await sendText(env, chatId, "Kelola pengingat:", { reply_markup: kb() });
}
export async function handleWaDailyReminderCommand(env, chatId, userId, rawText, admin) {
  if (!admin) { await sendText(env, chatId, "Fitur ini khusus administrator."); return; }
  await ensureTable(env);
  const rest = String(rawText || "").replace(/^\/waingat\b/i, "").trim();
  const sub = rest.toLowerCase();
  if (!sub || sub === "menu") {
    await sendText(env, chatId, "📅 WhatsApp Daily Reminder\n\nMengirim pesan berbeda ke setiap kontak secara otomatis setiap hari.\n\n/waingat tambah\n/waingat daftar\n/waingat jeda ID\n/waingat aktif ID\n/waingat hapus ID", { reply_markup: kb() });
    return;
  }
  if (["daftar", "list"].includes(sub)) {
    await list(env, chatId);
    return;
  }
  if (sub === "tambah" || sub === "add") {
    await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind("admin_state_" + userId, "awaiting_wa_daily_add").run();
    await sendText(env, chatId, "Kirim format:\nNomor WA | HH:MM | Tujuan | Isi pesan\n\nContoh:\n081234567890 | 08:00 | Pengingat pembayaran | Selamat pagi, jangan lupa melakukan pembayaran hari ini.\n\nZona waktu WIB. Ketik /cancel untuk batal.");
    return;
  }
  const a = rest.split(/\s+/), action = (a[0] || "").toLowerCase(), id = a[1] || "";
  if (["jeda", "pause", "aktif", "lanjut", "hapus", "delete"].includes(action) && id) {
    if (["hapus", "delete"].includes(action)) {
      await env.DB.prepare("DELETE FROM wa_daily_reminders WHERE id=?").bind(id).run();
      await sendText(env, chatId, "Pengingat #" + id + " dihapus.");
    } else {
      const active = ["aktif", "lanjut"].includes(action) ? 1 : 0;
      await env.DB.prepare("UPDATE wa_daily_reminders SET is_active=?,updated_at=datetime('now') WHERE id=?").bind(active, id).run();
      await sendText(env, chatId, active ? "Pengingat diaktifkan." : "Pengingat dijeda.");
    }
    return;
  }
  await sendText(env, chatId, "Perintah tidak dikenali. Gunakan /waingat.");
}
export async function handleWaDailyReminderInput(env, chatId, userId, rawText) {
  const text = String(rawText || "").trim();
  if (text === "/cancel") {
    await sendText(env, chatId, "Penambahan pengingat dibatalkan.");
    return true;
  }
  const f = text.split("|").map(x => x.trim());
  if (f.length < 4) {
    await sendText(env, chatId, "Format belum lengkap. Gunakan: Nomor WA | HH:MM | Tujuan | Isi pesan. Sesi tetap aktif; silakan coba lagi.");
    return false;
  }
  const phone = phoneNumber(f[0]), time = f[1], purpose = f[2].slice(0, 120), message = f.slice(3).join(" | ").slice(0, 3000);
  if (!/^\d{10,15}$/.test(phone)) {
    await sendText(env, chatId, "Nomor WA tidak valid. Gunakan contoh 6281234567890. Sesi tetap aktif; silakan coba lagi.");
    return false;
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    await sendText(env, chatId, "Jam tidak valid. Gunakan HH:MM, misalnya 08:00. Sesi tetap aktif; silakan coba lagi.");
    return false;
  }
  if (!purpose || !message) {
    await sendText(env, chatId, "Tujuan dan pesan wajib diisi. Sesi tetap aktif; silakan coba lagi.");
    return false;
  }
  await ensureTable(env);
  const id = "wd_" + Date.now().toString(36);
  await env.DB.prepare("INSERT INTO wa_daily_reminders(id,phone,purpose,message,send_time,created_by) VALUES(?,?,?,?,?,?)").bind(id, phone, purpose, message, time, String(userId)).run();
  await sendText(env, chatId, "✅ Pengingat tersimpan.\nID: " + id + "\nKontak: " + phone + "\nTujuan: " + purpose + "\nJam: " + time + " WIB\nSistem akan mengirim setelah jam jadwal tercapai pada hari ini.", { reply_markup: kb() });
  return true;
}
export async function handleWaDailyReminderCallback(env, query, chatId, admin) {
  const d = String(query?.data || "");
  if (!d.startsWith("wa_daily_")) return false;
  if (!admin) { await answerCallback(env, query.id, "Khusus administrator.", true); return true; }
  await ensureTable(env);
  if (d === "wa_daily_menu") {
    await answerCallback(env, query.id);
    await sendText(env, chatId, "🔔 *Pengingat WhatsApp Harian*\\n\\nAtur pesan otomatis yang dikirim setiap hari ke masing-masing kontak sesuai tujuan dan jadwal.\\n\\nPilih tindakan berikut:", { parse_mode: "Markdown", reply_markup: kb() });
    return true;
  }
  if (d === "wa_daily_add") {
    const uid = String(query?.from?.id || chatId);
    await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind("admin_state_" + uid, "awaiting_wa_daily_add").run();
    await answerCallback(env, query.id, "Isi detail pengingat");
    await sendText(env, chatId, "Kirim: Nomor WA | HH:MM | Tujuan | Isi pesan\nKetik /cancel untuk batal.");
    return true;
  }
  if (d === "wa_daily_list") { await answerCallback(env, query.id, "Memuat daftar"); await list(env, chatId); return true; }
  const t = d.match(/^wa_daily_toggle_(wd_[a-z0-9]+)$/i), x = d.match(/^wa_daily_delete_(wd_[a-z0-9]+)$/i);
  if (t) {
    const row = await env.DB.prepare("SELECT is_active FROM wa_daily_reminders WHERE id=?").bind(t[1]).first();
    if (row) await env.DB.prepare("UPDATE wa_daily_reminders SET is_active=?,updated_at=datetime('now') WHERE id=?").bind(row.is_active ? 0 : 1, t[1]).run();
    await answerCallback(env, query.id, "Status diperbarui");
    await list(env, chatId);
    return true;
  }
  if (x) {
    await env.DB.prepare("DELETE FROM wa_daily_reminders WHERE id=?").bind(x[1]).run();
    await answerCallback(env, query.id, "Pengingat dihapus");
    await list(env, chatId);
    return true;
  }
  return false;
}
export async function runWaDailyRemindersCron(env, { sendWaFn, nowMs = Date.now() } = {}) {
  if (!env?.DB || typeof sendWaFn !== "function") return { checked: 0, sent: 0, failed: 0 };
  await ensureTable(env);
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(nowMs));
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  const today = p.year + "-" + p.month + "-" + p.day;
  const minute = Number(p.hour) * 60 + Number(p.minute);
  const q = await env.DB.prepare("SELECT * FROM wa_daily_reminders WHERE is_active=1 AND (last_sent_date IS NULL OR last_sent_date<>?) ORDER BY send_time ASC").bind(today).all();
  let sent = 0, failed = 0, attempted = 0;
  for (const r of q.results || []) {
    const a = String(r.send_time || "").split(":").map(Number);
    if (a.length !== 2 || !Number.isInteger(a[0]) || !Number.isInteger(a[1])) continue;
    const due = a[0] * 60 + a[1];
    // Cron boleh terlambat: kirim pengingat yang sudah jatuh tempo kapan pun pada hari yang sama.
    if (minute < due) continue;
    // Atomic claim: mencegah dua eksekusi Cron mengirim pengingat yang sama bersamaan.
    const claim = await env.DB.prepare("UPDATE wa_daily_reminders SET last_attempt_at=datetime('now'),last_status='sending',last_error=NULL WHERE id=? AND is_active=1 AND (last_attempt_at IS NULL OR last_attempt_at<datetime('now','-4 minutes')) AND (last_sent_date IS NULL OR last_sent_date<>?)").bind(r.id, today).run();
    if (!(claim.meta?.changes > 0)) continue;
    attempted++;
    let ok = false, error = "Gateway WhatsApp gagal mengirim";
    try {
      ok = Boolean(await sendWaFn(r.phone, r.message));
    } catch (e) {
      error = String(e?.message || e || error).slice(0, 500);
    }
    if (ok) {
      await env.DB.prepare("UPDATE wa_daily_reminders SET last_sent_date=?,last_status='sent',last_error=NULL,updated_at=datetime('now') WHERE id=?").bind(today, r.id).run();
      sent++;
    } else {
      await env.DB.prepare("UPDATE wa_daily_reminders SET last_status='failed',last_error=?,updated_at=datetime('now') WHERE id=?").bind(error, r.id).run();
      failed++;
    }
  }
  return { checked: (q.results || []).length, attempted, sent, failed };
}
