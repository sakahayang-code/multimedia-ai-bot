import { telegram, sendText, getTelegramFile } from "./lib/telegram.js";
import { askGemini, summarizeMemory } from "./lib/gemini.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

function today() { return new Date().toISOString().slice(0, 10); }
function isAdmin(env, id) {
  return (env.ADMIN_TELEGRAM_IDS || "").split(",").map(x => x.trim()).includes(String(id));
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}
function adminAuthorized(request, env) {
  const h = request.headers.get("authorization") || "";
  if (!h.startsWith("Basic ") || !env.ADMIN_PASSWORD) return false;
  try {
    const decoded = atob(h.slice(6));
    const password = decoded.slice(decoded.indexOf(":") + 1);
    return password === env.ADMIN_PASSWORD;
  } catch { return false; }
}

async function ensureUser(env, from) {
  await env.DB.prepare(`
    INSERT INTO users(telegram_id, username, first_name)
    VALUES(?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username=excluded.username, first_name=excluded.first_name, last_seen=datetime('now')
  `).bind(String(from.id), from.username || "", from.first_name || "").run();
  return env.DB.prepare("SELECT * FROM users WHERE telegram_id=?").bind(String(from.id)).first();
}

async function saveMessage(env, id, role, content) {
  await env.DB.prepare("INSERT INTO messages(telegram_id, role, content) VALUES(?,?,?)")
    .bind(String(id), role, content.slice(0, 12000)).run();
  await env.DB.prepare(`
    DELETE FROM messages WHERE telegram_id=? AND id NOT IN
    (SELECT id FROM messages WHERE telegram_id=? ORDER BY id DESC LIMIT 30)
  `).bind(String(id), String(id)).run();
}

async function getHistory(env, id) {
  const { results } = await env.DB.prepare(
    "SELECT role, content FROM messages WHERE telegram_id=? ORDER BY id DESC LIMIT 12"
  ).bind(String(id)).all();
  return (results || []).reverse();
}

async function allowed(env, id, admin) {
  if (admin) return true;
  const user = await env.DB.prepare("SELECT is_blocked FROM users WHERE telegram_id=?")
    .bind(String(id)).first();
  if (user?.is_blocked) return false;
  const limit = Math.max(1, Number(env.DAILY_FREE_LIMIT || 30));
  const row = await env.DB.prepare(
    "SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?"
  ).bind(String(id), today()).first();
  return Number(row?.message_count || 0) < limit;
}

async function incrementUsage(env, id) {
  await env.DB.prepare(`
    INSERT INTO usage_daily(telegram_id, usage_date, message_count) VALUES(?,?,1)
    ON CONFLICT(telegram_id, usage_date) DO UPDATE SET message_count=message_count+1
  `).bind(String(id), today()).run();
}

async function extractIncoming(env, message) {
  if (message.photo?.length) {
    const file = await getTelegramFile(env, message.photo[message.photo.length - 1].file_id);
    return { prompt: message.caption || "Analisis gambar ini dan jelaskan secara rinci.", media: { ...file, mimeType: "image/jpeg" } };
  }
  if (message.document) {
    const doc = message.document;
    const mime = doc.mime_type || "application/octet-stream";
    if (mime !== "application/pdf") {
      return { prompt: "Untuk tahap awal, lampiran dokumen hanya mendukung PDF. Silakan kirim PDF atau tempel teksnya.", media: null, skipAI: true };
    }
    const file = await getTelegramFile(env, doc.file_id);
    return { prompt: message.caption || "Analisis PDF ini. Buat ringkasan, poin penting, dan jawab pertanyaan saya.", media: { ...file, mimeType: "application/pdf" } };
  }
  if (message.voice || message.audio) {
    const item = message.voice || message.audio;
    const file = await getTelegramFile(env, item.file_id);
    const mime = item.mime_type || (message.voice ? "audio/ogg" : "audio/mpeg");
    return { prompt: "Transkripsikan audio ini terlebih dahulu, lalu jelaskan inti pembicaraannya dalam bahasa Indonesia.", media: { ...file, mimeType: mime } };
  }
  return { prompt: message.text || message.caption || "", media: null };
}

