/**
 * laptop_tunnel.js - 1-Klik Mini-Tunnel (Akses Web Lokal Laptop / Localhost dari HP via Cloudflare Quick Tunnel)
 * Memungkinkan admin membuka aplikasi web lokal di laptop (misal Dapodik localhost:5774, e-Rapor, XAMPP,
 * atau web admin perangkat LAN lokal) melalui link HTTPS sementara yang otomatis mati sesuai durasi pilihan,
 * tanpa perlu install ulang agen Windows 10.
 */

import { sendText } from "./telegram.js";

export const TUNNEL_PRESETS = [
  { key: "dapodik", port: 5774, scheme: "http", host: "127.0.0.1", label: "🏫 Dapodik (5774)", name: "Dapodik Lokal" },
  { key: "erapor", port: 8154, scheme: "http", host: "127.0.0.1", label: "📘 e-Rapor (8154)", name: "e-Rapor Lokal" },
  { key: "web80", port: 80, scheme: "http", host: "127.0.0.1", label: "🌐 Web / XAMPP (80)", name: "Web Server (Port 80)" },
  { key: "app8080", port: 8080, scheme: "http", host: "127.0.0.1", label: "⚡ Web App (8080)", name: "Web App (Port 8080)" }
];

export const TUNNEL_DURATIONS = [30, 60, 120, 240];
export const DEFAULT_TUNNEL_DURATION_MIN = 60;

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function isPrivateOrLoopbackHost(host) {
  const h = String(host || "").trim().toLowerCase();
  if (h === "localhost" || h === "127.0.0.1") return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const o = m.slice(1).map(n => Number(n));
  if (o.some(v => Number.isNaN(v) || v < 0 || v > 255)) return false;
  if (o[0] === 127) return true;
  if (o[0] === 10) return true;
  if (o[0] === 192 && o[1] === 168) return true;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
  return false;
}

/**
 * Validasi & normalisasi input target tunnel dari admin (hanya localhost/127.0.0.1 atau IP LAN privat RFC1918).
 * Contoh input valid: "5774", "localhost:3000", "192.168.100.1", "http://192.168.1.10:8080", "https://192.168.100.1"
 */
export function parseTunnelTarget(rawInput) {
  const s = String(rawInput || "").trim();
  if (!s || s.length > 120) {
    return { ok: false, error: "Target kosong atau terlalu panjang." };
  }

  // Kasus 1: Hanya angka port (misal "5774" atau "3000")
  if (/^\d{1,5}$/.test(s)) {
    const port = parseInt(s, 10);
    if (port < 1 || port > 65535) {
      return { ok: false, error: "Nomor port harus antara 1 sampai 65535." };
    }
    const scheme = (port === 443 || port === 8443) ? "https" : "http";
    return {
      ok: true,
      scheme,
      host: "127.0.0.1",
      port,
      targetUrl: `${scheme}://127.0.0.1:${port}`,
      label: `localhost:${port}`
    };
  }

  // Kasus 2: URL lengkap atau host[:port]
  const withScheme = /^https?:\/\//i.test(s) ? s : `http://${s}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: "Format tidak valid. Contoh: `5774`, `localhost:3000`, atau `192.168.100.1`." };
  }

  const scheme = parsed.protocol === "https:" ? "https" : (parsed.protocol === "http:" ? "http" : "");
  if (!scheme) {
    return { ok: false, error: "Hanya mendukung protokol http atau https." };
  }

  const rawHost = parsed.hostname.toLowerCase();
  if (!isPrivateOrLoopbackHost(rawHost)) {
    return {
      ok: false,
      error: "Demi keamanan, Mini-Tunnel hanya diizinkan ke `localhost` / `127.0.0.1` atau IP jaringan lokal privat (`192.168.x.x`, `10.x.x.x`, `172.16-31.x.x`)."
    };
  }
  const host = rawHost === "localhost" ? "127.0.0.1" : rawHost;
  const port = parsed.port ? parseInt(parsed.port, 10) : (scheme === "https" ? 443 : 80);
  if (Number.isNaN(port) || port < 1 || port > 65535) {
    return { ok: false, error: "Nomor port harus antara 1 sampai 65535." };
  }

  const isDefaultPort = (scheme === "http" && port === 80) || (scheme === "https" && port === 443);
  const targetUrl = isDefaultPort ? `${scheme}://${host}` : `${scheme}://${host}:${port}`;
  const label = host === "127.0.0.1"
    ? `localhost:${port}`
    : (isDefaultPort ? `${scheme}://${host}` : `${host}:${port}`);

  return { ok: true, scheme, host, port, targetUrl, label };
}

export function clampTunnelDuration(rawMin) {
  const n = parseInt(rawMin, 10);
  if (Number.isNaN(n)) return DEFAULT_TUNNEL_DURATION_MIN;
  return Math.min(240, Math.max(10, n));
}

