import { sendText, answerCallback } from "./telegram.js";

const PRAYERS = [
  { key: "Fajr", label: "Subuh", icon: "🌅" },
  { key: "Dhuhr", label: "Dzuhur", icon: "☀️" },
  { key: "Asr", label: "Ashar", icon: "🌤️" },
  { key: "Maghrib", label: "Maghrib", icon: "🌇" },
  { key: "Isha", label: "Isya", icon: "🌙" }
];
const TIMEZONES = new Set(["Asia/Jakarta", "Asia/Makassar", "Asia/Jayapura"]);
const MAX_RECIPIENTS_PER_CRON = 100;
const PRAYER_CRON_CONCURRENCY = 10;
const PRAYER_GRACE_MINUTES = 10;

export function classifyPrayerWaHttpStatus(status) {
  const code = Number(status);
  // Preserve the WhatsApp gateway's explicit rejection policy.
  return code >= 400 && code < 500 && ![408, 425].includes(code) ? "retryable" : "unknown";
}

export function classifyPrayerTelegramHttpStatus(status) {
  const code = Number(status);
  // Telegram 429 explicitly rejects a rate-limited request; most other 4xx
  // responses (400 chat not found, 401 token, 403 bot blocked) are permanent.
  if (code === 429) return "retryable";
  if (code >= 400 && code < 500 && ![408, 425].includes(code)) return "rejected";
  // Timeouts, early-data errors and server errors may have an unknown outcome.
  return "unknown";
}

export function isPrayerReminderDue(nowMinute, prayerMinute, graceMinutes = PRAYER_GRACE_MINUTES) {
  return Number.isFinite(nowMinute) && Number.isFinite(prayerMinute) && nowMinute >= prayerMinute && nowMinute - prayerMinute <= graceMinutes;
}

export function isValidIndonesiaCoordinatesAndTimezone(latitude, longitude, timezone) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -11.5 || latitude > 6.5 || longitude < 94 || longitude > 141.5) return false;
  // Approximate longitudinal bands for the three Indonesian civil-time zones.
  // These bands catch obvious mismatches (e.g. Tasikmalaya entered as WITA),
  // but are not a substitute for an authoritative timezone-boundary polygon dataset.
  if (timezone === "Asia/Jakarta") return longitude < 115;
  // The WITA/WIT transition is farther east than 125°E; this coarse cutoff
  // avoids rejecting eastern Sulawesi but is not an authoritative boundary polygon.
  if (timezone === "Asia/Makassar") return longitude >= 115 && longitude < 126;
  if (timezone === "Asia/Jayapura") return longitude >= 126;
  return false;
}

export function getLatePrayerDeliveryState(previous = {}) {
  const keep = value => value === true || ["pending", "unknown", "retryable", "rejected", "skipped"].includes(value) ? value : "skipped";
  return { wa: keep(previous.wa), telegram: keep(previous.telegram), skipped: true };
}

export function getLocalDateParts(nowMs = Date.now(), timeZone = "Asia/Jakarta") {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(nowMs));
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return { date: p.year + "-" + p.month + "-" + p.day, apiDate: p.day + "-" + p.month + "-" + p.year, minute: Number(p.hour) * 60 + Number(p.minute) };
}

export function parsePrayerTimings(raw) {
  const result = {};
  for (const prayer of PRAYERS) {
    const match = String(raw?.[prayer.key] || "").match(/^(\d{1,2}):(\d{2})(?=\s|$)/);
    if (!match) throw new Error("Jadwal " + prayer.label + " tidak valid.");
    const hour = Number(match[1]), minute = Number(match[2]);
    if (hour > 23 || minute > 59) throw new Error("Jam " + prayer.label + " di luar rentang.");
    result[prayer.key] = hour * 60 + minute;
  }
  return result;
}


export function normalizeCachedPrayerTimings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const result = {};
  for (const prayer of PRAYERS) {
    const value = raw[prayer.key];
    if (!Number.isInteger(value) || value < 0 || value > 1439) return null;
    result[prayer.key] = value;
  }
  return result;
}

