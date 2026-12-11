import test from "node:test";
import assert from "node:assert/strict";
import { runWaDailyRemindersCron } from "../src/lib/wa_daily_reminders.js";

function makeEnv(rows) {
  const state = rows.map(row => ({ is_active: 1, last_sent_date: null, last_status: null, last_error: null, claimed: false, ...row }));
  const DB = {
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async run() {
          if (sql.includes("SET last_attempt_at=datetime('now')")) {
            const row = state.find(item => item.id === values[0]);
            if (!row || !row.is_active || row.last_sent_date === values[1] || row.claimed) return { meta: { changes: 0 } };
            row.claimed = true;
            row.last_status = "sending";
            return { meta: { changes: 1 } };
          }
          if (sql.includes("SET last_sent_date=?")) {
            const row = state.find(item => item.id === values[1]);
            if (row) Object.assign(row, { last_sent_date: values[0], last_status: "sent", last_error: null });
            return { meta: { changes: row ? 1 : 0 } };
          }
          if (sql.includes("SET last_status='failed'")) {
            const row = state.find(item => item.id === values[1]);
            if (row) Object.assign(row, { last_status: "failed", last_error: values[0] });
            return { meta: { changes: row ? 1 : 0 } };
          }
          return { meta: { changes: 1 } };
        },
        async all() { return { results: state.filter(row => row.is_active && row.last_sent_date !== values[0]).map(row => ({ ...row })) }; }
      };
    }
  };
  return { DB, state };
}

const morning = Date.parse("2026-12-12T02:00:00.000Z"); // 09:00 Asia/Jakarta

test("daily WhatsApp reminder does not send before its Jakarta schedule", async () => {
  const { DB } = makeEnv([{ id: "wd_1", phone: "6281234567890", message: "Test", send_time: "08:00" }]);
  let calls = 0;
  const result = await runWaDailyRemindersCron({ DB }, { nowMs: Date.parse("2026-12-12T00:00:00.000Z"), sendWaFn: async () => { calls++; return true; } });
  assert.equal(calls, 0);
  assert.equal(result.sent, 0);
  assert.equal(result.attempted, 0);
});

test("daily WhatsApp reminder sends a due contact once and records the local date", async () => {
  const { DB, state } = makeEnv([{ id: "wd_2", phone: "6281234567890", message: "Test", send_time: "08:00" }]);
  const sent = [];
  const sendWaFn = async (phone, message) => { sent.push({ phone, message }); return true; };
  const first = await runWaDailyRemindersCron({ DB }, { nowMs: morning, sendWaFn });
  const second = await runWaDailyRemindersCron({ DB }, { nowMs: morning + 60_000, sendWaFn });
  assert.equal(first.sent, 1);
  assert.equal(first.attempted, 1);
  assert.equal(second.sent, 0);
  assert.equal(sent.length, 1);
  assert.equal(state[0].last_sent_date, "2026-12-12");
  assert.equal(state[0].last_status, "sent");
});

test("overlapping cron executions cannot claim and send the same reminder twice", async () => {
  const { DB } = makeEnv([{ id: "wd_3", phone: "6281234567890", message: "Test", send_time: "08:00" }]);
  let calls = 0;
  const sendWaFn = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 10)); return true; };
  const results = await Promise.all([
    runWaDailyRemindersCron({ DB }, { nowMs: morning, sendWaFn }),
    runWaDailyRemindersCron({ DB }, { nowMs: morning, sendWaFn })
  ]);
  assert.equal(calls, 1);
  assert.equal(results.reduce((sum, result) => sum + result.sent, 0), 1);
});

test("failed daily reminder is recorded and not immediately duplicated by another cron run", async () => {
  const { DB, state } = makeEnv([{ id: "wd_4", phone: "6281234567890", message: "Test", send_time: "08:00" }]);
  let calls = 0;
  const sendWaFn = async () => { calls++; return false; };
  const first = await runWaDailyRemindersCron({ DB }, { nowMs: morning, sendWaFn });
  const second = await runWaDailyRemindersCron({ DB }, { nowMs: morning + 60_000, sendWaFn });
  assert.equal(first.failed, 1);
  assert.equal(second.attempted, 0);
  assert.equal(calls, 1);
  assert.equal(state[0].last_status, "failed");
});
