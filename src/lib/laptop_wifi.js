/**
 * laptop_wifi.js - Modul Deteksi & Pemindaian Perangkat di Jaringan Wi-Fi / LAN yang Sama (Windows 10)
 * Memindai seluruh perangkat aktif pada subnet lokal laptop menggunakan parallel async ping sweep + ARP cache,
 * mengenali perkiraan merek (OUI) / MAC acak HP modern, dan menandai perangkat baru/asing dibanding scan sebelumnya.
 */

import { sendText } from "./telegram.js";

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

// Prefix OUI (6 karakter hex tanpa pemisah) untuk router, laptop, HP, printer, & CCTV populer di Indonesia
const OUI_VENDORS = {
  // Router / Modem / Jaringan
  "001E58": "D-Link", "1C7EE5": "D-Link", "B0C554": "D-Link",
  "14CC20": "TP-Link", "50C7BF": "TP-Link", "60E327": "TP-Link", "74DA88": "TP-Link",
  "98DAC4": "TP-Link", "B04E26": "TP-Link", "C025E9": "TP-Link", "D807B6": "TP-Link",
  "E894F6": "TP-Link", "F4F26D": "TP-Link", "EC086B": "TP-Link", "A42BB0": "TP-Link",
  "C83A35": "Tenda", "CC2D21": "Tenda", "D83214": "Tenda", "0495E6": "Tenda",
  "4C5E0C": "MikroTik", "6C3B6B": "MikroTik", "B869F4": "MikroTik", "D4CA6D": "MikroTik",
  "E48D8C": "MikroTik", "488F5A": "MikroTik", "744D28": "MikroTik", "C4AD34": "MikroTik",
  "001E73": "ZTE", "2C957F": "ZTE", "5422F8": "ZTE", "749781": "ZTE", "98F537": "ZTE",
  "B4B362": "ZTE", "CC7B35": "ZTE", "D437D7": "ZTE", "F4B8A7": "ZTE", "789682": "ZTE",
  "00259E": "Huawei", "04F938": "Huawei", "286ED4": "Huawei", "4846FB": "Huawei",
  "70723C": "Huawei", "88E3AB": "Huawei", "AC853D": "Huawei", "C85195": "Huawei",
  "E0247F": "Huawei", "F4C714": "Huawei", "34CD6D": "Huawei", "D46AA8": "Huawei",
  "000AC2": "FiberHome", "242F5C": "FiberHome", "587F66": "FiberHome", "9C6F52": "FiberHome",
  "F09FC2": "Ubiquiti", "788A20": "Ubiquiti", "18E829": "Ubiquiti", "FC3497": "Asus",
  "001B63": "Apple", "3C0754": "Apple", "A483E7": "Apple", "F01898": "Apple", "DC2B2A": "Apple",
  // HP & Tablet Populer
  "001EE2": "Samsung", "3423BA": "Samsung", "5001BB": "Samsung", "78471D": "Samsung",
  "A80600": "Samsung", "CC07AB": "Samsung", "E458B8": "Samsung", "F47B5E": "Samsung",
  "28E31F": "Xiaomi", "34CE00": "Xiaomi", "50642B": "Xiaomi", "64B473": "Xiaomi",
  "7811DC": "Xiaomi", "98FAE3": "Xiaomi", "C40BCB": "Xiaomi", "F8A45F": "Xiaomi",
  "1C77F6": "Oppo", "4851C5": "Oppo", "884477": "Oppo", "A43D78": "Oppo", "E8BBA8": "Oppo",
  "149F3C": "Vivo", "4480EB": "Vivo", "8C8580": "Vivo", "B83765": "Vivo", "F0E5C3": "Vivo",
  "08EA40": "Realme", "9C2EA1": "Infinix/Transsion",
  // Laptop / PC / NIC
  "001B21": "Intel Wi-Fi/LAN", "3C970E": "Lenovo", "54E1AD": "Lenovo", "98FA9B": "Lenovo",
  "001E68": "HP", "3C5282": "HP", "645106": "HP", "D89EF3": "HP",
  "001422": "Dell", "18A99B": "Dell", "54BF64": "Dell", "D4BE5F": "Dell",
  "002354": "Asus", "2CFDA1": "Asus", "6045CB": "Asus", "B06EBF": "Asus",
  "001E37": "Acer", "206A8A": "Acer", "C03FD5": "Acer",
  "00E04C": "Realtek NIC", "525400": "VM/QEMU", "005056": "VMware", "080027": "VirtualBox",
  "A44CC8": "Intel", "8086F2": "Intel", "340286": "Intel", "7C7A91": "Intel", "B46BFC": "Intel",
  // Printer & IoT / CCTV
  "000048": "Epson Printer", "0026AB": "Epson Printer", "44D244": "Epson Printer",
  "64EB8C": "Epson Printer", "A4D1D2": "Epson Printer", "F8D027": "Epson Printer",
  "001E8F": "Canon Printer", "180CAC": "Canon Printer", "888717": "Canon Printer",
  "008077": "Brother Printer", "30055C": "Brother Printer",
  "2857BE": "Hikvision CCTV", "4419B6": "Hikvision CCTV", "BCAD28": "Hikvision CCTV",
  "3C0F02": "Dahua CCTV", "A0BD1D": "Dahua CCTV", "E0508B": "Dahua CCTV",
  "240AC4": "Espressif IoT", "30AEA4": "Espressif IoT", "A4CF12": "Espressif IoT"
};

