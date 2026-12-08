import test from "node:test";
import assert from "node:assert/strict";
import { extractBasicToken } from "../src/lib/admin_auth.js";
import { resolveGatewaySecret } from "../src/lib/self_healing.js";

test("accepts valid Basic authorization with standard whitespace", () => {
  assert.equal(extractBasicToken("Basic dXNlcjpwYXNz"), "dXNlcjpwYXNz");
  assert.equal(extractBasicToken("bAsIc   dXNlcjpwYXNz  "), "dXNlcjpwYXNz");
});

test("rejects malformed or non-Basic authorization headers", () => {
  assert.equal(extractBasicToken("Bearer dXNlcjpwYXNz"), null);
  assert.equal(extractBasicToken("Basic"), null);
  assert.equal(extractBasicToken("Basic\\\\s+dXNlcjpwYXNz"), null);
  assert.equal(extractBasicToken(""), null);
});

test("Gateway authentication fails closed when no secret is configured", () => {
  assert.equal(resolveGatewaySecret(new Map(), {}), "");
  assert.equal(resolveGatewaySecret(new Map([["wa_gateway_secret", "configured-d1-secret"]]), {}), "configured-d1-secret");
  assert.equal(resolveGatewaySecret(new Map(), { WA_GATEWAY_SECRET: "worker-secret" }), "worker-secret");
});
