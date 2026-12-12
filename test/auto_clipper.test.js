import test from "node:test";
import assert from "node:assert/strict";
import { getTelegramVideoMedia, handleAutoClipperTelegramWebhook, handleAutoClipperAgentRoute, hasValidTelegramWebhookSecret, mergeAutoClipperCommands } from "../src/lib/auto_clipper.js";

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
    assert.match(sentPayload.text, /failed12 — Gagal/);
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



test("Auto Clipper command merge preserves existing commands and adds its commands", () => {
  const commands = mergeAutoClipperCommands([
    { command: "start", description: "Mulai bot" },
    { command: "help", description: "Bantuan utama" },
    { command: "clip", description: "Deskripsi lama" }
  ]);
  assert.deepEqual(commands.slice(0, 2), [
    { command: "start", description: "Mulai bot" },
    { command: "help", description: "Bantuan utama" }
  ]);
  assert.equal(commands.find(item => item.command === "clip").description, "Buat klip otomatis dari video atau YouTube");
  assert.ok(commands.some(item => item.command === "clipstatus"));
  assert.ok(commands.some(item => item.command === "clipcancel"));
  assert.ok(commands.some(item => item.command === "clipretry"));
  assert.ok(commands.some(item => item.command === "cliphelp"));
});

test("Auto Clipper command merge rejects a command list exceeding Telegram's limit", () => {
  const existing = Array.from({ length: 100 }, (_, index) => ({
    command: `cmd${index}`,
    description: "Perintah"
  }));
  assert.throws(() => mergeAutoClipperCommands(existing), /batas 100 perintah/);
});