export function normalizeMac(rawMac) {
  const hex = String(rawMac || "").replace(/[^a-fA-F0-9]/g, "").toUpperCase();
  if (hex.length !== 12) return "";
  return hex.match(/.{2}/g).join(":");
}

export function lookupMacVendor(rawMac) {
  const norm = normalizeMac(rawMac);
  if (!norm) return "Tidak diketahui";
  const hex = norm.replace(/:/g, "");
  const prefix = hex.slice(0, 6);
  if (OUI_VENDORS[prefix]) return OUI_VENDORS[prefix];
  // Bit ke-2 dari oktet pertama (0x02) = Locally Administered Address (Randomized/Private MAC pada Android 10+ / iOS 14+)
  const firstByte = parseInt(hex.slice(0, 2), 16);
  if (!Number.isNaN(firstByte) && (firstByte & 0x02) !== 0) {
    return "HP/Tablet (MAC Acak)";
  }
  return "Perangkat Jaringan";
}

function ipToSortNum(ip) {
  const p = String(ip || "").split(".").map(x => parseInt(x, 10) || 0);
  if (p.length !== 4) return 0;
  return ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3];
}

export async function getKnownWifiDevices(env, deviceId) {
  if (!env?.DB || !deviceId) return {};
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(`laptop_wifi_known_${deviceId}`).first();
    if (!row?.value) return {};
    const parsed = JSON.parse(row.value);
    return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
  } catch {
    return {};
  }
}

export async function saveKnownWifiDevices(env, deviceId, mapObj) {
  if (!env?.DB || !deviceId) return;
  await env.DB.prepare(
    "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
  ).bind(`laptop_wifi_known_${deviceId}`, JSON.stringify(mapObj || {})).run().catch(() => {});
}

export async function trustLastScannedWifiDevices(env, deviceId) {
  if (!env?.DB || !deviceId) return 0;
  try {
    const lastRow = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(`laptop_wifi_last_${deviceId}`).first();
    if (!lastRow?.value) return 0;
    const lastList = JSON.parse(lastRow.value);
    if (!Array.isArray(lastList) || lastList.length === 0) return 0;
    const known = await getKnownWifiDevices(env, deviceId);
    const now = Date.now();
    let added = 0;
    for (const d of lastList) {
      const mac = normalizeMac(d?.mac);
      if (!mac) continue;
      if (!known[mac]) added++;
      known[mac] = {
        label: String(d?.hostname || lookupMacVendor(mac)).slice(0, 60),
        lastIp: String(d?.ip || ""),
        firstSeen: known[mac]?.firstSeen || now,
        lastSeen: now
      };
    }
    await saveKnownWifiDevices(env, deviceId, known);
    return added;
  } catch {
    return 0;
  }
}

export async function resetKnownWifiDevices(env, deviceId) {
  if (!env?.DB || !deviceId) return;
  await env.DB.prepare("DELETE FROM settings WHERE key IN (?, ?)")
    .bind(`laptop_wifi_known_${deviceId}`, `laptop_wifi_last_${deviceId}`).run().catch(() => {});
}

/**
 * Render hasil pemindaian perangkat Wi-Fi/LAN lokal ke Telegram + deteksi perangkat baru/asing
 */