export function summarizeUnresolvedPrayerDeliveries(raw) {
  let delivery;
  try { delivery = typeof raw === "string" ? JSON.parse(raw || "{}") : (raw || {}); } catch { return []; }
  const unresolved = [];
  for (const [date, prayers] of Object.entries(delivery)) {
    for (const prayer of PRAYERS) {
      const state = prayers?.[prayer.key];
      for (const channel of ["wa", "telegram"]) {
        const status = state?.[channel];
        if (["pending", "unknown", "retryable", "rejected"].includes(status)) {
          unresolved.push(date + " " + prayer.label + " " + (channel === "wa" ? "WhatsApp" : "Telegram") + ": " + status);
        }
      }
    }
  }
  return unresolved;
}

async function ensureTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS prayer_reminders (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, telegram_chat_id TEXT NOT NULL,
    latitude REAL NOT NULL, longitude REAL NOT NULL, timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta',
    method INTEGER NOT NULL DEFAULT 20, school INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1,
    prayer_date TEXT, prayer_times_json TEXT, sent_json TEXT NOT NULL DEFAULT '{}',
    last_attempt_key TEXT, last_attempt_at TEXT, last_status TEXT, last_error TEXT, last_processed_at TEXT, last_processed_seq INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run();
  await env.DB.prepare("ALTER TABLE prayer_reminders ADD COLUMN last_processed_at TEXT").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE prayer_reminders ADD COLUMN last_processed_seq INTEGER NOT NULL DEFAULT 0").run().catch(() => {});
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_prayer_reminders_active ON prayer_reminders(is_active, timezone)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_prayer_reminders_rotation_seq ON prayer_reminders(is_active, last_processed_seq, id)").run();
}

function normalizePhone(raw) {
  let phone = String(raw || "").replace(/\D/g, "");
  if (phone.startsWith("0")) phone = "62" + phone.slice(1);
  return phone;
}
function keyboard() {
  return { inline_keyboard: [
    [{ text: "➕ Tambah Penerima", callback_data: "prayer_reminders_add" }, { text: "📋 Daftar", callback_data: "prayer_reminders_list" }],
    [{ text: "📱 Kembali ke Kelola WhatsApp", callback_data: "menu_whatsapp" }]
  ] };
}
async function listRecipients(env, chatId) {
  const q = await env.DB.prepare("SELECT * FROM prayer_reminders ORDER BY is_active DESC,name ASC LIMIT 50").all();
  const rows = q.results || [];
  if (!rows.length) { await sendText(env, chatId, "Belum ada penerima pengingat sholat otomatis.", { reply_markup: keyboard() }); return; }
  for (const row of rows) {
    const unresolved = summarizeUnresolvedPrayerDeliveries(row.sent_json);
    const unresolvedText = unresolved.length ? "\n⚠️ Perlu pemeriksaan manual:\n" + unresolved.slice(0, 5).join("\n") : "";
    const body = "🕌 Penerima #" + row.id + "\n" + (row.is_active ? "🟢 Aktif" : "⏸ Dijeda") +
      "\nNama: " + row.name + "\nWhatsApp: +" + row.phone + "\nTelegram Chat ID: " + row.telegram_chat_id +
      "\nLokasi: " + row.latitude + ", " + row.longitude + "\nZona waktu: " + row.timezone +
      "\nMetode: " + row.method + " • Mazhab: " + (row.school === 1 ? "Hanafi" : "Syafi'i") +
      "\nPengiriman terakhir: " + (row.last_status || "Belum ada pengiriman") +
      (row.last_error ? "\nDetail: " + String(row.last_error).slice(0, 240) : "") + unresolvedText;
    await sendText(env, chatId, body, { reply_markup: { inline_keyboard: [[
      { text: row.is_active ? "⏸ Jeda" : "▶️ Aktifkan", callback_data: "prayer_toggle_" + row.id },
      { text: "🗑 Hapus", callback_data: "prayer_delete_" + row.id }
    ]] } });
  }
  await sendText(env, chatId, "Kelola penerima pengingat sholat:", { reply_markup: keyboard() });
}