test("clipmenu is restricted to configured administrators", async () => {
  const { env } = mockEnv([]);
  env.ADMIN_TELEGRAM_IDS = "999";
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return new Response(JSON.stringify({ ok: true, result: { message_id: 105 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clipmenu" } };
    const response = await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].endsWith("/sendMessage"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("clipmenu merges existing Telegram commands before registering Auto Clipper commands", async () => {
  const { env } = mockEnv([]);
  env.ADMIN_TELEGRAM_IDS = "456,789";
  const originalFetch = globalThis.fetch;
  const calls = [];
  let sentText = "";
  globalThis.fetch = async (url, options) => {
    const method = String(url).split("/").pop();
    const payload = JSON.parse(options.body);
    calls.push({ method, payload });
    let result = true;
    if (method === "getMyCommands") {
      result = [
        { command: "start", description: "Mulai bot" },
        { command: "help", description: "Bantuan utama" }
      ];
    } else if (method === "sendMessage") {
      sentText = payload.text;
      result = { message_id: 106 };
    }
    return new Response(JSON.stringify({ ok: true, result }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456, language_code: "en-US" }, text: "/clipmenu" } };
    const response = await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.equal(response.status, 200);
    const registrations = calls.filter(item => item.method === "setMyCommands");
    assert.equal(registrations.length, 3);
    const idRegistration = registrations.find(item => item.payload.language_code === "id");
    const enRegistration = registrations.find(item => item.payload.language_code === "en");
    const fallbackRegistration = registrations.find(item => !item.payload.language_code);
    for (const registration of [idRegistration, enRegistration, fallbackRegistration]) {
      assert.ok(registration);
      assert.deepEqual(registration.payload.scope, { type: "all_private_chats" });
      assert.ok(registration.payload.commands.some(item => item.command === "start"));
      assert.ok(registration.payload.commands.some(item => item.command === "help"));
      for (const command of ["clip", "clipstatus", "clipcancel", "clipretry", "clipdelete", "cliphelp"]) {
        assert.ok(registration.payload.commands.some(item => item.command === command));
      }
    }
    assert.ok(calls.some(item => item.method === "getMyCommands" && item.payload.language_code === "id"));
    assert.ok(calls.some(item => item.method === "getMyCommands" && item.payload.language_code === "en"));
    assert.match(sentText, /bahasa Indonesia dan bahasa akun Anda/);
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
    assert.match(sentText, /\/clipdelete ID/);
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

test("clipdelete deletes only the matching job in the requesting user's chat", async () => {
  const rows = [{ id: "bbeeccf4-aaaa-bbbb-cccc-123456789abc", status: "processing" }];
  const { env, calls } = mockEnv(rows);
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = async (_url, options) => {
    sentText = JSON.parse(options.body).text;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 110 } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const update = { message: { chat: { id: 123 }, from: { id: 456 }, text: "/clipdelete bbeeccf4" } };
    const response = await handleAutoClipperTelegramWebhook(request(SECRET, "/webhook", "POST", update), env);
    assert.equal(response.status, 200);
    assert.match(sentText, /berhasil dihapus dari riwayat/);
    assert.ok(calls.some(sql => sql.includes("DELETE FROM auto_clipper_jobs WHERE id=? AND user_id=? AND chat_id=?")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


function mockAgentEnv(job) {
  const statements = [];
  const DB = {
    prepare(sql) {
      statements.push(sql);
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async run() {
          if (sql.includes("UPDATE auto_clipper_jobs SET updated_at=? WHERE id=? AND status='processing' AND updated_at>=?")) {
            const live = job.status === "processing" && Number(job.updated_at) >= Number(values[2]);
            if (live) job.updated_at = values[0];
            return { meta: { changes: live ? 1 : 0 } };
          }
          if (sql.includes("SET status='failed'") && sql.includes("WHERE id=? AND status='processing' AND updated_at<?")) {
            const stale = job.status === "processing" && Number(job.updated_at) < Number(values[3]);
            if (stale) { job.status = "failed"; job.error = values[0]; job.updated_at = values[1]; }
            return { meta: { changes: stale ? 1 : 0 } };
          }
          if (sql.includes("UPDATE auto_clipper_jobs SET updated_at=? WHERE id=? AND status='processing'")) {
            const active = job.status === "processing";
            if (active) job.updated_at = values[0];
            return { meta: { changes: active ? 1 : 0 } };
          }
          if (sql.includes("UPDATE auto_clipper_jobs SET status='completed'")) {
            const active = job.status === "processing" &&
              (!sql.includes("updated_at>=?") || Number(job.updated_at) >= Number(values[2]));
            if (active) { job.status = "completed"; job.updated_at = values[0]; }
            return { meta: { changes: active ? 1 : 0 } };
          }
          if (sql.includes("UPDATE auto_clipper_jobs SET status='failed'")) {
            const active = job.status === "processing";
            if (active) job.status = "failed";
            return { meta: { changes: active ? 1 : 0 } };
          }
          return { meta: { changes: 1 } };
        },
        async first() {
          if (sql.includes("SELECT chat_id,status,updated_at")) return job;
          if (sql.includes("SELECT chat_id,status FROM auto_clipper_jobs")) return job;
          if (sql.includes("SELECT chat_id FROM auto_clipper_jobs")) return job;
          return null;
        },
        async all() { return { results: [] }; }
      };
    }
  };
  return { DB, CLIPPER_AGENT_TOKEN: "agent-test-token", statements };
}

function agentRequest(path, method = "POST", body) {
  return new Request("https://example.workers.dev" + path, {
    method,
    headers: { authorization: "Bearer agent-test-token", ...(body instanceof FormData ? {} : { "content-type": "application/json" }) },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body)
  });
}

test("heartbeat refuses to renew a job that is no longer processing", async () => {
  const job = { id: "12345678-aaaa-bbbb-cccc-123456789abc", status: "failed", updated_at: Date.now() };
  const env = mockAgentEnv(job);
  const response = await handleAutoClipperAgentRoute(
    agentRequest("/api/clipper/agent/heartbeat", "POST", { jobId: job.id }),
    env,
    new URL("https://example.workers.dev/api/clipper/agent/heartbeat")
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, renewed: false });
});

test("complete rejects and fails a stale lease before sending any Telegram video", async () => {
  const job = {
    id: "12345678-aaaa-bbbb-cccc-123456789abc",
    chat_id: "123",
    status: "processing",
    updated_at: Date.now() - 3 * 60 * 1000
  };
  const env = mockAgentEnv(job);
  const form = new FormData();
  form.append("jobId", job.id);
  form.append("video", new Blob(["video-data"], { type: "video/mp4" }), "clip.mp4");
  const response = await handleAutoClipperAgentRoute(
    agentRequest("/api/clipper/agent/complete", "POST", form),
    env,
    new URL("https://example.workers.dev/api/clipper/agent/complete")
  );
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Lease pekerjaan sudah kedaluwarsa/);
  assert.equal(job.status, "failed");
  assert.ok(env.statements.some(sql => sql.includes("updated_at>=?")));
});


test("heartbeat cannot revive an expired processing lease", async () => {
  const job = {
    id: "22345678-aaaa-bbbb-cccc-123456789abc",
    status: "processing",
    updated_at: Date.now() - 3 * 60 * 1000
  };
  const env = mockAgentEnv(job);
  const response = await handleAutoClipperAgentRoute(
    agentRequest("/api/clipper/agent/heartbeat", "POST", { jobId: job.id }),
    env,
    new URL("https://example.workers.dev/api/clipper/agent/heartbeat")
  );
  assert.deepEqual(await response.json(), { ok: true, renewed: false });
  assert.equal(job.status, "failed");
});

test("finish cannot mark an expired processing lease as completed", async () => {
  const job = {
    id: "32345678-aaaa-bbbb-cccc-123456789abc",
    status: "processing",
    updated_at: Date.now() - 3 * 60 * 1000
  };
  const env = mockAgentEnv(job);
  const response = await handleAutoClipperAgentRoute(
    agentRequest("/api/clipper/agent/finish", "POST", { jobId: job.id }),
    env,
    new URL("https://example.workers.dev/api/clipper/agent/finish")
  );
  assert.deepEqual(await response.json(), { ok: true, completed: false });
  assert.equal(job.status, "failed");
});


test("authenticated clipper agent receives all configured Gemini keys without caching", async () => {
  const primary = "AIza" + "A".repeat(30);
  const backupA = "AIza" + "B".repeat(30);
  const backupB = "AIza" + "C".repeat(30);
  const DB = {
    prepare(sql) {
      return {
        bind() { return this; },
        async run() { return { meta: { changes: 1 } }; },
        async first() {
          if (sql.includes("gemini_api_key")) return { value: primary };
          if (sql.includes("gemini_backup_keys")) return { value: JSON.stringify([backupA, backupB, primary]) };
          return null;
        },
        async all() { return { results: [] }; }
      };
    }
  };
  const env = { DB, CLIPPER_AGENT_TOKEN: "agent-secret" };
  const req = new Request("https://example.workers.dev/api/clipper/agent/gemini-keys", {
    headers: { Authorization: "Bearer agent-secret" }
  });
  const response = await handleAutoClipperAgentRoute(
    req, env, new URL(req.url)
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).keys, [primary, backupA, backupB]);
});

test("Gemini key pool endpoint rejects unauthenticated clipper agents", async () => {
  const env = { DB: { prepare() { throw new Error("D1 must not be queried"); } }, CLIPPER_AGENT_TOKEN: "agent-secret" };
  const req = new Request("https://example.workers.dev/api/clipper/agent/gemini-keys");
  const response = await handleAutoClipperAgentRoute(req, env, new URL(req.url));
  assert.equal(response.status, 401);
});
