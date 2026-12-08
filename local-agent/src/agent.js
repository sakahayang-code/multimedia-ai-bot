import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import net from "node:net";
import process from "node:process";

const CONFIG_PATH = resolve(process.env.SELF_HEALING_CONFIG || "config/services.json");
const once = process.argv.includes("--once");
const stopping = { value: false };

function safeLabel(value) {
  return String(value || "unnamed").replace(/[\r\n\t]/g, " ").slice(0, 100);
}

async function loadConfig() {
  const raw = await readFile(CONFIG_PATH, "utf8");
  const config = JSON.parse(raw);
  if (!Array.isArray(config.services)) throw new Error("config.services must be an array");
  const intervalSeconds = Number(config.intervalSeconds ?? 60);
  const timeoutMs = Number(config.timeoutMs ?? 5000);
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 10 || intervalSeconds > 3600) {
    throw new Error("intervalSeconds must be an integer between 10 and 3600");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30000) {
    throw new Error("timeoutMs must be an integer between 500 and 30000");
  }
  for (const service of config.services) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(service.id || "")) {
      throw new Error("Each service needs a safe id (letters, digits, dot, underscore, hyphen)");
    }
    if (!["http", "tcp", "process"].includes(service.type)) {
      throw new Error(`Unsupported check type for ${service.id}`);
    }
    if (service.type === "http") {
      const url = new URL(service.url);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("HTTP check must use http or https");
      if (url.username || url.password) throw new Error("Credentials in health-check URLs are not allowed");
    }
    if (service.type === "tcp") {
      if (!service.host || !Number.isInteger(Number(service.port)) || Number(service.port) < 1 || Number(service.port) > 65535) {
        throw new Error(`Invalid TCP target for ${service.id}`);
      }
    }
    if (service.type === "process" && !service.pidFile) {
      throw new Error(`Process check ${service.id} requires pidFile`);
    }
  }
  return { ...config, intervalSeconds, timeoutMs };
}

async function checkHttp(service, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(service.url, { method: "GET", signal: controller.signal, redirect: "manual" });
    const expected = Array.isArray(service.expectedStatus) ? service.expectedStatus : [200];
    const ok = expected.includes(response.status);
    await response.body?.cancel();
    return { ok, detail: `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, detail: error.name === "AbortError" ? "request timeout" : safeLabel(error.message) };
  } finally {
    clearTimeout(timer);
  }
}

function checkTcp(service, timeoutMs) {
  return new Promise((resolveResult) => {
    const socket = net.createConnection({ host: service.host, port: Number(service.port) });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveResult(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish({ ok: true, detail: "TCP connected" }));
    socket.once("timeout", () => finish({ ok: false, detail: "connection timeout" }));
    socket.once("error", (error) => finish({ ok: false, detail: safeLabel(error.code || error.message) }));
  });
}

async function checkProcess(service) {
  try {
    const rawPid = (await readFile(resolve(service.pidFile), "utf8")).trim();
    const pid = Number(rawPid);
    if (!Number.isSafeInteger(pid) || pid <= 1) return { ok: false, detail: "invalid PID file" };
    try {
      process.kill(pid, 0);
      return { ok: true, detail: `process alive (pid ${pid})` };
    } catch (error) {
      return { ok: false, detail: error.code === "EPERM" ? "process exists; permission denied" : "process not running" };
    }
  } catch (error) {
    return { ok: false, detail: error.code === "ENOENT" ? "PID file missing" : safeLabel(error.message) };
  }
}

async function runCheck(service, timeoutMs) {
  const started = Date.now();
  let result;
  if (service.type === "http") result = await checkHttp(service, timeoutMs);
  else if (service.type === "tcp") result = await checkTcp(service, timeoutMs);
  else result = await checkProcess(service);
  return {
    id: service.id,
    label: safeLabel(service.label || service.id),
    type: service.type,
    status: result.ok ? "healthy" : "unhealthy",
    detail: result.detail,
    durationMs: Date.now() - started,
    checkedAt: new Date().toISOString()
  };
}

async function cycle(config) {
  const results = await Promise.all(config.services.map((service) => runCheck(service, config.timeoutMs)));
  const report = {
    agent: "multimedia-ai-termux-agent",
    mode: "read-only",
    checkedAt: new Date().toISOString(),
    summary: {
      total: results.length,
      healthy: results.filter((item) => item.status === "healthy").length,
      unhealthy: results.filter((item) => item.status === "unhealthy").length
    },
    services: results
  };
  process.stdout.write(`${JSON.stringify(report)}\n`);
  return report;
}

function stop(signal) {
  if (stopping.value) return;
  stopping.value = true;
  process.stderr.write(`Stopping on ${signal}\n`);
}
process.once("SIGINT", () => stop("SIGINT"));
process.once("SIGTERM", () => stop("SIGTERM"));

try {
  const config = await loadConfig();
  do {
    await cycle(config);
    if (once || stopping.value) break;
    await new Promise((resolveDelay) => {
      const timer = setTimeout(resolveDelay, config.intervalSeconds * 1000);
      const poll = setInterval(() => {
        if (stopping.value) {
          clearTimeout(timer);
          clearInterval(poll);
          resolveDelay();
        }
      }, 250);
    });
  } while (!stopping.value);
} catch (error) {
  process.stderr.write(`Self-Healing Agent configuration/runtime error: ${safeLabel(error.message)}\n`);
  process.exitCode = 1;
}
