import { telegram, sendText, sendVideo } from "./telegram.js";
import { getGeminiKeyPool } from "./gemini.js";

const MAX_TELEGRAM_UPLOAD = 20 * 1024 * 1024;
const JOB_HEARTBEAT_TIMEOUT_MS = 2 * 60 * 1000;

const AUTO_CLIPPER_COMMANDS = [
  { command: "clip", description: "Buat klip otomatis dari video atau YouTube" },
  { command: "clipstatus", description: "Lihat status pekerjaan Auto Clipper" },
  { command: "clipcancel", description: "Batalkan pekerjaan yang masih menunggu" },
  { command: "clipretry", description: "Ulangi pekerjaan Auto Clipper yang gagal" },
  { command: "clipdelete", description: "Hapus riwayat pekerjaan Auto Clipper" },
  { command: "cliphelp", description: "Panduan penggunaan AI Auto Clipper" }
];

export function mergeAutoClipperCommands(existing = []) {
  const commands = new Map();
  for (const item of Array.isArray(existing) ? existing : []) {
    if (item && /^[a-z0-9_]{1,32}$/.test(String(item.command || "")) && typeof item.description === "string") {
      commands.set(item.command, { command: item.command, description: item.description });
    }
  }
  for (const item of AUTO_CLIPPER_COMMANDS) commands.set(item.command, item);
  if (commands.size > 100) throw new Error("Menu perintah Telegram sudah mencapai batas 100 perintah.");
  return [...commands.values()];
}