export async function sendWifiScanTelegramResult(env, chatId, deviceId, devName, scanData) {
  const ssid = String(scanData?.ssid || "Wi-Fi / LAN Lokal").trim();
  const localIp = String(scanData?.localIp || "-").trim();
  const gatewayIp = String(scanData?.gatewayIp || "-").trim();
  const subnet = String(scanData?.subnet || "-").trim();
  const rawDevices = scanData?.devices;
  const devices = (Array.isArray(rawDevices)
    ? rawDevices
    : (rawDevices && typeof rawDevices === "object" ? [rawDevices] : []))
    .filter(d => d && d.ip)
    .map(d => {
      const mac = normalizeMac(d.mac);
      const vendor = lookupMacVendor(mac);
      const rawHost = String(d.hostname || "").trim();
      const hostname = (rawHost && rawHost !== d.ip) ? rawHost : "";
      return {
        ip: String(d.ip).trim(),
        mac: mac || "-",
        hostname,
        vendor,
        isGateway: Boolean(d.isGateway) || (String(d.ip).trim() === gatewayIp),
        isSelf: Boolean(d.isSelf) || (String(d.ip).trim() === localIp)
      };
    })
    .sort((a, b) => ipToSortNum(a.ip) - ipToSortNum(b.ip));

  const known = await getKnownWifiDevices(env, deviceId);
  const hadBaseline = Object.keys(known).length > 0;
  const now = Date.now();

  // Simpan snapshot scan terakhir untuk tombol "Tandai Semua Dikenal"
  if (env?.DB) {
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`laptop_wifi_last_${deviceId}`, JSON.stringify(devices.slice(0, 80))).run().catch(() => {});
  }

  // Jika ini scan pertama (belum ada baseline), otomatis catat perangkat saat ini sebagai baseline
  if (!hadBaseline && devices.length > 0) {
    const initMap = {};
    for (const d of devices) {
      if (d.mac && d.mac !== "-") {
        initMap[d.mac] = {
          label: String(d.hostname || d.vendor).slice(0, 60),
          lastIp: d.ip,
          firstSeen: now,
          lastSeen: now
        };
      }
    }
    await saveKnownWifiDevices(env, deviceId, initMap);
  }

  const newDevices = [];
  const lines = [];
  const maxShown = 35;

  for (let i = 0; i < Math.min(devices.length, maxShown); i++) {
    const d = devices[i];
    const isNew = hadBaseline && d.mac !== "-" && !known[d.mac] && !d.isSelf && !d.isGateway;
    if (isNew) newDevices.push(d);

    let icon = "📱";
    if (d.isGateway) icon = "🌐";
    else if (d.isSelf) icon = "💻";
    else if (/Printer/i.test(d.vendor)) icon = "🖨️";
    else if (/CCTV/i.test(d.vendor)) icon = "📹";
    else if (/Lenovo|HP|Dell|Asus|Acer|Intel|Realtek/i.test(d.vendor)) icon = "🖥️";
    else if (isNew) icon = "🆕";

    const tags = [];
    if (d.isGateway) tags.push("Router");
    if (d.isSelf) tags.push("Laptop Ini");
    if (isNew) tags.push("BARU!");
    const tagStr = tags.length > 0 ? ` *(${tags.join(", ")})*` : "";
    const namePart = d.hostname ? `${escapeMd(d.hostname)} • ${escapeMd(d.vendor)}` : escapeMd(d.vendor);

    lines.push(
      `${i + 1}. ${icon} \`${escapeMd(d.ip)}\`${tagStr}\n` +
      `   ${namePart}\n` +
      `   MAC: \`${escapeMd(d.mac)}\``
    );
  }

  let alertHeader = "";
  if (!hadBaseline) {
    alertHeader = `ℹ️ _Scan pertama: ${devices.length} perangkat ini otomatis dicatat sebagai daftar dikenal. Scan berikutnya akan menandai perangkat baru/asing._\n\n`;
  } else if (newDevices.length > 0) {
    alertHeader = `🚨 *Terdeteksi ${newDevices.length} Perangkat BARU / Belum Dikenal!* (ditandai *BARU!* di bawah)\n\n`;
  } else {
    alertHeader = `✅ *Aman — tidak ada perangkat baru/asing* dibanding daftar dikenal.\n\n`;
  }

  const truncatedNote = devices.length > maxShown
    ? `\n_...dan ${devices.length - maxShown} perangkat lainnya._`
    : "";

  const kb = [];
  if (newDevices.length > 0) {
    kb.push([{ text: "✅ Tandai Semua Perangkat Sebagai Dikenal", callback_data: `laptop_wf_trust_${deviceId}` }]);
  }
  kb.push([
    { text: "🔄 Scan Ulang Wi-Fi", callback_data: `laptop_wf_scan_${deviceId}` },
    { text: "🗑️ Reset Daftar Dikenal", callback_data: `laptop_wf_reset_${deviceId}` }
  ]);
  kb.push([{ text: "💻 Kembali ke Menu Laptop", callback_data: "menu_admin_laptop" }]);

  const text =
    `📡 *Perangkat Terhubung di Wi-Fi / LAN*\n\n` +
    `• 💻 *Pemindai:* \`${escapeMd(devName)}\` (\`${escapeMd(localIp)}\`)\n` +
    `• 📶 *Jaringan:* \`${escapeMd(ssid)}\` | Subnet: \`${escapeMd(subnet)}\`\n` +
    `• 🌐 *Router/Gateway:* \`${escapeMd(gatewayIp)}\`\n` +
    `• 📊 *Total Aktif:* *${devices.length} perangkat*\n\n` +
    alertHeader +
    (lines.length > 0 ? lines.join("\n") : "_(Tidak ditemukan perangkat lain di subnet lokal — pastikan AP/Client Isolation router tidak aktif.)_") +
    truncatedNote;

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Generator blok kode PowerShell 5.1 untuk pemindaian perangkat Wi-Fi / LAN lokal (disisipkan ke task_runner.ps1)
 * Menggunakan async parallel ping sweep (~2.5 detik) + ARP table + async reverse DNS (~1.2 detik).
 * Murni ASCII agar 100% aman di Windows 10 PowerShell 5.1.
 */
