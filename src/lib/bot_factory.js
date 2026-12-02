/**
 * bot_factory.js - Modul Pabrik Bot AI (Multi-Bot / Bot Generator)
 * Mengelola pendaftaran, pengaturan webhook dinamis, kustomisasi persona AI,
 * dan isolasi lingkungan untuk bot anak yang diproduksi.
 */

export function maskBotToken(token) {
  if (!token) return "";
  const str = String(token).trim();
  if (str.length <= 10) return "••••••••";
  const parts = str.split(":");
  if (parts.length === 2) {
    const id = parts[0];
    const secret = parts[1];
    return `${id}:${secret.slice(0, 3)}••••${secret.slice(-3)}`;
  }
  return `${str.slice(0, 6)}••••${str.slice(-4)}`;
}

export async function initManagedBotsTable(env) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS managed_bots (
        id TEXT PRIMARY KEY,
        bot_token TEXT NOT NULL UNIQUE,
        bot_username TEXT,
        bot_title TEXT,
        owner_id TEXT,
        system_prompt TEXT,
        greeting_message TEXT,
        daily_quota INTEGER NOT NULL DEFAULT 30,
        custom_gemini_key TEXT,
        webhook_secret TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_managed_bots_owner ON managed_bots(owner_id);`).run().catch(() => {});
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_managed_bots_active ON managed_bots(is_active);`).run().catch(() => {});
  } catch (err) {
    console.warn("initManagedBotsTable warning:", err);
  }
}

