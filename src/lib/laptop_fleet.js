/**
 * laptop_fleet.js - Manajemen Multi-Laptop (Nama Alias, Pengaturan Fungsi Per-Laptop, Panel Per-Perangkat, & Aksi Massal)
 * Memungkinkan admin mendaftarkan puluhan laptop dengan label khusus dan tombol fungsi berbeda untuk tiap laptop
 * tanpa memengaruhi fitur lain atau batas 100 tombol Telegram.
 */

import { sendText } from "./telegram.js";

export const LAPTOP_FEATURES = [
  { key: "health", label: "📊 Cek Kondisi", short: "Kondisi" },
  { key: "files", label: "📁 Transfer File", short: "File" },
  { key: "print", label: "🖨️ Cetak (Printer)", short: "Printer" },
  { key: "wifi", label: "📡 Scan Wi-Fi", short: "Wi-Fi" },
  { key: "tunnel", label: "🌐 Mini-Tunnel Web", short: "Mini-Tunnel" },
  { key: "shield", label: "🛡️ Kunci / Buka Layar", short: "Kunci Layar" },
  { key: "power", label: "⚡ Lock / Sleep / Shutdown", short: "Daya" },
  { key: "apps", label: "📦 Install Aplikasi", short: "Aplikasi" },
  { key: "drivers", label: "🧩 Driver & Update", short: "Driver" }
];

export const DEFAULT_LAPTOP_FEATURES = {
  health: true,
  files: true,
  print: true,
  wifi: true,
  tunnel: true,
  shield: true,
  power: true,
  apps: true,
  drivers: true
};

export const LAPTOP_FEATURE_PRESETS = {
  all: {
    name: "Semua Fitur (Lengkap)",
    features: { health: true, files: true, print: true, wifi: true, tunnel: true, shield: true, power: true, apps: true, drivers: true }
  },
  tu: {
    name: "Mode TU / Kantor (File, Printer & Tunnel)",
    features: { health: true, files: true, print: true, wifi: true, tunnel: true, shield: true, power: true, apps: false, drivers: false }
  },
  lab: {
    name: "Mode Lab Komputer (Kunci, Daya & App)",
    features: { health: true, files: false, print: false, wifi: false, tunnel: false, shield: true, power: true, apps: true, drivers: true }
  }
};

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function formatAgoId(agoSec) {
  if (agoSec === null || agoSec === undefined) return "belum pernah aktif";
  if (agoSec < 60) return `${agoSec} detik lalu`;
  if (agoSec < 3600) return `${Math.floor(agoSec / 60)} menit lalu`;
  if (agoSec < 86400) return `${Math.floor(agoSec / 3600)} jam lalu`;
  return `${Math.floor(agoSec / 86400)} hari lalu`;
}

