import worker from "./index.js";
import { extractBasicToken } from "./lib/admin_auth.js";
import { claimManualScanSlot, releaseManualScanSlot } from "./lib/manual_scan_limiter.js";
import {
  getSelfHealingStatus,
  runSelfHealingScan,
  runSelfHealingCron,
  setSelfHealingEnabled
} from "./lib/self_healing.js";
import { runCloudflareDoctor } from "./lib/ai_doctor.js";
import { analyzeGitHubRepair, createGitHubRepairPullRequest } from "./lib/github_repair.js";
import { getApplicationFactoryCatalog, createApplicationPlan, listApplicationProjects, getApplicationProject, buildApplicationProject, getApplicationBuild, createApplicationZip, renderApplicationFactoryPage } from "./lib/application_factory.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  }
});

function safeEqual(left, right) {
  const a = String(left || "");
  const b = String(right || "");
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function authorizeAdmin(request, env) {
  const header = String(request.headers.get("authorization") || "");
  const token = extractBasicToken(header);
  if (!token) return false;
  let decoded = "";
  try { decoded = atob(token); }
  catch { return false; }
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const username = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);
  let expected = String(env.ADMIN_PASSWORD || "").trim();
  try {
    const row = await env.DB?.prepare("SELECT value FROM settings WHERE key='admin_password'").first();
    if (row?.value) expected = String(row.value).trim();
  } catch { return false; }
  if (!expected) return false;
  return username === "Multimediatama Ai Bot" && safeEqual(password.trim(), expected);
}

async function handleApplicationFactoryRequest(request, env, url) {
  if (!env.DB) return json({ ok: false, error: "D1 tidak tersedia." }, 503);
  if (!(await authorizeAdmin(request, env))) {
        return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
          status: 401,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "www-authenticate": 'Basic realm="Multimediatama Admin", charset="UTF-8"'
          }
        });
      }
  const origin = request.headers.get("origin");
  if (request.method === "POST" && !origin) return json({ ok: false, error: "Origin diperlukan untuk permintaan perubahan." }, 403);
  if (origin) {
    try { if (new URL(origin).origin !== url.origin) return json({ ok: false, error: "Origin tidak diizinkan." }, 403); }
    catch { return json({ ok: false, error: "Origin tidak valid." }, 403); }
  }
  if (url.pathname === "/admin/api/application-factory/catalog" && request.method === "GET") {
    return json({ ok: true, catalog: getApplicationFactoryCatalog() });
  }
  if (url.pathname === "/admin/api/application-factory/plan" && request.method === "POST") {
    const length = Number(request.headers.get("content-length") || 0);
    if (length > 12000) return json({ ok: false, error: "Permintaan terlalu besar." }, 413);
    const body = await request.json().catch(() => null);
    if (!body || typeof body.description !== "string") return json({ ok: false, error: "Body harus berisi description." }, 400);
    const now = Date.now();
    const slot = await env.DB.prepare("INSERT INTO settings(key,value) VALUES('application_factory_plan_ms',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(settings.value AS INTEGER) <= ? RETURNING value")
      .bind(String(now), String(now - 30000)).first();
    if (!slot) return json({ ok: false, error: "Pembuatan blueprint dibatasi satu kali per 30 detik." }, 429);
    const result = await createApplicationPlan(env, {
      description: body.description,
      targetHosting: body.targetHosting || "auto",
      hostingCapabilities: body.hostingCapabilities || {},
      owner: "admin"
    });
    return json(result, result.ok ? 200 : 400);
  }
  const packageRoute = url.pathname.match(/^\/admin\/api\/application-factory\/projects\/([a-f0-9-]{36})\/package$/i);
  if (packageRoute && request.method === "GET") {
    const result = await createApplicationZip(env, packageRoute[1]);
    if (!result.ok) return json(result, 404);
    return new Response(result.zip, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="' + result.filename.replace(/[^a-z0-9._-]/gi, "_") + '"',
        "content-length": String(result.zip.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      }
    });
  }
  const buildRoute = url.pathname.match(/^\/admin\/api\/application-factory\/projects\/([a-f0-9-]{36})\/build$/i);
  if (buildRoute && request.method === "POST") {
    const now = Date.now();
    const settingKey = "application_factory_build_ms";
    const slot = await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(settings.value AS INTEGER) <= ? RETURNING value")
      .bind(settingKey, String(now), String(now - 120000)).first();

    if (!slot) {
      const last = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(settingKey).first();
      const elapsed = Math.max(0, now - Number(last?.value || now));
      const retryAfterSeconds = Math.max(1, Math.ceil((120000 - elapsed) / 1000));
      return new Response(JSON.stringify({
        ok: false,
        error: `Build berhasil dibatasi maksimal satu kali setiap 120 detik. Coba lagi dalam ${retryAfterSeconds} detik.`,
        retryAfterSeconds
      }), {
        status: 429,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          "retry-after": String(retryAfterSeconds)
        }
      });
    }

    // Reserve the slot atomically to prevent concurrent builds. Failed builds release
    // their reservation so users do not have to wait 120 seconds after an internal error.
    try {
      const result = await buildApplicationProject(env, buildRoute[1]);
      if (!result.ok) {
        await env.DB.prepare("DELETE FROM settings WHERE key = ? AND value = ?")
          .bind(settingKey, String(now)).run();
      }
      return json(result, result.ok ? 200 : 400);
    } catch (error) {
      await env.DB.prepare("DELETE FROM settings WHERE key = ? AND value = ?")
        .bind(settingKey, String(now)).run().catch(() => {});
      console.error("Application Factory build failed:", error);
      return json({ ok: false, error: "Build gagal karena kesalahan internal. Silakan coba lagi." }, 500);
    }
  }
  if (buildRoute && request.method === "GET") {
    const result = await getApplicationBuild(env, buildRoute[1]);
    return json(result, result.ok ? 200 : 404);
  }
  if (url.pathname === "/admin/api/application-factory/projects" && request.method === "GET") {
    return json(await listApplicationProjects(env, url.searchParams.get("limit")));
  }
  const detail = url.pathname.match(/^\/admin\/api\/application-factory\/projects\/([a-f0-9-]{36})$/i);
  if (detail && request.method === "GET") {
    const result = await getApplicationProject(env, detail[1]);
    return json(result, result.ok ? 200 : 404);
  }
  return json({ ok: false, error: "Not found" }, 404);
}

