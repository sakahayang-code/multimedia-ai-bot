/**
 * client_portal.js - Portal Klien CS AI
 *
 * Fitur:
 * - Halaman portal `GET /portal/<slug>` (login memakai Kunci Portal yang diberikan admin)
 * - Klien mengisi/mengelola materi sendiri (teks tempel, link web/YouTube, upload PDF/Word/Excel/PPT/TXT)
 * - Klien menghubungkan WhatsApp-nya sendiri sebagai WhatsApp CS AI via QR Code (sesi gateway `cs_<tenantId>`)
 * - Webhook pesan WhatsApp masuk -> dijawab AI dari materi milik klien tersebut
 */

import {
  getCsTenantBySlug,
  getCsTenantById,
  getTenantSubscriptionStatus,
  answerFromCsTenant,
  updateCsTenant,
  getWibNowParts
} from "./cs_ai_saas.js";
import {
  getNotebookById,
  listNotebookSources,
  getNotebookSourceById,
  addNotebookSource,
  deleteNotebookSource,
  extractSourceFromWebFile,
  extractSourceFromWebUrl
} from "./notebook_ai.js";
import {
  isTenantWaSession,
  tenantWaSessionId,
  createTenantWaSession,
  getTenantWaStatus,
  fetchTenantWaQr,
  logoutTenantWaSession
} from "./wa_tenant_gateway.js";

const MAX_SOURCES_PER_TENANT = 60;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const PORTAL_COOKIE_MAX_AGE = 60 * 60 * 24 * 14; // 14 hari

/* ============================================================================
 * UTIL
 * ========================================================================== */

function portalJson(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders
    }
  });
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
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return "";
      }
    }
  }
  return "";
}

async function signPortalCookie(env, tenant) {
  const secret = String(env.TELEGRAM_WEBHOOK_SECRET || env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!secret) throw new Error("Secret penandatanganan sesi portal belum dikonfigurasi.");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const payload = `cs_portal_v1:${tenant.id}:${tenant.slug}:${tenant.portal_key}`;
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, "0")).join("");
}

async function isPortalAuthorized(request, env, tenant) {
  if (!tenant?.portal_key) return false;
  const cookieVal = getCookieValue(request, `cs_portal_${tenant.id}`);
  if (!cookieVal) return false;
  return timingSafeEqualStr(cookieVal, await signPortalCookie(env, tenant));
}

function parseQuickPrompts(raw) {
  try {
    const arr = Array.isArray(raw) ? raw : JSON.parse(String(raw || "[]"));
    return Array.isArray(arr) ? arr.map(s => String(s || "").trim()).filter(Boolean).slice(0, 4) : [];
  } catch {
    return [];
  }
}

async function getTodayChatCount(env, tenantId, ymd) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM cs_ai_chat_logs WHERE tenant_id=? AND day_ymd=?"
  ).bind(tenantId, ymd).first();
  return Number(row?.c || 0);
}

// Pembatas percobaan login gagal per IP+slug (best-effort, in-memory per isolat Worker)
const loginFailures = new Map();
function checkLoginThrottle(key) {
  const now = Date.now();
  const rec = loginFailures.get(key);
  if (rec && rec.until > now) return Math.ceil((rec.until - now) / 1000);
  return 0;
}
function recordLoginFailure(key) {
  const now = Date.now();
  const rec = loginFailures.get(key) || { count: 0, until: 0 };
  rec.count += 1;
  if (rec.count >= 5) {
    rec.until = now + 5 * 60 * 1000;
    rec.count = 0;
  }
  loginFailures.set(key, rec);
  if (loginFailures.size > 500) loginFailures.delete(loginFailures.keys().next().value);
}

/* ============================================================================
 * STATE
 * ========================================================================== */