export async function verifyTelegramBotToken(botToken) {
  const clean = String(botToken || "").trim();
  if (!clean || !clean.includes(":")) {
    return { ok: false, error: "Format token bot Telegram tidak valid. Format: 123456789:ABCdef..." };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${clean}/getMe`, {
      signal: AbortSignal.timeout(12000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description || "Token bot tidak valid atau ditolak oleh Telegram." };
    }
    return {
      ok: true,
      bot: {
        id: String(data.result.id),
        username: data.result.username || "",
        firstName: data.result.first_name || "",
        canJoinGroups: Boolean(data.result.can_join_groups),
        canReadAllGroupMessages: Boolean(data.result.can_read_all_group_messages)
      }
    };
  } catch (err) {
    return { ok: false, error: `Gagal menghubungi server Telegram: ${err.message}` };
  }
}

export async function setTelegramBotWebhook(botToken, webhookUrl, secretToken) {
  const cleanToken = String(botToken || "").trim();
  try {
    const payload = {
      url: webhookUrl,
      drop_pending_updates: true,
      allowed_updates: ["message", "callback_query"]
    };
    if (secretToken) {
      payload.secret_token = secretToken;
    }
    const res = await fetch(`https://api.telegram.org/bot${cleanToken}/setWebhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description || "Gagal memasang webhook Telegram." };
    }
    return { ok: true, result: data.result };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export async function deleteTelegramBotWebhook(botToken) {
  const cleanToken = String(botToken || "").trim();
  try {
    const res = await fetch(`https://api.telegram.org/bot${cleanToken}/deleteWebhook?drop_pending_updates=true`, {
      signal: AbortSignal.timeout(12000)
    });
    const data = await res.json().catch(() => ({}));
    return { ok: Boolean(data.ok), description: data.description };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export async function getManagedBots(env, ownerId = null) {
  await initManagedBotsTable(env);
  let query = "SELECT * FROM managed_bots";
  let params = [];
  if (ownerId && ownerId !== "admin") {
    query += " WHERE owner_id = ?";
    params.push(String(ownerId));
  }
  query += " ORDER BY created_at DESC";
  const stmt = env.DB.prepare(query);
  const { results } = params.length ? await stmt.bind(...params).all() : await stmt.all();
  return (results || []).map(b => ({
    ...b,
    bot_token_masked: maskBotToken(b.bot_token),
    has_custom_key: Boolean(b.custom_gemini_key && b.custom_gemini_key.length > 5)
  }));
}

export async function getManagedBotById(env, botId) {
  await initManagedBotsTable(env);
  return await env.DB.prepare("SELECT * FROM managed_bots WHERE id = ?").bind(String(botId)).first();
}

export async function getManagedBotByToken(env, botToken) {
  await initManagedBotsTable(env);
  return await env.DB.prepare("SELECT * FROM managed_bots WHERE bot_token = ?").bind(String(botToken)).first();
}

export async function registerManagedBot(env, data, workerOrigin) {
  await initManagedBotsTable(env);
  const token = String(data.botToken || "").trim();
  if (!token) throw new Error("Bot Token wajib diisi.");

  // 1. Verifikasi token ke Telegram
  const verified = await verifyTelegramBotToken(token);
  if (!verified.ok) {
    throw new Error(verified.error);
  }

  const tgBot = verified.bot;
  const botId = `bot_${tgBot.id}`;

  // Cek apakah bot sudah terdaftar
  const existing = await env.DB.prepare("SELECT id FROM managed_bots WHERE id = ? OR bot_token = ?").bind(botId, token).first();
  if (existing) {
    throw new Error(`Bot @${tgBot.username || tgBot.id} sudah terdaftar di sistem dengan ID: ${existing.id}.`);
  }

  const botTitle = String(data.botTitle || tgBot.firstName || `@${tgBot.username}`).trim();
  const systemPrompt = String(data.systemPrompt || `Anda adalah ${botTitle}, asisten AI berbahasa Indonesia yang ramah, profesional, dan membantu.`).trim();
  const greetingMessage = String(data.greetingMessage || "").trim();
  const dailyQuota = Math.max(1, parseInt(data.dailyQuota, 10) || 30);
  const customGeminiKey = String(data.customGeminiKey || "").trim();
  const ownerId = String(data.ownerId || "admin").trim();
  const webhookSecret = crypto.randomUUID().replace(/-/g, "");

  // 2. Pasang Webhook ke Cloudflare Worker
  const cleanOrigin = (workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const webhookUrl = `${cleanOrigin}/webhook/bot/${botId}`;

  const whRes = await setTelegramBotWebhook(token, webhookUrl, webhookSecret);
  if (!whRes.ok) {
    throw new Error(`Gagal menghubungkan webhook ke Telegram: ${whRes.error}`);
  }

  // 3. Simpan ke Database D1
  await env.DB.prepare(`
    INSERT INTO managed_bots (
      id, bot_token, bot_username, bot_title, owner_id,
      system_prompt, greeting_message, daily_quota, custom_gemini_key,
      webhook_secret, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))
  `).bind(
    botId,
    token,
    tgBot.username || "",
    botTitle,
    ownerId,
    systemPrompt,
    greetingMessage,
    dailyQuota,
    customGeminiKey,
    webhookSecret
  ).run();

  return {
    id: botId,
    username: tgBot.username,
    title: botTitle,
    webhookUrl,
    dailyQuota
  };
}

export async function updateManagedBot(env, botId, updates) {
  await initManagedBotsTable(env);
  const bot = await getManagedBotById(env, botId);
  if (!bot) throw new Error("Bot tidak ditemukan.");

  const botTitle = updates.botTitle !== undefined ? String(updates.botTitle).trim() : bot.bot_title;
  const systemPrompt = updates.systemPrompt !== undefined ? String(updates.systemPrompt).trim() : bot.system_prompt;
  const greetingMessage = updates.greetingMessage !== undefined ? String(updates.greetingMessage).trim() : bot.greeting_message;
  const dailyQuota = updates.dailyQuota !== undefined
    ? Math.max(1, parseInt(updates.dailyQuota, 10) || bot.daily_quota || 30)
    : bot.daily_quota;
  const customGeminiKey = updates.customGeminiKey !== undefined ? String(updates.customGeminiKey).trim() : bot.custom_gemini_key;

  await env.DB.prepare(`
    UPDATE managed_bots
    SET bot_title = ?, system_prompt = ?, greeting_message = ?,
        daily_quota = ?, custom_gemini_key = ?, updated_at = datetime('now')
    WHERE id = ?
  `).bind(botTitle, systemPrompt, greetingMessage, dailyQuota, customGeminiKey, botId).run();

  return { ok: true, id: botId };
}

export async function toggleManagedBot(env, botId, isActive) {
  await initManagedBotsTable(env);
  const val = isActive ? 1 : 0;
  await env.DB.prepare("UPDATE managed_bots SET is_active = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(val, String(botId)).run();
  return { ok: true, is_active: val };
}

export async function deleteManagedBot(env, botId) {
  await initManagedBotsTable(env);
  const bot = await getManagedBotById(env, botId);
  if (!bot) throw new Error("Bot tidak ditemukan.");

  // Hapus webhook di Telegram
  await deleteTelegramBotWebhook(bot.bot_token).catch(() => {});

  // Hapus dari database
  await env.DB.prepare("DELETE FROM managed_bots WHERE id = ?").bind(String(botId)).run();
  return { ok: true };
}

export async function relinkManagedBotWebhook(env, botId, workerOrigin) {
  const bot = await getManagedBotById(env, botId);
  if (!bot) throw new Error("Bot tidak ditemukan.");

  const cleanOrigin = (workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const webhookUrl = `${cleanOrigin}/webhook/bot/${bot.id}`;
  const secret = bot.webhook_secret || crypto.randomUUID().replace(/-/g, "");

  if (!bot.webhook_secret) {
    await env.DB.prepare("UPDATE managed_bots SET webhook_secret = ? WHERE id = ?").bind(secret, bot.id).run();
  }

  const whRes = await setTelegramBotWebhook(bot.bot_token, webhookUrl, secret);
  if (!whRes.ok) {
    throw new Error(`Gagal memasang ulang webhook: ${whRes.error}`);
  }
  return { ok: true, webhookUrl };
}

export function createChildBotEnv(env, bot) {
  return {
    ...env,
    TELEGRAM_BOT_TOKEN: bot.bot_token,
    BOT_ID: bot.id,
    BOT_USERNAME: bot.bot_username || "",
    BOT_NAME: bot.bot_title || bot.bot_username || "AI Bot",
    SYSTEM_PROMPT: bot.system_prompt || "",
    GREETING_MESSAGE: bot.greeting_message || "",
    DAILY_FREE_LIMIT: bot.daily_quota || 30,
    GEMINI_API_KEY: bot.custom_gemini_key || env.GEMINI_API_KEY,
    IS_CHILD_BOT: true
  };
}