async function handleMessage(env, message) {
  if (!message?.from || message.from.is_bot) return;
  const chatId = message.chat.id;
  const userId = String(message.from.id);
  const user = await ensureUser(env, message.from);
  const admin = isAdmin(env, userId);
  const text = message.text || "";

  if (text.startsWith("/start")) {
    await sendText(env, chatId,
      `Halo ${message.from.first_name || ""}! Saya ${env.APP_NAME || "Multimedia AI Bot"}.\n\n` +
      "Saya bisa membantu chat AI, coding, analisis gambar, PDF, dan audio.\n\n" +
      "Perintah:\n/chat - mulai bertanya\n/reset - reset konteks percakapan\n/forget - hapus memori jangka panjang\n/usage - cek kuota\n/help - panduan"
    );
    return;
  }
  if (text.startsWith("/help")) {
    await sendText(env, chatId, "Kirim teks, foto, file PDF, atau pesan suara. Untuk coding, tempel kode dan jelaskan masalahnya.\n/reset menghapus riwayat percakapan pendek.\n/forget menghapus memori jangka panjang.");
    return;
  }
  if (text.startsWith("/reset")) {
    await env.DB.prepare("DELETE FROM messages WHERE telegram_id=?").bind(userId).run();
    await sendText(env, chatId, "Riwayat percakapan aktif sudah direset. Memori jangka panjang tetap tersimpan. Gunakan /forget untuk menghapusnya.");
    return;
  }
  if (text.startsWith("/forget")) {
    await env.DB.prepare("UPDATE users SET long_memory='' WHERE telegram_id=?").bind(userId).run();
    await sendText(env, chatId, "Memori jangka panjang akun ini telah dikosongkan.");
    return;
  }
  if (text.startsWith("/usage")) {
    const row = await env.DB.prepare("SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?")
      .bind(userId, today()).first();
    const limit = Number(env.DAILY_FREE_LIMIT || 30);
    await sendText(env, chatId, admin ? "Akun admin: kuota harian tidak dibatasi." : `Penggunaan hari ini: ${row?.message_count || 0}/${limit} pesan.`);
    return;
  }
  if (text.startsWith("/admin")) {
    await sendText(env, chatId, admin ? "Anda terdaftar sebagai admin. Kelola sistem melalui dashboard web /admin." : "Perintah ini khusus administrator.");
    return;
  }

  const maintenance = await env.DB.prepare("SELECT value FROM settings WHERE key='maintenance'").first();
  if (maintenance?.value === "1" && !admin) {
    await sendText(env, chatId, "Bot sedang dalam pemeliharaan. Silakan coba beberapa saat lagi.");
    return;
  }
  if (!await allowed(env, userId, admin)) {
    await sendText(env, chatId, user.is_blocked ? "Akses Anda dibatasi administrator." : `Kuota harian ${env.DAILY_FREE_LIMIT || 30} pesan telah habis. Coba lagi besok.`);
    return;
  }

  let incoming;
  try {
    incoming = await extractIncoming(env, message);
    if (incoming.skipAI) { await sendText(env, chatId, incoming.prompt); return; }
    if (!incoming.prompt && !incoming.media) {
      await sendText(env, chatId, "Kirim pertanyaan dalam bentuk teks, foto, PDF, atau audio.");
      return;
    }
    const maxBytes = Number(env.MAX_FILE_MB || 15) * 1024 * 1024;
    if (incoming.media && incoming.media.bytes.byteLength > maxBytes) {
      await sendText(env, chatId, `Ukuran file melebihi batas ${env.MAX_FILE_MB || 15} MB.`);
      return;
    }

    await telegram(env, "sendChatAction", { chat_id: chatId, action: "typing" });
    const history = await getHistory(env, userId);
    const answer = await askGemini(env, {
      prompt: incoming.prompt,
      history,
      memory: user.long_memory || "",
      media: incoming.media
    });
    await incrementUsage(env, userId);
    await saveMessage(env, userId, "user", incoming.prompt || "[Lampiran media]");
    await saveMessage(env, userId, "model", answer);
    await sendText(env, chatId, answer);

    // Refresh long-term memory every 10 user messages; failures do not interrupt replies.
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE telegram_id=? AND role='user'")
      .bind(userId).first();
    if (Number(count?.n || 0) > 0 && Number(count.n) % 10 === 0) {
      try {
        const recent = await getHistory(env, userId);
        const memory = await summarizeMemory(env, user.long_memory || "", recent);
        await env.DB.prepare("UPDATE users SET long_memory=? WHERE telegram_id=?")
          .bind(memory.slice(0, 3000), userId).run();
      } catch (e) { console.error("Memory update failed", e); }
    }
  } catch (error) {
  console.error("Message processing error:", JSON.stringify({
    name: error?.name,
    message: error?.message,
    stack: error?.stack
  }));

  await sendText(
    env,
    chatId,
    "Terjadi kendala saat memproses pesan. Silakan coba lagi nanti."
  );
}
}

