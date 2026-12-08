import test from "node:test";
import assert from "node:assert/strict";
import { runCloudflareDoctor } from "../src/lib/ai_doctor.js";
import { analyzeGitHubRepair, createGitHubRepairPullRequest } from "../src/lib/github_repair.js";

test("Cloudflare Doctor returns a structured read-only report", async () => {
  const report = await runCloudflareDoctor({
    DB: { prepare: () => ({ first: async () => ({ ok: 1 }) }) },
    TELEGRAM_BOT_TOKEN: "",
    AI: {}
  });
  assert.equal(report.overall, "attention_required");
  assert.ok(Array.isArray(report.checks));
  assert.ok(report.checks.some(item => item.name === "d1_connectivity" && item.status === "healthy"));
});

test("GitHub repair rejects unsafe paths before any network request", async () => {
  const result = await analyzeGitHubRepair({}, { problem: "Ada bug pada proses autentikasi", paths: ["../../wrangler.jsonc"] });
  assert.equal(result.ok, false);
  assert.match(result.error, /diizinkan/);
});

test("GitHub repair requires a bounded problem statement and file list", async () => {
  const short = await analyzeGitHubRepair({}, { problem: "bug", paths: ["src/index.js"] });
  assert.equal(short.ok, false);
  assert.match(short.error, /minimal 12 karakter/);
});

test("GitHub repair rejects deployment workflow paths", async () => {
  const result = await analyzeGitHubRepair({}, {
    problem: "Perbaiki pemeriksaan health check yang gagal",
    paths: [".github/workflows/deploy-production.yml"]
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /diizinkan/);
});

test("GitHub repair PR creation requires explicit administrator approval", async () => {
  const result = await createGitHubRepairPullRequest({}, { approved: false, proposal: { patches: [] } });
  assert.equal(result.ok, false);
  assert.match(result.error, /Persetujuan admin/);
});

test("GitHub repair PR creation rejects empty or invalid proposals", async () => {
  const result = await createGitHubRepairPullRequest({}, { approved: true, proposal: { patches: [] } });
  assert.equal(result.ok, false);
  assert.match(result.error, /Proposal tidak valid/);
});
