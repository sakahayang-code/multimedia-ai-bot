import test from "node:test";
import assert from "node:assert/strict";
import { getTelegramVideoMedia, handleAutoClipperTelegramWebhook, hasValidTelegramWebhookSecret } from "../src/lib/auto_clipper.js";

const SECRET = "test-webhook-secret-32-characters";

function request(secret, path = "/webhook", method = "POST") {
  const headers = new Headers();
  if (secret !== undefined) headers.set("x-telegram-bot-api-secret-token", secret);
  return new Request("https://example.workers.dev" + path, {
    method,
    headers,
    body: method === "POST" ? JSON.stringify({ update_id: 1 }) : undefined
  });
}

function mockEnv() {
  const calls = [];
  const DB = {
    prepare(sql) {
      calls.push(sql);
      return {
        bind() { return this; },
        async run() { return { meta: { changes: 0 } }; },
        async first() { return null; }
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
