import test from "node:test";
import assert from "node:assert/strict";
import { getLocalDateParts, parsePrayerTimings, isPrayerReminderDue, isCoordinateTimezoneCompatible } from "../src/lib/prayer_reminders.js";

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

test("coordinate and Indonesian timezone must be geographically compatible", () => {
  assert.equal(isCoordinateTimezoneCompatible(-7.3274, 108.2207, "Asia/Jakarta"), true);
  assert.equal(isCoordinateTimezoneCompatible(-8.65, 115.22, "Asia/Makassar"), true);
  assert.equal(isCoordinateTimezoneCompatible(-5.1, 119.4, "Asia/Makassar"), true);
  assert.equal(isCoordinateTimezoneCompatible(-2.5, 140.7, "Asia/Jayapura"), true);
  assert.equal(isCoordinateTimezoneCompatible(-7.3274, 108.2207, "Asia/Makassar"), false);
  assert.equal(isCoordinateTimezoneCompatible(40.7, -74, "Asia/Jakarta"), false);
});
