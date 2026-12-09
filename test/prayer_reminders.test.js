import test from "node:test";
import assert from "node:assert/strict";
import { getLocalDateParts, parsePrayerTimings, isPrayerReminderDue, isValidIndonesiaCoordinatesAndTimezone, buildPrayerTimingsUrl, processWithConcurrency, getLatePrayerDeliveryState } from "../src/lib/prayer_reminders.js";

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
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-2.5, 140.7, "Asia/Jayapura"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-7.3274, 108.2207, "Asia/Makassar"), true);
  // Longitude-only heuristics incorrectly classify Bali and some Kalimantan
  // locations. The selected administrative timezone must not be guessed here.
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-8.65, 115.22, "Asia/Jakarta"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-0.5, 117.1, "Asia/Jakarta"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-8.65, 115.22, "Asia/Makassar"), true);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(-8.65, 115.22, "Asia/Invalid"), false);
  assert.equal(isValidIndonesiaCoordinatesAndTimezone(40.7, -74, "Asia/Jakarta"), false);
});


test("late prayer state preserves successful and ambiguous channel outcomes", () => {
  assert.deepEqual(getLatePrayerDeliveryState({ wa: true, telegram: false }), {
    wa: true, telegram: "skipped", skipped: true
  });
  assert.deepEqual(getLatePrayerDeliveryState({ wa: "unknown", telegram: "pending" }), {
    wa: "unknown", telegram: "pending", skipped: true
  });
  assert.deepEqual(getLatePrayerDeliveryState({}), {
    wa: "skipped", telegram: "skipped", skipped: true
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