async function buildPortalState(env, tenant) {
  const status = getTenantSubscriptionStatus(tenant);
  const { ymd } = getWibNowParts();
  const [nb, sources, todayChats] = await Promise.all([
    getNotebookById(env, tenant.notebook_id),
    listNotebookSources(env, tenant.notebook_id),
    getTodayChatCount(env, tenant.id, ymd)
  ]);

  let wa = { configured: Boolean(tenant.wa_session), connected: false, status: "none", phone: tenant.wa_phone || "" };
  if (tenant.wa_session) {
    const st = await getTenantWaStatus(env, tenant.wa_session);
    if (st.ok && st.exists) {
      wa = { configured: true, connected: st.connected, status: st.status, phone: st.phone || tenant.wa_phone || "", hasQr: st.hasQr };
      if (st.connected && st.phone && st.phone !== tenant.wa_phone) {
        await updateCsTenant(env, tenant.id, { wa_phone: st.phone }).catch(() => {});
      }
    } else if (st.ok && !st.exists) {
      wa = { configured: false, connected: false, status: "none", phone: "" };
    } else {
      wa.gatewayError = st.error || "Gateway tidak tersedia";
    }
  }

  return {
    ok: true,
    tenant: {
      slug: tenant.slug,
      brandName: tenant.brand_name,
      accentColor: tenant.accent_color || "#2563eb",
      welcomeMsg: tenant.welcome_msg || "",
      quickPrompts: parseQuickPrompts(tenant.quick_prompts),
      statusBadge: status.badge,
      isLive: status.isLive,
      expiresAt: tenant.expires_at,
      dailyLimit: Number(tenant.daily_limit || 0),
      todayChats,
      totalChats: Number(tenant.total_chats || 0),
      totalLeads: Number(tenant.total_leads || 0),
      waEnabled: Number(tenant.wa_enabled ?? 1) === 1,
      chatUrl: `/cs/${tenant.slug}`
    },
    materi: {
      title: nb?.title || "",
      maxSources: MAX_SOURCES_PER_TENANT,
      sources: (sources || []).map(s => ({
        id: s.id,
        title: s.title,
        type: s.source_type,
        chars: s.char_count,
        preview: s.preview,
        createdAt: s.created_at_ms
      }))
    },
    wa
  };
}

/* ============================================================================
 * ROUTER (/portal/<slug> & /api/portal/<slug>/<action>)
 * ========================================================================== */

