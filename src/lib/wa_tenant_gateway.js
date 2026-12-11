/**
 * wa_tenant_gateway.js - Helper WhatsApp Gateway untuk sesi per-klien (CS AI Portal)
 *
 * Setiap klien CS AI mendapat satu sesi WhatsApp terpisah di Gateway dengan ID `cs_<tenantId>`.
 * Kredensial/URL Gateway dibaca dari tabel `settings` yang sama dengan bot utama.
 */

export const TENANT_WA_PREFIX = "cs_";

export function isTenantWaSession(sessionId) {
  return typeof sessionId === "string" && sessionId.startsWith(TENANT_WA_PREFIX);
}

export function tenantWaSessionId(tenant) {
  const safe = String(tenant?.id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 36);
  return `${TENANT_WA_PREFIX}${safe}`;
}

async function getGatewayConfig(env) {
  try {
    const { results } = await env.DB.prepare(
      "SELECT key, value FROM settings WHERE key IN ('wa_gateway_url', 'wa_gateway_secret')"
    ).all();
    const map = {};
    for (const r of results || []) map[r.key] = r.value;
    return {
      url: String(map.wa_gateway_url || "").trim().replace(/\/+$/, ""),
      secret: String(map.wa_gateway_secret || env.WA_GATEWAY_SECRET || "").trim()
    };
  } catch {
    return { url: "", secret: "" };
  }
}

async function gatewayFetch(env, path, { method = "GET", body, timeoutMs = 15000 } = {}) {
  const cfg = await getGatewayConfig(env);
  if (!cfg.url || !cfg.secret) {
    return { ok: false, status: 0, error: "Gateway WhatsApp belum dikonfigurasi oleh admin." };
  }
  try {
    const res = await fetch(`${cfg.url}${path}`, {
      method,
      headers: {
        "x-gateway-secret": cfg.secret,
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs)
    });
    return { ok: res.ok, status: res.status, res };
  } catch (err) {
    return { ok: false, status: 0, error: `Gateway tidak dapat dihubungi: ${err?.message || err}` };
  }
}

export async function createTenantWaSession(env, sessionId, name) {
  const r = await gatewayFetch(env, "/sessions/create", {
    method: "POST",
    body: { id: sessionId, name: String(name || sessionId).slice(0, 60) }
  });
  if (r.error) return { ok: false, error: r.error };
  const data = await r.res.json().catch(() => ({}));
  if (!r.ok || data.ok === false) {
    return {
      ok: false,
      error: r.status === 404
        ? "Gateway belum diperbarui ke versi multi-klien. Hubungi admin untuk update Gateway."
        : (data.error || `Gateway HTTP ${r.status}`)
    };
  }
  return { ok: true, ...data };
}

export async function getTenantWaStatus(env, sessionId) {
  const r = await gatewayFetch(env, `/status?session=${encodeURIComponent(sessionId)}`, { timeoutMs: 8000 });
  if (r.error) return { ok: false, error: r.error };
  if (!r.ok) return { ok: false, error: `Gateway HTTP ${r.status}` };
  const data = await r.res.json().catch(() => ({}));

  // Gateway versi terbaru mengembalikan satu sesi pada /status?session=<id>.
  // Beberapa versi/konfigurasi lama mengembalikan daftar sessions[].
  // Cari ID tenant secara eksplisit agar status bot utama tidak pernah
  // dianggap sebagai status WhatsApp milik klien.
  const session = data.id === sessionId
    ? data
    : (Array.isArray(data.sessions)
        ? data.sessions.find(item => item && String(item.id || "") === String(sessionId))
        : null);

  if (!session) {
    return { ok: true, exists: false, connected: false, status: "none", hasQr: false };
  }

  const status = String(session.status || "unknown").toLowerCase();
  const connected = session.connected === true || status === "connected";
  return {
    ok: true,
    exists: true,
    connected,
    status: connected ? "connected" : status,
    phone: session.user?.phone || session.user?.id?.split("@")[0] || null,
    name: session.user?.name || null,
    hasQr: Boolean(session.hasQr),
    hasSavedSession: Boolean(session.hasSavedSession)
  };
}

export async function fetchTenantWaQr(env, sessionId) {
  const r = await gatewayFetch(env, `/qr.png?session=${encodeURIComponent(sessionId)}`, { timeoutMs: 14000 });
  if (r.error) return { ok: false, error: r.error };
  if (!r.ok) {
    const text = await r.res.text().catch(() => "");
    return { ok: false, connected: r.status === 400, error: text || `Gateway HTTP ${r.status}` };
  }
  const buf = new Uint8Array(await r.res.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) {
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  }
  return { ok: true, pngBase64: btoa(bin) };
}

export async function logoutTenantWaSession(env, sessionId) {
  const r = await gatewayFetch(env, `/logout?session=${encodeURIComponent(sessionId)}`, { method: "POST", body: {}, timeoutMs: 15000 });
  if (r.error) return { ok: false, error: r.error };
  return { ok: r.ok };
}

export async function deleteTenantWaSession(env, sessionId) {
  const r = await gatewayFetch(env, "/sessions/delete", { method: "POST", body: { id: sessionId }, timeoutMs: 15000 });
  if (r.error) return { ok: false, error: r.error };
  return { ok: r.ok };
}