export function formatDurationId(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  if (m < 60) return `${m} menit`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h} jam ${rem} menit` : `${h} jam`;
}

export async function getLaptopTunnelPrefs(env, deviceId) {
  const def = { durationMin: DEFAULT_TUNNEL_DURATION_MIN };
  if (!env?.DB || !deviceId) return def;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(`laptop_tunnel_prefs_${deviceId}`).first();
    if (!row?.value) return def;
    const parsed = JSON.parse(row.value);
    return {
      durationMin: clampTunnelDuration(parsed?.durationMin ?? DEFAULT_TUNNEL_DURATION_MIN)
    };
  } catch {
    return def;
  }
}

export async function setLaptopTunnelPrefs(env, deviceId, patch = {}) {
  const cur = await getLaptopTunnelPrefs(env, deviceId);
  const next = {
    durationMin: patch.durationMin !== undefined ? clampTunnelDuration(patch.durationMin) : cur.durationMin
  };
  if (env?.DB && deviceId) {
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`laptop_tunnel_prefs_${deviceId}`, JSON.stringify(next)).run().catch(() => {});
  }
  return next;
}

export async function getLaptopTunnelState(env, deviceId) {
  if (!env?.DB || !deviceId) return null;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(`laptop_tunnel_state_${deviceId}`).first();
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value);
    if (!parsed || !parsed.active || !parsed.url) return null;
    if (parsed.expiresAtMs && Date.now() > Number(parsed.expiresAtMs)) {
      await clearLaptopTunnelState(env, deviceId);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function saveLaptopTunnelState(env, deviceId, stateObj) {
  if (!env?.DB || !deviceId) return;
  if (!stateObj || !stateObj.active) {
    await clearLaptopTunnelState(env, deviceId);
    return;
  }
  await env.DB.prepare(
    "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
  ).bind(`laptop_tunnel_state_${deviceId}`, JSON.stringify(stateObj)).run().catch(() => {});
}

export async function clearLaptopTunnelState(env, deviceId) {
  if (!env?.DB || !deviceId) return;
  await env.DB.prepare("DELETE FROM settings WHERE key=?")
    .bind(`laptop_tunnel_state_${deviceId}`).run().catch(() => {});
}

/**
 * Menu Utama Mini-Tunnel untuk 1 Laptop di Telegram
 */
export async function sendLaptopTunnelHome(env, chatId, dev, prefsOverride = null, stateOverride = undefined) {
  const devId = dev.device_id;
  const prefs = prefsOverride || (await getLaptopTunnelPrefs(env, devId));
  const state = stateOverride !== undefined ? stateOverride : (await getLaptopTunnelState(env, devId));

  let activeBlock = "• 📡 *Status Tunnel:* ⚪ Tidak aktif\n";
  const kb = [];

  if (state && state.active && state.url) {
    const remMin = state.expiresAtMs
      ? Math.max(0, Math.ceil((Number(state.expiresAtMs) - Date.now()) / 60000))
      : null;
    activeBlock =
      `• 📡 *Status Tunnel:* 🟢 *AKTIF*\n` +
      `• 🎯 *Target Lokal:* \`${escapeMd(state.targetUrl || state.label || "-")}\`\n` +
      `• 🔗 *Link HTTPS:* ${state.url}\n` +
      (remMin !== null ? `• ⏳ *Otomatis mati dalam:* ~${formatDurationId(remMin)}\n` : "");

    kb.push([{ text: "🔗 Buka Link Tunnel di Browser HP", url: state.url }]);
    kb.push([
      { text: "🛑 Matikan Tunnel Sekarang", callback_data: `laptop_tn_stop_${devId}` },
      { text: "🔄 Cek Status Asli", callback_data: `laptop_tn_stat_${devId}` }
    ]);
  }

  // Tombol preset cepat (2 per baris)
  for (let i = 0; i < TUNNEL_PRESETS.length; i += 2) {
    const row = [];
    for (let j = i; j < Math.min(i + 2, TUNNEL_PRESETS.length); j++) {
      const p = TUNNEL_PRESETS[j];
      row.push({ text: p.label, callback_data: `laptop_tn_p_${p.port}_${devId}` });
    }
    kb.push(row);
  }

  kb.push([
    { text: "🔍 Scan Port Web Aktif", callback_data: `laptop_tn_scan_${devId}` },
    { text: "✏️ Port / IP Kustom", callback_data: `laptop_tn_cust_${devId}` }
  ]);

  // Pilih durasi auto-expire
  kb.push(
    TUNNEL_DURATIONS.map(min => ({
      text: `${prefs.durationMin === min ? "✅" : "⏱️"} ${min < 60 ? `${min}m` : `${min / 60}j`}`,
      callback_data: `laptop_tn_dur_${min}_${devId}`
    }))
  );

  if (!state || !state.active) {
    kb.push([
      { text: "🔄 Cek Status Tunnel", callback_data: `laptop_tn_stat_${devId}` },
      { text: "🛑 Hentikan Sisa Tunnel", callback_data: `laptop_tn_stop_${devId}` }
    ]);
  }

  kb.push([
    { text: "💻 Panel Laptop Ini", callback_data: `laptop_dev_${devId}` },
    { text: "📋 Daftar Laptop", callback_data: "menu_admin_laptop" }
  ]);

  const text =
    `🌐 *Mini-Tunnel — Akses Web Lokal dari HP*\n\n` +
    `• 💻 *Laptop:* \`${escapeMd(dev.hostname)}\` (${dev.online ? "🟢 ONLINE" : "🔴 OFFLINE"})\n` +
    activeBlock +
    `• ⏱️ *Durasi Otomatis Mati:* *${formatDurationId(prefs.durationMin)}*\n\n` +
    `Pilih layanan web lokal yang ingin dibuka dari luar kantor (misal *Dapodik 5774*, *e-Rapor*, *XAMPP*, atau IP modem/perangkat LAN lokal), lalu tekan *🛑 Matikan Tunnel* setelah selesai.`;

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Format & kirim hasil ACK tunnel_start / tunnel_stop / tunnel_status / tunnel_scan ke Telegram
 */