export async function handleClientPortalRoute(request, env, url, deps = {}) {
  const pathname = url.pathname;

  // ---- Halaman HTML ----
  if (pathname.startsWith("/portal/") && request.method === "GET") {
    const parts = pathname.slice(8).split("/").filter(Boolean);
    if (parts.length !== 1) return null;
    const slug = decodeURIComponent(parts[0]).toLowerCase();
    const tenant = await getCsTenantBySlug(env, slug);
    if (!tenant) {
      return new Response("Portal klien tidak ditemukan.", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }
    return new Response(renderPortalHtml(tenant.slug), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer"
      }
    });
  }

  // ---- API ----
  if (!pathname.startsWith("/api/portal/")) return null;
  const parts = pathname.slice(12).split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const slug = decodeURIComponent(parts[0]).toLowerCase();
  const action = parts.slice(1).join("/");

  const tenant = await getCsTenantBySlug(env, slug);
  if (!tenant) return portalJson({ ok: false, error: "Portal klien tidak ditemukan." }, 404);

  // Publik: info branding untuk halaman login
  if (action === "info" && request.method === "GET") {
    return portalJson({
      ok: true,
      brandName: tenant.brand_name,
      accentColor: tenant.accent_color || "#2563eb"
    });
  }

  // Login
  if (action === "login" && request.method === "POST") {
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const throttleKey = `${ip}:${slug}`;
    const wait = checkLoginThrottle(throttleKey);
    if (wait > 0) {
      return portalJson({ ok: false, error: `Terlalu banyak percobaan. Coba lagi dalam ${wait} detik.` }, 429);
    }
    let body = {};
    try { body = await request.json(); } catch {}
    const key = String(body.key || "").trim().toLowerCase();
    if (!key || !timingSafeEqualStr(key, String(tenant.portal_key || "").toLowerCase())) {
      recordLoginFailure(throttleKey);
      return portalJson({ ok: false, error: "Kunci portal salah." }, 401);
    }
    loginFailures.delete(throttleKey);
    const sig = await signPortalCookie(env, tenant);
    return portalJson({ ok: true }, 200, {
      "Set-Cookie": `cs_portal_${tenant.id}=${encodeURIComponent(sig)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${PORTAL_COOKIE_MAX_AGE}`
    });
  }

  if (action === "logout" && request.method === "POST") {
    return portalJson({ ok: true }, 200, {
      "Set-Cookie": `cs_portal_${tenant.id}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
    });
  }

  // Semua di bawah ini wajib login
  if (!(await isPortalAuthorized(request, env, tenant))) {
    return portalJson({ ok: false, error: "Sesi berakhir. Silakan login kembali.", code: "AUTH" }, 401);
  }

  try {
    if (action === "state" && request.method === "GET") {
      return portalJson(await buildPortalState(env, tenant));
    }

    // ---------- MATERI ----------
    if (action === "source/text" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const text = String(body.text || "").trim();
      if (text.length < 20) {
        return portalJson({ ok: false, error: "Isi materi terlalu pendek (minimal 20 karakter)." }, 400);
      }
      if (text.length > 200000) {
        return portalJson({ ok: false, error: "Teks terlalu panjang (maks 200.000 karakter). Pecah menjadi beberapa materi." }, 400);
      }
      await assertSourceQuota(env, tenant);
      const title = String(body.title || "").trim() || text.split("\n")[0].slice(0, 55) || "Catatan Materi";
      const src = await addNotebookSource(env, { notebookId: tenant.notebook_id, title, sourceType: "note", rawText: text });
      return portalJson({ ok: true, source: { id: src.id, title: src.title, chars: src.char_count } });
    }

    if (action === "source/url" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const link = String(body.url || "").trim();
      if (!/^https?:\/\//i.test(link)) {
        return portalJson({ ok: false, error: "Masukkan link lengkap yang diawali http:// atau https://" }, 400);
      }
      await assertSourceQuota(env, tenant);
      const extracted = await extractSourceFromWebUrl(env, link, String(body.title || "").trim());
      const src = await addNotebookSource(env, {
        notebookId: tenant.notebook_id,
        title: extracted.title,
        sourceType: extracted.sourceType || "url",
        rawText: extracted.rawText
      });
      return portalJson({ ok: true, source: { id: src.id, title: src.title, chars: src.char_count } });
    }

    if (action === "source/file" && request.method === "POST") {
      const form = await request.formData().catch(() => null);
      const file = form?.get("file");
      if (!file || typeof file === "string") {
        return portalJson({ ok: false, error: "Pilih file terlebih dahulu." }, 400);
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        return portalJson({ ok: false, error: "Ukuran file melebihi batas 10 MB." }, 400);
      }
      await assertSourceQuota(env, tenant);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const extracted = await extractSourceFromWebFile(env, {
        fileName: file.name || "dokumen",
        mime: file.type || "",
        bytes,
        title: String(form.get("title") || "").trim()
      });
      const src = await addNotebookSource(env, {
        notebookId: tenant.notebook_id,
        title: extracted.title,
        sourceType: extracted.sourceType || "text",
        rawText: extracted.rawText
      });
      return portalJson({ ok: true, source: { id: src.id, title: src.title, chars: src.char_count } });
    }

    if (action === "source/delete" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const src = await getNotebookSourceById(env, String(body.id || ""));
      // Pastikan sumber memang milik notebook klien ini (cegah IDOR)
      if (!src || src.notebook_id !== tenant.notebook_id) {
        return portalJson({ ok: false, error: "Materi tidak ditemukan." }, 404);
      }
      await deleteNotebookSource(env, src.id);
      return portalJson({ ok: true });
    }

    // ---------- PENGATURAN ----------
    if (action === "settings" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const patch = {};
      if (body.welcomeMsg !== undefined) patch.welcome_msg = String(body.welcomeMsg).trim().slice(0, 400);
      if (body.quickPrompts !== undefined) {
        patch.quick_prompts = JSON.stringify(parseQuickPrompts(body.quickPrompts));
      }
      if (body.waEnabled !== undefined) patch.wa_enabled = body.waEnabled ? 1 : 0;
      await updateCsTenant(env, tenant.id, patch);
      return portalJson({ ok: true });
    }

    // ---------- WHATSAPP CS AI ----------
    if (action === "wa/start" && request.method === "POST") {
      const sessionId = tenant.wa_session || tenantWaSessionId(tenant);
      const res = await createTenantWaSession(env, sessionId, `CS ${tenant.brand_name}`);
      if (!res.ok) return portalJson({ ok: false, error: res.error }, 502);
      if (tenant.wa_session !== sessionId) await updateCsTenant(env, tenant.id, { wa_session: sessionId });
      return portalJson({ ok: true, session: sessionId });
    }

    if (action === "wa/qr" && request.method === "GET") {
      if (!tenant.wa_session) return portalJson({ ok: false, error: "Sesi WhatsApp belum dibuat." }, 400);
      const qr = await fetchTenantWaQr(env, tenant.wa_session);
      if (qr.ok) return portalJson({ ok: true, png: `data:image/png;base64,${qr.pngBase64}` });
      if (qr.connected) return portalJson({ ok: true, connected: true });
      return portalJson({ ok: false, pending: true, error: String(qr.error || "QR belum siap").slice(0, 300) });
    }

    if (action === "wa/status" && request.method === "GET") {
      const state = await buildPortalState(env, tenant);
      return portalJson({ ok: true, wa: state.wa });
    }

    if (action === "wa/logout" && request.method === "POST") {
      if (tenant.wa_session) await logoutTenantWaSession(env, tenant.wa_session);
      await updateCsTenant(env, tenant.id, { wa_phone: "" });
      return portalJson({ ok: true });
    }
  } catch (err) {
    console.error("Portal klien error:", err);
    return portalJson({ ok: false, error: err?.message || "Terjadi kesalahan pada server." }, 400);
  }

  return portalJson({ ok: false, error: "Not found" }, 404);
}

async function assertSourceQuota(env, tenant) {
  const sources = await listNotebookSources(env, tenant.notebook_id);
  if ((sources || []).length >= MAX_SOURCES_PER_TENANT) {
    throw new Error(`Batas ${MAX_SOURCES_PER_TENANT} materi tercapai. Hapus materi lama terlebih dahulu.`);
  }
}

/* ============================================================================
 * WEBHOOK WHATSAPP KLIEN (event dari Gateway untuk sesi cs_<tenantId>)
 * Mengembalikan objek JSON (bukan Response) agar ditangani caller.
 * ========================================================================== */

async function findTenantBySession(env, sessionId) {
  const row = await env.DB.prepare("SELECT id FROM cs_ai_tenants WHERE wa_session=?").bind(sessionId).first();
  return row ? await getCsTenantById(env, row.id) : null;
}

async function loadWaHistory(env, tenantId, phone) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(`cs_wa_hist_${tenantId}_${phone}`).first();
  if (!row?.value) return [];
  try {
    const arr = JSON.parse(row.value);
    return Array.isArray(arr) ? arr.slice(-6) : [];
  } catch {
    return [];
  }
}

async function saveWaHistory(env, tenantId, phone, history) {
  const trimmed = history.slice(-6).map(h => ({ role: h.role, text: String(h.text || "").slice(0, 600) }));
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
  ).bind(`cs_wa_hist_${tenantId}_${phone}`, JSON.stringify(trimmed)).run();
}

export function isClientWaPayload(payload) {
  return Boolean(payload) && isTenantWaSession(payload.session);
}

export async function handleClientWaEvent(env, payload, deps = {}) {
  const tenant = await findTenantBySession(env, payload.session);
  if (!tenant) {
    // Sesi yatim (klien sudah dihapus): jangan balas apa pun
    return { ok: true, ignored: "unknown_tenant_session" };
  }

  switch (payload.event) {
    case "connected": {
      const phone = String(payload.phone || payload.id || "").replace(/\D/g, "");
      if (phone) await updateCsTenant(env, tenant.id, { wa_phone: phone });
      if (!payload.silent && typeof deps.notifyAdminFn === "function") {
        await deps.notifyAdminFn(
          `📲 WhatsApp CS AI klien *${String(tenant.brand_name).replace(/[*_`\[]/g, "")}* berhasil terhubung (+${phone || "?"}).`,
          { parse_mode: "Markdown" }
        ).catch(() => {});
      }
      return { ok: true };
    }
    case "logged_out": {
      await updateCsTenant(env, tenant.id, { wa_phone: "" });
      return { ok: true };
    }
    case "message": {
      if (payload.fromMe) return { ok: true, reply: null };
      if (payload.sourceType && payload.sourceType !== "private") return { ok: true, reply: null };
      if (Number(tenant.wa_enabled ?? 1) !== 1) return { ok: true, reply: null };

      const from = String(payload.realPhone || payload.from || "").replace(/\D/g, "") || String(payload.lid || "x");
      const text = String(payload.text || "").trim();
      if (!text) {
        return {
          ok: true,
          reply: "Maaf, saat ini saya hanya dapat membaca pesan teks. Silakan ketik pertanyaan Anda."
        };
      }

      const history = await loadWaHistory(env, tenant.id, from);
      const res = await answerFromCsTenant(env, tenant, text, history);
      if (!res.ok) {
        // Kuota habis / layanan dijeda: beri tahu pelanggan secara sopan
        return { ok: true, reply: res.error };
      }
      await saveWaHistory(env, tenant.id, from, [
        ...history,
        { role: "user", text },
        { role: "model", text: res.reply }
      ]).catch(() => {});
      return { ok: true, reply: res.reply };
    }
    default:
      // radar_message (grup/saluran) & event lain: CS klien tidak memantau grup
      return { ok: true, ignored: payload.event };
  }
}

/* ============================================================================
 * HALAMAN PORTAL (SPA ringan, semua teks dinamis dimasukkan via textContent)
 * ========================================================================== */

function renderPortalHtml(slug) {
  const safeSlug = JSON.stringify(String(slug));
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Portal Klien CS AI</title>
<style>
  :root { --accent:#2563eb; --bg:#f4f6fb; --card:#fff; --text:#0f172a; --muted:#64748b; --line:#e2e8f0; --ok:#059669; --err:#dc2626; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); }
  .hidden { display:none !important; }
  header { background:var(--accent); color:#fff; padding:14px 20px; display:flex; align-items:center; justify-content:space-between; gap:12px; }
  header h1 { font-size:18px; margin:0; }
  header button { background:rgba(255,255,255,.18); color:#fff; border:0; padding:8px 14px; border-radius:8px; cursor:pointer; }
  main { max-width:880px; margin:0 auto; padding:18px 14px 60px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:18px; margin-bottom:16px; }
  .card h2 { font-size:16px; margin:0 0 4px; }
  .sub { color:var(--muted); font-size:13px; margin:0 0 14px; }
  .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:10px; }
  .stat { background:var(--bg); border-radius:10px; padding:10px 12px; }
  .stat b { display:block; font-size:20px; }
  .stat span { color:var(--muted); font-size:12px; }
  label { display:block; font-size:13px; font-weight:600; margin:10px 0 4px; }
  input[type=text], input[type=url], input[type=password], textarea { width:100%; padding:10px 12px; border:1px solid var(--line); border-radius:9px; font:inherit; background:#fff; }
  textarea { min-height:130px; resize:vertical; }
  button.primary { background:var(--accent); color:#fff; border:0; padding:10px 18px; border-radius:9px; font-weight:600; cursor:pointer; margin-top:12px; }
  button.ghost { background:#fff; border:1px solid var(--line); padding:8px 14px; border-radius:9px; cursor:pointer; }
  button.danger { background:#fff; border:1px solid #fecaca; color:var(--err); padding:6px 10px; border-radius:8px; cursor:pointer; }
  button:disabled { opacity:.55; cursor:wait; }
  .tabs { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:12px; }
  .tab { padding:7px 13px; border:1px solid var(--line); background:#fff; border-radius:999px; cursor:pointer; font-size:13px; }
  .tab.active { background:var(--accent); color:#fff; border-color:var(--accent); }
  .src { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; padding:11px 0; border-top:1px solid var(--line); }
  .src:first-child { border-top:0; }
  .src .t { font-weight:600; font-size:14px; word-break:break-word; }
  .src .p { color:var(--muted); font-size:12px; margin-top:2px; word-break:break-word; }
  .badge { display:inline-block; font-size:11px; padding:2px 8px; border-radius:999px; background:var(--bg); color:var(--muted); margin-right:6px; }
  .msg { margin-top:10px; font-size:13px; }
  .msg.ok { color:var(--ok); } .msg.err { color:var(--err); }
  .qrbox { display:flex; flex-direction:column; align-items:center; gap:10px; padding:10px; }
  .qrbox img { width:280px; max-width:100%; border:1px solid var(--line); border-radius:12px; background:#fff; }
  .steps { font-size:13px; color:var(--muted); line-height:1.7; margin:0 0 6px; padding-left:18px; }
  .pill { display:inline-block; padding:4px 11px; border-radius:999px; font-size:12px; font-weight:600; }
  .pill.on { background:#d1fae5; color:#065f46; } .pill.off { background:#fee2e2; color:#991b1b; } .pill.wait { background:#fef3c7; color:#92400e; }
  #login { max-width:380px; margin:12vh auto 0; padding:0 14px; }
  .row { display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
</style>
</head>
<body>
<div id="login" class="hidden">
  <div class="card">
    <h2 id="loginBrand">Portal Klien</h2>
    <p class="sub">Masukkan Kunci Portal yang diberikan oleh admin untuk mengelola materi &amp; WhatsApp CS AI Anda.</p>
    <label for="keyInput">Kunci Portal</label>
    <input id="keyInput" type="password" autocomplete="current-password" placeholder="contoh: abcdef-ghjkmn">
    <button class="primary" id="loginBtn">Masuk</button>
    <div id="loginMsg" class="msg"></div>
  </div>
</div>

<div id="app" class="hidden">
  <header>
    <h1 id="brandTitle">Portal CS AI</h1>
    <button id="logoutBtn">Keluar</button>
  </header>
  <main>
    <section class="card">
      <h2>Ringkasan Layanan</h2>
      <p class="sub"><span id="statusBadge"></span> • Aktif sampai <span id="expiresAt"></span></p>
      <div class="stats">
        <div class="stat"><b id="stToday">0</b><span>Chat hari ini</span></div>
        <div class="stat"><b id="stTotal">0</b><span>Total chat</span></div>
        <div class="stat"><b id="stLeads">0</b><span>Prospek masuk</span></div>
        <div class="stat"><b id="stSources">0</b><span>Materi tersimpan</span></div>
      </div>
      <p class="sub" style="margin-top:12px">Link chat publik Anda: <a id="chatLink" target="_blank" rel="noopener"></a></p>
    </section>

    <section class="card">
      <h2>📲 WhatsApp CS AI</h2>
      <p class="sub">Jadikan nomor WhatsApp Anda sebagai CS AI. Pesan pelanggan yang masuk akan dijawab otomatis oleh AI berdasarkan materi di bawah.</p>
      <div id="waBody"></div>
    </section>

    <section class="card">
      <h2>📚 Isi Materi CS AI</h2>
      <p class="sub">AI hanya menjawab berdasarkan materi yang Anda isi: daftar harga, jam buka, alamat, syarat, FAQ, dsb.</p>
      <div class="tabs">
        <div class="tab active" data-tab="text">✍️ Tulis / Tempel</div>
        <div class="tab" data-tab="file">📄 Upload File</div>
        <div class="tab" data-tab="url">🔗 Link Web</div>
      </div>
      <div id="tab-text">
        <label for="textTitle">Judul materi</label>
        <input id="textTitle" type="text" maxlength="90" placeholder="mis. Daftar Harga Layanan">
        <label for="textBody">Isi materi</label>
        <textarea id="textBody" placeholder="Tulis atau tempel informasi di sini..."></textarea>
        <button class="primary" id="addTextBtn">Simpan Materi</button>
      </div>
      <div id="tab-file" class="hidden">
        <label for="fileTitle">Judul (opsional)</label>
        <input id="fileTitle" type="text" maxlength="90">
        <label for="fileInput">File apa saja: PDF, Word, Excel, PowerPoint, foto/gambar, audio, video, teks, dll — maks 10 MB</label>
        <input id="fileInput" type="file">
        <button class="primary" id="addFileBtn">Upload &amp; Baca File</button>
      </div>
      <div id="tab-url" class="hidden">
        <label for="urlTitle">Judul (opsional)</label>
        <input id="urlTitle" type="text" maxlength="90">
        <label for="urlInput">Link halaman web / Google Docs / YouTube</label>
        <input id="urlInput" type="url" placeholder="https://...">
        <button class="primary" id="addUrlBtn">Ambil Isi Link</button>
      </div>
      <div id="addMsg" class="msg"></div>
    </section>

    <section class="card">
      <h2>Daftar Materi</h2>
      <div id="sourceList"></div>
    </section>

    <section class="card">
      <h2>⚙️ Pengaturan</h2>
      <label for="welcomeMsg">Pesan sambutan (chat web)</label>
      <textarea id="welcomeMsg" style="min-height:70px" maxlength="400"></textarea>
      <label>Pertanyaan cepat (maks 4, satu per baris)</label>
      <textarea id="quickPrompts" style="min-height:90px"></textarea>
      <label class="row" style="font-weight:500"><input type="checkbox" id="waEnabled"> Balas otomatis pesan WhatsApp pelanggan</label>
      <button class="primary" id="saveSettingsBtn">Simpan Pengaturan</button>
      <div id="settingsMsg" class="msg"></div>
    </section>
  </main>
</div>

<script>
(function () {
  var SLUG = ${safeSlug};
  var API = "/api/portal/" + encodeURIComponent(SLUG);
  var $ = function (id) { return document.getElementById(id); };
  var state = null;
  var qrTimer = null;

  function setMsg(el, text, ok) { el.textContent = text || ""; el.className = "msg " + (ok ? "ok" : "err"); }

  async function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || "GET", credentials: "same-origin", headers: {} };
    if (opts.json !== undefined) { init.method = opts.method || "POST"; init.headers["content-type"] = "application/json"; init.body = JSON.stringify(opts.json); }
    if (opts.form) { init.method = "POST"; init.body = opts.form; }
    var res = await fetch(API + path, init);
    var data = await res.json().catch(function () { return { ok: false, error: "Respons server tidak valid." }; });
    if (res.status === 401 && data.code === "AUTH") { showLogin(); }
    return data;
  }

  function applyAccent(hex) {
    if (/^#[0-9a-fA-F]{6}$/.test(hex || "")) document.documentElement.style.setProperty("--accent", hex);
  }

  async function showLogin() {
    stopQr();
    $("app").classList.add("hidden");
    $("login").classList.remove("hidden");
    var info = await fetch(API + "/info").then(function (r) { return r.json(); }).catch(function () { return null; });
    if (info && info.ok) { $("loginBrand").textContent = info.brandName; applyAccent(info.accentColor); }
  }

  async function load() {
    var data = await api("/state");
    if (!data.ok) { if (data.code !== "AUTH") alert(data.error || "Gagal memuat data"); return; }
    state = data;
    $("login").classList.add("hidden");
    $("app").classList.remove("hidden");
    render();
  }

  function render() {
    var t = state.tenant;
    applyAccent(t.accentColor);
    document.title = "Portal " + t.brandName;
    $("brandTitle").textContent = "Portal CS AI • " + t.brandName;
    $("statusBadge").textContent = t.statusBadge;
    $("expiresAt").textContent = t.expiresAt;
    $("stToday").textContent = t.todayChats + "/" + t.dailyLimit;
    $("stTotal").textContent = t.totalChats;
    $("stLeads").textContent = t.totalLeads;
    $("stSources").textContent = state.materi.sources.length;
    var link = $("chatLink"); link.textContent = location.origin + t.chatUrl; link.href = t.chatUrl;
    if (document.activeElement !== $("welcomeMsg")) $("welcomeMsg").value = t.welcomeMsg;
    if (document.activeElement !== $("quickPrompts")) $("quickPrompts").value = t.quickPrompts.join("\\n");
    $("waEnabled").checked = t.waEnabled;
    renderSources();
    renderWa();
  }

  function renderSources() {
    var box = $("sourceList"); box.textContent = "";
    var list = state.materi.sources;
    if (!list.length) {
      var e = document.createElement("p"); e.className = "sub"; e.textContent = "Belum ada materi. Tambahkan materi agar CS AI bisa menjawab pelanggan Anda."; box.appendChild(e); return;
    }
    list.forEach(function (s) {
      var row = document.createElement("div"); row.className = "src";
      var left = document.createElement("div");
      var t = document.createElement("div"); t.className = "t"; t.textContent = s.title;
      var meta = document.createElement("div"); meta.className = "p";
      var b = document.createElement("span"); b.className = "badge"; b.textContent = s.type;
      meta.appendChild(b); meta.appendChild(document.createTextNode(s.chars.toLocaleString("id-ID") + " karakter — " + (s.preview || "")));
      left.appendChild(t); left.appendChild(meta);
      var del = document.createElement("button"); del.className = "danger"; del.textContent = "Hapus";
      del.onclick = async function () {
        if (!confirm("Hapus materi \\"" + s.title + "\\"?")) return;
        del.disabled = true;
        var r = await api("/source/delete", { json: { id: s.id } });
        if (!r.ok) alert(r.error || "Gagal menghapus"); await load();
      };
      row.appendChild(left); row.appendChild(del); box.appendChild(row);
    });
  }

  function stopQr() { if (qrTimer) { clearInterval(qrTimer); qrTimer = null; } }

  function renderWa() {
    var box = $("waBody"); var wa = state.wa; box.textContent = "";
    stopQr();
    if (wa.gatewayError) {
      var p = document.createElement("p"); p.className = "msg err"; p.textContent = "Layanan WhatsApp sementara tidak tersedia: " + wa.gatewayError; box.appendChild(p);
    }
    if (wa.connected) {
      var pill = document.createElement("span"); pill.className = "pill on"; pill.textContent = "✅ Terhubung";
      var ph = document.createElement("p"); ph.appendChild(pill); ph.appendChild(document.createTextNode("  Nomor: +" + (wa.phone || "-")));
      var hint = document.createElement("p"); hint.className = "sub"; hint.textContent = "Pelanggan yang mengirim pesan ke nomor ini akan dijawab otomatis oleh CS AI. Anda tetap bisa memakai WhatsApp di HP seperti biasa.";
      var off = document.createElement("button"); off.className = "ghost"; off.textContent = "Putuskan WhatsApp";
      off.onclick = async function () {
        if (!confirm("Putuskan WhatsApp dari CS AI? Pesan pelanggan tidak akan dijawab lagi.")) return;
        off.disabled = true; await api("/wa/logout", { json: {} }); await load();
      };
      box.appendChild(ph); box.appendChild(hint); box.appendChild(off); return;
    }
    var pill2 = document.createElement("span"); pill2.className = "pill off"; pill2.textContent = "Belum terhubung";
    box.appendChild(pill2);
    var ol = document.createElement("ol"); ol.className = "steps";
    ["Klik tombol Hubungkan WhatsApp di bawah, lalu tunggu QR Code muncul.",
     "Di HP, buka WhatsApp → Pengaturan (⋮) → Perangkat Tertaut → Tautkan Perangkat.",
     "Arahkan kamera HP ke QR Code. Selesai — nomor Anda kini menjadi WhatsApp CS AI."].forEach(function (x) {
      var li = document.createElement("li"); li.textContent = x; ol.appendChild(li);
    });
    ol.style.marginTop = "12px"; box.appendChild(ol);
    var btn = document.createElement("button"); btn.className = "primary"; btn.textContent = "📷 Hubungkan WhatsApp";
    var qrWrap = document.createElement("div"); qrWrap.className = "qrbox";
    var msg = document.createElement("div"); msg.className = "msg";
    btn.onclick = async function () {
      btn.disabled = true; setMsg(msg, "Menyiapkan sesi WhatsApp...", true);
      var r = await api("/wa/start", { json: {} });
      if (!r.ok) { btn.disabled = false; setMsg(msg, r.error || "Gagal membuat sesi", false); return; }
      pollQr(qrWrap, msg);
    };
    box.appendChild(btn); box.appendChild(msg); box.appendChild(qrWrap);
    if (wa.configured && wa.status !== "idle") { btn.disabled = true; pollQr(qrWrap, msg); }
  }

  function pollQr(qrWrap, msg) {
    stopQr();
    var tries = 0;
    async function tick() {
      tries++;
      if (tries > 90) { stopQr(); setMsg(msg, "QR kedaluwarsa. Muat ulang halaman lalu klik Hubungkan WhatsApp lagi.", false); return; }
      var r = await api("/wa/qr");
      if (r.connected) { stopQr(); await load(); return; }
      if (r.ok && r.png) {
        qrWrap.textContent = "";
        var img = document.createElement("img"); img.alt = "QR Code WhatsApp"; img.src = r.png; qrWrap.appendChild(img);
        setMsg(msg, "Scan QR di atas dengan WhatsApp Anda. Halaman otomatis memperbarui QR & status.", true);
      } else if (r.error) { setMsg(msg, r.pending ? "Menunggu QR dari server..." : r.error, !!r.pending); }
      var st = await api("/wa/status");
      if (st.ok && st.wa && st.wa.connected) { stopQr(); await load(); }
    }
    tick(); qrTimer = setInterval(tick, 4000);
  }

  // Tabs
  document.querySelectorAll(".tab").forEach(function (tab) {
    tab.onclick = function () {
      document.querySelectorAll(".tab").forEach(function (x) { x.classList.toggle("active", x === tab); });
      ["text", "file", "url"].forEach(function (k) { $("tab-" + k).classList.toggle("hidden", k !== tab.dataset.tab); });
    };
  });

  async function submitAdd(btn, call, reset) {
    btn.disabled = true; setMsg($("addMsg"), "Memproses materi... (file besar bisa memakan waktu)", true);
    try {
      var r = await call();
      if (r.ok) { setMsg($("addMsg"), "✅ Materi \\"" + r.source.title + "\\" berhasil disimpan.", true); reset(); await load(); }
      else setMsg($("addMsg"), r.error || "Gagal menyimpan materi", false);
    } finally { btn.disabled = false; }
  }
  $("addTextBtn").onclick = function () {
    submitAdd($("addTextBtn"), function () { return api("/source/text", { json: { title: $("textTitle").value, text: $("textBody").value } }); },
      function () { $("textTitle").value = ""; $("textBody").value = ""; });
  };
  $("addUrlBtn").onclick = function () {
    submitAdd($("addUrlBtn"), function () { return api("/source/url", { json: { title: $("urlTitle").value, url: $("urlInput").value } }); },
      function () { $("urlTitle").value = ""; $("urlInput").value = ""; });
  };
  $("addFileBtn").onclick = function () {
    var f = $("fileInput").files[0];
    if (!f) { setMsg($("addMsg"), "Pilih file terlebih dahulu.", false); return; }
    submitAdd($("addFileBtn"), function () {
      var fd = new FormData(); fd.append("file", f); fd.append("title", $("fileTitle").value);
      return api("/source/file", { form: fd });
    }, function () { $("fileInput").value = ""; $("fileTitle").value = ""; });
  };

  $("saveSettingsBtn").onclick = async function () {
    var prompts = $("quickPrompts").value.split("\\n").map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 4);
    var r = await api("/settings", { json: { welcomeMsg: $("welcomeMsg").value, quickPrompts: prompts, waEnabled: $("waEnabled").checked } });
    setMsg($("settingsMsg"), r.ok ? "✅ Pengaturan disimpan." : (r.error || "Gagal menyimpan"), r.ok);
  };

  $("loginBtn").onclick = async function () {
    var r = await api("/login", { json: { key: $("keyInput").value } });
    if (r.ok) { $("keyInput").value = ""; setMsg($("loginMsg"), "", true); await load(); }
    else setMsg($("loginMsg"), r.error || "Login gagal", false);
  };
  $("keyInput").addEventListener("keydown", function (e) { if (e.key === "Enter") $("loginBtn").click(); });
  $("logoutBtn").onclick = async function () { await api("/logout", { json: {} }); showLogin(); };

  load().then(function () { if ($("app").classList.contains("hidden")) showLogin(); });
})();
</script>
</body>
</html>`;
}