export async function handlePrayerReminderCommand(env, chatId, userId, rawText, admin) {
  if (!admin) { await sendText(env, chatId, "Fitur ini khusus administrator."); return; }
  await ensureTable(env);
  const rest = String(rawText || "").replace(/^\/sholat\b/i, "").trim();
  const sub = rest.toLowerCase();
  if (!sub || sub === "menu") {
    await sendText(env, chatId, "🕌 Pengingat Waktu Sholat Otomatis\n\nMengirim pengingat ke WhatsApp dan Telegram setiap penerima berdasarkan koordinat lokasi.\n\n/sholat tambah\n/sholat daftar\n/sholat jeda ID\n/sholat aktif ID\n/sholat hapus ID\n\nSemua lima waktu sholat aktif secara default.", { reply_markup: keyboard() });
    return;
  }
  if (["daftar", "list"].includes(sub)) { await listRecipients(env, chatId); return; }
  if (["tambah", "add"].includes(sub)) {
    await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind("admin_state_" + userId, "awaiting_prayer_reminder_add").run();
    await sendText(env, chatId, "Kirim 8 data dipisahkan tanda | :\nNama | Nomor WA | Telegram Chat ID | Latitude | Longitude | Zona Waktu | Metode | Mazhab\n\nContoh: Budi | 081234567890 | 123456789 | -7.3274 | 108.2207 | Asia/Jakarta | 20 | 0\n\nZona waktu: Asia/Jakarta, Asia/Makassar, Asia/Jayapura. Metode 20 = Kemenag RI; mazhab 0 = Syafi'i, 1 = Hanafi. Chat ID harus akun pribadi yang sudah /start bot. Grup tidak didukung. Ketik /cancel untuk batal.");
    return;
  }
  const parts = rest.split(/\s+/), action = (parts[0] || "").toLowerCase(), id = parts[1] || "";
  if (!/^[a-z0-9_-]{4,40}$/i.test(id)) { await sendText(env, chatId, "ID tidak valid. Gunakan /sholat daftar."); return; }
  if (["hapus", "delete"].includes(action)) {
    await env.DB.prepare("DELETE FROM prayer_reminders WHERE id=?").bind(id).run();
    await sendText(env, chatId, "Penerima pengingat #" + id + " dihapus."); return;
  }
  if (["jeda", "pause", "aktif", "lanjut", "resume"].includes(action)) {
    const active = ["aktif", "lanjut", "resume"].includes(action) ? 1 : 0;
    await env.DB.prepare("UPDATE prayer_reminders SET is_active=?,updated_at=datetime('now') WHERE id=?").bind(active, id).run();
    await sendText(env, chatId, active ? "Pengingat sholat diaktifkan." : "Pengingat sholat dijeda."); return;
  }
  await sendText(env, chatId, "Perintah tidak dikenali. Gunakan /sholat.");
}

export async function handlePrayerReminderInput(env, chatId, userId, rawText) {
  const raw = String(rawText || "").trim();
  if (raw === "/cancel") { await sendText(env, chatId, "Penambahan penerima dibatalkan."); return true; }
  const f = raw.split("|").map(x => x.trim());
  if (f.length !== 8) { await sendText(env, chatId, "Harus tepat 8 kolom dipisahkan |. Sesi tetap aktif."); return false; }
  const [name, rawPhone, telegramId, rawLat, rawLon, timezone, rawMethod, rawSchool] = f;
  const phone = normalizePhone(rawPhone), lat = Number(rawLat), lon = Number(rawLon), method = Number(rawMethod), school = Number(rawSchool);
  if (!name || name.length > 80) { await sendText(env, chatId, "Nama wajib diisi (maksimal 80 karakter)."); return false; }
  if (!/^\d{10,15}$/.test(phone)) { await sendText(env, chatId, "Nomor WhatsApp tidak valid."); return false; }
  if (!/^\d{1,20}$/.test(telegramId) || /^0+$/.test(telegramId)) { await sendText(env, chatId, "Telegram Chat ID harus berupa ID akun pribadi berupa angka positif. Grup tidak didukung."); return false; }
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) { await sendText(env, chatId, "Koordinat latitude/longitude tidak valid."); return false; }
  if (!TIMEZONES.has(timezone)) { await sendText(env, chatId, "Zona waktu harus Asia/Jakarta, Asia/Makassar, atau Asia/Jayapura."); return false; }
  if (!isValidIndonesiaCoordinatesAndTimezone(lat, lon, timezone)) { await sendText(env, chatId, "Koordinat harus berada dalam rentang wilayah Indonesia dan zona waktu harus didukung."); return false; }
  if (!Number.isInteger(method) || method < 0 || method > 23 || ![0, 1].includes(school)) { await sendText(env, chatId, "Metode harus angka 0–23 dan mazhab 0 (Syafi'i) atau 1 (Hanafi)."); return false; }
  await ensureTable(env);
  const randomSuffix = Math.floor(Math.random() * 0x100000).toString(36).padStart(4, "0");
  const id = "pr_" + Date.now().toString(36) + randomSuffix;
  await env.DB.prepare("INSERT INTO prayer_reminders(id,name,phone,telegram_chat_id,latitude,longitude,timezone,method,school,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .bind(id, name, phone, telegramId, lat, lon, timezone, method, school, String(userId)).run();
  await sendText(env, chatId, "✅ Penerima tersimpan.\nID: " + id + "\nNama: " + name + "\nWA: +" + phone + "\nTelegram: " + telegramId + "\nLokasi: " + lat + ", " + lon + "\nZona waktu: " + timezone + "\nMetode: " + method + " • Mazhab: " + (school === 1 ? "Hanafi" : "Syafi'i") + "\n\nJadwal lima waktu dihitung otomatis setiap hari.", { reply_markup: keyboard() });
  return true;
}

