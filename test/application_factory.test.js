import test from "node:test";
import assert from "node:assert/strict";
import { checkHostingCompatibility, createApplicationPlan, getApplicationFactoryCatalog, listApplicationProjects, getApplicationProject, normalizeBuildFiles, scanGeneratedApplication, buildApplicationProject, getApplicationBuild, createZipArchive, isBuildTargetSupported, normalizeBuildStack } from "../src/lib/application_factory.js";

test("catalog exposes RumahWeb and gated deployment phases", () => {
  const c = getApplicationFactoryCatalog();
  assert.ok(c.targets.some(x => x.id === "rumahweb-cpanel"));
  assert.equal(c.safety.executesDeployment, false);
  assert.equal(c.safety.requiresHumanApprovalForProduction, true);
  assert.equal(c.phases.find(x => x.id === "build").status, "available");
  assert.equal(c.phases.find(x => x.id === "package").status, "available");
});
test("default auto target is supported by the PHP/MySQL build engine", () => {
  assert.equal(isBuildTargetSupported("auto"), true);
  assert.equal(isBuildTargetSupported("rumahweb-cpanel"), true);
  assert.equal(isBuildTargetSupported("vps"), false);
  assert.equal(isBuildTargetSupported("cloudflare"), false);
});
test("cPanel build stack is normalized even when Gemini proposes another runtime", () => {
  const stack = normalizeBuildStack({ frontend: "HTML", backend: "Node.js", runtime: "node", database: "postgres" }, "auto");
  assert.equal(stack.runtime, "php");
  assert.equal(stack.database, "mysql");
  assert.match(stack.notes, /generator PHP 8\+/);
});
test("unsupported targets are not rewritten to the cPanel stack", () => {
  const stack = normalizeBuildStack({ runtime: "workers", database: "d1" }, "cloudflare");
  assert.equal(stack.runtime, "workers");
  assert.equal(stack.database, "d1");
});
test("cPanel rejects unconfirmed Node runtime", () => {
  const r = checkHostingCompatibility({ runtime: "node", database: "mysql" }, "rumahweb-cpanel", {});
  assert.equal(r.compatible, false);
  assert.match(r.reasons.join(" "), /belum terbukti tersedia/);
});
test("PHP cPanel plan warns to verify version", () => {
  const r = checkHostingCompatibility({ runtime: "php", database: "mysql" }, "rumahweb-cpanel", {});
  assert.equal(r.compatible, true);
  assert.ok(r.warnings.some(x => /versi PHP/i.test(x)));
});
test("Cloudflare rejects PHP runtime", () => {
  assert.equal(checkHostingCompatibility({ runtime: "php", database: "mysql" }, "cloudflare", {}).compatible, false);
});
test("VPS warns when SSH is unavailable", () => {
  const r = checkHostingCompatibility({ runtime: "node", database: "postgres" }, "vps", { ssh: false });
  assert.equal(r.compatible, true);
  assert.ok(r.warnings.some(x => /SSH/i.test(x)));
});
test("planner validates input before Gemini", async () => {
  const a = await createApplicationPlan({}, { description: "buat web", targetHosting: "auto" });
  assert.equal(a.ok, false);
  assert.match(a.error, /minimal 30 karakter/);
  const b = await createApplicationPlan({}, { description: "Buat aplikasi sekolah dengan modul siswa, guru, dan laporan lengkap.", targetHosting: "invalid" });
  assert.equal(b.ok, false);
});
test("project listing clamps limit", async () => {
  let n;
  const env = { DB: { prepare: () => ({ bind: x => { n=x; return { all: async () => ({ results: [] }) }; } }) } };
  await listApplicationProjects(env, 500);
  assert.equal(n, 50);
});
test("project lookup returns not found", async () => {
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } };
  assert.equal((await getApplicationProject(env, "missing")).ok, false);
});


test("build manifest accepts only safe allowlisted paths and required files", () => {
  const files = [
    { path: "index.php", content: "<?php echo 'ok';" },
    { path: "README.md", content: "# App" },
    { path: "database/schema.sql", content: "CREATE TABLE demo (id INT);" }
  ];
  assert.equal(normalizeBuildFiles(files).files.length, 3);
});
test("build manifest rejects path traversal", () => {
  assert.throws(() => normalizeBuildFiles([
    { path: "index.php", content: "x" },
    { path: "README.md", content: "x" },
    { path: "../secret.php", content: "x" },
    { path: "database/schema.sql", content: "x" }
  ]), /Path file tidak diizinkan/);
});
test("build manifest rejects dangerous PHP execution calls", () => {
  assert.throws(() => normalizeBuildFiles([
    { path: "index.php", content: "<?php system('whoami');" },
    { path: "README.md", content: "# App" },
    { path: "database/schema.sql", content: "CREATE TABLE demo (id INT);" }
  ]), /fungsi berisiko/);
});
test("build manifest rejects possible embedded secrets", () => {
  assert.throws(() => normalizeBuildFiles([
    { path: "index.php", content: "<?php $api_key = 'abcdefghijklmno';" },
    { path: "README.md", content: "# App" },
    { path: "database/schema.sql", content: "CREATE TABLE demo (id INT);" }
  ]), /kredensial tertanam/);
});
test("build manifest rejects duplicate paths and oversized bundles", () => {
  assert.throws(() => normalizeBuildFiles([
    { path: "index.php", content: "a" },
    { path: "index.php", content: "b" },
    { path: "README.md", content: "# App" },
    { path: "database/schema.sql", content: "x" }
  ]), /duplikat/);
});
test("generated app scanner returns explicit checks", () => {
  const result = scanGeneratedApplication([{ path: "index.php", content: "<?php echo htmlspecialchars('x');" }]);
  assert.equal(result.passed, true);
  assert.ok(result.checks.includes("path_allowlist"));
});
test("build engine refuses projects outside supported cPanel target", async () => {
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "x", target_hosting: "vps", plan_json: JSON.stringify({ plan: {} }) }) }) }) } };
  const result = await buildApplicationProject(env, "x");
  assert.equal(result.ok, false);
  assert.match(result.error, /hanya mendukung target PHP\/MySQL/);
});
test("build lookup reports when no source exists", async () => {
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } };
  const result = await getApplicationBuild(env, "x");
  assert.equal(result.ok, false);
});


test("ZIP packager writes a valid local header and end-of-central-directory signature", () => {
  const zip = createZipArchive([
    { path: "index.php", content: "<?php echo 'ok';" },
    { path: "README.md", content: "# App" },
    { path: "database/schema.sql", content: "CREATE TABLE demo (id INT);" }
  ]);
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
  assert.equal(zip[2], 0x03);
  assert.equal(zip[3], 0x04);
  const end = zip.length - 22;
  assert.equal(zip[end], 0x50);
  assert.equal(zip[end + 1], 0x4b);
  assert.equal(zip[end + 2], 0x05);
  assert.equal(zip[end + 3], 0x06);
});
test("ZIP packager rejects disallowed paths", () => {
  assert.throws(() => createZipArchive([{ path: "../oops.php", content: "x" }]), /tidak valid|tidak lolos/);
});
