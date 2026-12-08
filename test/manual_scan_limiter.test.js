import test from "node:test";
import assert from "node:assert/strict";
import {
  claimManualScanSlot,
  releaseManualScanSlot,
  MANUAL_SCAN_COOLDOWN_MS
} from "../src/lib/manual_scan_limiter.js";

function createFakeD1() {
  const values = new Map();
  return {
    values,
    prepare(sql) {
      let params = [];
      return {
        bind(...args) { params = args; return this; },
        async first() {
          if (sql.startsWith("INSERT INTO settings")) {
            const [key, value, cutoff] = params;
            const previous = values.get(key);
            if (previous === undefined || Number(previous) <= Number(cutoff)) {
              values.set(key, value);
              return { value };
            }
            return null;
          }
          const [key] = params;
          return values.has(key) ? { value: values.get(key) } : null;
        },
        async run() {
          const [key, value] = params;
          if (values.get(key) === value) values.delete(key);
          return { meta: { changes: 1 } };
        }
      };
    }
  };
}

test("manual scan slot allows first claim and reports remaining cooldown", async () => {
  const db = createFakeD1();
  const first = await claimManualScanSlot(db, 100_000);
  assert.deepEqual(first, { ok: true, claimedAt: 100_000 });

  const blocked = await claimManualScanSlot(db, 110_000);
  assert.deepEqual(blocked, { ok: false, retryAfterSeconds: 50 });
});

test("manual scan slot becomes available at the 60-second boundary", async () => {
  const db = createFakeD1();
  await claimManualScanSlot(db, 100_000);
  const next = await claimManualScanSlot(db, 100_000 + MANUAL_SCAN_COOLDOWN_MS);
  assert.deepEqual(next, { ok: true, claimedAt: 160_000 });
});

test("concurrent manual scan claims allow only one request", async () => {
  const db = createFakeD1();
  const results = await Promise.all([
    claimManualScanSlot(db, 200_000),
    claimManualScanSlot(db, 200_000)
  ]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.filter(result => !result.ok).length, 1);
});

test("failed scan releases only its own reservation", async () => {
  const db = createFakeD1();
  await claimManualScanSlot(db, 300_000);
  await claimManualScanSlot(db, 360_000);
  await releaseManualScanSlot(db, 300_000);
  assert.equal(db.values.get("self_healing_manual_scan_ms"), "360000");
});