export async function handlePrayerReminderCallback(env, query, chatId, admin) {
  const data = String(query?.data || "");
  if (!data.startsWith("prayer_reminders_") && !data.startsWith("prayer_toggle_") && !data.startsWith("prayer_delete_")) return false;
  if (!admin) { await answerCallback(env, query.id, "Khusus administrator.", true); return true; }
  await ensureTable(env);
  if (data === "prayer_reminders_menu") {
    await answerCallback(env, query.id);
    await sendText(env, chatId, "🕌 Pengingat Waktu Sholat Otomatis\n\nAtur penerima individual untuk WhatsApp dan Telegram.", { reply_markup: keyboard() }); return true;
  }
  if (data === "prayer_reminders_add") {
    const uid = String(query?.from?.id || chatId);
    await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind("admin_state_" + uid, "awaiting_prayer_reminder_add").run();
    await answerCallback(env, query.id, "Isi data penerima");
    await sendText(env, chatId, "Kirim 8 kolom: Nama | Nomor WA | Telegram Chat ID | Latitude | Longitude | Zona Waktu | Metode | Mazhab\nContoh: Budi | 081234567890 | 123456789 | -7.3274 | 108.2207 | Asia/Jakarta | 20 | 0\nKetik /cancel untuk batal."); return true;
  }
  if (data === "prayer_reminders_list") { await answerCallback(env, query.id, "Memuat daftar"); await listRecipients(env, chatId); return true; }
  const toggle = data.match(/^prayer_toggle_(pr_[a-z0-9]+)$/i), remove = data.match(/^prayer_delete_(pr_[a-z0-9]+)$/i);
  if (toggle) {
    const row = await env.DB.prepare("SELECT is_active FROM prayer_reminders WHERE id=?").bind(toggle[1]).first();
    if (row) await env.DB.prepare("UPDATE prayer_reminders SET is_active=?,updated_at=datetime('now') WHERE id=?").bind(row.is_active ? 0 : 1, toggle[1]).run();
    await answerCallback(env, query.id, "Status diperbarui"); await listRecipients(env, chatId); return true;
  }
  if (remove) {
    await env.DB.prepare("DELETE FROM prayer_reminders WHERE id=?").bind(remove[1]).run();
    await answerCallback(env, query.id, "Penerima dihapus"); await listRecipients(env, chatId); return true;
  }
  return false;
}

export function buildPrayerTimingsUrl(row, dateInfo) {
  const url = new URL("https://api.aladhan.com/v1/timings/" + dateInfo.apiDate);
  url.searchParams.set("latitude", String(row.latitude));
  url.searchParams.set("longitude", String(row.longitude));
  url.searchParams.set("method", String(row.method));
  url.searchParams.set("school", String(row.school));
  url.searchParams.set("timezonestring", row.timezone);
  return url;
}