export function sanitizeLaptopAlias(raw) {
  return String(raw || "")
    .replace(/[*_`\[\]\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 42);
}

/**
 * Baca profil kustom (alias & fitur aktif) untuk 1 laptop dari D1 settings
 */
export async function getLaptopProfile(env, deviceId) {
  const def = { alias: "", features: { ...DEFAULT_LAPTOP_FEATURES } };
  if (!env?.DB || !deviceId) return def;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(`laptop_profile_${deviceId}`).first();
    if (!row?.value) return def;
    const parsed = JSON.parse(row.value);
    const mergedFeatures = { ...DEFAULT_LAPTOP_FEATURES };
    if (parsed?.features && typeof parsed.features === "object") {
      for (const f of LAPTOP_FEATURES) {
        if (typeof parsed.features[f.key] === "boolean") {
          mergedFeatures[f.key] = parsed.features[f.key];
        }
      }
    }
    return {
      alias: sanitizeLaptopAlias(parsed?.alias || ""),
      features: mergedFeatures
    };
  } catch {
    return def;
  }
}

/**
 * Simpan profil kustom (alias & fitur aktif) untuk 1 laptop ke D1 settings
 */
export async function saveLaptopProfile(env, deviceId, patch = {}) {
  const cur = await getLaptopProfile(env, deviceId);
  const nextAlias = patch.alias !== undefined ? sanitizeLaptopAlias(patch.alias) : cur.alias;
  const nextFeatures = { ...cur.features };
  if (patch.features && typeof patch.features === "object") {
    for (const f of LAPTOP_FEATURES) {
      if (typeof patch.features[f.key] === "boolean") {
        nextFeatures[f.key] = patch.features[f.key];
      }
    }
  }
  const next = { alias: nextAlias, features: nextFeatures };
  if (env?.DB && deviceId) {
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`laptop_profile_${deviceId}`, JSON.stringify(next)).run().catch(() => {});
  }
  return next;
}

export async function deleteLaptopProfile(env, deviceId) {
  if (!env?.DB || !deviceId) return;
  await env.DB.prepare("DELETE FROM settings WHERE key=?")
    .bind(`laptop_profile_${deviceId}`).run().catch(() => {});
}

export function getLaptopDisplayName(dev, profile) {
  const alias = profile?.alias ? String(profile.alias).trim() : "";
  const host = String(dev?.hostname || dev?.device_id || "Laptop");
  return alias || host;
}

/**
 * Bangun baris tombol kontrol berdasarkan fitur yang diaktifkan untuk 1 laptop
 */
export function buildLaptopActionKeyboardRows(dev, profile) {
  const devId = dev.device_id;
  const f = profile?.features || DEFAULT_LAPTOP_FEATURES;
  const kb = [];

  const row1 = [];
  if (f.health) row1.push({ text: "📊 Cek Kondisi", callback_data: `laptop_hlth_${devId}` });
  if (f.files) row1.push({ text: "📁 Transfer File", callback_data: `laptop_fm_${devId}` });
  if (row1.length > 0) kb.push(row1);

  const row2 = [];
  if (f.print) row2.push({ text: "🖨️ Cetak (Printer)", callback_data: `laptop_pr_${devId}` });
  if (f.wifi) row2.push({ text: "📡 Scan Wi-Fi", callback_data: `laptop_wf_scan_${devId}` });
  if (row2.length > 0) kb.push(row2);

  if (f.tunnel) {
    kb.push([{ text: "🌐 Mini-Tunnel (Akses Web Lokal)", callback_data: `laptop_tn_${devId}` }]);
  }

  if (f.shield) {
    kb.push([
      { text: "🛡️ Kunci Layar", callback_data: `laptop_act_shield_${devId}` },
      { text: "🔓 Buka Kunci", callback_data: `laptop_act_unlock_${devId}` }
    ]);
  }

  if (f.power) {
    kb.push([
      { text: "🔒 Lock Win", callback_data: `laptop_act_lock_${devId}` },
      { text: "💤 Sleep", callback_data: `laptop_act_sleep_${devId}` },
      { text: "⏻ Shutdown", callback_data: `laptop_confirm_shutdown_${devId}` }
    ]);
  }

  const row5 = [];
  if (f.apps) row5.push({ text: "📦 Install Aplikasi", callback_data: `laptop_apps_${devId}` });
  if (f.drivers) row5.push({ text: "🧩 Driver & Update", callback_data: `laptop_drv_${devId}` });
  if (row5.length > 0) kb.push(row5);

  return kb;
}

/**
 * Tampilkan Panel Kontrol Penuh khusus untuk 1 Laptop yang dipilih
 */
export async function sendLaptopDevicePanel(env, chatId, dev, totalDevices = 2) {
  const profile = await getLaptopProfile(env, dev.device_id);
  const displayName = getLaptopDisplayName(dev, profile);
  const badge = dev.online ? "🟢 *ONLINE*" : "🔴 *OFFLINE*";
  const shieldBadge = dev.shield_locked ? " | 🛡️ *LAYAR TERKUNCI*" : "";
  const modeBadge = dev.is_admin ? "👑 Admin (Auto-Install)" : "👤 User Biasa";
  const batText = (dev.battery_pct !== null && dev.battery_pct !== undefined)
    ? ` | 🔋 ${dev.battery_pct}%${dev.is_charging ? "⚡" : ""}`
    : "";

  const enabledCount = LAPTOP_FEATURES.filter(ft => profile.features[ft.key]).length;
  const hostLine = profile.alias ? `• 🏷️ Hostname Asli: \`${escapeMd(dev.hostname)}\`\n` : "";

  const text =
    `💻 *Panel Kontrol: ${escapeMd(displayName)}* (${badge}${shieldBadge})\n\n` +
    hostLine +
    `• 👤 User: \`${escapeMd(dev.username || "-")}\`${batText}\n` +
    `• 🔐 Mode: ${modeBadge} | 🌐 \`${escapeMd(dev.local_ip || "-")}\`\n` +
    `• ⏱️ Sinyal: ${formatAgoId(dev.agoSec)}\n` +
    `• ⚙️ Fungsi Aktif: *${enabledCount}/${LAPTOP_FEATURES.length} modul*\n` +
    (dev.last_action ? `• 📝 Aksi terakhir: ${escapeMd(dev.last_action)}\n` : "") +
    `\nPilih aksi yang ingin dijalankan pada laptop ini:`;

  const kb = buildLaptopActionKeyboardRows(dev, profile);
  kb.push([
    { text: "⚙️ Nama & Fungsi Laptop Ini", callback_data: `laptop_cfg_${dev.device_id}` },
    { text: "🔄 Refresh", callback_data: `laptop_dev_${dev.device_id}` }
  ]);
  if (totalDevices > 1) {
    kb.push([{ text: `📋 Daftar Semua Laptop (${totalDevices})`, callback_data: "menu_admin_laptop" }]);
  } else {
    kb.push([
      { text: "📥 Pasang / Update Agen", callback_data: "laptop_setup_guide" },
      { text: "💾 File .cmd", callback_data: "laptop_dl_cmd" }
    ]);
    kb.push([
      { text: "👑 Panel Admin", callback_data: "menu_admin" },
      { text: "🔙 Menu Utama", callback_data: "menu_home" }
    ]);
  }

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Tampilkan Menu Pengaturan Nama Alias & Toggle Fungsi Aktif untuk 1 Laptop
 */
export async function sendLaptopConfigMenu(env, chatId, dev, profileOverride = null) {
  const profile = profileOverride || (await getLaptopProfile(env, dev.device_id));
  const displayName = getLaptopDisplayName(dev, profile);
  const devId = dev.device_id;

  const activeLabels = LAPTOP_FEATURES
    .filter(ft => profile.features[ft.key])
    .map(ft => ft.short);

  const text =
    `⚙️ *Pengaturan Laptop:* \`${escapeMd(displayName)}\`\n` +
    (profile.alias ? `• 💻 Hostname asli: \`${escapeMd(dev.hostname)}\`\n` : "") +
    `\nAktifkan atau nonaktifkan fungsi yang tampil khusus untuk laptop ini, atau ubah nama labelnya agar mudah dikenali:\n\n` +
    `• 🏷️ *Nama Label:* \`${escapeMd(profile.alias || "(default hostname)")}\`\n` +
    `• 🧩 *Fungsi Aktif (${activeLabels.length}/${LAPTOP_FEATURES.length}):* ${activeLabels.length > 0 ? escapeMd(activeLabels.join(", ")) : "Tidak ada"}\n\n` +
    `_Ketuk tombol fitur di bawah untuk menyalakan (✅) atau mematikan (⚪):_`;

  const kb = [
    [{ text: "✏️ Ubah Nama Alias Laptop Ini", callback_data: `laptop_ren_${devId}` }]
  ];

  // Susun tombol toggle 2 per baris
  for (let i = 0; i < LAPTOP_FEATURES.length; i += 2) {
    const row = [];
    for (let j = i; j < Math.min(i + 2, LAPTOP_FEATURES.length); j++) {
      const ft = LAPTOP_FEATURES[j];
      const on = Boolean(profile.features[ft.key]);
      row.push({
        text: `${on ? "✅" : "⚪"} ${ft.short}`,
        callback_data: `laptop_ft_${ft.key}_${devId}`
      });
    }
    kb.push(row);
  }

  // Preset cepat peran laptop
  kb.push([
    { text: "🌟 Semua Fitur", callback_data: `laptop_fpst_all_${devId}` },
    { text: "🖨️ Preset TU", callback_data: `laptop_fpst_tu_${devId}` },
    { text: "🏫 Preset Lab", callback_data: `laptop_fpst_lab_${devId}` }
  ]);
  kb.push([
    { text: "💻 Buka Panel Laptop Ini", callback_data: `laptop_dev_${devId}` },
    { text: "📋 Daftar Laptop", callback_data: "menu_admin_laptop" }
  ]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Tampilkan Menu Aksi Massal untuk Seluruh Laptop yang Sedang ONLINE
 */
export async function sendLaptopBulkMenu(env, chatId, devices) {
  const onlineList = (devices || []).filter(d => d.online);
  const text =
    `⚡ *Aksi Massal Multi-Laptop*\n\n` +
    `• 💻 *Total Terdaftar:* *${devices.length} laptop*\n` +
    `• 🟢 *Sedang ONLINE:* *${onlineList.length} laptop*\n\n` +
    `Perintah massal hanya dikirim ke laptop yang sedang *ONLINE* dan memiliki fitur terkait aktif di pengaturannya.\n` +
    `Pilih perintah massal di bawah:`;

  const kb = [
    [
      { text: `🛡️ Kunci Layar Semua (${onlineList.length})`, callback_data: "laptop_bulk_shield" },
      { text: `🔓 Buka Kunci Semua (${onlineList.length})`, callback_data: "laptop_bulk_unlock" }
    ],
    [
      { text: "🔒 Lock Win Semua", callback_data: "laptop_bulk_lock" },
      { text: "💤 Sleep Semua", callback_data: "laptop_bulk_sleep" }
    ],
    [
      { text: "📊 Cek Kondisi Semua", callback_data: "laptop_bulk_health" },
      { text: "⏻ Shutdown Semua", callback_data: "laptop_bulk_shutdown_confirm" }
    ],
    [{ text: "📋 Kembali ke Daftar Laptop", callback_data: "menu_admin_laptop" }]
  ];

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}
