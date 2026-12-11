import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("admin authentication has no built-in password fallback or URL credential support", () => {
  const source = read("../src/index.js");
  assert.doesNotMatch(source, /Muhdir@/);
  assert.doesNotMatch(source, /urls\.pass/);
  assert.doesNotMatch(source, /ADMIN_PASSWORD\s*\|\|\s*["'][^"']+["']/);
  assert.doesNotMatch(source, /searchParams\?\.get\(["'](?:auth|token|pwd|password|pass)["']\)/);
  assert.match(source, /if \(!expected\) return false;/);
});

test("admin password reset requires a configured Cloudflare secret and strong passwords", () => {
  const source = read("../src/index.js");
  assert.match(source, /ADMIN_PASSWORD Cloudflare Secret belum dikonfigurasi/);
  assert.match(source, /newPass\.length < 12/);
  assert.match(source, /p\.length < 12/);
});

test("WhatsApp gateway refuses a missing/default secret and compares credentials safely", () => {
  const source = read("../whatsapp-gateway/index.js");
  assert.match(source, /const GATEWAY_SECRET = String\(process\.env\.GATEWAY_SECRET \|\| ""\)\.trim\(\)/);
  assert.match(source, /GATEWAY_SECRET\.length < 32/);
  assert.match(source, /crypto\.timingSafeEqual/);
  assert.doesNotMatch(source, /GATEWAY_SECRET\s*=\s*process\.env\.GATEWAY_SECRET\s*\|\|\s*["'][^"']+["']/);
});

test("legacy admin-password migrations no longer seed credentials", () => {
  for (const path of ["../migrations/0004_reset_admin_password.sql", "../migrations/0005_set_admin_password.sql"]) {
    const source = read(path);
    assert.doesNotMatch(source, /INSERT\s+INTO\s+settings[\s\S]*admin_password/i);
  }
});

test("all Worker and gateway configuration paths have no shared default secret", () => {
  const files = [
    "../src/index.js",
    "../src/lib/wa_tenant_gateway.js",
    "../whatsapp-gateway/index.js",
    "../whatsapp-gateway/.env.example",
    "../whatsapp-gateway/docker-compose.yml",
    "../src/lib/cs_ai_saas.js",
    "../src/lib/client_portal.js"
  ];
  for (const path of files) {
    const source = read(path);
    assert.doesNotMatch(source, /multimedia-wa-secret-2026|cs-saas-fallback-secret|cs-portal-fallback-secret/);
  }
});

test("admin password reset requires Cloudflare Secret before deleting the custom password", () => {
  const source = read("../src/index.js");
  const start = source.indexOf('if (pathname === "/admin/api/password" && request.method === "POST")');
  const end = source.indexOf('if (pathname === "/admin/api/broadcast"', start);
  assert.ok(start >= 0 && end > start, "admin password route must exist");
  const route = source.slice(start, end);
  assert.match(route, /if \(body\.reset\) \{\s*if \(!String\(env\.ADMIN_PASSWORD \|\| ""\)\.trim\(\)\)/);
  assert.match(route, /ADMIN_PASSWORD Cloudflare Secret belum dikonfigurasi/);
  assert.match(route, /newPass\.length < 12[\s\S]*Sandi minimal 12 karakter/);
});