async function getPrayerTimes(env, row, dateInfo) {
  if (row.prayer_date === dateInfo.date && row.prayer_times_json) {
    try {
      const cached = normalizeCachedPrayerTimings(JSON.parse(row.prayer_times_json));
      if (cached) return cached;
      console.warn("Invalid cached prayer timings; refreshing schedule:", row.id);
    } catch {
      console.warn("Unreadable cached prayer timings; refreshing schedule:", row.id);
    }
  }
  const url = buildPrayerTimingsUrl(row, dateInfo);
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Penyedia jadwal sholat HTTP " + response.status);
  const payload = await response.json();
  if (payload?.code !== 200 || !payload?.data?.timings) throw new Error("Respons jadwal sholat tidak lengkap.");
  const returnedTimezone = payload?.data?.meta?.timezone;
  if (returnedTimezone && returnedTimezone !== row.timezone) throw new Error("Zona waktu API tidak cocok: " + returnedTimezone + " (diminta " + row.timezone + ").");
  const timings = parsePrayerTimings(payload.data.timings);
  await env.DB.prepare("UPDATE prayer_reminders SET prayer_date=?,prayer_times_json=?,updated_at=datetime('now') WHERE id=?").bind(dateInfo.date, JSON.stringify(timings), row.id).run();
  return timings;
}

export async function processWithConcurrency(items, limit, worker) {
  let next = 0;
  const count = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: count }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
    }
  }));
}

