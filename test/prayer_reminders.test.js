import test from "node:test";
import assert from "node:assert/strict";
import { getLocalDateParts, parsePrayerTimings, normalizeCachedPrayerTimings, summarizeUnresolvedPrayerDeliveries, isPrayerReminderDue, isValidIndonesiaCoordinatesAndTimezone, buildPrayerTimingsUrl, processWithConcurrency, getLatePrayerDeliveryState } from "../src/lib/prayer_reminders.js";

test("getLocalDateParts converts UTC instants into the configured Indonesian timezone", () => {
  const instant = Date.parse("2026-12-09T00:30:00.000Z");
  assert.deepEqual(getLocalDateParts(instant, "Asia/Jakarta"), {
    date: "2026-12-09", apiDate: "09-12-2026", minute: 450
  });
  assert.deepEqual(getLocalDateParts(instant, "Asia/Jayapura"), {
    date: "2026-12-09", apiDate: "09-12-2026", minute: 570
  });
});

test("parsePrayerTimings converts all five Aladhan timings into minute-of-day values", () => {
  assert.deepEqual(parsePrayerTimings({
    Fajr: "04:25 (+07)", Dhuhr: "11:50", Asr: "15:10",
    Maghrib: "17:58", Isha: "19:08"
  }), { Fajr: 265, Dhuhr: 710, Asr: 910, Maghrib: 1078, Isha: 1148 });
});

test("parsePrayerTimings rejects missing and out-of-range times", () => {
  assert.throws(() => parsePrayerTimings({}), /Subuh/);
  assert.throws(() => parsePrayerTimings({
    Fajr: "25:00", Dhuhr: "11:50", Asr: "15:10", Maghrib: "17:58", Isha: "19:08"
  }), /Subuh/);
  assert.throws(() => parsePrayerTimings({
    Fajr: "04:25garbage", Dhuhr: "11:50", Asr: "15:10", Maghrib: "17:58", Isha: "19:08"
  }), /Subuh/);
});

test("cached prayer timings must contain all five valid minute-of-day values", () => {
  const valid = { Fajr: 265, Dhuhr: 710, Asr: 910, Maghrib: 1078, Isha: 1148 };
  assert.deepEqual(normalizeCachedPrayerTimings(valid), valid);
  assert.equal(normalizeCachedPrayerTimings({ ...valid, Isha: null }), null);
  assert.equal(normalizeCachedPrayerTimings({ ...valid, Fajr: 1440 }), null);
  assert.equal(normalizeCachedPrayerTimings({ Fajr: 265 }), null);
  assert.equal(normalizeCachedPrayerTimings("not-json"), null);
});

test("unresolved prayer delivery states are visible for manual reconciliation", () => {
  assert.deepEqual(summarizeUnresolvedPrayerDeliveries(JSON.stringify({
    "2026-12-09": {
      Fajr: { wa: "unknown", telegram: true },
      Dhuhr: { wa: "retryable", telegram: "pending" },
      Asr: { wa: false, telegram: false }
    }
  })), [
    "2026-12-09 Subuh WhatsApp: unknown",
    "2026-12-09 Dzuhur WhatsApp: retryable"
  ]);
  assert.deepEqual(summarizeUnresolvedPrayerDeliveries("{broken"), []);
});

test("isPrayerReminderDue accepts only the configured delivery window", () => {
  assert.equal(isPrayerReminderDue(300, 300), true);
  assert.equal(isPrayerReminderDue(310, 300), true);
  assert.equal(isPrayerReminderDue(311, 300), false);
  assert.equal(isPrayerReminderDue(299, 300), false);
});

test("coordinate range and supported Indonesian timezone are validated without guessing timezone from longitude", () => {
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-7.3274, 108.2207, "Asia/Jakarta"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-8.65, 115.22, "Asia/Makassar"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-5.1, 119.4, "Asia/Makassar"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(1.0, 125.5, "Asia/Makassar"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-3.7, 127.3, "Asia/Jayapura"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(1.0, 125.5, "Asia/Jayapura"), false);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-3.7, 127.3, "Asia/Makassar"), false);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-2.5, 140.7, "Asia/Jayapura"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-7.3274, 108.2207, "Asia/Makassar"), false);
  // Obvious timezone mismatches are rejected by approximate regional bands.
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-8.65, 115.22, "Asia/Jakarta"), false);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-0.5, 117.1, "Asia/Jakarta"), false);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-8.65, 115.22, "Asia/Makassar"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-8.65, 115.22, "Asia/Invalid"), false);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(40.7, -74, "Asia/Jakarta"), false);
});