export async function sendTunnelTelegramResult(env, chatId, deviceId, devName, action, status, message, tunnelInfo) {
  const info = tunnelInfo && typeof tunnelInfo === "object" ? tunnelInfo : {};

  if (action === "tunnel_scan") {
    const ports = Array.isArray(info.ports) ? info.ports : [];
    const kb = [];
    if (ports.length === 0) {
      await sendText(env, chatId,
        `🔍 *Scan Port Web Aktif —* \`${escapeMd(devName)}\`\n\n` +
        `Belum ditemukan port layanan web yang sedang terbuka di laptop ini.\n` +
        `Pastikan aplikasi (misal Dapodik / XAMPP / web server) sudah dijalankan terlebih dahulu, atau masukkan port/IP LAN secara manual.`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "🔄 Scan Ulang", callback_data: `laptop_tn_scan_${deviceId}` },
                { text: "✏️ Port / IP Kustom", callback_data: `laptop_tn_cust_${deviceId}` }
              ],
              [{ text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${deviceId}` }]
            ]
          }
        }
      );
      return;
    }

    const lines = [];
    for (let i = 0; i < Math.min(ports.length, 10); i++) {
      const item = ports[i];
      const portNum = parseInt(item.port, 10);
      if (!portNum || portNum < 1 || portNum > 65535) continue;
      const hint = String(item.hint || item.proc || "Web Lokal").slice(0, 26);
      const proc = String(item.proc || "-").slice(0, 22);
      lines.push(`${i + 1}. Port \`${portNum}\` — *${escapeMd(hint)}* (\`${escapeMd(proc)}\`)`);
      kb.push([{ text: `🌐 Buka Tunnel Port ${portNum} (${hint.slice(0, 20)})`, callback_data: `laptop_tn_p_${portNum}_${deviceId}` }]);
    }
    kb.push([
      { text: "✏️ Port / IP Kustom", callback_data: `laptop_tn_cust_${deviceId}` },
      { text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${deviceId}` }
    ]);

    await sendText(env, chatId,
      `🔍 *Port Layanan Lokal Aktif di* \`${escapeMd(devName)}\`\n\n` +
      `${lines.join("\n")}\n\n` +
      `Ketuk salah satu port di bawah untuk langsung membuka link HTTPS sementara:`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: kb }
      }
    );
    return;
  }

  if (action === "tunnel_start") {
    if (status === "DONE" && info.url && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(String(info.url).trim())) {
      const url = String(info.url).trim();
      const targetUrl = String(info.targetUrl || "").trim();
      const durationMin = clampTunnelDuration(info.durationMin ?? DEFAULT_TUNNEL_DURATION_MIN);
      const startedAtMs = Number(info.startedAtMs || Date.now());
      const expiresAtMs = Number(info.expiresAtMs || (startedAtMs + durationMin * 60 * 1000));
      await saveLaptopTunnelState(env, deviceId, {
        active: true,
        url,
        targetUrl,
        label: String(info.label || targetUrl),
        pid: Number(info.pid || 0),
        durationMin,
        startedAtMs,
        expiresAtMs
      });

      const expWib = new Date(expiresAtMs).toLocaleTimeString("id-ID", {
        timeZone: "Asia/Jakarta",
        hour: "2-digit",
        minute: "2-digit"
      });

      await sendText(env, chatId,
        `✅ *Mini-Tunnel Aktif!*\n\n` +
        `• 💻 *Laptop:* \`${escapeMd(devName)}\`\n` +
        `• 🎯 *Target Lokal:* \`${escapeMd(targetUrl)}\`\n` +
        `• 🔗 *Link HTTPS:* ${url}\n` +
        `• ⏳ *Otomatis mati:* ${formatDurationId(durationMin)} (pukul *${expWib} WIB*)\n\n` +
        `🔒 *Keamanan:* Jangan bagikan link sementara ini ke orang lain. Tekan *🛑 Matikan Tunnel* segera setelah selesai digunakan.`,
        {
          parse_mode: "Markdown",
          disable_web_page_preview: true,
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔗 Buka di Browser HP", url }],
              [
                { text: "🛑 Matikan Tunnel Sekarang", callback_data: `laptop_tn_stop_${deviceId}` },
                { text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${deviceId}` }
              ]
            ]
          }
        }
      );
      return;
    }

    await sendText(env, chatId,
      `⚠️ *Gagal Menyalakan Mini-Tunnel di* \`${escapeMd(devName)}\`\n\n` +
      `${escapeMd(message || "Tidak dapat membuat koneksi tunnel saat ini.")}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🔍 Scan Port Web Aktif", callback_data: `laptop_tn_scan_${deviceId}` },
              { text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${deviceId}` }
            ]
          ]
        }
      }
    );
    return;
  }

  if (action === "tunnel_stop") {
    await clearLaptopTunnelState(env, deviceId);
    await sendText(env, chatId,
      `🛑 *Mini-Tunnel Dimatikan!*\n\n` +
      `• 💻 *Laptop:* \`${escapeMd(devName)}\`\n` +
      `• 📝 ${escapeMd(message || "Proses tunnel dihentikan dan link sementara sudah tidak berlaku.")}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${deviceId}` },
              { text: "💻 Panel Laptop", callback_data: `laptop_dev_${deviceId}` }
            ]
          ]
        }
      }
    );
    return;
  }

  if (action === "tunnel_status") {
    if (info.active && info.url && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(String(info.url).trim())) {
      const url = String(info.url).trim();
      const targetUrl = String(info.targetUrl || "");
      const expiresAtMs = Number(info.expiresAtMs || 0);
      const remMin = expiresAtMs > 0 ? Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 60000)) : null;
      await saveLaptopTunnelState(env, deviceId, {
        active: true,
        url,
        targetUrl,
        label: String(info.label || targetUrl),
        pid: Number(info.pid || 0),
        durationMin: clampTunnelDuration(info.durationMin ?? DEFAULT_TUNNEL_DURATION_MIN),
        startedAtMs: Number(info.startedAtMs || Date.now()),
        expiresAtMs
      });

      await sendText(env, chatId,
        `🟢 *Status Mini-Tunnel: AKTIF*\n\n` +
        `• 💻 *Laptop:* \`${escapeMd(devName)}\`\n` +
        `• 🎯 *Target Lokal:* \`${escapeMd(targetUrl)}\`\n` +
        `• 🔗 *Link HTTPS:* ${url}\n` +
        (remMin !== null ? `• ⏳ *Sisa waktu:* ~${formatDurationId(remMin)}\n` : ""),
        {
          parse_mode: "Markdown",
          disable_web_page_preview: true,
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔗 Buka di Browser HP", url }],
              [
                { text: "🛑 Matikan Tunnel", callback_data: `laptop_tn_stop_${deviceId}` },
                { text: "🌐 Menu Mini-Tunnel", callback_data: `laptop_tn_${deviceId}` }
              ]
            ]
          }
        }
      );
      return;
    }

    await clearLaptopTunnelState(env, deviceId);
    await sendText(env, chatId,
      `⚪ *Status Mini-Tunnel: TIDAK AKTIF*\n\n` +
      `• 💻 *Laptop:* \`${escapeMd(devName)}\`\n` +
      `• Tidak ada tunnel yang sedang berjalan saat ini.`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🌐 Nyalakan Mini-Tunnel", callback_data: `laptop_tn_${deviceId}` },
              { text: "🔍 Scan Port Aktif", callback_data: `laptop_tn_scan_${deviceId}` }
            ]
          ]
        }
      }
    );
  }
}

