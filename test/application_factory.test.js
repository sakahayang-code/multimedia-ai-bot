import test from "node:test";
import assert from "node:assert/strict";
import { checkHostingCompatibility, createApplicationPlan, getApplicationFactoryCatalog, listApplicationProjects, getApplicationProject } from "../src/lib/application_factory.js";

test("catalog exposes RumahWeb and gated deployment phases", () => {
  const c = getApplicationFactoryCatalog();
  assert.ok(c.targets.some(x => x.id === "rumahweb-cpanel"));
  assert.equal(c.safety.executesDeployment, false);
  assert.equal(c.safety.requiresHumanApprovalForProduction, true);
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