test("late prayer state preserves successful and ambiguous channel outcomes", () => {
  assert.deepEqual(getLatePrayerDeliveryState({ wa: true, telegram: false }), {
    wa: true, skipped: true
  });
  assert.deepEqual(getLatePrayerDeliveryState({ wa: "unknown", telegram: "pending" }), {
    wa: "unknown", skipped: true
  });
  assert.deepEqual(getLatePrayerDeliveryState({}), {
    wa: "skipped", skipped: true
  });
});

test("Aladhan timings URL explicitly uses each recipient timezone", () => {
  const url = buildPrayerTimingsUrl({
    latitude: -7.3274, longitude: 108.2207, method: 20,
    school: 0, timezone: "Asia/Jakarta"
  }, { apiDate: "09-12-2026" });
  assert.equal(url.searchParams.get("timezonestring"), "Asia/Jakarta");
  assert.equal(url.searchParams.get("method"), "20");
  assert.equal(url.searchParams.get("school"), "0");
});

test("bounded concurrent processing handles every recipient exactly once", async () => {
  const items = Array.from({ length: 37 }, (_, i) => i);
  const visited = [];
  let active = 0;
  let maximumActive = 0;
  await processWithConcurrency(items, 5, async item => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve => setTimeout(resolve, 2));
    visited.push(item);
    active--;
  });
  assert.equal(visited.length, items.length);
  assert.equal(new Set(visited).size, items.length);
  assert.ok(maximumActive <= 5);
  assert.ok(maximumActive > 1);
});