/**
 * Baris PowerShell 5.1 (100% ASCII) yang disisipkan ke task_runner.ps1
 * Menangani: tunnel_start, tunnel_stop, tunnel_status, tunnel_scan
 */
export function renderWindowsTunnelTasksPs1Lines() {
  return [
    "  if ($Action -in @('tunnel_start', 'tunnel_stop', 'tunnel_status', 'tunnel_scan')) {",
    "    $TunnelStatePath = Join-Path $ScriptDir 'tunnel.json'",
    "    $TunnelOutLog = Join-Path $ScriptDir 'tunnel_out.log'",
    "    $TunnelErrLog = Join-Path $ScriptDir 'tunnel_err.log'",
    "    $TunnelWdScript = Join-Path $ScriptDir 'tunnel_watchdog.ps1'",
    "",
    "    function Read-SharedText([string]$FilePath) {",
    "      if (-not (Test-Path $FilePath)) { return '' }",
    "      $fs = $null; $sr = $null",
    "      try {",
    "        $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)",
    "        $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8)",
    "        return $sr.ReadToEnd()",
    "      } catch { return '' } finally {",
    "        if ($sr) { try { $sr.Dispose() } catch {} }",
    "        if ($fs) { try { $fs.Dispose() } catch {} }",
    "      }",
    "    }",
    "",
    "    function Stop-ManagedTunnel {",
    "      $stopped = 0",
    "      if (Test-Path $TunnelStatePath) {",
    "        try {",
    "          $st = Get-Content -Path $TunnelStatePath -Raw -Encoding UTF8 | ConvertFrom-Json",
    "          if ($st -and $st.pid) {",
    "            $p = Get-Process -Id ([int]$st.pid) -ErrorAction SilentlyContinue",
    "            if ($p -and $p.ProcessName -like '*cloudflared*') {",
    "              Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue",
    "              $stopped++",
    "            }",
    "          }",
    "          if ($st -and $st.watchdogPid) {",
    "            $wp = Get-Process -Id ([int]$st.watchdogPid) -ErrorAction SilentlyContinue",
    "            if ($wp -and $wp.ProcessName -like '*powershell*') {",
    "              Stop-Process -Id $wp.Id -Force -ErrorAction SilentlyContinue",
    "            }",
    "          }",
    "        } catch {}",
    "        try { Remove-Item -Path $TunnelStatePath -Force -ErrorAction SilentlyContinue } catch {}",
    "      }",
    "      try {",
    "        $orphans = Get-CimInstance Win32_Process -Filter \"Name='cloudflared.exe'\" -ErrorAction SilentlyContinue | Where-Object { ($_.CommandLine -like '*--no-autoupdate --protocol http2*') -or ($_.ExecutablePath -and $_.ExecutablePath -like '*MultimediatamaLaptopGuard*') }",
    "        foreach ($op in $orphans) {",
    "          Stop-Process -Id ([int]$op.ProcessId) -Force -ErrorAction SilentlyContinue",
    "          $stopped++",
    "        }",
    "      } catch {}",
    "      try {",
    "        $wdOrphans = Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*tunnel_watchdog.ps1*' }",
    "        foreach ($wo in $wdOrphans) { Stop-Process -Id ([int]$wo.ProcessId) -Force -ErrorAction SilentlyContinue }",
    "      } catch {}",
    "      return $stopped",
    "    }",
    "",
    "    function Get-ManagedTunnelStatus {",
    "      if (-not (Test-Path $TunnelStatePath)) { return @{ active = $false } }",
    "      try {",
    "        $st = Get-Content -Path $TunnelStatePath -Raw -Encoding UTF8 | ConvertFrom-Json",
    "        if (-not $st -or -not $st.pid -or -not $st.url) {",
    "          Remove-Item -Path $TunnelStatePath -Force -ErrorAction SilentlyContinue",
    "          return @{ active = $false }",
    "        }",
    "        $p = Get-Process -Id ([int]$st.pid) -ErrorAction SilentlyContinue",
    "        if (-not $p -or ($p.ProcessName -notlike '*cloudflared*')) {",
    "          Remove-Item -Path $TunnelStatePath -Force -ErrorAction SilentlyContinue",
    "          return @{ active = $false }",
    "        }",
    "        return @{",
    "          active = $true",
    "          pid = [int]$st.pid",
    "          url = [string]$st.url",
    "          targetUrl = [string]$st.targetUrl",
    "          label = [string]$st.label",
    "          durationMin = [int]$st.durationMin",
    "          startedAtMs = [int64]$st.startedAtMs",
    "          expiresAtMs = [int64]$st.expiresAtMs",
    "        }",
    "      } catch { return @{ active = $false } }",
    "    }",
    "",
    "    function Ensure-CloudflaredExe {",
    "      $localExe = Join-Path $ScriptDir 'cloudflared.exe'",
    "      if ((Test-Path $localExe) -and ((Get-Item $localExe).Length -gt 5000000)) { return $localExe }",
    "      $cmd = Get-Command cloudflared.exe -ErrorAction SilentlyContinue",
    "      if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) { return $cmd.Source }",
    "      $pf1 = 'C:\\Program Files\\cloudflared\\cloudflared.exe'",
    "      if (Test-Path $pf1) { return $pf1 }",
    "      $pf2 = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe'",
    "      if (Test-Path $pf2) { return $pf2 }",
    "      Send-TaskAck 'RUNNING' 'Mengunduh modul cloudflared resmi Cloudflare (~35 MB, hanya sekali di awal)... Harap tunggu 10-30 detik.'",
    "      $archName = if ([Environment]::Is64BitOperatingSystem) { 'cloudflared-windows-amd64.exe' } else { 'cloudflared-windows-386.exe' }",
    "      $dlUrl = \"https://github.com/cloudflare/cloudflared/releases/latest/download/$archName\"",
    "      $tmpPart = Join-Path $ScriptDir 'cloudflared.download.tmp'",
    "      try { Remove-Item -Path $tmpPart -Force -ErrorAction SilentlyContinue } catch {}",
    "      $ProgressPreference = 'SilentlyContinue'",
    "      try {",
    "        $wc = New-Object System.Net.WebClient",
    "        $wc.DownloadFile($dlUrl, $tmpPart)",
    "        $wc.Dispose()",
    "      } catch {",
    "        try { Invoke-WebRequest -Uri $dlUrl -OutFile $tmpPart -UseBasicParsing -TimeoutSec 120 } catch {}",
    "      }",
    "      if ((Test-Path $tmpPart) -and ((Get-Item $tmpPart).Length -gt 5000000)) {",
    "        Move-Item -Path $tmpPart -Destination $localExe -Force",
    "        return $localExe",
    "      }",
    "      try { Remove-Item -Path $tmpPart -Force -ErrorAction SilentlyContinue } catch {}",
    "      return $null",
    "    }",
    "",
    "    function Test-TcpPortOpen([string]$HostIp, [int]$PortNum, [int]$TimeoutMs = 1200) {",
    "      $client = $null",
    "      try {",
    "        $af = if ($HostIp -like '*:*') { [System.Net.Sockets.AddressFamily]::InterNetworkV6 } else { [System.Net.Sockets.AddressFamily]::InterNetwork }",
    "        $client = New-Object System.Net.Sockets.TcpClient($af)",
    "        $ar = $client.BeginConnect($HostIp, $PortNum, $null, $null)",
    "        if ($ar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {",
    "          $client.EndConnect($ar)",
    "          return $true",
    "        }",
    "        return $false",
    "      } catch { return $false } finally {",
    "        if ($client) { try { $client.Close() } catch {} }",
    "      }",
    "    }",
    "",
    "    if ($Action -eq 'tunnel_stop') {",
    "      $cnt = Stop-ManagedTunnel",
    "      $msg = if ($cnt -gt 0) { 'Mini-Tunnel aktif berhasil dihentikan dan link sementara sudah ditutup.' } else { 'Tidak ada Mini-Tunnel yang sedang aktif di laptop.' }",
    "      Send-TaskAck 'DONE' $msg @{ tunnelInfo = @{ active = $false; stopped = $cnt } }",
    "      exit 0",
    "    }",
    "",
    "    if ($Action -eq 'tunnel_status') {",
    "      $st = Get-ManagedTunnelStatus",
    "      $msg = if ($st.active) { \"Mini-Tunnel sedang aktif menuju $($st.targetUrl).\" } else { 'Tidak ada Mini-Tunnel yang aktif.' }",
    "      Send-TaskAck 'DONE' $msg @{ tunnelInfo = $st }",
    "      exit 0",
    "    }",
    "",
    "    if ($Action -eq 'tunnel_scan') {",
    "      $procMap = @{}",
    "      try { Get-Process -ErrorAction SilentlyContinue | ForEach-Object { $procMap[[int]$_.Id] = $_.ProcessName } } catch {}",
    "      $ignoreProcs = @('svchost', 'lsass', 'services', 'wininit', 'System', 'Idle', 'spoolsv', 'dasHost', 'SearchIndexer', 'MsMpEng', 'postgres', 'mysqld', 'sqlservr', 'epmd', 'vmware-authd', 'TeamViewer_Service', 'AnyDesk')",
    "      $ignorePorts = @(135, 137, 138, 139, 445, 5040, 5357, 5432, 3306, 7680, 1433, 1434, 3389, 5985, 5986)",
    "      $knownHints = @{",
    "        5774 = 'Dapodik (Web)'",
    "        8154 = 'e-Rapor'",
    "        8155 = 'e-Rapor'",
    "        80   = 'Web Server / XAMPP'",
    "        443  = 'Web HTTPS Lokal'",
    "        8080 = 'Web App / Proxy'",
    "        8000 = 'Web App Lokal'",
    "        3000 = 'Node / Web App'",
    "        3001 = 'Web App'",
    "        5173 = 'Vite Web App'",
    "        4173 = 'Web Preview'",
    "        5000 = 'Web / API Lokal'",
    "        8443 = 'Web HTTPS Lokal'",
    "        8888 = 'Web Server Lokal'",
    "        9000 = 'Web App Lokal'",
    "        1880 = 'Node-RED'",
    "      }",
    "      $seenPorts = @{}",
    "      $foundList = @()",
    "      try {",
    "        $conns = @(Get-NetTCPConnection -State Listen -ErrorAction Stop)",
    "        foreach ($c in $conns) {",
    "          $pNum = [int]$c.LocalPort",
    "          if ($pNum -lt 1 -or $pNum -ge 49152 -or $seenPorts.ContainsKey($pNum)) { continue }",
    "          if ($ignorePorts -contains $pNum) { continue }",
    "          $pName = if ($procMap.ContainsKey([int]$c.OwningProcess)) { [string]$procMap[[int]$c.OwningProcess] } else { '' }",
    "          if ($pName -and ($ignoreProcs -contains $pName)) { continue }",
    "          $seenPorts[$pNum] = $true",
    "          $hintTxt = if ($knownHints.ContainsKey($pNum)) { $knownHints[$pNum] } elseif ($pName) { $pName } else { 'Layanan Lokal' }",
    "          $prio = if ($knownHints.ContainsKey($pNum)) { 0 } elseif ($pName -match 'httpd|apache|nginx|node|python|php|java|caddy|iis|dapodik') { 1 } else { 2 }",
    "          $foundList += [PSCustomObject]@{ port = $pNum; proc = $pName; hint = $hintTxt; prio = $prio }",
    "        }",
    "      } catch {",
    "        $nsLines = @(& netstat.exe -ano -p TCP 2>$null)",
    "        foreach ($ln in $nsLines) {",
    "          if ($ln -match '^\\s*TCP\\s+[^\\s:]+:(\\d+)\\s+[^\\s]+\\s+LISTENING\\s+(\\d+)') {",
    "            $pNum = [int]$Matches[1]",
    "            $pidNum = [int]$Matches[2]",
    "            if ($pNum -lt 1 -or $pNum -ge 49152 -or $seenPorts.ContainsKey($pNum)) { continue }",
    "            if ($ignorePorts -contains $pNum) { continue }",
    "            $pName = if ($procMap.ContainsKey($pidNum)) { [string]$procMap[$pidNum] } else { '' }",
    "            if ($pName -and ($ignoreProcs -contains $pName)) { continue }",
    "            $seenPorts[$pNum] = $true",
    "            $hintTxt = if ($knownHints.ContainsKey($pNum)) { $knownHints[$pNum] } elseif ($pName) { $pName } else { 'Layanan Lokal' }",
    "            $prio = if ($knownHints.ContainsKey($pNum)) { 0 } else { 2 }",
    "            $foundList += [PSCustomObject]@{ port = $pNum; proc = $pName; hint = $hintTxt; prio = $prio }",
    "          }",
    "        }",
    "      }",
    "      $sorted = @($foundList | Sort-Object prio, port | Select-Object -First 10 | ForEach-Object { @{ port = $_.port; proc = $_.proc; hint = $_.hint } })",
    "      Send-TaskAck 'DONE' \"Ditemukan $($sorted.Count) port aktif.\" @{ tunnelInfo = @{ ports = $sorted } }",
    "      exit 0",
    "    }",
    "",
    "    if ($Action -eq 'tunnel_start') {",
    "      $targetUrl = [string]$Payload.targetUrl",
    "      $targetHost = [string]$Payload.host",
    "      $targetPort = [int]$Payload.port",
    "      $targetLabel = if ($Payload.label) { [string]$Payload.label } else { $targetUrl }",
    "      $durMin = if ($Payload.durationMin) { [int]$Payload.durationMin } else { 60 }",
    "      if ($durMin -lt 10) { $durMin = 10 }; if ($durMin -gt 240) { $durMin = 240 }",
    "      if ($targetUrl -notmatch '^https?://(127\\.0\\.0\\.1|10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}|192\\.168\\.\\d{1,3}\\.\\d{1,3}|172\\.(1[6-9]|2\\d|3[0-1])\\.\\d{1,3}\\.\\d{1,3})(:\\d{1,5})?$') {",
    "        Send-TaskAck 'FAILED' 'Target tunnel ditolak demi keamanan (hanya localhost atau IP LAN privat).'",
    "        exit 0",
    "      }",
    "      $portReady = Test-TcpPortOpen -HostIp $targetHost -PortNum $targetPort -TimeoutMs 1400",
    "      if (-not $portReady -and $targetHost -eq '127.0.0.1') {",
    "        if (Test-TcpPortOpen -HostIp '::1' -PortNum $targetPort -TimeoutMs 1000) {",
    "          $portReady = $true",
    "          $targetUrl = $targetUrl -replace '://127\\.0\\.0\\.1', '://[::1]'",
    "        }",
    "      }",
    "      if (-not $portReady) {",
    "        Send-TaskAck 'FAILED' \"Port $targetPort ($targetHost) saat ini belum terbuka/aktif di laptop. Pastikan aplikasi web lokal (misal Dapodik / XAMPP) sudah dijalankan lalu coba lagi, atau tekan Scan Port Web Aktif.\"",
    "        exit 0",
    "      }",
    "      $cfExe = Ensure-CloudflaredExe",
    "      if (-not $cfExe) {",
    "        Send-TaskAck 'FAILED' 'Gagal menyiapkan cloudflared.exe. Pastikan koneksi internet laptop stabil lalu coba lagi.'",
    "        exit 0",
    "      }",
    "      Stop-ManagedTunnel | Out-Null",
    "      try { Remove-Item -Path $TunnelOutLog, $TunnelErrLog -Force -ErrorAction SilentlyContinue } catch {}",
    "      $cfArgs = \"tunnel --url $targetUrl --no-autoupdate --protocol http2\"",
    "      if ($targetUrl -like 'https://*') { $cfArgs += ' --no-tls-verify' }",
    "      Write-TaskLog \"Starting Mini-Tunnel: $cfExe $cfArgs\"",
    "      $cfProc = Start-Process -FilePath $cfExe -ArgumentList $cfArgs -WindowStyle Hidden -PassThru -RedirectStandardOutput $TunnelOutLog -RedirectStandardError $TunnelErrLog",
    "      $tunnelUrl = ''",
    "      $deadline = (Get-Date).AddSeconds(28)",
    "      while ((Get-Date) -lt $deadline) {",
    "        Start-Sleep -Milliseconds 500",
    "        $txt = (Read-SharedText $TunnelErrLog) + \"`n\" + (Read-SharedText $TunnelOutLog)",
    "        $ms = [regex]::Matches($txt, 'https://([a-z0-9-]+)\\.trycloudflare\\.com', 'IgnoreCase')",
    "        foreach ($m in $ms) {",
    "          $sub = $m.Groups[1].Value.ToLower()",
    "          if ($sub -ne 'api' -and $sub -ne 'www' -and $sub.Length -ge 6) {",
    "            $tunnelUrl = $m.Value.Trim()",
    "            break",
    "          }",
    "        }",
    "        if ($tunnelUrl) { break }",
    "        if ($cfProc.HasExited) { break }",
    "      }",
    "      if (-not $tunnelUrl) {",
    "        try { if (-not $cfProc.HasExited) { Stop-Process -Id $cfProc.Id -Force -ErrorAction SilentlyContinue } } catch {}",
    "        $errRaw = ((Read-SharedText $TunnelErrLog) + ' ' + (Read-SharedText $TunnelOutLog)).Trim()",
    "        $errTail = if ($errRaw.Length -gt 240) { $errRaw.Substring($errRaw.Length - 240) } else { $errRaw }",
    "        if (-not $errTail) { $errTail = 'Cloudflare Quick Tunnel tidak mengembalikan link dalam 28 detik.' }",
    "        Send-TaskAck 'FAILED' \"Gagal mendapatkan link HTTPS tunnel: $errTail\"",
    "        exit 0",
    "      }",
    "      $nowMs = [int64][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()",
    "      $expMs = $nowMs + ([int64]$durMin * 60000)",
    "      $safeState = $TunnelStatePath -replace \"'\", \"''\"",
    "      $wdCode = @(",
    "        \"Start-Sleep -Seconds $($durMin * 60)\",",
    "        \"try {\",",
    "        \"  if (Test-Path '$safeState') {\",",
    "        \"    `$s = Get-Content -Path '$safeState' -Raw -Encoding UTF8 | ConvertFrom-Json\",",
    "        \"    if (`$s -and ([int]`$s.pid -eq $($cfProc.Id))) {\",",
    "        \"      Stop-Process -Id $($cfProc.Id) -Force -ErrorAction SilentlyContinue\",",
    "        \"      Remove-Item -Path '$safeState' -Force -ErrorAction SilentlyContinue\",",
    "        \"    }\",",
    "        \"  }\",",
    "        \"} catch {}\"",
    "      ) -join \"`r`n\"",
    "      Set-Content -Path $TunnelWdScript -Value $wdCode -Encoding ASCII",
    "      $wdArgs = \"-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `\"$TunnelWdScript`\"\"",
    "      $wdProc = Start-Process -FilePath 'powershell.exe' -ArgumentList $wdArgs -WindowStyle Hidden -PassThru",
    "      $stateObj = @{",
    "        active = $true",
    "        pid = [int]$cfProc.Id",
    "        watchdogPid = [int]$wdProc.Id",
    "        url = $tunnelUrl",
    "        targetUrl = $targetUrl",
    "        label = $targetLabel",
    "        durationMin = $durMin",
    "        startedAtMs = $nowMs",
    "        expiresAtMs = $expMs",
    "      }",
    "      $stateJson = $stateObj | ConvertTo-Json -Compress",
    "      Set-Content -Path $TunnelStatePath -Value $stateJson -Encoding UTF8",
    "      Send-TaskAck 'DONE' \"Mini-Tunnel aktif menuju $targetUrl ($tunnelUrl).\" @{ tunnelInfo = $stateObj }",
    "      exit 0",
    "    }",
    "  }",
    ""
  ];
}