export function renderWindowsWifiTasksPs1Lines() {
  return [
    "  if ($Action -eq 'wifi_scan') {",
    "    $localIp = ''",
    "    $gatewayIp = ''",
    "    $localMac = ''",
    "    $ifIdx = 0",
    "    try {",
    "      $netCfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.IPv4Address } | Select-Object -First 1",
    "      if ($netCfg) {",
    "        $localIp = [string]$netCfg.IPv4Address[0].IPAddress",
    "        $gatewayIp = [string]$netCfg.IPv4DefaultGateway[0].NextHop",
    "        $ifIdx = [int]$netCfg.InterfaceIndex",
    "        if ($netCfg.NetAdapter -and $netCfg.NetAdapter.MacAddress) { $localMac = [string]$netCfg.NetAdapter.MacAddress }",
    "      }",
    "    } catch {}",
    "    if (-not $localIp) {",
    "      try {",
    "        $ipObj = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } | Select-Object -First 1",
    "        if ($ipObj) { $localIp = [string]$ipObj.IPAddress; $ifIdx = [int]$ipObj.InterfaceIndex }",
    "      } catch {}",
    "    }",
    "    if (-not $localIp -or ($localIp -notmatch '^\\d+\\.\\d+\\.\\d+\\.\\d+$')) {",
    "      Send-TaskAck 'FAILED' 'Laptop tidak sedang terhubung ke jaringan Wi-Fi atau LAN aktif.'",
    "      exit 0",
    "    }",
    "    $ssidTxt = 'LAN / Ethernet'",
    "    try {",
    "      $wlanOut = (& netsh wlan show interfaces 2>&1) -join \"`n\"",
    "      if ($wlanOut -match '(?m)^\\s*SSID\\s*:\\s*(.+)$') {",
    "        $sVal = $Matches[1].Trim()",
    "        if ($sVal) { $ssidTxt = $sVal }",
    "      }",
    "    } catch {}",
    "    $octs = $localIp.Split('.')",
    "    $subPref = \"$($octs[0]).$($octs[1]).$($octs[2])\"",
    "    $subnetLabel = \"$subPref.0/24\"",
    "    # Parallel async ping sweep 1..254 (~2.5 detik) untuk mengisi tabel ARP Windows termasuk HP dengan firewall",
    "    $pingJobs = @()",
    "    try {",
    "      for ($octetH = 1; $octetH -le 254; $octetH++) {",
    "        $tIp = \"$subPref.$octetH\"",
    "        if ($tIp -eq $localIp) { continue }",
    "        try {",
    "          $pCli = New-Object System.Net.NetworkInformation.Ping",
    "          $pTask = $pCli.SendPingAsync($tIp, 450)",
    "          $pingJobs += @{ ip = $tIp; cli = $pCli; tsk = $pTask }",
    "        } catch {}",
    "      }",
    "      $pingDeadline = (Get-Date).AddMilliseconds(2600)",
    "      foreach ($pj in $pingJobs) {",
    "        $remMs = [int]($pingDeadline - (Get-Date)).TotalMilliseconds",
    "        if ($remMs -gt 0) { try { $null = $pj.tsk.Wait($remMs) } catch {} }",
    "      }",
    "    } finally {",
    "      foreach ($pj in $pingJobs) { try { $pj.cli.Dispose() } catch {} }",
    "    }",
    "    Start-Sleep -Milliseconds 250",
    "    $foundMap = @{}",
    "    $foundMap[$localIp] = @{ ip = $localIp; mac = $localMac; hostname = $env:COMPUTERNAME; isSelf = $true; isGateway = ($localIp -eq $gatewayIp) }",
    "    try {",
    "      $nbrs = if ($ifIdx -gt 0) { @(Get-NetNeighbor -AddressFamily IPv4 -InterfaceIndex $ifIdx -ErrorAction SilentlyContinue) } else { @(Get-NetNeighbor -AddressFamily IPv4 -ErrorAction SilentlyContinue) }",
    "      foreach ($nb in $nbrs) {",
    "        $nip = [string]$nb.IPAddress",
    "        $nmac = [string]$nb.LinkLayerAddress",
    "        $nst = [string]$nb.State",
    "        if (-not $nip -or (-not $nip.StartsWith(\"$subPref.\"))) { continue }",
    "        if ($nip.EndsWith('.255') -or $nip.EndsWith('.0')) { continue }",
    "        if ($nst -in @('Unreachable', 'Incomplete')) { continue }",
    "        $cleanHex = ($nmac -replace '[^a-fA-F0-9]', '').ToUpper()",
    "        if ($cleanHex.Length -ne 12 -or $cleanHex -eq '000000000000' -or $cleanHex -eq 'FFFFFFFFFFFF') { continue }",
    "        if (-not $foundMap.ContainsKey($nip)) {",
    "          $foundMap[$nip] = @{ ip = $nip; mac = $nmac; hostname = ''; isSelf = ($nip -eq $localIp); isGateway = ($nip -eq $gatewayIp) }",
    "        }",
    "      }",
    "    } catch {}",
    "    # Fallback arp -a jika Get-NetNeighbor tidak mengembalikan perangkat lain",
    "    if ($foundMap.Count -le 1) {",
    "      try {",
    "        $arpLines = & arp -a 2>&1",
    "        foreach ($al in $arpLines) {",
    "          if ($al -match '^\\s*(\\d+\\.\\d+\\.\\d+\\.\\d+)\\s+([0-9a-fA-F-]{17})\\s+(dynamic|static)') {",
    "            $aip = $Matches[1]; $amac = $Matches[2]",
    "            if (-not $aip.StartsWith(\"$subPref.\") -or $aip.EndsWith('.255')) { continue }",
    "            $ahex = ($amac -replace '[^a-fA-F0-9]', '').ToUpper()",
    "            if ($ahex -eq 'FFFFFFFFFFFF' -or $ahex -eq '000000000000') { continue }",
    "            if (-not $foundMap.ContainsKey($aip)) {",
    "              $foundMap[$aip] = @{ ip = $aip; mac = $amac; hostname = ''; isSelf = ($aip -eq $localIp); isGateway = ($aip -eq $gatewayIp) }",
    "            }",
    "          }",
    "        }",
    "      } catch {}",
    "    }",
    "    # Async parallel reverse DNS lookup (batas total 1.3 detik agar tidak pernah lambat)",
    "    $dnsJobs = @()",
    "    $dnsKeys = @($foundMap.Keys | Select-Object -First 40)",
    "    foreach ($dk in $dnsKeys) {",
    "      if ($foundMap[$dk].isSelf) { continue }",
    "      try { $dnsJobs += @{ ip = $dk; tsk = [System.Net.Dns]::GetHostEntryAsync($dk) } } catch {}",
    "    }",
    "    $dnsDeadline = (Get-Date).AddMilliseconds(1300)",
    "    foreach ($dj in $dnsJobs) {",
    "      $remD = [int]($dnsDeadline - (Get-Date)).TotalMilliseconds",
    "      if ($remD -gt 0) { try { $null = $dj.tsk.Wait($remD) } catch {} }",
    "      if ($dj.tsk.IsCompleted -and (-not $dj.tsk.IsFaulted) -and $dj.tsk.Result -and $dj.tsk.Result.HostName) {",
    "        $hn = ([string]$dj.tsk.Result.HostName).Split('.')[0].Trim()",
    "        if ($hn -and $hn -ne $dj.ip) { $foundMap[$dj.ip].hostname = $hn }",
    "      }",
    "    }",
    "    $devArr = @($foundMap.Values)",
    "    Send-TaskAck 'DONE' 'OK' @{ wifiScan = @{ ssid = $ssidTxt; localIp = $localIp; gatewayIp = $gatewayIp; subnet = $subnetLabel; devices = $devArr } }",
    "    exit 0",
    "  }",
    ""
  ];
}
