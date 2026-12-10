import test from "node:test";
import assert from "node:assert/strict";
import { ensureLaptopTables, renderWindowsAgentPs1 } from "../src/lib/laptop_guard.js";

test("Laptop Guard schema initialization runs once per Worker environment", async () => {
  const statements = [];
  const env = {
    DB: {
      prepare(sql) {
        statements.push(String(sql));
        return { async run() { return { success: true }; } };
      }
    }
  };

  await ensureLaptopTables(env);
  const firstInitializationCount = statements.length;
  assert.ok(firstInitializationCount > 0);

  await ensureLaptopTables(env);
  assert.equal(statements.length, firstInitializationCount);
  assert.equal(statements.filter(sql => sql.includes("CREATE TABLE IF NOT EXISTS laptop_devices")).length, 1);
});

test("Laptop Guard agent defaults to a 15-second poll and caps configured polling at 60 seconds", () => {
  const script = renderWindowsAgentPs1();
  assert.match(script, /\$PollSec = if \(\$cfg\.pollIntervalSec[^\n]+\[Math\]::Min\(60, \[int\]\$cfg\.pollIntervalSec\)[^\n]+else \{ 15 \}/);
});

test("Laptop Guard agent keeps heartbeat and command execution paths", () => {
  const script = renderWindowsAgentPs1();
  assert.match(script, /\$sendHb = \(\(\$now - \$lastHeartbeat\)\.TotalSeconds -ge 20\)/);
  assert.match(script, /Invoke-WorkerJson '\/api\/laptop\/poll' \$payload/);
  assert.match(script, /Execute-LaptopAction -CommandId/);
  assert.match(script, /Invoke-WorkerJson '\/api\/laptop\/ack'/);
});