async function handleSelfHealingApi(request, env, url) {
  if (!env.DB) return json({ ok: false, error: "D1 tidak tersedia." }, 503);
  if (!(await authorizeAdmin(request, env))) {
    return json({ ok: false, error: "Unauthorized" }, 401);
  }
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).origin !== url.origin) return json({ ok: false, error: "Origin tidak diizinkan." }, 403);
    } catch {
      return json({ ok: false, error: "Origin tidak valid." }, 403);
    }
  }

  if (url.pathname === "/admin/api/self-healing" && request.method === "GET") {
    return json(await getSelfHealingStatus(env));
  }

  if (url.pathname === "/admin/api/self-healing/scan" && request.method === "POST") {
    const now = Date.now();
    const slot = await claimManualScanSlot(env.DB, now);
    if (!slot.ok) {
      return json({
        ok: false,
        error: "Pemindaian manual dibatasi satu kali per 60 detik. Coba lagi dalam " + slot.retryAfterSeconds + " detik.",
        retryAfterSeconds: slot.retryAfterSeconds
      }, 429);
    }
    try {
      const result = await runSelfHealingScan(env);
      if (!result?.ok) {
        await releaseManualScanSlot(env.DB, slot.claimedAt).catch(() => {});
        return json(result, 503);
      }
      return json(result);
    } catch (error) {
      await releaseManualScanSlot(env.DB, slot.claimedAt).catch(() => {});
      throw error;
    }
  }

  if (url.pathname === "/admin/api/self-healing/config" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.enabled !== "boolean") {
      return json({ ok: false, error: "Body harus berisi boolean enabled." }, 400);
    }
    const config = await setSelfHealingEnabled(env, body.enabled);
    return json({ ok: true, config });
  }

  if (url.pathname === "/admin/api/self-healing/cloudflare-doctor" && request.method === "POST") {
    const now = Date.now();
    const last = await env.DB.prepare("SELECT value FROM settings WHERE key='cloudflare_doctor_scan_ms'").first();
    if (now - Number(last?.value || 0) < 60000) {
      return json({ ok: false, error: "Cloudflare Doctor dibatasi satu kali per 60 detik." }, 429);
    }
    await env.DB.prepare("INSERT INTO settings(key,value) VALUES('cloudflare_doctor_scan_ms',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(String(now)).run();
    return json(await runCloudflareDoctor(env));
  }

  if (url.pathname === "/admin/api/self-healing/github-repair/analyze" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.problem !== "string" || !Array.isArray(body.paths)) {
      return json({ ok: false, error: "Body harus berisi problem dan daftar paths." }, 400);
    }
    const now = Date.now();
    const last = await env.DB.prepare("SELECT value FROM settings WHERE key='github_repair_analysis_ms'").first();
    if (now - Number(last?.value || 0) < 60000) {
      return json({ ok: false, error: "Analisis GitHub Repair dibatasi satu kali per 60 detik." }, 429);
    }
    await env.DB.prepare("INSERT INTO settings(key,value) VALUES('github_repair_analysis_ms',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(String(now)).run();
    return json(await analyzeGitHubRepair(env, { problem: body.problem, paths: body.paths }));
  }

  if (url.pathname === "/admin/api/self-healing/github-repair/create-pr" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || body.approved !== true || !body.proposal) {
      return json({ ok: false, error: "Body harus menyertakan approved: true dan proposal yang telah ditinjau admin." }, 400);
    }
    const now = Date.now();
    const last = await env.DB.prepare("SELECT value FROM settings WHERE key='github_repair_apply_ms'").first();
    if (now - Number(last?.value || 0) < 120000) {
      return json({ ok: false, error: "Pembuatan PR perbaikan dibatasi satu kali per 120 detik." }, 429);
    }
    await env.DB.prepare("INSERT INTO settings(key,value) VALUES('github_repair_apply_ms',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(String(now)).run();
    return json(await createGitHubRepairPullRequest(env, { approved: true, proposal: body.proposal }));
  }

  return json({ ok: false, error: "Not found" }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/admin/application-factory" && request.method === "GET") {
      if (!(await authorizeAdmin(request, env))) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "www-authenticate": 'Basic realm="Multimediatama Admin", charset="UTF-8"'
      }
    });
  }
      return new Response(renderApplicationFactoryPage(), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"
        }
      });
    }
    if (url.pathname.startsWith("/admin/api/application-factory")) {
      try { return await handleApplicationFactoryRequest(request, env, url); }
      catch (error) {
        console.error("Application Factory API error:", error?.message || error);
        return json({ ok: false, error: "Application Factory mengalami kesalahan." }, 500);
      }
    }
    if (url.pathname.startsWith("/admin/api/self-healing")) {
      try { return await handleSelfHealingApi(request, env, url); }
      catch (error) {
        console.error("Self-Healing API error:", error?.message || error);
        return json({ ok: false, error: "Self-Healing API mengalami kesalahan." }, 500);
      }
    }
    return worker.fetch(request, env, ctx);
  },

  async scheduled(event, env, ctx) {
    const tasks = [];
    if (typeof worker.scheduled === "function") {
      tasks.push(Promise.resolve().then(() => worker.scheduled(event, env, ctx)));
    }
    tasks.push(Promise.resolve().then(() => runSelfHealingCron(env)));
    const results = await Promise.allSettled(tasks);
    for (const result of results) {
      if (result.status === "rejected") {
        console.error("Scheduled task failed:", result.reason?.message || result.reason);
      }
    }
  }
};
