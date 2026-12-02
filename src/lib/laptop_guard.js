/**
 * laptop_guard.js - Modul Kunci & Kontrol Daya Laptop Jarak Jauh (Windows 10)
 * Mendukung Lock Layar, Sleep (Tidur), dan Shutdown secara aman dari Telegram Admin.
 * Menggunakan agen PowerShell 5.1 bawaan Windows 10 (tanpa perlu instal Node.js/Python/Tunnel).
 */

import { sendText, answerCallback } from "./telegram.js";

const ONLINE_THRESHOLD_MS = 45 * 1000;
const COMMAND_TTL_MS = 90 * 1000;

function timingSafeEqualStr(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  if (!s1 || !s2 || s1.length !== s2.length) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function generateSecureToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export async function ensureLaptopTables(env) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS laptop_devices (
        device_id TEXT PRIMARY KEY,
        hostname TEXT NOT NULL,
        username TEXT,
        os_info TEXT,
        battery_pct INTEGER,
        is_charging INTEGER DEFAULT 0,
        local_ip TEXT,
        last_seen INTEGER NOT NULL DEFAULT 0,
        last_action TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS laptop_commands (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        action TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        requested_by TEXT,
        result_msg TEXT,
        created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        executed_at_ms INTEGER
      )
    `).run();
    await env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS idx_laptop_cmd_dev_status ON laptop_commands(device_id, status, expires_at_ms)"
    ).run().catch(() => {});
  } catch (e) {
    console.warn("ensureLaptopTables warning:", e?.message || e);
  }
}

export async function getOrCreateLaptopToken(env) {
  if (!env.DB) return "";
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='laptop_agent_token'").first();
    if (row?.value && String(row.value).trim().length >= 24) {
      return String(row.value).trim();
    }
    const token = generateSecureToken();
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('laptop_agent_token', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(token).run();
    return token;
  } catch (e) {
    console.error("getOrCreateLaptopToken error:", e);
    return "";
  }
}

export async function rotateLaptopToken(env) {
  const token = generateSecureToken();
  await env.DB.prepare(`
    INSERT INTO settings(key, value) VALUES('laptop_agent_token', ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `).bind(token).run();
  return token;
}

export async function verifyLaptopToken(env, incomingToken) {
  if (!incomingToken) return false;
  const saved = await getOrCreateLaptopToken(env);
  if (!saved) return false;
  return timingSafeEqualStr(String(incomingToken).trim(), saved);
}

export async function listLaptopDevices(env) {
  await ensureLaptopTables(env);
  if (!env.DB) return [];
  const { results } = await env.DB.prepare(
    "SELECT * FROM laptop_devices ORDER BY last_seen DESC"
  ).all();
  const now = Date.now();
  return (results || []).map(d => {
    const lastSeenMs = Number(d.last_seen || 0);
    const agoSec = lastSeenMs > 0 ? Math.max(0, Math.round((now - lastSeenMs) / 1000)) : null;
    return {
      ...d,
      online: lastSeenMs > 0 && (now - lastSeenMs) <= ONLINE_THRESHOLD_MS,
      agoSec
    };
  });
}

export async function getLaptopDevice(env, deviceId) {
  await ensureLaptopTables(env);
  if (!env.DB || !deviceId) return null;
  const d = await env.DB.prepare("SELECT * FROM laptop_devices WHERE device_id = ?").bind(String(deviceId)).first();
  if (!d) return null;
  const now = Date.now();
  const lastSeenMs = Number(d.last_seen || 0);
  return {
    ...d,
    online: lastSeenMs > 0 && (now - lastSeenMs) <= ONLINE_THRESHOLD_MS,
    agoSec: lastSeenMs > 0 ? Math.max(0, Math.round((now - lastSeenMs) / 1000)) : null
  };
}

export async function deleteLaptopDevice(env, deviceId) {
  await ensureLaptopTables(env);
  if (!env.DB || !deviceId) return false;
  await env.DB.prepare("DELETE FROM laptop_commands WHERE device_id = ?").bind(String(deviceId)).run().catch(() => {});
  await env.DB.prepare("DELETE FROM laptop_devices WHERE device_id = ?").bind(String(deviceId)).run();
  return true;
}

function formatAgoIndonesian(agoSec) {
  if (agoSec === null || agoSec === undefined) return "belum pernah aktif";
  if (agoSec < 60) return `${agoSec} detik lalu`;
  if (agoSec < 3600) return `${Math.floor(agoSec / 60)} menit lalu`;
  if (agoSec < 86400) return `${Math.floor(agoSec / 3600)} jam lalu`;
  return `${Math.floor(agoSec / 86400)} hari lalu`;
}

function actionLabel(action) {
  if (action === "lock") return "🔒 Lock Layar";
  if (action === "sleep") return "💤 Sleep (Tidur)";
  if (action === "shutdown") return "⏻ Shutdown (Matikan)";
  return action;
}

/**
 * Buat antrean perintah untuk laptop (dengan TTL 90 detik agar tidak mengeksekusi perintah basi).
 */
export async function queueLaptopCommand(env, deviceId, action, requestedByChatId) {
  await ensureLaptopTables(env);
  const allowed = ["lock", "sleep", "shutdown"];
  if (!allowed.includes(action)) {
    return { ok: false, error: "Aksi tidak dikenali. Gunakan lock, sleep, atau shutdown." };
  }
  const dev = await getLaptopDevice(env, deviceId);
  if (!dev) {
    return { ok: false, error: "Perangkat laptop tidak ditemukan." };
  }
  const now = Date.now();
  const staleMs = now - Number(dev.last_seen || 0);
  if (staleMs > 90 * 1000) {
    return {
      ok: false,
      offline: true,
      device: dev,
      error: `Laptop *${escapeMd(dev.hostname)}* sedang OFFLINE (terakhir aktif ${formatAgoIndonesian(dev.agoSec)}). Perintah dibatalkan agar laptop tidak terkunci/mati mendadak saat nanti dinyalakan.`
    };
  }

  // Batalkan perintah pending lama yang mungkin masih menggantung agar tidak menumpuk
  await env.DB.prepare(
    "UPDATE laptop_commands SET status = 'EXPIRED' WHERE device_id = ? AND status = 'PENDING'"
  ).bind(dev.device_id).run().catch(() => {});

  const cmdId = crypto.randomUUID();
  await env.DB.prepare(`
    INSERT INTO laptop_commands (id, device_id, action, status, requested_by, created_at_ms, expires_at_ms)
    VALUES (?, ?, ?, 'PENDING', ?, ?, ?)
  `).bind(
    cmdId,
    dev.device_id,
    action,
    String(requestedByChatId || ""),
    now,
    now + COMMAND_TTL_MS
  ).run();

  return { ok: true, commandId: cmdId, device: dev, action };
}

/**
 * Endpoint HTTP POST /api/laptop/poll (dipanggil agen Windows 10 setiap ~5 detik)
 */
export async function handleLaptopPoll(request, env, notifyAdminFn) {
  const token = request.headers.get("x-laptop-token") || "";
  if (!(await verifyLaptopToken(env, token))) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: "Invalid JSON" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const deviceId = String(body.deviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  const hostname = String(body.hostname || "Windows-PC").trim().slice(0, 64);
  if (!deviceId) {
    return new Response(JSON.stringify({ ok: false, error: "Missing deviceId" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  await ensureLaptopTables(env);
  const now = Date.now();
  const isHeartbeat = Boolean(body.heartbeat);

  const existing = await env.DB.prepare("SELECT device_id, last_seen FROM laptop_devices WHERE device_id = ?")
    .bind(deviceId).first();
  const isNewDevice = !existing;
  const shouldWriteDevice = isNewDevice || isHeartbeat || (now - Number(existing?.last_seen || 0)) >= 20000;

  if (shouldWriteDevice) {
    const username = String(body.username || "").trim().slice(0, 64);
    const osInfo = String(body.osInfo || "Windows 10").trim().slice(0, 96);
    const hasBatteryField = isHeartbeat || Object.prototype.hasOwnProperty.call(body, "batteryPct");
    const batteryPct = (body.batteryPct !== null && body.batteryPct !== undefined && !Number.isNaN(Number(body.batteryPct)))
      ? Math.max(0, Math.min(100, Math.round(Number(body.batteryPct))))
      : null;
    const isCharging = body.isCharging ? 1 : 0;
    const localIp = String(body.localIp || "").trim().slice(0, 45);

    await env.DB.prepare(`
      INSERT INTO laptop_devices (device_id, hostname, username, os_info, battery_pct, is_charging, local_ip, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        hostname = excluded.hostname,
        username = CASE WHEN excluded.username != '' THEN excluded.username ELSE laptop_devices.username END,
        os_info = CASE WHEN excluded.os_info != '' THEN excluded.os_info ELSE laptop_devices.os_info END,
        battery_pct = CASE WHEN ? = 1 THEN excluded.battery_pct ELSE laptop_devices.battery_pct END,
        is_charging = CASE WHEN ? = 1 THEN excluded.is_charging ELSE laptop_devices.is_charging END,
        local_ip = CASE WHEN excluded.local_ip != '' THEN excluded.local_ip ELSE laptop_devices.local_ip END,
        last_seen = excluded.last_seen
    `).bind(
      deviceId, hostname, username, osInfo, batteryPct, isCharging, localIp, now,
      hasBatteryField ? 1 : 0, hasBatteryField ? 1 : 0
    ).run();

    if (isNewDevice && typeof notifyAdminFn === "function") {
      await notifyAdminFn(
        `💻 *Laptop Windows Baru Berhasil Terhubung!*\n\n` +
        `• *Nama Perangkat:* \`${escapeMd(hostname)}\`\n` +
        (username ? `• *Pengguna:* \`${escapeMd(username)}\`\n` : "") +
        `• *OS:* ${escapeMd(osInfo)}\n` +
        `• *Status:* 🟢 *ONLINE*\n\n` +
        `Anda sekarang dapat mengunci (*Lock*), menidurkan (*Sleep*), atau mematikan (*Shutdown*) laptop ini langsung dari Telegram.`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "🔒 Lock Layar", callback_data: `laptop_act_lock_${deviceId}` },
                { text: "💤 Sleep", callback_data: `laptop_act_sleep_${deviceId}` }
              ],
              [
                { text: "⏻ Shutdown", callback_data: `laptop_confirm_shutdown_${deviceId}` },
                { text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }
              ]
            ]
          }
        }
      ).catch(() => {});
    }
  }

  // Bersihkan perintah basi yang sudah melewati TTL 90 detik
  await env.DB.prepare(
    "UPDATE laptop_commands SET status = 'EXPIRED' WHERE device_id = ? AND status = 'PENDING' AND expires_at_ms < ?"
  ).bind(deviceId, now).run().catch(() => {});

  // Ambil 1 perintah aktif tertua dan tandai DISPATCHED secara atomik (at-most-once agar Sleep/Shutdown tidak pernah jalan 2x)
  let dispatchedCmd = null;
  const cmd = await env.DB.prepare(`
    SELECT id, action FROM laptop_commands
    WHERE device_id = ? AND status = 'PENDING' AND expires_at_ms >= ?
    ORDER BY created_at_ms ASC LIMIT 1
  `).bind(deviceId, now).first();

  if (cmd) {
    const claim = await env.DB.prepare(
      "UPDATE laptop_commands SET status = 'DISPATCHED' WHERE id = ? AND status = 'PENDING'"
    ).bind(cmd.id).run();
    if ((claim?.meta?.changes ?? 1) > 0) {
      dispatchedCmd = { id: cmd.id, action: cmd.action };
    }
  }

  return new Response(JSON.stringify({
    ok: true,
    serverTime: now,
    command: dispatchedCmd
  }), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

/**
 * Endpoint HTTP POST /api/laptop/ack (agen melapor SEBELUM eksekusi Lock/Sleep/Shutdown)
 */
export async function handleLaptopAck(request, env) {
  const token = request.headers.get("x-laptop-token") || "";
  if (!(await verifyLaptopToken(env, token))) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: "Invalid JSON" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const commandId = String(body.commandId || "").trim();
  const deviceId = String(body.deviceId || "").trim();
  const status = body.status === "FAILED" ? "FAILED" : "DONE";
  const message = String(body.message || "").trim().slice(0, 240);
  if (!commandId) {
    return new Response(JSON.stringify({ ok: false, error: "Missing commandId" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  await ensureLaptopTables(env);
  const cmd = await env.DB.prepare("SELECT * FROM laptop_commands WHERE id = ?").bind(commandId).first();
  if (!cmd) {
    return new Response(JSON.stringify({ ok: false, error: "Command not found" }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const now = Date.now();
  const updateRes = await env.DB.prepare(
    "UPDATE laptop_commands SET status = ?, result_msg = ?, executed_at_ms = ? WHERE id = ? AND status IN ('PENDING', 'DISPATCHED')"
  ).bind(status, message, now, commandId).run();

  const newlyCompleted = (updateRes?.meta?.changes ?? 1) > 0;
  const timeWib = new Date(now).toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  const actionSummary = `${cmd.action} (${status === "DONE" ? "sukses" : "gagal"} ${timeWib} WIB)`;
  if (deviceId || cmd.device_id) {
    await env.DB.prepare(
      "UPDATE laptop_devices SET last_action = ?, last_seen = ? WHERE device_id = ?"
    ).bind(actionSummary, now, deviceId || cmd.device_id).run().catch(() => {});
  }

  if (newlyCompleted && cmd.requested_by) {
    const dev = await env.DB.prepare("SELECT hostname FROM laptop_devices WHERE device_id = ?")
      .bind(cmd.device_id).first().catch(() => null);
    const devName = dev?.hostname || cmd.device_id;
    const icon = status === "DONE" ? "✅" : "⚠️";
    const statusText = status === "DONE"
      ? `${icon} *Perintah ${actionLabel(cmd.action)} Dijalankan!*\n\n` +
        `• 💻 *Laptop:* \`${escapeMd(devName)}\`\n` +
        `• 🕒 *Waktu:* ${timeWib} WIB\n` +
        (message ? `• 📝 *Info:* ${escapeMd(message)}` : "")
      : `${icon} *Gagal Menjalankan ${actionLabel(cmd.action)}*\n\n` +
        `• 💻 *Laptop:* \`${escapeMd(devName)}\`\n` +
        `• Keterangan: ${escapeMd(message || "Kesalahan sistem Windows")}`;
    await sendText(env, cmd.requested_by, statusText, {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [[{ text: "💻 Menu Kunci Laptop", callback_data: "menu_admin_laptop" }]]
      }
    }).catch(() => {});
  }

  return new Response(JSON.stringify({ ok: true, status }), {
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

/**
 * Generator skrip PowerShell agen Windows 10 (GET /laptop/agent.ps1)
 * Kompatibel penuh dengan Windows 10 PowerShell 5.1 tanpa dependensi tambahan.
 */
export function renderWindowsAgentPs1() {
  return [
    "# Multimediatama Laptop Guard Agent (Windows 10 Native PowerShell)",
    "# Mendukung: Lock Layar, Sleep (Tidur), dan Shutdown jarak jauh dari Telegram",
    "$ErrorActionPreference = 'SilentlyContinue'",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 3072",
    "",
    "# Pastikan hanya 1 instance agen berjalan di laptop ini",
    "$mutexCreated = $false",
    "$mutex = New-Object System.Threading.Mutex($true, 'Local\\MultimediatamaLaptopGuardAgent', [ref]$mutexCreated)",
    "if (-not $mutexCreated) { exit 0 }",
    "",
    "$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path",
    "$ConfigPath = Join-Path $ScriptDir 'config.json'",
    "$LogPath = Join-Path $ScriptDir 'agent.log'",
    "",
    "function Write-AgentLog([string]$msg) {",
    "  try {",
    "    $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')",
    "    Add-Content -Path $LogPath -Value \"[$ts] $msg\" -Encoding UTF8",
    "    if ((Test-Path $LogPath) -and ((Get-Item $LogPath).Length -gt 262144)) {",
    "      $tail = Get-Content $LogPath -Tail 120",
    "      Set-Content -Path $LogPath -Value $tail -Encoding UTF8",
    "    }",
    "  } catch {}",
    "}",
    "",
    "if (-not (Test-Path $ConfigPath)) {",
    "  Write-AgentLog 'config.json tidak ditemukan. Agen berhenti.'",
    "  exit 1",
    "}",
    "",
    "$cfg = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json",
    "$WorkerOrigin = ([string]$cfg.workerOrigin).TrimEnd('/')",
    "$Token = [string]$cfg.token",
    "$DeviceId = [string]$cfg.deviceId",
    "$PollSec = if ($cfg.pollIntervalSec -and [int]$cfg.pollIntervalSec -ge 3) { [int]$cfg.pollIntervalSec } else { 5 }",
    "",
    "function Get-SysSnapshot {",
    "  $osCaption = 'Windows 10'",
    "  try {",
    "    $osObj = Get-CimInstance -ClassName Win32_OperatingSystem",
    "    if ($osObj -and $osObj.Caption) { $osCaption = $osObj.Caption.Trim() }",
    "  } catch {}",
    "  $batPct = $null",
    "  $charging = $false",
    "  try {",
    "    $bat = Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1",
    "    if ($bat) {",
    "      $batPct = [int]$bat.EstimatedChargeRemaining",
    "      $charging = ($bat.BatteryStatus -eq 2 -or $bat.BatteryStatus -eq 6 -or $bat.BatteryStatus -eq 7 -or $bat.BatteryStatus -eq 8)",
    "    }",
    "  } catch {}",
    "  $localIp = ''",
    "  try {",
    "    $ipObj = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } | Select-Object -First 1",
    "    if ($ipObj) { $localIp = $ipObj.IPAddress }",
    "  } catch {}",
    "  return @{",
    "    hostname = $env:COMPUTERNAME",
    "    username = $env:USERNAME",
    "    osInfo = $osCaption",
    "    batteryPct = $batPct",
    "    isCharging = $charging",
    "    localIp = $localIp",
    "  }",
    "}",
    "",
    "function Invoke-WorkerJson([string]$Path, [hashtable]$Payload) {",
    "  $uri = \"$WorkerOrigin$Path\"",
    "  $json = $Payload | ConvertTo-Json -Compress -Depth 4",
    "  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)",
    "  $headers = @{ 'x-laptop-token' = $Token }",
    "  return Invoke-RestMethod -Uri $uri -Method Post -Headers $headers -Body $bytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 12 -UseBasicParsing",
    "}",
    "",
    "function Execute-LaptopAction([string]$CommandId, [string]$Action) {",
    "  Write-AgentLog \"Menerima perintah: $Action (id=$CommandId)\"",
    "  $ackMsg = ''",
    "  switch ($Action) {",
    "    'lock'     { $ackMsg = 'Layar Windows 10 langsung dikunci (LockWorkStation).' }",
    "    'sleep'    { $ackMsg = 'Laptop masuk mode Sleep (Tidur).' }",
    "    'shutdown' { $ackMsg = 'Laptop akan mati (Shutdown) dalam 5 detik.' }",
    "    default    {",
    "      try { Invoke-WorkerJson '/api/laptop/ack' @{ commandId = $CommandId; deviceId = $DeviceId; status = 'FAILED'; message = \"Aksi tidak dikenal: $Action\" } | Out-Null } catch {}",
    "      return",
    "    }",
    "  }",
    "  # Kirim ACK terlebih dahulu SEBELUM Sleep/Shutdown memutus jaringan agar perintah tidak pernah terulang",
    "  try {",
    "    Invoke-WorkerJson '/api/laptop/ack' @{ commandId = $CommandId; deviceId = $DeviceId; status = 'DONE'; message = $ackMsg } | Out-Null",
    "  } catch {",
    "    Write-AgentLog \"Peringatan ACK gagal: $($_.Exception.Message)\"",
    "  }",
    "  Start-Sleep -Milliseconds 700",
    "",
    "  try {",
    "    if ($Action -eq 'lock') {",
    "      & rundll32.exe 'user32.dll,LockWorkStation'",
    "    } elseif ($Action -eq 'sleep') {",
    "      try {",
    "        Add-Type -AssemblyName System.Windows.Forms",
    "        $okSleep = [System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)",
    "        if (-not $okSleep) {",
    "          & rundll32.exe 'powrprof.dll,SetSuspendState' '0,1,0'",
    "        }",
    "      } catch {",
    "        & rundll32.exe 'powrprof.dll,SetSuspendState' '0,1,0'",
    "      }",
    "    } elseif ($Action -eq 'shutdown') {",
    "      & shutdown.exe /s /t 5 /f /c 'Dimatikan jarak jauh melalui Multimediatama AI Bot Telegram'",
    "    }",
    "    Write-AgentLog \"Eksekusi $Action selesai.\"",
    "  } catch {",
    "    Write-AgentLog \"Gagal eksekusi ${Action}: $($_.Exception.Message)\"",
    "  }",
    "}",
    "",
    "Write-AgentLog \"Agen Laptop Guard aktif (DeviceId=$DeviceId, Poll=${PollSec}s)\"",
    "$sysInfo = Get-SysSnapshot",
    "$lastSysRefresh = Get-Date",
    "$lastHeartbeat = (Get-Date).AddMinutes(-5)",
    "",
    "while ($true) {",
    "  try {",
    "    $now = Get-Date",
    "    if (($now - $lastSysRefresh).TotalSeconds -ge 60) {",
    "      $sysInfo = Get-SysSnapshot",
    "      $lastSysRefresh = $now",
    "    }",
    "    $sendHb = (($now - $lastHeartbeat).TotalSeconds -ge 20)",
    "    $payload = @{",
    "      deviceId = $DeviceId",
    "      hostname = $sysInfo.hostname",
    "      heartbeat = $sendHb",
    "    }",
    "    if ($sendHb) {",
    "      $payload.username = $sysInfo.username",
    "      $payload.osInfo = $sysInfo.osInfo",
    "      $payload.batteryPct = $sysInfo.batteryPct",
    "      $payload.isCharging = $sysInfo.isCharging",
    "      $payload.localIp = $sysInfo.localIp",
    "    }",
    "    $resp = Invoke-WorkerJson '/api/laptop/poll' $payload",
    "    if ($sendHb) { $lastHeartbeat = $now }",
    "    if ($resp -and $resp.ok -and $resp.command -and $resp.command.id) {",
    "      Execute-LaptopAction -CommandId ([string]$resp.command.id) -Action ([string]$resp.command.action)",
    "    }",
    "    Start-Sleep -Seconds $PollSec",
    "  } catch {",
    "    Start-Sleep -Seconds 10",
    "  }",
    "}",
    ""
  ].join("\r\n");
}

/**
 * Generator skrip installer 1-perintah untuk Windows 10 (GET /laptop/install.ps1?token=...)
 * Tidak membutuhkan hak Administrator (UAC) — memasang autostart di HKCU & menjalankan senyap di background.
 */
export function renderWindowsInstallPs1(workerOrigin, token) {
  const cleanOrigin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const safeToken = String(token || "").replace(/[^a-fA-F0-9_-]/g, "");
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 3072",
    "",
    "Write-Host ''",
    "Write-Host '======================================================' -ForegroundColor Cyan",
    "Write-Host '  Multimediatama Laptop Guard (Windows 10 Installer)' -ForegroundColor Cyan",
    "Write-Host '  Fitur: Remote Lock, Sleep & Shutdown via Telegram' -ForegroundColor Cyan",
    "Write-Host '======================================================' -ForegroundColor Cyan",
    "Write-Host ''",
    "",
    "$InstallDir = Join-Path $env:LOCALAPPDATA 'MultimediatamaLaptopGuard'",
    "if (-not (Test-Path $InstallDir)) { New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null }",
    "",
    "# 1. Hentikan proses agen lama jika sudah pernah terpasang",
    "Write-Host '[1/5] Memeriksa instalasi sebelumnya...' -ForegroundColor Yellow",
    "try {",
    "  Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*MultimediatamaLaptopGuard*agent.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    "} catch {}",
    "Start-Sleep -Milliseconds 500",
    "",
    "# 2. Buat Device ID stabil berdasarkan nama komputer",
    "$rawHost = ($env:COMPUTERNAME -replace '[^a-zA-Z0-9]', '').ToLower()",
    "if (-not $rawHost) { $rawHost = 'win10' }",
    "if ($rawHost.Length -gt 20) { $rawHost = $rawHost.Substring(0, 20) }",
    "$sha = [System.Security.Cryptography.SHA256]::Create()",
    "$hashBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes(\"$env:COMPUTERNAME-$env:USERNAME\"))",
    "$shortHash = ([System.BitConverter]::ToString($hashBytes) -replace '-', '').Substring(0, 6).ToLower()",
    "$DeviceId = \"win_${rawHost}_${shortHash}\"",
    "",
    "# 3. Simpan konfigurasi",
    "Write-Host '[2/5] Menyimpan konfigurasi aman...' -ForegroundColor Yellow",
    `$WorkerOrigin = '${cleanOrigin}'`,
    `$Token = '${safeToken}'`,
    "$cfgObj = @{ workerOrigin = $WorkerOrigin; token = $Token; deviceId = $DeviceId; pollIntervalSec = 5 }",
    "$cfgJson = $cfgObj | ConvertTo-Json",
    "Set-Content -Path (Join-Path $InstallDir 'config.json') -Value $cfgJson -Encoding UTF8",
    "",
    "# 4. Unduh skrip agen resmi dari server bot",
    "Write-Host '[3/5] Mengunduh agen Windows 10...' -ForegroundColor Yellow",
    "$AgentPath = Join-Path $InstallDir 'agent.ps1'",
    "$agentUrl = \"$WorkerOrigin/laptop/agent.ps1?token=$Token\"",
    "Invoke-WebRequest -Uri $agentUrl -OutFile $AgentPath -UseBasicParsing -TimeoutSec 20",
    "",
    "# 5. Buat peluncur senyap (tanpa jendela hitam) + uninstaller + Auto-Start Windows",
    "Write-Host '[4/5] Memasang auto-start saat login Windows 10...' -ForegroundColor Yellow",
    "$VbsPath = Join-Path $InstallDir 'run-hidden.vbs'",
    "$vbsLines = @(",
    "  'Set shell = CreateObject(\"WScript.Shell\")',",
    "  'scriptDir = CreateObject(\"Scripting.FileSystemObject\").GetParentFolderName(WScript.ScriptFullName)',",
    "  'cmd = \"powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \"\"\" & scriptDir & \"\\agent.ps1\"\"\"',",
    "  'shell.Run cmd, 0, False'",
    ")",
    "Set-Content -Path $VbsPath -Value ($vbsLines -join \"`r`n\") -Encoding ASCII",
    "",
    "$UninstallPath = Join-Path $InstallDir 'uninstall.ps1'",
    "$unLines = @(",
    "  'Remove-ItemProperty -Path \"HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\" -Name \"MultimediatamaLaptopGuard\" -ErrorAction SilentlyContinue',",
    "  'Get-CimInstance Win32_Process -Filter \"Name=''powershell.exe''\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like ''*MultimediatamaLaptopGuard*agent.ps1*'' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',",
    "  'Start-Sleep -Milliseconds 600',",
    "  'Remove-Item -Path (Join-Path $env:LOCALAPPDATA \"MultimediatamaLaptopGuard\") -Recurse -Force -ErrorAction SilentlyContinue',",
    "  'Write-Host \"Multimediatama Laptop Guard berhasil dicopot.\" -ForegroundColor Green'",
    ")",
    "Set-Content -Path $UninstallPath -Value ($unLines -join \"`r`n\") -Encoding UTF8",
    "",
    "$RunKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'",
    "$RunVal = \"wscript.exe `\"$VbsPath`\"\"",
    "Set-ItemProperty -Path $RunKey -Name 'MultimediatamaLaptopGuard' -Value $RunVal",
    "",
    "# 6. Jalankan agen langsung di latar belakang (fallback ke powershell.exe jika wscript diblokir)",
    "Write-Host '[5/5] Menjalankan agen di latar belakang...' -ForegroundColor Yellow",
    "try {",
    "  Start-Process -FilePath 'wscript.exe' -ArgumentList \"`\"$VbsPath`\"\" -WindowStyle Hidden",
    "} catch {}",
    "Start-Sleep -Seconds 2",
    "$running = $null",
    "try {",
    "  $running = Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*MultimediatamaLaptopGuard*agent.ps1*' }",
    "} catch {}",
    "if (-not $running) {",
    "  $psArgs = \"-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `\"$AgentPath`\"\"",
    "  Start-Process -FilePath 'powershell.exe' -ArgumentList $psArgs -WindowStyle Hidden",
    "  $psRunVal = \"powershell.exe $psArgs\"",
    "  Set-ItemProperty -Path $RunKey -Name 'MultimediatamaLaptopGuard' -Value $psRunVal",
    "  Start-Sleep -Seconds 2",
    "}",
    "",
    "Write-Host ''",
    "Write-Host 'SELESAI! Laptop Windows 10 berhasil dihubungkan ke Bot Telegram.' -ForegroundColor Green",
    "Write-Host \"Device ID : $DeviceId\" -ForegroundColor White",
    "Write-Host \"Folder    : $InstallDir\" -ForegroundColor Gray",
    "Write-Host 'Buka Telegram -> ketik /laptop untuk mencoba Lock, Sleep, atau Shutdown.' -ForegroundColor Cyan",
    ""
  ].join("\r\n");
}

/**
 * Tampilkan Menu Utama Kunci Laptop di Telegram (Khusus Admin)
 */
export async function sendAdminLaptopMenu(env, chatId) {
  const devices = await listLaptopDevices(env);

  let text = "💻 *Kunci & Kontrol Daya Laptop (Windows 10)*\n\n";
  const kb = [];

  if (devices.length === 0) {
    text +=
      "⚠️ *Belum ada laptop yang terhubung.*\n\n" +
      "Fitur ini memungkinkan Anda melakukan:\n" +
      "• 🔒 *Lock Layar* (kunci layar Windows 10 seketika)\n" +
      "• 💤 *Sleep* (tidurkan laptop jarak jauh)\n" +
      "• ⏻ *Shutdown* (matikan laptop dengan konfirmasi aman)\n\n" +
      "Tekan tombol *📥 Pasang di Windows 10* di bawah untuk mendapatkan 1 baris perintah instalasi otomatis (tanpa perlu instal aplikasi tambahan).";
  } else {
    for (let i = 0; i < devices.length; i++) {
      const d = devices[i];
      const badge = d.online ? "🟢 *ONLINE*" : "🔴 *OFFLINE*";
      const batText = (d.battery_pct !== null && d.battery_pct !== undefined)
        ? ` | 🔋 ${d.battery_pct}%${d.is_charging ? "⚡" : ""}`
        : "";
      text +=
        `*${i + 1}. ${escapeMd(d.hostname)}* (${badge})\n` +
        `• 👤 User: \`${escapeMd(d.username || "-")}\`${batText}\n` +
        `• 🌐 IP Lokal: \`${escapeMd(d.local_ip || "-")}\`\n` +
        `• ⏱️ Sinyal: ${formatAgoIndonesian(d.agoSec)}\n` +
        (d.last_action ? `• 📝 Aksi terakhir: ${escapeMd(d.last_action)}\n` : "") +
        "\n";

      const prefix = devices.length > 1 ? `${d.hostname.slice(0, 12)}: ` : "";
      kb.push([
        { text: `🔒 ${prefix}Lock`, callback_data: `laptop_act_lock_${d.device_id}` },
        { text: `💤 ${prefix}Sleep`, callback_data: `laptop_act_sleep_${d.device_id}` },
        { text: `⏻ ${prefix}Shutdown`, callback_data: `laptop_confirm_shutdown_${d.device_id}` }
      ]);
    }
    text += "_Perintah otomatis kedaluwarsa setelah 90 detik jika laptop sedang offline agar aman._";
  }

  kb.push([
    { text: "🔄 Refresh Status", callback_data: "menu_admin_laptop" },
    { text: "📥 Pasang di Windows 10", callback_data: "laptop_setup_guide" }
  ]);
  if (devices.length > 0) {
    kb.push([
      { text: "🔑 Reset Token Agen", callback_data: "laptop_reset_token_confirm" },
      { text: "🗑️ Kelola Perangkat", callback_data: "laptop_manage_devices" }
    ]);
  }
  kb.push([
    { text: "👑 Panel Admin", callback_data: "menu_admin" },
    { text: "🔙 Menu Utama", callback_data: "menu_home" }
  ]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Kirim Panduan Pemasangan 1-Perintah untuk Windows 10
 */
export async function sendLaptopSetupGuide(env, chatId, workerOrigin) {
  const token = await getOrCreateLaptopToken(env);
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const installUrl = `${origin}/laptop/install.ps1?token=${token}`;
  const oneLiner = `[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; iex (irm -UseBasicParsing "${installUrl}")`;

  const msg =
    "📥 *Cara Pasang Kunci Laptop di Windows 10 (1 Menit)*\n\n" +
    "✅ *Tanpa instal aplikasi tambahan* — memakai PowerShell bawaan Windows 10, berjalan senyap di latar belakang, dan otomatis aktif saat laptop dinyalakan.\n\n" +
    "*Langkah Pemasangan:*\n" +
    "1. Di laptop Windows 10 Anda, tekan tombol *Windows + R*.\n" +
    "2. Ketik *powershell* lalu tekan *Enter*.\n" +
    "3. Salin *(tap/klik)* 1 baris perintah instalasi di bawah ini, tempel *(klik kanan)* di jendela PowerShell, lalu tekan *Enter*:\n\n" +
    "```powershell\n" + oneLiner + "\n```\n\n" +
    "4. Tunggu 3–5 detik hingga muncul pesan *SELESAI!* dan bot akan langsung mengirim notifikasi *Laptop Berhasil Terhubung*.\n\n" +
    "🔒 *Keamanan:* Perintah di atas memuat token rahasia khusus bot Anda. Jangan bagikan ke orang lain.";

  await sendText(env, chatId, msg, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [{ text: "🔄 Cek Status Terhubung", callback_data: "menu_admin_laptop" }],
        [
          { text: "🔑 Reset Token", callback_data: "laptop_reset_token_confirm" },
          { text: "🗑️ Cara Copot (Uninstall)", callback_data: "laptop_uninstall_guide" }
        ],
        [{ text: "💻 Kembali ke Menu Laptop", callback_data: "menu_admin_laptop" }]
      ]
    }
  });
}

/**
 * Handler callback tombol menu Laptop di Telegram (return true jika ditangani)
 */
export async function handleLaptopCallback(env, query, chatId, admin, workerOrigin) {
  const data = query?.data || "";
  if (data !== "menu_admin_laptop" && !data.startsWith("laptop_")) {
    return false;
  }
  if (!admin) {
    await answerCallback(env, query.id, "Fitur Kunci Laptop khusus administrator!", true);
    return true;
  }

  if (data === "menu_admin_laptop") {
    await answerCallback(env, query.id, "Memuat status laptop...");
    await sendAdminLaptopMenu(env, chatId);
    return true;
  }

  if (data === "laptop_setup_guide") {
    await answerCallback(env, query.id, "Menyiapkan perintah instalasi Windows 10...");
    await sendLaptopSetupGuide(env, chatId, workerOrigin);
    return true;
  }

  if (data === "laptop_uninstall_guide") {
    await answerCallback(env, query.id, "Panduan copot agen");
    await sendText(env, chatId,
      "🗑️ *Cara Mencopot Agen Kunci Laptop dari Windows 10*\n\n" +
      "Buka PowerShell (*Windows + R* → ketik *powershell* → Enter), lalu jalankan perintah ini:\n\n" +
      "```powershell\npowershell -ExecutionPolicy Bypass -File \"$env:LOCALAPPDATA\\MultimediatamaLaptopGuard\\uninstall.ps1\"\n```\n\n" +
      "Perintah ini akan menghentikan agen, menghapus auto-start, dan menghapus folder instalasi secara bersih.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "📥 Kembali ke Panduan Pasang", callback_data: "laptop_setup_guide" }],
            [{ text: "💻 Menu Kunci Laptop", callback_data: "menu_admin_laptop" }]
          ]
        }
      }
    );
    return true;
  }

  if (data === "laptop_manage_devices") {
    await answerCallback(env, query.id, "Daftar perangkat");
    const devices = await listLaptopDevices(env);
    if (devices.length === 0) {
      await sendAdminLaptopMenu(env, chatId);
      return true;
    }
    const kb = devices.map(d => [
      { text: `🗑️ Hapus ${d.hostname} (${d.online ? "Online" : "Offline"})`, callback_data: `laptop_del_${d.device_id}` }
    ]);
    kb.push([{ text: "🔙 Kembali ke Menu Laptop", callback_data: "menu_admin_laptop" }]);
    await sendText(env, chatId, "🗑️ *Kelola Perangkat Laptop*\n\nPilih perangkat yang ingin dihapus dari daftar bot:", {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: kb }
    });
    return true;
  }

  if (data.startsWith("laptop_del_")) {
    const devId = data.slice("laptop_del_".length);
    await answerCallback(env, query.id, "Menghapus perangkat...");
    await deleteLaptopDevice(env, devId);
    await sendText(env, chatId, "✅ Perangkat berhasil dihapus dari daftar.", {
      reply_markup: { inline_keyboard: [[{ text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }]] }
    });
    return true;
  }

  if (data === "laptop_reset_token_confirm") {
    await answerCallback(env, query.id, "Konfirmasi reset token");
    await sendText(env, chatId,
      "🔑 *Reset Token Keamanan Agen Laptop?*\n\n" +
      "Jika di-reset, semua laptop yang sebelumnya terpasang akan langsung terputus dan perlu menjalankan ulang 1 baris perintah instalasi baru.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✅ Ya, Reset Token", callback_data: "laptop_reset_token_do" },
              { text: "❌ Batal", callback_data: "menu_admin_laptop" }
            ]
          ]
        }
      }
    );
    return true;
  }

  if (data === "laptop_reset_token_do") {
    await answerCallback(env, query.id, "Token di-reset!");
    await rotateLaptopToken(env);
    await sendText(env, chatId, "✅ *Token Agen Laptop berhasil diperbarui!* Token lama sudah tidak berlaku.", {
      parse_mode: "Markdown"
    });
    await sendLaptopSetupGuide(env, chatId, workerOrigin);
    return true;
  }

  if (data.startsWith("laptop_confirm_shutdown_")) {
    const devId = data.slice("laptop_confirm_shutdown_".length);
    const dev = await getLaptopDevice(env, devId);
    if (!dev) {
      await answerCallback(env, query.id, "Laptop tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Konfirmasi Shutdown");
    await sendText(env, chatId,
      `⚠️ *KONFIRMASI SHUTDOWN LAPTOP*\n\n` +
      `Apakah Anda yakin ingin *mematikan (Shutdown)* laptop \`${escapeMd(dev.hostname)}\` sekarang?\n` +
      `_(Status saat ini: ${dev.online ? "🟢 ONLINE" : "🔴 OFFLINE — " + formatAgoIndonesian(dev.agoSec)})_\n\n` +
      `Pastikan tidak ada pekerjaan penting yang belum disimpan.`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "⏻ Ya, Matikan Sekarang", callback_data: `laptop_act_shutdown_${devId}` },
              { text: "❌ Batal", callback_data: "menu_admin_laptop" }
            ]
          ]
        }
      }
    );
    return true;
  }

  if (data.startsWith("laptop_act_")) {
    const rest = data.slice("laptop_act_".length);
    const sep = rest.indexOf("_");
    if (sep <= 0) {
      await answerCallback(env, query.id, "Format perintah tidak valid", true);
      return true;
    }
    const action = rest.slice(0, sep);
    const devId = rest.slice(sep + 1);
    await answerCallback(env, query.id, `Mengirim ${actionLabel(action)}...`);
    const res = await queueLaptopCommand(env, devId, action, chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔄 Refresh Status", callback_data: "menu_admin_laptop" }]] }
      });
      return true;
    }
    await sendText(env, chatId,
      `⏳ *Perintah ${actionLabel(action)} Dikirim!*\n\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• ⚡ Laptop akan mengeksekusi dalam ~1–5 detik lalu mengirim konfirmasi ke sini.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  return false;
}

/**
 * Handler perintah teks /laptop [lock|sleep|shutdown|setup|status]
 */
export async function handleLaptopCommand(env, chatId, userId, text, admin, workerOrigin) {
  if (!admin) {
    await sendText(env, chatId, `⚠️ Perintah \`/laptop\` khusus administrator.\nID Telegram Anda: \`${userId}\``, {
      parse_mode: "Markdown"
    });
    return;
  }
  const sub = (text.split(/\s+/)[1] || "").toLowerCase();
  if (!sub || sub === "menu" || sub === "status") {
    await sendAdminLaptopMenu(env, chatId);
    return;
  }
  if (sub === "setup" || sub === "install" || sub === "pasang") {
    await sendLaptopSetupGuide(env, chatId, workerOrigin);
    return;
  }
  if (["lock", "kunci", "sleep", "tidur", "shutdown", "matikan"].includes(sub)) {
    const normAction = (sub === "kunci") ? "lock" : ((sub === "tidur") ? "sleep" : ((sub === "matikan") ? "shutdown" : sub));
    const devices = await listLaptopDevices(env);
    if (devices.length === 0) {
      await sendLaptopSetupGuide(env, chatId, workerOrigin);
      return;
    }
    const target = devices.find(d => d.online) || devices[0];
    if (normAction === "shutdown") {
      await sendText(env, chatId,
        `⚠️ *Konfirmasi Shutdown Laptop*\n\nMatikan laptop \`${escapeMd(target.hostname)}\` sekarang?`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "⏻ Ya, Matikan Sekarang", callback_data: `laptop_act_shutdown_${target.device_id}` },
                { text: "❌ Batal", callback_data: "menu_admin_laptop" }
              ]
            ]
          }
        }
      );
      return;
    }
    const res = await queueLaptopCommand(env, target.device_id, normAction, chatId);
    if (!res.ok) {
      await sendText(env, chatId, `⚠️ ${res.error}`, { parse_mode: "Markdown" });
      return;
    }
    await sendText(env, chatId,
      `⏳ *Perintah ${actionLabel(normAction)} Dikirim!*\n` +
      `• 💻 *Target:* \`${escapeMd(res.device.hostname)}\`\n` +
      `• ⚡ Akan dieksekusi dalam ~1–5 detik.`,
      { parse_mode: "Markdown" }
    );
    return;
  }
  await sendAdminLaptopMenu(env, chatId);
}
