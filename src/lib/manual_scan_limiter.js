const MANUAL_SCAN_KEY = "self_healing_manual_scan_ms";
export const MANUAL_SCAN_COOLDOWN_MS = 60_000;

/**
 * Atomically claims the manual-scan slot across concurrent Worker requests.
 * Returns the remaining cooldown when another request owns the slot.
 */
export async function claimManualScanSlot(db, now = Date.now()) {
  const claimed = await db.prepare(
    "INSERT INTO settings(key,value) VALUES(?,?) " +
    "ON CONFLICT(key) DO UPDATE SET value=excluded.value " +
    "WHERE CAST(settings.value AS INTEGER) <= ? RETURNING value"
  ).bind(MANUAL_SCAN_KEY, String(now), String(now - MANUAL_SCAN_COOLDOWN_MS)).first();

  if (claimed) return { ok: true, claimedAt: now };

  const row = await db.prepare("SELECT value FROM settings WHERE key=?")
    .bind(MANUAL_SCAN_KEY).first();
  const last = Number(row?.value || 0);
  const retryAfterSeconds = Math.max(1, Math.ceil((MANUAL_SCAN_COOLDOWN_MS - (now - last)) / 1000));
  return { ok: false, retryAfterSeconds };
}

/** Release only the reservation created by this request; never clear a newer claim. */
export async function releaseManualScanSlot(db, claimedAt) {
  await db.prepare("DELETE FROM settings WHERE key=? AND value=?")
    .bind(MANUAL_SCAN_KEY, String(claimedAt)).run();
}