class FakePrayerD1 {
  constructor(row) { this.row = { ...row }; this.claimedKey = null; }
  prepare(sql) {
    let values = [];
    const db = this;
    const statement = {
      bind(...args) { values = args; return statement; },
      run: async () => {
        if (sql.includes("last_attempt_key=?") && sql.includes("last_status='sending'")) {
          const [key] = values;
          const saved = JSON.parse(db.row.sent_json || "{}");
          const hasRetryable = Object.values(saved).some(day => Object.values(day || {}).some(state =>
            state && (state.wa === "retryable")));
          if (db.claimedKey === key && !hasRetryable) return { meta: { changes: 0 } };
          db.claimedKey = key;
          db.row.last_attempt_key = key;
          return { meta: { changes: 1 } };
        }
        if (sql.includes("SET sent_json=?")) {
          db.row.sent_json = values[0];
          db.row.last_status = values[1];
          return { meta: { changes: 1 } };
        }
        if (sql.includes("last_processed_seq=")) {
          db.row.last_processed_seq = (db.row.last_processed_seq || 0) + 1;
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
      all: async () => ({ results: [db.row] }),
      first: async () => db.row
    };
    return statement;
  }
}

function makePrayerCronEnv() {
  const row = {
    id: "pr_test1234", name: "Uji", phone: "6281234567890",
    latitude: -7.3, longitude: 108.2, timezone: "Asia/Jakarta", method: 20, school: 0,
    is_active: 1, prayer_date: "2026-12-09",
    prayer_times_json: JSON.stringify({ Fajr: 265, Dhuhr: 710, Asr: 910, Maghrib: 1078, Isha: 1148 }),
    sent_json: "{}", last_processed_seq: 0
  };
  return { DB: new FakePrayerD1(row) };
}

test("WhatsApp gateway HTTP failures are classified safely for prayer reminders", async () => {
  const { classifyPrayerWaHttpStatus } = await import("../src/lib/prayer_reminders.js");
  for (const status of [400, 401, 403, 404, 422, 429]) {
    assert.equal(classifyPrayerWaHttpStatus(status), "retryable", `HTTP ${status}`);
  }
  for (const status of [408, 425, 500, 502, 503, 504]) {
    assert.equal(classifyPrayerWaHttpStatus(status), "unknown", `HTTP ${status}`);
  }
});

test("Cron sends prayer reminders only through WhatsApp", async () => {
  const { runPrayerRemindersCron } = await import("../src/lib/prayer_reminders.js");
  const env = makePrayerCronEnv();
  const nowMs = Date.parse("2026-12-08T21:30:00.000Z"); // 04:30 WIB, ten minutes after Subuh
  let waCalls = 0;
  const sendWaFn = async () => { waCalls++; return true; };

  const first = await runPrayerRemindersCron(env, { sendWaFn, nowMs });
  const second = await runPrayerRemindersCron(env, { sendWaFn, nowMs });

  assert.equal(first.attempted, 1);
  assert.equal(waCalls, 1);
  assert.equal(second.attempted, 0);
  const saved = JSON.parse(env.DB.row.sent_json);
  assert.equal(saved["2026-12-09"].Fajr.wa, true);
  assert.equal(Object.hasOwn(saved["2026-12-09"].Fajr, "telegram"), false);
});

test("Cron retries only WhatsApp when the gateway explicitly marks a message retryable", async () => {
  const { runPrayerRemindersCron } = await import("../src/lib/prayer_reminders.js");
  const env = makePrayerCronEnv();
  const nowMs = Date.parse("2026-12-08T21:30:00.000Z");
  let waCalls = 0;
  const sendWaFn = async () => { waCalls++; return waCalls === 1 ? { status: "retryable" } : true; };
  await runPrayerRemindersCron(env, { sendWaFn, nowMs });
  await runPrayerRemindersCron(env, { sendWaFn, nowMs: nowMs + 5 * 60 * 1000 });
  assert.equal(waCalls, 2);
  const saved = JSON.parse(env.DB.row.sent_json);
  assert.equal(saved["2026-12-09"].Fajr.wa, true);
  assert.equal(Object.hasOwn(saved["2026-12-09"].Fajr, "telegram"), false);
});


test("Cron persists the WhatsApp gateway message ID without claiming handset delivery", async () => {
  const { runPrayerRemindersCron } = await import("../src/lib/prayer_reminders.js");
  const env = makePrayerCronEnv();
  const nowMs = Date.parse("2026-12-08T21:30:00.000Z");
  const sendWaFn = async () => ({
    status: "sent", messageId: "BAE5ABC123", session: "default",
    to: "6281234567890@s.whatsapp.net"
  });

  const result = await runPrayerRemindersCron(env, { sendWaFn, nowMs });
  const saved = JSON.parse(env.DB.row.sent_json)["2026-12-09"].Fajr;
  assert.equal(result.sent, 1);
  assert.equal(saved.wa, true);
  assert.equal(saved.gatewayMessageId, "BAE5ABC123");
  assert.equal(saved.gatewaySession, "default");
  assert.equal(saved.gatewayRecipient, "6281234567890@s.whatsapp.net");
  assert.equal(saved.gatewayStatus, "accepted");
  assert.equal(saved.gatewayAcceptedAt, new Date(nowMs).toISOString());
  assert.match(env.DB.row.last_status, /^gateway accepted Subuh$/);
});

test("Cron converts stale pending sends to unknown and does not resend them", async () => {
  const { runPrayerRemindersCron } = await import("../src/lib/prayer_reminders.js");
  const env = makePrayerCronEnv();
  env.DB.row.sent_json = JSON.stringify({
    "2026-12-09": { Fajr: { wa: "pending", pendingAt: "2026-12-08T21:25:00.000Z" } }
  });
  // The row-level claim now belongs to another prayer; pendingAt is per-prayer.
  env.DB.row.last_attempt_key = "2026-12-09:Dhuhr";
  env.DB.row.last_attempt_at = "2026-12-08 21:29:00";
  const nowMs = Date.parse("2026-12-08T21:30:00.000Z");
  let waCalls = 0;
  const result = await runPrayerRemindersCron(env, {
    sendWaFn: async () => { waCalls++; return true; }, nowMs
  });
  const saved = JSON.parse(env.DB.row.sent_json)["2026-12-09"].Fajr;
  assert.equal(waCalls, 0);
  assert.equal(result.attempted, 0);
  assert.equal(result.sent, 0);
  assert.equal(result.failed, 0);
  assert.equal(saved.wa, "unknown");
  assert.equal(env.DB.row.last_status, "partial/unknown Subuh");
});

test("Cron leaves a recent pending WhatsApp send untouched and never reclaims it", async () => {
  const { runPrayerRemindersCron } = await import("../src/lib/prayer_reminders.js");
  const env = makePrayerCronEnv();
  env.DB.row.sent_json = JSON.stringify({
    "2026-12-09": { Fajr: { wa: "pending", pendingAt: "2026-12-08T21:29:00.000Z" } }
  });
  env.DB.row.last_attempt_key = "2026-12-09:Fajr";
  env.DB.row.last_attempt_at = "2026-12-08 21:29:00";
  const nowMs = Date.parse("2026-12-08T21:30:00.000Z");
  let waCalls = 0;
  const result = await runPrayerRemindersCron(env, {
    sendWaFn: async () => { waCalls++; return true; }, nowMs
  });
  const saved = JSON.parse(env.DB.row.sent_json)["2026-12-09"].Fajr;
  assert.equal(waCalls, 0);
  assert.equal(result.attempted, 0);
  assert.equal(saved.wa, "pending");
});
