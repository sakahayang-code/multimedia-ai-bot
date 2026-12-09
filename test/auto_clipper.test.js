import test from "node:test";
import assert from "node:assert/strict";
import { getTelegramVideoMedia, handleAutoClipperTelegramWebhook, hasValidTelegramWebhookSecret } from "../src/lib/auto_clipper.js";

const SECRET = "test-webhook-secret-32-characters";

function request(secret, path = "/webhook", method = "POST", payload = { update_id: 1 }) {
  const headers = new Headers();
  if (secret !== undefined) headers.set("x-telegram-bot-api-secret-token", secret);
  return new Request("https://example.workers.dev" + path, {
    method,
    headers,
    body: method === "POST" ? JSON.stringify(payload) : undefined
  });
}

function mockEnv(rows = [], activeCount = 0) {
  const calls = [];
  const DB = {
    prepare(sql) {
      calls.push(sql);
      return {
        bind() { return this; },
        async run() {
          const blockedInsert = sql.includes("INSERT INTO auto_clipper_jobs") && sql.includes("SELECT") && sql.includes("COUNT(*)") && activeCount >= 3;
          return { meta: { changes: blockedInsert ? 0 : 1 } };
        },
        async first() { return { active_count: activeCount }; },
        async all() { return { results: rows }; }
      };
    }
  };
  return { env: { DB, TELEGRAM_BOT_TOKEN: "bot-token", TELEGRAM_WEBHOOK_SECRET: SECRET }, calls };
}

test("webhook secret guard accepts the exact configured secret", () => {
  assert.equal(hasValidTelegramWebhookSecret(request(SECRET), { TELEGRAM_WEBHOOK_SECRET: SECRET }), true);
});

test("webhook secret guard rejects a missing configured secret", () => {
  assert.equal(hasValidTelegramWebhookSecret(request(SECRET), {}), false);
});

test("webhook secret guard rejects a missing incoming header", () => {
  assert.equal(hasValidTelegramWebhookSecret(request(undefined), { TELEGRAM_WEBHOOK_SECRET: SECRET }), false);
});

test("webhook secret guard rejects an incorrect incoming secret", () => {
  assert.equal(hasValidTelegramWebhookSecret(request("wrong-secret"), { TELEGRAM_WEBHOOK_SECRET: SECRET }), false);
});

test("invalid webhook secret exits before touching the D1 queue", async () => {
  const { env, calls } = mockEnv();
  const response = await handleAutoClipperTelegramWebhook(request("wrong-secret"), env);
  assert.equal(response, null);
  assert.equal(calls.length, 0);
});

test("valid webhook secret initializes the D1 queue before parsing the update", async () => {
  const { env, calls } = mockEnv();
  const response = await handleAutoClipperTelegramWebhook(request(SECRET), env);
  assert.equal(response, null);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /CREATE TABLE IF NOT EXISTS auto_clipper_jobs/);
  assert.match(calls[1], /CREATE INDEX IF NOT EXISTS idx_auto_clipper_jobs_status/);
});

test("video document with MIME video/mp4 is accepted when sent with /clip", () => {
  const document = { file_id: "video-file-id", mime_type: "video/mp4" };
  assert.equal(getTelegramVideoMedia({ text: "/clip", document }), document);
});

test("video document MIME matching is case-insensitive", () => {
  const document = { file_id: "video-file-id", mime_type: "Video/QuickTime" };
  assert.equal(getTelegramVideoMedia({ caption: "/clip", document }), document);
});

test("non-video documents are not treated as clip sources", () => {
  assert.equal(getTelegramVideoMedia({ text: "/clip", document: { mime_type: "application/pdf" } }), null);
});

test("native Telegram video takes precedence over document metadata", () => {
  const video = { file_id: "native-video-id" };
  assert.equal(getTelegramVideoMedia({ video, document: { mime_type: "video/mp4" } }), video);
});


