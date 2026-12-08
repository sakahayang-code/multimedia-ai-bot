import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySelfHealingRisk,
  parseSelfHealingAssessment
} from "../src/lib/self_healing.js";

test("only explicitly low-risk probe actions are classified low", () => {
  assert.equal(classifySelfHealingRisk("retry_probe"), "low");
  assert.equal(classifySelfHealingRisk("verify_recovery"), "low");
  assert.equal(classifySelfHealingRisk("restart_local_service"), "high");
  assert.equal(classifySelfHealingRisk("restart_whatsapp_gateway"), "high");
  assert.equal(classifySelfHealingRisk("create_github_pr"), "high");
  assert.equal(classifySelfHealingRisk("database_migration"), "critical");
  assert.equal(classifySelfHealingRisk("production_deploy"), "critical");
  assert.equal(classifySelfHealingRisk("unknown_action"), "high");
});

test("parses a valid constrained Gemini assessment", () => {
  const result = parseSelfHealingAssessment(JSON.stringify({
    summary: "Gateway tidak merespons.",
    cause: "Koneksi sementara gagal.",
    action: "retry_probe",
    risk: "critical",
    verification: "Ulangi ping gateway."
  }));
  assert.equal(result.action, "retry_probe");
  assert.equal(result.risk, "low");
  assert.equal(result.summary, "Gateway tidak merespons.");
});

test("unknown AI action is downgraded to administrator review", () => {
  const result = parseSelfHealingAssessment(JSON.stringify({
    summary: "Perlu restart.",
    cause: "Proses diduga macet.",
    action: "run_shell_command",
    risk: "low",
    verification: "Cek ulang."
  }));
  assert.equal(result.action, "request_admin");
  assert.equal(result.risk, "high");
});

test("risky Gemini proposals are mapped to deterministic risk levels", () => {
  const restart = parseSelfHealingAssessment(JSON.stringify({
    summary: "Gateway perlu dimulai ulang.",
    cause: "Proses tidak merespons.",
    action: "restart_whatsapp_gateway",
    risk: "low",
    verification: "Periksa endpoint ping."
  }));
  assert.equal(restart.action, "restart_whatsapp_gateway");
  assert.equal(restart.risk, "high");

  const migration = parseSelfHealingAssessment(JSON.stringify({
    summary: "Skema perlu diperbarui.",
    cause: "Kolom belum tersedia.",
    action: "database_migration",
    risk: "low",
    verification: "Periksa skema setelah migrasi."
  }));
  assert.equal(migration.action, "database_migration");
  assert.equal(migration.risk, "critical");
});

test("invalid AI output is rejected", () => {
  assert.equal(parseSelfHealingAssessment("not json"), null);
  assert.equal(parseSelfHealingAssessment("{broken"), null);
});