export async function runPrayerRemindersCron(env, { sendWaFn, sendTelegramFn, nowMs = Date.now() } = {}) {
  if (!env?.DB || typeof sendWaFn !== "function" || typeof sendTelegramFn !== "function") return { checked: 0, attempted: 0, sent: 0, failed: 0 };
  await ensureTable(env);
  const q = await env.DB.prepare("SELECT * FROM prayer_reminders WHERE is_active=1 ORDER BY COALESCE(last_processed_seq, 0) ASC, id ASC LIMIT " + MAX_RECIPIENTS_PER_CRON).all();
  let attempted = 0, sent = 0, failed = 0;
  await processWithConcurrency(q.results || [], PRAYER_CRON_CONCURRENCY, async (row) => {
    try {
      const dateInfo = getLocalDateParts(nowMs, row.timezone);
      const timings = await getPrayerTimes(env, row, dateInfo);
      let delivery;
      try { delivery = JSON.parse(row.sent_json || "{}"); } catch { delivery = {}; }
      for (const oldDate of Object.keys(delivery)) if (oldDate !== dateInfo.date) delete delivery[oldDate];
      const todayState = delivery[dateInfo.date] || {};
      for (const prayer of PRAYERS) {
        if (dateInfo.minute < timings[prayer.key]) continue;
        const key = dateInfo.date + ":" + prayer.key;
        const previous = todayState[prayer.key] || {};
        // "unknown" means the gateway call may have succeeded but its response
        // was lost. Never resend automatically: that would create duplicates.
        const current = {
          wa: previous.wa === true ? true : (["unknown", "pending", "skipped", "rejected"].includes(previous.wa) ? previous.wa : (previous.wa === "retryable" ? "retryable" : false)),
          telegram: previous.telegram === true ? true : (["unknown", "pending", "skipped", "rejected"].includes(previous.telegram) ? previous.telegram : (previous.telegram === "retryable" ? "retryable" : false))
        };
        if ([true, "skipped"].includes(current.wa) && [true, "skipped"].includes(current.telegram)) continue;
        if (!isPrayerReminderDue(dateInfo.minute, timings[prayer.key])) {
          todayState[prayer.key] = getLatePrayerDeliveryState(current);
          delivery[dateInfo.date] = todayState;
          await env.DB.prepare("UPDATE prayer_reminders SET sent_json=?,last_status=?,updated_at=datetime('now') WHERE id=?")
            .bind(JSON.stringify(delivery), "skipped late " + prayer.label, row.id).run();
          continue;
        }
        const claim = await env.DB.prepare("UPDATE prayer_reminders SET last_attempt_key=?,last_attempt_at=datetime('now'),last_status='sending',last_error=NULL WHERE id=? AND is_active=1 AND (last_attempt_key IS NULL OR last_attempt_key<>? OR last_attempt_at<datetime('now','-4 minutes'))").bind(key, row.id, key).run();
        if (!(claim.meta?.changes > 0)) continue;
        attempted++;
        const hour = String(Math.floor(timings[prayer.key] / 60)).padStart(2, "0");
        const minute = String(timings[prayer.key] % 60).padStart(2, "0");
        const message = prayer.icon + " Waktu Sholat " + prayer.label + "\n\nAssalamu'alaikum " + row.name + ". Waktu " + prayer.label + " telah tiba.\n\n📍 Lokasi: " + row.latitude + ", " + row.longitude + "\n🕒 Jadwal: " + hour + ":" + minute + " (" + row.timezone.replace("Asia/", "") + ")\n\nMari tunaikan sholat tepat waktu. Semoga Allah menerima ibadah kita.";
        const errors = [];
        const deliveries = [];
        if (current.wa === false || current.wa === "retryable") { current.wa = "pending"; deliveries.push(["WhatsApp", () => sendWaFn(row.phone, message)]); }
        if (current.telegram === false || current.telegram === "retryable") { current.telegram = "pending"; deliveries.push(["Telegram", () => sendTelegramFn(row.telegram_chat_id, message)]); }
        // Persist the in-flight marker before contacting external gateways.
        // A Worker crash after gateway acceptance will remain "unknown"/pending
        // rather than being blindly resent on the next Cron execution.
        todayState[prayer.key] = current;
        delivery[dateInfo.date] = todayState;
        await env.DB.prepare("UPDATE prayer_reminders SET sent_json=?,last_status=?,updated_at=datetime('now') WHERE id=?")
          .bind(JSON.stringify(delivery), "sending " + prayer.label, row.id).run();
        const outcomes = await Promise.allSettled(deliveries.map(([, send]) => send()));
        for (let i = 0; i < outcomes.length; i++) {
          const channel = deliveries[i][0];
          const outcome = outcomes[i];
          if (outcome.status === "fulfilled" && outcome.value !== false && outcome.value != null && outcome.value?.status !== "retryable") {
            if (channel === "WhatsApp") current.wa = true;
            if (channel === "Telegram") current.telegram = true;
          } else {
            const reason = outcome.status === "rejected" ? outcome.reason : new Error("Kanal menolak pengiriman");
            // Explicit HTTP 4xx rejection is safe to retry within the grace window.
            // Network errors and 5xx responses remain ambiguous to avoid duplicates.
            const status = Number(reason?.status);
            const channelState = outcome.status === "fulfilled" && outcome.value?.status
              ? outcome.value.status
              : channel === "Telegram"
                ? classifyPrayerTelegramHttpStatus(status)
                : (status >= 400 && status < 500 && ![408, 425].includes(status) ? "retryable" : "unknown");
            const nextState = ["retryable", "rejected"].includes(channelState) ? channelState : "unknown";
            if (channel === "WhatsApp") current.wa = nextState;
            if (channel === "Telegram") current.telegram = nextState;
            errors.push(channel + ": " + String(reason?.message || reason).slice(0, 180));
          }
        }
        todayState[prayer.key] = current;
        delivery[dateInfo.date] = todayState;
        await env.DB.prepare("UPDATE prayer_reminders SET sent_json=?,last_status=?,last_error=?,updated_at=datetime('now') WHERE id=?")
          .bind(JSON.stringify(delivery), current.wa === true && current.telegram === true ? "sent " + prayer.label : "partial/unknown " + prayer.label, errors.join("; ").slice(0, 500) || null, row.id).run();
        if (current.wa === true && current.telegram === true) sent++; else failed++;
      }
      await env.DB.prepare("UPDATE prayer_reminders SET last_processed_at=strftime('%Y-%m-%d %H:%M:%f','now'), last_processed_seq=(SELECT COALESCE(MAX(last_processed_seq),0)+1 FROM prayer_reminders) WHERE id=?").bind(row.id).run();
    } catch (error) {
      failed++;
      await env.DB.prepare("UPDATE prayer_reminders SET last_processed_at=strftime('%Y-%m-%d %H:%M:%f','now'), last_processed_seq=(SELECT COALESCE(MAX(last_processed_seq),0)+1 FROM prayer_reminders),last_status='schedule_error',last_error=?,updated_at=datetime('now') WHERE id=?").bind(String(error?.message || error).slice(0, 500), row.id).run().catch(() => {});
      console.error("Prayer reminder processing failed:", row.id, error);
    }
  });
  return { checked: (q.results || []).length, limit: MAX_RECIPIENTS_PER_CRON, concurrency: PRAYER_CRON_CONCURRENCY, attempted, sent, failed };
}