async function ensureClipperTables(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS auto_clipper_jobs (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_value TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      error TEXT
    )
  `).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_auto_clipper_jobs_status ON auto_clipper_jobs(status, created_at)").run();
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

export function getTelegramVideoMedia(message) {
  return message?.video || (
    message?.document && /^video\//i.test(String(message.document.mime_type || ""))
      ? message.document
      : null
  );
}

function isYouTubeUrl(value) {
  try {
    const url = new URL(value);
    return ["youtube.com", "www.youtube.com", "youtu.be", "m.youtube.com"].includes(url.hostname.toLowerCase());
  } catch { return false; }
}

const MAX_ACTIVE_JOBS_PER_CHAT = 3;

async function enqueue(env, { chatId, userId, sourceType, sourceValue }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  // A single conditional INSERT avoids a COUNT-then-INSERT race between webhook updates.
  const result = await env.DB.prepare(`
    INSERT INTO auto_clipper_jobs(id,chat_id,user_id,source_type,source_value,status,created_at,updated_at)
    SELECT ?,?,?,?,?, 'queued',?,?
    WHERE (
      SELECT COUNT(*) FROM auto_clipper_jobs
      WHERE user_id=? AND chat_id=? AND status IN ('queued','processing')
    ) < ?
  `).bind(
    id, String(chatId), String(userId), sourceType, sourceValue, now, now,
    String(userId), String(chatId), MAX_ACTIVE_JOBS_PER_CHAT
  ).run();
  return result.meta?.changes ? id : null;
}

async function sendQueueLimitMessage(env, chatId) {
  await sendText(env, chatId,
    "Antrean Anda sudah mencapai batas 3 pekerjaan yang masih menunggu atau diproses. Periksa /clipstatus, lalu tunggu hingga ada pekerjaan selesai sebelum mengirim video baru."
  );
}

export function hasValidTelegramWebhookSecret(request, env) {
  const expected = String(env.TELEGRAM_WEBHOOK_SECRET || "");
  const supplied = String(request.headers.get("x-telegram-bot-api-secret-token") || "");
  return Boolean(expected && supplied && supplied === expected);
}

function safeJobError(value) {
  return String(value || "")
    .replace(/bot\d{6,}:[A-Za-z0-9_-]+/g, "[token disamarkan]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[API key disamarkan]")
    .replace(/([?&]key=)[^&\s]+/gi, "$1[disamarkan]")
    .replace(/Bearer\s+[^\s]+/gi, "Bearer [disamarkan]")
    .replace(/https?:\/\/[^\s]+/g, "[alamat layanan]")
    .slice(0, 500);
}
export async function handleAutoClipperTelegramWebhook(request, env) {
  if (!env.DB || !env.TELEGRAM_BOT_TOKEN) return null;
  const url = new URL(request.url);
  if (url.pathname !== "/webhook" || request.method !== "POST") return null;
  // Jika tidak valid, teruskan ke handler utama agar ia mengembalikan 403.
  if (!hasValidTelegramWebhookSecret(request, env)) return null;
  // Pastikan antrean D1 siap saat update Telegram pertama kali masuk.
  await ensureClipperTables(env);
  let update;
  try { update = await request.clone().json(); } catch { return null; }
  const message = update?.message;
  if (!message?.chat?.id || !message?.from?.id) return null;
  const chatId = message.chat.id;
  const userId = message.from.id;
  const text = String(message.text || message.caption || "").trim();

  if (/^\/clipmenu(?:@\w+)?(?:\s|$)/i.test(text)) {
    const adminIds = String(env.ADMIN_TELEGRAM_IDS || "").split(",").map(value => value.trim()).filter(Boolean);
    if (!adminIds.includes(String(userId))) {
      await sendText(env, chatId, "Perintah /clipmenu hanya dapat dijalankan oleh administrator bot.");
      return json({ ok: true, autoClipper: true, command: "clipmenu", denied: true });
    }
    try {
      const scope = { type: "all_private_chats" };
      const senderLanguage = String(message.from.language_code || "").split("-")[0].toLowerCase();
      const languageCodes = [...new Set(["id", senderLanguage].filter(code => /^[a-z]{2}$/.test(code)))];
      const registered = [];

      // Telegram prioritizes language-specific command lists over the language-neutral
      // list for the same scope. Register both so Indonesian clients do not inherit
      // a stale list configured through BotFather or an earlier deployment.
      for (const languageCode of languageCodes) {
        const params = { scope, language_code: languageCode };
        const existing = await telegram(env, "getMyCommands", params);
        const commands = mergeAutoClipperCommands(existing);
        await telegram(env, "setMyCommands", { ...params, commands });
        registered.push({ language_code: languageCode, count: commands.length });
      }

      // Keep a language-neutral fallback for private chats whose language has no
      // dedicated command list.
      const existing = await telegram(env, "getMyCommands", { scope });
      const commands = mergeAutoClipperCommands(existing);
      await telegram(env, "setMyCommands", { scope, commands });
      registered.push({ language_code: null, count: commands.length });

      await sendText(env, chatId, "✅ Menu perintah Telegram berhasil diperbarui untuk bahasa Indonesia dan bahasa akun Anda. Buka daftar perintah (ikon /) untuk melihat menu Auto Clipper.");
      return json({ ok: true, autoClipper: true, command: "clipmenu", registered });
    } catch (error) {
      console.error("Gagal memperbarui menu perintah Auto Clipper:", error?.message || error);
      await sendText(env, chatId, "⚠️ Menu perintah belum berhasil diperbarui. Silakan coba lagi beberapa saat nanti.");
      return json({ ok: false, autoClipper: true, command: "clipmenu" }, 502);
    }
  }

  if (/^\/cliphelp(?:@\w+)?(?:\s|$)/i.test(text)) {
    await sendText(env, chatId,
      "🎬 Panduan AI Auto Clipper\n\n" +
      "• /clip — mulai lalu kirim video Telegram (maks. 20 MB).\n" +
      "• /clip LINK_YOUTUBE — antrekan video YouTube.\n" +
      "• /clipstatus — lihat 5 pekerjaan terakhir.\n" +
      "• /clipmenu — perbarui menu perintah Telegram (khusus admin).\n" +
      "• /clipretry ID — antrekan ulang pekerjaan yang gagal.\n" +
      "• /clipcancel ID — batalkan pekerjaan yang masih menunggu.\n" +
      "• /clipdelete ID — hapus pekerjaan dari riwayat Anda.\n\n" +
      "Gunakan ID minimal 8 karakter dari /clipstatus. Pekerjaan yang sudah diproses tidak dapat dibatalkan. Worker Termux harus aktif agar antrean diproses."
    );
    return json({ ok: true, autoClipper: true, command: "cliphelp" });
  }

  if (/^\/clipstatus(?:@\w+)?(?:\s|$)/i.test(text)) {
    await env.DB.prepare(
      "UPDATE auto_clipper_jobs SET status='failed',error=?,updated_at=? WHERE status='processing' AND updated_at<?"
    ).bind("Worker Termux tidak mengirim heartbeat selama lebih dari 2 menit. Periksa Termux, lalu gunakan /clipretry jika ingin mencoba ulang.", Date.now(), Date.now() - JOB_HEARTBEAT_TIMEOUT_MS).run();
    const result = await env.DB.prepare(
      "SELECT id,status,error FROM auto_clipper_jobs WHERE user_id=? AND chat_id=? ORDER BY created_at DESC LIMIT 5"
    ).bind(String(userId), String(chatId)).all();
    const jobs = Array.isArray(result?.results) ? result.results : [];
    if (!jobs.length) {
      await sendText(env, chatId, "Belum ada pekerjaan Auto Clipper. Kirim /clip diikuti link YouTube atau kirim /clip lalu unggah video.");
    } else {
      const labels = {
        queued: "Menunggu antrean",
        processing: "Sedang diproses",
        completed: "Selesai",
        failed: "Gagal",
        cancelled: "Dibatalkan"
      };
      const lines = jobs.map(job => {
        const status = `• ${String(job.id).slice(0, 8)} — ${labels[job.status] || "Status tidak dikenal"}`;
        return job.status === "failed" && job.error
          ? `${status}\n  Penyebab: ${safeJobError(job.error)}`
          : status;
      });
      await sendText(env, chatId, "📋 Status 5 pekerjaan Auto Clipper terakhir:\n" + lines.join("\n"));
    }
    return json({ ok: true, autoClipper: true, command: "clipstatus" });
  }

  if (/^\/clipretry(?:@\w+)?(?:\s|$)/i.test(text)) {
    const requestedId = text.replace(/^\/clipretry(?:@\w+)?\s*/i, "").trim().toLowerCase();
    if (!/^[0-9a-f-]{8,36}$/.test(requestedId)) {
      await sendText(env, chatId, "Gunakan /clipretry diikuti ID pekerjaan minimal 8 karakter dari /clipstatus.");
      return json({ ok: true, autoClipper: true, command: "clipretry" });
    }
    const matches = await env.DB.prepare(
      "SELECT id,status,source_type,source_value FROM auto_clipper_jobs WHERE id LIKE ? AND user_id=? AND chat_id=? LIMIT 2"
    ).bind(requestedId + "%", String(userId), String(chatId)).all();
    const jobs = Array.isArray(matches?.results) ? matches.results : [];
    if (!jobs.length) {
      await sendText(env, chatId, "Pekerjaan tidak ditemukan pada akun/chat ini. Periksa ID dengan /clipstatus.");
    } else if (jobs.length > 1) {
      await sendText(env, chatId, "ID terlalu pendek dan cocok dengan beberapa pekerjaan. Gunakan lebih banyak karakter ID.");
    } else if (jobs[0].status !== "failed") {
      await sendText(env, chatId, "Hanya pekerjaan berstatus gagal yang dapat diantrekan ulang. Periksa /clipstatus.");
    } else {
      const id = await enqueue(env, {
        chatId, userId,
        sourceType: jobs[0].source_type,
        sourceValue: jobs[0].source_value
      });
      if (!id) {
        await sendQueueLimitMessage(env, chatId);
      } else {
        await sendText(env, chatId, `🔁 Pekerjaan gagal berhasil diantrekan ulang. ID baru: ${id.slice(0, 8)}`);
      }
    }
    return json({ ok: true, autoClipper: true, command: "clipretry" });
  }

  if (/^\/clipdelete(?:@\w+)?(?:\s|$)/i.test(text)) {
    const requestedId = text.replace(/^\/clipdelete(?:@\w+)?\s*/i, "").trim().toLowerCase();
    if (!/^[0-9a-f-]{8,36}$/.test(requestedId)) {
      await sendText(env, chatId, "Gunakan /clipdelete diikuti ID pekerjaan minimal 8 karakter dari /clipstatus.");
      return json({ ok: true, autoClipper: true, command: "clipdelete" });
    }
    const matches = await env.DB.prepare(
      "SELECT id FROM auto_clipper_jobs WHERE id LIKE ? AND user_id=? AND chat_id=? LIMIT 2"
    ).bind(requestedId + "%", String(userId), String(chatId)).all();
    const jobs = Array.isArray(matches?.results) ? matches.results : [];
    if (!jobs.length) {
      await sendText(env, chatId, "Pekerjaan tidak ditemukan pada akun/chat ini.");
    } else if (jobs.length > 1) {
      await sendText(env, chatId, "ID cocok dengan beberapa pekerjaan. Gunakan lebih banyak karakter ID.");
    } else {
      const result = await env.DB.prepare(
        "DELETE FROM auto_clipper_jobs WHERE id=? AND user_id=? AND chat_id=?"
      ).bind(jobs[0].id, String(userId), String(chatId)).run();
      await sendText(env, chatId, result.meta?.changes
        ? `Pekerjaan ${jobs[0].id.slice(0, 8)} berhasil dihapus dari riwayat.`
        : "Pekerjaan tidak ditemukan atau sudah berubah.");
    }
    return json({ ok: true, autoClipper: true, command: "clipdelete" });
  }

  if (/^\/clipcancel(?:@\w+)?(?:\s|$)/i.test(text)) {
    const requestedId = text.replace(/^\/clipcancel(?:@\w+)?\s*/i, "").trim().toLowerCase();
    if (!/^[0-9a-f-]{8,36}$/.test(requestedId)) {
      await sendText(env, chatId, "Gunakan /clipcancel diikuti ID pekerjaan (minimal 8 karakter), misalnya /clipcancel 1234abcd. Lihat ID melalui /clipstatus.");
      return json({ ok: true, autoClipper: true, command: "clipcancel" });
    }
    const matches = await env.DB.prepare(
      "SELECT id,status FROM auto_clipper_jobs WHERE id LIKE ? AND user_id=? AND chat_id=? LIMIT 2"
    ).bind(requestedId + "%", String(userId), String(chatId)).all();
    const jobs = Array.isArray(matches?.results) ? matches.results : [];
    if (!jobs.length) {
      await sendText(env, chatId, "Pekerjaan tidak ditemukan pada akun/chat ini. Periksa ID dengan /clipstatus.");
    } else if (jobs.length > 1) {
      await sendText(env, chatId, "ID terlalu pendek dan cocok dengan beberapa pekerjaan. Gunakan lebih banyak karakter ID.");
    } else if (jobs[0].status !== "queued") {
      await sendText(env, chatId, jobs[0].status === "processing"
        ? "Pekerjaan sudah diproses worker dan tidak dapat dibatalkan."
        : "Hanya pekerjaan yang masih menunggu antrean yang dapat dibatalkan.");
    } else {
      const result = await env.DB.prepare(
        "UPDATE auto_clipper_jobs SET status='cancelled',updated_at=? WHERE id=? AND user_id=? AND chat_id=? AND status='queued'"
      ).bind(Date.now(), jobs[0].id, String(userId), String(chatId)).run();
      await sendText(env, chatId, result.meta?.changes
        ? `Pekerjaan ${jobs[0].id.slice(0, 8)} berhasil dibatalkan.`
        : "Pekerjaan tidak berubah; mungkin sudah mulai diproses. Periksa kembali dengan /clipstatus.");
    }
    return json({ ok: true, autoClipper: true, command: "clipcancel" });
  }

  if (/^\/clip(?:@\w+)?(?:\s|$)/i.test(text)) {
    const arg = text.replace(/^\/clip(?:@\w+)?\s*/i, "").trim();
    if (arg) {
      if (!isYouTubeUrl(arg)) {
        await sendText(env, chatId, "Link harus berasal dari YouTube yang valid. Kirim /clip diikuti link YouTube.");
        return json({ ok: true, autoClipper: true });
      }
      const id = await enqueue(env, { chatId, userId, sourceType: "youtube", sourceValue: arg });
      if (!id) {
        await sendQueueLimitMessage(env, chatId);
        return json({ ok: true, autoClipper: true, queueLimit: true });
      }
      await sendText(env, chatId, `🎬 Permintaan clipping diterima. ID: ${id.slice(0, 8)}\nAI akan memilih momen terbaik secara otomatis dan mengirim klip ke chat ini.`);
      return json({ ok: true, autoClipper: true });
    }
    const attachedMedia = getTelegramVideoMedia(message);
    if (attachedMedia) {
      if (Number(attachedMedia.file_size || 0) > MAX_TELEGRAM_UPLOAD) {
        await sendText(env, chatId, "Video melebihi batas 20 MB untuk pengambilan file melalui Bot API. Gunakan link YouTube melalui /clip.");
        return json({ ok: true, autoClipper: true });
      }
      const id = await enqueue(env, { chatId, userId, sourceType: "telegram_file", sourceValue: attachedMedia.file_id });
      if (!id) {
        await sendQueueLimitMessage(env, chatId);
        return json({ ok: true, autoClipper: true, queueLimit: true });
      }
      await sendText(env, chatId, `🎬 Video diterima. AI mulai menganalisis. ID: ${id.slice(0, 8)}`);
      return json({ ok: true, autoClipper: true });
    }
    await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(`auto_clipper_waiting_${userId}`, String(chatId)).run();
    await sendText(env, chatId, "🎬 Silakan kirim video sebagai file atau video Telegram. Batas unduhan Bot API 20 MB.");
    return json({ ok: true, autoClipper: true });
  }

  const media = getTelegramVideoMedia(message);
  if (media) {
    const waiting = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(`auto_clipper_waiting_${userId}`).first();
    if (waiting?.value === String(chatId)) {
      const size = Number(media.file_size || 0);
      if (size > MAX_TELEGRAM_UPLOAD) {
        await sendText(env, chatId, "Video melebihi batas 20 MB untuk pengambilan file melalui Bot API. Gunakan link YouTube melalui /clip.");
        return json({ ok: true, autoClipper: true });
      }
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`auto_clipper_waiting_${userId}`).run();
      const id = await enqueue(env, { chatId, userId, sourceType: "telegram_file", sourceValue: media.file_id });
      if (!id) {
        await sendQueueLimitMessage(env, chatId);
        return json({ ok: true, autoClipper: true, queueLimit: true });
      }
      await sendText(env, chatId, `🎬 Video diterima. AI mulai menganalisis dan memilih momen terbaik. ID: ${id.slice(0, 8)}`);
      return json({ ok: true, autoClipper: true });
    }
  }
  return null;
}

function authorizedAgent(request, env) {
  const expected = String(env.CLIPPER_AGENT_TOKEN || "");
  const supplied = String(request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!expected || !supplied || supplied.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return diff === 0;
}

export async function handleAutoClipperAgentRoute(request, env, url) {
  if (!url.pathname.startsWith("/api/clipper/agent/")) return null;
  if (!env.DB) return json({ ok: false, error: "D1 tidak tersedia." }, 503);
  if (!authorizedAgent(request, env)) return json({ ok: false, error: "Unauthorized" }, 401);
  await ensureClipperTables(env);

  if (url.pathname === "/api/clipper/agent/gemini-keys" && request.method === "GET") {
    const keys = await getGeminiKeyPool(env);
    return json({ ok: true, keys }, 200);
  }

  if (url.pathname === "/api/clipper/agent/jobs" && request.method === "GET") {
    const now = Date.now();
    // A worker must renew its lease while processing. Expired leases become failed,
    // not queued, to avoid silently sending duplicate clips after an interrupted run.
    await env.DB.prepare(
      "UPDATE auto_clipper_jobs SET status='failed',error=?,updated_at=? WHERE status='processing' AND updated_at<?"
    ).bind("Worker Termux tidak mengirim heartbeat selama lebih dari 2 menit. Periksa Termux, lalu gunakan /clipretry jika ingin mencoba ulang.", now, now - JOB_HEARTBEAT_TIMEOUT_MS).run();
    const row = await env.DB.prepare("SELECT * FROM auto_clipper_jobs WHERE status='queued' ORDER BY created_at LIMIT 1").first();
    if (!row) return json({ ok: true, job: null });
    const claim = await env.DB.prepare("UPDATE auto_clipper_jobs SET status='processing',updated_at=? WHERE id=? AND status='queued'")
      .bind(now, row.id).run();
    if (!claim.meta?.changes) return json({ ok: true, job: null });
    return json({ ok: true, job: { id: row.id, chatId: row.chat_id, userId: row.user_id, sourceType: row.source_type, sourceValue: row.source_value } });
  }

  if (url.pathname === "/api/clipper/agent/heartbeat" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const id = String(body?.jobId || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, error: "jobId tidak valid." }, 400);
    const now = Date.now();
    const result = await env.DB.prepare(
      "UPDATE auto_clipper_jobs SET updated_at=? WHERE id=? AND status='processing' AND updated_at>=?"
    ).bind(now, id, now - JOB_HEARTBEAT_TIMEOUT_MS).run();
    if (!result.meta?.changes) {
      await env.DB.prepare(
        "UPDATE auto_clipper_jobs SET status='failed',error=?,updated_at=? WHERE id=? AND status='processing' AND updated_at<?"
      ).bind("Worker Termux tidak mengirim heartbeat selama lebih dari 2 menit. Pekerjaan dihentikan untuk mencegah upload hasil kedaluwarsa.", now, id, now - JOB_HEARTBEAT_TIMEOUT_MS).run();
    }
    return json({ ok: true, renewed: Boolean(result.meta?.changes) });
  }

  if (url.pathname === "/api/clipper/agent/cleanup-list" && request.method === "GET") {
    // Only return IDs; Termux removes local folders only for confirmed completed jobs.
    const [completed, protectedJobs] = await Promise.all([
      env.DB.prepare("SELECT id FROM auto_clipper_jobs WHERE status='completed'").all(),
      env.DB.prepare("SELECT id FROM auto_clipper_jobs WHERE status!='completed'").all()
    ]);
    return json({
      ok: true,
      completedIds: (completed.results || []).map(row => row.id),
      protectedIds: (protectedJobs.results || []).map(row => row.id)
    });
  }

  if (url.pathname === "/api/clipper/agent/complete" && request.method === "POST") {
    const form = await request.formData();
    const jobId = String(form.get("jobId") || "");
    const caption = String(form.get("caption") || "🎬 Klip pilihan AI Auto Clipper");
    const file = form.get("video");
    if (!/^[0-9a-f-]{36}$/i.test(jobId) || !(file instanceof File)) return json({ ok: false, error: "jobId atau file video tidak valid." }, 400);
    if (file.size < 1 || file.size > 48 * 1024 * 1024) return json({ ok: false, error: "Ukuran klip harus 1–48 MB." }, 413);
    const now = Date.now();
    const row = await env.DB.prepare("SELECT chat_id,status,updated_at FROM auto_clipper_jobs WHERE id=?").bind(jobId).first();
    if (!row || row.status !== "processing") return json({ ok: false, error: "Pekerjaan tidak ditemukan atau tidak sedang diproses." }, 404);
    // Atomically renew only a still-live lease before sending. A stale worker cannot
    // revive an expired job or deliver a clip after /clipstatus has marked it failed.
    const lease = await env.DB.prepare(
      "UPDATE auto_clipper_jobs SET updated_at=? WHERE id=? AND status='processing' AND updated_at>=?"
    ).bind(now, jobId, now - JOB_HEARTBEAT_TIMEOUT_MS).run();
    if (!lease.meta?.changes) {
      await env.DB.prepare(
        "UPDATE auto_clipper_jobs SET status='failed',error=?,updated_at=? WHERE id=? AND status='processing' AND updated_at<?"
      ).bind("Lease pekerjaan kedaluwarsa sebelum klip dikirim. Silakan gunakan /clipretry.", now, jobId, now - JOB_HEARTBEAT_TIMEOUT_MS).run();
      return json({ ok: false, error: "Lease pekerjaan sudah kedaluwarsa; klip tidak dikirim." }, 409);
    }
    try {
      await sendVideo(env, row.chat_id, { bytes: await file.arrayBuffer(), filename: String(file.name || "auto-clip.mp4"), mimeType: "video/mp4" }, caption);
      return json({ ok: true, sent: true });
    } catch (error) {
      return json({ ok: false, error: "Gagal mengirim video ke Telegram: " + String(error?.message || error).slice(0, 180) }, 502);
    }
  }

  if (url.pathname === "/api/clipper/agent/finish" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const id = String(body?.jobId || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, error: "jobId tidak valid." }, 400);
    const now = Date.now();
    const result = await env.DB.prepare(
      "UPDATE auto_clipper_jobs SET status='completed',updated_at=? WHERE id=? AND status='processing' AND updated_at>=?"
    ).bind(now, id, now - JOB_HEARTBEAT_TIMEOUT_MS).run();
    if (!result.meta?.changes) {
      await env.DB.prepare(
        "UPDATE auto_clipper_jobs SET status='failed',error=?,updated_at=? WHERE id=? AND status='processing' AND updated_at<?"
      ).bind("Lease pekerjaan kedaluwarsa sebelum proses selesai. Silakan gunakan /clipretry.", now, id, now - JOB_HEARTBEAT_TIMEOUT_MS).run();
    }
    return json({ ok: true, completed: Boolean(result.meta?.changes) });
  }

  if (url.pathname === "/api/clipper/agent/fail" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const id = String(body?.jobId || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, error: "jobId tidak valid." }, 400);
    const row = await env.DB.prepare("SELECT chat_id FROM auto_clipper_jobs WHERE id=? AND status='processing'").bind(id).first();
    const result = await env.DB.prepare("UPDATE auto_clipper_jobs SET status='failed',error=?,updated_at=? WHERE id=? AND status='processing'")
      .bind(String(body?.error || "Pemrosesan gagal").slice(0, 900), Date.now(), id).run();
    if (result.meta?.changes && row?.chat_id) {
      await sendText(env, row.chat_id, "⚠️ AI Auto Clipper gagal memproses video. Silakan coba lagi atau periksa koneksi mesin Termux.");
    }
    return json({ ok: true, failed: Boolean(result.meta?.changes) });
  }
  return json({ ok: false, error: "Not found" }, 404);
}