test("clipstatus returns only the requesting user's latest job statuses", async () => {
  const rows = [
    { id: "12345678-aaaa", status: "processing" },
    { id: "87654321-bbbb", status: "completed" },
    { id: "failed1234", status: "failed", error: "HTTP Error 503: Service Unavailable" }
  ];
  const { env, calls } = mockEnv(rows);
  const originalFetch = globalThis.fetch;
  let sentPayload;
  globalThis.fetch = async (url, options) => {
    sentPayload = JSON.parse(options.body);
    return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = {
      message: {
        chat: { id: 123 },
        from: { id: 456 },
        text: "/clipstatus"
      }
    };
    const response = await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.equal(response.status, 200);
    assert.equal(sentPayload.chat_id, 123);
    assert.match(sentPayload.text, /12345678 — Sedang diproses/);
    assert.match(sentPayload.text, /87654321 — Selesai/);
    assert.match(sentPayload.text, /failed123 — Gagal/);
    assert.match(sentPayload.text, /Penyebab: HTTP Error 503: Service Unavailable/);
    assert.ok(calls.some(sql => /SELECT id,status,error FROM auto_clipper_jobs/.test(sql)));
    assert.ok(calls.some(sql => /WHERE user_id=\? AND chat_id=\?/.test(sql)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("clipstatus gives a helpful message when the user has no jobs", async () => {
  const { env } = mockEnv([]);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 100 } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = {
      message: {
        chat: { id: 123 },
        from: { id: 456 },
        text: "/clipstatus"
      }
    };
    await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.match(sentText, /Belum ada pekerjaan Auto Clipper/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("clipcancel cancels only a queued job owned by the requesting user and chat", async () => {
  const rows = [{ id: "12345678-aaaa-bbbb-cccc-123456789abc", status: "queued" }];
  const { env, calls } = mockEnv(rows);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 101 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clipcancel 12345678" } };
    const response = await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.equal(response.status, 200);
    assert.match(sentText, /berhasil dibatalkan/);
    assert.ok(calls.some(sql => /WHERE id LIKE \? AND user_id=\? AND chat_id=\?/.test(sql)));
    assert.ok(calls.some(sql => /status='cancelled'.*WHERE id=\?.*user_id=\?.*chat_id=\?.*status='queued'/.test(sql)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("clipcancel refuses to cancel a job already processing", async () => {
  const { env } = mockEnv([{ id: "12345678-aaaa", status: "processing" }]);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 102 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clipcancel 12345678" } };
    await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.match(sentText, /tidak dapat dibatalkan/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("clipcancel rejects malformed or missing job IDs", async () => {
  const { env } = mockEnv([]);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 103 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clipcancel xyz" } };
    await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.match(sentText, /Gunakan \/clipcancel diikuti ID/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("cliphelp returns the supported Auto Clipper commands", async () => {
  const { env } = mockEnv([]);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 104 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/cliphelp" } };
    const response = await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.equal(response.status, 200);
    assert.match(sentText, /\/clipstatus/);
    assert.match(sentText, /\/clipcancel ID/);
    assert.match(sentText, /Worker Termux harus aktif/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("clip rejects a new YouTube job when three jobs are already active", async () => {
  const { env, calls } = mockEnv([], 3);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 105 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clip https://youtu.be/example" } };
    const response = await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    const body = await response.json();
    assert.equal(body.queueLimit, true);
    assert.match(sentText, /batas 3 pekerjaan/);
    assert.ok(calls.some(sql => sql.includes("INSERT INTO auto_clipper_jobs") && sql.includes("SELECT") && sql.includes("COUNT(*)")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("clip enqueue uses a single conditional insert to enforce the active limit", async () => {
  const { env, calls } = mockEnv([], 2);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 106 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clip https://youtu.be/example" } };
    const response = await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.equal(response.status, 200);
    assert.match(sentText, /Permintaan clipping diterima/);
    const insert = calls.find(sql => /INSERT INTO auto_clipper_jobs/.test(sql));
    assert.ok(insert);
    assert.ok(insert.includes("SELECT") && insert.includes("WHERE") && insert.includes("COUNT(*)"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("clipretry re-enqueues a failed job owned by the requesting user and chat", async () => {
  const rows = [{
    id: "12345678-aaaa-bbbb-cccc-123456789abc",
    status: "failed",
    source_type: "youtube",
    source_value: "https://youtu.be/original-video"
  }];
  const { env, calls } = mockEnv(rows);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 107 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clipretry 12345678" } };
    const response = await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.equal(response.status, 200);
    assert.match(sentText, /berhasil diantrekan ulang/);
    assert.match(sentText, /ID baru:/);
    assert.ok(calls.some(sql => /SELECT id,status,source_type,source_value FROM auto_clipper_jobs WHERE id LIKE/.test(sql)));
    assert.ok(calls.some(sql => sql.includes("INSERT INTO auto_clipper_jobs") && sql.includes("COUNT(*)")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("clipretry refuses a job that is not failed", async () => {
  const { env } = mockEnv([{
    id: "12345678-aaaa-bbbb-cccc-123456789abc",
    status: "completed",
    source_type: "youtube",
    source_value: "https://youtu.be/original-video"
  }]);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 108 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clipretry 12345678" } };
    await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.match(sentText, /Hanya pekerjaan berstatus gagal/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("clipstatus redacts credentials and URLs from stored failure details", async () => {
  const { env } = mockEnv([{
    id: "abcdef12-aaaa",
    status: "failed",
    error: "Request failed https://example.test/path?key=AIza012345678901234567890123456789012345"
  }]);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 109 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clipstatus" } };
    await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.match(sentText, /Penyebab:/);
    assert.doesNotMatch(sentText, /AIza012345678901234567890123456789012345/);
    assert.doesNotMatch(sentText, /example\.test/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});