const ADMIN_HTML = `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Multimedia AI Bot — Admin</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#0b1020;color:#e8edf7;font:15px system-ui}main{max-width:1000px;margin:auto;padding:24px}
h1{margin:0 0 6px}.muted{color:#9eabc4}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:22px 0}
.card{background:#151e33;border:1px solid #263451;border-radius:14px;padding:18px}.num{font-size:28px;font-weight:700}
input,textarea,button{font:inherit;border-radius:9px;padding:11px;border:1px solid #344563;background:#0f172a;color:white;width:100%}
button{background:#2563eb;border:0;font-weight:650;margin-top:8px;cursor:pointer}.panel{background:#151e33;padding:18px;border-radius:14px;margin:14px 0}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:9px;border-bottom:1px solid #293650;font-size:13px}
small{color:#a8b5ca}@media(max-width:600px){main{padding:14px}.tablewrap{overflow:auto}}
</style></head><body><main>
<h1>Multimedia AI Bot</h1><div class="muted">Dashboard administrator</div>
<div class="grid"><div class="card"><small>Total pengguna</small><div class="num" id="users">—</div></div>
<div class="card"><small>Pesan hari ini</small><div class="num" id="messages">—</div></div>
<div class="card"><small>Pengguna aktif hari ini</small><div class="num" id="active">—</div></div></div>
<div class="panel"><h3>Broadcast Telegram</h3><textarea id="broadcast" rows="3" placeholder="Tulis pengumuman untuk seluruh pengguna..."></textarea><button onclick="broadcast()">Kirim broadcast</button><p id="status" class="muted"></p></div>
<div class="panel"><h3>Pengguna terbaru</h3><div class="tablewrap"><table><thead><tr><th>ID Telegram</th><th>Nama</th><th>Username</th><th>Status</th></tr></thead><tbody id="list"></tbody></table></div></div>
<script>
const auth="Basic "+btoa("admin:"+prompt("Masukkan password admin Cloudflare"));
async function api(path,opts={}){const r=await fetch(path,{...opts,headers:{Authorization:auth,"Content-Type":"application/json",...(opts.headers||{})}});if(!r.ok)throw new Error("Akses gagal: "+r.status);return r.json()}
async function load(){try{const d=await api("/admin/api/stats");users.textContent=d.users;messages.textContent=d.messages;active.textContent=d.active;
const u=await api("/admin/api/users");list.innerHTML=u.users.map(x=>'<tr><td>'+x.telegram_id+'</td><td>'+esc(x.first_name)+'</td><td>@'+esc(x.username)+'</td><td>'+(x.is_blocked?'Diblokir':'Aktif')+'</td></tr>').join("")}catch(e){status.textContent=e.message}}
function esc(s){return String(s||"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
async function broadcast(){try{const d=await api("/admin/api/broadcast",{method:"POST",body:JSON.stringify({text:broadcastText()})});status.textContent="Terkirim: "+d.sent+"; gagal: "+d.failed}catch(e){status.textContent=e.message}}
function broadcastText(){return document.getElementById("broadcast").value}
load();
</script></main></body></html>`;

async function adminApi(request, env, pathname) {
  if (!adminAuthorized(request, env)) return new Response("Unauthorized", { status: 401, headers: { "www-authenticate": 'Basic realm="Multimedia AI Admin"' } });
  if (pathname === "/admin/api/stats" && request.method === "GET") {
    const users = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
    const messages = await env.DB.prepare("SELECT COALESCE(SUM(message_count),0) AS n FROM usage_daily WHERE usage_date=?").bind(today()).first();
    const active = await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_daily WHERE usage_date=? AND message_count>0").bind(today()).first();
    return json({ users: users.n, messages: messages.n, active: active.n });
  }
  if (pathname === "/admin/api/users" && request.method === "GET") {
    const { results } = await env.DB.prepare("SELECT telegram_id, username, first_name, is_blocked FROM users ORDER BY last_seen DESC LIMIT 100").all();
    return json({ users: results });
  }
  if (pathname === "/admin/api/broadcast" && request.method === "POST") {
    const body = await request.json();
    const message = String(body.text || "").trim();
    if (!message || message.length > 3500) return json({ error: "Pesan kosong atau terlalu panjang." }, 400);
    const { results } = await env.DB.prepare("SELECT telegram_id FROM users WHERE is_blocked=0").all();
    let sent = 0, failed = 0;
    for (const u of results) {
      try { await sendText(env, u.telegram_id, message); sent++; }
      catch { failed++; }
    }
    return json({ sent, failed });
  }
  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return json({ ok: true, app: env.APP_NAME || "Multimedia AI Bot" });
    if (url.pathname === "/admin" && request.method === "GET") {
      if (!adminAuthorized(request, env)) return new Response("Unauthorized", { status: 401, headers: { "www-authenticate": 'Basic realm="Multimedia AI Admin"' } });
      return new Response(ADMIN_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    if (url.pathname.startsWith("/admin/api/")) return adminApi(request, env, url.pathname);
    if (url.pathname === "/webhook" && request.method === "POST") {
      const secret = request.headers.get("x-telegram-bot-api-secret-token");
      if (!env.TELEGRAM_WEBHOOK_SECRET || secret !== env.TELEGRAM_WEBHOOK_SECRET) return new Response("Forbidden", { status: 403 });
      const update = await request.json();
      try {
        if (update.message) await handleMessage(env, update.message);
        return json({ ok: true });
      } catch (e) {
        console.error("Webhook error", e);
        return json({ ok: false }, 200);
      }
    }
    return new Response("Multimedia AI Bot is running. See /health.", { status: 200 });
  }
};
