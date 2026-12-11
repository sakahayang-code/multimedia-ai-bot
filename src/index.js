import { telegram, sendText, sendPhoto, sendVideo, answerCallback, getTelegramFile, sendDocument } from "./lib/telegram.js";
import { WA_INDEX_BASE64, WA_PACKAGE_BASE64 } from "./wa-gateway-source.js";
import { handleClientPortalRoute, handleClientWaEvent, isClientWaPayload } from "./lib/client_portal.js";
import {
  getActiveGitHubToken,
  hasCustomGitHubToken,
  validateGitHubToken,
  maskGitHubToken,
  uploadFileToGitHub,
  deleteFileFromGitHub,
  getGitHubFile,
  listGitHubArchives,
  searchGitHubRepoFiles
} from "./lib/github.js";
import {
  MIME_TO_EXT,
  EXT_TO_MIME,
  getFileExtension,
  detectFormatFromBytes,
  normalizeFileMeta,
  buildContentDisposition
} from "./lib/file_format.js";
import {
  askGemini,
  summarizeMemory,
  getActiveGeminiKey,
  getBackupGeminiKeys,
  addBackupGeminiKey,
  clearBackupGeminiKeys,
  hasCustomGeminiKey,
  validateGeminiKey,
  diagnoseGeminiModels,
  formatFriendlyAiError,
  maskKey,
  ROLE_CONFIG
} from "./lib/gemini.js";
import {
  initManagedBotsTable,
  verifyTelegramBotToken,
  setTelegramBotWebhook,
  deleteTelegramBotWebhook,
  getManagedBots,
  getManagedBotById,
  registerManagedBot,
  updateManagedBot,
  toggleManagedBot,
  deleteManagedBot,
  relinkManagedBotWebhook,
  createChildBotEnv,
  maskBotToken
} from "./lib/bot_factory.js";
import {
  generateWidgetJs,
  handleWidgetChat,
  handleWidgetConfig,
  renderWidgetDemoPage,
  corsHeaders,
  corsJson
} from "./lib/web_widget.js";
import {
  handleLaptopPoll,
  handleLaptopAck,
  handleLaptopCallback,
  handleLaptopCommand,
  handleLaptopSearchInput,
  handleLaptopFileSearchInput,
  handleLaptopUploadMediaInput,
  handleLaptopPrintMediaInput,
  handleLaptopAliasInput,
  handleLaptopTunnelInput,
  handleLaptopFileUploadRoute,
  handleLaptopFileDownloadRoute,
  verifyLaptopToken,
  renderWindowsAgentPs1,
  renderWindowsShieldPs1,
  renderWindowsTaskRunnerPs1,
  renderWindowsInstallPs1
} from "./lib/laptop_guard.js";
import {
  handleWebFormsCallback,
  handleWebFormsAdminInput,
  handleWebFormsCommand,
  handlePublicFormPageRoute,
  handlePublicFormSubmitRoute,
  handleWebFormPortalApiRoute,
  handleWebFormFileDownloadRoute
} from "./lib/web_forms.js";
import {
  handleExpiryCallback,
  handleExpiryAdminInput,
  handleExpiryCommand,
  runExpiryRemindersCron
} from "./lib/expiry_reminders.js";
import { resolveSelfHealingApproval } from "./lib/self_healing.js";
import {
  handleNotebookCallback,
  handleNotebookAdminInput,
  handleNotebookCommand
} from "./lib/notebook_ai.js";
import {
  handleCsSaasCallback,
  handleCsSaasAdminInput,
  handleCsSaasCommand,
  handleCsSaasPageRoute,
  handleCsSaasApiRoute,
  runCsSaasCron
} from "./lib/cs_ai_saas.js";
import { handleTermuxCommand } from "./lib/termux_guide.js";
import { handleWaDailyReminderCommand, handleWaDailyReminderInput, handleWaDailyReminderCallback, runWaDailyRemindersCron } from "./lib/wa_daily_reminders.js";
import { handlePrayerReminderCommand, handlePrayerReminderInput, handlePrayerReminderCallback, runPrayerRemindersCron, classifyPrayerWaHttpStatus } from "./lib/prayer_reminders.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

export const TIMEZONE_OPTIONS = {
  "Asia/Jakarta": {
    tz: "Asia/Jakarta",
    name: "WIB (Waktu Indonesia Barat)",
    short: "WIB",
    offset: "UTC+7",
    flag: "🇮🇩",
    coverage: "Jakarta, Jawa, Sumatra, Kalbar, Kalteng"
  },
  "Asia/Makassar": {
    tz: "Asia/Makassar",
    name: "WITA (Waktu Indonesia Tengah)",
    short: "WITA",
    offset: "UTC+8",
    flag: "🇮🇩",
    coverage: "Bali, NTB, NTT, Sulawesi, Kalsel, Kaltim, Kaltara"
  },
  "Asia/Jayapura": {
    tz: "Asia/Jayapura",
    name: "WIT (Waktu Indonesia Timur)",
    short: "WIT",
    offset: "UTC+9",
    flag: "🇮🇩",
    coverage: "Papua, Maluku"
  },
  "UTC": {
    tz: "UTC",
    name: "UTC (Waktu Universal)",
    short: "UTC",
    offset: "UTC+0",
    flag: "🌐",
    coverage: "Standar Internasional"
  }
};

function today(timezone = "Asia/Jakarta") {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatUserDateTime(date = new Date(), timezone = "Asia/Jakarta") {
  try {
    return new Intl.DateTimeFormat("id-ID", {
      timeZone: timezone,
      dateStyle: "full",
      timeStyle: "medium"
    }).format(date);
  } catch {
    return date.toLocaleString("id-ID");
  }
}

function getGreeting(timezone = "Asia/Jakarta") {
  try {
    const hourStr = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "numeric",
      hour12: false
    }).format(new Date());
    const hour = parseInt(hourStr, 10);
    if (hour >= 4 && hour < 11) return "Selamat Pagi 🌅";
    if (hour >= 11 && hour < 15) return "Selamat Siang ☀️";
    if (hour >= 15 && hour < 18) return "Selamat Sore 🌇";
    return "Selamat Malam 🌙";
  } catch {
    return "Halo 👋";
  }
}

function getTimezoneFromCoords(lat, lon) {
  // Koordinat Indonesia: Lat ~ -11.5 s/d 6.5, Lon ~ 94.5 s/d 141.5
  if (lat >= -11.5 && lat <= 6.5 && lon >= 94.5 && lon <= 141.5) {
    if (lon >= 125.0) {
      return {
        tz: "Asia/Jayapura",
        label: "WIT (Waktu Indonesia Timur, UTC+9)",
        short: "WIT",
        desc: "Papua, Maluku"
      };
    }
    if (lon < 110.0) {
      return {
        tz: "Asia/Jakarta",
        label: "WIB (Waktu Indonesia Barat, UTC+7)",
        short: "WIB",
        desc: "Sumatra, Jawa Barat/Tengah, Kalbar"
      };
    }
    if (lat < -6.5 && lon <= 114.4) {
      return {
        tz: "Asia/Jakarta",
        label: "WIB (Waktu Indonesia Barat, UTC+7)",
        short: "WIB",
        desc: "Jawa Timur, Madura"
      };
    }
    if (lat >= -3.5 && lat <= 1.5 && lon <= 114.8) {
      return {
        tz: "Asia/Jakarta",
        label: "WIB (Waktu Indonesia Barat, UTC+7)",
        short: "WIB",
        desc: "Kalimantan Tengah"
      };
    }
    return {
      tz: "Asia/Makassar",
      label: "WITA (Waktu Indonesia Tengah, UTC+8)",
      short: "WITA",
      desc: "Bali, NTB, NTT, Sulawesi, Kalimantan Selatan/Timur/Utara"
    };
  }

  // Negara tetangga Asia Tenggara & Asia Timur
  if (lat >= 1.0 && lat <= 7.0 && lon >= 99.0 && lon <= 105.0) {
    return { tz: "Asia/Singapore", label: "SGT (Singapore / Malaysia, UTC+8)", short: "SGT", desc: "Malaysia / Singapore" };
  }
  if (lat >= 5.0 && lat <= 21.0 && lon >= 97.0 && lon <= 106.0) {
    return { tz: "Asia/Bangkok", label: "ICT (Indochina Time, UTC+7)", short: "ICT", desc: "Thailand, Vietnam, Kamboja" };
  }
  if (lat >= 4.0 && lat <= 22.0 && lon >= 116.0 && lon <= 127.0) {
    return { tz: "Asia/Manila", label: "PHT (Philippine Time, UTC+8)", short: "PHT", desc: "Filipina" };
  }
  if (lat >= 30.0 && lat <= 46.0 && lon >= 126.0 && lon <= 146.0) {
    return { tz: "Asia/Tokyo", label: "JST (Japan / Korea, UTC+9)", short: "JST", desc: "Jepang / Korea" };
  }

  // Estimasi umum berdasarkan bujur (Longitude offset)
  const offset = Math.round(lon / 15);
  if (offset === 7) return { tz: "Asia/Jakarta", label: "UTC+7", short: "UTC+7", desc: "Zona Bujur 105°E" };
  if (offset === 8) return { tz: "Asia/Makassar", label: "UTC+8", short: "UTC+8", desc: "Zona Bujur 120°E" };
  if (offset === 9) return { tz: "Asia/Jayapura", label: "UTC+9", short: "UTC+9", desc: "Zona Bujur 135°E" };
  if (offset === 0) return { tz: "UTC", label: "UTC (GMT+0)", short: "UTC", desc: "Greenwich Mean Time" };

  const gmtName = offset === 0 ? "UTC" : (offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${Math.abs(offset)}`);
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: gmtName }).format(new Date());
    return { tz: gmtName, label: `UTC${offset >= 0 ? "+" + offset : offset}`, short: `UTC${offset >= 0 ? "+" + offset : offset}`, desc: `Zona Bujur ${Math.round(lon)}°` };
  } catch {
    return { tz: "Asia/Jakarta", label: "WIB (Default Indonesia)", short: "WIB", desc: "Default" };
  }
}

async function getUserTimezone(env, userId) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(`user_tz_${userId}`).first();
      if (row?.value) {
        return row.value;
      }
    }
  } catch (e) {
    console.error("Gagal membaca user timezone:", e);
  }
  return "Asia/Jakarta";
}

async function setUserTimezone(env, userId, timezone) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES(?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(`user_tz_${userId}`, timezone).run();
    }
  } catch (e) {
    console.error("Gagal menyimpan user timezone:", e);
  }
}

function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(b) / Math.log(k));
  return parseFloat((b / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

function getFileIcon(fileName = "", mimeType = "") {
  const ext = fileName.split(".").pop().toLowerCase();
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz"].includes(ext)) return "📦";
  if (["pdf"].includes(ext)) return "📄";
  if (["doc", "docx", "odt", "rtf"].includes(ext)) return "📝";
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return "📊";
  if (["ppt", "pptx", "odp"].includes(ext)) return "📽️";
  if (["txt", "md", "log"].includes(ext)) return "📜";
  if (["jpg", "jpeg", "png", "webp", "gif", "svg"].includes(ext) || mimeType.startsWith("image/")) return "🖼️";
  if (["mp3", "ogg", "wav", "m4a", "flac"].includes(ext) || mimeType.startsWith("audio/")) return "🎵";
  if (["mp4", "mkv", "avi", "mov"].includes(ext) || mimeType.startsWith("video/")) return "🎬";
  if (["js", "ts", "json", "py", "html", "css", "sql", "sh", "php"].includes(ext)) return "💻";
  return "📁";
}

async function ensureArchivesTable(env) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS admin_archives (
          id TEXT PRIMARY KEY,
          file_name TEXT NOT NULL,
          file_size INTEGER NOT NULL,
          mime_type TEXT NOT NULL,
          file_id TEXT,
          file_data BLOB,
          github_url TEXT,
          notes TEXT NOT NULL DEFAULT '',
          uploaded_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `).run();
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_archives_created ON admin_archives(created_at DESC)").run();
      try {
        await env.DB.prepare("ALTER TABLE admin_archives ADD COLUMN github_url TEXT").run();
      } catch {}

      // Auto-repair arsip yang belum memiliki ekstensi format
      try {
        const rowsWithoutExt = await env.DB.prepare("SELECT id, file_name, mime_type, file_data, github_url FROM admin_archives WHERE file_name NOT LIKE '%.%' LIMIT 50").all();
        if (rowsWithoutExt.results?.length) {
          for (const row of rowsWithoutExt.results) {
            let fixedExt = "";
            let fixedMime = row.mime_type;
            if (row.file_data) {
              const detected = detectFormatFromBytes(row.file_data, row.file_name, row.mime_type);
              fixedExt = detected.ext;
              fixedMime = detected.mime;
            } else if (row.mime_type && MIME_TO_EXT[row.mime_type]) {
              fixedExt = MIME_TO_EXT[row.mime_type];
            } else {
              fixedExt = ".jpg";
              fixedMime = "image/jpeg";
            }
            if (fixedExt) {
              const newName = row.file_name + fixedExt;
              const newGhUrl = row.github_url ? (row.github_url + fixedExt) : null;
              await env.DB.prepare("UPDATE admin_archives SET file_name=?, mime_type=?, github_url=COALESCE(?, github_url) WHERE id=?")
                .bind(newName, fixedMime, newGhUrl, row.id).run();
            }
          }
        }
      } catch {}
    }
  } catch (e) {
    console.error("ensureArchivesTable error:", e);
  }
}

async function getAdminArchives(env, limit = 50, offset = 0) {
  await ensureArchivesTable(env);
  try {
    const rows = await env.DB.prepare(`
      SELECT id, file_name, file_size, mime_type, github_url, notes, uploaded_by, created_at,
             (file_data IS NOT NULL OR file_id IS NOT NULL) AS has_file
      FROM admin_archives
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `).bind(limit, offset).all();

    const countRow = await env.DB.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(file_size), 0) AS total_bytes FROM admin_archives").first();
    return {
      archives: rows.results || [],
      total: Number(countRow?.total || 0),
      totalBytes: Number(countRow?.total_bytes || 0)
    };
  } catch (e) {
    console.error("getAdminArchives error:", e);
    return { archives: [], total: 0, totalBytes: 0 };
  }
}

async function getAdminArchiveById(env, id) {
  await ensureArchivesTable(env);
  try {
    return await env.DB.prepare("SELECT * FROM admin_archives WHERE id=?").bind(id).first();
  } catch (e) {
    console.error("getAdminArchiveById error:", e);
    return null;
  }
}

async function deleteAdminArchive(env, id) {
  await ensureArchivesTable(env);
  try {
    const arc = await getAdminArchiveById(env, id);
    if (arc?.file_name) {
      try {
        await deleteFileFromGitHub(env, { fileName: arc.file_name });
      } catch (ghErr) {
        console.warn("Gagal menghapus file dari GitHub:", ghErr);
      }
    }
    const res = await env.DB.prepare("DELETE FROM admin_archives WHERE id=?").bind(id).run();
    return res.meta?.changes > 0;
  } catch (e) {
    console.error("deleteAdminArchive error:", e);
    return false;
  }
}

async function saveAdminArchive(env, { id, fileName, fileSize, mimeType, fileId, fileData, githubUrl, notes, uploadedBy }) {
  await ensureArchivesTable(env);
  const arcId = id || `arc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  await env.DB.prepare(`
    INSERT INTO admin_archives(id, file_name, file_size, mime_type, file_id, file_data, github_url, notes, uploaded_by)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    arcId,
    fileName || "dokumen",
    Number(fileSize || 0),
    mimeType || "application/octet-stream",
    fileId || null,
    fileData || null,
    githubUrl || null,
    notes || "",
    uploadedBy || "Admin"
  ).run();
  return arcId;
}

async function sendAdminArchivesMenu(env, chatId, page = 1) {
  const limit = 5;
  const offset = (page - 1) * limit;
  const { archives, total, totalBytes } = await getAdminArchives(env, limit, offset);
  const totalPages = Math.max(1, Math.ceil(total / limit));

  let text =
    `📁 *Manajemen Arsip Dokumen Admin (Khusus Admin)*\n\n` +
    `Anda dapat mengunggah & mengarsipkan dokumen/berkas dalam format apapun (ZIP, RAR, 7Z, PDF, DOCX, XLSX, TXT, kode program, gambar, dll).\n\n` +
    `• 📦 *Total Dokumen Tersimpan:* ${total} berkas (${formatBytes(totalBytes)})\n` +
    `• 📄 *Halaman:* ${page} dari ${totalPages}\n\n`;

  if (archives.length === 0) {
    text += `_Belum ada arsip dokumen yang tersimpan._\n\n` +
      `💡 *Cara Mengunggah Dokumen:*\n` +
      `1. Klik tombol **➕ Unggah Dokumen Baru** di bawah, ATAU\n` +
      `2. Kirimkan file dokumen/arsip apa saja langsung ke chat ini (bisa dengan caption/keterangan), ATAU\n` +
      `3. Unggah melalui Dashboard Web Admin.`;
  } else {
    text += `*Daftar Arsip Dokumen:*\n`;
    archives.forEach((a, i) => {
      const icon = getFileIcon(a.file_name, a.mime_type);
      const num = offset + i + 1;
      const cleanDate = (a.created_at || "").slice(0, 10);
      text += `${num}. ${icon} *${escapeHtml(a.file_name)}*\n` +
        `   └ 📦 ${formatBytes(a.file_size)} • 📅 ${cleanDate}${a.notes ? ` • _${escapeHtml(a.notes)}_` : ""}\n` +
        (a.github_url ? `   └ 🐙 [Lihat di GitHub](${a.github_url})\n` : "") +
        `   └ ID: \`${a.id}\`\n`;
    });
  }

  const inlineKeyboard = [
    [
      { text: "➕ Unggah Dokumen Baru", callback_data: "action_upload_archive" },
      { text: "🔍 Minta / Cari File", callback_data: "action_request_file" }
    ],
    [
      { text: "🐙 Folder GitHub", url: "https://github.com/sakahayang-code/multimedia-ai-bot/tree/main/archives" }
    ]
  ];

  if (archives.length > 0) {
    // Tombol unduh cepat dokumen
    const dlRow = [];
    archives.slice(0, 2).forEach((a) => {
      const icon = getFileIcon(a.file_name, a.mime_type);
      const shortName = a.file_name.length > 14 ? a.file_name.slice(0, 11) + "..." : a.file_name;
      dlRow.push({ text: `⬇️ ${icon} ${shortName}`, callback_data: `dl_arc_${a.id}` });
    });
    if (dlRow.length > 0) inlineKeyboard.push(dlRow);

    // Navigasi halaman
    const navRow = [];
    if (page > 1) {
      navRow.push({ text: "⬅️ Sebelumnya", callback_data: `menu_archives_p${page - 1}` });
    }
    if (page < totalPages) {
      navRow.push({ text: "Berikutnya ➡️", callback_data: `menu_archives_p${page + 1}` });
    }
    if (navRow.length > 0) inlineKeyboard.push(navRow);

    inlineKeyboard.push([
      { text: "🗑️ Hapus Dokumen", callback_data: "action_del_archive_list" }
    ]);
  }

  const urls = await getAdminDashboardUrls(env);
  inlineKeyboard.push([
    { text: "🖥️ Buka Dashboard Web", url: urls.baseUrl }
  ]);
  inlineKeyboard.push([
    { text: "👑 Panel Admin", callback_data: "menu_admin" },
    { text: "🔙 Menu Utama", callback_data: "menu_home" }
  ]);

  await sendText(env, chatId, text, {
    reply_markup: { inline_keyboard: inlineKeyboard }
  });
}

async function handleArchiveUploadMessage(env, chatId, userId, message) {
  let messageType = "document";
  let doc = message.document;
  if (!doc && message.photo) {
    doc = message.photo[message.photo.length - 1];
    messageType = "photo";
  } else if (!doc && message.video) {
    doc = message.video;
    messageType = "video";
  } else if (!doc && message.audio) {
    doc = message.audio;
    messageType = "audio";
  } else if (!doc && message.voice) {
    doc = message.voice;
    messageType = "voice";
  } else if (!doc && message.animation) {
    doc = message.animation;
    messageType = "video";
  }

  if (!doc) {
    await sendText(env, chatId, "❌ Berkas tidak terdeteksi. Silakan kirimkan file dokumen atau arsip.");
    return;
  }

  const rawNotes = (message.caption || "").replace(/^\/(arsip|simpan|dokumen)\s*/i, "").trim();
  const rawFileName = message.document?.file_name || doc.file_name || "";
  const rawMime = doc.mime_type || "";
  let fileSize = doc.file_size || 0;

  await sendText(env, chatId, "⏳ Sedang memproses dan menyimpan berkas ke repositori GitHub & arsip bot...");

  // Unduh bytes dari Telegram
  let fileBytes = null;
  let telegramFilePath = "";
  try {
    const file = await getTelegramFile(env, doc.file_id);
    if (file?.bytes) {
      fileBytes = file.bytes;
      telegramFilePath = file.path || "";
      if (!fileSize) fileSize = file.size || fileBytes.byteLength;
    }
  } catch (tgErr) {
    console.warn("Gagal getTelegramFile:", tgErr);
  }

  // Normalisasi metadata file agar 100% akurat sesuai format aslinya
  const normalized = normalizeFileMeta({
    fileName: rawFileName,
    mimeType: rawMime,
    bytes: fileBytes,
    telegramFilePath,
    messageType,
    caption: rawNotes
  });

  const fileName = normalized.fileName;
  const mimeType = normalized.mimeType;
  const notes = rawNotes || "";

  let githubUrl = null;
  let ghStatusLine = "";
  if (fileBytes) {
    try {
      const ghRes = await uploadFileToGitHub(env, {
        fileName,
        bytes: fileBytes,
        notes
      });
      if (ghRes.ok) {
        githubUrl = ghRes.htmlUrl;
        ghStatusLine = `• 🐙 *Tersimpan di GitHub:* [Lihat di Repositori](${githubUrl})\n`;
      } else {
        ghStatusLine = `• 🐙 *Status GitHub:* _${ghRes.error}_\n`;
      }
    } catch (ghErr) {
      console.warn("Gagal unggah ke GitHub:", ghErr);
      ghStatusLine = `• 🐙 *Status GitHub:* _${ghErr.message || "Gagal sinkronisasi GitHub"} (Atur token via /setghtoken)_\n`;
    }
  }

  const arcId = `arc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  await saveAdminArchive(env, {
    id: arcId,
    fileName,
    fileSize,
    mimeType,
    fileId: doc.file_id,
    fileData: null,
    githubUrl,
    notes,
    uploadedBy: `Admin Telegram (${userId})`
  });

  const icon = getFileIcon(fileName, mimeType);
  const userTz = await getUserTimezone(env, userId);
  const nowFormatted = formatUserDateTime(new Date(), userTz);

  const actionButtons = [];
  if (githubUrl) {
    actionButtons.push([
      { text: "🐙 Buka di Repositori GitHub", url: githubUrl }
    ]);
  }
  actionButtons.push([
    { text: "⬇️ Unduh Dokumen Ini", callback_data: `dl_arc_${arcId}` },
    { text: "🗑️ Hapus Arsip", callback_data: `del_arc_${arcId}` }
  ]);
  actionButtons.push([
    { text: "📁 Buka Menu Arsip", callback_data: "menu_archives" },
    { text: "👑 Panel Admin", callback_data: "menu_admin" }
  ]);

  await sendText(env, chatId,
    `📁 *Dokumen Berhasil Diarsipkan!*\n\n` +
    `• ${icon} *Nama File:* \`${fileName}\`\n` +
    `• 📦 *Ukuran:* ${formatBytes(fileSize)}\n` +
    `• 🏷️ *Format/Tipe:* \`${mimeType}\`\n` +
    `• 🆔 *ID Arsip:* \`${arcId}\`\n` +
    ghStatusLine +
    `• ⏰ *Waktu:* ${nowFormatted}\n` +
    `• 📝 *Catatan:* ${notes || "(Tidak ada catatan)"}\n\n` +
    `Berkas ini tersimpan dalam format aslinya di repositori GitHub bot & arsip database, dan dapat diunduh kapan saja.`,
    {
      reply_markup: {
        inline_keyboard: actionButtons
      }
    }
  );
}

async function handleDigitalProductUpload(env, chatId, userId, message) {
  let doc = message.document;
  if (!doc && message.audio) doc = message.audio;
  if (!doc && message.video) doc = message.video;
  if (!doc && message.photo) doc = message.photo[message.photo.length - 1];

  if (!doc) {
    await sendText(env, chatId, "❌ Berkas tidak terdeteksi. Silakan kirimkan file dokumen (ZIP, RAR, PDF, APK, gambar, dll).");
    return;
  }

  const rawCaption = (message.caption || "").trim();
  const cleanCaption = rawCaption.replace(/^\/(uploadproduk|tambahproduk)\s*/i, "").trim();
  
  let code = "";
  let name = "";
  let template = "";

  if (cleanCaption.includes("|")) {
    const parts = cleanCaption.split("|").map(s => s.trim());
    code = (parts[0] || "").toUpperCase();
    name = parts[1] || "";
    template = parts[2] || "";
  } else if (cleanCaption.length > 0) {
    code = cleanCaption.toUpperCase().replace(/\s+/g, "_");
    name = cleanCaption;
  }

  const rawFileName = message.document?.file_name || doc.file_name || (message.photo ? "image.jpg" : "produk.zip");
  if (!name) {
    name = rawFileName.replace(/\.[^/.]+$/, "").replace(/[_-]/g, " ");
  }
  if (!code) {
    code = name.toUpperCase().replace(/[^a-zA-Z0-9]/g, "_").slice(0, 20);
  }

  await sendText(env, chatId, `⏳ Sedang mengunduh dan menyimpan berkas *${rawFileName}* langsung ke dalam sistem bot...`);

  await ensureDigitalProductsTable(env);

  let fileBytes = null;
  try {
    const tgFile = await getTelegramFile(env, doc.file_id);
    if (tgFile?.bytes) {
      fileBytes = tgFile.bytes;
    }
  } catch (e) {
    console.warn("Gagal getTelegramFile:", e);
  }

  const fileSize = doc.file_size || (fileBytes ? fileBytes.byteLength : 0);
  const mimeType = doc.mime_type || "application/octet-stream";
  const blobData = (fileBytes && fileBytes.byteLength <= 1500000) ? fileBytes : null;

  const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";
  const internalFileUrl = `${workerOrigin}/api/products/file/${encodeURIComponent(code)}`;

  await env.DB.prepare(`
    INSERT INTO digital_products (id, product_code, product_name, file_url, file_name, mime_type, file_id, file_size, file_data, message_template, direct_send, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))
    ON CONFLICT(product_code) DO UPDATE SET
      product_name = excluded.product_name,
      file_url = excluded.file_url,
      file_name = excluded.file_name,
      mime_type = excluded.mime_type,
      file_id = excluded.file_id,
      file_size = excluded.file_size,
      file_data = excluded.file_data,
      message_template = CASE WHEN excluded.message_template != '' THEN excluded.message_template ELSE digital_products.message_template END,
      updated_at = datetime('now')
  `).bind(
    crypto.randomUUID(),
    code,
    name,
    internalFileUrl,
    rawFileName,
    mimeType,
    doc.file_id,
    fileSize,
    blobData,
    template
  ).run();

  await sendText(env, chatId,
    `🎉 *BERKAS PRODUK DIGITAL BERHASIL DISIMPAN KE BOT!* 📦\n\n` +
    `• *Kode Produk:* \`${code}\`\n` +
    `• *Nama Produk:* *${name}*\n` +
    `• *Nama Berkas:* \`${rawFileName}\`\n` +
    `• *Ukuran Berkas:* ${formatBytes(fileSize)}\n` +
    `• *Format File:* \`${mimeType}\`\n` +
    `• *Penyimpanan:* ✅ *Tersimpan Permanen di Bot*\n\n` +
    `🚀 *Pengiriman Otomatis Aktif:*\n` +
    `Begitu pelanggan checkout produk ini di Katalog WhatsApp dan pembayaran diverifikasi LUNAS, bot akan langsung mengirimkan berkas fisik dokumen ini ke chat WhatsApp pelanggan secara otomatis tanpa memerlukan link luar!`,
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: "📤 Test Kirim Berkas ke WA", callback_data: "dp_test_send_prompt" }],
          [{ text: "📋 Lihat Semua Produk", callback_data: "dp_list_all" }],
          [{ text: "🔙 Menu Produk Digital", callback_data: "menu_digital_products" }]
        ]
      }
    }
  );
}

async function handleDownloadArchiveInTelegram(env, chatId, archiveId) {
  const arc = await getAdminArchiveById(env, archiveId);
  if (!arc) {
    await sendText(env, chatId, "❌ Dokumen arsip tidak ditemukan atau telah dihapus.");
    return;
  }

  let fileName = arc.file_name;
  let mimeType = arc.mime_type || "application/octet-stream";
  if (!getFileExtension(fileName)) {
    const norm = normalizeFileMeta({ fileName, mimeType });
    fileName = norm.fileName;
    mimeType = norm.mimeType;
  }

  await sendText(env, chatId, `⏳ Mengirim berkas: *${escapeHtml(fileName)}*...`);

  // 1. Coba kirim via file_id jika ada
  if (arc.file_id) {
    try {
      await sendDocument(env, chatId, arc.file_id, `📁 Arsip: ${fileName}`);
      return;
    } catch (e) {
      console.warn("Gagal kirim via file_id langsung, unduh bytes dari Telegram:", e);
      try {
        const tgFile = await getTelegramFile(env, arc.file_id);
        if (tgFile?.bytes) {
          const norm = normalizeFileMeta({
            fileName,
            mimeType,
            bytes: tgFile.bytes,
            telegramFilePath: tgFile.path
          });
          fileName = norm.fileName;
          mimeType = norm.mimeType;
          await sendDocument(env, chatId, {
            bytes: tgFile.bytes,
            filename: fileName,
            mimeType
          }, `📁 Arsip: ${fileName}`);
          return;
        }
      } catch (tgErr) {
        console.warn("Gagal unduh bytes dari Telegram:", tgErr);
      }
    }
  }

  // 2. Jika file diupload lewat Web Dashboard dan ada file_data BLOB
  if (arc.file_data) {
    try {
      const norm = normalizeFileMeta({ fileName, mimeType, bytes: arc.file_data });
      fileName = norm.fileName;
      mimeType = norm.mimeType;
      await sendDocument(env, chatId, {
        bytes: arc.file_data,
        filename: fileName,
        mimeType
      }, `📁 Arsip: ${fileName}`);
      return;
    } catch (e) {
      console.error("Gagal kirim via bytes:", e);
    }
  }

  // 3. Jika tersimpan di GitHub, ambil raw file dari GitHub
  if (arc.github_url) {
    try {
      const token = await getActiveGitHubToken(env);
      const safeName = arc.file_name.replace(/[/\\:*?"<>|\0]/g, "_").trim();
      const path = `archives/${encodeURIComponent(safeName)}`;
      let rawRes = await fetch(`https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/${path}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (!rawRes.ok) {
        const legacyPath = `archives/${encodeURIComponent(arc.file_name.replace(/[^a-zA-Z0-9._-]/g, "_"))}`;
        rawRes = await fetch(`https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/${legacyPath}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
      }
      if (rawRes.ok) {
        const ghBuf = await rawRes.arrayBuffer();
        const norm = normalizeFileMeta({ fileName, mimeType, bytes: ghBuf });
        fileName = norm.fileName;
        mimeType = norm.mimeType;
        await sendDocument(env, chatId, {
          bytes: ghBuf,
          filename: fileName,
          mimeType
        }, `📁 Arsip: ${fileName}`);
        return;
      }
    } catch (ghErr) {
      console.warn("Gagal fetch raw dari GitHub:", ghErr);
    }

    await sendText(env, chatId,
      `📁 *Dokumen Tersimpan di GitHub:*\n\n` +
      `• Nama: \`${escapeHtml(fileName)}\`\n` +
      `• Repositori: [Buka Dokumen di GitHub](${arc.github_url})`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🐙 Buka di Repositori GitHub", url: arc.github_url }]
          ]
        }
      }
    );
    return;
  }

  await sendText(env, chatId, "❌ Berkas fisik dokumen tidak ditemukan.");
}

async function handleDeleteArchive(env, chatId, archiveId, queryId) {
  const arc = await getAdminArchiveById(env, archiveId);
  if (!arc) {
    if (queryId) await answerCallback(env, queryId, "Dokumen tidak ditemukan.");
    await sendText(env, chatId, "❌ Dokumen tidak ditemukan.");
    return;
  }
  await deleteAdminArchive(env, archiveId);
  if (queryId) await answerCallback(env, queryId, "Arsip berhasil dihapus!");
  await sendText(env, chatId, `🗑️ Dokumen *${escapeHtml(arc.file_name)}* berhasil dihapus dari arsip admin.`);
  await sendAdminArchivesMenu(env, chatId, 1);
}

function matchCandidateScore(candidateName, query) {
  const c = String(candidateName || "").toLowerCase();
  const q = String(query || "").toLowerCase().trim();
  if (!c || !q) return 0;
  if (c === q) return 100;
  const noExtC = c.replace(/\.[a-z0-9]+$/i, "");
  const noExtQ = q.replace(/\.[a-z0-9]+$/i, "");
  if (noExtC === noExtQ) return 95;
  const normC = noExtC.replace(/[-_.]/g, " ");
  const normQ = noExtQ.replace(/[-_.]/g, " ");
  if (normC === normQ) return 90;
  if (normC.includes(normQ)) return 75;
  const alphaC = normC.replace(/[^a-z0-9]/g, "");
  const alphaQ = normQ.replace(/[^a-z0-9]/g, "");
  if (alphaC && alphaQ && alphaC.includes(alphaQ)) return 60;
  return 0;
}

async function sendFileDirectlyToAdmin(env, chatId, target) {
  const fileName = target.file_name || target.name || "dokumen";
  let mimeType = target.mime_type || "";
  let fileSize = target.file_size || target.size || 0;
  let githubUrl = target.github_url || target.htmlUrl || null;
  const notes = target.notes || "";

  const getButtons = () => {
    const btns = [];
    if (githubUrl) {
      btns.push([{ text: "🐙 Buka di Repositori GitHub", url: githubUrl }]);
    }
    btns.push([
      { text: "🔍 Minta File Lain", callback_data: "action_request_file" },
      { text: "📁 Menu Arsip", callback_data: "menu_archives" }
    ]);
    return btns;
  };

  await sendText(env, chatId, `⏳ Menyiapkan dan mengirimkan berkas: *${escapeHtml(fileName)}*...`);

  let fileBytes = null;

  // 1. Jika dari D1 dan ada file_id Telegram
  if (target.file_id) {
    try {
      await sendDocument(env, chatId, target.file_id, `📁 Berkas: ${fileName}${notes ? ` (${notes})` : ""}`, {
        reply_markup: { inline_keyboard: getButtons() }
      });
      return;
    } catch (tgErr) {
      console.warn("Gagal sendDocument via file_id, coba unduh bytes:", tgErr);
      try {
        const tgFile = await getTelegramFile(env, target.file_id);
        if (tgFile?.bytes) fileBytes = tgFile.bytes;
      } catch {}
    }
  }

  // 2. Jika dari D1 dan ada file_data BLOB
  if (!fileBytes && target.file_data) {
    fileBytes = target.file_data;
  }

  // 3. Jika berkas ada di GitHub (baik folder archives maupun repo utama)
  if (!fileBytes) {
    const ghPath = target.path || (target.file_name ? `archives/${target.file_name}` : null);
    if (ghPath) {
      try {
        const ghFile = await getGitHubFile(env, ghPath);
        if (ghFile?.bytes) {
          fileBytes = ghFile.bytes;
          if (!fileSize) fileSize = ghFile.size;
          if (!githubUrl) githubUrl = ghFile.htmlUrl;
        }
      } catch (ghErr) {
        console.warn("Gagal getGitHubFile:", ghErr);
      }
    }
  }

  // 4. Jika masih belum ada bytes dan ada github_url
  if (!fileBytes && githubUrl) {
    try {
      const token = await getActiveGitHubToken(env);
      const safeName = fileName.replace(/[/\\:*?"<>|\0]/g, "_").trim();
      const path = `archives/${encodeURIComponent(safeName)}`;
      let rawRes = await fetch(`https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/${path}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (rawRes.ok) fileBytes = await rawRes.arrayBuffer();
    } catch {}
  }

  // Jika bytes berhasil diperoleh, normalisasi dan kirim sebagai dokumen utuh
  if (fileBytes) {
    const norm = normalizeFileMeta({
      fileName,
      mimeType,
      bytes: fileBytes,
      caption: notes
    });

    await sendDocument(env, chatId, {
      bytes: fileBytes,
      filename: norm.fileName,
      mimeType: norm.mimeType
    }, `📁 Berkas: ${norm.fileName}${notes ? ` (${notes})` : ""}`, {
      reply_markup: { inline_keyboard: getButtons() }
    });
    return;
  }

  // Jika berkas fisik tidak dapat diambil tapi link GitHub ada
  if (githubUrl) {
    await sendText(env, chatId,
      `📁 *Berkas Ditemukan di Repositori GitHub:*\n\n` +
      `• Nama: \`${escapeHtml(fileName)}\`\n` +
      `• Tautan: [Buka Berkas di GitHub](${githubUrl})`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🐙 Buka di Repositori GitHub", url: githubUrl }],
            [{ text: "📁 Menu Arsip", callback_data: "menu_archives" }]
          ]
        }
      }
    );
    return;
  }

  await sendText(env, chatId, `❌ Maaf, berkas "*${escapeHtml(fileName)}*" tidak dapat diambil konten fisiknya.`);
}

async function handleAdminFileRequest(env, chatId, userId, query) {
  const q = String(query || "").trim();
  if (!q) {
    await sendText(env, chatId,
      "🔍 *Minta File Apapun (Khusus Admin)*\n\n" +
      "Silakan sebutkan nama berkas, kata kunci, atau path file yang Anda inginkan.\n\n" +
      "• Contoh: `/minta Logo Multimediatama`\n" +
      "• Contoh: `/minta Logo_Multimediatama.jpg`\n" +
      "• Contoh: `/minta package.json`\n" +
      "• Contoh: `/minta src/index.js`\n" +
      "• Contoh pesan biasa: `minta file Logo Multimediatama`\n\n" +
      "Bot akan mencari di Arsip Dokumen maupun Repositori GitHub dan langsung mengirimkannya ke chat ini."
    );
    return;
  }

  await sendText(env, chatId, `🔍 Mencari berkas "*${escapeHtml(q)}*" di arsip dokumen & repositori GitHub...`);

  // 1. Cari di database D1 admin_archives
  let d1Matches = [];
  try {
    const likeQ = `%${q}%`;
    const rows = await env.DB.prepare(`
      SELECT id, file_name, file_size, mime_type, file_id, (file_data IS NOT NULL) AS has_file, github_url, notes, created_at
      FROM admin_archives
      WHERE id = ? OR file_name LIKE ? OR notes LIKE ?
      LIMIT 15
    `).bind(q, likeQ, likeQ).all();
    if (rows?.results) d1Matches = rows.results;
  } catch (e) {
    console.error("Search D1 archives error:", e);
  }

  // 2. Cari di Repositori GitHub
  let ghMatches = [];
  try {
    ghMatches = await searchGitHubRepoFiles(env, q);
  } catch (e) {
    console.error("Search GitHub error:", e);
  }

  // 3. Gabungkan dan beri skor kecocokan
  const scoredCandidates = [];
  const seenPaths = new Set();

  for (const item of d1Matches) {
    const score = Math.max(matchCandidateScore(item.file_name, q), matchCandidateScore(item.notes, q));
    const pathKey = `d1_${item.id}`;
    if (!seenPaths.has(pathKey)) {
      seenPaths.add(pathKey);
      scoredCandidates.push({ source: "d1", score: Math.max(score, 50), ...item });
    }
  }

  for (const item of ghMatches) {
    const score = Math.max(matchCandidateScore(item.name, q), matchCandidateScore(item.path, q));
    const pathKey = `gh_${item.path}`;
    const isDup = scoredCandidates.some(c => (c.file_name || c.name || "").toLowerCase() === item.name.toLowerCase());
    if (!seenPaths.has(pathKey) && !isDup) {
      seenPaths.add(pathKey);
      scoredCandidates.push({ source: "github", score: Math.max(score, 50), ...item });
    }
  }

  // Urutkan berdasarkan skor kecocokan tertinggi
  scoredCandidates.sort((a, b) => b.score - a.score);

  // JIKA TIDAK DITEMUKAN:
  if (scoredCandidates.length === 0) {
    await sendText(env, chatId,
      `❌ Berkas dengan kata kunci "*${escapeHtml(q)}*" tidak ditemukan di Arsip Dokumen maupun Repositori GitHub.\n\n` +
      `💡 *Tips:*\n` +
      `• Pastikan ejaan nama berkas sesuai.\n` +
      `• Ketik /arsip untuk melihat seluruh daftar dokumen yang tersimpan.\n` +
      `• Anda juga bisa mengunggah berkas baru langsung ke chat ini.`
    );
    return;
  }

  // JIKA TEPAT 1 BERKAS ATAU SKOR TERTINGGI SANGAT SPESIFIK (>= 90): Langsung kirimkan berkas fisiknya!
  if (scoredCandidates.length === 1 || (scoredCandidates[0].score >= 90 && scoredCandidates.length <= 2)) {
    const target = scoredCandidates[0];
    await sendFileDirectlyToAdmin(env, chatId, target);
    return;
  }

  // JIKA LEBIH DARI 1 BERKAS DITEMUKAN: Tampilkan daftar pilihan dengan tombol unduh langsung!
  let replyText = `🔍 *Ditemukan ${scoredCandidates.length} berkas yang cocok dengan:* "${escapeHtml(q)}"\n\n` +
    `Silakan pilih berkas yang ingin langsung dikirimkan:\n\n`;

  const keyboard = [];
  scoredCandidates.slice(0, 8).forEach((item, idx) => {
    const name = item.file_name || item.name;
    const size = item.file_size || item.size || 0;
    const mime = item.mime_type || "";
    const icon = getFileIcon(name, mime);
    replyText += `${idx + 1}. ${icon} *${escapeHtml(name)}* (${formatBytes(size)})\n` +
      (item.notes ? `   └ _${escapeHtml(item.notes)}_\n` : "");

    const callbackData = item.source === "d1"
      ? `req_d1_${item.id}`
      : `req_gh_${encodeURIComponent(item.path).slice(0, 50)}`;

    const shortBtnName = name.length > 20 ? name.slice(0, 18) + ".." : name;
    keyboard.push([
      { text: `⬇️ ${idx + 1}. ${shortBtnName}`, callback_data: callbackData }
    ]);
  });

  keyboard.push([
    { text: "🔍 Cari Kata Kunci Lain", callback_data: "action_request_file" },
    { text: "📁 Menu Arsip", callback_data: "menu_archives" }
  ]);

  await sendText(env, chatId, replyText, {
    reply_markup: { inline_keyboard: keyboard }
  });
}

async function findArchiveDocument(env, q) {
  if (!q || !String(q).trim()) return null;
  const cleanQ = String(q).trim();
  let d1Matches = [];
  try {
    const likeQ = `%${cleanQ}%`;
    const rows = await env.DB.prepare(`
      SELECT id, file_name, file_size, mime_type, file_id, (file_data IS NOT NULL) AS has_file, github_url, notes, created_at
      FROM admin_archives
      WHERE id = ? OR file_name LIKE ? OR notes LIKE ?
      LIMIT 15
    `).bind(cleanQ, likeQ, likeQ).all();
    if (rows?.results) d1Matches = rows.results;
  } catch (e) {
    console.error("Search D1 archives error:", e);
  }

  let ghMatches = [];
  try {
    ghMatches = await searchGitHubRepoFiles(env, cleanQ);
  } catch (e) {
    console.error("Search GitHub error:", e);
  }

  const scoredCandidates = [];
  const seenPaths = new Set();

  for (const item of d1Matches) {
    const score = Math.max(matchCandidateScore(item.file_name, cleanQ), matchCandidateScore(item.notes, cleanQ));
    const pathKey = `d1_${item.id}`;
    if (!seenPaths.has(pathKey)) {
      seenPaths.add(pathKey);
      scoredCandidates.push({ source: "d1", score: Math.max(score, 50), ...item });
    }
  }

  for (const item of ghMatches) {
    const score = Math.max(matchCandidateScore(item.name, cleanQ), matchCandidateScore(item.path, cleanQ));
    const pathKey = `gh_${item.path}`;
    const isDup = scoredCandidates.some(c => (c.file_name || c.name || "").toLowerCase() === item.name.toLowerCase());
    if (!seenPaths.has(pathKey) && !isDup) {
      seenPaths.add(pathKey);
      scoredCandidates.push({ source: "github", score: Math.max(score, 50), ...item });
    }
  }

  scoredCandidates.sort((a, b) => b.score - a.score);
  return scoredCandidates.length > 0 ? scoredCandidates[0] : null;
}

async function sendTimezoneMenu(env, chatId, userId) {
  const userTz = await getUserTimezone(env, userId);
  const tzMeta = TIMEZONE_OPTIONS[userTz] || { name: userTz, short: userTz, flag: "🌐", coverage: "" };
  const nowFormatted = formatUserDateTime(new Date(), userTz);

  const text =
    `🕒 *Pengaturan Zona Waktu Pengguna*\n\n` +
    `Bot otomatis menyesuaikan waktu percakapan AI, sapaan bot, dan batas reset kuota harian sesuai lokasi Anda.\n\n` +
    `• 📍 **Zona Waktu Aktif:** ${tzMeta.flag} *${tzMeta.name}* (${userTz})\n` +
    `• ⏰ **Waktu Lokal Anda:** *${nowFormatted}*\n` +
    `• 🔄 **Reset Kuota Harian:** Pukul 00:00 ${tzMeta.short}\n\n` +
    `Silakan pilih zona waktu Anda di bawah ini, atau gunakan tombol **Deteksi Lokasi GPS** untuk mencocokkan otomatis dari posisi Anda saat ini:`;

  const inlineKeyboard = [
    [
      { text: (userTz === "Asia/Jakarta" ? "✅ " : "") + "🇮🇩 WIB (Jakarta/Jawa/Sumatra - UTC+7)", callback_data: "set_tz_Asia/Jakarta" }
    ],
    [
      { text: (userTz === "Asia/Makassar" ? "✅ " : "") + "🇮🇩 WITA (Bali/Sulawesi/NT - UTC+8)", callback_data: "set_tz_Asia/Makassar" }
    ],
    [
      { text: (userTz === "Asia/Jayapura" ? "✅ " : "") + "🇮🇩 WIT (Papua/Maluku - UTC+9)", callback_data: "set_tz_Asia/Jayapura" }
    ],
    [
      { text: (userTz === "UTC" ? "✅ " : "") + "🌐 UTC (Internasional - UTC+0)", callback_data: "set_tz_UTC" }
    ],
    [
      { text: "📍 Deteksi Lokasi Otomatis (GPS)", callback_data: "req_tz_gps" }
    ],
    [
      { text: "⚙️ Pengaturan", callback_data: "menu_settings" },
      { text: "🔙 Menu Utama", callback_data: "menu_home" }
    ]
  ];

  await sendText(env, chatId, text, {
    reply_markup: { inline_keyboard: inlineKeyboard }
  });
}
function isAdmin(env, id) {
  if (!id || !env.ADMIN_TELEGRAM_IDS) return false;
  const adminIds = env.ADMIN_TELEGRAM_IDS.split(",")
    .map(x => x.trim())
    .filter(Boolean);
  return adminIds.includes(String(id).trim());
}

async function isUserAdmin(env, id) {
  if (!id) return false;
  if (isAdmin(env, id)) return true;
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='admin_telegram_ids'").first();
      if (row?.value) {
        const dbAdminIds = String(row.value).split(",").map(x => x.trim()).filter(Boolean);
        if (dbAdminIds.includes(String(id).trim())) return true;
      }
    }
  } catch {}
  return false;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}

async function getActiveAdminPassword(env) {
  try {
    if (env.DB) {
      const custom = await env.DB.prepare("SELECT value FROM settings WHERE key='admin_password'").first();
      if (custom?.value && String(custom.value).trim()) return String(custom.value).trim();
    }
  } catch {}
  return String(env.ADMIN_PASSWORD || "").trim();
}

async function hasCustomAdminPassword(env) {
  try {
    if (env.DB) {
      const custom = await env.DB.prepare("SELECT value FROM settings WHERE key='admin_password'").first();
      return Boolean(custom?.value && String(custom.value).trim());
    }
  } catch {}
  return false;
}

async function getAdminDashboardUrls(env) {
  const baseUrl = (env.ADMIN_DASHBOARD_URL || "https://multimedia-ai-bot.info-sakahayang.workers.dev/admin").trim();
  const pass = await getActiveAdminPassword(env);
  let oneClickUrl = baseUrl;
  try {
    const rawToken = btoa(unescape(encodeURIComponent("Multimediatama Ai Bot:" + pass)));
    oneClickUrl = `${baseUrl}?auth=${encodeURIComponent("Basic " + rawToken)}`;
  } catch {
    try {
      const rawToken = btoa("Multimediatama Ai Bot:" + pass);
      oneClickUrl = `${baseUrl}?auth=${encodeURIComponent("Basic " + rawToken)}`;
    } catch {}
  }
  return { baseUrl, oneClickUrl, pass };
}

function checkPassMatch(candidate, expected, env) {
  if (!candidate) return false;
  const c = String(candidate).trim();
  if (expected && (c === expected || candidate === expected)) return true;
  if (env && env.ADMIN_PASSWORD && (c === String(env.ADMIN_PASSWORD).trim() || candidate === env.ADMIN_PASSWORD)) return true;
  return false;
}

async function adminAuthorized(request, env, url) {
  const expectedRaw = await getActiveAdminPassword(env);
  const expected = expectedRaw ? String(expectedRaw).trim() : "";
  if (!expected) return false;

  let h = (request.headers.get("authorization") || "").trim();
  if (!h && url) {
    const qAuth = url.searchParams?.get("auth") || url.searchParams?.get("token");
    if (qAuth) {
      h = qAuth.trim();
    } else {
      const qPwd = url.searchParams?.get("pwd") || url.searchParams?.get("password") || url.searchParams?.get("pass");
      if (qPwd && checkPassMatch(qPwd, expected, env)) {
        return true;
      }
    }
  }

  if (!h) return false;

  // Normalize Bearer or raw base64 token if provided
  if (h.startsWith("Bearer ")) {
    h = "Basic " + h.slice(7).trim();
  } else if (!h.startsWith("Basic ") && h.length >= 8 && !h.includes(":")) {
    h = "Basic " + h;
  }

  if (h.startsWith("Basic ")) {
    try {
      const rawB64 = h.slice(6).trim();
      let decoded = "";
      try {
        decoded = decodeURIComponent(escape(atob(rawB64)));
      } catch {
        decoded = atob(rawB64);
      }
      const colonIdx = decoded.indexOf(":");
      const password = colonIdx !== -1 ? decoded.slice(colonIdx + 1) : decoded;
      return checkPassMatch(password, expected, env);
    } catch {
      return false;
    }
  }

  // Direct password match in authorization header or fallback
  return checkPassMatch(h, expected, env);
}

// --- WHATSAPP GATEWAY (BAILEYS) HELPERS ---
async function getWaGatewayConfig(env) {
  let url = env.WA_GATEWAY_URL || "";
  let secret = String(env.WA_GATEWAY_SECRET || "").trim();
  try {
    if (env.DB) {
      const uRow = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_gateway_url'").first();
      if (uRow?.value) url = uRow.value.trim();
      const sRow = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_gateway_secret'").first();
      if (sRow?.value) secret = sRow.value.trim();
    }
  } catch {}
  return { url: url.replace(/\/+$/, ""), secret };
}

async function setWaGatewayConfig(env, url, secret) {
  if (url !== undefined) {
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('wa_gateway_url', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(String(url || "").trim().replace(/\/+$/, "")).run();
  }
  if (secret !== undefined) {
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('wa_gateway_secret', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(String(secret || "").trim()).run();
  }
}

async function getWaGatewayStatus(env) {
  const { url, secret } = await getWaGatewayConfig(env);
  if (!url) {
    return { ok: false, configured: false, error: "URL Gateway belum diatur." };
  }
  try {
    const res = await fetch(`${url}/status`, {
      headers: { "x-gateway-secret": secret },
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) {
      return { ok: false, configured: true, error: `Gateway HTTP ${res.status}` };
    }
    const data = await res.json();
    // Normalisasi lintas versi Gateway: dukung sessions[], health[] dan format legacy.
    const rawSessions = Array.isArray(data.sessions) ? data.sessions : (Array.isArray(data.health) ? data.health : []);
    const activeIds = Array.isArray(data.activeSessions) ? data.activeSessions.map(String) : [];
    const sessions = rawSessions.map((s, index) => {
      const id = String(s?.id || activeIds[index] || (index === 0 ? "default" : `bot${index + 1}`));
      const connected = typeof s?.connected === "boolean" ? s.connected
        : typeof s?.isConnected === "boolean" ? s.isConnected
        : String(s?.status || "").toLowerCase() === "connected";
      return { ...s, id, connected, status: s?.status || (connected ? "connected" : "disconnected") };
    });
    // Gateway lama hanya melaporkan sesi default di level teratas.
    if (sessions.length === 0 && (data.connected === true || data.status === "connected")) {
      sessions.push({ id: "default", name: data.name || "Bot Utama", connected: true, status: "connected", user: data.user || null });
    }
    const adminSessions = sessions.filter(s => !String(s.id || "").startsWith("cs_"));
    const adminConnected = adminSessions.some(s => s.connected === true);
    return { ...data, ok: true, configured: true, sessions, connected: adminConnected || (adminSessions.length === 0 && data.connected === true) };
  } catch (e) {
    return { ok: false, configured: true, error: "Tidak dapat menjangkau server gateway: " + e.message };
  }
}

async function recordLastAdminChatId(env, chatId) {
  try {
    if (!env.DB || !chatId) return;
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('last_admin_chat_id', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(String(chatId).trim()).run();
  } catch {}
}

async function broadcastToAdmins(env, text, extra = {}) {
  const adminIds = (env.ADMIN_TELEGRAM_IDS || "").split(",").map(x => x.trim()).filter(Boolean);
  try {
    const dbAdmins = await env.DB.prepare("SELECT value FROM settings WHERE key='admin_telegram_ids'").first();
    if (dbAdmins?.value) {
      for (const id of String(dbAdmins.value).split(",").map(x => x.trim()).filter(Boolean)) {
        if (!adminIds.includes(id)) adminIds.push(id);
      }
    }
  } catch {}

  try {
    const extraAdmins = await env.DB.prepare("SELECT value FROM settings WHERE key IN ('last_admin_chat_id', 'admin_chat_id')").all();
    if (extraAdmins?.results) {
      for (const row of extraAdmins.results) {
        const val = String(row.value || "").trim();
        if (val && !adminIds.includes(val)) {
          adminIds.push(val);
        }
      }
    }
  } catch {}

  if (Array.isArray(extra.extraChatIds)) {
    for (const cid of extra.extraChatIds) {
      const val = String(cid || "").trim();
      if (val && !adminIds.includes(val)) adminIds.push(val);
    }
  }

  // Fallback: Jika belum ada admin yang tercatat di variabel/settings, kirim ke Telegram user utama terbaru
  if (adminIds.length === 0) {
    try {
      const latestUser = await env.DB.prepare(
        "SELECT telegram_id FROM users WHERE telegram_id NOT LIKE '%:%' ORDER BY last_seen DESC LIMIT 1"
      ).first();
      if (latestUser?.telegram_id) {
        adminIds.push(String(latestUser.telegram_id).trim());
      }
    } catch {}
  }

  const sendExtra = { ...extra };
  delete sendExtra.extraChatIds;
  // Pastikan notifikasi Telegram default SELALU menyala (bunyi/getar/popup), kecuali eksplisit diset true
  if (sendExtra.disable_notification === undefined) {
    sendExtra.disable_notification = false;
  }

  const deliveredMessages = [];
  const errors = [];
  for (const aId of adminIds) {
    try {
      const res = await sendText(env, aId, text, sendExtra);
      deliveredMessages.push({ chatId: aId, messageId: res?.message_id || null });
    } catch (e) {
      errors.push(`${aId}: ${e?.message || "send failed"}`);
      console.error(`Failed to broadcast to admin ${aId}:`, e);
    }
  }
  return { sentCount: deliveredMessages.length, targets: adminIds, deliveredMessages, errors };
}

// Helper pengiriman pesan proaktif ke WhatsApp
async function sendWaText(env, toPhone, text, { detailed = false } = {}) {
  try {
    const waConfig = await getWaGatewayConfig(env);
    if (!waConfig || !waConfig.url) {
      return detailed ? { status: "retryable", message: "Konfigurasi WhatsApp Gateway belum tersedia." } : false;
    }
    let clean = String(toPhone || "").replace(/\D/g, "");
    if (clean.startsWith("0")) clean = "62" + clean.slice(1);
    const res = await fetch(`${waConfig.url.replace(/\/+$/, "")}/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-gateway-secret": waConfig.secret || "multimedia-wa-secret-2026"
      },
      body: JSON.stringify({ to: clean, text: String(text), ...(detailed ? { noRetry: true } : {}) }),
      signal: AbortSignal.timeout(18000)
    });
    if (res.ok) {
      if (!detailed) return true;
      let payload = null;
      try { payload = await res.json(); } catch {}
      return {
        status: "sent",
        messageId: payload?.messageId || null,
        session: payload?.session || null,
        to: payload?.to || null
      };
    }
    const message = `WhatsApp Gateway HTTP ${res.status}`;
    return detailed ? { status: classifyPrayerWaHttpStatus(res.status), message } : false;
  } catch (e) {
    console.error("Gagal mengirim pesan WA:", e);
    // Network/timeout errors are ambiguous: gateway may have accepted the message.
    return detailed ? { status: "unknown", message: String(e?.message || e) } : false;
  }
}

// Normalisasi URL unduhan (Google Drive share link, Dropbox link, dll) menjadi direct download URL
function normalizeDownloadUrl(url) {
  if (!url) return "";
  let cleanUrl = String(url).trim();
  
  // Google Drive: https://drive.google.com/file/d/FILE_ID/view... -> direct uc download link
  const gdriveRegex = /drive\.google\.com\/(?:file\/d\/|open\?id=)([a-zA-Z0-9_-]+)/;
  const gdriveMatch = cleanUrl.match(gdriveRegex);
  if (gdriveMatch && gdriveMatch[1]) {
    return `https://drive.google.com/uc?export=download&id=${gdriveMatch[1]}`;
  }

  // Dropbox: ?dl=0 -> ?dl=1
  if (cleanUrl.includes("dropbox.com") && cleanUrl.includes("dl=0")) {
    return cleanUrl.replace("dl=0", "dl=1");
  }

  return cleanUrl;
}

// Helper pengiriman berkas dokumen fisik secara proaktif ke WhatsApp pelanggan
async function sendWaFile(env, toPhone, { url, base64, fileName, mimeType, caption }) {
  try {
    const waConfig = await getWaGatewayConfig(env);
    if (!waConfig || !waConfig.url) return false;
    let clean = String(toPhone || "").replace(/\D/g, "");
    if (clean.startsWith("0")) clean = "62" + clean.slice(1);
    const directUrl = url ? normalizeDownloadUrl(url) : undefined;
    const res = await fetch(`${waConfig.url.replace(/\/+$/, "")}/send-file`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-gateway-secret": waConfig.secret || "multimedia-wa-secret-2026"
      },
      body: JSON.stringify({
        to: clean,
        url: directUrl,
        base64,
        fileName: fileName || "dokumen",
        mimeType: mimeType || "application/octet-stream",
        caption: caption || ""
      }),
      signal: AbortSignal.timeout(30000)
    });
    return res.ok;
  } catch (e) {
    console.error("Gagal mengirim berkas ke WhatsApp:", e);
    return false;
  }
}

// Inisialisasi tabel produk digital & pengiriman otomatis
async function ensureDigitalProductsTable(env) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS digital_products (
          id TEXT PRIMARY KEY,
          product_code TEXT UNIQUE NOT NULL,
          product_name TEXT NOT NULL,
          file_url TEXT,
          file_name TEXT,
          mime_type TEXT,
          file_id TEXT,
          file_size INTEGER DEFAULT 0,
          file_data BLOB,
          direct_send INTEGER DEFAULT 1,
          message_template TEXT,
          price INTEGER DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `).run();
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_dp_code ON digital_products(product_code)").run().catch(() => {});
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_dp_name ON digital_products(product_name)").run().catch(() => {});
      try { await env.DB.prepare("ALTER TABLE digital_products ADD COLUMN file_id TEXT").run(); } catch {}
      try { await env.DB.prepare("ALTER TABLE digital_products ADD COLUMN file_size INTEGER DEFAULT 0").run(); } catch {}
      try { await env.DB.prepare("ALTER TABLE digital_products ADD COLUMN file_data BLOB").run(); } catch {}

      // Seed produk digital bawaan dari apps.multimediatama.com jika belum ada
      const defaultProducts = [
        {
          code: "SI-PERSURATAN",
          name: "SI-PERSURATAN — Source Code E-Office Pro & Arsip Digital Berbasis Web",
          fileName: "SI-PERSURATAN_E-Office_Pro_SourceCode.zip",
          price: 400000,
          template: "Selamat atas pembelian source code SI-PERSURATAN (E-Office Pro)! Silakan ekstrak file ZIP dan ikuti panduan konfigurasi database di file README.md."
        },
        {
          code: "AC-SERVICE-PRO",
          name: "AC Service Pro — Sistem Servis & Manajemen Teknisi Lapangan",
          fileName: "AC_Service_Pro_SourceCode.zip",
          price: 0,
          template: "Selamat atas pembelian source code AC Service Pro! Silakan ekstrak file ZIP dan ikuti panduan instalasi di file README.md."
        },
        {
          code: "SIMLAUNDRY",
          name: "SimLaundry — Sistem Kasir POS & Manajemen Laundry Multi-Cabang Enterprise",
          fileName: "SimLaundry_Enterprise_SourceCode.zip",
          price: 0,
          template: "Selamat atas pembelian source code SimLaundry Enterprise! Silakan ekstrak file ZIP dan ikuti panduan konfigurasi di file README.md."
        }
      ];

      for (const dp of defaultProducts) {
        await env.DB.prepare(`
          INSERT INTO digital_products (id, product_code, product_name, file_name, mime_type, direct_send, message_template, price, updated_at)
          VALUES (?, ?, ?, ?, 'application/zip', 1, ?, ?, datetime('now'))
          ON CONFLICT(product_code) DO UPDATE SET
            price = CASE WHEN excluded.price > 0 THEN excluded.price ELSE digital_products.price END,
            product_name = excluded.product_name,
            updated_at = datetime('now')
        `).bind(crypto.randomUUID(), dp.code, dp.name, dp.fileName, dp.template, dp.price).run().catch(() => {});
      }

      // Pastikan harga SI-PERSURATAN sinkron dengan harga pada website katalog (Rp 400.000)
      await env.DB.prepare("UPDATE digital_products SET price = 400000 WHERE UPPER(product_code) = 'SI-PERSURATAN' AND price != 400000").run().catch(() => {});
    }
  } catch (e) {
    console.warn("ensureDigitalProductsTable error:", e);
  }
}

// Fungsi sinkronisasi harga produk otomatis langsung dari website katalog apps.multimediatama.com
async function syncWebsiteCatalogPrices(env) {
  if (!env.DB) return [];
  try {
    const resp = await fetch("https://apps.multimediatama.com/", {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MultimediaAiBot/1.0" },
      signal: AbortSignal.timeout(4000)
    });
    if (!resp.ok) return [];
    const html = await resp.text();
    const match = html.match(/const RAW_APPS\s*=\s*(\[.*?\]);/s);
    if (!match) return [];
    const rawApps = JSON.parse(match[1]);

    for (const app of rawApps) {
      const appPrice = Number(app.price) || 0;
      const appTitle = app.title || "";
      const lowerTitle = appTitle.toLowerCase();
      
      let targetCode = null;
      if (lowerTitle.includes("persuratan") || lowerTitle.includes("e-office")) {
        targetCode = "SI-PERSURATAN";
      } else if (lowerTitle.includes("service") || lowerTitle.includes("ac service")) {
        targetCode = "AC-SERVICE-PRO";
      } else if (lowerTitle.includes("laundry") || lowerTitle.includes("simlaundry")) {
        targetCode = "SIMLAUNDRY";
      }

      if (targetCode && appPrice > 0) {
        await env.DB.prepare(`
          UPDATE digital_products
          SET price = ?, updated_at = datetime('now')
          WHERE UPPER(product_code) = UPPER(?)
        `).bind(appPrice, targetCode).run().catch(() => {});
      }
    }
    return rawApps;
  } catch (err) {
    console.warn("syncWebsiteCatalogPrices error:", err);
  }
  return [];
}

// Helper pencocokan produk digital otomatis berdasarkan judul pesanan/katalog
async function findMatchingDigitalProduct(env, searchTitle) {
  if (!env.DB) return null;
  await ensureDigitalProductsTable(env);
  const q = String(searchTitle || "").trim();
  if (!q) return null;

  try {
    // 1. Exact match kode atau nama (case-insensitive)
    let p = await env.DB.prepare(`
      SELECT * FROM digital_products
      WHERE LOWER(product_code) = LOWER(?) OR LOWER(product_name) = LOWER(?)
      LIMIT 1
    `).bind(q, q).first();
    if (p) return p;

    // 2. Partial / LIKE match
    p = await env.DB.prepare(`
      SELECT * FROM digital_products
      WHERE LOWER(?) LIKE '%' || LOWER(product_name) || '%'
         OR LOWER(?) LIKE '%' || LOWER(product_code) || '%'
         OR LOWER(product_name) LIKE '%' || LOWER(?) || '%'
      LIMIT 1
    `).bind(q, q, q).first();
    if (p) return p;

    // 3. Fallback kata kunci aplikasi MultiApps
    const lq = q.toLowerCase();
    if (lq.includes("persuratan") || lq.includes("e-office")) {
      p = await env.DB.prepare("SELECT * FROM digital_products WHERE LOWER(product_code) = 'si-persuratan' LIMIT 1").first();
      if (p) return p;
    }
    if (lq.includes("service") || lq.includes("ac service")) {
      p = await env.DB.prepare("SELECT * FROM digital_products WHERE LOWER(product_code) = 'ac-service-pro' LIMIT 1").first();
      if (p) return p;
    }
    if (lq.includes("laundry") || lq.includes("simlaundry")) {
      p = await env.DB.prepare("SELECT * FROM digital_products WHERE LOWER(product_code) = 'simlaundry' LIMIT 1").first();
      if (p) return p;
    }
  } catch (err) {
    console.warn("findMatchingDigitalProduct error:", err);
  }
  return null;
}

// --- MULTIMEDIATAMA PAYMENT GATEWAY & TRANSACTION HELPERS ---
async function getDokuConfig(env) {
  let clientId = env.DOKU_CLIENT_ID || "";
  let secretKey = env.DOKU_SECRET_KEY || "";
  let mode = env.DOKU_MODE || "sandbox"; // 'sandbox' | 'production'
  let enabled = "1";
  try {
    if (env.DB) {
      const cRow = await env.DB.prepare("SELECT value FROM settings WHERE key='doku_client_id'").first();
      if (cRow?.value) clientId = cRow.value.trim();
      const sRow = await env.DB.prepare("SELECT value FROM settings WHERE key='doku_secret_key'").first();
      if (sRow?.value) secretKey = sRow.value.trim();
      const mRow = await env.DB.prepare("SELECT value FROM settings WHERE key='doku_mode'").first();
      if (mRow?.value) mode = mRow.value.trim().toLowerCase();
      const eRow = await env.DB.prepare("SELECT value FROM settings WHERE key='doku_enabled'").first();
      if (eRow?.value) enabled = eRow.value.trim();
    }
  } catch {}
  return { clientId, secretKey, mode, enabled };
}

async function setDokuConfig(env, updates = {}) {
  if (updates.clientId !== undefined) {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('doku_client_id', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(updates.clientId).trim()).run();
  }
  if (updates.secretKey !== undefined) {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('doku_secret_key', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(updates.secretKey).trim()).run();
  }
  if (updates.mode !== undefined) {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('doku_mode', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(updates.mode).trim().toLowerCase()).run();
  }
  if (updates.enabled !== undefined) {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('doku_enabled', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(updates.enabled).trim()).run();
  }
}

async function generateDokuSignature(clientId, requestId, requestTimestamp, requestTarget, bodyJson, secretKey) {
  const encoder = new TextEncoder();
  const bodyBuffer = encoder.encode(bodyJson);
  const hashBuffer = await crypto.subtle.digest("SHA-256", bodyBuffer);
  let hashBinary = "";
  const hashBytes = new Uint8Array(hashBuffer);
  for (let i = 0; i < hashBytes.byteLength; i++) {
    hashBinary += String.fromCharCode(hashBytes[i]);
  }
  const digestBase64 = btoa(hashBinary);

  const component = `Client-Id:${clientId}\nRequest-Id:${requestId}\nRequest-Timestamp:${requestTimestamp}\nRequest-Target:${requestTarget}\nDigest:${digestBase64}`;

  const keyData = encoder.encode(secretKey);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuffer = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(component));
  let sigBinary = "";
  const sigBytes = new Uint8Array(sigBuffer);
  for (let i = 0; i < sigBytes.byteLength; i++) {
    sigBinary += String.fromCharCode(sigBytes[i]);
  }
  return `HMACSHA256=${btoa(sigBinary)}`;
}

async function createDokuPaymentInvoice(env, params, workerOrigin) {
  const doku = await getDokuConfig(env);
  const invoiceNumber = params.invoiceNumber;
  const amount = Number(params.amount) || 10000;

  if (doku.clientId && doku.secretKey && doku.enabled === "1") {
    try {
      const baseUrl = doku.mode === "production"
        ? "https://api.doku.com"
        : "https://api-sandbox.doku.com";
      const requestTarget = "/checkout/v1/payment";
      const url = `${baseUrl}${requestTarget}`;
      const requestId = crypto.randomUUID();
      const requestTimestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

      const bodyObj = {
        order: {
          amount: amount,
          invoice_number: invoiceNumber,
          currency: "IDR",
          callback_url: params.callbackUrl || `${workerOrigin}/payment/success?inv=${encodeURIComponent(invoiceNumber)}`,
          auto_redirect: true
        },
        payment: {
          payment_due_date: 120
        },
        customer: {
          name: params.customerName || "Pelanggan",
          phone: params.customerPhone || "",
          email: params.customerEmail || "customer@multimedia.id"
        }
      };
      const bodyJson = JSON.stringify(bodyObj);
      const signature = await generateDokuSignature(
        doku.clientId,
        requestId,
        requestTimestamp,
        requestTarget,
        bodyJson,
        doku.secretKey
      );

      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Client-Id": doku.clientId,
          "Request-Id": requestId,
          "Request-Timestamp": requestTimestamp,
          "Signature": signature
        },
        body: bodyJson,
        signal: AbortSignal.timeout(12000)
      });

      const resData = await res.json().catch(() => ({}));
      const paymentUrl = resData?.response?.payment?.url || resData?.payment?.url;
      if (paymentUrl) {
        return { ok: true, paymentUrl, isSimulated: false, raw: resData };
      }
      console.warn("DOKU API non-URL response, using fallback hosted checkout:", resData);
    } catch (e) {
      console.error("Gagal request ke DOKU API:", e);
    }
  }

  // Fallback Hosted Checkout / Simulation page
  return {
    ok: true,
    paymentUrl: `${workerOrigin}/payment/checkout?inv=${encodeURIComponent(invoiceNumber)}`,
    isSimulated: true
  };
}

async function fulfillTransaction(env, invoiceNumber, paymentMethod = "Multimediatama QRIS", options = {}) {
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        invoice_number TEXT UNIQUE NOT NULL,
        user_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        customer_name TEXT,
        customer_phone TEXT,
        amount INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        transaction_type TEXT NOT NULL DEFAULT 'CATALOG_ORDER',
        items_json TEXT,
        payment_url TEXT,
        doku_payment_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run().catch(() => {});

    const trans = await env.DB.prepare("SELECT * FROM transactions WHERE invoice_number = ?").bind(invoiceNumber).first();
    if (!trans) {
      console.warn("Fulfill transaction: Invoice tidak ditemukan", invoiceNumber);
      return { ok: false, error: "Invoice tidak ditemukan" };
    }
    if (trans.status === "SUCCESS") {
      return { ok: true, alreadySuccess: true };
    }

    await env.DB.prepare(`
      UPDATE transactions
      SET status = 'SUCCESS', doku_payment_id = COALESCE(?, doku_payment_id), updated_at = datetime('now')
      WHERE invoice_number = ?
    `).bind(paymentMethod, invoiceNumber).run();

    const formattedAmount = `Rp ${Number(trans.amount).toLocaleString("id-ID")}`;
    const appName = env.APP_NAME || "Multimediatama Ai Bot";

    // 1. PRIORITAS UTAMA: Transaksi Pembelian Kuota AI (QUOTA)
    if (trans.transaction_type === "QUOTA") {
      const packages = await getQuotaPackages(env);
      const amt = Number(trans.amount || 0);
      let quotaToAdd = 0;
      let packageLabel = "";

      if (trans.items_json) {
        try {
          const itemObj = JSON.parse(trans.items_json);
          if (itemObj.quota) quotaToAdd = Number(itemObj.quota);
          if (itemObj.package) packageLabel = String(itemObj.package);
        } catch {}
      }

      // Hanya cari paket fallback jika quotaToAdd belum ditentukan dari pesanan
      if (!quotaToAdd || quotaToAdd <= 0) {
        let matchedPkg = null;
        if (amt > 0) {
          matchedPkg = packages.find(p => Math.abs(Number(p.price) - amt) <= 1000);
        }
        if (!matchedPkg && packages.length > 0 && amt > 0) {
          matchedPkg = [...packages].sort((a, b) => Math.abs(Number(a.price) - amt) - Math.abs(Number(b.price) - amt))[0];
        }

        if (matchedPkg) {
          quotaToAdd = matchedPkg.quota;
          packageLabel = `${matchedPkg.name} (${matchedPkg.quota} Pesan AI)`;
        } else {
          quotaToAdd = Math.max(50, Math.floor(amt / 200));
          packageLabel = `${quotaToAdd} Kuota Pesan AI`;
        }
      }

      await env.DB.prepare(`
        INSERT INTO settings (key, value)
        VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(excluded.value AS INTEGER) + CAST(settings.value AS INTEGER) AS TEXT)
      `).bind(`user_extra_quota_${trans.user_id}`, String(quotaToAdd)).run().catch(() => {});

      const successMsg =
        `🎉 *PEMBAYARAN KUOTA AI BERHASIL DITERIMA!* 💎\n\n` +
        `• *No. Invoice:* \`${trans.invoice_number}\`\n` +
        `• *Paket:* ${packageLabel}\n` +
        `• *Total:* *${formattedAmount}*\n` +
        `• *Metode:* ${paymentMethod}\n` +
        `• *Status:* ✅ *LUNAS*\n\n` +
        `🚀 *Bonus kuota tambahan sebesar +${quotaToAdd} Pesan AI* telah otomatis diaktifkan di akun Anda!\n` +
        `Kuota ini tanpa batas kadaluarsa dan otomatis digunakan setiap kali kuota harian gratis Anda habis. Ketik /kuota atau /usage untuk memeriksa sisa kuota. Selamat berkarya! 🙏`;

      if (!options.skipNotification) {
        if (trans.platform === "whatsapp") {
          await sendWaText(env, trans.user_id, successMsg);
        } else {
          await sendText(env, trans.user_id, successMsg);
        }
      }

      await broadcastToAdmins(env,
        `💎 *TOP UP KUOTA AI BERHASIL!* 💎\n\n` +
        `• *No. Invoice:* \`${trans.invoice_number}\`\n` +
        `• *User ID:* \`${trans.user_id}\` (${trans.platform})\n` +
        `• *Nama:* ${trans.customer_name || "-"}\n` +
        `• *Paket:* ${packageLabel}\n` +
        `• *Total:* *${formattedAmount}*\n` +
        `• *Bonus Kuota:* +${quotaToAdd} Pesan\n` +
        `• *Metode:* ${paymentMethod}`
      );

      return { ok: true, fulfilled: true, type: "QUOTA", quotaAdded: quotaToAdd };
    }

    await ensureDigitalProductsTable(env);
    let fileSent = false;

    // Cek apakah transaksi ini merupakan pesanan produk digital yang cocok
    let orderSearchTitle = "";
    if (trans.items_json) {
      try {
        const itemObj = JSON.parse(trans.items_json);
        orderSearchTitle = itemObj.orderTitle || itemObj.title || itemObj.description || itemObj.package || "";
      } catch {}
    }
    if (!orderSearchTitle && trans.description) {
      orderSearchTitle = trans.description;
    }

    const matchedProduct = await findMatchingDigitalProduct(env, orderSearchTitle);

    if (matchedProduct) {
      const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";
      const internalFileUrl = `${workerOrigin}/api/products/file/${encodeURIComponent(matchedProduct.product_code)}`;
      const fileName = matchedProduct.file_name || `${matchedProduct.product_name.replace(/[^a-zA-Z0-9._-]/g, "_")}.zip`;
      const mimeType = matchedProduct.mime_type || "application/octet-stream";

      const targetPhone = trans.customer_phone || trans.user_id;

      const fileCaption =
        `📦 *${matchedProduct.product_name}*\n` +
        `Invoice: \`${trans.invoice_number}\`\n\n` +
        (matchedProduct.message_template ? `📝 *Petunjuk Akses / Lisensi:*\n${matchedProduct.message_template}\n\n` : "") +
        `Berkas pesanan resmi Anda.\nTerima kasih banyak telah berbelanja! 🙏`;

      // Kirim berkas fisik langsung ke WhatsApp pelanggan
      if (matchedProduct.direct_send && (trans.platform === "whatsapp" || targetPhone)) {
        try {
          fileSent = await sendWaFile(env, targetPhone, {
            url: internalFileUrl,
            fileName: fileName,
            mimeType: mimeType,
            caption: fileCaption
          });
        } catch (fErr) {
          console.warn("Gagal sendWaFile saat fulfill:", fErr);
        }
      }

      const deliveryMsg =
        `🎉 *PEMBAYARAN DITERIMA & BERKAS TERKIRIM!* 📦\n\n` +
        `• *No. Invoice:* \`${trans.invoice_number}\`\n` +
        `• *Status:* ✅ *LUNAS*\n` +
        `• *Produk:* *${matchedProduct.product_name}*\n` +
        `• *Total:* *${formattedAmount}*\n` +
        `• *Metode:* ${paymentMethod}\n\n` +
        `Halo Kak *${trans.customer_name || "Pelanggan"}*! Pembayaran Anda telah kami verifikasi secara otomatis.\n\n` +
        (fileSent
          ? `✅ *Berkas fisik produk pesanan Anda telah berhasil dikirimkan langsung ke chat ini!* Silakan langsung buka dan gunakan dokumen di atas.\n\n`
          : `✅ *Berkas fisik produk pesanan Anda sedang disiapkan dan akan segera dikirimkan ke chat ini.*\n\n`) +
        `_Terima kasih banyak telah berbelanja di *${appName}*! Silakan hubungi kami jika membutuhkan bantuan teknis seputar produk._ 🙏`;

      if (!options?.skipNotification) {
        if (trans.platform === "whatsapp") {
          await sendWaText(env, trans.user_id, deliveryMsg);
        } else {
          await sendText(env, trans.user_id, deliveryMsg);
        }
      }

      await broadcastToAdmins(env,
        `🚀 *PENGIRIMAN PRODUK DIGITAL OTOMATIS BERHASIL!* 📦\n\n` +
        `• *No. Invoice:* \`${trans.invoice_number}\`\n` +
        `• *Produk:* *${matchedProduct.product_name}* (\`${matchedProduct.product_code}\`)\n` +
        `• *Pelanggan:* *${trans.customer_name || "-"}* (\`+${trans.customer_phone || trans.user_id}\`)\n` +
        `• *Nominal:* *${formattedAmount}*\n` +
        `• *Metode Pembayaran:* ${paymentMethod}\n` +
        `• *Pengiriman Berkas Dokumen WA:* ${fileSent ? "✅ Berkas Fisik Terkirim Langsung" : "⚠️ Gagal kirim fisik (cek gateway)"}\n` +
        `• *Waktu Lunas:* ${new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB\n\n` +
        `✅ Pelanggan telah menerima berkas fisik produk pesanan langsung di WhatsApp.`
      );
    } else if (trans.transaction_type === "CATALOG_ORDER") {
      const buyerMsg =
        `🎉 *PEMBAYARAN PESANAN DITERIMA!* 🎉\n\n` +
        `• *No. Invoice:* \`${trans.invoice_number}\`\n` +
        `• *Total:* *${formattedAmount}*\n` +
        `• *Metode:* ${paymentMethod}\n` +
        `• *Status:* ✅ *LUNAS*\n\n` +
        `Halo Kak *${trans.customer_name || "Pelanggan"}*! Pembayaran pesanan Anda telah kami verifikasi secara otomatis. ` +
        `Pesanan katalog Anda sedang kami siapkan dan akan segera diproses oleh tim kami. Terima kasih banyak telah berbelanja! 🙏`;

      if (!options?.skipNotification) {
        await sendWaText(env, trans.user_id, buyerMsg);
      }

      await broadcastToAdmins(env,
        `💰 *PESANAN KATALOG WHATSAPP LUNAS!* 🛍️\n\n` +
        `• *No. Invoice:* \`${trans.invoice_number}\`\n` +
        `• *Pelanggan:* *${trans.customer_name || "-"}* (\`+${trans.customer_phone || trans.user_id}\`)\n` +
        `• *Total:* *${formattedAmount}*\n` +
        `• *Metode Pembayaran:* ${paymentMethod}\n` +
        `• *Waktu Lunas:* ${new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB\n\n` +
        `📦 *Rincian Pesanan:* \n${trans.items_json ? trans.items_json : "-"}\n\n` +
        `⚠️ *Pemberitahuan:* Produk ini belum ditautkan dengan file digital otomatis di sistem.\n` +
        `Anda dapat mengirimkan file secara manual atau daftarkan produknya lewat menu /admin > Kelola Produk Digital.`
      );
    } else {
      const invMsg =
        `🎉 *TAGIHAN BERHASIL DIBAYAR!* 🎉\n\n` +
        `• *No. Invoice:* \`${trans.invoice_number}\`\n` +
        `• *Total:* *${formattedAmount}*\n` +
        `• *Metode:* ${paymentMethod}\n` +
        `• *Status:* ✅ *LUNAS*\n\n` +
        `Terima kasih! Pembayaran Anda telah kami terima dengan baik.`;

      if (!options?.skipNotification) {
        if (trans.platform === "whatsapp") {
          await sendWaText(env, trans.user_id, invMsg);
        } else {
          await sendText(env, trans.user_id, invMsg);
        }
      }

      await broadcastToAdmins(env,
        `🧾 *TAGIHAN KLIEN LUNAS!* 💰\n\n` +
        `• *No. Invoice:* \`${trans.invoice_number}\`\n` +
        `• *Klien:* *${trans.customer_name || "-"}* (\`+${trans.customer_phone || trans.user_id}\`)\n` +
        `• *Total:* *${formattedAmount}*\n` +
        `• *Metode:* ${paymentMethod}`
      );
    }

    return {
      ok: true,
      fulfilled: true,
      type: trans.transaction_type,
      matchedProduct: matchedProduct || null,
      fileSent: !!fileSent
    };
  } catch (err) {
    console.error("Error saat fulfillTransaction:", err);
    return { ok: false, error: err.message };
  }
}

// --- PENGATURAN REKENING DANA & VERIFIKASI BUKTI BAYAR AI VISION ---
const DEFAULT_DANA_NUMBER = "085318766057";
const DEFAULT_DANA_NAME = "Muhdir Abdillah";

async function getDanaConfig(env) {
  try {
    if (env.DB) {
      const numRow = await env.DB.prepare("SELECT value FROM settings WHERE key = 'dana_account_number'").first();
      const nameRow = await env.DB.prepare("SELECT value FROM settings WHERE key = 'dana_account_name'").first();
      const enabledRow = await env.DB.prepare("SELECT value FROM settings WHERE key = 'dana_ai_verification_enabled'").first();
      return {
        number: (numRow?.value || DEFAULT_DANA_NUMBER).trim(),
        name: (nameRow?.value || DEFAULT_DANA_NAME).trim(),
        enabled: enabledRow?.value !== "0"
      };
    }
  } catch (e) {
    console.error("Gagal getDanaConfig:", e);
  }
  return { number: DEFAULT_DANA_NUMBER, name: DEFAULT_DANA_NAME, enabled: true };
}

async function setDanaConfig(env, number, name, enabled) {
  try {
    if (env.DB) {
      if (number !== undefined && number !== null) {
        await env.DB.prepare("INSERT INTO settings(key, value) VALUES('dana_account_number', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
          .bind(String(number).trim()).run();
      }
      if (name !== undefined && name !== null) {
        await env.DB.prepare("INSERT INTO settings(key, value) VALUES('dana_account_name', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
          .bind(String(name).trim()).run();
      }
      if (enabled !== undefined && enabled !== null) {
        await env.DB.prepare("INSERT INTO settings(key, value) VALUES('dana_ai_verification_enabled', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
          .bind(enabled ? "1" : "0").run();
      }
    }
    return true;
  } catch (e) {
    console.error("Gagal setDanaConfig:", e);
    return false;
  }
}

async function ensureReceiptVerificationsTable(env) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS receipt_verifications (
          id TEXT PRIMARY KEY,
          reference_id TEXT UNIQUE,
          invoice_number TEXT,
          user_id TEXT NOT NULL,
          platform TEXT NOT NULL DEFAULT 'telegram',
          amount INTEGER NOT NULL,
          raw_ai_response TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `).run();
    }
  } catch (e) {
    console.error("Gagal inisialisasi tabel receipt_verifications:", e);
  }
}

function extractJsonFromText(rawText) {
  if (!rawText) return null;
  const clean = rawText.trim();
  try {
    return JSON.parse(clean);
  } catch (e) {}

  const blockMatch = clean.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (blockMatch) {
    try {
      return JSON.parse(blockMatch[1]);
    } catch (e) {}
  }

  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) {
    try {
      return JSON.parse(clean.slice(start, end + 1));
    } catch (e) {}
  }

  return null;
}

function normalizeReceiptMaskChars(s) {
  return String(s || "").replace(/[•·●○#]/g, "*");
}

function matchMaskedDanaNumber(extractedNumber, targetNumber) {
  const normTarget = String(targetNumber || "").replace(/\D/g, "");
  if (normTarget.length < 9) return { matched: false, strength: "none", reason: "invalid_target" };
  const t0 = normTarget.startsWith("62") ? "0" + normTarget.slice(2) : (normTarget.startsWith("0") ? normTarget : "0" + normTarget);
  const t62 = "62" + t0.slice(1);
  const tNo0 = t0.slice(1);

  const raw = String(extractedNumber || "").trim();
  if (!raw) return { matched: false, strength: "none", reason: "empty" };

  // Tolak eksplisit jika nomor tujuan berlabel e-wallet selain DANA
  if (/\b(ovo|gopay|go-pay|shopeepay|spay|linkaja|isaku|sakuku|astrapay)\b/i.test(raw)) {
    return { matched: false, strength: "none", reason: "other_ewallet" };
  }

  // Hapus label awalan seperti "Dana:", "VA DANA", "No. HP:", dll.
  let cleaned = raw.replace(/^(?:(?:top\s*up|topup|e-?wallet|dompet\s*digital|akun|rekening|rek\.?|va|virtual\s*account|dana|dnid|no\.?|nomor|hp|telp|phone|id)[\s:\-\/]*)+/i, "");
  cleaned = normalizeReceiptMaskChars(cleaned).replace(/[xX]/g, "*").replace(/[^0-9*]/g, "");

  if (!cleaned) return { matched: false, strength: "none", reason: "no_digits" };

  // Kasus 1: Tanpa sensor (angka penuh) -> HARUS cocok penuh dengan nomor HP DANA atau VA Top-Up DANA (3-6 digit kode bank + nomor HP penuh)
  if (!cleaned.includes("*")) {
    if (cleaned === t0 || cleaned === t62 || cleaned === tNo0) {
      return { matched: true, strength: "exact", reason: "exact_phone" };
    }
    for (const cand of [t0, tNo0, t62]) {
      if (cleaned.endsWith(cand)) {
        const prefixLen = cleaned.length - cand.length;
        if (prefixLen >= 3 && prefixLen <= 6) {
          return { matched: true, strength: "exact", reason: "exact_va_dana" };
        }
      }
    }
    return { matched: false, strength: "none", reason: "unmasked_mismatch" };
  }

  // Kasus 2: Nomor tersensor (misal SeaBank "0853*****057", DANA "0853****6057", VA "3901****6057")
  const visibleDigits = cleaned.replace(/\*/g, "");
  if (visibleDigits.length < 4) {
    return { matched: false, strength: "none", reason: "too_few_visible_digits" };
  }

  const checkPositional = (pattern, cand) => {
    if (pattern.length !== cand.length) return false;
    for (let i = 0; i < pattern.length; i++) {
      if (pattern[i] !== "*" && pattern[i] !== cand[i]) return false;
    }
    return true;
  };

  // 2a. Cocokkan posisi & panjang persis (misal 0853*****057 == 085318766057)
  for (const cand of [t0, t62, tNo0]) {
    if (checkPositional(cleaned, cand)) {
      const m = cleaned.match(/^(\d*)\*+(\d*)$/);
      const pref = m ? m[1] : "";
      const suff = m ? m[2] : "";
      if ((pref.length >= 3 && suff.length >= 3) || suff.length >= 4 || pref.length >= 6) {
        return { matched: true, strength: "masked", reason: "masked_positional" };
      }
    }
  }

  // 2b. Cocokkan pola sensor panjang fleksibel (misal 0853****6057 atau ********6057)
  const parts = cleaned.match(/^(\d*)\*+(\d*)$/);
  if (parts) {
    const pref = parts[1];
    const suff = parts[2];
    for (const cand of [t0, t62, tNo0]) {
      const regex = new RegExp("^" + cleaned.replace(/\*+/g, "\\d+") + "$");
      if (regex.test(cand)) {
        if (pref.length >= 3 && suff.length >= 3) {
          return { matched: true, strength: "masked", reason: "masked_prefix_suffix" };
        }
        if (pref.length === 0 && suff.length >= 4 && cand.endsWith(suff)) {
          return { matched: true, strength: "masked", reason: "masked_suffix4" };
        }
      }
    }
    // 2c. VA Top-Up DANA tersensor (misal 3901****6057, 89508*****6057, 39010853****057)
    const knownVaPrefixes = ["3901", "88810", "89508", "8810", "8528", "8059", "9003", "4009", "85280", "059"];
    for (const vp of knownVaPrefixes) {
      if (pref.startsWith(vp)) {
        const restPref = pref.slice(vp.length);
        for (const cand of [t0, tNo0, t62]) {
          const prefOk = !restPref || cand.startsWith(restPref);
          const suffOk = (restPref.length >= 3 ? suff.length >= 3 : suff.length >= 4) && cand.endsWith(suff);
          if (prefOk && suffOk) {
            return { matched: true, strength: "masked", reason: "masked_va_dana" };
          }
        }
      }
    }
  }

  return { matched: false, strength: "none", reason: "masked_mismatch" };
}

function scoreReceiptNameToken(rawToken, targetWord, isFirstWord, receiptHasXMask) {
  const tw = targetWord.toLowerCase();
  const tok = normalizeReceiptMaskChars(rawToken).toLowerCase().trim();
  if (!tok) return "none";

  // 1. Sensor bintang (*) seperti "Muhdir A***", "Muh*** Abd*****"
  if (tok.includes("*")) {
    const parts = tok.split(/\*+/);
    const pref = (parts[0] || "").replace(/[^a-z]/g, "");
    const suff = parts.length > 1 ? (parts[parts.length - 1] || "").replace(/[^a-z]/g, "") : "";
    if (!pref && !suff) return "none";
    if (pref.length + suff.length > tw.length) return "none";
    if (pref && !tw.startsWith(pref)) return "none";
    if (suff && !tw.endsWith(suff)) return "none";
    if (pref.length >= 3) return "masked_exact";
    if (pref.length >= 1) return isFirstWord && pref.length < 2 ? "masked_initial" : (pref.length >= 2 ? "masked_short" : "masked_initial");
    return "none";
  }

  // 2. Sensor huruf 'x' ala SeaBank/Bank (misal "Muhxxx", "Abdxxxxxx", "Ax")
  const alphaOnly = tok.replace(/[^a-z]/g, "");
  if (/x{2,}$/.test(alphaOnly) || (receiptHasXMask && alphaOnly.length === 2 && alphaOnly.endsWith("x"))) {
    const pref = alphaOnly.replace(/x+$/, "");
    if (!pref) return "none";
    if (!tw.startsWith(pref)) return "none";
    if (alphaOnly.length < tw.length - 2 || alphaOnly.length > tw.length + 3) {
      if (!(alphaOnly.length === 2 && !isFirstWord)) return "none";
    }
    if (pref.length >= 3) return "masked_exact";
    if (pref.length >= 2) return "masked_short";
    return "masked_initial";
  }

  // 3. Singkatan dengan titik (misal "A." untuk nama belakang)
  if (tok.endsWith(".") && !isFirstWord) {
    const clean = tok.replace(/[^a-z]/g, "");
    if (clean.length >= 1 && tw.startsWith(clean)) return "masked_initial";
    return "none";
  }

  // 4. Kata tanpa sensor -> HARUS cocok persis (atau terpotong kolom >=5 huruf, atau inisial 1 huruf untuk nama belakang)
  if (alphaOnly === tw) return "exact";
  if (alphaOnly.length >= 5 && tw.startsWith(alphaOnly)) return "exact";
  if (!isFirstWord && alphaOnly.length === 1 && tw.startsWith(alphaOnly)) return "masked_initial";
  return "none";
}

function matchMaskedDanaName(extractedName, targetName) {
  const targetTokens = String(targetName || "").toLowerCase().replace(/[^a-z\s]/g, " ").trim().split(/\s+/).filter(w => w.length >= 2);
  if (targetTokens.length === 0) return { matched: false, strength: "none", reason: "invalid_target_name" };

  const rawTokens = normalizeReceiptMaskChars(String(extractedName || "")).toLowerCase().replace(/[^a-z0-9*.\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (rawTokens.length === 0) return { matched: false, strength: "none", reason: "empty_name" };

  // Hapus awalan saluran DANA resmi di bank/e-wallet (misal "Dnid Muhxxx Abdxxxxxx")
  const leadingPrefixes = new Set(["dnid", "dana", "danaid", "topup", "top", "up", "ewallet", "wallet", "dompet", "digital", "id", "va", "ke", "to", "penerima", "tujuan", "akun"]);
  let startIdx = 0;
  while (startIdx < rawTokens.length && leadingPrefixes.has(rawTokens[startIdx].replace(/[^a-z]/g, ""))) {
    startIdx++;
  }
  const nameTokens = rawTokens.slice(startIdx);
  if (nameTokens.length === 0) return { matched: false, strength: "none", reason: "only_prefix" };

  const receiptHasXMask = nameTokens.some(t => /[a-z]x{2,}$/.test(t.replace(/[^a-z]/g, "")));

  if (targetTokens.length === 1) {
    const sc = scoreReceiptNameToken(nameTokens[0], targetTokens[0], true, receiptHasXMask);
    if (sc === "exact") return { matched: true, strength: "full", reason: "single_exact" };
    if (sc === "masked_exact") return { matched: true, strength: "masked_strong", reason: "single_masked" };
    return { matched: false, strength: "none", reason: "single_mismatch" };
  }

  const firstScore = scoreReceiptNameToken(nameTokens[0], targetTokens[0], true, receiptHasXMask);
  const secondScore = nameTokens.length >= 2 ? scoreReceiptNameToken(nameTokens[1], targetTokens[1], false, receiptHasXMask) : "none";

  if (firstScore === "exact" && secondScore !== "none") {
    return { matched: true, strength: "full", reason: "full_name_match" };
  }
  if ((firstScore === "masked_exact" || firstScore === "exact") && (secondScore === "masked_exact" || secondScore === "exact")) {
    return { matched: true, strength: "masked_strong", reason: "masked_two_words_strong" };
  }
  if (firstScore === "masked_short" && (secondScore === "masked_exact" || secondScore === "masked_short" || secondScore === "exact")) {
    return { matched: true, strength: "masked_strong", reason: "masked_two_words_short" };
  }
  if (nameTokens.length === 1 && firstScore === "exact") {
    return { matched: true, strength: "single_word_only", reason: "single_first_exact" };
  }

  return { matched: false, strength: "none", reason: `mismatch(${firstScore},${secondScore})` };
}

function isDanaChannelValid(analysis) {
  if (!analysis || analysis.is_dana_destination !== true) return false;
  const combined = `${analysis.recipient_name || ""} ${analysis.recipient_number || ""} ${analysis.payment_method || ""}`.toLowerCase();
  // Tolak keras jika mengarah ke e-wallet selain DANA
  if (/\b(ovo|gopay|go-pay|shopeepay|spay|linkaja|isaku|sakuku|astrapay)\b/i.test(combined)) {
    return false;
  }
  // Wajib ada indikator saluran DANA / e-wallet / DNID / kode VA DANA
  const hasDanaCue =
    /\b(dana|dnid|e-?wallet|dompet\s*digital|top\s*up)\b/i.test(combined) ||
    /\b(3901|88810|89508|8810|8528|8059|9003)\d{3,}/.test(combined.replace(/\s+/g, ""));
  return hasDanaCue;
}

function verifyDanaRecipientStrict(analysis, danaConfig) {
  const numRes = matchMaskedDanaNumber(analysis?.recipient_number, danaConfig?.number);
  const nameRes = matchMaskedDanaName(analysis?.recipient_name, danaConfig?.name);
  const channelOk = isDanaChannelValid(analysis);

  if (!channelOk) {
    return { ok: false, reason: "channel_not_dana", numRes, nameRes };
  }

  const hasExtractedNum = String(analysis?.recipient_number || "").replace(/[^0-9*•·●○#xX]/g, "").length >= 3;
  const hasExtractedName = String(analysis?.recipient_name || "").replace(/[^a-zA-Z]/g, "").length >= 2;

  if (hasExtractedNum) {
    // Jika nomor tertera pada struk, nomor WAJIB cocok ketat dengan nomor DANA resmi bot
    if (!numRes.matched) {
      return { ok: false, reason: `number_${numRes.reason}`, numRes, nameRes };
    }
    // Jika nama juga tertera pada struk, nama WAJIB ikut cocok ketat
    if (hasExtractedName) {
      if (!nameRes.matched) {
        return { ok: false, reason: `name_${nameRes.reason}`, numRes, nameRes };
      }
      return { ok: true, reason: "number_and_name_matched", numRes, nameRes };
    }
    // Jika struk VA murni tanpa nama sama sekali, hanya izinkan bila nomor penuh (tanpa sensor)
    if (numRes.strength === "exact") {
      return { ok: true, reason: "exact_number_no_name", numRes, nameRes };
    }
    return { ok: false, reason: "masked_number_without_name", numRes, nameRes };
  }

  // Jika nomor tidak dicantumkan sama sekali di struk, wajib nama penuh cocok & AI mengonfirmasi cocok
  if (nameRes.strength === "full" && analysis?.recipient_match === true) {
    return { ok: true, reason: "full_name_without_number", numRes, nameRes };
  }
  return { ok: false, reason: "missing_number_weak_name", numRes, nameRes };
}

function isDanaRecipientMatch(extractedName, extractedNumber, targetName, targetNumber, paymentMethod = "") {
  return verifyDanaRecipientStrict(
    {
      recipient_name: extractedName,
      recipient_number: extractedNumber,
      payment_method: paymentMethod,
      is_dana_destination: true,
      recipient_match: true
    },
    { name: targetName, number: targetNumber }
  ).ok;
}

function isValidReferenceIdStrict(rawRef) {
  const cleanRef = String(rawRef || "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (!cleanRef || cleanRef.length < 6) return { ok: false, cleanRef };
  const invalidExact = new Set(["UNKNOWN", "NONE", "NULL", "NA", "TIDAKADA", "TEST", "TESTING", "DUMMY", "123456", "1234567", "12345678", "123456789", "0123456789"]);
  if (invalidExact.has(cleanRef) || cleanRef.startsWith("REFUNKNOWN")) return { ok: false, cleanRef };
  if (/^([0-9A-Z])\1{5,}$/.test(cleanRef)) return { ok: false, cleanRef };
  return { ok: true, cleanRef };
}

function isReceiptDateTodayStrict(dateStr, timeZone = "Asia/Jakarta") {
  const raw = String(dateStr || "").trim();
  if (!raw) return { ok: false, parsed: false, reason: "empty_date" };

  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone, day: "2-digit", month: "2-digit", year: "numeric" });
  const parts = fmt.formatToParts(new Date());
  const todayDay = parseInt(parts.find(p => p.type === "day").value, 10);
  const todayMonth = parseInt(parts.find(p => p.type === "month").value, 10);
  const todayYear = parseInt(parts.find(p => p.type === "year").value, 10);

  const monthMap = {
    jan: 1, januari: 1, january: 1,
    feb: 2, februari: 2, february: 2, peb: 2, pebruari: 2,
    mar: 3, maret: 3, march: 3,
    apr: 4, april: 4,
    mei: 5, may: 5,
    jun: 6, juni: 6, june: 6,
    jul: 7, juli: 7, july: 7,
    agu: 8, agt: 8, aug: 8, agustus: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    okt: 10, oct: 10, oktober: 10, october: 10,
    nov: 11, nop: 11, november: 11, nopember: 11,
    des: 12, dec: 12, desember: 12, december: 12
  };

  const lower = raw.toLowerCase();
  let d = null, m = null, y = null;

  let match = lower.match(/\b(\d{1,2})\s+([a-z]{3,10})\.?\s*,?\s*(\d{2,4})\b/);
  if (match && monthMap[match[2]]) {
    d = parseInt(match[1], 10);
    m = monthMap[match[2]];
    y = parseInt(match[3], 10);
    if (y < 100) y += 2000;
  }
  if (!d) {
    match = lower.match(/\b([a-z]{3,10})\.?\s+(\d{1,2}),?\s+(\d{2,4})\b/);
    if (match && monthMap[match[1]]) {
      m = monthMap[match[1]];
      d = parseInt(match[2], 10);
      y = parseInt(match[3], 10);
      if (y < 100) y += 2000;
    }
  }
  if (!d) {
    match = lower.match(/\b(20\d{2})[-\/](\d{1,2})[-\/](\d{1,2})\b/);
    if (match) {
      y = parseInt(match[1], 10);
      m = parseInt(match[2], 10);
      d = parseInt(match[3], 10);
    }
  }
  if (!d) {
    match = lower.match(/\b(\d{1,2})[-\/](\d{1,2})[-\/](20\d{2}|\d{2})\b/);
    if (match) {
      d = parseInt(match[1], 10);
      m = parseInt(match[2], 10);
      y = parseInt(match[3], 10);
      if (y < 100) y += 2000;
    }
  }

  if (d && m && y) {
    return {
      ok: d === todayDay && m === todayMonth && y === todayYear,
      parsed: true,
      extracted: `${d}/${m}/${y}`,
      today: `${todayDay}/${todayMonth}/${todayYear}`
    };
  }
  return { ok: false, parsed: false, reason: "unparseable_date" };
}

function matchReceiptAmountStrict(analysis, expectedAmt) {
  const target = Math.round(Number(expectedAmt) || 0);
  const rawAmt = Math.round(Number(analysis?.amount) || 0);
  const adminFee = Math.round(Number(analysis?.admin_fee) || 0);

  if (target <= 0 || rawAmt < 1000) return { ok: false, amount: rawAmt };
  // Cocok persis atau kelebihan kecil <= Rp 100 (TIDAK boleh kurang bayar sama sekali)
  if (rawAmt >= target && rawAmt <= target + 100) {
    return { ok: true, amount: rawAmt };
  }
  // Jika AI tidak sengaja memasukkan Jumlah Total (Jumlah Transfer + Biaya Admin) ke field amount
  if (adminFee > 0 && adminFee <= 10000 && (rawAmt - adminFee) >= target && (rawAmt - adminFee) <= target + 100) {
    return { ok: true, amount: rawAmt - adminFee };
  }
  return { ok: false, amount: rawAmt };
}

function base64ToUint8Array(base64) {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

async function verifyPaymentReceiptWithAI(env, fileBytes, mimeType, danaConfig, expectedOptions = {}) {
  const todayStr = expectedOptions.todayDate || new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "long",
    year: "numeric"
  }).format(new Date());

  const expectedAmountInfo = expectedOptions.expectedAmount
    ? `- Nominal Tagihan Invoice: Rp ${Number(expectedOptions.expectedAmount).toLocaleString("id-ID")}`
    : (expectedOptions.allowedAmounts && expectedOptions.allowedAmounts.length > 0
        ? `- Pilihan Nominal Paket/Pesanan Resmi: ${expectedOptions.allowedAmounts.map(a => "Rp " + Number(a).toLocaleString("id-ID")).join(", ")}`
        : "- Nominal harus sesuai invoice atau paket resmi");

  const orderDescInfo = expectedOptions.packageLabel
    ? `\n- Rincian Pesanan / Tagihan: "${expectedOptions.packageLabel}"`
    : "";

  const normNum = String(danaConfig.number || "").replace(/\D/g, "");
  const numPrefix4 = normNum.slice(0, 4);
  const numSuffix3 = normNum.slice(-3);
  const numSuffix4 = normNum.slice(-4);

  const systemPrompt =
    `Anda adalah sistem verifikasi bukti transfer e-wallet (DANA / Bank ke DANA) yang SANGAT KETAT, AKURAT, DAN ANTI-FRAUD untuk Multimediatama.\n\n` +
    `DATA AKUN DANA RESMI BOT MULTIMEDIATAMA:\n` +
    `- Nomor HP DANA Resmi: "${danaConfig.number}" (awalan "${numPrefix4}", akhiran "${numSuffix4}" / "${numSuffix3}")\n` +
    `- Nama Penerima Resmi: "${danaConfig.name}"\n` +
    `- Tanggal Hari Ini (WIB): "${todayStr}"\n` +
    `${expectedAmountInfo}${orderDescInfo}\n\n` +
    `Tugas Anda adalah membaca gambar bukti transfer secara teliti apa adanya (JANGAN mengarang teks yang tidak ada di gambar) dan mengembalikan analisis HANYA dalam format JSON valid:\n` +
    `{\n` +
    `  "is_payment_receipt": boolean,\n` +
    `  "status": "SUCCESS" | "PENDING" | "FAILED" | "UNKNOWN",\n` +
    `  "amount": number,\n` +
    `  "admin_fee": number,\n` +
    `  "total_amount": number,\n` +
    `  "recipient_name": string,\n` +
    `  "recipient_number": string,\n` +
    `  "reference_id": string,\n` +
    `  "transaction_date": string,\n` +
    `  "payment_method": string,\n` +
    `  "is_dana_destination": boolean,\n` +
    `  "recipient_match": boolean,\n` +
    `  "is_date_today": boolean,\n` +
    `  "is_amount_match": boolean,\n` +
    `  "suspected_fake": boolean,\n` +
    `  "fake_reason": string | null,\n` +
    `  "is_valid": boolean,\n` +
    `  "rejection_reason": string | null\n` +
    `}\n\n` +
    `ATURAN VERIFIKASI KETAT & ANTI-FRAUD (WAJIB DIPATUHI):\n` +
    `1. is_payment_receipt: true HANYA jika gambar adalah bukti transfer pembayaran yang sudah selesai (aplikasi DANA, SeaBank, BCA, BRI, Mandiri, BNI, BSI, GoPay, OVO, Flip, dll. ke DANA). Jika gambar berupa halaman konfirmasi sebelum bayar (ada tombol "Bayar"/"Konfirmasi"/"Lanjutkan"), halaman saldo, foto biasa, invoice belum dibayar, atau chat, set false.\n` +
    `2. status:\n` +
    `   - "SUCCESS" jika tertulis Berhasil/Sukses/Transaksi Berhasil/Success/centang hijau, ATAU resi resmi yang sudah selesai seperti SeaBank "Bukti Transaksi" yang memiliki No. Transaksi & Waktu Transaksi lengkap tanpa kata Pending/Diproses/Gagal/Dibatalkan.\n` +
    `   - Jika tertulis Tertunda/Pending/Diproses/Menunggu -> "PENDING". Jika Gagal/Dibatalkan -> "FAILED". Selain "SUCCESS", is_valid WAJIB false.\n` +
    `3. is_dana_destination & recipient_match (SANGAT KRITIS — PERHATIKAN POLA SENSOR BANK/E-WALLET):\n` +
    `   - Ekstrak recipient_name dan recipient_number PERSIS seperti tertulis di struk (termasuk tanda * atau x dan label "Dana:" jika ada).\n` +
    `   - Tujuan transfer WAJIB ke saluran DANA (logo DANA, teks "Dana:", "DANA", awalan nama "Dnid"/"DNID", "Top up e-Wallet" ke DANA, atau VA Top Up DANA seperti 3901/88810/89508/8810/8528/8059).\n` +
    `   - BENTUK SENSOR RESMI YANG SAH UNTUK AKUN BOT INI:\n` +
    `     * Nama di SeaBank/BCA/BRI/Mandiri sering diawali "Dnid" dan disensor dengan "x" atau "*", contoh SAH: "Dnid Muhxxx Abdxxxxxx Ax Mx", "Muhdir A***", "Muh*** Abd*****", "DNID MUHDIR ABDILLAH". Selama huruf yang terlihat cocok dengan awalan kata pada "${danaConfig.name}", itu SAH.\n` +
    `     * Nomor di SeaBank/DANA/bank sering disensor sebagian dengan "*" atau "•", contoh SAH: "Dana: ${numPrefix4}*****${numSuffix3}", "${numPrefix4}****${numSuffix4}", "+62 ${normNum.slice(1,4)}-****-${numSuffix4}", atau nomor penuh "${danaConfig.number}" / VA DANA berakhiran "${danaConfig.number}".\n` +
    `   - WAJIB TOLAK (is_dana_destination: false atau recipient_match: false) jika:\n` +
    `     * Ada angka/huruf terlihat yang BERBEDA dengan "${danaConfig.number}" atau "${danaConfig.name}" (misal awalan bukan "${numPrefix4}", akhiran bukan "${numSuffix3}"/"${numSuffix4}", atau nama orang lain).\n` +
    `     * Tujuan transfer adalah e-wallet LAIN (OVO, GoPay, ShopeePay, LinkAja, dll.) atau transfer ke rekening bank reguler non-DANA (misal Rekening BJB/BCA/BRI biasa).\n` +
    `4. amount, admin_fee, total_amount:\n` +
    `   - "amount" WAJIB diisi nominal pokok "Jumlah Transfer" yang diterima akun DANA penerima (BUKAN "Jumlah Total" yang sudah ditambah biaya admin/biaya transfer!).\n` +
    `   - "admin_fee" diisi biaya transfer/admin jika ada (misal 400, 1000, 2500), atau 0 jika tidak ada.\n` +
    `   - "is_amount_match": true HANYA jika "amount" cocok persis dengan tagihan resmi (tidak boleh kurang bayar).\n` +
    `5. transaction_date & is_date_today: Ekstrak tanggal & waktu transaksi persis dari struk. "is_date_today" bernilai true HANYA jika tanggal di struk sama persis dengan hari ini (${todayStr}). Jika kemarin/lama/tidak terbaca, set false.\n` +
    `6. reference_id: Ekstrak penuh nomor transaksi/referensi dari struk (jika terpotong ke 2 baris seperti pada SeaBank, gabungkan semuanya tanpa spasi). Wajib >= 6 karakter.\n` +
    `7. suspected_fake: Periksa keaslian visual struk dengan cermat! Set true jika tampak hasil editan/manipulasi (font angka/nama berbeda ukuran atau ketajaman, kotak tempelan warna latar berbeda menutupi teks lama, tata letak tidak wajar, atau teks buram/dicoret secara mencurigakan).\n` +
    `8. is_valid: true HANYA JIKA is_payment_receipt=true, status="SUCCESS", is_dana_destination=true, recipient_match=true, is_date_today=true, is_amount_match=true, suspected_fake=false, dan reference_id valid.`;

  try {
    const rawAnswer = await askGemini(env, {
      prompt: "Analisis struk pembayaran ini secara sangat ketat, ekstrak seluruh field persis seperti pada gambar, dan berikan output JSON valid.",
      systemPrompt,
      media: {
        bytes: fileBytes,
        mimeType: mimeType || "image/jpeg"
      }
    });

    return extractJsonFromText(rawAnswer);
  } catch (e) {
    console.error("Gagal askGemini saat verifyPaymentReceiptWithAI:", e);
    return null;
  }
}

async function handleIncomingPaymentReceipt(env, chatId, userId, user, admin, message, userTz) {
  try {
    const danaConfig = await getDanaConfig(env);
    if (!danaConfig.enabled) return false;

    // 1. Cek apakah ada file foto atau dokumen gambar
    let fileId = null;
    let mimeType = "image/jpeg";
    if (message.photo?.length) {
      fileId = message.photo[message.photo.length - 1].file_id;
    } else if (message.document && (message.document.mime_type || "").startsWith("image/")) {
      fileId = message.document.file_id;
      mimeType = message.document.mime_type || "image/jpeg";
    }

    if (!fileId) return false;

    // Cek user state atau caption
    const userStateRow = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(`user_state_${userId}`).first();
    const userState = userStateRow?.value || "";
    const isExplicitReceiptAwaiting = userState.startsWith("awaiting_dana_receipt_");

    // Cari transaksi pending aktif dalam 1 jam terakhir dari pengguna ini di Telegram
    let pendingTrans = null;
    try {
      pendingTrans = await env.DB.prepare(`
        SELECT * FROM transactions
        WHERE user_id = ? AND platform = 'telegram' AND status = 'PENDING'
          AND transaction_type IN ('QUOTA', 'CATALOG_ORDER', 'INVOICE', 'PRODUCT', 'WEB_ORDER')
          AND created_at >= datetime('now', '-1 hour')
        ORDER BY created_at DESC LIMIT 1
      `).bind(userId).first();
    } catch {}

    // DIKUNCI KHUSUS untuk pengguna yang memiliki transaksi PENDING aktif dalam 1 jam terakhir saja!
    if (!pendingTrans) {
      if (isExplicitReceiptAwaiting) {
        await clearAllUserStates(env, userId);
        await sendText(env, chatId,
          "⚠️ *Tidak Ada Pesanan Aktif (Kedaluwarsa > 1 Jam)*\n\n" +
          "Verifikasi bukti transfer hanya berlaku untuk transaksi yang dibuat dalam *1 jam terakhir*.\n\n" +
          "Silakan buat pesanan baru melalui menu /topup terlebih dahulu sebelum mengirimkan bukti transfer.",
          { parse_mode: "Markdown" }
        );
        return true;
      }
      return false;
    }

    const packages = await getQuotaPackages(env);
    const allowedAmounts = packages.map(p => Number(p.price));
    const effectiveTz = userTz || "Asia/Jakarta";
    const todayDateStr = new Intl.DateTimeFormat("id-ID", {
      timeZone: effectiveTz,
      day: "numeric",
      month: "long",
      year: "numeric"
    }).format(new Date());

    let pendingLabel = null;
    try {
      const pParsed = JSON.parse(pendingTrans.items_json || "{}");
      pendingLabel = pParsed.package || pParsed.orderTitle || pParsed.appName || pParsed.description || null;
    } catch {}

    const expectedOptions = {
      expectedAmount: Number(pendingTrans.amount),
      packageLabel: pendingLabel,
      allowedAmounts,
      todayDate: todayDateStr
    };

    // Kirim feedback bahwa sistem sedang membaca gambar
    await telegram(env, "sendChatAction", { chat_id: chatId, action: "typing" });

    const file = await getTelegramFile(env, fileId);
    if (!file || !file.bytes) return false;

    const analysis = await verifyPaymentReceiptWithAI(env, file.bytes, mimeType, danaConfig, expectedOptions);
    if (!analysis) return false;

    // Jika BUKAN struk pembayaran sama sekali dan pengguna tidak sedang dalam mode upload struk:
    if (!analysis.is_payment_receipt) {
      if (isExplicitReceiptAwaiting) {
        await sendText(env, chatId,
          "⚠️ *Gambar yang dikirim tidak terdeteksi sebagai bukti transfer pembayaran.*\n\n" +
          "Mohon kirimkan tangkapan layar (screenshot) struk bukti pembayaran DANA Anda yang jelas.\n" +
          "Ketik /cancel jika ingin membatalkan.",
          { parse_mode: "Markdown" }
        );
        return true;
      }
      return false;
    }

    // Jika ini adalah struk bukti pembayaran:
    await ensureReceiptVerificationsTable(env);
    await clearAllUserStates(env, userId);

    // 1. Cek Indikasi Manipulasi / Struk Palsu
    if (analysis.suspected_fake === true) {
      await broadcastToAdmins(env,
        `🚨 *PERINGATAN ANTI-FRAUD (TELEGRAM): STRUK TERINDIKASI MANIPULASI!* ⚠️\n\n` +
        `• *Pengirim:* *${user.first_name || "Pengguna"}* (\`${userId}\`)\n` +
        `• *Invoice:* \`${pendingTrans.invoice_number}\`\n` +
        `• *Alasan:* ${analysis.fake_reason || "Indikasi editan/manipulasi visual pada struk"}`,
        { parse_mode: "Markdown" }
      );
      await sendText(env, chatId,
        `⛔ *Bukti Pembayaran Ditolak Sistem Keamanan*\n\n` +
        `Sistem mendeteksi kejanggalan pada gambar bukti transfer (${analysis.fake_reason || "gambar tidak asli / belum selesai"}).\n\n` +
        `Mohon kirimkan tangkapan layar asli langsung dari aplikasi bank/DANA tanpa diedit.`,
        { parse_mode: "Markdown" }
      );
      return true;
    }

    // 2. Cek Anti-Fraud / Duplikasi Nomor Referensi
    const refCheck = isValidReferenceIdStrict(analysis.reference_id);
    if (!refCheck.ok) {
      await sendText(env, chatId,
        "⚠️ *Nomor Referensi Transaksi Tidak Terbaca*\n\n" +
        "AI tidak dapat mendeteksi nomor referensi atau ID transaksi yang sah dan jelas pada struk ini.\n\n" +
        "Pastikan seluruh bagian struk terlihat jelas, tidak terpotong, dan tidak buram.",
        { parse_mode: "Markdown" }
      );
      return true;
    }
    const cleanRef = refCheck.cleanRef;

    const existingRef = await env.DB.prepare("SELECT * FROM receipt_verifications WHERE reference_id = ?").bind(cleanRef).first();
    if (existingRef) {
      await sendText(env, chatId,
        `⛔ *Bukti Pembayaran Sudah Pernah Digunakan!*\n\n` +
        `• *No. Referensi:* \`${cleanRef}\`\n` +
        `• *Nominal:* *Rp ${Number(analysis.amount || 0).toLocaleString("id-ID")}*\n\n` +
        `Sistem mencatat bahwa bukti pembayaran ini sudah pernah diverifikasi sebelumnya pada sistem kami. Setiap struk pembayaran hanya dapat digunakan satu kali.\n\n` +
        `Jika Anda merasa ini kekeliruan, silakan hubungi admin bot.`,
        { parse_mode: "Markdown" }
      );
      return true;
    }

    // 3. Validasi Status Transaksi (WAJIB SUCCESS)
    if (analysis.status !== "SUCCESS") {
      const statusIndo = analysis.status === "PENDING" ? "Tertunda / Masih Diproses" : (analysis.status === "FAILED" ? "Gagal / Dibatalkan" : "Tidak Valid");
      await sendText(env, chatId,
        `⚠️ *Status Transaksi Belum Berhasil*\n\n` +
        `• *Status Terdeteksi:* *${statusIndo}*\n` +
        `• *Keterangan:* ${analysis.rejection_reason || "Transaksi belum berstatus 'Berhasil' di aplikasi DANA/bank."}\n\n` +
        `Pastikan transaksi transfer Anda telah selesai dan berstatus *Berhasil* sebelum mengirimkan bukti bayar.`,
        { parse_mode: "Markdown" }
      );
      return true;
    }

    // 4. Validasi Tanggal Transaksi (Wajib Hari Ini — Cek AI + Parser Deterministik)
    const dateCheck = isReceiptDateTodayStrict(analysis.transaction_date, effectiveTz);
    const isDateValid = dateCheck.parsed ? dateCheck.ok : (analysis.is_date_today === true && Boolean(analysis.transaction_date));
    if (!isDateValid || analysis.is_date_today === false) {
      await sendText(env, chatId,
        `❌ *Bukti Transfer Sudah Kedaluwarsa*\n\n` +
        `• *Tanggal di Struk:* ${analysis.transaction_date || "Tidak terbaca / bukan hari ini"}\n` +
        `• *Tanggal Hari Ini:* ${todayDateStr}\n\n` +
        `Sistem hanya menerima bukti transfer yang dilakukan pada hari ini (${todayDateStr}). Transaksi dari hari kemarin atau waktu yang lalu tidak dapat digunakan.`,
        { parse_mode: "Markdown" }
      );
      return true;
    }

    // 5. Validasi Penerima & Saluran DANA (SANGAT KETAT — Mendukung Pola Sensor Resmi Bank/DANA)
    const recipientCheck = verifyDanaRecipientStrict(analysis, danaConfig);
    if (!recipientCheck.ok) {
      await sendText(env, chatId,
        `❌ *Rekening Tujuan Tidak Sesuai*\n\n` +
        `• *Tujuan di Struk:* ${analysis.recipient_name || "-"} (${analysis.recipient_number || analysis.payment_method || "-"})\n` +
        `• *Rekening Resmi Bot:* Akun DANA *${danaConfig.name}* (\`${danaConfig.number}\`)\n\n` +
        `Pembayaran harus ditujukan ke akun DANA resmi bot di atas (bukan transfer ke rekening bank biasa atau e-wallet lain). Silakan periksa kembali transaksi Anda.`,
        { parse_mode: "Markdown" }
      );
      return true;
    }

    // 6. Validasi Nominal Transfer Ketat (Tanpa Toleransi Kurang Bayar)
    const expectedAmt = Number(pendingTrans.amount || 0);
    const amtCheck = matchReceiptAmountStrict(analysis, expectedAmt);
    const amountTransferred = amtCheck.amount;
    if (amountTransferred < 1000) {
      await sendText(env, chatId,
        `⚠️ *Nominal Transfer Tidak Terbaca*\n\n` +
        `AI tidak dapat membaca jumlah nominal transfer pada gambar yang Anda kirimkan.\n` +
        `Mohon kirimkan screenshot bukti transfer yang lebih jelas dan tidak terpotong.`,
        { parse_mode: "Markdown" }
      );
      return true;
    }

    if (!amtCheck.ok) {
      const pendingPkgName = pendingLabel || "Paket Kuota";
      await sendText(env, chatId,
        `❌ *Nominal Bukti Transfer Tidak Sesuai Tagihan*\n\n` +
        `• *No. Invoice:* \`${pendingTrans.invoice_number}\`\n` +
        `• *Pesanan:* *${pendingPkgName}*\n` +
        `• *Tagihan Invoice:* *Rp ${expectedAmt.toLocaleString("id-ID")}*\n` +
        `• *Terdeteksi di Struk:* *Rp ${amountTransferred.toLocaleString("id-ID")}*\n\n` +
        `Nominal yang Anda transfer tidak sesuai dengan jumlah tagihan invoice di atas (tidak boleh kurang bayar). Sistem menolak bukti transfer ini demi keamanan data transaksi.\n\n` +
        `💡 Ketik /topup jika Anda ingin membuat pesanan paket baru yang sesuai.`,
        { parse_mode: "Markdown" }
      );
      return true;
    }

    // 7. Tentukan Target Invoice & Fulfill Transaksi
    const targetInvoice = pendingTrans.invoice_number;
    let quotaToAdd = 50;
    let packageLabel = pendingLabel || "50 Kuota Pesan AI";
    try {
      const itemObj = JSON.parse(pendingTrans.items_json || "{}");
      if (itemObj.quota) quotaToAdd = Number(itemObj.quota);
      if (itemObj.package) packageLabel = itemObj.package;
    } catch {}

    // Fulfill transaksi (dengan skipNotification agar tidak ada balasan ganda)
    await fulfillTransaction(env, targetInvoice, `DANA Transfer AI (${cleanRef})`, { skipNotification: true });

    // Catat ke tabel receipt_verifications untuk proteksi anti-fraud
    const recordRef = cleanRef;
    await env.DB.prepare(`
      INSERT INTO receipt_verifications (id, reference_id, invoice_number, user_id, platform, amount, raw_ai_response)
      VALUES (?, ?, ?, ?, 'telegram', ?, ?)
      ON CONFLICT(reference_id) DO NOTHING
    `).bind(
      crypto.randomUUID(),
      recordRef,
      targetInvoice,
      userId,
      amountTransferred,
      JSON.stringify(analysis)
    ).run().catch(() => {});

    // Ambil status sisa kuota terbaru
    const effective = await getEffectiveUserLimit(env, userId);
    const totalQuotaDisplay = (effective.isUnlimited || effective.limit === -1)
      ? "Unlimited / Tanpa Batas (Admin)"
      : `${effective.limit} Pesan`;

    await sendText(env, chatId,
      `🎉 *BUKTI PEMBAYARAN TERVERIFIKASI RESMI!* 💎\n\n` +
      `AI telah memverifikasi bukti pembayaran Anda dengan sukses:\n\n` +
      `• *No. Invoice:* \`${targetInvoice}\`\n` +
      `• *No. Referensi / Trx:* \`${recordRef}\`\n` +
      `• *Penerima:* *${danaConfig.name}* (\`${danaConfig.number}\`)\n` +
      `• *Nominal Transfer:* *Rp ${amountTransferred.toLocaleString("id-ID")}*\n` +
      `• *Paket:* ${packageLabel}\n` +
      `• *Bonus Kuota:* *+${quotaToAdd} Pesan AI*\n` +
      `• *Total Kuota Tersedia:* *${totalQuotaDisplay}*\n` +
      `• *Status:* ✅ *LUNAS & AKTIF*\n\n` +
      `🚀 Kuota pesan Anda telah ditambahkan tanpa masa kadaluarsa dan langsung dapat digunakan sekarang juga. Terima kasih atas dukungan Anda! 🙏`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Mulai Chat dengan AI", callback_data: "menu_home" }],
            [{ text: "📊 Periksa Sisa Kuota", callback_data: "menu_home" }]
          ]
        }
      }
    );

    return true;
  } catch (err) {
    console.error("Error pada handleIncomingPaymentReceipt:", err);
    return false;
  }
}

async function sendAdminDanaMenu(env, chatId) {
  const danaConfig = await getDanaConfig(env);
  let totalVerif = 0;
  let totalAmount = 0;
  try {
    const stats = await env.DB.prepare("SELECT COUNT(*) as cnt, SUM(amount) as total FROM receipt_verifications").first();
    totalVerif = stats?.cnt || 0;
    totalAmount = stats?.total || 0;
  } catch {}

  const statusBadge = danaConfig.enabled ? "🟢 Aktif (AI Gemini Vision)" : "🔴 Dinonaktifkan";

  const text =
    `📱 *Pengaturan Rekening DANA & Verifikasi AI*\n\n` +
    `Fitur ini memungkinkan pembeli mentransfer pembayaran langsung ke akun DANA Anda, mengirimkan screenshot bukti bayar, dan diverifikasi otomatis oleh AI Gemini untuk penambahan kuota instan.\n\n` +
    `• *Nomor Akun DANA:* \`${danaConfig.number}\`\n` +
    `• *Nama Penerima:* *${danaConfig.name}*\n` +
    `• *Status Verifikasi AI:* ${statusBadge}\n` +
    `• *Total Verifikasi AI Berhasil:* *${totalVerif} transaksi* (Rp ${Number(totalAmount).toLocaleString("id-ID")})\n\n` +
    `*Perintah Cepat via Chat:*\n` +
    `• \`/setdana <NOMOR> <NAMA>\`\n` +
    `  _Contoh:_ \`/setdana 085318766057 Muhdir Abdillah\`\n` +
    `• \`/dana\` — Tampilkan info rekening DANA`;

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "✏️ Ubah Nomor DANA", callback_data: "dana_set_num" },
          { text: "✏️ Ubah Nama Penerima", callback_data: "dana_set_name" }
        ],
        [
          { text: danaConfig.enabled ? "⏸️ Nonaktifkan Verifikasi AI" : "▶️ Aktifkan Verifikasi AI", callback_data: "dana_toggle_ai" },
          { text: "📋 Riwayat Verifikasi AI", callback_data: "dana_list_verif" }
        ],
        [
          { text: "👑 Panel Admin", callback_data: "menu_admin" },
          { text: "🏠 Menu Utama", callback_data: "menu_home" }
        ]
      ]
    }
  });
}

function renderCheckoutHtml(trans, dokuConfig, origin) {
  const amountFormatted = Number(trans?.amount || 0).toLocaleString("id-ID");
  const isPending = trans?.status === "PENDING";
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Pembayaran Invoice ${trans?.invoice_number || ""}</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>body { font-family: 'Plus Jakarta Sans', sans-serif; }</style>
</head>
<body class="bg-slate-50 text-slate-800 min-h-screen flex items-center justify-center p-4">
  <div class="max-w-md w-full bg-white rounded-2xl shadow-xl border border-slate-100 overflow-hidden">
    <!-- Header -->
    <div class="bg-gradient-to-r from-red-600 to-rose-600 p-6 text-white text-center relative">
      <div class="inline-flex items-center gap-2 bg-white/20 backdrop-blur px-3 py-1 rounded-full text-xs font-semibold mb-2">
        <span>🛡️ Multimediatama Secure Payment</span>
        <span class="bg-amber-400 text-slate-900 px-1.5 py-0.5 rounded text-[10px] uppercase font-bold">${dokuConfig?.mode || "SANDBOX"}</span>
      </div>
      <h1 class="text-xl font-bold">Multimediatama Checkout</h1>
      <p class="text-xs text-rose-100 mt-1">Invoice: <span class="font-mono">${trans?.invoice_number || "-"}</span></p>
    </div>

    <!-- Content -->
    <div class="p-6 space-y-6">
      <!-- Total Tagihan -->
      <div class="text-center bg-slate-50 p-4 rounded-xl border border-slate-100">
        <span class="text-xs text-slate-500 uppercase tracking-wider font-semibold">Total Tagihan</span>
        <div class="text-3xl font-extrabold text-slate-900 mt-1">Rp ${amountFormatted}</div>
        <div class="mt-2 text-xs text-slate-600">
          Pesanan: <span class="font-medium text-slate-800">${trans?.transaction_type === "CATALOG_ORDER" ? "Katalog WhatsApp" : (trans?.transaction_type === "QUOTA" ? "Topup Kuota AI" : "Tagihan Layanan")}</span>
        </div>
      </div>

      <!-- Info Pelanggan -->
      <div class="text-sm space-y-2 border-y border-slate-100 py-3">
        <div class="flex justify-between">
          <span class="text-slate-500">Nama Pelanggan</span>
          <span class="font-semibold text-slate-800">${trans?.customer_name || "Pelanggan"}</span>
        </div>
        <div class="flex justify-between">
          <span class="text-slate-500">Nomor / Kontak</span>
          <span class="font-semibold text-slate-800">${trans?.customer_phone || trans?.user_id || "-"}</span>
        </div>
        <div class="flex justify-between">
          <span class="text-slate-500">Status</span>
          <span class="inline-flex items-center gap-1 font-semibold ${trans?.status === "SUCCESS" ? "text-emerald-600" : "text-amber-600"}">
            ${trans?.status === "SUCCESS" ? "✅ LUNAS" : "⏳ Menunggu Pembayaran"}
          </span>
        </div>
      </div>

      <!-- Metode Pembayaran Multimediatama -->
      <div>
        <span class="text-xs font-semibold text-slate-500 block mb-2 uppercase">Didukung Oleh Multimediatama:</span>
        <div class="grid grid-cols-4 gap-2 text-center text-xs font-medium text-slate-700">
          <div class="p-2 border rounded-lg bg-slate-50">QRIS</div>
          <div class="p-2 border rounded-lg bg-slate-50">BCA VA</div>
          <div class="p-2 border rounded-lg bg-slate-50">Mandiri</div>
          <div class="p-2 border rounded-lg bg-slate-50">BRI VA</div>
          <div class="p-2 border rounded-lg bg-slate-50">GoPay</div>
          <div class="p-2 border rounded-lg bg-slate-50">OVO</div>
          <div class="p-2 border rounded-lg bg-slate-50">DANA</div>
          <div class="p-2 border rounded-lg bg-slate-50">Alfamart</div>
        </div>
      </div>

      ${isPending ? `
      <!-- Tombol Aksi Simulasi / Pembayaran -->
      <div class="space-y-3 pt-2">
        <button id="payBtn" onclick="simulatePay()" class="w-full py-3.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-lg shadow-emerald-600/30 transition flex items-center justify-center gap-2">
          <span>⚡ Selesaikan Pembayaran (Instant Test)</span>
        </button>
        <p class="text-[11px] text-center text-slate-400">Dalam mode Sandbox/Demo, Anda dapat mengklik tombol di atas untuk menguji proses verifikasi otomatis secara langsung.</p>
      </div>
      ` : `
      <div class="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-center text-emerald-800">
        <div class="text-2xl mb-1">🎉</div>
        <div class="font-bold">Pembayaran Telah Lunas!</div>
        <div class="text-xs text-emerald-700 mt-1">Konfirmasi telah otomatis dikirimkan ke chat WhatsApp / Telegram Anda.</div>
      </div>
      `}
    </div>

    <!-- Footer -->
    <div class="p-4 bg-slate-50 border-t border-slate-100 text-center text-xs text-slate-400">
      &copy; 2026 Multimediatama Ai Bot &bull; Powered by Multimediatama Payment Gateway
    </div>
  </div>

  <script>
    async function simulatePay() {
      const btn = document.getElementById('payBtn');
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '⏳ Memproses Verifikasi...';
      }
      try {
        const resp = await fetch('${origin}/payment/checkout/simulate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ invoice_number: '${trans?.invoice_number || ""}' })
        });
        const res = await resp.json();
        if (res.ok) {
          window.location.href = '${origin}/payment/success?inv=${encodeURIComponent(trans?.invoice_number || "")}';
        } else {
          alert('Gagal: ' + (res.error || 'Terjadi kesalahan'));
          if (btn) { btn.disabled = false; btn.innerHTML = '⚡ Selesaikan Pembayaran'; }
        }
      } catch (e) {
        alert('Gagal menghubungi server: ' + e.message);
        if (btn) { btn.disabled = false; btn.innerHTML = '⚡ Selesaikan Pembayaran'; }
      }
    }
  </script>
</body>
</html>`;
}

function renderSuccessHtml(trans, matchedProduct = null) {
  const amountFormatted = Number(trans?.amount || 0).toLocaleString("id-ID");
  const isQuota = trans?.transaction_type === "QUOTA";

  let quotaLabel = "Kuota Pesan AI";
  if (isQuota) {
    if (trans.items_json) {
      try {
        const itemObj = JSON.parse(trans.items_json);
        if (itemObj.package) quotaLabel = itemObj.package;
        else if (itemObj.quota) quotaLabel = `${itemObj.quota} Kuota Pesan AI`;
      } catch {}
    }
    if (quotaLabel === "Kuota Pesan AI") {
      const amt = Number(trans?.amount || 0);
      quotaLabel = amt >= 25000 ? "👑 Paket Sultan (500 Pesan AI)" : (amt >= 10000 ? "🚀 Paket Populer (150 Pesan AI)" : "📦 Paket Hemat (50 Pesan AI)");
    }
  }

  const dlUrl = (!isQuota && matchedProduct?.file_url) ? normalizeDownloadUrl(matchedProduct.file_url) : "";
  const productName = isQuota ? quotaLabel : (matchedProduct?.product_name || (trans?.transaction_type === "CATALOG_ORDER" ? "Pesanan Katalog WhatsApp" : "Layanan Digital"));

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Pembayaran Sukses - ${trans?.invoice_number || "Lunas"}</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>body { font-family: 'Plus Jakarta Sans', sans-serif; }</style>
</head>
<body class="bg-slate-50 text-slate-800 min-h-screen flex items-center justify-center p-4">
  <div class="max-w-md w-full bg-white rounded-2xl shadow-xl border border-slate-100 p-8 text-center">
    <div class="w-20 h-20 ${isQuota ? "bg-blue-100 text-blue-600" : "bg-emerald-100 text-emerald-600"} rounded-full flex items-center justify-center text-4xl mx-auto mb-4">
      ${isQuota ? "💎" : "✓"}
    </div>
    <h1 class="text-2xl font-bold text-slate-900">${isQuota ? "Kuota AI Berhasil Aktif!" : "Pembayaran Berhasil!"}</h1>
    <p class="text-slate-500 text-sm mt-1">Terima kasih, transaksi Anda telah sukses diverifikasi.</p>

    <div class="my-6 p-4 bg-slate-50 rounded-xl border border-slate-100 text-left text-sm space-y-2">
      <div class="flex justify-between">
        <span class="text-slate-500">No. Invoice</span>
        <span class="font-mono font-bold text-slate-800">${trans?.invoice_number || "-"}</span>
      </div>
      <div class="flex justify-between">
        <span class="text-slate-500">${isQuota ? "Paket Kuota" : "Produk"}</span>
        <span class="font-bold text-slate-800">${productName}</span>
      </div>
      <div class="flex justify-between">
        <span class="text-slate-500">Total Dibayar</span>
        <span class="font-bold text-emerald-600">Rp ${amountFormatted}</span>
      </div>
      <div class="flex justify-between">
        <span class="text-slate-500">Status</span>
        <span class="font-bold text-emerald-600">✅ LUNAS</span>
      </div>
    </div>

    ${isQuota ? `
    <div class="mb-6 p-4 bg-blue-50 border border-blue-200 rounded-xl text-left">
      <h3 class="text-sm font-bold text-blue-900 flex items-center gap-1.5 mb-1">
        <span>🚀</span> Kuota AI Siap Digunakan
      </h3>
      <p class="text-xs text-blue-700 leading-relaxed">
        Bonus kuota tambahan Anda telah otomatis diaktifkan di akun <b>${trans?.customer_name || "Pengguna"}</b> (${trans?.user_id || "-"}). Kuota ini tanpa batas waktu kedaluwarsa dan otomatis dipakai saat kuota harian gratis Anda habis.
      </p>
    </div>
    ` : ""}

    ${dlUrl ? `
    <div class="mb-6 p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-left">
      <h3 class="text-sm font-bold text-emerald-900 flex items-center gap-1.5 mb-1">
        <span>📦</span> Akses Berkas Siap Diunduh
      </h3>
      <p class="text-xs text-emerald-700 mb-3">
        Berkas produk Anda telah siap. Klik tombol di bawah ini untuk langsung mengunduh ke perangkat Anda:
      </p>
      <a href="${dlUrl}" download="${(matchedProduct.file_name || 'produk.zip').replace(/["\r\n\\]/g, '')}" target="_blank" rel="noopener noreferrer" class="block w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm rounded-lg text-center shadow-md shadow-emerald-600/20 transition">
        📥 Unduh Berkas Sekarang ${matchedProduct.file_name ? `(${matchedProduct.file_name})` : ""}
      </a>
      ${matchedProduct.message_template ? `
      <div class="mt-3 pt-3 border-t border-emerald-200/60 text-xs text-emerald-800">
        <span class="font-semibold">Catatan / Lisensi:</span><br>
        ${matchedProduct.message_template.replace(/\n/g, "<br>")}
      </div>` : ""}
    </div>` : ""}

    <p class="text-xs text-slate-500 mb-6">
      ${isQuota ? "Konfirmasi aktivasi kuota juga telah otomatis dikirimkan ke chat Telegram / WhatsApp Anda." : "Konfirmasi dan berkas fisik juga telah otomatis dikirimkan ke aplikasi WhatsApp / Telegram Anda."}
    </p>

    <button onclick="window.close()" class="w-full py-3 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-xl transition">
      Tutup Halaman
    </button>
  </div>
</body>
</html>`;
}

async function clearAllUserStates(env, userId) {
  try {
    if (env.DB) {
      await env.DB.prepare("DELETE FROM settings WHERE key IN (?, ?)").bind(`user_state_${userId}`, `admin_state_${userId}`).run();
    }
  } catch (e) {
    console.error("Gagal clear user states:", e);
  }
}

// --- WHATSAPP KEYWORD & REPLY MODE HELPERS ---
async function getWaReplyMode(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_reply_mode'").first();
      if (row?.value) return row.value;
    }
  } catch (e) {
    console.error("Gagal membaca wa_reply_mode:", e);
  }
  return "keyword_only"; // Default: Hanya balas kata kunci yang ditentukan
}

async function setWaReplyMode(env, mode) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('wa_reply_mode', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(mode).run();
    }
  } catch (e) {
    console.error("Gagal menyimpan wa_reply_mode:", e);
  }
}

async function getWaKeywords(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_keywords'").first();
      if (row?.value) {
        const parsed = JSON.parse(row.value);
        if (Array.isArray(parsed)) {
          return parsed.filter(item => (item.reply || "").trim().toUpperCase() !== "[TOKEN_ABM]");
        }
      }
    }
  } catch (e) {
    console.error("Gagal membaca wa_keywords:", e);
  }
  return [
    {
      keyword: "assalamualaikum",
      reply: "Waalaikumussalam"
    },
    {
      keyword: "tanya ai",
      reply: "[AI]"
    }
  ];
}

async function setWaKeywords(env, keywordsArray) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('wa_keywords', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(JSON.stringify(keywordsArray)).run();
    }
  } catch (e) {
    console.error("Gagal menyimpan wa_keywords:", e);
  }
}

async function getWaAiDisclaimer(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_ai_disclaimer'").first();
      if (row?.value !== undefined && row?.value !== null) {
        return row.value;
      }
    }
  } catch (e) {
    console.error("Gagal membaca wa_ai_disclaimer:", e);
  }
  return "_🤖 Pesan ini dibuat & dijawab secara otomatis oleh asisten AI._";
}

async function setWaAiDisclaimer(env, disclaimer) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('wa_ai_disclaimer', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(disclaimer).run();
    }
  } catch (e) {
    console.error("Gagal menyimpan wa_ai_disclaimer:", e);
  }
}

// --- WHATSAPP DOCUMENT ACCESS WHITELIST HELPERS ---
function normalizePhoneNumber(phone) {
  if (!phone) return "";
  let clean = String(phone).split("@")[0].split(":")[0].replace(/\D/g, "");
  if (clean.startsWith("0")) {
    clean = "62" + clean.slice(1);
  } else if (clean.startsWith("8")) {
    clean = "62" + clean;
  }
  return clean;
}

async function getWaConnectedPhone(env, session = "default") {
  try {
    if (env.DB) {
      const key = (session === "default") ? "wa_connected_phone" : `wa_connected_phone_${session}`;
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first();
      if (row?.value) return normalizePhoneNumber(row.value);
    }
  } catch (e) {
    console.error("Gagal membaca wa_connected_phone:", e);
  }
  return null;
}

async function getWaDocAllowedNumbers(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_doc_allowed_numbers'").first();
      if (row?.value) {
        const parsed = JSON.parse(row.value);
        if (Array.isArray(parsed)) {
          return parsed.map(item => {
            if (typeof item === "string") {
              return { phone: normalizePhoneNumber(item), name: "Pengguna" };
            }
            return {
              phone: normalizePhoneNumber(item.phone || item.number || ""),
              name: item.name || "Pengguna"
            };
          }).filter(x => Boolean(x.phone));
        }
      }
    }
  } catch (e) {
    console.error("Gagal membaca wa_doc_allowed_numbers:", e);
  }
  return [];
}

async function setWaDocAllowedNumbers(env, list) {
  try {
    if (env.DB) {
      const cleanedList = (list || []).map(item => {
        if (typeof item === "string") {
          return { phone: normalizePhoneNumber(item), name: "Pengguna" };
        }
        return {
          phone: normalizePhoneNumber(item.phone || item.number || ""),
          name: item.name || "Pengguna"
        };
      }).filter(x => Boolean(x.phone));

      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('wa_doc_allowed_numbers', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(JSON.stringify(cleanedList)).run();
    }
  } catch (e) {
    console.error("Gagal menyimpan wa_doc_allowed_numbers:", e);
  }
}

async function getAllWaConnectedPhones(env) {
  const phones = [];
  try {
    if (env.DB) {
      const rows = await env.DB.prepare("SELECT key, value FROM settings WHERE key LIKE 'wa_connected_phone%'").all();
      if (rows?.results) {
        for (const r of rows.results) {
          const norm = normalizePhoneNumber(r.value);
          if (norm && !phones.includes(norm)) phones.push(norm);
        }
      }
    }
  } catch {}
  return phones;
}

async function getAllWaConnectedLids(env) {
  const lids = [];
  try {
    if (env.DB) {
      const rows = await env.DB.prepare("SELECT key, value FROM settings WHERE key LIKE 'wa_connected_lid%'").all();
      if (rows?.results) {
        for (const r of rows.results) {
          const clean = String(r.value || "").replace(/\D/g, "");
          if (clean && !lids.includes(clean)) lids.push(clean);
        }
      }
    }
  } catch {}
  return lids;
}

async function isWaUserAllowedForDocs(env, fromPhone, incomingLid = null) {
  const cleanIncoming = normalizePhoneNumber(fromPhone);
  const cleanLid = incomingLid ? String(incomingLid).replace(/\D/g, "") : "";
  if (!cleanIncoming && !cleanLid) return false;

  // 1. Nomor-nomor bot WhatsApp yang terhubung otomatis diizinkan (admin sendiri)
  const connectedPhones = await getAllWaConnectedPhones(env);
  if (cleanIncoming && connectedPhones.includes(cleanIncoming)) return true;

  // Cek apakah LID cocok dengan salah satu bot WhatsApp yang terhubung
  const connectedLids = await getAllWaConnectedLids(env);
  if (cleanLid && connectedLids.includes(cleanLid)) return true;
  if (cleanIncoming && connectedLids.includes(cleanIncoming)) return true;

  // 2. Admin Phone dari Environment Variable jika ada
  if (env.ADMIN_PHONE && cleanIncoming) {
    const adminPhones = String(env.ADMIN_PHONE).split(",").map(p => normalizePhoneNumber(p));
    if (adminPhones.includes(cleanIncoming)) return true;
  }

  // 3. Nomor/LID yang terdaftar di whitelist database
  const allowedList = await getWaDocAllowedNumbers(env);
  return allowedList.some(item => {
    const p = normalizePhoneNumber(item.phone);
    if (cleanIncoming && p === cleanIncoming) return true;
    if (cleanLid && (item.phone === cleanLid || p === cleanLid)) return true;
    if (cleanIncoming && item.phone === cleanIncoming) return true;
    return false;
  });
}

async function sendAdminWaDocAccessMenu(env, chatId) {
  const allowed = await getWaDocAllowedNumbers(env);
  const connectedPhone = await getWaConnectedPhone(env);

  let text = "🔐 *Kelola Izin Akses Dokumen WhatsApp*\n\n" +
    "Fitur ini memastikan hanya nomor tertentu yang dapat mencari, meminta, dan mengunduh berkas fisik arsip dokumen bot di WhatsApp. Pengguna lain **tidak akan pernah dikirimi dokumen**.\n\n";

  text += `📱 *Nomor Bot Terhubung:* \`${connectedPhone ? "+" + connectedPhone : "(Belum terhubung)"}\` _(Otomatis diizinkan)_\n\n`;

  if (allowed.length === 0) {
    text += "⚠️ *Daftar Pengguna Diizinkan:*\n_Belum ada nomor tambahan yang didaftarkan. Saat ini hanya nomor bot/admin yang dapat meminta dokumen._\n\n";
  } else {
    text += `*Daftar Pengguna Diizinkan (${allowed.length}):*\n`;
    allowed.forEach((item, idx) => {
      text += `${idx + 1}. 👤 *${item.name || "Pengguna"}*: \`+${item.phone}\`\n`;
    });
    text += "\n";
  }

  text += "💡 *Panduan Perintah:*\n" +
    "• Tambah: `/addwadoc <nomor> | <nama>`\n" +
    "  _Contoh:_ `/addwadoc 08123456789 | Budi Staff`\n" +
    "• Hapus: `/delwadoc <nomor>`\n" +
    "  _Contoh:_ `/delwadoc 08123456789`\n" +
    "• Lihat: `/listwadoc`\n\n" +
    "Atau gunakan tombol di bawah:";

  const buttons = [
    [{ text: "➕ Tambah Nomor Izin", callback_data: "wa_add_doc_num" }],
    allowed.length > 0 ? [{ text: "🗑️ Hapus Nomor Izin", callback_data: "wa_del_doc_num_prompt" }] : [],
    [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }, { text: "👑 Panel Admin", callback_data: "menu_admin" }]
  ].filter(b => b.length > 0);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function sendAdminWaKeywordsMenu(env, chatId) {
  const mode = await getWaReplyMode(env);
  const keywords = await getWaKeywords(env);
  const disclaimer = await getWaAiDisclaimer(env);
  const isDisclaimerActive = disclaimer && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase()) && disclaimer.trim();

  let text = "📝 *Kelola Kata Kunci & Jawaban WhatsApp*\n\n";
  text += `🎯 *Mode Balasan:* ${mode === "keyword_only" ? "🔒 **Hanya Kata Kunci (Dibatasi)**" : "🤖 **Semua Pesan (AI Bebas)**"}\n`;
  text += `📢 *Keterangan Otomatis AI:* ${isDisclaimerActive ? `\n   ${disclaimer.trim()}` : "_(Nonaktif)_"}\n\n`;

  if (keywords.length === 0) {
    text += "⚠️ _Belum ada kata kunci terdaftar. Bot tidak akan membalas pesan apapun di WhatsApp jika dalam mode Hanya Kata Kunci._\n\n";
  } else {
    text += `*Daftar Kata Kunci Terdaftar (${keywords.length}):*\n`;
    keywords.forEach((item, idx) => {
      const isAi = (item.reply || "").trim().toUpperCase() === "[AI]";
      const isQuota = (item.reply || "").trim().toUpperCase() === "[KUOTA]";
      const replyDisplay = isAi ? "🤖 _[Dijawab AI Gemini]_" : (isQuota ? "📊 _[Cek Kuota Pengguna]_" : `"${item.reply}"`);
      text += `${idx + 1}. 🔑 \`${item.keyword}\`\n   💬 ${replyDisplay}\n`;
    });
    text += "\n";
  }

  text += "💡 *Panduan Aturan:*\n" +
    "• *Jawaban Teks:* Tulis balasan langsung (contoh: `Waalaikumussalam`).\n" +
    "• *Jawaban AI:* Tulis `[AI]` pada jawaban agar dibalas dengan kecerdasan Gemini.\n" +
    "• *Cek Kuota:* Tulis `[KUOTA]` pada jawaban agar bot membalas dengan status sisa kuota pengguna.\n" +
    "• *Kirim Berkas Arsip:* Tulis `[FILE:nama_berkas]` (contoh: `[FILE:brosur.pdf]`) agar bot langsung mengirim berkas fisik dokumen.\n" +
    "• *Mode Hanya Kata Kunci:* Jika pesan tidak cocok dengan kata kunci di atas, bot **TIDAK AKAN MEMBALAS SAMA SEKALI** (kecuali perintah cek kuota & permintaan berkas dokumen).\n" +
    "• *Keterangan Otomatis AI:* `/setwadisclaimer <teks>` untuk mengubah catatan kaki balasan AI (atau `/setwadisclaimer off`).\n\n" +
    "Anda juga dapat menggunakan perintah cepat:\n" +
    "`/setwakt <kata_kunci> | <jawaban>`\n" +
    "`/editwakt <kata_kunci> | <jawaban_baru>`\n" +
    "`/delwakt <kata_kunci>`\n" +
    "`/wamode <keyword|all>`\n" +
    "`/setwadisclaimer <teks>`";

  const buttons = [
    [{ text: "➕ Tambah Kata Kunci", callback_data: "wa_add_keyword" }],
    keywords.length > 0 ? [
      { text: "✏️ Edit Kata Kunci", callback_data: "wa_edit_keyword_prompt" },
      { text: "🗑️ Hapus Kata Kunci", callback_data: "wa_del_keyword_prompt" }
    ] : [],
    [{ text: "💬 Ubah Keterangan Otomatis", callback_data: "wa_set_disclaimer_prompt" }],
    [{ text: "🔄 Reset Kata Kunci Bawaan", callback_data: "wa_reset_keywords" }],
    [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }, { text: "👑 Panel Admin", callback_data: "menu_admin" }]
  ].filter(b => b.length > 0);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

// ==========================================
// INTEGRASI TOKEN ABM (KEMENDIKDASMEN)
// ==========================================

async function getAbmConfig(env) {
  try {
    const rows = await env.DB.prepare(`
      SELECT key, value FROM settings 
      WHERE key IN ('abm_username', 'abm_password', 'abm_school_name', 'abm_access_token', 'abm_token_expires_at', 'abm_restriction', 'abm_keywords')
    `).all();
    const map = {};
    for (const r of (rows.results || [])) {
      map[r.key] = r.value;
    }
    return {
      username: map.abm_username || "",
      password: map.abm_password || "",
      schoolName: map.abm_school_name || "SMAS PLUS PESANTREN AMANAH MUHAMMADIYAH",
      accessToken: map.abm_access_token || "",
      tokenExpiresAt: Number(map.abm_token_expires_at || 0),
      restriction: map.abm_restriction || "whitelist_only",
      keywords: map.abm_keywords || "token, token abm, minta token, tokenabm"
    };
  } catch (e) {
    console.error("Gagal membaca getAbmConfig:", e);
    return {
      username: "",
      password: "",
      schoolName: "SMAS PLUS PESANTREN AMANAH MUHAMMADIYAH",
      accessToken: "",
      tokenExpiresAt: 0,
      restriction: "whitelist_only",
      keywords: "token, token abm, minta token, tokenabm"
    };
  }
}

async function loginAbm(env, username, password) {
  const u = (username || "").trim();
  const p = (password || "").trim();
  if (!u || !p) return { ok: false, error: "Username dan Password tidak boleh kosong." };

  try {
    const res = await fetch("https://dashboard-abm.bppp.kemendikdasmen.go.id/v1/dashboard-pengawas-service/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: u, password: p }),
      signal: AbortSignal.timeout(15000)
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || Number(data.status_code) === 401 || !data.data?.token) {
      return { ok: false, error: data.message || "Username atau Password salah." };
    }

    const token = data.data.token;
    let schoolName = "";
    let tokenExp = Date.now() + 24 * 3600 * 1000;

    try {
      const parts = token.split(".");
      if (parts.length >= 2) {
        const payloadStr = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"));
        const payload = JSON.parse(payloadStr);
        if (payload.nama_sekolah || payload.nama_lembaga || payload.sekolah) {
          schoolName = payload.nama_sekolah || payload.nama_lembaga || payload.sekolah;
        } else if (payload.name || payload.nama) {
          schoolName = payload.name || payload.nama;
        }
        if (payload.exp) {
          tokenExp = payload.exp * 1000;
        }
      }
    } catch {}

    if (!schoolName) {
      schoolName = "SMAS PLUS PESANTREN AMANAH MUHAMMADIYAH";
    }

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES
        ('abm_username', ?),
        ('abm_password', ?),
        ('abm_school_name', ?),
        ('abm_access_token', ?),
        ('abm_token_expires_at', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(u, p, schoolName, token, String(tokenExp)).run();

    return { ok: true, token, schoolName };
  } catch (err) {
    return { ok: false, error: "Koneksi ke server ABM Kemendikdasmen gagal: " + err.message };
  }
}

async function fetchAbmToken(env, forceRefresh = false) {
  if (!forceRefresh) {
    try {
      const cached = await env.DB.prepare(`
        SELECT key, value FROM settings WHERE key IN ('abm_cached_token', 'abm_cached_expires_until', 'abm_school_name')
      `).all();
      const map = {};
      for (const r of (cached.results || [])) map[r.key] = r.value;
      const cToken = map.abm_cached_token;
      const cExpires = Number(map.abm_cached_expires_until || 0);
      if (cToken && cExpires > Date.now()) {
        const remainingSeconds = Math.max(1, Math.floor((cExpires - Date.now()) / 1000));
        return {
          ok: true,
          cached: true,
          token: cToken,
          expiresIn: remainingSeconds,
          schoolName: map.abm_school_name || "SMAS PLUS PESANTREN AMANAH MUHAMMADIYAH"
        };
      }
    } catch {}
  }

  const config = await getAbmConfig(env);
  if (!config.username || !config.password) {
    return { ok: false, error: "Akun operator ABM belum diatur oleh Administrator di Telegram (/abm)." };
  }

  let bearerToken = config.accessToken;
  if (!bearerToken || config.tokenExpiresAt <= Date.now()) {
    const loginRes = await loginAbm(env, config.username, config.password);
    if (!loginRes.ok) {
      return { ok: false, error: "Gagal login otomatis ke server ABM: " + loginRes.error };
    }
    bearerToken = loginRes.token;
  }

  async function callTokenView(token) {
    return await fetch("https://dashboard-abm.bppp.kemendikdasmen.go.id/v1/dashboard-pengawas-service/dashboard/tokenView", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15000)
    });
  }

  try {
    let res = await callTokenView(bearerToken);

    if (res.status === 401) {
      const relogin = await loginAbm(env, config.username, config.password);
      if (!relogin.ok) {
        return { ok: false, error: "Sesi login ABM kedaluwarsa dan gagal login ulang: " + relogin.error };
      }
      bearerToken = relogin.token;
      res = await callTokenView(bearerToken);
    }

    const data = await res.json().catch(() => ({}));
    if (Number(data.status_code) === 201) {
      return {
        ok: false,
        noSchedule: true,
        message: "Token belum tersedia atau tidak terdapat peserta ujian yang terjadwal untuk hari ini."
      };
    }

    if (!res.ok || !data.data?.token) {
      return {
        ok: false,
        error: data.message || "Gagal mendapatkan token ABM dari server Kemendikdasmen."
      };
    }

    const tokenNum = String(data.data.token).padStart(6, "0");
    const expiresIn = Number(data.data.expires_in || 0);
    const expireUntil = Date.now() + expiresIn * 1000;

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('abm_cached_token', ?), ('abm_cached_expires_until', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(tokenNum, String(expireUntil)).run();

    return {
      ok: true,
      token: tokenNum,
      expiresIn,
      schoolName: config.schoolName || "SMAS PLUS PESANTREN AMANAH MUHAMMADIYAH"
    };
  } catch (err) {
    return { ok: false, error: "Gagal mengambil token ABM: " + err.message };
  }
}

async function sendAdminAbmMenu(env, chatId) {
  const config = await getAbmConfig(env);
  const isConfigured = Boolean(config.username && config.password);
  const restrictionBadge = config.restriction === "public" ? "🌐 *Semua Pengguna WhatsApp*" : "🔒 *Hanya Nomor Whitelist (Guru/Proktor)*";

  let statusText =
    "🔑 *Integrasi Token ABM (Kemendikdasmen)*\n" +
    "Balai Pengelolaan Pengujian Pendidikan (BP3)\n\n" +
    `🏫 *Sekolah:* ${config.schoolName}\n` +
    `👤 *Username Operator:* ${isConfigured ? `\`${config.username.slice(0, 3)}***${config.username.slice(-2)}\`` : "⚠️ _Belum Diatur_"}\n` +
    `🔐 *Hak Akses WhatsApp:* ${restrictionBadge}\n` +
    `📝 *Kata Kunci Pemicu:* \`${config.keywords}\`\n\n`;

  if (!isConfigured) {
    statusText +=
      "⚠️ *Status: Akun Operator Belum Dikonfigurasi*\n\n" +
      "Klik tombol **⚙️ Atur Username & Password** di bawah untuk memasukkan akun operator sekolah Anda agar bot bisa mengambil token secara otomatis.";
  } else {
    const tokenRes = await fetchAbmToken(env, false);
    if (tokenRes.ok) {
      const minutes = Math.floor(tokenRes.expiresIn / 60);
      const seconds = tokenRes.expiresIn % 60;
      statusText +=
        `🟢 *Status Token Terkini:*\n` +
        `• Nomor Token: \`${tokenRes.token}\`\n` +
        `• Sisa Waktu: *${minutes} menit ${seconds} detik*\n` +
        `• Sumber Data: ${tokenRes.cached ? "⚡ Cache Bot" : "🌐 Live Server ABM"}\n\n` +
        "✅ Bot WhatsApp siap melayani permintaan token secara otomatis!";
    } else if (tokenRes.noSchedule) {
      statusText +=
        `🟡 *Status Token:* _Tidak ada jadwal ujian untuk hari ini_\n\n` +
        "Akun operator sudah terhubung, namun token hanya akan muncul pada hari pelaksanaan ujian.";
    } else {
      statusText +=
        `🔴 *Status Token:* Gagal mengambil token\n` +
        `Keterangan: ${tokenRes.error}\n\n` +
        "Gunakan tombol di bawah untuk menguji ulang atau memperbarui username dan password.";
    }
  }

  const buttons = [
    [{ text: "⚙️ Atur Username & Password", callback_data: "abm_set_creds" }],
    [{ text: "🔄 Tes Ambil Token Sekarang", callback_data: "abm_test_token" }],
    [{
      text: config.restriction === "public" ? "🔒 Batasi: Khusus Nomor Whitelist" : "🔓 Izinkan: Semua Pengguna WA",
      callback_data: "abm_toggle_restriction"
    }],
    ...(isConfigured ? [[{ text: "🗑️ Hapus Akun ABM", callback_data: "abm_clear_creds" }]] : []),
    [
      { text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" },
      { text: "👑 Panel Admin", callback_data: "menu_admin" }
    ]
  ];

  await sendText(env, chatId, statusText, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function isWaAdmin(env, fromPhone, incomingLid = null) {
  const cleanIncoming = normalizePhoneNumber(fromPhone);
  const cleanLid = incomingLid ? String(incomingLid).replace(/\D/g, "") : "";
  if (!cleanIncoming && !cleanLid) return false;

  const connectedPhones = await getAllWaConnectedPhones(env);
  if (cleanIncoming && connectedPhones.includes(cleanIncoming)) return true;

  const connectedLids = await getAllWaConnectedLids(env);
  if (cleanLid && connectedLids.includes(cleanLid)) return true;
  if (cleanIncoming && connectedLids.includes(cleanIncoming)) return true;

  if (env.ADMIN_PHONE && cleanIncoming) {
    const adminPhones = String(env.ADMIN_PHONE).split(",").map(p => normalizePhoneNumber(p));
    if (adminPhones.includes(cleanIncoming)) return true;
  }
  return false;
}

async function getWhatsAppQuotaReply(env, targetUserId, targetPhone, targetName, isAdminUser) {
  const userTz = "Asia/Jakarta";
  const todayStr = today(userTz);

  const row = await env.DB.prepare(
    "SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?"
  ).bind(targetUserId, todayStr).first();
  const count = Number(row?.message_count || 0);

  const effective = await getEffectiveUserLimit(env, targetUserId);
  const globalLimit = await getDailyLimit(env);
  const displayPhone = targetPhone ? (targetPhone.startsWith("+") ? targetPhone : `+${targetPhone}`) : targetName;

  let reply = "";
  if (isAdminUser || effective.isAdmin) {
    reply =
      `📊 *Status Kuota Pesan AI (WhatsApp)*\n\n` +
      `• 👤 *Nama Akun:* *${targetName}*\n` +
      `• 📱 *Nomor:* \`${displayPhone}\`\n` +
      `• 👑 *Status:* *Administrator*\n` +
      `• ♾️ *Batas Kuota:* Unlimited (Tanpa Batas)\n` +
      `• 💬 *Pesan Terkirim Hari Ini:* ${count} pesan\n` +
      `• 🌐 *Kuota Umum Bot:* ${globalLimit} pesan/hari\n` +
      `• ⏰ *Zona Waktu:* WIB (Asia/Jakarta)\n\n` +
      `✅ Akun administrator memiliki akses tanpa batas untuk melayani pelanggan.`;
  } else if (effective.isUnlimited) {
    reply =
      `📊 *Status Kuota Pesan AI (WhatsApp)*\n\n` +
      `• 👤 *Nama:* *${targetName}*\n` +
      `• 📱 *Nomor:* \`${displayPhone}\`\n` +
      `• 👑 *Batas Kuota:* *Unlimited (Tanpa Batas)*\n` +
      `• 💬 *Pesan Terpakai Hari Ini:* ${count} pesan\n` +
      `• ⏰ *Zona Waktu:* WIB (Asia/Jakarta)\n\n` +
      `✅ Akun Anda memiliki kuota khusus tanpa batas dari administrator.`;
  } else {
    const remainingDaily = Math.max(0, effective.baseLimit - count);
    const customTag = effective.isCustom ? " _(Khusus Personal)_" : "";
    let extraInfo = "";
    let totalRemaining = remainingDaily;

    if (effective.extraQuota > 0) {
      totalRemaining += effective.extraQuota;
      extraInfo = `• 💎 *Bonus Kuota Tambahan:* ${effective.extraQuota} pesan aktif\n`;
    }

    reply =
      `📊 *Status Kuota Pesan AI (WhatsApp)*\n\n` +
      `• 👤 *Nama:* *${targetName}*\n` +
      `• 📱 *Nomor:* \`${displayPhone}\`\n` +
      `• 📊 *Batas Kuota Harian:* ${effective.baseLimit} pesan/hari${customTag}\n` +
      `• 💬 *Pesan Terpakai Hari Ini:* ${count} pesan\n` +
      `• ⏳ *Sisa Kuota Harian:* ${remainingDaily} pesan\n` +
      extraInfo +
      (effective.extraQuota > 0 ? `• 🌟 *Total Sisa Kuota:* *${totalRemaining} pesan*\n` : "") +
      `• ⏰ *Zona Waktu:* WIB (Asia/Jakarta)\n` +
      `• 🔄 *Reset Harian:* Setiap pukul 00:00 WIB\n\n` +
      `💡 *Tips:* Ketik *topup* atau *beli kuota* jika Anda ingin menambah kuota pesan AI tanpa batas kedaluwarsa.`;
  }

  const disclaimer = await getWaAiDisclaimer(env);
  if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
    reply = `${reply.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
  }
  return reply;
}

async function recordWaMsgTrace(env, entry) {
  try {
    if (!env.DB) return;
    let list = [];
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_last_msg_trace'").first();
    if (row?.value) {
      try { list = JSON.parse(row.value); } catch {}
    }
    if (!Array.isArray(list)) list = [];
    list.push({ at: new Date().toISOString(), ...entry });
    if (list.length > 10) list = list.slice(-10);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('wa_last_msg_trace', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(JSON.stringify(list)).run();
  } catch {}
}

async function getWaMsgTrace(env) {
  try {
    if (!env.DB) return [];
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_last_msg_trace'").first();
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function handleWhatsAppMessage(env, payload, origin) {
  try {
    const effectivePhone = payload.realPhone || payload.from;
    const fromPhone = normalizePhoneNumber(effectivePhone);
    const incomingLid = payload.lid ? String(payload.lid).replace(/\D/g, "") : (String(payload.from || "").length >= 14 ? String(payload.from).replace(/\D/g, "") : null);
    const text = (payload.text || "").trim();
    const pushName = payload.name || "Pengguna WhatsApp";
    if (!fromPhone && !incomingLid) return null;
    if (!text && !payload.image) return null;

    const effectiveId = fromPhone || (incomingLid ? "lid_" + incomingLid : "guest");
    const waUserId = "wa:" + effectiveId;

    const replyMode = await getWaReplyMode(env);
    const keywords = await getWaKeywords(env);
    const waConfig = await getWaGatewayConfig(env);
    const isDocPermitted = await isWaUserAllowedForDocs(env, fromPhone, incomingLid);
    const workerOrigin = origin || "https://multimedia-ai-bot.info-sakahayang.workers.dev";
    const secretKey = waConfig.secret || "multimedia-wa-secret-2026";

    // Helper untuk pesan penolakan akses dokumen jika tidak diizinkan
    const getAccessDeniedReply = async () => {
      let displayId = fromPhone;
      if (fromPhone && fromPhone.length <= 13) {
        displayId = `+${fromPhone}`;
      } else if (incomingLid) {
        displayId = `ID Akun: ${incomingLid}`;
      } else {
        displayId = `ID: ${fromPhone}`;
      }
      let msg = `⛔ *Akses Dokumen Dibatasi*\n\n` +
        `Maaf ${pushName}, nomor/akun WhatsApp Anda (${displayId}) belum terdaftar sebagai pengguna yang diizinkan untuk mengakses atau mengunduh arsip dokumen bot.\n\n` +
        `Silakan hubungi administrator untuk meminta izin akses dokumen.`;
      const disclaimer = await getWaAiDisclaimer(env);
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        msg = `${msg.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
      }
      return msg;
    };

    // Helper untuk membuat respon berkas dokumen fisik
    const makeDocResponse = async (targetDoc, customCaption = "") => {
      const docId = targetDoc.id || ("gh:" + targetDoc.path);
      const downloadUrl = `${workerOrigin}/whatsapp/download?id=${encodeURIComponent(docId)}&secret=${encodeURIComponent(secretKey)}`;
      const fileName = targetDoc.file_name || targetDoc.name || "dokumen";
      const mimeType = targetDoc.mime_type || "application/octet-stream";

      let caption = customCaption || `📁 *Berkas Dokumen Ditemukan*\n\n📄 Nama: \`${fileName}\`\n` +
        (targetDoc.notes ? `📝 Catatan: ${targetDoc.notes}\n` : "");

      const disclaimer = await getWaAiDisclaimer(env);
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        caption = `${caption.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
      }

      return {
        reply: caption,
        file: {
          url: downloadUrl,
          fileName,
          mimeType,
          caption
        }
      };
    };

    // 0. Penanganan Pesanan Katalog WhatsApp (Cart Order / Direct Product Message)
    if (payload.order) {
      const order = payload.order;
      let orderAmount = Number(order.amount || 0);
      let orderTitle = order.orderTitle || "Pesanan Katalog";

      // Jika nominal 0 atau belum ada harga di WA, coba cari produk digital yang cocok di database
      if (orderAmount <= 0 && env.DB) {
        const matchedProd = await findMatchingDigitalProduct(env, orderTitle);
        if (matchedProd && Number(matchedProd.price) > 0) {
          orderAmount = Number(matchedProd.price);
          orderTitle = matchedProd.product_name || orderTitle;
        }
      }

      const invoiceNumber = `INV-WA-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
      const waUserId = "wa:" + (fromPhone || incomingLid || effectivePhone);

      if (orderAmount > 0) {
        // Kasus 1: Pesanan katalog dengan harga > 0
        const danaConfig = await getDanaConfig(env);

        let paymentUrl = "";
        try {
          const dokuResult = await createDokuPaymentInvoice(env, {
            invoiceNumber,
            amount: orderAmount,
            customerName: pushName,
            customerPhone: fromPhone || effectivePhone,
            customerEmail: `${fromPhone || "customer"}@wa.multimedia.id`,
            description: `Pesanan: ${orderTitle}`,
            callbackUrl: `${workerOrigin}/payment/success?inv=${encodeURIComponent(invoiceNumber)}`
          }, workerOrigin);
          paymentUrl = dokuResult?.paymentUrl || "";
        } catch (dErr) {
          console.warn("Gagal createDokuPaymentInvoice untuk katalog:", dErr);
        }

        await env.DB.prepare(`
          INSERT INTO transactions (id, invoice_number, user_id, platform, customer_name, customer_phone, amount, status, transaction_type, items_json, payment_url)
          VALUES (?, ?, ?, 'whatsapp', ?, ?, ?, 'PENDING', 'CATALOG_ORDER', ?, ?)
        `).bind(
          crypto.randomUUID(),
          invoiceNumber,
          waUserId,
          pushName,
          fromPhone || effectivePhone,
          orderAmount,
          JSON.stringify(order),
          paymentUrl
        ).run();

        await broadcastToAdmins(env,
          `🛒 *PESANAN KATALOG BARU DARI WHATSAPP!*\n\n` +
          `• *No. Invoice:* \`${invoiceNumber}\`\n` +
          `• *Pelanggan:* *${pushName}* (\`+${fromPhone || effectivePhone}\`)\n` +
          `• *Pesanan:* ${orderTitle} (${order.itemCount} item)\n` +
          `• *Total Tagihan:* *Rp ${orderAmount.toLocaleString("id-ID")}*\n` +
          `• *Status:* ⏳ Menunggu Pembayaran Transfer DANA\n\n` +
          `Pelanggan telah menerima instruksi transfer DANA a.n. ${danaConfig.name} (\`${danaConfig.number}\`) untuk diverifikasi secara otomatis oleh AI.`
        );

        return (
          `🛍️ *Terima kasih atas pesanan Anda, Kak ${pushName}!* 🛍️\n\n` +
          `📦 *Rincian Pesanan:*\n` +
          `• *Produk:* ${orderTitle}\n` +
          `• *Jumlah:* ${order.itemCount} item\n` +
          `• *Total Tagihan:* *Rp ${orderAmount.toLocaleString("id-ID")}*\n` +
          `• *No. Invoice:* \`${invoiceNumber}\`\n\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `📱 *TRANSFER DANA (VERIFIKASI AI INSTAN)*\n` +
          `Kirim langsung ke akun DANA:\n` +
          `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
          `• *Atas Nama:* *${danaConfig.name}*\n` +
          `• *Nominal:* *Rp ${orderAmount.toLocaleString("id-ID")}*\n\n` +
          `📸 Kirim bukti transfer ke chat ini untuk verifikasi\n\n` +
          `_Setelah bukti transfer diverifikasi oleh AI, pesanan Anda akan otomatis diproses!_`
        );
      } else {
        // Kasus 2: Pesanan katalog dengan estimasi harga Rp 0 (belum ada harga di katalog)
        await broadcastToAdmins(env,
          `🛒 *PESANAN KATALOG BARU DARI WHATSAPP!*\n\n` +
          `• *Pelanggan:* *${pushName}* (\`+${fromPhone || effectivePhone}\`)\n` +
          `• *Pesanan:* ${orderTitle} (${order.itemCount} item)\n` +
          `• *Catatan:* ${order.note || "-"}\n` +
          `• *Estimasi Total:* *Rp 0* (Harga belum dicantumkan di katalog)\n\n` +
          `💡 *Kirimkan Tagihan ke Pelanggan:*\n` +
          `Gunakan perintah di bawah ini untuk membuat dan mengirim link tagihan ke WhatsApp pelanggan:\n` +
          `\`/tagih ${fromPhone || effectivePhone} <nominal> ${orderTitle}\``
        );

        return (
          `🛍️ *Halo Kak ${pushName}, pesanan katalog Anda telah kami terima!* 🛍️\n\n` +
          `📦 *Rincian Pesanan:*\n` +
          `• *Produk:* ${orderTitle}\n` +
          `• *Jumlah:* ${order.itemCount} item\n` +
          (order.note ? `• *Catatan:* ${order.note}\n` : "") +
          `• *Estimasi Total:* Menunggu konfirmasi toko\n\n` +
          `Tim kami sedang memeriksa ketersediaan produk dan akan segera mengirimkan total tagihan serta instruksi pembayaran resmi ke chat ini. Mohon ditunggu ya! 🙏`
        );
      }
    }

    // 0.05 Penanganan Pesanan / Tiket Masuk dari Website (apps.multimediatama.com)
    const isWebOrderTicket =
      /INQ-\d+-[A-Za-z0-9]+/i.test(text) ||
      (text.includes("MultiApps Solutions") && (text.includes("website") || text.includes("pesanan"))) ||
      (text.includes("pesanan/konsultasi") && /Tiket/i.test(text));

    if (isWebOrderTicket) {
      const ticketMatch = text.match(/(INQ-[\w-]+)/i);
      const ticketCode = ticketMatch ? ticketMatch[1].toUpperCase() : (`INQ-${Date.now().toString().slice(-6)}`);

      const appMatch = text.match(/(?:Aplikasi|Produk)\s*:\*?\s*([^\n\r]+)/i);
      const appNameRaw = appMatch ? appMatch[1].replace(/\*/g, "").trim() : "Software MultiApps";

      const nameMatch = text.match(/(?:Nama|Nama Lengkap)\s*:\*?\s*([^\n\r]+)/i);
      const customerName = nameMatch ? nameMatch[1].replace(/\*/g, "").trim() : pushName;

      const compMatch = text.match(/(?:Perusahaan|Bisnis)\s*:\*?\s*([^\n\r]+)/i);
      const company = compMatch ? compMatch[1].replace(/\*/g, "").trim() : "";

      await ensureDigitalProductsTable(env);
      // Sinkronkan harga live dari website katalog apps.multimediatama.com
      const liveApps = await syncWebsiteCatalogPrices(env).catch(() => []);
      const matchedProd = await findMatchingDigitalProduct(env, appNameRaw);
      const appTitle = matchedProd ? matchedProd.product_name : appNameRaw;

      // Cari harga produk yang sesuai:
      // 1. Dari liveApps hasil sinkronisasi website katalog
      // 2. Dari teks pesan WhatsApp jika ada (misal: "Harga: Rp 400.000")
      // 3. Dari database digital_products (matchedProd.price)
      let orderAmount = 0;

      if (liveApps.length > 0) {
        const q = appNameRaw.toLowerCase();
        const foundLive = liveApps.find(a => {
          const t = (a.title || "").toLowerCase();
          const s = (a.slug || "").toLowerCase();
          return t.includes(q) || q.includes(t) ||
            (q.includes("persuratan") && (t.includes("persuratan") || s.includes("persuratan"))) ||
            (q.includes("service") && (t.includes("service") || s.includes("service"))) ||
            (q.includes("laundry") && (t.includes("laundry") || s.includes("laundry")));
        });
        if (foundLive && Number(foundLive.price) > 0) {
          orderAmount = Number(foundLive.price);
        }
      }

      if (!orderAmount) {
        const priceMatch = text.match(/(?:Harga|Nominal|Total)\s*:\*?\s*Rp?\s*([\d.,]+)/i);
        if (priceMatch) {
          const pParsed = parseInt(priceMatch[1].replace(/\D/g, ""), 10);
          if (pParsed > 0) orderAmount = pParsed;
        }
      }

      if (!orderAmount && matchedProd && Number(matchedProd.price) > 0) {
        orderAmount = Number(matchedProd.price);
      }

      // Jika produk belum memiliki harga (status "Hubungi Kami"), berikan info penawaran resmi
      if (orderAmount <= 0) {
        await broadcastToAdmins(env,
          `🌐 *PERMINTAAN KONSULTASI / PENAWARAN APLIKASI WEBSITE!* 📋\n\n` +
          `• *No. Tiket:* \`${ticketCode}\`\n` +
          `• *Pelanggan:* *${customerName}* (\`+${fromPhone || effectivePhone}\`)\n` +
          (company ? `• *Perusahaan:* ${company}\n` : "") +
          `• *Aplikasi:* *${appTitle}*\n` +
          `• *Status:* ⏳ Menunggu Penawaran Toko (Hubungi Kami)\n\n` +
          `Aplikasi ini berstatus "Hubungi Kami" di website katalog.\n` +
          `Gunakan \`/tagih ${fromPhone || effectivePhone} <nominal> ${appTitle}\` untuk membuat tagihan resmi.`
        );

        return (
          `👋 *Halo Kak ${customerName}!* Terima kasih telah mengajukan pemesanan/konsultasi di website *MultiApps Solutions* (apps.multimediatama.com).\n\n` +
          `📋 *Rincian Permintaan:* \n` +
          `• *No. Tiket:* \`${ticketCode}\`\n` +
          `• *Aplikasi:* *${appTitle}*\n` +
          (company ? `• *Perusahaan / Instansi:* ${company}\n` : "") +
          `• *Status Harga:* *Hubungi Kami (Menunggu Penawaran)*\n\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `ℹ️ Harga untuk aplikasi ini belum dicantumkan secara langsung di katalog website (status: *Hubungi Kami*).\n\n` +
          `Tim kami sedang meninjau kebutuhan sistem Anda dan akan segera menghubungi Anda melalui chat ini untuk memberikan penawaran harga terbaik. Mohon ditunggu ya! 🙏`
        );
      }

      const formattedAmount = `Rp ${Number(orderAmount).toLocaleString("id-ID")}`;

      const danaConfig = await getDanaConfig(env);
      const invoiceNumber = ticketCode;

      // Cek apakah invoice sudah ada di database
      let existingTrans = await env.DB.prepare("SELECT * FROM transactions WHERE invoice_number = ?").bind(invoiceNumber).first();
      let paymentUrl = existingTrans?.payment_url || "";

      if (!existingTrans) {
        await env.DB.prepare(`
          INSERT INTO transactions (id, invoice_number, user_id, platform, customer_name, customer_phone, amount, status, transaction_type, items_json, payment_url)
          VALUES (?, ?, ?, 'whatsapp', ?, ?, ?, 'PENDING', 'PRODUCT', ?, ?)
        `).bind(
          crypto.randomUUID(),
          invoiceNumber,
          waUserId,
          customerName,
          fromPhone || effectivePhone,
          orderAmount,
          JSON.stringify({
            ticketCode,
            appName: appTitle,
            productCode: matchedProd?.product_code || appNameRaw,
            company,
            orderTitle: appTitle,
            amount: orderAmount,
            source: "website_apps_multimediatama"
          }),
          paymentUrl
        ).run();

        await broadcastToAdmins(env,
          `🌐 *PESANAN WEBSITE BARU (APPS.MULTIMEDIATAMA.COM)!* 🛍️\n\n` +
          `• *No. Tiket:* \`${ticketCode}\`\n` +
          `• *Pelanggan:* *${customerName}* (\`+${fromPhone || effectivePhone}\`)\n` +
          (company ? `• *Perusahaan:* ${company}\n` : "") +
          `• *Aplikasi:* *${appTitle}*\n` +
          `• *Total Tagihan:* *${formattedAmount}*\n` +
          `• *Status:* ⏳ Menunggu Pembayaran Transfer\n\n` +
          `Pelanggan telah menerima rincian tagihan & rekening pembayaran resmi di WhatsApp.`
        );
      } else if (existingTrans.status === "SUCCESS") {
        return (
          `✅ *Halo Kak ${customerName}, pesanan dengan No. Tiket ${ticketCode} sudah LUNAS!* 🎉\n\n` +
          `Produk *${appTitle}* telah berhasil diproses sebelumnya. Jika Anda membutuhkan berkasnya dikirimkan ulang, silakan hubungi admin kami. Terima kasih! 🙏`
        );
      }

      return (
        `👋 *Halo Kak ${customerName}!* Terima kasih telah mengajukan pesanan di website *MultiApps Solutions* (apps.multimediatama.com).\n\n` +
        `📋 *Rincian Pesanan:* \n` +
        `• *No. Tiket / Invoice:* \`${ticketCode}\`\n` +
        `• *Aplikasi:* *${appTitle}*\n` +
        (company ? `• *Perusahaan / Instansi:* ${company}\n` : "") +
        `• *Total Tagihan:* *${formattedAmount}*\n` +
        `• *Status:* ⏳ *MENUNGGU PEMBAYARAN*\n\n` +
        `━━━━━━━━━━━━━━━━━━\n` +
        `💳 *METODE PEMBAYARAN TRANSFER DANA (VERIFIKASI AI INSTAN)*\n` +
        `Kirim pembayaran Anda ke akun DANA resmi:\n` +
        `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
        `• *Atas Nama:* *${danaConfig.name}*\n` +
        `• *Nominal Transfer:* *${formattedAmount}*\n\n` +
        `━━━━━━━━━━━━━━━━━━\n` +
        `📸 *VERIFIKASI OTOMATIS & PENGIRIMAN SOURCE CODE:*\n` +
        `Setelah berhasil transfer, cukup *kirimkan foto/screenshot bukti transfer* Anda ke chat ini.\n\n` +
        `⚡ *Sistem AI akan otomatis memverifikasi pembayaran Anda dan langsung mengirimkan berkas fisik source code lengkap (.ZIP) ke chat WhatsApp ini!* 🙏`
      );
    }

    // 0.1 Penanganan Verifikasi Bukti Transfer DANA via WhatsApp
    const captionText = (payload.text || "").toLowerCase();
    const hasReceiptKeywords = /\b(bukti\s*(transfer|bayar|pembayaran)?|struk|transfer|pembayaran|sudah\s*bayar|sudah\s*transfer)\b/i.test(captionText);

    if (payload.image && payload.image.failed) {
      if (hasReceiptKeywords) {
        return (
          `⚠️ *Gambar bukti transfer terdeteksi, namun sistem gagal mengunduh berkas dari WhatsApp.*\n\n` +
          `Keterangan: ${payload.image.error || "Gagal memproses media"}\n\n` +
          `Mohon coba kirimkan ulang bukti bayar Anda sebagai foto biasa (bukan dokumen) dengan koneksi internet stabil.`
        );
      } else {
        return (
          `⚠️ *Gagal mengunduh gambar dari WhatsApp.*\n\n` +
          `Keterangan: ${payload.image.error || "Gagal memproses media"}\n\n` +
          `Silakan coba kirimkan ulang foto Anda dengan koneksi internet yang stabil.`
        );
      }
    }

    if (payload.image && payload.image.base64) {
      try {
        const danaConfig = await getDanaConfig(env);
        const waUserId = "wa:" + (fromPhone || incomingLid || effectivePhone);

        // 1. Cari transaksi pending terakhir dari pengguna ini di WhatsApp (dalam 1 jam terakhir saja)
        const pendingRows = await env.DB.prepare(`
          SELECT * FROM transactions
          WHERE (user_id = ? OR customer_phone = ? OR customer_phone = ? OR user_id = ?)
            AND platform = 'whatsapp'
            AND status = 'PENDING'
            AND transaction_type IN ('QUOTA', 'CATALOG_ORDER', 'INVOICE', 'PRODUCT', 'WEB_ORDER')
            AND created_at >= datetime('now', '-1 hour')
          ORDER BY created_at DESC LIMIT 5
        `).bind(waUserId, fromPhone, effectivePhone, fromPhone).all();

        const pendingList = pendingRows.results || [];
        const hasPendingOrder = pendingList.length > 0;

        // PENTING: Verifikasi bukti transfer DIKUNCI KHUSUS untuk pengguna yang benar-benar memiliki transaksi PENDING aktif dalam 1 jam terakhir saja!
        if (hasPendingOrder) {
          const packages = await getQuotaPackages(env);
          const quotaAmounts = packages.map(p => Number(p.price));
          const allAllowedAmounts = [...quotaAmounts];
          for (const pt of pendingList) {
            const ptAmt = Number(pt.amount || 0);
            if (ptAmt > 0 && !allAllowedAmounts.includes(ptAmt)) {
              allAllowedAmounts.push(ptAmt);
            }
          }

          const todayDateStr = new Intl.DateTimeFormat("id-ID", {
            timeZone: "Asia/Jakarta",
            day: "numeric",
            month: "long",
            year: "numeric"
          }).format(new Date());

          let primaryPending = pendingList[0] || null;
          let expectedAmount = primaryPending ? Number(primaryPending.amount) : null;
          let packageLabel = null;
          if (primaryPending) {
            try {
              const parsed = JSON.parse(primaryPending.items_json);
              packageLabel = parsed.orderTitle || parsed.package || parsed.description || null;
            } catch {}
            if (!packageLabel && primaryPending.description) {
              packageLabel = primaryPending.description;
            }
          }

          const expectedOptions = {
            expectedAmount: pendingList.length === 1 ? expectedAmount : null,
            packageLabel,
            allowedAmounts: allAllowedAmounts,
            todayDate: todayDateStr
          };

          const fileBytes = base64ToUint8Array(payload.image.base64);
          const mimeType = payload.image.mimeType || "image/jpeg";
          const analysis = await verifyPaymentReceiptWithAI(env, fileBytes, mimeType, danaConfig, expectedOptions);

          if (!analysis || !analysis.is_payment_receipt) {
            // HANYA berikan penolakan jika pengguna secara eksplisit menyebut bukti transfer
            if (hasReceiptKeywords) {
              return (
                `⚠️ *Gambar tidak terdeteksi sebagai bukti transfer pembayaran DANA.*\n\n` +
                `AI tidak menemukan rincian transaksi pembayaran yang sah pada gambar ini.\n\n` +
                `💡 *Panduan:*\n` +
                `• Pastikan gambar adalah screenshot struk bukti transfer atau m-banking yang jelas.\n` +
                `• Pastikan nama penerima (*${danaConfig.name}*), status berhasil, dan nominal transfer terlihat jelas.\n` +
                `• Kirimkan foto asli/screenshot tanpa terpotong.`
              );
            }
            // Jika bukan struk dan tidak ada kata kunci bukti bayar, biarkan lewat ke penanganan normal
          } else {
          await ensureReceiptVerificationsTable(env);

          // 1. Cek Indikasi Manipulasi / Struk Palsu
          if (analysis.suspected_fake === true) {
            await broadcastToAdmins(env,
              `🚨 *PERINGATAN ANTI-FRAUD (WA): STRUK TERINDIKASI MANIPULASI!* ⚠️\n\n` +
              `• *Pengirim:* *${pushName}* (\`+${fromPhone || effectivePhone}\`)\n` +
              `• *Alasan:* ${analysis.fake_reason || "Indikasi editan/manipulasi visual pada struk"}`
            );
            return (
              `⛔ *Bukti Pembayaran Ditolak Sistem Keamanan*\n\n` +
              `Sistem mendeteksi kejanggalan pada gambar bukti transfer (${analysis.fake_reason || "gambar tidak asli / belum selesai"}).\n\n` +
              `Mohon kirimkan tangkapan layar asli langsung dari aplikasi bank/DANA tanpa diedit.`
            );
          }

          // 2. Validasi Nomor Referensi / ID Transaksi (Ketat)
          const refCheck = isValidReferenceIdStrict(analysis.reference_id);
          if (!refCheck.ok) {
            return (
              `⚠️ *Nomor Referensi Transaksi Tidak Terbaca*\n\n` +
              `AI tidak dapat mendeteksi nomor referensi atau ID transaksi yang sah dan jelas pada struk ini.\n\n` +
              `Pastikan seluruh bagian struk (terutama No. Transaksi/Referensi) terlihat jelas, tidak terpotong, dan tidak buram.`
            );
          }
          const cleanRef = refCheck.cleanRef;

          const existingRef = await env.DB.prepare("SELECT * FROM receipt_verifications WHERE reference_id = ?").bind(cleanRef).first();
          if (existingRef) {
            await broadcastToAdmins(env,
              `⛔ *PERINGATAN: BUKTI PEMBAYARAN DUPLIKAT TERDETEKSI!* ⚠️\n\n` +
              `• *Pengirim:* *${pushName}* (\`+${fromPhone || effectivePhone}\`)\n` +
              `• *No. Referensi:* \`${cleanRef}\`\n` +
              `• *Nominal di Struk:* *Rp ${Number(analysis.amount || 0).toLocaleString("id-ID")}*\n\n` +
              `Sistem otomatis menolak bukti transfer ini karena nomor referensi sudah pernah digunakan sebelumnya.`
            );
            return (
              `⛔ *Bukti Pembayaran Sudah Pernah Digunakan!*\n\n` +
              `• *No. Referensi:* \`${cleanRef}\`\n` +
              `• *Nominal:* *Rp ${Number(analysis.amount || 0).toLocaleString("id-ID")}*\n\n` +
              `Sistem mencatat bahwa nomor referensi transaksi ini sudah pernah diverifikasi sebelumnya. Setiap bukti pembayaran hanya dapat digunakan satu kali.\n\n` +
              `Jika Anda merasa ini kekeliruan, silakan hubungi admin.`
            );
          }

          // 3. Validasi Status Transaksi (WAJIB SUCCESS)
          if (analysis.status !== "SUCCESS") {
            const statusIndo = analysis.status === "PENDING" ? "Tertunda / Masih Diproses" : (analysis.status === "FAILED" ? "Gagal / Dibatalkan" : "Tidak Valid");
            return (
              `⚠️ *Status Transaksi Belum Berhasil*\n\n` +
              `• *Status Terdeteksi:* *${statusIndo}*\n` +
              `• *Keterangan:* ${analysis.rejection_reason || "Transaksi belum berstatus 'Berhasil' di aplikasi DANA/bank."}\n\n` +
              `Pastikan transaksi transfer Anda telah selesai dan berstatus *Berhasil* sebelum mengirimkan bukti bayar.`
            );
          }

          // 4. Validasi Tanggal Transaksi (Wajib Hari Ini — Cek AI + Parser Deterministik)
          const dateCheck = isReceiptDateTodayStrict(analysis.transaction_date, "Asia/Jakarta");
          const isDateValid = dateCheck.parsed ? dateCheck.ok : (analysis.is_date_today === true && Boolean(analysis.transaction_date));
          if (!isDateValid || analysis.is_date_today === false) {
            return (
              `❌ *Bukti Transfer Sudah Kedaluwarsa*\n\n` +
              `• *Tanggal di Struk:* ${analysis.transaction_date || "Tidak terbaca / bukan hari ini"}\n` +
              `• *Tanggal Hari Ini:* ${todayDateStr}\n\n` +
              `Sistem hanya menerima bukti transfer yang dilakukan pada hari ini (${todayDateStr}). Transaksi dari hari kemarin atau waktu yang lalu tidak dapat digunakan.`
            );
          }

          // 5. Validasi Akun Penerima & Saluran DANA (SANGAT KETAT — Mendukung Pola Sensor Resmi Bank/DANA)
          const recipientCheck = verifyDanaRecipientStrict(analysis, danaConfig);
          if (!recipientCheck.ok) {
            await broadcastToAdmins(env,
              `❌ *PERINGATAN: BUKTI TRANSFER DITOLAK (REKENING TUJUAN TIDAK SESUAI)!* ⚠️\n\n` +
              `• *Pengirim:* *${pushName}* (\`+${fromPhone || effectivePhone}\`)\n` +
              `• *Tujuan di Struk:* ${analysis.recipient_name || "-"} (${analysis.recipient_number || analysis.payment_method || "-"})\n` +
              `• *Nominal:* *Rp ${Number(analysis.amount || 0).toLocaleString("id-ID")}*\n` +
              `• *No. Referensi:* \`${cleanRef}\`\n` +
              `• *Alasan Sistem:* \`${recipientCheck.reason}\`\n\n` +
              `Sistem otomatis menolak karena tujuan tidak sesuai akun DANA resmi bot (${danaConfig.number}).`
            );
            return (
              `❌ *Rekening Tujuan Tidak Sesuai*\n\n` +
              `• *Tujuan di Struk:* ${analysis.recipient_name || "-"} (${analysis.recipient_number || analysis.payment_method || "-"})\n` +
              `• *Rekening Resmi Bot:* Akun DANA *${danaConfig.name}* (\`${danaConfig.number}\`)\n\n` +
              `Pembayaran harus ditujukan ke akun DANA resmi bot di atas (bukan transfer ke rekening bank biasa atau e-wallet lain). Silakan periksa kembali transaksi Anda.`
            );
          }

          // 6. Validasi Nominal & Kesesuaian Tagihan Invoice (Ketat — Tanpa Toleransi Kurang Bayar)
          let amountTransferred = Math.round(Number(analysis.amount) || 0);
          if (amountTransferred < 1000) {
            return (
              `⚠️ *Nominal Transfer Tidak Terbaca*\n\n` +
              `AI tidak dapat membaca jumlah nominal transfer pada gambar yang Anda kirimkan.\n` +
              `Mohon kirimkan screenshot bukti transfer yang lebih jelas dan tidak terpotong.`
            );
          }

          let pendingTrans = null;
          if (pendingList.length > 0) {
            // Cocokkan persis dengan tagihan pending aktif (tanpa kurang bayar; handle biaya admin bank terpisah)
            for (const candTrans of pendingList) {
              const mAmt = matchReceiptAmountStrict(analysis, candTrans.amount);
              if (mAmt.ok) {
                pendingTrans = candTrans;
                amountTransferred = mAmt.amount;
                break;
              }
            }
            if (!pendingTrans) {
              const refPending = pendingList[0];
              const expectedAmt = Number(refPending.amount || 0);
              let pendingName = "Pesanan";
              try {
                const pObj = JSON.parse(refPending.items_json);
                if (pObj.orderTitle) pendingName = pObj.orderTitle;
                else if (pObj.package) pendingName = pObj.package;
                else if (pObj.description) pendingName = pObj.description;
              } catch {}

              await broadcastToAdmins(env,
                `❌ *PERINGATAN: BUKTI TRANSFER BEDA NOMINAL DITOLAK!* ⚠️\n\n` +
                `• *Pengirim:* *${pushName}* (\`+${fromPhone || effectivePhone}\`)\n` +
                `• *No. Invoice:* \`${refPending.invoice_number}\`\n` +
                `• *Pesanan:* ${pendingName}\n` +
                `• *Tagihan Asli:* *Rp ${expectedAmt.toLocaleString("id-ID")}*\n` +
                `• *Nominal di Struk:* *Rp ${amountTransferred.toLocaleString("id-ID")}*\n` +
                `• *No. Referensi:* \`${cleanRef}\``
              );

              return (
                `❌ *Nominal Bukti Transfer Tidak Sesuai Tagihan*\n\n` +
                `• *No. Invoice:* \`${refPending.invoice_number}\`\n` +
                `• *Pesanan:* *${pendingName}*\n` +
                `• *Tagihan Invoice:* *Rp ${expectedAmt.toLocaleString("id-ID")}*\n` +
                `• *Terdeteksi di Struk:* *Rp ${amountTransferred.toLocaleString("id-ID")}*\n\n` +
                `Nominal yang Anda transfer berbeda dengan jumlah tagihan invoice di atas. Sistem menolak bukti transfer ini demi keamanan data transaksi.\n\n` +
                (refPending.transaction_type === "QUOTA"
                  ? `💡 Ketik *topup* jika Anda ingin membuat pesanan paket baru yang sesuai.`
                  : `💡 Silakan transfer persis sejumlah *Rp ${expectedAmt.toLocaleString("id-ID")}* sesuai tagihan pesanan Anda.`)
              );
            }
          }

          let targetInvoice = null;
          let quotaToAdd = 0;
          let orderTitleLabel = "";
          const isCatalogOrder = pendingTrans?.transaction_type === "CATALOG_ORDER";
          const isProductOrder = pendingTrans?.transaction_type === "PRODUCT" || pendingTrans?.transaction_type === "WEB_ORDER";
          const isInvoice = pendingTrans?.transaction_type === "INVOICE";
          const isQuota = !pendingTrans || pendingTrans?.transaction_type === "QUOTA";

          if (pendingTrans) {
            targetInvoice = pendingTrans.invoice_number;
            if (isQuota) {
              try {
                const itemObj = JSON.parse(pendingTrans.items_json);
                quotaToAdd = Number(itemObj.quota || 0);
                orderTitleLabel = itemObj.package || `${quotaToAdd} Kuota Pesan AI`;
              } catch {}
            } else if (isCatalogOrder || isProductOrder) {
              try {
                const itemObj = JSON.parse(pendingTrans.items_json);
                orderTitleLabel = itemObj.appName || itemObj.orderTitle || itemObj.productName || "Pesanan Produk";
              } catch {
                orderTitleLabel = "Pesanan Produk";
              }
            } else {
              try {
                const itemObj = JSON.parse(pendingTrans.items_json);
                orderTitleLabel = itemObj.description || "Tagihan Layanan";
              } catch {
                orderTitleLabel = "Tagihan Layanan";
              }
            }
          }

          // 7. Fulfill Transaksi (dengan skipNotification agar tidak ada balasan ganda)
          const fulfillResult = await fulfillTransaction(env, targetInvoice, `DANA Transfer AI (${cleanRef})`, { skipNotification: true });

          // 8. Catat nomor referensi ke tabel anti-fraud
          const recordRef = cleanRef;
          await env.DB.prepare(`
            INSERT INTO receipt_verifications (id, reference_id, invoice_number, user_id, platform, amount, raw_ai_response)
            VALUES (?, ?, ?, ?, 'whatsapp', ?, ?)
            ON CONFLICT(reference_id) DO NOTHING
          `).bind(
            crypto.randomUUID(),
            recordRef,
            targetInvoice,
            waUserId,
            amountTransferred,
            JSON.stringify(analysis)
          ).run().catch(() => {});

          if (isCatalogOrder || isProductOrder) {
            const prod = fulfillResult?.matchedProduct;
            const fileSent = fulfillResult?.fileSent;

            let deliveryText = "";
            if (prod && fileSent) {
              deliveryText =
                `📦 *Produk:* *${prod.product_name}*\n` +
                `• *Pengiriman Berkas:* ✅ *Berkas digital pesanan telah dikirimkan ke chat ini!*\n\n` +
                (prod.message_template ? `📝 *Petunjuk / Catatan:*\n${prod.message_template}\n\n` : "") +
                `Silakan langsung unduh berkas di atas. Terima kasih telah berbelanja di *${appName}*! 🙏`;
            } else if (prod && !fileSent) {
              deliveryText =
                `📦 *Produk:* *${prod.product_name}*\n` +
                `• *Pengiriman Berkas:* ⏳ Berkas digital pesanan Anda sedang disiapkan dan akan segera dikirimkan ke chat ini.\n\n` +
                `Terima kasih telah berbelanja di *${appName}*! 🙏`;
            } else {
              deliveryText =
                `📦 *Pesanan:* *${orderTitleLabel}*\n\n` +
                `Halo Kak *${pushName || "Pelanggan"}*! Pembayaran pesanan Anda telah berhasil diverifikasi.\n` +
                `Pesanan katalog Anda sedang kami siapkan dan segera diproses oleh tim kami. Terima kasih banyak telah berbelanja di *${appName}*! 🙏`;
            }

            return (
              `🎉 *BUKTI PEMBAYARAN PESANAN TERVERIFIKASI!* 🛍️\n\n` +
              `AI telah memverifikasi bukti transfer pembayaran Anda dengan sukses:\n\n` +
              `• *No. Invoice:* \`${targetInvoice}\`\n` +
              `• *No. Referensi / Trx:* \`${recordRef}\`\n` +
              `• *Penerima:* *${danaConfig.name}* (\`${danaConfig.number}\`)\n` +
              `• *Nominal Transfer:* *Rp ${amountTransferred.toLocaleString("id-ID")}*\n` +
              `• *Status:* ✅ *LUNAS*\n\n` +
              deliveryText
            );
          }

          if (isInvoice) {
            return (
              `🎉 *BUKTI PEMBAYARAN TAGIHAN TERVERIFIKASI!* 🧾\n\n` +
              `AI telah memverifikasi bukti transfer pembayaran Anda dengan sukses:\n\n` +
              `• *No. Invoice:* \`${targetInvoice}\`\n` +
              `• *No. Referensi / Trx:* \`${recordRef}\`\n` +
              `• *Penerima:* *${danaConfig.name}* (\`${danaConfig.number}\`)\n` +
              `• *Nominal Transfer:* *Rp ${amountTransferred.toLocaleString("id-ID")}*\n` +
              `• *Keterangan:* ${orderTitleLabel}\n` +
              `• *Status:* ✅ *LUNAS*\n\n` +
              `Terima kasih Kak *${pushName || "Pelanggan"}*! Tagihan Anda telah berhasil lunas dan diverifikasi oleh sistem. 🙏`
            );
          }

          const effective = await getEffectiveUserLimit(env, waUserId);
          const totalQuotaDisplay = (effective.isUnlimited || effective.limit === -1)
            ? "Unlimited / Tanpa Batas (Admin)"
            : `${effective.limit} Pesan`;

          return (
            `🎉 *BUKTI PEMBAYARAN TERVERIFIKASI RESMI!* 💎\n\n` +
            `AI telah memverifikasi bukti pembayaran Anda dengan sukses:\n\n` +
            `• *No. Invoice:* \`${targetInvoice}\`\n` +
            `• *No. Referensi / Trx:* \`${recordRef}\`\n` +
            `• *Penerima:* *${danaConfig.name}* (\`${danaConfig.number}\`)\n` +
            `• *Nominal Transfer:* *Rp ${amountTransferred.toLocaleString("id-ID")}*\n` +
            `• *Paket:* ${orderTitleLabel}\n` +
            `• *Bonus Kuota:* *+${quotaToAdd} Pesan AI*\n` +
            `• *Total Kuota Tersedia:* *${totalQuotaDisplay}*\n` +
            `• *Status:* ✅ *LUNAS & AKTIF*\n\n` +
            `🚀 Kuota pesan AI Anda telah berhasil ditambahkan dan siap digunakan di WhatsApp ini. Terima kasih! 🙏`
          );
        }
        }
      } catch (receiptErr) {
        console.error("Gagal verifikasi struk di WhatsApp:", receiptErr);
        if (hasReceiptKeywords) {
          return (
            `⚠️ *Terjadi kendala saat memverifikasi bukti pembayaran.*\n\n` +
            `Sistem AI mengalami kendala teknis saat membaca gambar: ${receiptErr.message || "Batas waktu atau server AI sibuk"}.\n\n` +
            `Silakan kirim ulang bukti bayar Anda beberapa saat lagi atau hubungi admin jika kendala berlanjut.`
          );
        }
      }
    }

    const lowerText = text.toLowerCase();
    const cleanLowerText = lowerText.replace(/[?!.,;:]+$/, "").trim();

    // 0.2 Trigger Menu Layanan WhatsApp (Ketik: menu, help, bantuan, panduan, /menu, /help)
    const isMenuCheck =
      cleanLowerText === "menu" ||
      cleanLowerText === "/menu" ||
      cleanLowerText === "!menu" ||
      cleanLowerText === "help" ||
      cleanLowerText === "/help" ||
      cleanLowerText === "!help" ||
      cleanLowerText === "bantuan" ||
      cleanLowerText === "panduan" ||
      cleanLowerText === "/start" ||
      cleanLowerText === "start";

    if (isMenuCheck) {
      const websites = await getWebsites(env);
      const catalogUrl = websites.catalog || "https://wa.me/c/6285318766057";

      let menuMsg =
        `🤖 *Menu Layanan Multimediatama Ai Bot* 🤖\n\n` +
        `Halo Kak *${pushName}*! Berikut daftar layanan & kata kunci yang dapat Anda gunakan di WhatsApp ini:\n\n` +
        `1. 💎 *Beli Kuota Pesan AI*\n` +
        `   • Ketik: *beli kuota* atau *topup*\n` +
        `   _Melihat daftar paket dan menambah kuota pesan AI tanpa batas kedaluwarsa._\n\n` +
        `2. 📊 *Cek Status Kuota*\n` +
        `   • Ketik: *kuota* atau *cek kuota*\n` +
        `   _Mengecek sisa kuota harian & kuota tambahan akun Anda._\n\n` +
        `3. 💬 *Tanya Jawab AI Gemini*\n` +
        `   • Ketik: *Tanya ai <pertanyaan>* (atau langsung tanyakan topik apa saja)\n` +
        `   _Konsultasi bisnis, ide konten TikTok/Shopee, naskah, kode pemrograman, dll._\n\n` +
        `4. 🛍️ *Katalog Produk*\n` +
        `   • Link: ${catalogUrl}\n` +
        `   _Buka tautan katalog di atas untuk melihat & memesan produk digital kami._\n\n` +
        `──────────────────\n` +
        `💡 *Tips:* Ketik *beli kuota* sekarang untuk memilih paket kuota hemat.`;

      const disclaimer = await getWaAiDisclaimer(env);
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        menuMsg = `${menuMsg.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
      }
      return menuMsg;
    }

    // Trigger permintaan link katalog di WhatsApp (katalog, /katalog, link katalog, produk)
    const isCatalogCheck =
      cleanLowerText === "katalog" ||
      cleanLowerText === "/katalog" ||
      cleanLowerText === "!katalog" ||
      cleanLowerText === "link katalog" ||
      cleanLowerText === "katalog produk" ||
      cleanLowerText === "lihat katalog" ||
      cleanLowerText === "produk" ||
      cleanLowerText === "/produk";

    if (isCatalogCheck) {
      const websites = await getWebsites(env);
      const catalogUrl = websites.catalog || "https://wa.me/c/6285318766057";
      let catalogMsg =
        `🛍️ *Katalog Produk Multimediatama* 🛍️\n\n` +
        `Halo Kak *${pushName}*! Silakan kunjungi katalog produk digital kami melalui tautan berikut:\n\n` +
        `👉 ${catalogUrl}\n\n` +
        `_Pilih produk yang Anda butuhkan dan lakukan pemesanan langsung dari katalog WhatsApp kami._`;
      const disclaimer = await getWaAiDisclaimer(env);
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        catalogMsg = `${catalogMsg.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
      }
      return catalogMsg;
    }

    // Trigger cek kuota pesan lewat chat WhatsApp
    const isQuotaCheck =
      cleanLowerText === "/kuota" ||
      cleanLowerText === "/usage" ||
      cleanLowerText === "/cekkuota" ||
      cleanLowerText === "/limit" ||
      cleanLowerText === "/statuskuota" ||
      cleanLowerText === "/infokuota" ||
      cleanLowerText === "!kuota" ||
      cleanLowerText === "!usage" ||
      cleanLowerText === "!cekkuota" ||
      cleanLowerText === "!limit" ||
      cleanLowerText === "kuota" ||
      cleanLowerText === "usage" ||
      cleanLowerText === "cek kuota" ||
      cleanLowerText === "cek kuota pesan" ||
      cleanLowerText === "cek kuota ai" ||
      cleanLowerText === "cek kuota bot" ||
      cleanLowerText === "cek sisa kuota" ||
      cleanLowerText === "sisa kuota" ||
      cleanLowerText === "sisa kuota saya" ||
      cleanLowerText === "sisa kuota pesan" ||
      cleanLowerText === "sisa kuota ai" ||
      cleanLowerText === "kuota saya" ||
      cleanLowerText === "info kuota" ||
      cleanLowerText === "status kuota" ||
      cleanLowerText === "cek limit" ||
      cleanLowerText === "sisa limit" ||
      cleanLowerText === "berapa kuota saya" ||
      cleanLowerText === "berapa sisa kuota" ||
      cleanLowerText === "berapa sisa kuota saya" ||
      cleanLowerText.startsWith("/kuota") ||
      cleanLowerText.startsWith("/usage") ||
      cleanLowerText.startsWith("/cekkuota") ||
      cleanLowerText.startsWith("!kuota") ||
      cleanLowerText.startsWith("!usage") ||
      cleanLowerText.startsWith("!cekkuota") ||
      cleanLowerText.startsWith("cek kuota") ||
      cleanLowerText.startsWith("sisa kuota") ||
      cleanLowerText.startsWith("info kuota") ||
      cleanLowerText.startsWith("status kuota") ||
      cleanLowerText.startsWith("cek limit") ||
      /^(?:halo\s+|tolong\s+|bisa\s+)*(?:cek\s+kuota|sisa\s+kuota|info\s+kuota)/i.test(cleanLowerText);

    if (isQuotaCheck) {
      const isSenderAdmin = await isWaAdmin(env, fromPhone, incomingLid);

      // Jika admin mengecek kuota pengguna lain (misal: /kuota 08123456789 atau cek kuota 08123456789)
      const parts = text.trim().split(/\s+/);
      if (parts.length >= 2 && isSenderAdmin) {
        const targetRaw = parts[parts.length - 1].trim();
        const targetClean = normalizePhoneNumber(targetRaw);
        if (targetClean && targetClean.length >= 8) {
          const targetUserId = "wa:" + targetClean;
          const targetUser = await env.DB.prepare("SELECT first_name, username FROM users WHERE telegram_id=?").bind(targetUserId).first();
          const targetName = targetUser?.first_name || targetUser?.username || `+${targetClean}`;
          return await getWhatsAppQuotaReply(env, targetUserId, targetClean, targetName, false);
        }
      }

      const userId = waUserId;
      await ensureUser(env, {
        id: userId,
        username: fromPhone || incomingLid || effectiveId,
        first_name: pushName
      });

      return await getWhatsAppQuotaReply(env, userId, fromPhone, pushName, isSenderAdmin);
    }

    // 0.3 Trigger Pembelian Kuota Pesan AI via WhatsApp
    const isBuyQuotaCheck =
      cleanLowerText === "beli kuota" ||
      cleanLowerText === "beli kuota pesan" ||
      cleanLowerText === "beli kuota ai" ||
      cleanLowerText === "topup" ||
      cleanLowerText === "top up" ||
      cleanLowerText === "topup kuota" ||
      cleanLowerText === "top up kuota" ||
      cleanLowerText === "beli paket" ||
      cleanLowerText === "paket kuota" ||
      cleanLowerText === "daftar paket" ||
      cleanLowerText === "isi kuota" ||
      cleanLowerText === "/beli" ||
      cleanLowerText === "/topup" ||
      cleanLowerText === "!beli" ||
      cleanLowerText === "!topup" ||
      cleanLowerText.startsWith("beli kuota") ||
      cleanLowerText.startsWith("beli paket") ||
      cleanLowerText.startsWith("topup") ||
      cleanLowerText.startsWith("top up") ||
      cleanLowerText.startsWith("/beli") ||
      cleanLowerText.startsWith("/topup");

    if (isBuyQuotaCheck) {
      const packages = await getQuotaPackages(env);
      const danaConfig = await getDanaConfig(env);

      // Cek apakah ada spesifikasi paket atau kuota (misal: "topup 50", "beli kuota 100", "topup 250", "beli 50")
      const numberMatches = cleanLowerText.match(/\b(\d+)\b/);
      let selected = null;

      if (numberMatches) {
        const targetNum = parseInt(numberMatches[1], 10);
        selected = packages.find(p => p.quota === targetNum || Number(p.id) === targetNum || Number(p.price) === targetNum);
      } else {
        for (const p of packages) {
          const pNameLower = (p.name || "").toLowerCase();
          if (pNameLower && cleanLowerText.includes(pNameLower)) {
            selected = p;
            break;
          }
        }
      }

      // JIKA PENGGUNA BELUM MENENTUKAN JUMLAH/PAKET SPESIFIK (CONTOH: "BELI KUOTA", "TOPUP", "PAKET KUOTA"):
      // Tampilkan daftar seluruh paket kuota dengan harga dan panduan cara beli langsung
      if (!selected) {
        let pkgMenu =
          `💎 *PILIHAN PAKET KUOTA CHAT AI MULTIMEDIATAMA* 💎\n\n` +
          `Halo Kak *${pushName}*! Silakan pilih paket kuota pesan AI yang Anda butuhkan (kuota aktif selamanya tanpa batas kedaluwarsa):\n\n`;

        packages.forEach((pkg, idx) => {
          pkgMenu += `${idx + 1}. *${pkg.name}*\n` +
            `   • Kuota: *${pkg.quota} Pesan AI*\n` +
            `   • Harga: *Rp ${Number(pkg.price).toLocaleString("id-ID")}*\n` +
            `   • Cara: Ketik *topup ${pkg.quota}*\n\n`;
        });

        pkgMenu +=
          `━━━━━━━━━━━━━━━━━━\n` +
          `📱 *METODE PEMBAYARAN RESMI:*\n` +
          `Transfer DANA (Verifikasi AI Instan)\n` +
          `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
          `• *Atas Nama:* *${danaConfig.name}*\n\n` +
          `💡 *Cara Pesan:*\n` +
          `Balas pesan ini dengan mengetik *topup <jumlah_kuota>*\n` +
          `Contoh: *topup 50* atau *topup 100*`;

        const disclaimer = await getWaAiDisclaimer(env);
        if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
          pkgMenu = `${pkgMenu.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
        }
        return pkgMenu;
      }

      // JIKA PENGGUNA MEMILIH PAKET SPESIFIK (MISAL "TOPUP 50", "BELI 100", "BELI KUOTA 50"):
      const amount = selected.price;
      const quotaNum = selected.quota;
      const label = `${selected.name} (${quotaNum} Kuota AI)`;
      const invoiceNumber = `INV-Q-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

      let paymentUrl = "";
      try {
        const dokuResult = await createDokuPaymentInvoice(env, {
          invoiceNumber,
          amount,
          customerName: pushName,
          customerPhone: fromPhone || effectivePhone,
          description: `Topup ${label}`,
          callbackUrl: `${workerOrigin}/payment/success?inv=${encodeURIComponent(invoiceNumber)}`
        }, workerOrigin);
        paymentUrl = dokuResult?.paymentUrl || "";
      } catch (dErr) {
        console.warn("Gagal createDokuPaymentInvoice:", dErr);
      }

      await env.DB.prepare(`
        INSERT INTO transactions (id, invoice_number, user_id, platform, customer_name, customer_phone, amount, status, transaction_type, items_json, payment_url)
        VALUES (?, ?, ?, 'whatsapp', ?, ?, ?, 'PENDING', 'QUOTA', ?, ?)
      `).bind(
        crypto.randomUUID(),
        invoiceNumber,
        waUserId,
        pushName,
        fromPhone || effectivePhone,
        amount,
        JSON.stringify({ package: label, amount, quota: quotaNum }),
        paymentUrl
      ).run();

      await broadcastToAdmins(env,
        `💎 *PESANAN TOP UP KUOTA AI BARU (WHATSAPP)!* 🛒\n\n` +
        `• *No. Invoice:* \`${invoiceNumber}\`\n` +
        `• *Pelanggan:* *${pushName}* (\`+${fromPhone || effectivePhone}\`)\n` +
        `• *Paket:* ${label}\n` +
        `• *Total Tagihan:* *Rp ${amount.toLocaleString("id-ID")}*\n` +
        `• *Status:* ⏳ Menunggu Pembayaran Transfer DANA\n\n` +
        `Pelanggan telah menerima rincian invoice dan instruksi transfer DANA a.n. ${danaConfig.name} (\`${danaConfig.number}\`).`
      );

      let invoiceMsg =
        `💎 *TAGIHAN TOP UP KUOTA CHAT AI* 💎\n\n` +
        `Halo Kak *${pushName}*! Berikut rincian tagihan pesanan kuota Anda:\n` +
        `• *Paket:* ${selected.name} (${quotaNum} Kuota Pesan AI)\n` +
        `• *Total Tagihan:* *Rp ${amount.toLocaleString("id-ID")}*\n` +
        `• *No. Invoice:* \`${invoiceNumber}\`\n\n` +
        `━━━━━━━━━━━━━━━━━━\n` +
        `📱 *TRANSFER DANA (VERIFIKASI AI INSTAN)*\n` +
        `Kirim langsung ke akun DANA:\n` +
        `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
        `• *Atas Nama:* *${danaConfig.name}*\n` +
        `• *Nominal:* *Rp ${amount.toLocaleString("id-ID")}*\n\n` +
        `📸 Kirim bukti transfer ke chat ini untuk verifikasi\n\n` +
        `_Setelah Anda mengirimkan foto struk bukti bayar ke chat ini, AI kami akan langsung memverifikasi dan kuota Anda otomatis aktif!_`;

      const disclaimer = await getWaAiDisclaimer(env);
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        invoiceMsg = `${invoiceMsg.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
      }
      return invoiceMsg;
    }

    let matchedKeyword = null;

    // 1. Cek kecocokan kata kunci (utamakan persis / exact match dan awalan kata kunci)
    for (const item of keywords) {
      const rawKw = (item.keyword || "").trim().toLowerCase();
      if (!rawKw) continue;
      const cleanKw = rawKw.replace(/[?!.,;:]+$/, "").trim();

      // Cocok persis (dengan atau tanpa tanda baca)
      if (
        cleanLowerText === cleanKw ||
        lowerText === rawKw ||
        cleanLowerText === rawKw ||
        lowerText === cleanKw
      ) {
        matchedKeyword = item;
        break;
      }

      // Cocok awalan kata kunci (misal "Tanya ai halo", "Tanya ai, halo", "Tanya ai: apa itu...")
      if (cleanKw) {
        const escapedClean = cleanKw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const kwPrefixRegex = new RegExp(`^${escapedClean}(?:[\\s,.:;!?-]|$)`, "i");
        if (kwPrefixRegex.test(lowerText) || kwPrefixRegex.test(cleanLowerText)) {
          matchedKeyword = item;
          break;
        }
      }
    }
    if (!matchedKeyword) {
      for (const item of keywords) {
        const rawKw = (item.keyword || "").trim().toLowerCase();
        if (!rawKw) continue;
        const cleanKw = rawKw.replace(/[?!.,;:]+$/, "").trim();
        if ((cleanKw && lowerText.includes(cleanKw)) || lowerText.includes(rawKw)) {
          matchedKeyword = item;
          break;
        }
      }
    }

    // Jaminan bawaan: kata kunci "tanya ai" / "tanyaai" / "/tanya ai" SELALU memicu AI Gemini
    // meskipun daftar kata kunci di D1 sempat diubah atau dihapus admin.
    if (!matchedKeyword && /^(?:\/|!)?tanya\s*ai(?:\s|[,.:;!?-]|$)/i.test(cleanLowerText)) {
      matchedKeyword = { keyword: "tanya ai", reply: "[AI]", _builtinTanyaAi: true };
    }

    // 2. Cek apakah ada permintaan eksplisit dokumen (contoh: "minta file laporan", "kirim dokumen brosur", dll)
    const fileReqMatch = text.match(/^(?:tolong\s+)?(?:bisa\s+)?(?:minta|kirimkan|kirim|ambilkan|ambil|unduh|download|carikan|cari|get)\s+(?:file|dokumen|berkas|arsip)\s+(.+)$/i) ||
      text.match(/^(?:file|dokumen|berkas|arsip)\s+(.+)$/i);

    if (fileReqMatch) {
      const candidateQ = fileReqMatch[1].replace(/[?!.]+$/, "").trim();
      const targetDoc = await findArchiveDocument(env, candidateQ);
      if (targetDoc) {
        if (!isDocPermitted) {
          return await getAccessDeniedReply();
        }
        return await makeDocResponse(targetDoc);
      }
      if (replyMode !== "keyword_only" || matchedKeyword) {
        const disclaimer = await getWaAiDisclaimer(env);
        let notFoundMsg = `❌ Berkas "${candidateQ}" tidak ditemukan di arsip dokumen bot.`;
        if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
          notFoundMsg += `\n\n──────────────────\n${disclaimer.trim()}`;
        }
        return notFoundMsg;
      }
    }

    // 3. Jika kata kunci meminta berkas fisik arsip: [FILE:<query>] atau [DOKUMEN:<query>] atau [ARSIP:<query>]
    if (matchedKeyword) {
      const replyRaw = (matchedKeyword.reply || "").trim();
      const fileTagMatch = replyRaw.match(/^\[(?:FILE|DOKUMEN|ARSIP):([^\]]+)\](.*)$/i);
      if (fileTagMatch) {
        const docQuery = fileTagMatch[1].trim();
        const extraNote = (fileTagMatch[2] || "").trim();
        const targetDoc = await findArchiveDocument(env, docQuery);
        if (targetDoc) {
          if (!isDocPermitted) {
            return await getAccessDeniedReply();
          }
          return await makeDocResponse(targetDoc, extraNote);
        } else {
          return `⚠️ Berkas arsip untuk kata kunci "${matchedKeyword.keyword}" (${docQuery}) tidak ditemukan.`;
        }
      }
    }

    // 4. Jika mode "Hanya Kata Kunci" (keyword_only) DAN tidak ada kata kunci yang cocok:
    const isSenderAdmin = await isWaAdmin(env, fromPhone, incomingLid).catch(() => false);
    if (replyMode === "keyword_only" && !matchedKeyword && !isSenderAdmin) {
      // Cek apakah pesan tepat sama dengan nama file arsip (misal: "laporan.pdf")
      const directDoc = await findArchiveDocument(env, text);
      if (directDoc && (matchCandidateScore(directDoc.file_name, text) >= 90 || matchCandidateScore(directDoc.name, text) >= 90)) {
        if (!isDocPermitted) {
          return null; // Pengguna tidak diizinkan tidak dilayani
        }
        return await makeDocResponse(directDoc);
      }
      // Jangan dibalas sama sekali
      await recordWaMsgTrace(env, { from: fromPhone || incomingLid || "?", txt: text.slice(0, 35), step: "keyword_only_ignored" });
      return null;
    }

    // 5. Jika kata kunci cocok dan BUKAN memanggil AI ([AI]):
    if (matchedKeyword && (matchedKeyword.reply || "").trim().toUpperCase() !== "[AI]") {
      if ((matchedKeyword.reply || "").trim().toUpperCase() === "[KUOTA]") {
        const userId = waUserId;
        await ensureUser(env, {
          id: userId,
          username: fromPhone || incomingLid || effectiveId,
          first_name: pushName
        }).catch(() => {});
        return await getWhatsAppQuotaReply(env, userId, fromPhone, pushName, isSenderAdmin);
      }
      const customReply = matchedKeyword.reply.replace(/{nama}/gi, pushName);
      const disclaimer = await getWaAiDisclaimer(env).catch(() => "");
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        return `${customReply.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
      }
      return customReply;
    }

    // 6. Jika memanggil AI Gemini:
    let promptText = text;
    if (matchedKeyword && (matchedKeyword.reply || "").trim().toUpperCase() === "[AI]") {
      const rawKw = (matchedKeyword.keyword || "").trim().toLowerCase();
      const cleanKw = rawKw.replace(/[?!.,;:]+$/, "").trim();
      const escapedRaw = rawKw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const escapedClean = cleanKw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = matchedKeyword._builtinTanyaAi
        ? /^(?:\/|!)?tanya\s*ai[\s,.:;!?-]*/i
        : new RegExp(`^(?:${cleanKw ? `${escapedClean}|${escapedRaw}` : escapedRaw})[\\s,.:;!?-]*`, "i");
      const cleaned = text.replace(regex, "").replace(/^[,.:;!?-]+\s*/, "").trim();
      if (cleaned) {
        promptText = cleaned;
      } else {
        promptText = "Halo, perkenalkan dirimu secara singkat dan sampaikan bahwa kamu siap membantu pengguna.";
      }
    }

    if (!promptText && payload.image) {
      promptText = "Jelaskan atau tanggapi gambar yang dikirimkan ini secara informatif, sopan, dan berikan bantuan atau analisis yang relevan.";
    }

    const userId = waUserId;
    let user = null;
    try {
      user = await ensureUser(env, {
        id: userId,
        username: fromPhone || incomingLid || effectiveId,
        first_name: pushName
      });
    } catch (uErr) {
      console.warn("ensureUser WA non-fatal:", uErr?.message || uErr);
    }

    let isUserAllowed = true;
    try {
      isUserAllowed = await allowed(env, userId, isSenderAdmin, "Asia/Jakarta");
    } catch (aErr) {
      console.warn("allowed WA non-fatal:", aErr?.message || aErr);
      isUserAllowed = true;
    }
    if (!isUserAllowed) {
      const effective = await getEffectiveUserLimit(env, userId).catch(() => ({ limit: 30 }));
      await recordWaMsgTrace(env, { from: fromPhone || incomingLid || "?", txt: text.slice(0, 35), step: "quota_exceeded" });
      return `Maaf ${pushName}, batas kuota pesan harian Anda (${effective.limit} pesan/hari) telah tercapai. Silakan coba lagi besok atau ketik *topup* untuk menambah kuota.`;
    }

    let history = [];
    let userRole = "general";
    try { history = await getHistory(env, userId); } catch (hErr) { console.warn("getHistory WA non-fatal:", hErr?.message || hErr); }
    try { userRole = await getUserRole(env, userId); } catch (rErr) { console.warn("getUserRole WA non-fatal:", rErr?.message || rErr); }

    const imageMedia = (payload.image && payload.image.base64) ? {
      bytes: base64ToUint8Array(payload.image.base64),
      mimeType: payload.image.mimeType || "image/jpeg"
    } : null;

    const answer = await askGemini(env, {
      prompt: promptText,
      history,
      memory: user?.long_memory || "",
      media: imageMedia,
      role: userRole,
      timezone: "Asia/Jakarta"
    });

    // Simpan histori & hitung kuota secara aman — kendala D1 sementara TIDAK BOLEH membatalkan jawaban AI yang sudah jadi!
    try { await incrementUsage(env, userId, "Asia/Jakarta"); } catch (iErr) { console.warn("incrementUsage WA non-fatal:", iErr?.message || iErr); }
    try { await saveMessage(env, userId, "user", text || "[Mengirim Gambar]"); } catch {}
    try { await saveMessage(env, userId, "model", answer); } catch {}

    // Sisipkan catatan kaki otomatis AI jika aktif
    const disclaimer = await getWaAiDisclaimer(env).catch(() => "");
    let finalAnswer = answer;
    if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
      finalAnswer = `${answer.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
    }

    await recordWaMsgTrace(env, { from: fromPhone || incomingLid || "?", txt: text.slice(0, 35), step: "ai_reply_ok", len: finalAnswer.length });
    return finalAnswer;
  } catch (err) {
    console.error("Error handling WhatsApp message:", err);
    await recordWaMsgTrace(env, { from: payload?.realPhone || payload?.from || "?", txt: String(payload?.text || "").slice(0, 35), step: "ai_error", err: String(err?.message || "unknown").slice(0, 80) });
    return `⚠️ Maaf ${payload?.name || "Kak"}, ${formatFriendlyAiError(err, false)}`;
  }
}

// ==========================================
// AI WHATSAPP RADAR & FILTER CERDAS -> TELEGRAM ADMIN
// Memantau Chat Pribadi, Grup WA (@g.us), & Saluran (@newsletter),
// menyaring informasi penting memakai Gemini AI, lalu mengirim alert + tombol balas langsung ke Telegram.
// ==========================================

let waRadarTableReady = false;
async function ensureWaRadarTable(env) {
  if (waRadarTableReady || !env.DB) return;
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS wa_radar_alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT DEFAULT 'default',
        source_type TEXT DEFAULT 'private',
        chat_jid TEXT NOT NULL,
        chat_name TEXT,
        sender_name TEXT,
        sender_phone TEXT,
        urgency TEXT DEFAULT 'important',
        category TEXT DEFAULT 'Umum',
        summary TEXT,
        original_text TEXT,
        suggested_reply TEXT,
        reason TEXT,
        replied INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now'))
      )
    `).run();
    await env.DB.prepare(`
      CREATE INDEX IF NOT EXISTS idx_wa_radar_created_at ON wa_radar_alerts(created_at DESC)
    `).run();
    waRadarTableReady = true;
  } catch (e) {
    console.error("ensureWaRadarTable warning:", e);
  }
}

async function getWaRadarConfig(env) {
  const def = {
    enabled: true,
    sources: { private: true, group: true, channel: true },
    minUrgency: "important", // "critical" | "important" | "info"
    notifyMode: "loud", // "loud" (bunyi + pin kritis) | "alarm" (2x ping + pin kritis) | "normal" (bunyi standar)
    notifyChatIds: [],
    customRules: "",
    priorityKeywords: [],
    vipChats: [],
    mutedChats: [],
    analyzeImages: true
  };
  try {
    if (!env.DB) return def;
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_radar_config'").first();
    if (!row?.value) return def;
    const parsed = JSON.parse(row.value);
    return {
      enabled: parsed.enabled !== false,
      sources: {
        private: parsed.sources?.private !== false,
        group: parsed.sources?.group !== false,
        channel: parsed.sources?.channel !== false
      },
      minUrgency: ["critical", "important", "info"].includes(parsed.minUrgency) ? parsed.minUrgency : "important",
      notifyMode: ["loud", "alarm", "normal"].includes(parsed.notifyMode) ? parsed.notifyMode : "loud",
      notifyChatIds: Array.isArray(parsed.notifyChatIds) ? parsed.notifyChatIds.map(s => String(s).trim()).filter(Boolean).slice(0, 10) : [],
      customRules: String(parsed.customRules || "").trim().slice(0, 1200),
      priorityKeywords: Array.isArray(parsed.priorityKeywords) ? parsed.priorityKeywords.map(s => String(s).trim()).filter(Boolean).slice(0, 40) : [],
      vipChats: Array.isArray(parsed.vipChats) ? parsed.vipChats.filter(Boolean).slice(0, 50) : [],
      mutedChats: Array.isArray(parsed.mutedChats) ? parsed.mutedChats.filter(Boolean).slice(0, 100) : [],
      analyzeImages: parsed.analyzeImages !== false
    };
  } catch {
    return def;
  }
}

async function setWaRadarConfig(env, patch = {}) {
  const prev = await getWaRadarConfig(env);
  const next = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
    sources: {
      private: patch.sources?.private !== undefined ? Boolean(patch.sources.private) : prev.sources.private,
      group: patch.sources?.group !== undefined ? Boolean(patch.sources.group) : prev.sources.group,
      channel: patch.sources?.channel !== undefined ? Boolean(patch.sources.channel) : prev.sources.channel
    },
    minUrgency: ["critical", "important", "info"].includes(patch.minUrgency) ? patch.minUrgency : prev.minUrgency,
    notifyMode: ["loud", "alarm", "normal"].includes(patch.notifyMode) ? patch.notifyMode : prev.notifyMode,
    notifyChatIds: Array.isArray(patch.notifyChatIds)
      ? patch.notifyChatIds.map(s => String(s).trim()).filter(Boolean).slice(0, 10)
      : prev.notifyChatIds,
    customRules: patch.customRules !== undefined ? String(patch.customRules || "").trim().slice(0, 1200) : prev.customRules,
    priorityKeywords: Array.isArray(patch.priorityKeywords)
      ? patch.priorityKeywords.map(s => String(s).trim()).filter(Boolean).slice(0, 40)
      : prev.priorityKeywords,
    vipChats: Array.isArray(patch.vipChats) ? patch.vipChats.filter(Boolean).slice(0, 50) : prev.vipChats,
    mutedChats: Array.isArray(patch.mutedChats) ? patch.mutedChats.filter(Boolean).slice(0, 100) : prev.mutedChats,
    analyzeImages: patch.analyzeImages !== undefined ? Boolean(patch.analyzeImages) : prev.analyzeImages
  };
  await env.DB.prepare(`
    INSERT INTO settings(key, value) VALUES('wa_radar_config', ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `).bind(JSON.stringify(next)).run();
  return next;
}

function escapeRadarMd(str) {
  return String(str || "")
    .replace(/([_*`\[\]])/g, "\\$1");
}

function matchesRadarChatEntry(list, jid, phone, chatName, senderName) {
  if (!Array.isArray(list) || list.length === 0) return false;
  const jidLow = String(jid || "").toLowerCase();
  const phoneDigits = String(phone || "").replace(/\D/g, "");
  const chatLow = String(chatName || "").toLowerCase();
  const senderLow = String(senderName || "").toLowerCase();

  for (const item of list) {
    const raw = typeof item === "string" ? item : (item?.id || item?.jid || item?.label || "");
    const val = String(raw || "").trim().toLowerCase();
    if (!val) continue;
    if (jidLow && (jidLow === val || jidLow.startsWith(val + "@"))) return true;
    const valDigits = val.replace(/\D/g, "");
    if (valDigits.length >= 8 && phoneDigits && (phoneDigits.endsWith(valDigits.slice(-9)) || valDigits.endsWith(phoneDigits.slice(-9)))) {
      return true;
    }
    if (val.length >= 3 && ((chatLow && chatLow.includes(val)) || (senderLow && senderLow.includes(val)))) {
      return true;
    }
  }
  return false;
}

function isTrivialWaNoise(text) {
  const clean = String(text || "").trim();
  if (!clean) return true;
  if (/\b(urgent|mendesak|darurat|penting|tolong|transfer|bayar|tagihan|lunas|struk|invoice|order|pesan|beli|komplain|batal|error|down|mati|rusak|otp|verifikasi|bkn|cpns|pppk|rapat|meeting|deadline|jadwal|pengumuman|resmi|edaran|ujian|kecelakaan|sakit|rs|rumah sakit|polisi|pencurian|penipuan)\b/i.test(clean)) {
    return false;
  }
  if (clean.length < 8 && !/[0-9?]|https?:\/\//i.test(clean)) return true;
  if (/^(ok|oke|okay|okey|siap+|sip+|sipp+|y|ya|iya|yap|yup|nope|gak|nggak|engga|tidak|tdk|makasih|terima kasih|terimakasih|thx|thanks|tq|ty|sama[\s-]*sama|wkwk+|haha+|hehe+|hihi+|kwkw+|mantap+|keren+|jos+|gas+|lanjut+|amin+|aamiin+|alhamdulillah|allhamdulillah|insyaallah|masyaallah|waalaikumsalam|assalamualaikum|assalamu'alaikum|salam|halo|hallo|hai|hi|hey|pagi|selamat pagi|siang|selamat siang|sore|selamat sore|malam|selamat malam|p|pp|tes|test|testing|hadir|ikut|nyimak|izin nyimak|noted|baik|oke siap|siap laksanakan)(?:\s+(?:ya+|kak|min|pak|bu|mas|mbak|bang|bro|gan|bos|semua|banyak|bgt|banget))?[\s!.,?🙏👍👌😂🤣❤️🔥💯😊😁😅🎉👏]*$/i.test(clean)) {
    return true;
  }
  return false;
}

async function sendWaDirectReply(env, sessionId, targetJid, text) {
  const { url, secret } = await getWaGatewayConfig(env);
  if (!url) {
    return { ok: false, error: "URL WhatsApp Gateway belum diatur." };
  }
  try {
    const resp = await fetch(`${url}/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-gateway-secret": secret
      },
      body: JSON.stringify({
        session: sessionId || "default",
        jid: targetJid,
        text: String(text || "")
      }),
      signal: AbortSignal.timeout(22000)
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) {
      return { ok: false, error: data.error || `Gateway HTTP ${resp.status}` };
    }
    return { ok: true, messageId: data.messageId, to: data.to || targetJid };
  } catch (err) {
    return { ok: false, error: `Gagal menghubungi gateway WhatsApp: ${err.message}` };
  }
}

async function analyzeWaMessageForRadar(env, meta, cfg) {
  const sourceDesc = meta.sourceType === "group"
    ? `Grup WhatsApp "${meta.chatName || "Grup"}"`
    : (meta.sourceType === "channel"
      ? `Saluran/Channel WhatsApp "${meta.chatName || "Saluran"}"`
      : `Chat Pribadi dari "${meta.senderName || meta.senderPhone || "Kontak"}"`);

  const systemPrompt =
    `Anda adalah AI Radar Intelijen & Penyaring Pesan WhatsApp untuk pemilik akun (Administrator).\n` +
    `Tugas Anda: menilai apakah sebuah pesan WhatsApp yang masuk BENAR-BENAR PENTING dan layak diberitahukan ke Telegram pemilik akun, lalu meringkasnya secara padat dan akurat.\n\n` +
    `KATEGORI PESAN PENTING (is_important = true):\n` +
    `1. "critical" (🔴 MENDESAK): Darurat keluarga/kesehatan/keamanan, transaksi/transfer/tagihan bermasalah, komplain pelanggan marah/urgent, akun/server down, OTP/keamanan akun, deadline hari ini atau dalam hitungan jam, panggilan mendesak.\n` +
    `2. "important" (🟠 PENTING): Pesanan/pembelian produk/jasa, pertanyaan bisnis/pelanggan serius, konfirmasi pembayaran, pengumuman resmi/instansi/BKN/CPNS/PPPK/kantor/sekolah, jadwal rapat/acara/deadline mendatang, dokumen penting, pesan personal bermakna dari kontak penting.\n` +
    `3. "info" (🟡 INFO): Informasi bermanfaat namun tidak mendesak (update berita/saluran relevan, pengingat umum, tawaran kerja sama awal).\n` +
    `4. "ignore" (⚪ ABAIKAN — is_important = false): Obrolan ringan/candaan grup, basa-basi, ucapan umum tanpa tindak lanjut, spam iklan/promosi massal tidak relevan, stiker/meme hiburan, pesan berantai hoax/forward tidak penting.\n\n` +
    (cfg.customRules ? `ATURAN FILTER KHUSUS DARI PEMILIK AKUN (PRIORITAS TINGGI):\n${cfg.customRules}\n\n` : "") +
    (meta.isVip ? `CATATAN: Pengirim/Grup ini termasuk DAFTAR VIP pemilik akun — nilai lebih teliti dan jangan abaikan jika ada permintaan/info.\n\n` : "") +
    (meta.matchedKeywords?.length ? `CATATAN: Pesan cocok dengan kata kunci prioritas pemilik: ${meta.matchedKeywords.join(", ")}.\n\n` : "") +
    `BALAS HANYA DENGAN JSON VALID TANPA MARKDOWN LAIN:\n` +
    `{\n` +
    `  "is_important": true atau false,\n` +
    `  "urgency": "critical" | "important" | "info" | "ignore",\n` +
    `  "category": "Keuangan/Transfer" | "Pesanan/Pelanggan" | "Pengumuman/Instansi" | "Jadwal/Deadline" | "Darurat/Keluarga" | "Keamanan/Teknis" | "Kerja/Koordinasi" | "Informasi",\n` +
    `  "summary": "Intisari padat 1-2 kalimat bahasa Indonesia yang langsung pada inti informasi/angka/tanggal/tindakan",\n` +
    `  "reason": "Alasan singkat (maks 1 kalimat) mengapa pesan ini penting atau diabaikan",\n` +
    `  "suggested_reply": "Saran balasan sopan singkat siap kirim ke WhatsApp (KOSONGKAN '' jika sumber adalah Saluran/Channel satu arah atau pengumuman yang tidak perlu dibalas)"\n` +
    `}`;

  const promptLines = [
    `Sumber: ${sourceDesc}`,
    `Pengirim: ${meta.senderName || "-"}${meta.senderPhone ? ` (+${meta.senderPhone})` : ""}`,
    meta.docName ? `Lampiran Dokumen: ${meta.docName}` : "",
    meta.order ? `Pesanan Katalog: ${meta.order.orderTitle || ""} (${meta.order.itemCount || 1} item, Rp ${Number(meta.order.amount || 0).toLocaleString("id-ID")})` : "",
    `Isi Pesan:\n${meta.text || (meta.hasImage ? "[Hanya gambar/poster tanpa caption — baca teks/isi gambar untuk menilai kepentingannya]" : "[Tanpa teks]")}`
  ].filter(Boolean).join("\n");

  let mediaOpt = null;
  if (cfg.analyzeImages && meta.image?.base64 && !meta.image?.failed) {
    try {
      mediaOpt = {
        bytes: base64ToUint8Array(meta.image.base64),
        mimeType: meta.image.mimeType || "image/jpeg"
      };
    } catch {}
  }

  try {
    const raw = await askGemini(env, {
      prompt: promptLines,
      systemPrompt,
      media: mediaOpt,
      tier: "light"
    });
    const parsed = extractJsonFromText(raw);
    if (parsed && typeof parsed === "object") {
      const urg = ["critical", "important", "info", "ignore"].includes(String(parsed.urgency || "").toLowerCase())
        ? String(parsed.urgency).toLowerCase()
        : (parsed.is_important ? "important" : "ignore");
      return {
        is_important: Boolean(parsed.is_important) && urg !== "ignore",
        urgency: urg,
        category: String(parsed.category || "Informasi").slice(0, 50),
        summary: String(parsed.summary || "").trim().slice(0, 500),
        reason: String(parsed.reason || "").trim().slice(0, 250),
        suggested_reply: meta.sourceType === "channel" ? "" : String(parsed.suggested_reply || "").trim().slice(0, 500)
      };
    }
  } catch (err) {
    console.error("analyzeWaMessageForRadar error:", err);
    meta._aiError = err?.message || "Gemini error";
  }

  // Fallback cerdas jika Gemini 429/timeout/error agar pesan penting TIDAK PERNAH terbuang diam-diam
  const txt = String(meta.text || "").trim();
  if (meta.isVip || (meta.matchedKeywords && meta.matchedKeywords.length > 0) || meta.order) {
    return {
      is_important: true,
      urgency: "important",
      category: meta.order ? "Pesanan/Pelanggan" : "Prioritas",
      summary: (txt || meta.order?.orderTitle || "Pesan baru dengan lampiran").slice(0, 220),
      reason: meta.isVip ? "Pengirim/Grup VIP (Fallback)" : (meta.order ? "Pesanan katalog masuk" : `Cocok kata kunci: ${meta.matchedKeywords.join(", ")}`),
      suggested_reply: "",
      _fallback: true
    };
  }
  if (/\b(urgent|mendesak|darurat|kecelakaan|rumah sakit|otp|server down|error 500|komplain|batal)\b/i.test(txt)) {
    return {
      is_important: true,
      urgency: "critical",
      category: "Mendesak/Fallback",
      summary: txt.slice(0, 240),
      reason: `Terdeteksi kata sinyal mendesak (AI fallback: ${meta._aiError || "non-JSON"})`,
      suggested_reply: "",
      _fallback: true
    };
  }
  if (/\b(transfer|bayar|tagihan|invoice|lunas|struk|order|pesan|beli|bkn|cpns|pppk|pengumuman|resmi|edaran|rapat|meeting|deadline|jadwal|ujian)\b/i.test(txt) || meta.docName) {
    return {
      is_important: true,
      urgency: "important",
      category: "Penting/Fallback",
      summary: (txt || `[Dokumen: ${meta.docName}]`).slice(0, 240),
      reason: `Terdeteksi topik penting (AI fallback: ${meta._aiError || "non-JSON"})`,
      suggested_reply: "",
      _fallback: true
    };
  }
  return null;
}

async function recordWaRadarDiag(env, entry) {
  try {
    if (!env.DB) return;
    let list = [];
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_radar_diag_trace'").first();
    if (row?.value) {
      try { list = JSON.parse(row.value); } catch {}
    }
    if (!Array.isArray(list)) list = [];
    list.push({ at: new Date().toISOString(), ...entry });
    if (list.length > 20) list = list.slice(-20);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('wa_radar_diag_trace', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(JSON.stringify(list)).run();
  } catch {}
}

async function getWaRadarDiag(env) {
  try {
    if (!env.DB) return [];
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_radar_diag_trace'").first();
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function processWaRadarMessage(env, payload) {
  try {
    if (!payload) return null;
    const textRaw = String(payload.text || "").trim();
    // Abaikan pesan dari diri sendiri kecuali diberi tag uji #radar
    if (payload.fromMe && !/^#radar\b/i.test(textRaw)) return null;

    const cfg = await getWaRadarConfig(env);
    if (!cfg.enabled) return null;

    const sourceType = payload.sourceType || (String(payload.jid || "").endsWith("@g.us") ? "group" : (String(payload.jid || "").endsWith("@newsletter") ? "channel" : "private"));
    if (!cfg.sources[sourceType]) return null;

    const chatJid = String(payload.jid || payload.targetJid || "").trim();
    if (!chatJid) return null;

    const senderPhone = String(payload.senderPhone || payload.realPhone || payload.from || "").replace(/\D/g, "");
    const senderName = String(payload.senderName || payload.name || senderPhone || "Pengguna WA").trim();
    const chatName = String(payload.chatName || (sourceType === "private" ? senderName : chatJid.split("@")[0])).trim();
    const text = textRaw.replace(/^#radar\s*/i, "").trim();
    const hasImage = Boolean(payload.image?.base64 && !payload.image?.failed);
    const snippet = (text || (hasImage ? "[Gambar]" : (payload.docName || ""))).slice(0, 65);

    if (matchesRadarChatEntry(cfg.mutedChats, chatJid, senderPhone, chatName, senderName)) {
      await recordWaRadarDiag(env, { src: sourceType, chat: chatName.slice(0, 30), txt: snippet, step: "muted" });
      return null;
    }

    const isVip = matchesRadarChatEntry(cfg.vipChats, chatJid, senderPhone, chatName, senderName);
    const lowText = text.toLowerCase();
    const matchedKeywords = (cfg.priorityKeywords || []).filter(kw => kw && lowText.includes(kw.toLowerCase()));

    if (!isVip && matchedKeywords.length === 0 && !payload.order && !(hasImage && cfg.analyzeImages) && !payload.docName) {
      if (isTrivialWaNoise(text)) {
        await recordWaRadarDiag(env, { src: sourceType, chat: chatName.slice(0, 30), txt: snippet, step: "filtered_noise" });
        return null;
      }
    }

    await ensureWaRadarTable(env);

    if (text && env.DB) {
      try {
        const dup = await env.DB.prepare(`
          SELECT id FROM wa_radar_alerts
          WHERE chat_jid = ? AND original_text = ? AND created_at >= datetime('now', '-2 minutes')
          LIMIT 1
        `).bind(chatJid, text.slice(0, 1000)).first();
        if (dup) return null;
      } catch {}
    }

    const meta = {
      sourceType,
      chatJid,
      chatName,
      senderName,
      senderPhone,
      text,
      docName: payload.docName || "",
      order: payload.order || null,
      hasImage,
      image: payload.image || null,
      isVip,
      matchedKeywords
    };
    const verdict = await analyzeWaMessageForRadar(env, meta, cfg);

    if (!verdict || !verdict.is_important || verdict.urgency === "ignore") {
      await recordWaRadarDiag(env, {
        src: sourceType,
        chat: chatName.slice(0, 30),
        txt: snippet,
        step: meta._aiError ? "ai_error" : "ai_ignored",
        detail: meta._aiError || verdict?.reason || "dinilai tidak penting"
      });
      return null;
    }

    const rankMap = { ignore: 0, info: 1, important: 2, critical: 3 };
    const msgRank = rankMap[verdict.urgency] || 0;
    let minRank = rankMap[cfg.minUrgency] || 2;
    if (isVip || matchedKeywords.length > 0) minRank = Math.min(minRank, 1);
    if (msgRank < minRank) {
      await recordWaRadarDiag(env, {
        src: sourceType,
        chat: chatName.slice(0, 30),
        txt: snippet,
        step: "below_threshold",
        detail: `urg=${verdict.urgency} < min=${cfg.minUrgency}`
      });
      return null;
    }

    const sessionId = payload.session || "default";
    const storedOriginal = (text || (hasImage ? "[Gambar/Poster]" : (payload.docName ? `[Dokumen: ${payload.docName}]` : "-"))).slice(0, 1000);
    let alertId = 0;
    try {
      const ins = await env.DB.prepare(`
        INSERT INTO wa_radar_alerts
          (session_id, source_type, chat_jid, chat_name, sender_name, sender_phone, urgency, category, summary, original_text, suggested_reply, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        sessionId,
        sourceType,
        chatJid,
        chatName.slice(0, 120),
        senderName.slice(0, 120),
        senderPhone.slice(0, 32),
        verdict.urgency,
        verdict.category,
        verdict.summary,
        storedOriginal,
        verdict.suggested_reply || "",
        verdict.reason || ""
      ).run();
      alertId = Number(ins?.meta?.last_row_id || 0);
    } catch (dbErr) {
      console.error("Failed to insert wa_radar_alerts:", dbErr);
    }

    const urgBadge = verdict.urgency === "critical"
      ? "🔴 *MENDESAK — RADAR WA*"
      : (verdict.urgency === "important" ? "🟠 *INFO PENTING — RADAR WA*" : "🟡 *INFO — RADAR WA*");
    const srcLine = sourceType === "group"
      ? `👥 *Grup:* ${escapeRadarMd(chatName)}\n👤 *Pengirim:* ${escapeRadarMd(senderName)}${senderPhone ? ` (\`+${senderPhone}\`)` : ""}`
      : (sourceType === "channel"
        ? `📢 *Saluran WA:* ${escapeRadarMd(chatName)}`
        : `💬 *Chat Pribadi:* ${escapeRadarMd(senderName)}${senderPhone ? ` (\`+${senderPhone}\`)` : ""}`);

    const timeWib = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit" });
    const excerpt = storedOriginal.length > 420 ? `${storedOriginal.slice(0, 420)}...` : storedOriginal;

    let alertMsg =
      `${urgBadge}\n` +
      `${srcLine}\n` +
      `🏷️ *Kategori:* ${escapeRadarMd(verdict.category)}${isVip ? " ⭐ VIP" : ""} • 🕒 ${timeWib} WIB\n\n` +
      `🧠 *Intisari AI:*\n${escapeRadarMd(verdict.summary || excerpt)}\n\n` +
      `📝 *Kutipan Pesan:*\n_${escapeRadarMd(excerpt)}_`;

    if (verdict.suggested_reply && sourceType !== "channel") {
      alertMsg += `\n\n💡 *Saran Balasan AI:*\n\`${verdict.suggested_reply.replace(/`/g, "'")}\``;
    }

    const keyboard = [];
    if (alertId > 0) {
      if (sourceType !== "channel") {
        const replyRow = [{ text: "✍️ Balas Langsung", callback_data: `radar_reply_${alertId}` }];
        if (verdict.suggested_reply) {
          replyRow.push({ text: "🤖 Kirim Saran AI", callback_data: `radar_send_ai_${alertId}` });
        }
        keyboard.push(replyRow);
      }
      keyboard.push([
        { text: sourceType === "group" ? "🔕 Bisu Grup Ini" : (sourceType === "channel" ? "🔕 Bisu Saluran Ini" : "🔕 Bisu Chat Ini"), callback_data: `radar_mute_${alertId}` },
        { text: "🎯 Menu Radar WA", callback_data: "menu_wa_radar" }
      ]);
    } else {
      keyboard.push([{ text: "🎯 Menu Radar WA", callback_data: "menu_wa_radar" }]);
    }

    // Kirim notifikasi Telegram MENYALA (disable_notification: false -> bunyi + getar + popup banner)
    const delivery = await broadcastToAdmins(env, alertMsg, {
      parse_mode: "Markdown",
      disable_notification: false,
      extraChatIds: cfg.notifyChatIds || [],
      reply_markup: { inline_keyboard: keyboard }
    });

    await recordWaRadarDiag(env, {
      src: sourceType,
      chat: chatName.slice(0, 30),
      txt: snippet,
      step: delivery?.sentCount > 0 ? "alert_sent" : "notify_failed",
      detail: `urg=${verdict.urgency} sent=${delivery?.sentCount || 0}/${delivery?.targets?.length || 0}${delivery?.errors?.length ? ` err=${delivery.errors[0]}` : ""}`
    });

    // Untuk pesan MENDESAK (critical) pada mode "loud" / "alarm": Pin otomatis agar tidak terlewat
    if (verdict.urgency === "critical" && (cfg.notifyMode === "loud" || cfg.notifyMode === "alarm") && delivery?.deliveredMessages?.length) {
      for (const dm of delivery.deliveredMessages) {
        if (dm.messageId) {
          try {
            await telegram(env, "pinChatMessage", {
              chat_id: dm.chatId,
              message_id: dm.messageId,
              disable_notification: false
            });
          } catch {}
        }
      }
    }

    // Pada mode "alarm": kirim 1 ping pengingat berbunyi tambahan 1.8 detik kemudian untuk pesan MENDESAK
    if (verdict.urgency === "critical" && cfg.notifyMode === "alarm") {
      try {
        await new Promise(r => setTimeout(r, 1800));
        await broadcastToAdmins(env,
          `🚨 *ALARM MENDESAK WHATSAPP!*\nSegera periksa pesan penting di atas dari *${escapeRadarMd(chatName || senderName)}* (${escapeRadarMd(verdict.category)}).`,
          { parse_mode: "Markdown", disable_notification: false, extraChatIds: cfg.notifyChatIds || [] }
        );
      } catch {}
    }

    return { ok: true, alertId, urgency: verdict.urgency, notifiedCount: delivery?.sentCount || 0 };
  } catch (err) {
    console.error("processWaRadarMessage error:", err);
    await recordWaRadarDiag(env, { src: payload?.sourceType || "?", chat: String(payload?.chatName || "?").slice(0, 25), step: "error", detail: err?.message || "unknown" });
    return null;
  }
}

async function sendRadarTestNotification(env, triggerChatId = null) {
  if (triggerChatId) await recordLastAdminChatId(env, triggerChatId);
  const cfg = await getWaRadarConfig(env);
  const modeLabel = cfg.notifyMode === "alarm"
    ? "🚨 Alarm Kuat (2x Ping + Pin Kritis)"
    : (cfg.notifyMode === "normal" ? "🔔 Bunyi Standar" : "🔔 Bunyi + Pin Kritis");
  const timeWib = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const delivery = await broadcastToAdmins(env,
    `🔔 *TES NOTIFIKASI AI RADAR WHATSAPP*\n\n` +
    `✅ Notifikasi push Telegram aktif & menyala pada pukul *${timeWib} WIB*!\n` +
    `• Mode Notifikasi: *${modeLabel}*\n` +
    `• Sumber Dipantau: Pribadi ${cfg.sources.private ? "✅" : "❌"} | Grup ${cfg.sources.group ? "✅" : "❌"} | Saluran ${cfg.sources.channel ? "✅" : "❌"}\n\n` +
    `💡 _Agar suara & pop-up selalu muncul di HP Anda: pastikan chat bot ini di Telegram tidak dalam mode Bisu (Unmute) dan aktifkan notifikasi prioritas tinggi di pengaturan Telegram HP._`,
    {
      parse_mode: "Markdown",
      disable_notification: false,
      extraChatIds: cfg.notifyChatIds || [],
      reply_markup: {
        inline_keyboard: [[{ text: "🎯 Menu AI Radar WA", callback_data: "menu_wa_radar" }]]
      }
    }
  );
  return delivery;
}

async function generateWaRadarDigest(env) {
  await ensureWaRadarTable(env);
  const rows = await env.DB.prepare(`
    SELECT id, source_type, chat_name, sender_name, urgency, category, summary, original_text, replied, created_at
    FROM wa_radar_alerts
    WHERE created_at >= datetime('now', '-24 hours')
    ORDER BY created_at DESC
    LIMIT 35
  `).all();
  const list = rows?.results || [];
  if (list.length === 0) {
    return {
      ok: true,
      count: 0,
      digest: "📋 *Ringkasan AI Radar WhatsApp (24 Jam Terakhir)*\n\nBelum ada pesan penting yang tercatat dalam 24 jam terakhir. Semua terpantau tenang! ✅"
    };
  }

  const rawItems = list.map((a, i) =>
    `${i + 1}. [${a.urgency.toUpperCase()} | ${a.source_type} | ${a.category}] ${a.chat_name} (${a.sender_name}): ${a.summary || a.original_text} (status: ${a.replied ? "sudah dibalas" : "belum dibalas"})`
  ).join("\n");

  try {
    const aiDigest = await askGemini(env, {
      prompt: `Berikut ${list.length} pesan penting WhatsApp dalam 24 jam terakhir:\n\n${rawItems}\n\nBuat Ringkasan Eksekutif (Executive Digest) yang terstruktur rapi dalam bahasa Indonesia:\n1. Kelompokkan berdasarkan prioritas (Mendesak / Penting / Info).\n2. Soroti hal yang masih memerlukan tindak lanjut atau balasan.\n3. Buat padat, jelas, dan mudah dipindai cepat di layar HP.`,
      systemPrompt: "Anda adalah Sekretaris Eksekutif AI yang merangkum laporan intelijen pesan WhatsApp harian secara padat, akurat, dan terstruktur.",
      tier: "light"
    });
    return {
      ok: true,
      count: list.length,
      digest: `🧠 *Ringkasan AI Radar WhatsApp (24 Jam • ${list.length} Info Penting)*\n\n${aiDigest}`
    };
  } catch (e) {
    const fallback = list.slice(0, 10).map((a, i) =>
      `${i + 1}. ${a.urgency === "critical" ? "🔴" : (a.urgency === "important" ? "🟠" : "🟡")} *${escapeRadarMd(a.chat_name)}*: ${escapeRadarMd(a.summary || a.original_text)}`
    ).join("\n");
    return {
      ok: true,
      count: list.length,
      digest: `📋 *Ringkasan Radar WhatsApp (24 Jam • ${list.length} Info)*\n\n${fallback}`
    };
  }
}

async function handleWhatsAppWebhook(env, payload, origin, ctx = null) {
  if (!payload || !payload.event) {
    return json({ ok: false, error: "Missing event in payload" }, 400);
  }

  // Sesi WhatsApp milik klien CS AI (cs_<tenantId>) ditangani terpisah dari bot utama
  if (isClientWaPayload(payload)) {
    return await handleClientWaEvent(env, payload, {
      notifyAdminFn: (txt, extra) => broadcastToAdmins(env, txt, extra)
    });
  }

  if (payload.event === "register_gateway") {
    const newUrl = String(payload.url || "").trim();
    if (newUrl) {
      const prevCfg = await getWaGatewayConfig(env);
      const isSameUrl = Boolean(prevCfg?.url && prevCfg.url.replace(/\/+$/, "") === newUrl.replace(/\/+$/, ""));
      await setWaGatewayConfig(env, newUrl, undefined);
      const patrolSyncTask = syncCctvPatrolToGateway(env).catch(() => {});
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(patrolSyncTask);
      const currentPhone = await getWaConnectedPhone(env, "default");
      if (currentPhone) {
        if (!isSameUrl) {
          await broadcastToAdmins(env,
            "🌐 *WhatsApp Gateway Berhasil Re-koneksi!*\n\n" +
            `URL Tunnel: \`${newUrl}\`\n` +
            `Status: ✅ Terhubung dengan nomor \`+${currentPhone}\`\n` +
            "Sesi WhatsApp tetap aktif & bot siap melayani chat.",
            {
              parse_mode: "Markdown",
              reply_markup: {
                inline_keyboard: [
                  [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
                ]
              }
            }
          );
        }
        return json({ ok: true, registered: newUrl, unchanged: isSameUrl });
      }

      await broadcastToAdmins(env,
        "🎉 *WhatsApp Gateway Termux Berhasil Terhubung!*\n\n" +
        `🌐 URL Gateway: \`${newUrl}\`\n` +
        "✅ Gateway di ponsel Android Anda telah aktif & Cloudflare Tunnel terhubung.\n\n" +
        "Silakan klik tombol di bawah untuk meminta QR Code dan menghubungkan WhatsApp Anda:",
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "📷 Minta QR Code WhatsApp", callback_data: "wa_scan_qr" }],
              [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
            ]
          }
        }
      );
      return json({ ok: true, registered: newUrl });
    }
    return json({ ok: false, error: "URL is empty" }, 400);
  }

  if (payload.event === "backup_creds") {
    const sessId = payload.session || "default";
    const credsJson = payload.credsJson;
    if (credsJson && credsJson.length > 50) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES(?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(`wa_creds_backup_${sessId}`, credsJson).run();
      return json({ ok: true, saved: true });
    }
    return json({ ok: false, error: "Empty credentials" }, 400);
  }

  if (payload.event === "restore_creds") {
    const sessId = payload.session || "default";
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(`wa_creds_backup_${sessId}`).first();
    if (row && row.value) {
      return json({ ok: true, credsJson: row.value });
    }
    return json({ ok: false, credsJson: null });
  }

  if (payload.event === "connected") {
    const phone = payload.phone || payload.id;
    const sessId = payload.session || "default";

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(`wa_connected_phone_${sessId}`, String(phone)).run();

    if (sessId === "default") {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('wa_connected_phone', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(String(phone)).run();
    }
    if (sessId === "bot2") {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('wa_connected_phone_bot2', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(String(phone)).run();
    }

    if (payload.lid) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES(?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(`wa_connected_lid_${sessId}`, String(payload.lid)).run();
      if (sessId === "default") {
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES('wa_connected_lid', ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
        `).bind(String(payload.lid)).run();
      }
    }

    if (payload.silent) {
      return json({ ok: true, silent: true });
    }

    const sessionLabel = payload.sessionName || (sessId === "bot2" ? "Bot WhatsApp Ke-2" : "Bot WhatsApp Utama");
    await broadcastToAdmins(env,
      `🎉 *${sessionLabel} Berhasil Terhubung!*\n\n` +
      `📱 Nomor HP: \`+${phone}\`\n` +
      `👤 Nama Akun: *${payload.name || "WhatsApp"}*\n\n` +
      "✅ Bot AI Multimediatama sekarang aktif melayani pesan dari akun WhatsApp ini secara otomatis!",
      { parse_mode: "Markdown" }
    );
    return json({ ok: true });
  }

  if (payload.event === "logged_out") {
    const sessId = payload.session || "default";
    if (sessId === "default") {
      await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_phone'").run();
      await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_lid'").run();
      await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_phone_default'").run();
      await env.DB.prepare("DELETE FROM settings WHERE key='wa_creds_backup_default'").run();
    } else {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_connected_phone_${sessId}`).run();
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_connected_lid_${sessId}`).run();
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_creds_backup_${sessId}`).run();
    }
    const sessionLabel = payload.sessionName || (sessId === "bot2" ? "Bot WhatsApp Ke-2" : "Bot WhatsApp Utama");
    await broadcastToAdmins(env,
      `⚠️ *${sessionLabel} Telah Dikeluarkan (Logged Out)!*\n\n` +
      `Keterangan: ${payload.reason || "Perangkat telah dikeluarkan dari aplikasi WhatsApp di HP"}\n\n` +
      "Untuk menghubungkan kembali, silakan buka menu WhatsApp di Telegram dan lakukan scan QR ulang.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "📷 Scan QR Code Baru", callback_data: "wa_scan_qr" }],
            [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
          ]
        }
      }
    );
    return json({ ok: true });
  }

  if (payload.event === "disconnected") {
    const sessId = payload.session || "default";
    if (payload.permanent) {
      if (sessId === "default") {
        await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_phone'").run();
        await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_lid'").run();
        await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_phone_default'").run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_connected_phone_${sessId}`).run();
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_connected_lid_${sessId}`).run();
      }
    }
    const sessionLabel = payload.sessionName || (sessId === "bot2" ? "Bot WhatsApp Ke-2" : "Bot WhatsApp Utama");
    await broadcastToAdmins(env,
      `⚠️ *Koneksi ${sessionLabel} Terputus Sementara!*\n\n` +
      `Keterangan: ${payload.reason || "Koneksi tertutup"}\n\n` +
      "🔄 Gateway sedang mencoba menyambungkan kembali otomatis tanpa perlu scan QR ulang.",
      { parse_mode: "Markdown" }
    );
    return json({ ok: true });
  }

  // Auto-pull konfigurasi Patroli CCTV dari D1 saat Termux startup / restart / reconnect
  if (payload.event === "get_cctv_patrol") {
    const cfg = await getCctvConfig(env);
    return json({
      ok: true,
      config: {
        patrolEnabled: cfg.patrolEnabled,
        patrolIntervalSec: cfg.patrolIntervalSec,
        sensitivity: cfg.sensitivity,
        cooldownSec: cfg.cooldownSec,
        mutedUntil: cfg.mutedUntil || 0,
        cameras: cfg.cameras || []
      }
    });
  }

  // Diagnostik kesehatan menyeluruh (Worker D1 + Gemini Models + Live Termux Gateway) tanpa membocorkan rahasia/token
  if (payload.event === "system_health_diag") {
    const waConfig = await getWaGatewayConfig(env);
    const replyMode = await getWaReplyMode(env);
    const keywords = await getWaKeywords(env);
    const connectedPhone = await getWaConnectedPhone(env, "default");
    const waMsgTrace = await getWaMsgTrace(env);
    const gwInfo = {
      configured: Boolean(waConfig?.url),
      host: waConfig?.url ? (() => { try { return new URL(waConfig.url).host; } catch { return "invalid"; } })() : null,
      reachable: false,
      httpStatus: null,
      diag: null,
      recentLogs: [],
      error: null
    };
    if (waConfig?.url) {
      const base = waConfig.url.replace(/\/+$/, "");
      const headers = { "x-gateway-secret": waConfig.secret || "multimedia-wa-secret-2026" };
      try {
        const [dRes, lRes] = await Promise.all([
          fetch(`${base}/diag`, { headers, signal: AbortSignal.timeout(8000) }),
          fetch(`${base}/logs?lines=30`, { headers, signal: AbortSignal.timeout(8000) }).catch(() => null)
        ]);
        gwInfo.httpStatus = dRes.status;
        if (dRes.ok) {
          gwInfo.reachable = true;
          gwInfo.diag = await dRes.json().catch(() => null);
        } else {
          gwInfo.error = `HTTP ${dRes.status}`;
        }
        if (lRes && lRes.ok) {
          const txt = await lRes.text().catch(() => "");
          gwInfo.recentLogs = txt.trim().split("\n").filter(Boolean).slice(-25);
        }
      } catch (gwErr) {
        gwInfo.error = gwErr?.message || "Gateway unreachable";
      }
    }
    const gemini = payload.checkGemini === false ? null : await diagnoseGeminiModels(env);
    return json({
      ok: true,
      at: new Date().toISOString(),
      wa: {
        replyMode,
        keywordCount: keywords.length,
        connectedPhone: connectedPhone || null,
        trace: waMsgTrace
      },
      gateway: gwInfo,
      gemini
    });
  }

  // Event deteksi gerak CCTV lokal dari jembatan Termux -> verifikasi Gemini Vision -> Alarm Telegram
  if (payload.event === "cctv_motion") {
    const motionPromise = processCctvMotionEvent(env, payload);
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(motionPromise);
    } else {
      await motionPromise;
    }
    return json({ ok: true, cctvMotion: true });
  }

  // Event khusus AI Radar dari Grup WA (@g.us) & Saluran (@newsletter) — HANYA PANTAU, TANPA BALAS!
  if (payload.event === "radar_message") {
    const radarPromise = processWaRadarMessage(env, payload);
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(radarPromise);
    } else {
      await radarPromise;
    }
    return json({ ok: true, radar: true });
  }

  if (payload.event === "message") {
    const res = await handleWhatsAppMessage(env, payload, origin);
    // Jalankan AI Radar SETELAH balasan WA selesai (via ctx.waitUntil) agar tidak bentrok rate-limit Gemini!
    const textRaw = String(payload.text || "").trim();
    if (!payload.fromMe || /^#radar\b/i.test(textRaw)) {
      const radarPayload = {
        ...payload,
        sourceType: "private",
        chatName: payload.name || payload.realPhone || payload.from,
        senderName: payload.name || payload.realPhone || payload.from,
        senderPhone: payload.realPhone || payload.from
      };
      const radarTask = processWaRadarMessage(env, radarPayload);
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(radarTask);
      } else {
        radarTask.catch(() => {});
      }
    }
    if (!res) return json({ ok: true, reply: null });
    if (typeof res === "object" && res.file) {
      return json({ ok: true, reply: res.reply, file: res.file });
    }
    return json({ ok: true, reply: res });
  }

  return json({ ok: true, status: "event received" });
}

async function sendAdminWhatsAppMenu(env, chatId) {
  const { url } = await getWaGatewayConfig(env);
  const status = await getWaGatewayStatus(env);
  const mode = await getWaReplyMode(env);
  const keywords = await getWaKeywords(env);
  const allowedDocs = await getWaDocAllowedNumbers(env);
  const modeBadge = mode === "keyword_only"
    ? "🔒 *Hanya Kata Kunci (Dibatasi)*"
    : "🤖 *Semua Pesan (AI Bebas)*";
  const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";

  const commonRows = [
    [{ text: "🎯 AI Radar & Filter WA", callback_data: "menu_wa_radar" }],
    [{ text: "🔔 Pengingat WhatsApp Harian", callback_data: "wa_daily_menu" }],
    [{ text: "🕌 Pengingat Sholat Otomatis", callback_data: "prayer_reminders_menu" }],
    [
      { text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" },
      { text: "🔐 Izin Dokumen", callback_data: "wa_doc_access_menu" }
    ],
    [
      { text: "🔁 Restart Koneksi WA", callback_data: "wa_restart_session" },
      { text: "🛠️ Perbaiki Sesi Pesan", callback_data: "wa_repair_session" }
    ],
    [
      { text: "🩺 Diagnostik & Log WA", callback_data: "wa_diag_check" },
      { text: "⚡ Update Kode Gateway", callback_data: "wa_update_gateway" }
    ],
    [{ text: "🔄 Refresh Status", callback_data: "wa_refresh_status" }],
    [
      { text: "👑 Panel Admin", callback_data: "menu_admin" },
      { text: "🔙 Menu Utama", callback_data: "menu_home" }
    ]
  ];

  let statusText = "";
  let buttons = [];

  if (!url) {
    statusText =
      "📱 *Integrasi WhatsApp Multi-Device (Multi-Bot)*\n\n" +
      "⚠️ *Status Gateway: Belum Dikonfigurasi*\n\n" +
      `🎯 *Mode Balasan:* ${modeBadge}\n` +
      `📝 *Kata Kunci Aktif:* ${keywords.length} kata kunci\n` +
      `🔐 *Izin Akses Dokumen:* ${allowedDocs.length} nomor diizinkan\n\n` +
      "Server WhatsApp Gateway belum dihubungkan. Atur URL Gateway terlebih dahulu.";
    buttons = [
      [{ text: "⚙️ Atur URL Gateway", callback_data: "wa_set_url_prompt" }],
      [{ text: "📖 Panduan Deploy Gateway", callback_data: "wa_guide" }],
      ...commonRows
    ];
  } else if (!status.ok) {
    statusText =
      "📱 *Integrasi WhatsApp Multi-Device (Multi-Bot)*\n\n" +
      `🌐 *URL Gateway:* ${url}\n` +
      "🔴 *Status Gateway: OFFLINE / TIDAK DAPAT DIHUBUNGI*\n" +
      `Keterangan: ${status.error || "Gagal terkoneksi"}\n\n` +
      `🎯 *Mode Balasan:* ${modeBadge}\n` +
      `📝 *Kata Kunci Aktif:* ${keywords.length} kata kunci\n` +
      `🔐 *Izin Akses Dokumen:* ${allowedDocs.length} nomor diizinkan\n\n` +
      "Pastikan WhatsApp Gateway di Termux berjalan dan URL dapat diakses.";
    buttons = [
      [{ text: "🚀 Buka Termux di HP", url: `${workerOrigin}/wa/open` }],
      [{ text: "🔄 Coba Hubungkan Ulang", callback_data: "wa_refresh_status" }],
      ...commonRows
    ];
  } else {
    // Sesi pelanggan CS AI tidak boleh tampil sebagai bot admin di menu ini.
    const sessions = Array.isArray(status.sessions)
      ? status.sessions.filter(s => s && !String(s.id || "").startsWith("cs_"))
      : [];
    const sessionDetails = [];
    const sessionRows = [];

    for (const [index, session] of sessions.entries()) {
      const id = String(session.id || (index === 0 ? "default" : `bot${index + 1}`));
      const name = session.name || (id === "default" ? "Bot Utama" : id === "bot2" ? "Bot Kedua" : `Bot ${index + 1}`);
      if (session.connected) {
        const phone = session.user?.phone ? `+${session.user.phone}` : "Aktif";
        const account = session.user?.name || "WhatsApp";
        const ping = typeof session.lastPongAgoSec === "number"
          ? `\n• Ping terakhir: ${session.lastPongAgoSec} detik lalu`
          : "";
        sessionDetails.push(
          `🤖 *${name}* (${id})\n• Status: 🟢 *TERHUBUNG*\n• Nomor: ${phone}\n• Akun: ${account}${ping}`
        );
        sessionRows.push([{ text: `🔌 Logout ${name}`, callback_data: `wa_disconnect_${id}` }]);
      } else {
        const state = session.hasQr
          ? "🟡 *QR SIAP DIPINDAI*"
          : session.status === "connecting" || session.status === "reconnecting"
            ? "🟠 *SEDANG MENYAMBUNG*"
            : session.hasSavedSession
              ? "🟠 *TERPUTUS (SESI TERSIMPAN)*"
              : "⚪ *BELUM TERHUBUNG*";
        const reason = session.lastDisconnect?.message
          ? `\n• Keterangan: ${String(session.lastDisconnect.message).slice(0, 180)}`
          : "";
        sessionDetails.push(`🤖 *${name}* (${id})\n• Status: ${state}${reason}`);
        sessionRows.push([{ text: `📷 Tampilkan QR ${name}`, callback_data: `wa_scan_qr_${id}` }]);
      }
    }

    if (!sessions.length && status.connected) {
      sessionDetails.push(
        `🤖 *Bot Utama*\n• Status: 🟢 *TERHUBUNG*\n• Nomor: ${status.user?.phone ? "+" + status.user.phone : "Aktif"}`
      );
      sessionRows.push([{ text: "🔌 Logout Bot Utama", callback_data: "wa_disconnect_default" }]);
    } else if (!sessions.length) {
      sessionDetails.push("Belum ada sesi WhatsApp admin yang terdaftar.");
      sessionRows.push([{ text: "📷 Minta QR Code WhatsApp", callback_data: "wa_scan_qr_default" }]);
    }

    statusText =
      "📱 *Kelola WhatsApp Multi-Device*\n\n" +
      `🌐 *Gateway:* ${url}\n` +
      "🟢 *Status Gateway: ONLINE*\n" +
      `🎯 *Mode Balasan:* ${modeBadge}\n` +
      `📝 *Kata Kunci Aktif:* ${keywords.length}\n` +
      `🔐 *Nomor Izin Dokumen:* ${allowedDocs.length}\n\n` +
      "──────── *STATUS SESI ADMIN* ────────\n" +
      sessionDetails.join("\n\n") +
      "\n\n────────────────────────────────\n" +
      (mode === "keyword_only"
        ? "\n🔒 Bot hanya membalas pesan yang cocok dengan kata kunci terdaftar."
        : "\n🤖 Bot membalas pesan masuk menggunakan AI Gemini.") +
      "\n📌 Sesi pelanggan CS AI tidak ditampilkan di menu admin ini.";

    buttons = [...sessionRows, ...commonRows];
  }

  await sendText(env, chatId, statusText, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function getDailyLimit(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='daily_limit'").first();
      if (row?.value && !isNaN(Number(row.value))) {
        return Math.max(1, Number(row.value));
      }
    }
  } catch (e) {
    console.error("Gagal membaca daily_limit dari settings:", e);
  }
  return Math.max(1, Number(env.DAILY_FREE_LIMIT || 30));
}

async function hasCustomDailyLimit(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='daily_limit'").first();
      return Boolean(row?.value && !isNaN(Number(row.value)));
    }
  } catch {
    return false;
  }
  return false;
}

async function getUserCustomLimit(env, userId) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
        .bind(`user_limit_${userId}`).first();
      if (row?.value !== undefined && row?.value !== null) {
        const val = String(row.value).trim().toLowerCase();
        if (val === "unlimited" || val === "-1" || val === "inf" || val === "vip") {
          return -1;
        }
        const n = parseInt(val, 10);
        if (!isNaN(n) && n >= 0) {
          return n;
        }
      }
    }
  } catch (e) {
    console.error("Gagal membaca user_limit:", e);
  }
  return null;
}

async function setUserCustomLimit(env, userId, limit) {
  const cleanId = String(userId || "").trim();
  if (!cleanId) return { ok: false, error: "ID Telegram tidak valid." };

  const valStr = String(limit === undefined || limit === null ? "" : limit).trim().toLowerCase();
  if (valStr === "reset" || valStr === "default" || valStr === "null" || valStr === "" || limit === null) {
    await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`user_limit_${cleanId}`).run();
    return { ok: true, reset: true, limit: null };
  }

  let finalVal;
  if (valStr === "unlimited" || valStr === "-1" || valStr === "vip" || valStr === "inf") {
    finalVal = "unlimited";
  } else {
    const num = parseInt(valStr, 10);
    if (isNaN(num) || num < 0 || num > 100000) {
      return { ok: false, error: "Jumlah kuota harus angka antara 0 sampai 100.000 atau 'unlimited'." };
    }
    finalVal = String(num);
  }

  await env.DB.prepare(`
    INSERT INTO settings(key, value) VALUES(?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `).bind(`user_limit_${cleanId}`, finalVal).run();

  return { ok: true, reset: false, limit: finalVal };
}

async function deleteUserRecord(env, userId) {
  const cleanId = String(userId || "").trim();
  if (!cleanId) return { ok: false, error: "ID Telegram tidak valid." };

  if (isAdmin(env, cleanId) || (await isUserAdmin(env, cleanId))) {
    return { ok: false, error: "Akun Administrator tidak dapat dihapus demi keamanan." };
  }

  if (env.DB) {
    await env.DB.prepare("DELETE FROM users WHERE telegram_id=?").bind(cleanId).run();
    await env.DB.prepare("DELETE FROM messages WHERE telegram_id=?").bind(cleanId).run();
    await env.DB.prepare("DELETE FROM usage_daily WHERE telegram_id=?").bind(cleanId).run();
    await env.DB.prepare("DELETE FROM settings WHERE key IN (?, ?, ?, ?, ?)").bind(
      `user_limit_${cleanId}`,
      `user_extra_quota_${cleanId}`,
      `user_role_${cleanId}`,
      `user_tz_${cleanId}`,
      `admin_state_${cleanId}`
    ).run();
  }

  return { ok: true, deleted: cleanId };
}

async function getUserExtraQuota(env, userId) {
  if (!env.DB) return 0;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(`user_extra_quota_${userId}`).first();
    if (row && row.value) return Math.max(0, parseInt(row.value, 10) || 0);

    const idStr = String(userId || "");
    if (idStr.startsWith("wa:")) {
      const bareId = idStr.slice(3);
      const r2 = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
        .bind(`user_extra_quota_${bareId}`).first();
      return Math.max(0, parseInt(r2?.value || "0", 10) || 0);
    } else {
      const r2 = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
        .bind(`user_extra_quota_wa:${idStr}`).first();
      return Math.max(0, parseInt(r2?.value || "0", 10) || 0);
    }
  } catch {
    return 0;
  }
}

async function getEffectiveUserLimit(env, userId) {
  if (isAdmin(env, userId) || (await isUserAdmin(env, userId))) {
    return {
      limit: -1,
      baseLimit: -1,
      extraQuota: 0,
      isCustom: false,
      isUnlimited: true,
      isAdmin: true
    };
  }

  const extraQuota = await getUserExtraQuota(env, userId);
  const custom = await getUserCustomLimit(env, userId);
  if (custom !== null) {
    return {
      limit: custom === -1 ? -1 : (custom + extraQuota),
      baseLimit: custom,
      extraQuota,
      isCustom: true,
      isUnlimited: custom === -1,
      isAdmin: false
    };
  }

  const globalLimit = await getDailyLimit(env);
  return {
    limit: globalLimit + extraQuota,
    baseLimit: globalLimit,
    extraQuota,
    isCustom: false,
    isUnlimited: false,
    isAdmin: false
  };
}

async function sendAdminUserQuotaMenu(env, chatId, page = 1) {
  const limit = 6;
  const offset = (page - 1) * limit;
  const totalUsersRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
  const total = Number(totalUsersRow?.n || 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const globalLimit = await getDailyLimit(env);
  const isCustomGlobal = await hasCustomDailyLimit(env);

  const { results } = await env.DB.prepare(
    "SELECT telegram_id, username, first_name, is_blocked, last_seen FROM users ORDER BY last_seen DESC LIMIT ? OFFSET ?"
  ).bind(limit, offset).all();
  const users = results || [];

  let text =
    `📊 *Pengaturan Kuota Harian Pengguna*\n\n` +
    `Silakan klik salah satu nama pengguna di bawah ini untuk mengatur batas kuota pesan hariannya secara individual.\n\n` +
    `• 🌐 *Kuota Umum Global:* ${globalLimit} pesan/hari (${isCustomGlobal ? "Kustom D1" : "Default Cloudflare"})\n` +
    `• 👥 *Total Pengguna:* ${total} orang\n` +
    `• 📄 *Halaman:* ${page} dari ${totalPages}\n\n`;

  if (users.length === 0) {
    text += `_Belum ada data pengguna yang terdaftar di database bot._\n`;
  } else {
    text += `*Daftar Nama Pengguna:*\n`;
    for (let i = 0; i < users.length; i++) {
      const u = users[i];
      const num = offset + i + 1;
      const effective = await getEffectiveUserLimit(env, u.telegram_id);
      const name = u.first_name || (u.username ? `@${u.username}` : `ID ${u.telegram_id}`);
      const limitTag = effective.isUnlimited
        ? "👑 Unlimited"
        : (effective.isCustom ? `⭐ ${effective.limit}/hari (Khusus)` : `${effective.limit}/hari`);
      text += `${num}. *${escapeHtml(name)}* — ${limitTag}\n`;
    }
    text += `\n_Klik tombol pengguna di bawah untuk mengatur kuotanya:_`;
  }

  const inlineKeyboard = [];

  // Tombol untuk masing-masing user
  users.forEach((u) => {
    const name = u.first_name || (u.username ? `@${u.username}` : u.telegram_id);
    const shortName = name.length > 20 ? name.slice(0, 18) + ".." : name;
    inlineKeyboard.push([
      { text: `👤 ${shortName} (Atur Kuota)`, callback_data: `q_user_${u.telegram_id}` }
    ]);
  });

  // Navigasi pagination
  const navRow = [];
  if (page > 1) {
    navRow.push({ text: "⬅️ Sebelumnya", callback_data: `menu_quotas_p${page - 1}` });
  }
  if (page < totalPages) {
    navRow.push({ text: "Berikutnya ➡️", callback_data: `menu_quotas_p${page + 1}` });
  }
  if (navRow.length > 0) inlineKeyboard.push(navRow);

  // Opsi kuota umum
  inlineKeyboard.push([
    { text: "🌐 Atur Kuota Umum (Semua User)", callback_data: "edit_global_quota" }
  ]);

  // Tombol navigasi panel
  inlineKeyboard.push([
    { text: "👑 Panel Admin", callback_data: "menu_admin" },
    { text: "🔙 Menu Utama", callback_data: "menu_home" }
  ]);

  await sendText(env, chatId, text, {
    reply_markup: { inline_keyboard: inlineKeyboard }
  });
}

async function sendUserQuotaDetailMenu(env, chatId, targetId) {
  const targetUser = await env.DB.prepare("SELECT telegram_id, username, first_name, is_blocked FROM users WHERE telegram_id=?").bind(targetId).first();
  const displayName = targetUser
    ? `${targetUser.first_name || ""}${targetUser.username ? ` (@${targetUser.username})` : ""}`.trim()
    : `ID ${targetId}`;

  const effective = await getEffectiveUserLimit(env, targetId);
  const targetTz = await getUserTimezone(env, targetId);
  const tzMeta = TIMEZONE_OPTIONS[targetTz] || { name: targetTz, short: targetTz, flag: "🌐" };
  const globalLimit = await getDailyLimit(env);

  const row = await env.DB.prepare("SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?")
    .bind(targetId, today(targetTz)).first();
  const count = Number(row?.message_count || 0);

  const quotaLabel = effective.isUnlimited
    ? "👑 Unlimited (Tanpa Batas)"
    : `${effective.limit} pesan/hari ${effective.isCustom ? "⭐ (Khusus Personal)" : `(Mengikuti Kuota Umum ${globalLimit}/hari)`}`;

  const remaining = effective.isUnlimited ? "Tanpa Batas" : `${Math.max(0, effective.limit - count)} pesan`;

  const text =
    `⚙️ *Pengaturan Kuota Pengguna*\n\n` +
    `• 👤 *Nama Pengguna:* *${escapeHtml(displayName)}*\n` +
    `• 🆔 *ID Telegram:* \`${targetId}\`\n` +
    `• 📊 *Batas Kuota Saat Ini:* *${quotaLabel}*\n` +
    `• 💬 *Pesan Terpakai Hari Ini:* ${count} pesan\n` +
    `• ⏳ *Sisa Kuota Hari Ini:* ${remaining}\n` +
    `• 🌐 *Zona Waktu:* ${tzMeta.flag} ${tzMeta.name}\n\n` +
    `Pilih kuota cepat di bawah ini atau klik **✏️ Masukkan Angka Manual**:`;

  const keyboard = [
    [
      { text: "25 / hari", callback_data: `sq_${targetId}_25` },
      { text: "50 / hari", callback_data: `sq_${targetId}_50` },
      { text: "100 / hari", callback_data: `sq_${targetId}_100` }
    ],
    [
      { text: "200 / hari", callback_data: `sq_${targetId}_200` },
      { text: "500 / hari", callback_data: `sq_${targetId}_500` },
      { text: "👑 Unlimited", callback_data: `sq_${targetId}_unlimited` }
    ],
    [
      { text: "✏️ Masukkan Angka Manual", callback_data: `sq_manual_${targetId}` }
    ],
    [
      { text: `↩️ Kembalikan ke Kuota Umum (${globalLimit}/hr)`, callback_data: `sq_${targetId}_reset` }
    ],
    [
      { text: `🔄 Reset Pemakaian Hari Ini (${count} ➔ 0)`, callback_data: `sq_resetusage_${targetId}` }
    ],
    [
      { text: "🗑️ Hapus Pengguna", callback_data: `sq_del_${targetId}` }
    ],
    [
      { text: "🔙 Kembali ke Daftar Pengguna", callback_data: "edit_quota" }
    ]
  ];

  await sendText(env, chatId, text, {
    reply_markup: { inline_keyboard: keyboard }
  });
}

async function getUserRole(env, userId) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(`user_role_${userId}`).first();
      if (row?.value && ROLE_CONFIG[row.value]) {
        return row.value;
      }
    }
  } catch (e) {
    console.error("Gagal membaca user role:", e);
  }
  return "general";
}

async function setUserRole(env, userId, role) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES(?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(`user_role_${userId}`, role).run();
    }
  } catch (e) {
    console.error("Gagal menyimpan user role:", e);
  }
}

async function getWebsites(env) {
  let main = "";
  let catalog = "";
  let others = [];
  try {
    if (env.DB) {
      const rows = await env.DB.prepare(
        "SELECT key, value FROM settings WHERE key IN ('website_main', 'website_catalog', 'website_others')"
      ).all();
      for (const row of rows.results || []) {
        if (row.key === "website_main") main = row.value.trim();
        if (row.key === "website_catalog") catalog = row.value.trim();
        if (row.key === "website_others") {
          try {
            const parsed = JSON.parse(row.value);
            if (Array.isArray(parsed)) others = parsed;
          } catch {}
        }
      }
    }
  } catch (e) {
    console.error("Gagal mengambil data website:", e);
  }
  return {
    main: main || env.WEBSITE_MAIN_URL || "",
    catalog: catalog || env.WEBSITE_CATALOG_URL || "https://wa.me/c/6285318766057",
    others: others || []
  };
}

async function saveOtherWebsites(env, others) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('website_others', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(JSON.stringify(others)).run();
    }
  } catch (e) {
    console.error("Gagal menyimpan website_others:", e);
  }
}

async function addOtherWebsite(env, name, url) {
  let cleanUrl = String(url || "").trim();
  if (!/^https?:\/\//i.test(cleanUrl)) cleanUrl = "https://" + cleanUrl;
  const cleanName = String(name || "").trim() || "Website";
  const { others } = await getWebsites(env);
  const newId = "web_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
  const item = { id: newId, name: cleanName, url: cleanUrl };
  const updated = [...others, item];
  await saveOtherWebsites(env, updated);
  return { ok: true, item, others: updated };
}

async function deleteOtherWebsite(env, idOrName) {
  const { others } = await getWebsites(env);
  const query = String(idOrName || "").trim().toLowerCase();
  const updated = others.filter(w => w.id !== idOrName && w.name.toLowerCase() !== query);
  const removed = others.length - updated.length;
  if (removed > 0) {
    await saveOtherWebsites(env, updated);
  }
  return { ok: true, removed, others: updated };
}

// Tampilan Daftar Website Publik (Untuk Pengguna Biasa & Pengunjung)
// FITUR KELOLA/TAMBAH/HAPUS TIDAK DITAMPILKAN DI SINI
async function sendWebsitesMenu(env, chatId, admin = false) {
  const { main, catalog, others } = await getWebsites(env);

  let text = `🌐 *Daftar Website Multimediatama*\n\n` +
    `1. 🏠 *Website Utama:*\n${main || "(Belum diatur)"}\n\n` +
    `2. 📑 *Website Katalog:*\n${catalog || "(Belum diatur)"}\n\n`;

  if (others && others.length > 0) {
    text += `*Daftar Website Lainnya:*\n`;
    others.forEach((w, idx) => {
      text += `${idx + 3}. 🌐 *${w.name}:*\n${w.url}\n\n`;
    });
  }

  text += `Silakan klik tombol di bawah untuk mengunjungi website kami:`;

  const inlineKeyboard = [];

  const visitRow = [];
  if (main && /^https?:\/\//i.test(main)) {
    visitRow.push({ text: "🏠 Buka Web Utama", url: main });
  }
  if (catalog && /^https?:\/\//i.test(catalog)) {
    visitRow.push({ text: "📑 Buka Web Katalog", url: catalog });
  }
  if (visitRow.length > 0) inlineKeyboard.push(visitRow);

  // Tombol tautan untuk website tambahan (2 tombol per baris)
  if (others && others.length > 0) {
    for (let i = 0; i < others.length; i += 2) {
      const row = [];
      const item1 = others[i];
      if (item1 && /^https?:\/\//i.test(item1.url)) {
        row.push({ text: `🌐 ${item1.name}`, url: item1.url });
      }
      if (i + 1 < others.length) {
        const item2 = others[i + 1];
        if (item2 && /^https?:\/\//i.test(item2.url)) {
          row.push({ text: `🌐 ${item2.name}`, url: item2.url });
        }
      }
      if (row.length > 0) inlineKeyboard.push(row);
    }
  }

  // Khusus admin, sertakan tombol pintas untuk membuka Panel Kelola Website
  if (admin) {
    inlineKeyboard.push([
      { text: "⚙️ Kelola Website (Khusus Admin)", callback_data: "admin_manage_websites" }
    ]);
  }

  inlineKeyboard.push([
    { text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }
  ]);

  await sendText(env, chatId, text, {
    reply_markup: { inline_keyboard: inlineKeyboard }
  });
}

// Panel Pengaturan Website Khusus Administrator
// HANYA BISA DIAKSES OLEH ADMINISTRATOR
async function sendAdminWebsitesMenu(env, chatId) {
  const { main, catalog, others } = await getWebsites(env);

  let text = `👑 *Panel Pengaturan Website (Khusus Administrator)*\n\n` +
    `Kelola website utama, website katalog, dan website lain yang ditampilkan kepada pengguna.\n\n` +
    `1. 🏠 *Website Utama:*\n${main || "(Belum diatur)"}\n\n` +
    `2. 📑 *Website Katalog:*\n${catalog || "(Belum diatur)"}\n\n`;

  if (others && others.length > 0) {
    text += `*Daftar Website Lainnya:*\n`;
    others.forEach((w, idx) => {
      text += `${idx + 3}. 🌐 *${w.name}:*\n${w.url}\n\n`;
    });
  }

  text += `Silakan pilih menu pengaturan website di bawah ini:`;

  const inlineKeyboard = [
    [
      { text: "➕ Tambah Website Lain", callback_data: "add_website" }
    ],
    [
      { text: "✏️ Atur Website Utama", callback_data: "edit_web_main" },
      { text: "✏️ Atur Website Katalog", callback_data: "edit_web_catalog" }
    ]
  ];

  if (others && others.length > 0) {
    inlineKeyboard.push([
      { text: "🗑️ Hapus Website Lain", callback_data: "manage_other_websites" }
    ]);
  }

  inlineKeyboard.push([
    { text: "🗑️ Reset Semua Website", callback_data: "reset_websites" }
  ]);

  inlineKeyboard.push([
    { text: "👁️ Lihat Tampilan Pengguna", callback_data: "menu_websites" },
    { text: "👑 Panel Admin", callback_data: "menu_admin" }
  ]);

  await sendText(env, chatId, text, {
    reply_markup: { inline_keyboard: inlineKeyboard }
  });
}

async function sendStaffMenu(env, chatId, activeRole = "general", admin = false) {
  const current = ROLE_CONFIG[activeRole] || ROLE_CONFIG.general;

  let text = `👥 *Divisi Karyawan AI Multimediatama*\n\n` +
    `Staf AI yang bertugas: *${current.title}* (${current.badge})\n\n` +
    "Pilih staf ahli AI yang ingin Anda tugaskan untuk mendampingi Anda:\n\n" +
    "1. 🎵 **Spesialis TikTok Affiliate**\n" +
    "   _Riset hook 3 detik, skrip video FYP, arahan scene & keranjang kuning_\n\n" +
    "2. 🛍️ **Spesialis Shopee Affiliate**\n" +
    "   _Copywriting racun Shopee, promo diskon/ongkir, Shopee Video_\n\n" +
    "3. 📘 **Spesialis Konten Facebook**\n" +
    "   _Postingan feed interaktif, Cerita/Story viral, & Facebook Reels_\n\n" +
    "4. 💻 **Tim IT & Software Engineer**\n" +
    "   _Coding multi-bahasa, perbaikan bug, arsitektur sistem, & API cloud_\n\n" +
    "5. 📋 **Sekretaris Eksekutif**\n" +
    "   _Draf surat resmi, email bisnis, notula rapat, & agenda kerja_\n\n" +
    "6. 💰 **Staff Keuangan & Akuntansi**\n" +
    "   _Kalkulasi HPP, margin laba, pencatatan cash flow, & budgeting_\n\n" +
    "7. 🤖 **Mode Asisten Umum (Default)**\n" +
    "   _Mode standar serbaguna untuk semua kebutuhan tanya jawab umum_\n\n" +
    "Klik tombol staf di bawah untuk mengaktifkan:";

  const inlineKeyboard = [
    [
      { text: `${activeRole === "tiktok_affiliate" ? "✅ " : ""}🎵 TikTok Affiliate`, callback_data: "set_role_tiktok_affiliate" },
      { text: `${activeRole === "shopee_affiliate" ? "✅ " : ""}🛍️ Shopee Affiliate`, callback_data: "set_role_shopee_affiliate" }
    ],
    [
      { text: `${activeRole === "facebook_content" ? "✅ " : ""}📘 Konten Facebook`, callback_data: "set_role_facebook_content" },
      { text: `${activeRole === "it_team" ? "✅ " : ""}💻 Tim IT & Dev`, callback_data: "set_role_it_team" }
    ],
    [
      { text: `${activeRole === "secretary" ? "✅ " : ""}📋 Sekretaris`, callback_data: "set_role_secretary" },
      { text: `${activeRole === "finance" ? "✅ " : ""}💰 Staff Keuangan`, callback_data: "set_role_finance" }
    ],
    [
      { text: `${activeRole === "general" ? "✅ " : ""}🤖 Mode Asisten Umum (Default)`, callback_data: "set_role_general" }
    ]
  ];

  if (admin) {
    inlineKeyboard.push([
      { text: "👑 Panel Admin", callback_data: "menu_admin" },
      { text: "🔙 Menu Utama", callback_data: "menu_home" }
    ]);
  } else {
    inlineKeyboard.push([
      { text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }
    ]);
  }

  await sendText(env, chatId, text, {
    reply_markup: { inline_keyboard: inlineKeyboard }
  });
}

function getPersistentReplyKeyboard(admin = false) {
  const keyboard = [
    [{ text: "🏠 Menu Utama" }, { text: "👥 Karyawan AI" }],
    [{ text: "🌐 Website & Katalog" }, { text: "💎 Beli Kuota Pesan" }],
    [{ text: "📊 Cek Kuota" }, { text: "💬 Chat AI" }]
  ];
  if (admin) {
    keyboard.push([{ text: "👑 Panel Admin" }, { text: "⚙️ Pengaturan" }]);
  } else {
    keyboard.push([{ text: "⚙️ Pengaturan" }, { text: "📖 Panduan" }]);
  }
  return {
    keyboard,
    resize_keyboard: true,
    is_persistent: true
  };
}

async function sendStartMenu(env, chatId, user, admin) {
  const bannerUrl = env.BANNER_URL || "https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/assets/banner.jpg";
  const firstName = user?.first_name || "";
  const userId = String(user?.telegram_id || chatId);
  const userTz = await getUserTimezone(env, userId);
  const greeting = getGreeting(userTz);
  const botTitle = env.BOT_NAME || "Multimediatama Ai Bot";
  const caption = env.GREETING_MESSAGE ||
    (`${greeting}, *Selamat datang di ${botTitle}*${firstName ? `, ${firstName}` : ""}!\n\n` +
    `Saya adalah asisten AI cerdas yang siap membantu Anda kapan saja. Silakan pilih menu di bawah ini:`);

  const inlineKeyboard = [
    [
      { text: "💬 Chat AI", callback_data: "menu_chat" },
      { text: "👥 Karyawan AI", callback_data: "menu_staff" }
    ],
    [
      { text: "🛠️ Layanan", callback_data: "menu_services" },
      { text: "📖 Panduan", callback_data: "menu_guide" }
    ],
    [
      { text: "💎 Beli Kuota Pesan", callback_data: "user_buy_quota" },
      { text: "⚙️ Pengaturan", callback_data: "menu_settings" }
    ],
    [
      { text: "ℹ️ Informasi", callback_data: "menu_info" }
    ]
  ];

  if (admin) {
    inlineKeyboard.push([
      { text: "📱 Kelola Termux", callback_data: "termux_menu" }
    ]);
    inlineKeyboard.push([
      { text: "👑 Panel Administrator", callback_data: "menu_admin" }
    ]);
  }

  await sendPhoto(env, chatId, bannerUrl, caption, {
    reply_markup: { inline_keyboard: inlineKeyboard }
  });

  // Tampilkan persistent reply keyboard di bagian bawah chat (selalu aktif dan terlihat di layar)
  await sendText(env, chatId, "👇 *Tombol Menu Utama selalu aktif di keyboard bawah layar Anda:*", {
    reply_markup: getPersistentReplyKeyboard(admin)
  });
}

async function ensureUser(env, from) {
  await env.DB.prepare(`
    INSERT INTO users(telegram_id, username, first_name)
    VALUES(?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username=excluded.username, first_name=excluded.first_name, last_seen=datetime('now')
  `).bind(String(from.id), from.username || "", from.first_name || "").run();
  return env.DB.prepare("SELECT * FROM users WHERE telegram_id=?").bind(String(from.id)).first();
}

async function saveMessage(env, id, role, content) {
  await env.DB.prepare("INSERT INTO messages(telegram_id, role, content) VALUES(?,?,?)")
    .bind(String(id), role, content.slice(0, 12000)).run();
  await env.DB.prepare(`
    DELETE FROM messages WHERE telegram_id=? AND id NOT IN
    (SELECT id FROM messages WHERE telegram_id=? ORDER BY id DESC LIMIT 30)
  `).bind(String(id), String(id)).run();
}

async function getHistory(env, id) {
  const { results } = await env.DB.prepare(
    "SELECT role, content FROM messages WHERE telegram_id=? ORDER BY id DESC LIMIT 12"
  ).bind(String(id)).all();
  return (results || []).reverse();
}

async function allowed(env, id, admin, timezone) {
  if (admin) return true;
  const user = await env.DB.prepare("SELECT is_blocked FROM users WHERE telegram_id=?")
    .bind(String(id)).first();
  if (user?.is_blocked) return false;

  const effective = await getEffectiveUserLimit(env, id);
  if (effective.isUnlimited) return true;

  const tz = timezone || (await getUserTimezone(env, id));
  const userToday = today(tz);
  const row = await env.DB.prepare(
    "SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?"
  ).bind(String(id), userToday).first();
  const count = Number(row?.message_count || 0);

  // Jika penggunaan hari ini belum mencapai baseLimit (kuota harian), izinkan
  if (count < effective.baseLimit) return true;

  // Jika kuota harian habis, cek apakah punya kuota berbayar (extraQuota)
  if (effective.extraQuota > 0) return true;

  return false;
}

async function incrementUsage(env, id, timezone) {
  const tz = timezone || (await getUserTimezone(env, id));
  const userToday = today(tz);

  try {
    const effective = await getEffectiveUserLimit(env, id);
    if (!effective.isUnlimited && effective.extraQuota > 0) {
      const row = await env.DB.prepare(
        "SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?"
      ).bind(String(id), userToday).first();
      const count = Number(row?.message_count || 0);

      // Jika kuota harian sudah habis dan menggunakan extraQuota, kurangi extraQuota
      if (count >= effective.baseLimit) {
        await env.DB.prepare(`
          UPDATE settings
          SET value = CAST(MAX(0, CAST(value AS INTEGER) - 1) AS TEXT)
          WHERE key = ?
        `).bind(`user_extra_quota_${id}`).run().catch(() => {});
      }
    }
  } catch (err) {
    console.warn("Gagal update extraQuota saat incrementUsage:", err);
  }

  await env.DB.prepare(`
    INSERT INTO usage_daily(telegram_id, usage_date, message_count) VALUES(?,?,1)
    ON CONFLICT(telegram_id, usage_date) DO UPDATE SET message_count=message_count+1
  `).bind(String(id), userToday).run();
}

async function extractIncoming(env, message) {
  if (message.photo?.length) {
    const file = await getTelegramFile(env, message.photo[message.photo.length - 1].file_id);
    return { prompt: message.caption || "Analisis gambar ini dan jelaskan secara rinci.", media: { ...file, mimeType: "image/jpeg" } };
  }
  if (message.document) {
    const doc = message.document;
    const mime = doc.mime_type || "application/octet-stream";
    if (mime !== "application/pdf") {
      return { prompt: "Lampiran dokumen selain PDF hanya didukung pada fitur Arsip Dokumen khusus Administrator. Pengguna reguler saat ini dapat mengirimkan teks, foto, audio, atau dokumen PDF.", media: null, skipAI: true };
    }
    const file = await getTelegramFile(env, doc.file_id);
    return { prompt: message.caption || "Analisis PDF ini. Buat ringkasan, poin penting, dan jawab pertanyaan saya.", media: { ...file, mimeType: "application/pdf" } };
  }
  if (message.voice || message.audio) {
    const item = message.voice || message.audio;
    const file = await getTelegramFile(env, item.file_id);
    const mime = item.mime_type || (message.voice ? "audio/ogg" : "audio/mpeg");
    return { prompt: "Transkripsikan audio ini terlebih dahulu, lalu jelaskan inti pembicaraannya dalam bahasa Indonesia.", media: { ...file, mimeType: mime } };
  }
  return { prompt: message.text || message.caption || "", media: null };
}

async function handleSaveApiKey(env, chatId, newKey) {
  const cleanKey = String(newKey || "").trim();
  await sendText(env, chatId, "⏳ Sedang memverifikasi API Key ke Google AI Studio...");

  const test = await validateGeminiKey(cleanKey);
  if (!test.ok) {
    await sendText(env, chatId,
      `❌ API Key tidak valid atau ditolak Google:\n${test.error}\n\n` +
      "Pastikan Anda menyalin API Key yang benar dari Google AI Studio:\n" +
      "https://aistudio.google.com/\n\n" +
      "Silakan coba lagi dengan mengirimkan API Key yang valid atau gunakan /setkey.",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🌐 Buka Google AI Studio", url: "https://aistudio.google.com/" }],
            [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
    return;
  }

  await env.DB.prepare(`
    INSERT INTO settings(key, value) VALUES('gemini_api_key', ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `).bind(cleanKey).run();
  await env.DB.prepare("DELETE FROM settings WHERE key='gemini_model_health'").run().catch(() => {});

  await sendText(env, chatId,
    `✅ API Key Gemini berhasil diperbarui dan aktif!\n\n` +
    `• Key aktif: ${maskKey(cleanKey)}\n` +
    `• Sumber: Database D1 (Kustom)\n` +
    `• Status: Terverifikasi valid\n\n` +
    `Bot sekarang akan menggunakan API Key ini untuk semua interaksi AI.\n` +
    `Gunakan /getkey untuk melihat info atau /resetkey untuk kembali ke default Cloudflare.`
  );
}

async function sendAdminPaymentMenu(env, chatId) {
  const danaConfig = await getDanaConfig(env);

  let totalSuccess = 0;
  let totalAmount = 0;
  let totalPending = 0;
  let todayCount = 0;
  let todayAmount = 0;

  try {
    const stats = await env.DB.prepare(`
      SELECT 
        COUNT(CASE WHEN status = 'SUCCESS' THEN 1 END) as success_count,
        SUM(CASE WHEN status = 'SUCCESS' THEN amount ELSE 0 END) as success_sum,
        COUNT(CASE WHEN status = 'PENDING' THEN 1 END) as pending_count,
        COUNT(CASE WHEN status = 'SUCCESS' AND date(datetime(created_at, '+7 hours')) = date('now', '+7 hours') THEN 1 END) as today_count,
        SUM(CASE WHEN status = 'SUCCESS' AND date(datetime(created_at, '+7 hours')) = date('now', '+7 hours') THEN amount ELSE 0 END) as today_sum
      FROM transactions
    `).first();

    if (stats) {
      totalSuccess = stats.success_count || 0;
      totalAmount = stats.success_sum || 0;
      totalPending = stats.pending_count || 0;
      todayCount = stats.today_count || 0;
      todayAmount = stats.today_sum || 0;
    }
  } catch (e) {
    console.error("Gagal load payment stats:", e);
  }

  const text =
    `💳 *Manajemen Transaksi & Pembayaran Multimediatama*\n\n` +
    `📱 *Metode Pembayaran Resmi:*\n` +
    `• *Jenis Pembayaran:* Transfer DANA (Verifikasi AI Vision)\n` +
    `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
    `• *Atas Nama:* *${danaConfig.name}*\n` +
    `• *Status Verifikasi AI:* ${danaConfig.enabled ? "🟢 Aktif Otomatis" : "🔴 Dinonaktifkan"}\n\n` +
    `📊 *Statistik Seluruh Transaksi Database:*\n` +
    `• Total Transaksi Lunas: \`${totalSuccess}\` transaksi\n` +
    `• Total Omset Masuk: *Rp ${Number(totalAmount).toLocaleString("id-ID")}*\n` +
    `• Menunggu Bayar (Pending): \`${totalPending}\` transaksi\n` +
    `• Omset Lunas Hari Ini: *Rp ${Number(todayAmount).toLocaleString("id-ID")}* (\`${todayCount}\` transaksi)\n\n` +
    `_Seluruh riwayat pembayaran tersimpan rapi dan dapat difilter berdasarkan rentang tanggal._`;

  const buttons = [
    [
      { text: "📋 Semua Transaksi", callback_data: "doku_list_trans" },
      { text: "🔍 Filter Rentang Tanggal", callback_data: "trans_filter_menu" }
    ],
    [
      { text: "🧾 Buat Tagihan Bebas", callback_data: "doku_create_invoice_prompt" },
      { text: "📱 Pengaturan DANA", callback_data: "menu_admin_dana" }
    ],
    [
      { text: "👑 Panel Admin", callback_data: "menu_admin" },
      { text: "🔙 Menu Utama", callback_data: "menu_home" }
    ]
  ];

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

function parseDateRangeInput(inputText) {
  if (!inputText) return null;
  const clean = inputText.trim();

  // Match YYYY-MM-DD or DD-MM-YYYY or DD/MM/YYYY or YYYY/MM/DD
  const dateRegex = /\b(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})\b/g;
  const matches = clean.match(dateRegex);
  if (!matches || matches.length === 0) return null;

  function toIsoDate(dStr) {
    const parts = dStr.replace(/\//g, "-").split("-");
    if (parts[0].length === 4) {
      // YYYY-MM-DD
      const y = parts[0];
      const m = parts[1].padStart(2, "0");
      const d = parts[2].padStart(2, "0");
      return `${y}-${m}-${d}`;
    } else if (parts[2].length === 4) {
      // DD-MM-YYYY
      const d = parts[0].padStart(2, "0");
      const m = parts[1].padStart(2, "0");
      const y = parts[2];
      return `${y}-${m}-${d}`;
    }
    return null;
  }

  const d1 = toIsoDate(matches[0]);
  if (!d1) return null;
  const d2 = matches.length >= 2 ? (toIsoDate(matches[1]) || d1) : d1;

  const startDate = d1 <= d2 ? d1 : d2;
  const endDate = d1 <= d2 ? d2 : d1;
  return { startDate, endDate };
}

async function sendAdminTransactionFilterMenu(env, chatId) {
  const text =
    `🔍 *Filter Riwayat Transaksi Berdasarkan Tanggal* 📅\n\n` +
    `Pilih rentang tanggal cepat di bawah ini untuk melihat transaksi, atau gunakan opsi input kustom untuk menentukan tanggal spesifik:`;

  const buttons = [
    [
      { text: "📅 Hari Ini", callback_data: "trans_filter_today" },
      { text: "📅 Kemarin", callback_data: "trans_filter_yesterday" }
    ],
    [
      { text: "📅 7 Hari Terakhir", callback_data: "trans_filter_7days" },
      { text: "📅 30 Hari Terakhir", callback_data: "trans_filter_30days" }
    ],
    [
      { text: "📅 Bulan Ini", callback_data: "trans_filter_this_month" },
      { text: "📅 Bulan Lalu", callback_data: "trans_filter_last_month" }
    ],
    [
      { text: "🗓️ Input Rentang Tanggal Kustom", callback_data: "trans_filter_custom_prompt" }
    ],
    [
      { text: "🔙 Kembali ke Manajemen Transaksi", callback_data: "menu_payment" }
    ]
  ];

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function sendFilteredTransactionsList(env, chatId, startDate, endDate, rangeLabel, page = 1) {
  const pageSize = 8;
  const offset = (page - 1) * pageSize;

  let summary = { total_count: 0, success_count: 0, success_sum: 0, pending_count: 0 };
  let transactions = [];

  try {
    const statRow = await env.DB.prepare(`
      SELECT 
        COUNT(*) as total_count,
        COUNT(CASE WHEN status = 'SUCCESS' THEN 1 END) as success_count,
        SUM(CASE WHEN status = 'SUCCESS' THEN amount ELSE 0 END) as success_sum,
        COUNT(CASE WHEN status = 'PENDING' THEN 1 END) as pending_count
      FROM transactions
      WHERE date(datetime(created_at, '+7 hours')) >= ? AND date(datetime(created_at, '+7 hours')) <= ?
    `).bind(startDate, endDate).first();

    if (statRow) {
      summary = {
        total_count: statRow.total_count || 0,
        success_count: statRow.success_count || 0,
        success_sum: statRow.success_sum || 0,
        pending_count: statRow.pending_count || 0
      };
    }

    const rows = await env.DB.prepare(`
      SELECT * FROM transactions
      WHERE date(datetime(created_at, '+7 hours')) >= ? AND date(datetime(created_at, '+7 hours')) <= ?
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `).bind(startDate, endDate, pageSize, offset).all();

    transactions = rows?.results || [];
  } catch (err) {
    console.error("Gagal load filtered transactions:", err);
  }

  const totalPages = Math.max(1, Math.ceil(summary.total_count / pageSize));

  let text =
    `📅 *Riwayat Transaksi: ${rangeLabel}*\n` +
    `• Periode: \`${startDate}\` s/d \`${endDate}\` (WIB)\n\n` +
    `📊 *Ringkasan Periode:*\n` +
    `• Total Transaksi: \`${summary.total_count}\` transaksi\n` +
    `• Lunas (Sukses): \`${summary.success_count}\` (*Rp ${Number(summary.success_sum).toLocaleString("id-ID")}*)\n` +
    `• Menunggu Bayar (Pending): \`${summary.pending_count}\` transaksi\n\n`;

  if (transactions.length === 0) {
    text += `_Tidak ada transaksi yang tercatat pada rentang tanggal ini._`;
  } else {
    text += `📋 *Daftar Transaksi (Halaman ${page}/${totalPages}):*\n\n`;
    text += transactions.map((t, idx) => {
      const itemNum = offset + idx + 1;
      const date = t.created_at ? t.created_at.slice(0, 16) : "-";
      const icon = t.status === "SUCCESS" ? "🟢 LUNAS" : (t.status === "FAILED" || t.status === "CANCELLED" ? "🔴 " + t.status : "🟡 PENDING");
      const client = t.customer_name ? `${t.customer_name} (${t.customer_phone || t.user_id})` : (t.customer_phone || t.user_id);
      return `${itemNum}. *[${icon}]* \`${t.invoice_number}\`\n   • Nominal: *Rp ${Number(t.amount).toLocaleString("id-ID")}*\n   • Tipe: \`${t.transaction_type}\` (${t.platform})\n   • Pelanggan: *${client}*\n   • Waktu: ${date}`;
    }).join("\n\n");
  }

  const buttons = [];
  const navRow = [];
  if (page > 1) {
    navRow.push({ text: "⬅️ Sebelumnya", callback_data: `trans_pg:${startDate}:${endDate}:${page - 1}` });
  }
  if (totalPages > 1) {
    navRow.push({ text: `📄 ${page}/${totalPages}`, callback_data: `trans_pg:${startDate}:${endDate}:${page}` });
  }
  if (page < totalPages) {
    navRow.push({ text: "Berikutnya ➡️", callback_data: `trans_pg:${startDate}:${endDate}:${page + 1}` });
  }
  if (navRow.length > 0) buttons.push(navRow);

  buttons.push([
    { text: "🔍 Ganti Rentang Tanggal", callback_data: "trans_filter_menu" },
    { text: "🔄 Refresh", callback_data: `trans_pg:${startDate}:${endDate}:${page}` }
  ]);
  buttons.push([
    { text: "🔙 Manajemen Transaksi", callback_data: "menu_payment" }
  ]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function sendAdminDigitalProductsMenu(env, chatId) {
  await ensureDigitalProductsTable(env);
  let products = [];
  try {
    const rows = await env.DB.prepare("SELECT * FROM digital_products ORDER BY created_at DESC").all();
    products = rows?.results || [];
  } catch {}

  let text =
    `📦 *Manajemen Produk Digital & Pengiriman Berkas Bot*\n\n` +
    `Anda dapat mengunggah berkas dokumen (ZIP, RAR, PDF, APK, gambar, dll) *langsung ke bot ini*. Berkas disimpan secara permanen dan otomatis dikirimkan ke chat WhatsApp pelanggan saat pembayaran diverifikasi LUNAS (tanpa memerlukan link pihak ketiga/Google Drive)!\n\n` +
    `• *Total Produk Terdaftar:* \`${products.length}\` produk\n\n`;

  if (products.length === 0) {
    text +=
      `_Belum ada berkas produk digital yang diunggah._\n\n` +
      `💡 *Cara Mudah Mengunggah Berkas Produk:*\n` +
      `1. Klik tombol **📤 Unggah File Produk** di bawah.\n` +
      `2. Lampirkan berkas dokumen Anda ke chat ini.\n` +
      `3. Isi caption: \`<KODE> | <NAMA_KATALOG> | [PETUNJUK]\`\n\n` +
      `*Contoh untuk Pesanan Katalog Anda:*\n` +
      `Lampirkan file \`Prosnap.zip\` dengan caption:\n` +
      `\`PROSNAP | PROSNAP SMART STUDIO | Lisensi resmi di dalam file\``;
  } else {
    text += `*Daftar Produk Digital Aktif:*\n`;
    products.slice(0, 8).forEach((p, idx) => {
      const storageType = p.file_id || p.file_data ? "✅ Tersimpan di Bot" : "🌐 URL";
      text += `\n${idx + 1}. *${p.product_name}* (\`${p.product_code}\`)\n` +
              `   • Berkas: \`${p.file_name || "dokumen"}\` (${p.file_size ? formatBytes(p.file_size) : "siap"})\n` +
              `   • Penyimpanan: ${storageType}\n` +
              `   • Kirim Otomatis: ✅ Dokumen Fisik WA\n`;
    });
    if (products.length > 8) {
      text += `\n_...dan ${products.length - 8} produk lainnya._\n`;
    }
  }

  const buttons = [
    [
      { text: "📤 Unggah File Produk", callback_data: "dp_upload_prompt" },
      { text: "📋 Lihat Semua Produk", callback_data: "dp_list_all" }
    ],
    [
      { text: "🧪 Test Kirim Berkas ke WA", callback_data: "dp_test_send_prompt" },
      { text: "🗑️ Hapus Produk", callback_data: "dp_delete_prompt" }
    ],
    [
      { text: "👑 Panel Admin", callback_data: "menu_admin" },
      { text: "🔙 Menu Utama", callback_data: "menu_home" }
    ]
  ];

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

const DEFAULT_QUOTA_PACKAGES = [
  { id: "50", name: "Paket Hemat", quota: 50, price: 5000, emoji: "📦" },
  { id: "150", name: "Paket Populer", quota: 150, price: 10000, emoji: "🚀" },
  { id: "500", name: "Paket Sultan", quota: 500, price: 30000, emoji: "👑" }
];

async function getQuotaPackages(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='quota_packages'").first();
      if (row?.value) {
        const parsed = JSON.parse(row.value);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    }
  } catch (e) {
    console.error("Gagal mengambil quota_packages:", e);
  }
  return DEFAULT_QUOTA_PACKAGES;
}

async function saveQuotaPackages(env, packages) {
  try {
    if (env.DB) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('quota_packages', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(JSON.stringify(packages)).run();
    }
    return true;
  } catch (e) {
    console.error("Gagal menyimpan quota_packages:", e);
    return false;
  }
}

async function resetQuotaPackages(env) {
  try {
    if (env.DB) {
      await env.DB.prepare("DELETE FROM settings WHERE key='quota_packages'").run();
    }
    return true;
  } catch (e) {
    console.error("Gagal mereset quota_packages:", e);
    return false;
  }
}

async function sendUserBuyQuotaMenu(env, chatId) {
  const packages = await getQuotaPackages(env);
  const danaConfig = await getDanaConfig(env);
  let text =
    `💎 *Pilihan Paket Kuota Chat AI Gemini* 💎\n\n` +
    `Tingkatkan kuota pesan AI bot Anda tanpa batas harian. Pembayaran didukung via *Transfer DANA (Verifikasi AI Instan)* & QRIS Semua Bank:\n\n`;

  const numberEmojis = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"];
  packages.forEach((pkg, index) => {
    const num = numberEmojis[index] || "🔹";
    text += `${num} *${pkg.name}:* ${pkg.quota} Kuota Pesan — *Rp ${Number(pkg.price).toLocaleString("id-ID")}*\n`;
  });
  text +=
    `\n📱 *Rekening DANA Pemilik:* \`${danaConfig.number}\` (a.n. *${danaConfig.name}*)\n` +
    `_Kirim bukti transfer ke chat ini, AI akan otomatis memverifikasi dan menambah kuota Anda._\n\n` +
    `Silakan pilih paket di bawah untuk melanjutkan:`;

  const buttons = packages.map(pkg => [
    {
      text: `${pkg.emoji || "💎"} ${pkg.name} (${pkg.quota} Pesan) - Rp ${Number(pkg.price).toLocaleString("id-ID")}`,
      callback_data: `buy_quota_${pkg.id}`
    }
  ]);
  buttons.push([{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function sendAdminQuotaPricesMenu(env, chatId) {
  const packages = await getQuotaPackages(env);
  let text =
    `💎 *Pengaturan Daftar Harga Paket Kuota AI*\n\n` +
    `Berikut adalah daftar harga paket kuota pesan AI yang saat ini aktif dan ditampilkan kepada pembeli:\n\n`;

  const numberEmojis = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"];
  packages.forEach((pkg, idx) => {
    const num = numberEmojis[idx] || "🔹";
    text += `${num} *${pkg.name}* (ID: \`${pkg.id}\`)\n` +
      `   • Kuota: *${pkg.quota} Pesan*\n` +
      `   • Harga: *Rp ${Number(pkg.price).toLocaleString("id-ID")}*\n\n`;
  });

  text +=
    `*Perintah Cepat via Chat:*\n` +
    `• \`/sethargakuota <ID> <HARGA_BARU>\`\n` +
    `  _Contoh:_ \`/sethargakuota 50 15000\`\n` +
    `• \`/tambahpaketkuota <KUOTA> <HARGA> <NAMA>\`\n` +
    `  _Contoh:_ \`/tambahpaketkuota 1000 100000 Paket Bisnis\`\n` +
    `• \`/hapuspaketkuota <ID>\`\n` +
    `  _Contoh:_ \`/hapuspaketkuota 500\`\n` +
    `• \`/resethargakuota\` - Kembalikan ke standar\n\n` +
    `_Silakan pilih tombol aksi di bawah ini untuk mengedit langsung:_`;

  const buttons = [];
  for (const pkg of packages) {
    buttons.push([
      {
        text: `✏️ Ubah ${pkg.name} (Rp ${Number(pkg.price).toLocaleString("id-ID")})`,
        callback_data: `edit_qprice_${pkg.id}`
      }
    ]);
  }
  buttons.push([
    { text: "➕ Tambah Paket Baru", callback_data: "add_qpkg_prompt" },
    { text: "🗑️ Hapus Paket", callback_data: "del_qpkg_menu" }
  ]);
  buttons.push([
    { text: "🔄 Reset Harga Standar", callback_data: "reset_qprices" },
    { text: "👁️ Preview Menu Pembeli", callback_data: "user_buy_quota" }
  ]);
  buttons.push([
    { text: "👑 Panel Admin", callback_data: "menu_admin" },
    { text: "🏠 Menu Utama", callback_data: "menu_home" }
  ]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function sendUserQuotaStatus(env, chatId, userId, admin) {
  const userTz = await getUserTimezone(env, userId);
  const tzMeta = TIMEZONE_OPTIONS[userTz] || { name: userTz, short: userTz, flag: "🌐" };
  const row = await env.DB.prepare("SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?")
    .bind(userId, today(userTz)).first();
  const count = Number(row?.message_count || 0);
  const effective = await getEffectiveUserLimit(env, userId);

  if (admin) {
    const isCustom = await hasCustomDailyLimit(env);
    const globalLimit = await getDailyLimit(env);
    await sendText(env, chatId,
      `📊 *Status Penggunaan & Kuota (Akun Administrator)*\n\n` +
      `• Akun Anda: Tidak terbatas (Unlimited)\n` +
      `• Kuota umum pengguna reguler: ${globalLimit} pesan/hari (${isCustom ? "Kustom D1" : "Default Cloudflare"})\n` +
      `• Zona waktu aktif: ${tzMeta.flag} ${tzMeta.name} (${userTz})\n` +
      `• Waktu lokal saat ini: ${formatUserDateTime(new Date(), userTz)}\n\n` +
      `Perintah Pengaturan Kuota:\n` +
      `• /setkuota <jumlah> : Ubah kuota umum semua pengguna\n` +
      `• /setkuotauser <ID> <jumlah> : Atur kuota khusus untuk 1 pengguna\n` +
      `• /getkuotauser <ID> : Cek status kuota pengguna tertentu\n` +
      `• /getkuota : Statistik ringkasan seluruh pengguna`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🏠 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
  } else if (effective.isUnlimited) {
    await sendText(env, chatId,
      `📊 *Status Kuota Pesan Anda:*\n\n` +
      `• Kuota Anda: 👑 **Khusus Unlimited (Tanpa Batas)**\n` +
      `• Pesan terkirim hari ini: ${count} pesan\n` +
      `• Zona waktu: ${tzMeta.flag} ${tzMeta.name}\n` +
      `• Status: Anda memiliki kuota khusus tanpa batas dari administrator.`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🏠 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
  } else {
    const remainingDaily = Math.max(0, effective.baseLimit - count);
    const customTag = effective.isCustom ? " _(Kuota Khusus Personal)_" : "";
    let quotaMsg =
      `📊 *Status Kuota Pesan Anda:*\n\n` +
      `• Kuota Harian: ${count}/${effective.baseLimit} pesan terpakai${customTag}\n` +
      `• Sisa Kuota Harian: ${remainingDaily} pesan\n`;
    if (effective.extraQuota > 0) {
      quotaMsg += `• 💎 *Bonus Kuota Tambahan (Paket Berbayar):* ${effective.extraQuota} pesan aktif\n`;
    }
    quotaMsg +=
      `• Zona waktu: ${tzMeta.flag} ${tzMeta.name}\n` +
      `• Reset kuota harian: Setiap hari pukul 00:00 ${tzMeta.short}\n\n` +
      `_💡 Ketik /beli untuk menambah kuota pesan tanpa batas kedaluwarsa._`;
    await sendText(env, chatId, quotaMsg, {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "💎 Beli Kuota Pesan", callback_data: "user_buy_quota" },
            { text: "🏠 Menu Utama", callback_data: "menu_home" }
          ]
        ]
      }
    });
  }
}

async function sendAdminMenu(env, chatId) {
  const urls = await getAdminDashboardUrls(env);
  await sendText(env, chatId,
    "👑 *Panel Kontrol Administrator*\n\n" +
    "Silakan pilih menu pengaturan bot di bawah ini:",
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "👥 Divisi Karyawan AI", callback_data: "menu_staff" },
            { text: "📁 Arsip Dokumen Admin", callback_data: "menu_archives" }
          ],
          [
            { text: "🔍 Minta / Cari File", callback_data: "action_request_file" },
            { text: "🖥️ Buka Dashboard Web", url: urls.baseUrl }
          ],
          [
          ],
          [
            { text: "📱 Kelola WhatsApp", callback_data: "menu_whatsapp" },
            { text: "🎯 AI Radar WA", callback_data: "menu_wa_radar" }
          ],
          [
            { text: "📡 Modem Wi-Fi", callback_data: "menu_admin_modem" },
            { text: "📹 Pantau CCTV", callback_data: "menu_admin_cctv" }
          ],
          [
            { text: "💻 Kunci Laptop (Win10)", callback_data: "menu_admin_laptop" },
            { text: "📝 Formulir Web", callback_data: "menu_admin_forms" }
          ],
          [
            { text: "🔔 Pengingat Tempo", callback_data: "menu_admin_expiry" },
            { text: "📚 Ruang Materi AI", callback_data: "menu_admin_notebooks" }
          ],
          [
            { text: "🤖 Sewa CS AI Klien (SaaS Web/Widget)", callback_data: "menu_admin_cs" }
          ],
          [
            { text: "📊 Atur Kuota Pengguna", callback_data: "edit_quota" },
            { text: "💎 Kelola Harga Kuota", callback_data: "menu_manage_quota_prices" }
          ],
          [
            { text: "📦 Produk Digital & File", callback_data: "menu_digital_products" },
            { text: "🔑 Ganti API Key Gemini", callback_data: "edit_key" }
          ],
          [
            { text: "🔐 Sandi Dashboard", callback_data: "info_password" },
            { text: "🤖 Pabrik Bot AI (Multi-Bot)", callback_data: "menu_bot_factory" }
          ],
          [
            { text: "📱 Rekening DANA (AI)", callback_data: "menu_admin_dana" },
            { text: "💳 Pembayaran Multimediatama", callback_data: "menu_payment" }
          ],
          [
            { text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }
          ]
        ]
      }
    }
  );
}

const MODEM_BRAND_LABELS = {
  auto: "Auto-Deteksi (Semua Merek)",
  zte: "ZTE (F670L / F609 / F660 / F680)",
  huawei_ont: "Huawei ONT (HG8245H / EG8145V5)",
  huawei_hilink: "Huawei 4G / Telkomsel Orbit HiLink",
  fiberhome: "FiberHome (HG6243C / HG6145D2)",
  mikrotik: "MikroTik (RouterOS REST API)",
  openwrt: "OpenWrt (LuCI)",
  tplink: "TP-Link (Archer / TL-WR)",
  tenda: "Tenda (N301 / F3 / AC)",
  generic: "Merek Lainnya (Universal)"
};

async function sendAdminModemMenu(env, chatId) {
  const cfg = await getModemConfig(env);
  const waCfg = await getWaGatewayConfig(env);
  const snap = await getModemLastSnapshot(env);
  const urls = await getAdminDashboardUrls(env);

  const brandLabel = MODEM_BRAND_LABELS[cfg.brand] || cfg.brand;
  const addr = cfg.host
    ? `${cfg.protocol || "http"}://${cfg.host}${cfg.port ? `:${cfg.port}` : ""}`
    : "Belum diatur";

  let text =
    `📡 *Panel Monitor & Optimasi Modem Wi-Fi*\n` +
    `_Mendukung semua merek (ZTE F670L, Huawei, FiberHome, MikroTik, OpenWrt, TP-Link, Tenda, dll.)_\n\n` +
    `⚙️ *Konfigurasi Saat Ini:*\n` +
    `• Merek: *${brandLabel}*\n` +
    `• Alamat Modem: \`${addr}\`\n` +
    `• Akun Login: \`${cfg.username || "-"}\` | Sandi: ${cfg.password ? "✅ Tersimpan" : "⚪ Belum diisi"}\n` +
    `• Jembatan Termux: ${waCfg.url ? "🟢 Terkonfigurasi" : "🔴 Belum diatur (atur di Menu WhatsApp)"}\n`;

  if (snap) {
    const m = snap.modem || {};
    const net = snap.network || {};
    const checked = snap.checkedAt
      ? new Date(snap.checkedAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })
      : "-";
    text += `\n📋 *Snapshot Pemantauan Terakhir (${checked} WIB):*\n` +
      `• Perangkat: *${m.model || snap.activeBrand || "Modem Wi-Fi"}* | Skor: *${snap.healthScore ?? "-"}/100*\n`;
    if (m.optical?.rxPowerDbm != null) {
      text += `• Optik GPON: RX *${m.optical.rxPowerDbm} dBm*${m.optical.txPowerDbm != null ? ` | TX ${m.optical.txPowerDbm} dBm` : ""}\n`;
    }
    if (net.lanPing?.ok || net.internetPing?.ok) {
      text += `• Ping LAN/Net: *${net.lanPing?.avgMs ?? "-"} ms* / *${net.internetPing?.avgMs ?? "-"} ms*${typeof net.downloadMbps === "number" ? ` | ~*${net.downloadMbps} Mbps*` : ""}\n`;
    }
    if (net.fastestDns) {
      text += `• DNS Tercepat: \`${net.fastestDns}\`\n`;
    }
  } else {
    text += `\n_Belum ada riwayat pemantauan. Sambungkan HP Termux ke Wi-Fi modem lalu klik *Pantau & Diagnosa Live*._\n`;
  }

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📊 Pantau & Diagnosa Live", callback_data: "modem_live_status" },
          { text: "🔍 Auto-Deteksi IP", callback_data: "modem_auto_probe" }
        ],
        [
          { text: "⚡ Uji DNS & Speed", callback_data: "modem_dns_bench" },
          { text: "📶 Optimasi Channel Wi-Fi", callback_data: "modem_channel_menu" }
        ],
        [
          { text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" },
          { text: "🔄 Reboot Modem", callback_data: "modem_reboot_confirm" }
        ],
        [
          { text: "🖥️ Buka Panel Modem di Web", url: `${urls.baseUrl}#modemPanel` }
        ],
        [
          { text: "👑 Panel Admin", callback_data: "menu_admin" },
          { text: "🏠 Menu Utama", callback_data: "menu_home" }
        ]
      ]
    }
  });
}

async function sendAdminModemSettingsMenu(env, chatId) {
  const cfg = await getModemConfig(env);
  const brandLabel = MODEM_BRAND_LABELS[cfg.brand] || cfg.brand;

  const text =
    `⚙️ *Pengaturan Login & Koneksi Modem Wi-Fi*\n\n` +
    `• 🏷️ *Merek / Adapter:* ${brandLabel}\n` +
    `• 🌐 *IP / Host Lokal:* \`${cfg.host || "Belum diatur (misal 192.168.1.1)"}\`\n` +
    `• 🔌 *Protokol:* \`${(cfg.protocol || "http").toUpperCase()}\`\n` +
    `• 🔢 *Port:* \`${cfg.port || "Default (80/443)"}\`\n` +
    `• 👤 *Username:* \`${cfg.username || "Belum diisi"}\`\n` +
    `• 🔑 *Password:* ${cfg.password ? "`●●●●●●●●` (Tersimpan aman di D1)" : "_Belum diisi_"}\n\n` +
    `💡 _Kredensial tersimpan aman di database D1 dan digunakan oleh jembatan HP Termux saat berada di Wi-Fi modem._`;

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🏷️ Pilih Merek Modem", callback_data: "modem_pick_brand" },
          { text: "🌐 Ubah IP Modem", callback_data: "modem_set_host" }
        ],
        [
          { text: "👤 Ubah Username", callback_data: "modem_set_user" },
          { text: "🔑 Ubah Password", callback_data: "modem_set_pass" }
        ],
        [
          { text: `🔌 Protokol: ${(cfg.protocol || "http").toUpperCase()}`, callback_data: "modem_toggle_proto" },
          { text: "🔢 Ubah Port", callback_data: "modem_set_port" }
        ],
        [
          { text: "🔍 Auto-Deteksi & Simpan IP", callback_data: "modem_auto_probe_save" },
          { text: "🧪 Tes Login Modem", callback_data: "modem_test_login" }
        ],
        [
          { text: "🗑️ Reset Pengaturan Modem", callback_data: "modem_reset_confirm" }
        ],
        [
          { text: "🔙 Kembali ke Menu Modem", callback_data: "menu_admin_modem" },
          { text: "👑 Panel Admin", callback_data: "menu_admin" }
        ]
      ]
    }
  });
}

async function sendAdminModemBrandMenu(env, chatId) {
  const cfg = await getModemConfig(env);
  const mark = (k) => (cfg.brand === k ? "✅ " : "");
  await sendText(env, chatId,
    `🏷️ *Pilih Merek / Tipe Modem Wi-Fi*\n\n` +
    `Merek aktif saat ini: *${MODEM_BRAND_LABELS[cfg.brand] || cfg.brand}*\n\n` +
    `Pilih merek modem Anda atau gunakan *Auto-Deteksi* agar sistem mengenali otomatis:`,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: `${mark("auto")}🤖 Auto-Deteksi (Semua Merek)`, callback_data: "modem_brand_auto" }],
          [{ text: `${mark("zte")}📶 ZTE (F670L / F609 / F660 / F680)`, callback_data: "modem_brand_zte" }],
          [
            { text: `${mark("huawei_ont")}📡 Huawei ONT`, callback_data: "modem_brand_huawei_ont" },
            { text: `${mark("huawei_hilink")}📱 Huawei 4G / Orbit`, callback_data: "modem_brand_huawei_hilink" }
          ],
          [
            { text: `${mark("fiberhome")}🔌 FiberHome`, callback_data: "modem_brand_fiberhome" },
            { text: `${mark("mikrotik")}⚙️ MikroTik (REST)`, callback_data: "modem_brand_mikrotik" }
          ],
          [
            { text: `${mark("openwrt")}🐧 OpenWrt (LuCI)`, callback_data: "modem_brand_openwrt" },
            { text: `${mark("tplink")}🌐 TP-Link`, callback_data: "modem_brand_tplink" }
          ],
          [
            { text: `${mark("tenda")}📶 Tenda`, callback_data: "modem_brand_tenda" },
            { text: `${mark("generic")}🌍 Lainnya (Universal)`, callback_data: "modem_brand_generic" }
          ],
          [{ text: "🔙 Kembali ke Pengaturan Modem", callback_data: "modem_settings_menu" }]
        ]
      }
    }
  );
}

async function sendAdminModemChannelMenu(env, chatId) {
  await sendText(env, chatId,
    `📶 *Optimasi Channel Wi-Fi (Kurangi Interferensi)*\n\n` +
    `Pilih channel Wi-Fi yang ingin diterapkan ke modem:\n` +
    `• *2.4 GHz:* Channel \`1\`, \`6\`, atau \`11\` adalah channel non-overlapping terbaik.\n` +
    `• *5 GHz:* Channel \`36\`, \`44\`, atau \`149\` cocok untuk kecepatan maksimal & latensi rendah.\n\n` +
    `_Catatan: Koneksi Wi-Fi akan terputus 3–5 detik saat modem menerapkan channel baru._`,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "2.4G: Auto", callback_data: "modem_ch_2.4g_Auto" },
            { text: "2.4G: Ch 1", callback_data: "modem_ch_2.4g_1" },
            { text: "2.4G: Ch 6", callback_data: "modem_ch_2.4g_6" },
            { text: "2.4G: Ch 11", callback_data: "modem_ch_2.4g_11" }
          ],
          [
            { text: "5G: Auto", callback_data: "modem_ch_5g_Auto" },
            { text: "5G: Ch 36", callback_data: "modem_ch_5g_36" },
            { text: "5G: Ch 44", callback_data: "modem_ch_5g_44" },
            { text: "5G: Ch 149", callback_data: "modem_ch_5g_149" }
          ],
          [{ text: "🔙 Kembali ke Menu Modem", callback_data: "menu_admin_modem" }]
        ]
      }
    }
  );
}

async function sendAdminWaRadarMenu(env, chatId) {
  await ensureWaRadarTable(env);
  const cfg = await getWaRadarConfig(env);
  const urls = await getAdminDashboardUrls(env);

  let todayCount = 0;
  let unrepliedCount = 0;
  try {
    const stat = await env.DB.prepare(`
      SELECT
        COUNT(*) AS total24,
        SUM(CASE WHEN replied = 0 AND source_type != 'channel' THEN 1 ELSE 0 END) AS pending
      FROM wa_radar_alerts
      WHERE created_at >= datetime('now', '-24 hours')
    `).first();
    todayCount = Number(stat?.total24 || 0);
    unrepliedCount = Number(stat?.pending || 0);
  } catch {}

  const urgLabel = cfg.minUrgency === "critical"
    ? "🔴 Hanya Mendesak (Ketat)"
    : (cfg.minUrgency === "info" ? "🟡 Semua Info + Penting + Mendesak" : "🟠 Penting & Mendesak (Seimbang)");
  const notifyLabel = cfg.notifyMode === "alarm"
    ? "🚨 Alarm Kuat (Bunyi 2x + Pin Kritis)"
    : (cfg.notifyMode === "normal" ? "🔔 Bunyi Standar" : "🔔 Bunyi + Pin Kritis (Aktif)");

  const text =
    `🎯 *AI Radar & Filter Cerdas WhatsApp → Telegram*\n` +
    `_Memantau semua sumber WhatsApp secara real-time, menyaring obrolan remeh dengan Gemini AI, & menyalakan notifikasi Telegram langsung saat ada pesan penting._\n\n` +
    `• 📡 *Status Radar:* ${cfg.enabled ? "🟢 AKTIF" : "🔴 NONAKTIF"}\n` +
    `• 🔔 *Notifikasi Telegram:* ${notifyLabel}\n` +
    `• 📥 *Sumber Dipantau:* ` +
      `Pribadi ${cfg.sources.private ? "✅" : "❌"} | ` +
      `Grup ${cfg.sources.group ? "✅" : "❌"} | ` +
      `Saluran ${cfg.sources.channel ? "✅" : "❌"}\n` +
    `• 🎛️ *Sensitivitas AI:* ${urgLabel}\n` +
    `• 🖼️ *Baca Gambar/Poster (Vision):* ${cfg.analyzeImages ? "✅ Aktif" : "⚪ Nonaktif"}\n` +
    `• ⭐ *VIP:* \`${cfg.vipChats.length}\` | 🔑 *Kata Kunci:* \`${cfg.priorityKeywords.length}\` | 🔕 *Dibisukan:* \`${cfg.mutedChats.length}\`\n` +
    `• 📊 *24 Jam Terakhir:* *${todayCount}* info penting (*${unrepliedCount}* belum dibalas)\n` +
    (cfg.customRules ? `\n📝 *Kriteria AI Kustom:* _${escapeRadarMd(cfg.customRules.slice(0, 140))}${cfg.customRules.length > 140 ? "..." : ""}_\n` : "") +
    `\n_Catatan: Grup & Saluran dipantau secara senyap (bot TIDAK membalas ke grup/saluran kecuali Anda klik tombol Balas Langsung)._`;

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [
          { text: cfg.enabled ? "🔴 Matikan Radar" : "🟢 Aktifkan Radar", callback_data: "radar_toggle_enabled" },
          { text: "🎛️ Ubah Sensitivitas", callback_data: "radar_cycle_urgency" }
        ],
        [
          { text: "🔔 Mode Notifikasi", callback_data: "radar_cycle_notify_mode" },
          { text: "🔔 Tes Notifikasi Bunyi", callback_data: "radar_test_notify" }
        ],
        [
          { text: `💬 Pribadi ${cfg.sources.private ? "✅" : "❌"}`, callback_data: "radar_toggle_src_private" },
          { text: `👥 Grup ${cfg.sources.group ? "✅" : "❌"}`, callback_data: "radar_toggle_src_group" },
          { text: `📢 Saluran ${cfg.sources.channel ? "✅" : "❌"}`, callback_data: "radar_toggle_src_channel" }
        ],
        [
          { text: "📋 10 Info Penting Terakhir", callback_data: "radar_recent_logs" },
          { text: "🧠 Ringkasan AI 24 Jam", callback_data: "radar_digest" }
        ],
        [
          { text: "⚙️ Pengaturan Kriteria / VIP", callback_data: "radar_settings_menu" },
          { text: "🩺 Diagnostik AI Radar", callback_data: "radar_diag_check" }
        ],
        [
          { text: "🖥️ Buka AI Radar di Web Dashboard", url: `${urls.baseUrl}#radarPanel` }
        ],
        [
          { text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" },
          { text: "👑 Panel Admin", callback_data: "menu_admin" }
        ]
      ]
    }
  });
}

async function sendAdminWaRadarSettingsMenu(env, chatId) {
  const cfg = await getWaRadarConfig(env);
  const kwText = cfg.priorityKeywords.length > 0 ? cfg.priorityKeywords.join(", ") : "Belum diatur (AI menilai otomatis semua topik)";
  const vipText = cfg.vipChats.length > 0 ? cfg.vipChats.map(x => typeof x === "string" ? x : (x.label || x.id)).join(", ") : "Belum ada";
  const muteText = cfg.mutedChats.length > 0 ? `${cfg.mutedChats.length} chat/grup dibisukan` : "Tidak ada";

  const text =
    `⚙️ *Pengaturan Filter Cerdas AI Radar WA*\n\n` +
    `• 📝 *Kriteria AI Kustom:*\n  _${escapeRadarMd(cfg.customRules || "Default: semua yang dinilai penting/mendesak oleh AI")}_\n` +
    `• 🔑 *Kata Kunci Prioritas:* \`${escapeRadarMd(kwText.slice(0, 180))}\`\n` +
    `• ⭐ *Kontak / Grup VIP:* \`${escapeRadarMd(vipText.slice(0, 180))}\`\n` +
    `• 🔕 *Daftar Bisu (Mute):* ${muteText}\n` +
    `• 🖼️ *AI Vision Gambar/Poster:* ${cfg.analyzeImages ? "✅ Aktif" : "⚪ Nonaktif"}\n\n` +
    `Pilih pengaturan yang ingin diubah atau uji filter AI secara langsung:`;

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📝 Atur Kriteria AI Kustom", callback_data: "radar_set_rules" },
          { text: "🔑 Atur Kata Kunci", callback_data: "radar_set_keywords" }
        ],
        [
          { text: "⭐ Atur Kontak/Grup VIP", callback_data: "radar_set_vip" },
          { text: "🔕 Kelola Daftar Bisu", callback_data: "radar_manage_muted" }
        ],
        [
          { text: `🖼️ Baca Gambar: ${cfg.analyzeImages ? "ON" : "OFF"}`, callback_data: "radar_toggle_images" },
          { text: "🧪 Uji Simulasi Filter AI", callback_data: "radar_test_prompt" }
        ],
        [
          { text: "🔙 Kembali ke Menu Radar", callback_data: "menu_wa_radar" },
          { text: "👑 Panel Admin", callback_data: "menu_admin" }
        ]
      ]
    }
  });
}

const CCTV_BRAND_LABELS = {
  auto: "Auto-Deteksi (Semua Merek)",
  tapo: "TP-Link Tapo",
  hikvision: "Hikvision / HiLook",
  dahua: "Dahua / Imou",
  ezviz: "EZVIZ",
  reolink: "Reolink",
  v380: "V380 / Bardi / Tuya ONVIF",
  xiaomi: "Xiaomi / Yi / Wyze",
  ipwebcam: "IP Webcam HP / ESP32-CAM",
  generic: "Universal / NVR / DVR"
};

async function sendAdminCctvMenu(env, chatId) {
  const cfg = await getCctvConfig(env);
  const waCfg = await getWaGatewayConfig(env);
  const urls = await getAdminDashboardUrls(env);
  const info = waCfg.url ? await callGatewayCctv(env, "/cctv/info", null, 5500, "GET").catch(() => null) : null;

  const isMuted = cfg.mutedUntil && Date.now() < cfg.mutedUntil;
  const patrolBadge = !cfg.patrolEnabled
    ? "⚪ Nonaktif"
    : (isMuted ? "🔕 Dijeda Sementara" : `🟢 AKTIF (tiap ${cfg.patrolIntervalSec}d • ${cfg.sensitivity})`);
  const wifiBadge = !waCfg.url
    ? "🔴 Gateway Termux belum diatur"
    : (!info?.ok
      ? "🟡 Gateway belum merespons"
      : (info.localNet?.onWifi
        ? `🟢 Wi-Fi Lokal (${info.localNet.wifiIp})`
        : "🟠 HP Termux sedang di luar Wi-Fi (data seluler)"));
  const ffmpegBadge = info?.ok
    ? (info.ffmpegAvailable ? "✅ Siap (RTSP & Klip Video)" : "⚠️ Belum terpasang (klik Install FFmpeg untuk RTSP/Video)")
    : "—";

  let text =
    `📹 *Pusat Pantau CCTV & AI Security Guard*\n` +
    `_Universal semua merek (Tapo, Hikvision, Dahua, Imou, EZVIZ, Reolink, V380/ONVIF, IP Webcam, DVR/NVR)_\n\n` +
    `• 📶 *Jaringan Termux:* ${wifiBadge}\n` +
    `• 🎞️ *Mesin FFmpeg:* ${ffmpegBadge}\n` +
    `• 🚨 *Patroli Gerak AI:* ${patrolBadge}\n` +
    `• 🧠 *Verifikasi AI Vision:* ${cfg.aiVerify ? "✅ Aktif (Gemini 4 Hydrogen)" : "⚪ Langsung Kirim"}\n` +
    `• 📷 *Kamera Terdaftar:* *${cfg.cameras.length} Kamera*\n`;

  const keyboard = [];

  if (cfg.cameras.length === 0) {
    text += `\n_Belum ada kamera CCTV terdaftar. Klik *🔍 Auto-Scan CCTV di Wi-Fi* untuk mendeteksi kamera secara otomatis atau *➕ Tambah Kamera Manual*._\n`;
  } else {
    text += `\n*Daftar Kamera Aktif:*\n`;
    for (let i = 0; i < cfg.cameras.length; i++) {
      const c = cfg.cameras[i];
      const bLabel = CCTV_BRAND_LABELS[c.brand] || c.brand || "Auto";
      text += `${i + 1}. *${escapeRadarMd(c.name)}* — \`${escapeRadarMd(c.host || "URL Kustom")}\` (${escapeRadarMd(bLabel)})\n`;
      const shortName = String(c.name || `Cam ${i + 1}`).slice(0, 14);
      keyboard.push([
        { text: `📸 Foto ${shortName}`, callback_data: `cctv_snap_${c.id}` },
        { text: `🧠 AI ${shortName}`, callback_data: `cctv_ai_${c.id}` }
      ]);
      keyboard.push([
        { text: `🎬 Klip 8d ${shortName}`, callback_data: `cctv_clip_${c.id}` },
        { text: `🎮 PTZ ${shortName}`, callback_data: `cctv_ptz_menu_${c.id}` }
      ]);
    }
  }

  keyboard.push([
    { text: "🔍 Auto-Scan CCTV di Wi-Fi", callback_data: "cctv_scan" },
    { text: "➕ Tambah Kamera", callback_data: "cctv_add_prompt" }
  ]);
  keyboard.push([
    { text: cfg.patrolEnabled ? "🔴 Matikan Patroli AI" : "🟢 Aktifkan Patroli AI", callback_data: "cctv_patrol_toggle" },
    { text: "⚙️ Pengaturan Patroli", callback_data: "cctv_settings" }
  ]);
  keyboard.push([
    { text: "📜 Riwayat Deteksi", callback_data: "cctv_history" },
    ...(cfg.cameras.length > 0 ? [{ text: "🗑️ Hapus Kamera", callback_data: "cctv_del_menu" }] : []),
    ...(!info?.ffmpegAvailable ? [{ text: "🎞️ Install FFmpeg", callback_data: "cctv_install_ffmpeg" }] : [])
  ]);
  if (isMuted) {
    keyboard.push([{ text: "🔔 Aktifkan Kembali Alarm Sekarang", callback_data: "cctv_unmute" }]);
  }
  keyboard.push([{ text: "🖥️ Buka Panel CCTV di Web Dashboard", url: `${urls.baseUrl}#cctvPanel` }]);
  keyboard.push([
    { text: "📡 Modem Wi-Fi", callback_data: "menu_admin_modem" },
    { text: "👑 Panel Admin", callback_data: "menu_admin" }
  ]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: keyboard }
  });
}

async function sendAdminCctvSettingsMenu(env, chatId) {
  const cfg = await getCctvConfig(env);
  const sensLabel = cfg.sensitivity === "high" ? "Tinggi (Peka)" : (cfg.sensitivity === "low" ? "Rendah (Gerak Besar)" : "Sedang (Seimbang)");
  const notifLabel = cfg.notifyMode === "alarm" ? "🚨 Alarm Kuat (2x Ping + Pin)" : (cfg.notifyMode === "normal" ? "🔔 Bunyi Standar" : "🔔 Bunyi + Pin Kritis");
  const isMuted = cfg.mutedUntil && Date.now() < cfg.mutedUntil;

  const text =
    `⚙️ *Pengaturan Patroli Gerak & Alarm AI CCTV*\n\n` +
    `• 🚨 *Status Patroli:* ${cfg.patrolEnabled ? "🟢 AKTIF" : "⚪ Nonaktif"}\n` +
    `• ⏱️ *Interval Cek:* Setiap *${cfg.patrolIntervalSec} detik*\n` +
    `• 🎚️ *Sensitivitas Gerak:* *${sensLabel}*\n` +
    `• ⏳ *Jeda Anti-Spam:* *${cfg.cooldownSec} detik* per kamera\n` +
    `• 🧠 *Verifikasi Gemini Vision:* ${cfg.aiVerify ? "✅ Aktif (saring angin/bayangan/false alarm)" : "⚪ Nonaktif (langsung kirim setiap gerak)"}\n` +
    `• 🔔 *Mode Notifikasi:* ${notifLabel}\n` +
    `• 🔕 *Status Jeda:* ${isMuted ? `Dijeda hingga ${new Date(cfg.mutedUntil).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" })} WIB` : "Tidak dijeda"}\n\n` +
    `Pilih pengaturan di bawah ini:`;

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [
          { text: cfg.patrolEnabled ? "🔴 Matikan Patroli" : "🟢 Aktifkan Patroli", callback_data: "cctv_patrol_toggle" },
          { text: `🧠 AI Verifikasi: ${cfg.aiVerify ? "ON" : "OFF"}`, callback_data: "cctv_aiverify_toggle" }
        ],
        [
          { text: `Peka ${cfg.sensitivity === "high" ? "✅" : ""}`, callback_data: "cctv_sens_high" },
          { text: `Sedang ${cfg.sensitivity === "medium" ? "✅" : ""}`, callback_data: "cctv_sens_medium" },
          { text: `Rendah ${cfg.sensitivity === "low" ? "✅" : ""}`, callback_data: "cctv_sens_low" }
        ],
        [
          { text: `30d ${cfg.patrolIntervalSec === 30 ? "✅" : ""}`, callback_data: "cctv_interval_30" },
          { text: `45d ${cfg.patrolIntervalSec === 45 ? "✅" : ""}`, callback_data: "cctv_interval_45" },
          { text: `60d ${cfg.patrolIntervalSec === 60 ? "✅" : ""}`, callback_data: "cctv_interval_60" },
          { text: `120d ${cfg.patrolIntervalSec === 120 ? "✅" : ""}`, callback_data: "cctv_interval_120" }
        ],
        [
          { text: "🔔 Standar", callback_data: "cctv_notif_normal" },
          { text: "🔔+Pin", callback_data: "cctv_notif_loud" },
          { text: "🚨 Alarm", callback_data: "cctv_notif_alarm" }
        ],
        [
          isMuted
            ? { text: "🔔 Hapus Jeda Sekarang", callback_data: "cctv_unmute" }
            : { text: "🔕 Jeda Alarm 30 Menit", callback_data: "cctv_mute_30" },
          { text: "🎞️ Install FFmpeg Termux", callback_data: "cctv_install_ffmpeg" }
        ],
        [
          { text: "🔙 Kembali ke Menu CCTV", callback_data: "menu_admin_cctv" },
          { text: "👑 Panel Admin", callback_data: "menu_admin" }
        ]
      ]
    }
  });
}

function getCctvPtzKeyboard(camId) {
  return {
    inline_keyboard: [
      [{ text: "⬆️ Atas", callback_data: `cctv_ptz_up_${camId}` }],
      [
        { text: "⬅️ Kiri", callback_data: `cctv_ptz_left_${camId}` },
        { text: "📸 Foto", callback_data: `cctv_snap_${camId}` },
        { text: "Kanan ➡️", callback_data: `cctv_ptz_right_${camId}` }
      ],
      [{ text: "⬇️ Bawah", callback_data: `cctv_ptz_down_${camId}` }],
      [
        { text: "🔍+ Zoom In", callback_data: `cctv_ptz_zoom_in_${camId}` },
        { text: "🏠 Home", callback_data: `cctv_ptz_home_${camId}` },
        { text: "🔍- Zoom Out", callback_data: `cctv_ptz_zoom_out_${camId}` }
      ],
      [
        { text: "🧠 Analisis AI", callback_data: `cctv_ai_${camId}` },
        { text: "🎬 Klip 8d", callback_data: `cctv_clip_${camId}` }
      ],
      [{ text: "📹 Kembali ke Menu CCTV", callback_data: "menu_admin_cctv" }]
    ]
  };
}

async function sendCctvPtzMenu(env, chatId, camId) {
  const cfg = await getCctvConfig(env);
  const cam = cfg.cameras.find(c => c.id === camId);
  if (!cam) {
    await sendText(env, chatId, "⚠️ Kamera tidak ditemukan.");
    return;
  }
  await sendText(env, chatId,
    `🎮 *Kontrol PTZ Kamera: ${escapeRadarMd(cam.name)}*\n` +
    `Alamat: \`${escapeRadarMd(cam.host || "URL Kustom")}\`\n\n` +
    `Tekan tombol arah di bawah ini — setelah bergerak, bot akan otomatis memotret tampilan terbaru kamera!`,
    { parse_mode: "Markdown", reply_markup: getCctvPtzKeyboard(cam.id) }
  );
}

async function sendCctvHistoryMenu(env, chatId) {
  const events = await getRecentCctvEvents(env, 10);
  if (events.length === 0) {
    await sendText(env, chatId,
      `📜 *Riwayat Deteksi Keamanan CCTV*\n\n_Belum ada aktivitas/deteksi yang tercatat._`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "📹 Kembali ke Menu CCTV", callback_data: "menu_admin_cctv" }]] }
      }
    );
    return;
  }
  const lines = events.map((ev, i) => {
    const icon = ev.severity === "critical" ? "🔴" : (ev.severity === "warning" ? "🟠" : "🔵");
    const t = ev.created_at ? new Date(ev.created_at + "Z").toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-";
    return `${i + 1}. ${icon} *${escapeRadarMd(ev.camera_name || "CCTV")}* (${t})\n   ${escapeRadarMd(ev.summary || "-")} ${ev.objects_detected ? `_[${escapeRadarMd(ev.objects_detected)}]_` : ""}`;
  });
  await sendText(env, chatId,
    `📜 *10 Riwayat Deteksi CCTV Terakhir*\n\n${lines.join("\n\n")}`,
    {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "🔄 Segarkan", callback_data: "cctv_history" }, { text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]] }
    }
  );
}

async function sendCctvDeleteMenu(env, chatId) {
  const cfg = await getCctvConfig(env);
  if (cfg.cameras.length === 0) {
    await sendAdminCctvMenu(env, chatId);
    return;
  }
  const rows = cfg.cameras.map(c => ([{
    text: `🗑️ Hapus ${c.name} (${c.host || "URL"})`,
    callback_data: `cctv_del_${c.id}`
  }]));
  rows.push([{ text: "🔙 Batal / Kembali", callback_data: "menu_admin_cctv" }]);
  await sendText(env, chatId,
    `🗑️ *Pilih Kamera CCTV yang Ingin Dihapus:*`,
    { parse_mode: "Markdown", reply_markup: { inline_keyboard: rows } }
  );
}

async function sendAdminBotFactoryMenu(env, chatId) {
  const bots = await getManagedBots(env);
  let text =
    `🤖 *Pabrik Bot AI (Multi-Bot Platform)* 🏭\n\n` +
    `Fitur ini memungkinkan Anda memproduksi dan menjalankan banyak bot Telegram sekaligus dalam satu server ini. Setiap bot anak memiliki token, persona/prompt AI, dan kuota terpisah!\n\n` +
    `📊 *Total Bot Diproduksi:* *${bots.length} Bot*\n\n`;

  if (bots.length === 0) {
    text += `_Belum ada bot anak yang didaftarkan._\n\n` +
      `💡 *Cara membuat bot baru:*\n` +
      `1. Buka @BotFather di Telegram lalu buat bot baru (\`/newbot\`).\n` +
      `2. Salin *API Token* bot yang diberikan BotFather.\n` +
      `3. Klik tombol *➕ Daftarkan Bot Baru* di bawah ini atau ketik:\n` +
      `   \`/daftarkanbot <TOKEN>\`\n\n`;
  } else {
    text += `*Daftar Bot Anak:*\n`;
    bots.forEach((b, idx) => {
      const status = b.is_active ? "🟢 Aktif" : "🔴 Nonaktif";
      const u = b.bot_username ? `@${b.bot_username}` : b.id;
      text += `${idx + 1}. *${b.bot_title || u}* (${status})\n` +
        `   • Akun: ${b.bot_username ? `[${u}](https://t.me/${b.bot_username})` : "-"}\n` +
        `   • ID: \`${b.id}\` | Kuota: ${b.daily_quota}/hari\n\n`;
    });
  }

  text += `*Perintah Cepat Admin:*\n` +
    `• \`/daftarkanbot <TOKEN>\` — Daftarkan bot baru otomatis\n` +
    `• \`/daftarbot\` — Lihat status semua bot anak\n` +
    `• \`/hapusbot <ID>\` — Hapus bot anak dari sistem\n\n` +
    `_Pilih tombol di bawah untuk tindakan cepat:_`;

  const buttons = [
    [{ text: "➕ Daftarkan Bot Baru", callback_data: "factory_add_bot_prompt" }]
  ];

  if (bots.length > 0) {
    for (const b of bots) {
      const u = b.bot_username ? `@${b.bot_username}` : b.id;
      const toggleLabel = b.is_active ? "⏸️ Matikan" : "▶️ Aktifkan";
      buttons.push([
        { text: `${toggleLabel} ${u}`, callback_data: `factory_toggle_${b.id}_${b.is_active ? 0 : 1}` },
        { text: `🌐 Widget Web`, callback_data: `factory_webwidget_${b.id}` },
        { text: `🗑️ Hapus`, callback_data: `factory_del_${b.id}` }
      ]);
    }
  }

  buttons.push([{ text: "🌐 Widget Web Multimediatama", callback_data: "factory_webwidget_main" }]);
  buttons.push([{ text: "👑 Kembali ke Panel Admin", callback_data: "menu_admin" }]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function sendChatAiMenu(env, chatId, userId, admin) {
  await setUserRole(env, userId, "general");
  await sendText(env, chatId,
    "🤖 *Mode Chat AI (Asisten Umum) Aktif!*\n\n" +
    "Saya adalah **Asisten Cerdas Umum (Default)** yang siap membantu Anda dalam:\n" +
    "• 📝 **Tanya Jawab & Teks:** Penjelasan materi, ide kreatif, copywriting, dan riset\n" +
    "• 💻 **Coding & Debugging:** Solusi algoritma, penulisan kode, perbaikan error\n" +
    "• 🖼️ **Analisis Foto & Gambar:** Baca teks gambar (OCR), penjelasan visual\n" +
    "• 📑 **Dokumen PDF:** Ringkasan laporan, intisari dokumen\n" +
    "• 🎙️ **Pesan Suara / Audio:** Transkripsi suara dan ringkasan isi audio\n\n" +
    "💡 *Cara Mulai:* Silakan langsung ketik pesan teks atau kirimkan file lampiran Anda di chat ini!\n\n" +
    "_Tombol Menu Utama selalu tersedia di keyboard bawah layar Anda._",
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "👥 Divisi Karyawan AI", callback_data: "menu_staff" },
            { text: "💎 Beli Kuota Pesan", callback_data: "user_buy_quota" }
          ],
          [
            { text: "🔄 Reset Obrolan", callback_data: "action_reset" },
            { text: "🏠 Menu Utama", callback_data: "menu_home" }
          ],
          ...(admin ? [[{ text: "👑 Panel Admin", callback_data: "menu_admin" }]] : [])
        ]
      }
    }
  );
}

async function sendGuideSubmenu(env, chatId, admin = false) {
  const guideButtons = [
    [{ text: "👥 Buka Karyawan AI", callback_data: "menu_staff" }],
    [{ text: "💬 Chat AI Sekarang", callback_data: "menu_chat" }],
    [{ text: "🌐 Daftar Website", callback_data: "menu_websites" }]
  ];
  if (admin) {
    guideButtons.push([{ text: "👑 Panel Administrator", callback_data: "menu_admin" }]);
  }
  guideButtons.push([{ text: "🏠 Kembali ke Menu Utama", callback_data: "menu_home" }]);

  await sendText(env, chatId,
    "📖 *Panduan Penggunaan Bot*\n\n" +
    "Berikut adalah cara praktis menggunakan bot ini:\n" +
    "• Gunakan menu **👥 Karyawan AI** untuk memilih spesialis yang sesuai dengan tugas Anda (TikTok, Shopee, Facebook, IT, Sekretaris, Keuangan).\n" +
    "• Gunakan menu **💬 Chat AI** untuk langsung mengobrol dengan asisten umum (Mode Default).\n" +
    "• Lampirkan file foto, dokumen PDF, atau pesan suara untuk analisis otomatis.\n" +
    "• Gunakan menu **💎 Beli Kuota Pesan** untuk menambah kuota pesan tanpa batas kedaluwarsa.\n" +
    "• Tombol **🏠 Menu Utama** selalu aktif di keyboard bawah layar dan di bawah balasan bot untuk navigasi instan.\n\n" +
    "*Daftar Perintah Cepat:*\n" +
    "• /start atau /menu - Menampilkan menu utama bot modern\n" +
    "• /karyawan - Memilih Karyawan AI spesialis\n" +
    "• /website - Membuka menu Website Utama & Katalog\n" +
    "• /usage atau /kuota - Cek kuota pemakaian harian\n" +
    "• /beli - Beli paket kuota pesan AI\n" +
    "• /reset - Menghapus konteks chat aktif saat ini\n" +
    "• /forget - Menghapus memori jangka panjang AI\n" +
    "• /help - Bantuan dan informasi umum" +
    (admin ? "\n• /admin - Panel Administrator\n• /modem - Monitor & Pengaturan Modem Wi-Fi\n• /radar - AI Radar & Filter Cerdas WhatsApp" : ""),
    {
      reply_markup: { inline_keyboard: guideButtons }
    }
  );
}

async function sendSettingsMenu(env, chatId, userId, admin = false) {
  const limit = await getDailyLimit(env);
  const activeRole = await getUserRole(env, userId);
  const current = ROLE_CONFIG[activeRole] || ROLE_CONFIG.general;
  const userTz = await getUserTimezone(env, userId);
  const tzMeta = TIMEZONE_OPTIONS[userTz] || { name: userTz, short: userTz, flag: "🌐" };
  const row = await env.DB.prepare("SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?")
    .bind(userId, today(userTz)).first();
  const count = Number(row?.message_count || 0);

  const settingsButtons = [
    [
      { text: "👥 Ganti Karyawan AI", callback_data: "menu_staff" },
      { text: "🕒 Atur Zona Waktu", callback_data: "menu_timezone" }
    ],
    [
      { text: "🔄 Reset Obrolan Aktif", callback_data: "action_reset" },
      { text: "🗑️ Hapus Memori AI", callback_data: "action_forget" }
    ],
    [
      { text: "📊 Cek Sisa Kuota", callback_data: "check_usage" }
    ]
  ];

  if (admin) {
    settingsButtons.push([
      { text: "👑 Panel Administrator", callback_data: "menu_admin" },
      { text: "🎯 AI Radar WA", callback_data: "menu_wa_radar" }
    ]);
    settingsButtons.push([
      { text: "📡 Modem Wi-Fi", callback_data: "menu_admin_modem" },
      { text: "📹 Pantau CCTV", callback_data: "menu_admin_cctv" }
    ]);
    settingsButtons.push([
      { text: "💻 Kunci Laptop (Win10)", callback_data: "menu_admin_laptop" }
    ]);
  }

  settingsButtons.push([
    { text: "🏠 Kembali ke Menu Utama", callback_data: "menu_home" }
  ]);

  await sendText(env, chatId,
    "⚙️ *Pengaturan & Preferensi Akun*\n\n" +
    "• 🆔 **ID Telegram:** `" + userId + "`\n" +
    `• 👤 **Status Akun:** ${admin ? "👑 Administrator" : "Pengguna Biasa"}\n` +
    `• 💼 **Karyawan AI Aktif:** ${current.badge}\n` +
    `• 🕒 **Zona Waktu:** ${tzMeta.flag} ${tzMeta.name}\n` +
    `• ⏰ **Waktu Lokal:** ${formatUserDateTime(new Date(), userTz)}\n` +
    `• 📊 **Kuota Hari Ini:** ${admin ? "Tidak Terbatas (Unlimited)" : `${count}/${limit} pesan`}\n\n` +
    "Silakan pilih pengaturan di bawah ini:",
    {
      reply_markup: { inline_keyboard: settingsButtons }
    }
  );
}

async function handleCallbackQuery(env, query) {
  if (!query?.from) return;
  const chatId = query.message?.chat?.id || query.from.id;
  const rawUserId = String(query.from.id);
  const userId = env.BOT_ID && env.BOT_ID !== "main" ? `${env.BOT_ID}:${rawUserId}` : rawUserId;
  const admin = !env.IS_CHILD_BOT && (isAdmin(env, rawUserId) || (await isUserAdmin(env, rawUserId)));
  if (admin && chatId) await recordLastAdminChatId(env, chatId);
  const data = query.data;

  if (typeof data === "string" && data.startsWith("sh:")) {
    if (!admin) {
      await answerCallback(env, query.id, "Persetujuan ini khusus administrator.", true);
      return;
    }
    const [, decision, approvalId] = data.split(":");
    const result = await resolveSelfHealingApproval(env, approvalId, decision, rawUserId);
    await answerCallback(env, query.id, result.ok ? (decision === "approve" ? "Disetujui; status eksekusi tercatat." : "Usulan ditolak.") : result.error, !result.ok);
    if (result.ok && chatId) {
      await sendText(env, chatId,
        (decision === "approve" ? "✅ Persetujuan dicatat." : "⛔ Usulan perbaikan ditolak.") +
        "\nTindakan: " + result.action +
        "\nStatus: " + result.status +
        "\n" + result.result
      );
    }
    return;
  }

  // --- SUBMENU: PABRIK BOT AI (MULTI-BOT) ---
  if (data === "menu_bot_factory") {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminBotFactoryMenu(env, chatId);
    return;
  }

  if (data === "factory_add_bot_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_factory_bot_token')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_factory_bot_token'
    `).bind(`admin_state_${rawUserId}`).run();

    await sendText(env, chatId,
      `🤖 *Pendaftaran Bot Anak Baru (Pabrik Bot AI)*\n\n` +
      `Silakan kirimkan *Bot Token* yang Anda dapatkan dari @BotFather di chat ini.\n\n` +
      `*Format yang didukung:*\n` +
      `1️⃣ *Token Saja:*\n` +
      `\`123456789:ABCdefGHIjklMNO...\`\n\n` +
      `2️⃣ *Token + Nama + Instruksi Persona AI:*\n` +
      `\`<TOKEN> | <NAMA_BOT> | <PROMPT_PERSONA>\`\n\n` +
      `_Contoh:_\n` +
      `\`123456789:ABC... | CS Toko Baju | Anda adalah Customer Service Toko Baju yang ramah dan ceria.\`\n\n` +
      `Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  if (data.startsWith("factory_toggle_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    const parts = data.replace("factory_toggle_", "").split("_");
    const targetState = parseInt(parts.pop(), 10);
    const botId = parts.join("_");
    await toggleManagedBot(env, botId, targetState === 1);
    await answerCallback(env, query.id, targetState === 1 ? "Bot diaktifkan!" : "Bot dimatikan!");
    await sendAdminBotFactoryMenu(env, chatId);
    return;
  }

  if (data.startsWith("factory_del_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    const botId = data.replace("factory_del_", "");
    try {
      await deleteManagedBot(env, botId);
      await answerCallback(env, query.id, "Bot anak berhasil dihapus!");
    } catch (e) {
      await answerCallback(env, query.id, `Gagal: ${e.message}`, true);
    }
    await sendAdminBotFactoryMenu(env, chatId);
    return;
  }

  if (data.startsWith("factory_webwidget_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const targetId = data.replace("factory_webwidget_", "").trim();
    let bTitle = "Multimediatama AI";
    let bUsername = "";
    if (targetId && targetId !== "main") {
      const b = await getManagedBotById(env, targetId);
      if (b) {
        bTitle = b.bot_title || b.id;
        bUsername = b.bot_username || "";
      }
    }
    const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";
    const scriptTag = `<script src="${workerOrigin}/chat-widget.js" data-bot="${targetId}" data-color="#0284c7"></script>`;
    const demoUrl = `${workerOrigin}/widget/demo?botId=${targetId}`;

    const widgetMsg =
      `🌐 *Kode Pasang Asisten AI Website*\n\n` +
      `Bot: *${bTitle}* ${bUsername ? `(@${bUsername})` : ""}\n\n` +
      `Pasang asisten AI ini di website Anda (seperti \`www.multimediatama.com\`, blog WordPress, Blogger, dll.) cukup dengan menyalin kode berikut:\n\n` +
      `\`${scriptTag}\`\n\n` +
      `💡 *Cara Pemasangan:*\n` +
      `1. Salin 1 baris kode script di atas.\n` +
      `2. Buka template website / tema WordPress / tata letak Blogger Anda.\n` +
      `3. Tempelkan kode tepat sebelum tag penutup \`</body>\`.\n` +
      `4. Widget balon chat AI akan langsung muncul dan melayani pengunjung 24 jam!\n\n` +
      `🔗 *Coba Demo Langsung:* Klik tombol di bawah untuk melihat simulasi widget di website live.`;

    await sendText(env, chatId, widgetMsg, {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🚀 Buka Demo Live Preview", url: demoUrl }],
          [{ text: "🔙 Kembali ke Pabrik Bot", callback_data: "menu_bot_factory" }]
        ]
      }
    });
    return;
  }

  // Submenu: Arsip Dokumen Admin
  if (data === "menu_archives") {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminArchivesMenu(env, chatId, 1);
    return;
  }

  if (data.startsWith("menu_archives_p")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const p = parseInt(data.slice(15), 10) || 1;
    await sendAdminArchivesMenu(env, chatId, p);
    return;
  }

  if (data === "action_upload_archive") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_archive_upload')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_archive_upload'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "📤 *Unggah Arsip Dokumen Admin*\n\n" +
      "Silakan kirimkan dokumen atau berkas arsip Anda sekarang ke chat ini.\n\n" +
      "• Format yang didukung: **ZIP, RAR, 7Z, PDF, DOCX, XLSX, PPTX, TXT, CSV, JSON, Audio, Video, Gambar, atau file apapun**.\n" +
      "• Anda juga dapat menyertakan keterangan/catatan file pada kolom *Caption*.\n\n" +
      "Ketik /cancel untuk membatalkan unggah."
    );
    return;
  }

  if (data === "action_request_file") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_file_request')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_file_request'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "🔍 *Minta File Apapun (Khusus Admin)*\n\n" +
      "Silakan ketikkan nama berkas, kata kunci, atau path file yang Anda inginkan.\n\n" +
      "• Contoh: `Logo Multimediatama`\n" +
      "• Contoh: `Logo_Multimediatama.jpg`\n" +
      "• Contoh: `package.json`\n" +
      "• Contoh: `src/index.js`\n\n" +
      "Bot akan mencari di Arsip Dokumen maupun Repositori GitHub dan langsung mengirimkan berkas aslinya ke chat ini.\n\n" +
      "Ketik /cancel untuk membatalkan."
    );
    return;
  }

  if (data.startsWith("req_d1_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const arcId = data.slice(7);
    await handleDownloadArchiveInTelegram(env, chatId, arcId);
    return;
  }

  if (data.startsWith("req_gh_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const ghPath = decodeURIComponent(data.slice(7));
    await sendFileDirectlyToAdmin(env, chatId, { source: "github", path: ghPath });
    return;
  }

  if (data.startsWith("dl_arc_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const arcId = data.slice(7);
    await handleDownloadArchiveInTelegram(env, chatId, arcId);
    return;
  }

  if (data.startsWith("del_arc_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const arcId = data.slice(8);
    await handleDeleteArchive(env, chatId, arcId, query.id);
    return;
  }

  if (data === "action_del_archive_list") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const { archives } = await getAdminArchives(env, 10, 0);
    if (!archives || archives.length === 0) {
      await sendText(env, chatId, "Belum ada dokumen yang tersimpan.");
      return;
    }
    const keyboard = archives.map(a => [
      { text: `❌ Hapus: ${a.file_name.slice(0, 24)}`, callback_data: `del_arc_${a.id}` }
    ]);
    keyboard.push([{ text: "🔙 Kembali ke Arsip", callback_data: "menu_archives" }]);
    await sendText(env, chatId, "🗑️ *Pilih Dokumen yang Ingin Dihapus:*", {
      reply_markup: { inline_keyboard: keyboard }
    });
    return;
  }

  // Menu tombol pengelolaan Termux (khusus administrator)
  if (data.startsWith("termux_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Fitur ini khusus administrator.", true);
      return;
    }
    await answerCallback(env, query.id);
    const termuxAction = data.slice("termux_".length);
    await handleTermuxCommand(env, chatId, `/termux ${termuxAction}`, admin);
    return;
  }

  // Navigasi Menu Utama
  if (data === "menu_home") {
    await answerCallback(env, query.id);
    await clearAllUserStates(env, userId);
    const user = await env.DB.prepare("SELECT * FROM users WHERE telegram_id=?").bind(userId).first();
    await sendStartMenu(env, chatId, user, admin);
    return;
  }

  // Submenu: Karyawan AI
  if (data === "menu_staff") {
    await answerCallback(env, query.id);
    const activeRole = await getUserRole(env, userId);
    await sendStaffMenu(env, chatId, activeRole, admin);
    return;
  }

  // Pilih Karyawan: TikTok Affiliate
  if (data === "set_role_tiktok_affiliate") {
    await setUserRole(env, userId, "tiktok_affiliate");
    await answerCallback(env, query.id, "Spesialis TikTok Affiliate diaktifkan!");
    await sendText(env, chatId,
      "🎵 *Spesialis TikTok Affiliate Aktif!*\n\n" +
      "Halo! Saya Karyawan AI Anda yang berfokus pada konten **TikTok Affiliate**.\n" +
      "Saya siap membantu Anda:\n" +
      "• 🎯 Menemukan ide hook 3 detik yang bikin penonton stop scrolling\n" +
      "• 🎬 Membuat naskah video review produk affiliate berkonversi tinggi\n" +
      "• 🏷️ Rekomendasi hashtag viral & sound pendukung\n" +
      "• 🛒 Formula Call to Action (CTA) ke keranjang kuning\n\n" +
      "💡 *Cara Mulai:* Kirimkan nama produk, foto barang, atau keunggulan produk yang ingin kita buatkan kontennya!",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Mulai Buat Konten", callback_data: "menu_chat" }],
            [{ text: "👥 Ganti Karyawan Lain", callback_data: "menu_staff" }],
            ...(admin
              ? [[{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]]
              : [[{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]])
          ]
        }
      }
    );
    return;
  }

  // Pilih Karyawan: Shopee Affiliate
  if (data === "set_role_shopee_affiliate") {
    await setUserRole(env, userId, "shopee_affiliate");
    await answerCallback(env, query.id, "Spesialis Shopee Affiliate diaktifkan!");
    await sendText(env, chatId,
      "🛍️ *Spesialis Shopee Affiliate Aktif!*\n\n" +
      "Halo! Saya Karyawan AI Anda untuk konten **Shopee Affiliate & Shopee Video**.\n" +
      "Saya siap membantu Anda:\n" +
      "• 💥 Menulis caption 'Spill Racun Shopee' yang memicu impuls checkout\n" +
      "• 🎁 Promosi event tanggal kembar (1.1 - 12.12), Payday, diskon & gratis ongkir\n" +
      "• 🎬 Skrip Shopee Video berorientasi klik keranjang oranye\n" +
      "• 📋 Template caption siap tempel lengkap dengan tempat link affiliate\n\n" +
      "💡 *Cara Mulai:* Kirimkan nama produk Shopee atau foto barang yang ingin dipromosikan!",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Mulai Buat Konten", callback_data: "menu_chat" }],
            [{ text: "👥 Ganti Karyawan Lain", callback_data: "menu_staff" }],
            ...(admin
              ? [[{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]]
              : [[{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]])
          ]
        }
      }
    );
    return;
  }

  // Pilih Karyawan: Konten Facebook
  if (data === "set_role_facebook_content") {
    await setUserRole(env, userId, "facebook_content");
    await answerCallback(env, query.id, "Spesialis Konten Facebook diaktifkan!");
    await sendText(env, chatId,
      "📘 *Spesialis Konten Facebook Aktif!*\n\n" +
      "Halo! Saya Karyawan AI Anda untuk mengelola seluruh konten **Facebook**.\n" +
      "Saya siap membuatkan:\n" +
      "• 📝 **Postingan Feed:** Copywriting storytelling edukatif/emosional yang memicu banjir likes, komentar & share\n" +
      "• 📸 **Cerita / FB Story:** Teks status interaktif, ide polling, kuis, dan teaser produk\n" +
      "• 🎥 **Facebook Reels:** Naskah video vertikal 15-45 detik dengan hook memikat & musik pendukung\n\n" +
      "💡 *Cara Mulai:* Beri tahu topik bahasan atau produk yang ingin kita buatkan konten Facebook-nya!",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Mulai Buat Konten", callback_data: "menu_chat" }],
            [{ text: "👥 Ganti Karyawan Lain", callback_data: "menu_staff" }],
            ...(admin
              ? [[{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]]
              : [[{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]])
          ]
        }
      }
    );
    return;
  }

  // Pilih Karyawan: Tim IT
  if (data === "set_role_it_team") {
    await setUserRole(env, userId, "it_team");
    await answerCallback(env, query.id, "Tim IT & Developer diaktifkan!");
    await sendText(env, chatId,
      "💻 *Tim IT & Software Engineer Aktif!*\n\n" +
      "Halo! Saya Karyawan AI dari **Tim IT & Software Engineer** Multimediatama.\n" +
      "Saya siap membantu Anda:\n" +
      "• ⌨️ Menulis kode (JS/Node, Python, PHP, SQL, HTML/CSS, Cloudflare)\n" +
      "• 🐞 Troubleshooting error, debug sistem, & analisis stack trace\n" +
      "• 🛠️ Arsitektur REST API, database SQL, & webhook cloud\n" +
      "• 🔒 Keamanan sistem & optimasi performa\n\n" +
      "💡 *Cara Mulai:* Tempelkan potongan kode Anda atau jelaskan masalah teknis yang ingin diselesaikan!",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Mulai Konsultasi IT", callback_data: "menu_chat" }],
            [{ text: "👥 Ganti Karyawan Lain", callback_data: "menu_staff" }],
            ...(admin
              ? [[{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]]
              : [[{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]])
          ]
        }
      }
    );
    return;
  }

  // Pilih Karyawan: Sekretaris
  if (data === "set_role_secretary") {
    await setUserRole(env, userId, "secretary");
    await answerCallback(env, query.id, "Sekretaris Eksekutif diaktifkan!");
    await sendText(env, chatId,
      "📋 *Sekretaris Eksekutif Aktif!*\n\n" +
      "Selamat datang. Saya **Sekretaris Eksekutif** pribadi Anda.\n" +
      "Saya siap membantu Anda dalam urusan profesional:\n" +
      "• 📄 Draf surat resmi, memorandum, surat penawaran & perjanjian kemitraan\n" +
      "• ✉️ Penyusunan email bisnis formal dengan tata bahasa baku (PUEBI/KBBI)\n" +
      "• 📝 Merapikan Notula Rapat (Minutes of Meeting) lengkap dengan Action Items\n" +
      "• 📅 Menyusun agenda kerja dan ringkasan eksekutif (Executive Summary)\n\n" +
      "💡 *Cara Mulai:* Kirimkan poin-poin surat atau agenda rapat yang perlu saya susun!",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Buat Dokumen / Surat", callback_data: "menu_chat" }],
            [{ text: "👥 Ganti Karyawan Lain", callback_data: "menu_staff" }],
            ...(admin
              ? [[{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]]
              : [[{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]])
          ]
        }
      }
    );
    return;
  }

  // Pilih Karyawan: Staff Keuangan
  if (data === "set_role_finance") {
    await setUserRole(env, userId, "finance");
    await answerCallback(env, query.id, "Staff Keuangan diaktifkan!");
    await sendText(env, chatId,
      "💰 *Staff Keuangan & Akuntansi Aktif!*\n\n" +
      "Halo! Saya Karyawan AI untuk divisi **Keuangan & Finansial Usaha**.\n" +
      "Saya siap membantu Anda:\n" +
      "• 📊 Menghitung Harga Pokok Penjualan (HPP) dan margin keuntungan (Gross/Net)\n" +
      "• 🎯 Analisis Break Even Point (BEP) dan target penjualan minimum\n" +
      "• 💵 Simulasi pembukuan arus kas (Cash Flow) pemasukan & pengeluaran\n" +
      "• 📈 Perencanaan anggaran (Budgeting) bulanan & efisiensi biaya\n\n" +
      "💡 *Cara Mulai:* Masukkan data biaya, harga beli, atau angka keuangan yang ingin dihitung!",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Mulai Hitung Keuangan", callback_data: "menu_chat" }],
            [{ text: "👥 Ganti Karyawan Lain", callback_data: "menu_staff" }],
            ...(admin
              ? [[{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]]
              : [[{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]])
          ]
        }
      }
    );
    return;
  }

  // Pilih Karyawan: Mode Umum
  if (data === "set_role_general") {
    await setUserRole(env, userId, "general");
    await answerCallback(env, query.id, "Mode Asisten Umum diaktifkan!");
    await sendText(env, chatId,
      "🤖 *Mode Asisten Cerdas Umum (Default) Aktif!*\n\n" +
      "Anda telah mengaktifkan mode asisten umum. Bot siap membantu segala kebutuhan tanya jawab harian, analisis multimedia (foto, PDF, suara), coding, dan percakapan serbaguna.\n\n" +
      "Silakan ketik pertanyaan atau kirimkan file Anda langsung pada chat ini!",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "👥 Pilih Karyawan AI", callback_data: "menu_staff" }],
            ...(admin ? [[{ text: "👑 Panel Administrator", callback_data: "menu_admin" }]] : []),
            [{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
    return;
  }

  // Submenu: Chat AI (Fungsi sama dengan Mode Asisten Umum / Default)
  if (data === "menu_chat") {
    await answerCallback(env, query.id, "Mode Chat AI (Asisten Umum) Aktif!");
    await sendChatAiMenu(env, chatId, userId, admin);
    return;
  }

  // Submenu: Informasi
  if (data === "menu_info") {
    await answerCallback(env, query.id);
    const totalUsers = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
    const activeRole = await getUserRole(env, userId);
    const current = ROLE_CONFIG[activeRole] || ROLE_CONFIG.general;

    const infoButtons = [
      [{ text: "👥 Divisi Karyawan AI", callback_data: "menu_staff" }],
      [{ text: "📊 Cek Kuota Penggunaan", callback_data: "check_usage" }]
    ];
    if (admin) {
      infoButtons.push([{ text: "👑 Panel Administrator", callback_data: "menu_admin" }]);
    }
    infoButtons.push([{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]);

    await sendText(env, chatId,
      "ℹ️ *Informasi Sistem & Bot*\n\n" +
      "• 🤖 **Nama Bot:** Multimediatama Ai Bot\n" +
      `• ⚡ **Mesin AI:** Google Gemini (${env.GEMINI_MODEL || "gemini-4-hydrogen"})\n` +
      `• 💼 **Karyawan AI Aktif:** ${current.badge}\n` +
      "• 🌐 **Infrastruktur:** Cloudflare Workers Edge Network + D1 Database\n" +
      "• 🟢 **Status Sistem:** Berjalan Normal (24/7 Online)\n" +
      `• 👥 **Total Pengguna:** ${totalUsers?.n || 0} pengguna terdaftar\n\n` +
      "Multimediatama Ai Bot dirancang untuk memberikan respons cerdas, cepat, dan hemat kuota.",
      {
        reply_markup: { inline_keyboard: infoButtons }
      }
    );
    return;
  }

  // Submenu: Layanan
  if (data === "menu_services") {
    await answerCallback(env, query.id);
    const serviceButtons = [
      [{ text: "👥 Divisi Karyawan AI", callback_data: "menu_staff" }],
      [{ text: "💬 Chat AI", callback_data: "menu_chat" }],
      [{ text: "🌐 Buka Daftar Website", callback_data: "menu_websites" }]
    ];
    if (admin) {
      serviceButtons.push([{ text: "👑 Panel Administrator", callback_data: "menu_admin" }]);
    }
    serviceButtons.push([{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]);

    await sendText(env, chatId,
      "🛠️ *Layanan Lengkap Multimediatama*\n\n" +
      "1. 👥 **Divisi Karyawan AI Spesialis**\n" +
      "   • TikTok Affiliate & Shopee Affiliate Specialist\n" +
      "   • Facebook Content Specialist (Feed, Story, Reels)\n" +
      "   • Tim IT, Sekretaris Eksekutif, & Staff Keuangan\n\n" +
      "2. 💬 **Tanya Jawab AI Pintar 24/7**\n" +
      "   Membantu edukasi, penulisan, riset ide, dan konsultasi harian.\n\n" +
      "3. 🖼️ **Analisis Visual & Gambar**\n" +
      "   Membaca teks dari gambar (OCR), mendeskripsikan foto produk, dan menganalisis grafik.\n\n" +
      "4. 📑 **Analisis Dokumen PDF**\n" +
      "   Membaca dan merangkum dokumen penting dalam hitungan detik.\n\n" +
      "5. 🎙️ **Transkripsi Suara (Audio AI)**\n" +
      "   Mengubah rekaman suara menjadi teks dan intisari poin penting.\n\n" +
      "6. 🌐 **Portal Website Terintegrasi**\n" +
      "   Akses mudah ke Website Utama dan Website Katalog resmi.",
      {
        reply_markup: { inline_keyboard: serviceButtons }
      }
    );
    return;
  }

  // Submenu: Panduan
  if (data === "menu_guide") {
    await answerCallback(env, query.id);
    await sendGuideSubmenu(env, chatId, admin);
    return;
  }

  // Submenu: Daftar Website
  if (data === "menu_websites") {
    await answerCallback(env, query.id, "Membuka Daftar Website...");
    await sendWebsitesMenu(env, chatId, admin);
    return;
  }

  // Submenu: Pengaturan
  if (data === "menu_settings") {
    await answerCallback(env, query.id);
    await sendSettingsMenu(env, chatId, userId, admin);
    return;
  }

  // Submenu: Pengaturan Zona Waktu
  if (data === "menu_timezone") {
    await answerCallback(env, query.id);
    await sendTimezoneMenu(env, chatId, userId);
    return;
  }

  // Request Kirim Lokasi GPS untuk Penentuan Zona Waktu Otomatis
  if (data === "req_tz_gps") {
    await answerCallback(env, query.id);
    await sendText(env, chatId,
      "📍 *Deteksi Otomatis Lokasi & Zona Waktu*\n\n" +
      "Klik tombol **\"📍 Bagikan Lokasi Saya\"** di keyboard bawah untuk mendeteksi zona waktu Anda secara otomatis berdasarkan koordinat GPS Anda.\n\n" +
      "Bot akan otomatis mendeteksi apakah Anda berada di zona **WIB**, **WITA**, **WIT**, atau zona internasional, dan menyesuaikan waktu bot ke lokasi Anda.\n\n" +
      "_(Data koordinat hanya digunakan sesaat untuk mencocokkan zona waktu dan tidak disimpan)_",
      {
        reply_markup: {
          keyboard: [
            [{ text: "📍 Bagikan Lokasi Saya", request_location: true }],
            [{ text: "❌ Batalkan Kirim Lokasi" }]
          ],
          resize_keyboard: true,
          one_time_keyboard: true
        }
      }
    );
    return;
  }

  // Aksi Pilih Zona Waktu Cepat
  if (data.startsWith("set_tz_")) {
    const targetTz = data.slice(7);
    await setUserTimezone(env, userId, targetTz);
    const meta = TIMEZONE_OPTIONS[targetTz] || { name: targetTz, short: targetTz, flag: "🌐" };
    const nowFormatted = formatUserDateTime(new Date(), targetTz);
    await answerCallback(env, query.id, `Zona waktu diatur ke ${meta.short}!`);
    await sendText(env, chatId,
      `✅ *Zona Waktu Berhasil Diubah!*\n\n` +
      `• Zona Waktu: *${meta.flag} ${meta.name}* (${targetTz})\n` +
      `• Waktu Lokal Anda Sekarang: *${nowFormatted}*\n` +
      `• Reset Kuota Harian: Pukul 00:00 ${meta.short}\n\n` +
      `Semua waktu percakapan AI, kuota harian, dan jam bot telah sinkron dengan lokasi Anda.`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🕒 Buka Menu Zona Waktu", callback_data: "menu_timezone" }, { text: "⚙️ Pengaturan", callback_data: "menu_settings" }],
            [{ text: "🔙 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
    return;
  }

  // Submenu: Tentang Bot
  if (data === "menu_about") {
    await answerCallback(env, query.id);
    const aboutButtons = [
      [{ text: "👥 Divisi Karyawan AI", callback_data: "menu_staff" }],
      [{ text: "💬 Chat AI", callback_data: "menu_chat" }],
      [{ text: "🌐 Kunjungi Website", callback_data: "menu_websites" }]
    ];
    if (admin) {
      aboutButtons.push([{ text: "👑 Panel Administrator", callback_data: "menu_admin" }]);
    }
    aboutButtons.push([{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]);

    await sendText(env, chatId,
      "ℹ️ *Tentang Multimediatama Ai Bot*\n\n" +
      "**Multimediatama Ai Bot** adalah asisten kecerdasan buatan generasi modern berbasis teknologi Google Gemini terbaru dengan staf spesialis (TikTok Affiliate, Shopee Affiliate, Facebook Content, Tim IT, Sekretaris, dan Keuangan).\n\n" +
      "✨ *Fitur Unggulan:*\n" +
      "✅ Divisi Karyawan AI Spesialis Terintegrasi\n" +
      "✅ AI Chat Cerdas Serbaguna (Mode Asisten Umum)\n" +
      "✅ Analisis Multimodal (Teks, Foto, Dokumen PDF, & Voice Note)\n" +
      "✅ Akses Website Resmi Terintegrasi\n" +
      "✅ Respons Cepat, Akurat, dan Hemat Kuota\n\n" +
      "Versi: 2.1.0 (Enterprise Team Edition)\n" +
      "© 2026 Multimediatama Ai. All rights reserved.",
      {
        reply_markup: { inline_keyboard: aboutButtons }
      }
    );
    return;
  }

  // Submenu: Panel Administrator
  if (data === "menu_admin") {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminMenu(env, chatId);
    return;
  }

  // Submenu: Kelola WhatsApp Multi-Device
  if (data === "menu_whatsapp" || data === "wa_refresh_status") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, data === "wa_refresh_status" ? "Memeriksa status gateway..." : "");
    await sendAdminWhatsAppMenu(env, chatId);
    return;
  }

  // Scan QR Code WhatsApp (Multi-Bot: wa_scan_qr, wa_scan_qr_default, wa_scan_qr_bot2)
  if (data === "wa_scan_qr" || data.startsWith("wa_scan_qr_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const { url, secret } = await getWaGatewayConfig(env);
    if (!url) {
      await answerCallback(env, query.id, "URL Gateway belum diatur!", true);
      await sendAdminWhatsAppMenu(env, chatId);
      return;
    }
    const sessId = data.startsWith("wa_scan_qr_") ? data.replace("wa_scan_qr_", "") : "default";
    const sessionLabel = sessId === "bot2" ? "Bot Kedua" : "Bot Utama";

    await answerCallback(env, query.id, `Mengambil QR Code ${sessionLabel}...`);

    try {
      const res = await fetch(`${url}/qr.png?session=${sessId}`, {
        headers: { "x-gateway-secret": secret },
        signal: AbortSignal.timeout(16000)
      });

      if (res.ok && (res.headers.get("content-type") || "").includes("image")) {
        const qrBytes = await res.arrayBuffer();
        await sendPhoto(env, chatId, qrBytes,
          `📷 *Scan QR Code WhatsApp (${sessionLabel})*\n\n` +
          "1. Buka aplikasi WhatsApp di HP yang ingin dijadikan bot.\n" +
          "2. Masuk ke *Menu (Titik 3) > Perangkat Tertaut > Tautkan Perangkat*.\n" +
          "3. Arahkan kamera HP ke gambar QR Code di atas.\n\n" +
          "⏱️ *QR Code berlaku selama ~30-60 detik.* Jika habis waktu, klik tombol *🔄 Minta QR Baru* di bawah.",
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "🔄 Minta QR Baru", callback_data: `wa_scan_qr_${sessId}` }],
                [{ text: "🔄 Cek Status Terhubung", callback_data: "wa_refresh_status" }],
                [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
              ]
            }
          }
        );
        return;
      }

      const rawErrText = await res.text();
      const safeErrText = (rawErrText || "Sedang menginisialisasi sesi WhatsApp. Silakan klik tombol di bawah untuk mencoba lagi dalam 5-10 detik.").replace(/[_*`\[]/g, "\\$&");
      await sendText(env, chatId,
        `⚠️ *QR Code ${sessionLabel} Belum Tersedia*\n\n${safeErrText}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔄 Coba Lagi", callback_data: `wa_scan_qr_${sessId}` }],
              [{ text: "🔌 Reset Sesi & Buat QR Baru", callback_data: `wa_disconnect_${sessId}` }],
              [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
            ]
          }
        }
      );
    } catch (err) {
      await sendText(env, chatId, `⚠️ Gagal menghubungi gateway WhatsApp: ${err.message}`, {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 Coba Lagi", callback_data: `wa_scan_qr_${sessId}` }],
            [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
          ]
        }
      });
    }
    return;
  }

  // Putuskan Koneksi WhatsApp (Logout) - Multi-Bot: wa_disconnect, wa_disconnect_default, wa_disconnect_bot2
  if (data === "wa_disconnect" || data.startsWith("wa_disconnect_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const { url, secret } = await getWaGatewayConfig(env);
    if (!url) {
      await answerCallback(env, query.id, "URL Gateway belum diatur!", true);
      return;
    }
    const sessId = data.startsWith("wa_disconnect_") ? data.replace("wa_disconnect_", "") : "default";
    const sessionLabel = sessId === "bot2" ? "Bot Kedua" : "Bot Utama";

    await answerCallback(env, query.id, `Memutuskan sesi ${sessionLabel}...`);
    try {
      const res = await fetch(`${url}/logout?session=${sessId}`, {
        method: "POST",
        headers: { "x-gateway-secret": secret },
        signal: AbortSignal.timeout(8000)
      });
      const d = await res.json().catch(() => ({}));
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_connected_phone_${sessId}`).run();
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_connected_lid_${sessId}`).run();
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_creds_backup_${sessId}`).run();
      if (sessId === "default") {
        await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_phone'").run();
        await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_lid'").run();
        await env.DB.prepare("DELETE FROM settings WHERE key='wa_creds_backup_default'").run();
      }
      await sendText(env, chatId,
        `🔌 *Koneksi ${sessionLabel} Berhasil Diputuskan*\n\n` +
        (d.message || "Sesi autentikasi telah dihapus. Anda dapat scan QR baru kapan saja untuk menghubungkan kembali."),
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: `📷 Scan QR ${sessionLabel}`, callback_data: `wa_scan_qr_${sessId}` }],
              [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
            ]
          }
        }
      );
    } catch (e) {
      await sendText(env, chatId, `⚠️ Gagal memutuskan koneksi ${sessionLabel}: ` + e.message);
    }
    return;
  }

  // Prompt Atur URL Gateway
  if (data === "wa_set_url_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_wa_url')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_wa_url'
    `).bind(`admin_state_${userId}`).run();

    const { url, secret } = await getWaGatewayConfig(env);
    await sendText(env, chatId,
      "⚙️ *Pengaturan URL WhatsApp Gateway*\n\n" +
      (url ? `• URL saat ini: \`${url}\`\n• Secret saat ini: \`${secret ? maskKey(secret) : "(default)"}\`\n\n` : "• URL saat ini: _Belum diatur_\n\n") +
      "Silakan kirimkan URL server WhatsApp Gateway Anda (dan secret token jika berbeda).\n\n" +
      "• Format: `<URL_GATEWAY>` atau `<URL_GATEWAY> <SECRET>`\n" +
      "• Contoh: `https://my-wa.up.railway.app multimedia-wa-secret-2026`\n\n" +
      "Ketik /cancel untuk membatalkan."
    );
    return;
  }

  // Submenu: Integrasi Token ABM
  if (data === "wa_abm_menu") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminAbmMenu(env, chatId);
    return;
  }

  // Prompt Atur Akun Operator ABM
  if (data === "abm_set_creds") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_abm_creds')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_abm_creds'
    `).bind(`admin_state_${userId}`).run();

    const conf = await getAbmConfig(env);
    await sendText(env, chatId,
      "⚙️ *Pengaturan Akun Operator ABM (Kemendikdasmen)*\n\n" +
      (conf.username ? `• Username saat ini: \`${conf.username}\`\n• Sekolah: *${conf.schoolName}*\n\n` : "• Status: _Belum diatur_\n\n") +
      "Silakan balas pesan ini dengan **Username** dan **Password** akun operator sekolah Anda.\n\n" +
      "📝 *Format:* `<username> <password>`\n" +
      "Contoh:\n`10203040 rahasia123`\n\n" +
      "Ketik /cancel untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  // Tes Ambil Token ABM Langsung
  if (data === "abm_test_token") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Mengambil token dari server ABM...");
    const tokenRes = await fetchAbmToken(env, true);
    if (tokenRes.ok) {
      const minutes = Math.floor(tokenRes.expiresIn / 60);
      const seconds = tokenRes.expiresIn % 60;
      await sendText(env, chatId,
        `✅ *Tes Pengambilan Token Berhasil!*\n\n` +
        `🏫 *Sekolah:* ${tokenRes.schoolName}\n` +
        `🔑 *Nomor Token:* \`${tokenRes.token}\`\n` +
        `⏱️ *Masa Berlaku:* ${minutes} menit ${seconds} detik\n\n` +
        `Token ini akan otomatis dikirimkan ke WhatsApp saat ada guru/pengawas yang meminta.`,
        { parse_mode: "Markdown" }
      );
    } else if (tokenRes.noSchedule) {
      await sendText(env, chatId,
        `🟡 *Koneksi Berhasil, Namun Belum Ada Jadwal Ujian*\n\n` +
        `Keterangan dari server Kemendikdasmen:\n` +
        `_Tidak terdapat peserta ujian yang terjadwal untuk hari ini._\n\n` +
        `Token akan otomatis aktif pada hari pelaksanaan ujian.`,
        { parse_mode: "Markdown" }
      );
    } else {
      await sendText(env, chatId, `❌ *Gagal Mengambil Token:*\n${tokenRes.error}`, { parse_mode: "Markdown" });
    }
    await sendAdminAbmMenu(env, chatId);
    return;
  }

  // Toggle Batasan Akses Token ABM
  if (data === "abm_toggle_restriction") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const conf = await getAbmConfig(env);
    const newRestriction = conf.restriction === "whitelist_only" ? "public" : "whitelist_only";
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('abm_restriction', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(newRestriction).run();
    await answerCallback(env, query.id, newRestriction === "whitelist_only" ? "Hak Akses: Khusus Whitelist" : "Hak Akses: Semua Pengguna WA", true);
    await sendAdminAbmMenu(env, chatId);
    return;
  }

  // Hapus Kredensial ABM
  if (data === "abm_clear_creds") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Menghapus akun ABM...");
    await env.DB.prepare(`
      DELETE FROM settings WHERE key IN ('abm_username', 'abm_password', 'abm_access_token', 'abm_cached_token', 'abm_cached_expires_until')
    `).run();
    await sendText(env, chatId, "🗑️ Akun operator ABM telah dihapus dari sistem bot.");
    await sendAdminAbmMenu(env, chatId);
    return;
  }

  // Panduan Deploy Gateway
  if (data === "wa_guide") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendText(env, chatId,
      "📖 *Panduan Deploy WhatsApp Gateway (Baileys)*\n\n" +
      "Gateway telah disiapkan di dalam folder `whatsapp-gateway/` pada repository ini.\n\n" +
      "🚀 *Pilihan 1: Railway.app (Rekomendasi)*\n" +
      "1. Login ke [railway.app](https://railway.app/) dengan akun GitHub.\n" +
      "2. Buat proyek baru dari repo `sakahayang-code/multimedia-ai-bot`.\n" +
      "3. Set Root Directory ke `/whatsapp-gateway`.\n" +
      "4. Tambahkan Variable: `GATEWAY_SECRET` dan `WORKER_WEBHOOK_URL` (`https://multimedia-ai-bot.info-sakahayang.workers.dev/whatsapp/webhook`).\n" +
      "5. Klik Generate Domain lalu salin URL-nya.\n\n" +
      "🐳 *Pilihan 2: VPS (Docker Compose)*\n" +
      "Jalankan di server Anda:\n" +
      "`cd whatsapp-gateway && docker compose up -d`\n\n" +
      "Setelah aktif, gunakan tombol *⚙️ Atur URL Gateway* untuk menghubungkannya.",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "⚙️ Atur URL Gateway", callback_data: "wa_set_url_prompt" }],
            [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
          ]
        }
      }
    );
    return;
  }

  // Panduan Auto-Start 24/7 & MacroDroid
  if (data === "wa_autostart_guide") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";
    await sendText(env, chatId,
      "⚡ *Panduan Auto-Start Termux 24/7 & Buka Otomatis*\n\n" +
      "Agar Termux berjalan otomatis tanpa perlu Anda ketik manual setiap saat, ada 3 pilihan praktis:\n\n" +
      "🥇 *Pilihan 1: Aktif 24/7 Otomatis (Paling Rekomendasi)*\n" +
      "Buka Termux di HP Anda dan jalankan perintah 1-baris ini:\n" +
      "`curl -sL https://multimedia-ai-bot.info-sakahayang.workers.dev/wa/autostart | bash`\n\n" +
      "• Perintah ini otomatis memasang auto-start di `~/.bashrc` & Termux:Boot.\n" +
      "• Setiap kali Termux terbuka atau HP baru menyala (restart), gateway langsung aktif di latar belakang!\n" +
      "• Kunci aplikasi Termux di *Recent Apps* (ikon gembok) & atur Baterai Termux ke *'Tidak Dibatasi / Unrestricted'* agar tidak dimatikan Android.\n\n" +
      "🥈 *Pilihan 2: Otomatis saat Buka Aplikasi Telegram (via MacroDroid)*\n" +
      "Jika Anda ingin Termux menyala persis saat membuka Telegram:\n" +
      "1. Pasang aplikasi gratis **MacroDroid** dari Play Store.\n" +
      "2. Tambahkan Makro baru:\n" +
      "   • **Pemicu (Trigger):** Aplikasi -> Aplikasi Dibuka -> Pilih **Telegram**\n" +
      "   • **Tindakan (Action):** Aplikasi -> Luncurkan Aplikasi -> Pilih **Termux**\n" +
      "3. Simpan. Setiap kali Anda membuka Telegram, Termux seketika menyala otomatis!\n\n" +
      "🥉 *Pilihan 3: Tombol 1-Klik dari Bot Telegram*\n" +
      "Klik tombol *'🚀 Buka Termux di HP'* di menu ini. HP Anda akan langsung membuka Termux dan gateway langsung berjalan otomatis.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "🚀 Buka Termux di HP", url: `${workerOrigin}/wa/open` }],
            [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }],
            [{ text: "👑 Panel Admin", callback_data: "menu_admin" }]
          ]
        }
      }
    );
    return;
  }

  // Submenu: Kelola Kata Kunci WhatsApp
  if (data === "wa_manage_keywords") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminWaKeywordsMenu(env, chatId);
    return;
  }

  // Toggle Mode Balasan WhatsApp (Hanya Kata Kunci vs Semua Pesan)
  if (data === "wa_toggle_mode") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const currentMode = await getWaReplyMode(env);
    const newMode = currentMode === "keyword_only" ? "all" : "keyword_only";
    await setWaReplyMode(env, newMode);
    await answerCallback(env, query.id, newMode === "keyword_only" ? "Mode: Hanya Kata Kunci" : "Mode: Semua Pesan (AI Bebas)", true);
    await sendAdminWhatsAppMenu(env, chatId);
    return;
  }

  // Tambah Kata Kunci WhatsApp
  if (data === "wa_add_keyword") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_wa_keyword_add')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_wa_keyword_add'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "➕ *Tambah Kata Kunci WhatsApp Baru*\n\n" +
      "Silakan kirimkan pesan dengan format:\n" +
      "`<kata_kunci> | <jawaban>`\n\n" +
      "📌 *Contoh 1 (Jawaban Teks Tetap):*\n" +
      "`Assalamualaikum | Waalaikumussalam`\n\n" +
      "📌 *Contoh 2 (Jawaban Dikelola AI Gemini):*\n" +
      "`Tanya ai | [AI]`\n\n" +
      "Ketik /cancel untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  // Prompt Ubah Keterangan Otomatis AI WhatsApp
  if (data === "wa_set_disclaimer_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_wa_disclaimer')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_wa_disclaimer'
    `).bind(`admin_state_${userId}`).run();

    const current = await getWaAiDisclaimer(env);
    await sendText(env, chatId,
      "✏️ *Ubah Keterangan Otomatis AI WhatsApp*\n\n" +
      `Keterangan saat ini:\n${current}\n\n` +
      "Silakan kirimkan teks keterangan baru yang Anda inginkan.\n" +
      "(Gunakan format miring WhatsApp dengan `_teks_` agar rapi)\n\n" +
      "💡 *Tips:* Kirim `off` untuk menonaktifkan keterangan ini.\n" +
      "Ketik /cancel untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  // Prompt Edit Kata Kunci WhatsApp
  if (data === "wa_edit_keyword_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const keywords = await getWaKeywords(env);
    if (keywords.length === 0) {
      await sendText(env, chatId, "Belum ada kata kunci terdaftar untuk diedit.");
      return;
    }
    const buttons = keywords.map((k, idx) => [
      { text: `✏️ ${k.keyword}`, callback_data: `wa_edit_kw_${idx}` }
    ]);
    buttons.push([{ text: "🔙 Batal / Kembali", callback_data: "wa_manage_keywords" }]);
    await sendText(env, chatId,
      "✏️ *Pilih Kata Kunci yang Ingin Diedit:*\n\nKetuk salah satu kata kunci di bawah untuk mengubah jawaban atau teks kata kuncinya:",
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: buttons }
      }
    );
    return;
  }

  // Masuk Mode Edit Kata Kunci Spesifik
  if (data.startsWith("wa_edit_kw_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const idx = parseInt(data.replace("wa_edit_kw_", ""), 10);
    const keywords = await getWaKeywords(env);
    if (idx < 0 || idx >= keywords.length) {
      await answerCallback(env, query.id, "Kata kunci tidak ditemukan.");
      await sendAdminWaKeywordsMenu(env, chatId);
      return;
    }
    await answerCallback(env, query.id);
    const target = keywords[idx];
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(`admin_state_${userId}`, `awaiting_wa_keyword_edit_${idx}`).run();

    const isAi = (target.reply || "").trim().toUpperCase() === "[AI]";
    await sendText(env, chatId,
      `✏️ *Edit Kata Kunci:*\n\n` +
      `🔑 *Kata Kunci Saat Ini:* \`${target.keyword}\`\n` +
      `💬 *Jawaban Saat Ini:* ${isAi ? "🤖 _[Dijawab AI Gemini]_" : `"${target.reply}"`}\n\n` +
      "Silakan kirimkan format baru:\n" +
      "`<kata_kunci> | <jawaban>`\n\n" +
      "💡 *Tips:* \n" +
      `• Jika hanya ingin mengubah jawaban: \`${target.keyword} | jawaban baru Anda\`\n` +
      `• Jika ingin mengubah kata kuncinya: \`kata_kunci_baru | ${target.reply}\`\n` +
      `• Jika ingin dijawab oleh AI Gemini: \`${target.keyword} | [AI]\`\n\n` +
      "Ketik /cancel untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  // Prompt Hapus Kata Kunci WhatsApp
  if (data === "wa_del_keyword_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const keywords = await getWaKeywords(env);
    if (keywords.length === 0) {
      await sendText(env, chatId, "Belum ada kata kunci terdaftar untuk dihapus.");
      return;
    }
    const buttons = keywords.map((k, idx) => [
      { text: `🗑️ ${k.keyword}`, callback_data: `wa_del_kw_${idx}` }
    ]);
    buttons.push([{ text: "🔙 Batal / Kembali", callback_data: "wa_manage_keywords" }]);
    await sendText(env, chatId,
      "🗑️ *Pilih Kata Kunci yang Ingin Dihapus:*\n\nKetuk tombol kata kunci di bawah untuk langsung menghapusnya:",
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: buttons }
      }
    );
    return;
  }

  // Aksi Hapus Kata Kunci Spesifik
  if (data.startsWith("wa_del_kw_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const idx = parseInt(data.replace("wa_del_kw_", ""), 10);
    const keywords = await getWaKeywords(env);
    if (idx >= 0 && idx < keywords.length) {
      const removed = keywords.splice(idx, 1)[0];
      await setWaKeywords(env, keywords);
      await answerCallback(env, query.id, `Kata kunci "${removed.keyword}" dihapus.`);
    } else {
      await answerCallback(env, query.id, "Kata kunci tidak ditemukan.");
    }
    await sendAdminWaKeywordsMenu(env, chatId);
    return;
  }

  // Reset Kata Kunci Bawaan
  if (data === "wa_reset_keywords") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Mengatur ulang kata kunci bawaan...");
    await setWaKeywords(env, [
      {
        keyword: "assalamualaikum",
        reply: "Waalaikumussalam"
      },
      {
        keyword: "tanya ai",
        reply: "[AI]"
      }
    ]);
    await sendAdminWaKeywordsMenu(env, chatId);
    return;
  }

  // Submenu: Kelola Izin Akses Dokumen WhatsApp
  if (data === "wa_doc_access_menu") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminWaDocAccessMenu(env, chatId);
    return;
  }

  // Prompt Tambah Nomor Izin Akses Dokumen
  if (data === "wa_add_doc_num") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_wa_add_doc_num')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_wa_add_doc_num'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "➕ *Tambah Nomor Izin Dokumen WhatsApp*\n\n" +
      "Silakan kirimkan nomor HP WhatsApp yang ingin diizinkan:\n\n" +
      "Format: `<nomor_hp> | <nama/keterangan>`\n\n" +
      "📌 *Contoh 1 (Dengan Nama):*\n" +
      "`081234567890 | Budi Santoso`\n\n" +
      "📌 *Contoh 2 (Hanya Nomor):*\n" +
      "`081234567890`\n\n" +
      "Ketik /cancel untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  // Prompt Hapus Nomor Izin Akses Dokumen
  if (data === "wa_del_doc_num_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const allowed = await getWaDocAllowedNumbers(env);
    if (allowed.length === 0) {
      await sendText(env, chatId, "Belum ada nomor izin akses dokumen terdaftar untuk dihapus.");
      return;
    }
    const buttons = allowed.map((item, idx) => [
      { text: `🗑️ +${item.phone} (${item.name || "Pengguna"})`, callback_data: `wa_del_doc_${idx}` }
    ]);
    buttons.push([{ text: "🔙 Batal / Kembali", callback_data: "wa_doc_access_menu" }]);
    await sendText(env, chatId,
      "🗑️ *Pilih Nomor yang Ingin Dicabut Izin Aksesnya:*\n\nKetuk salah satu nomor di bawah untuk mencabut izin akses dokumennya:",
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: buttons }
      }
    );
    return;
  }

  // Aksi Hapus Nomor Izin Akses Dokumen Spesifik
  if (data.startsWith("wa_del_doc_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const idx = parseInt(data.replace("wa_del_doc_", ""), 10);
    const allowed = await getWaDocAllowedNumbers(env);
    if (idx >= 0 && idx < allowed.length) {
      const removed = allowed.splice(idx, 1)[0];
      await setWaDocAllowedNumbers(env, allowed);
      await answerCallback(env, query.id, `Izin untuk +${removed.phone} dicabut.`);
      await sendText(env, chatId, `🗑️ Izin akses dokumen WhatsApp untuk *+${removed.phone}* (${removed.name || "Pengguna"}) telah berhasil dicabut.`);
    } else {
      await answerCallback(env, query.id, "Nomor tidak ditemukan.");
    }
    await sendAdminWaDocAccessMenu(env, chatId);
    return;
  }

  // Update Gateway WhatsApp dari Telegram
  if (data === "wa_update_gateway") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Mengirim perintah perbaruan...");
    const config = await getWaGatewayConfig(env);
    if (!config.url) {
      await sendText(env, chatId, "URL gateway belum dikonfigurasi.");
      return;
    }
    try {
      const resp = await fetch(`${config.url.replace(/\/$/, "")}/update`, {
        method: "POST",
        headers: { "x-gateway-secret": config.secret || "multimedia-wa-secret-2026" },
        signal: AbortSignal.timeout(15000)
      });
      const resJson = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
      if (resJson.ok) {
        await sendText(env, chatId,
          "✅ *Gateway WhatsApp Berhasil Diperbarui!*\n\nGateway di Termux telah mengunduh kode terbaru dan sedang memulai ulang proses.",
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "🔄 Refresh Status", callback_data: "wa_refresh_status" }],
                [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
              ]
            }
          }
        );
      } else {
        await sendText(env, chatId, `⚠️ Gateway merespons: ${resJson.error || "Gagal memperbarui"}`);
      }
    } catch (e) {
      await sendText(env, chatId,
        `⚠️ Belum dapat memperbarui otomatis via remote: ${e.message}\n\n` +
        "Silakan jalankan perintah ini di Termux HP Anda untuk memperbarui:\n" +
        "`cd ~/wa-gateway && curl -sL https://multimedia-ai-bot.info-sakahayang.workers.dev/wa/files/index.js -o index.js && bash start.sh`",
        { parse_mode: "Markdown" }
      );
    }
    return;
  }

  // Perbaiki sesi enkripsi WhatsApp (Anti 'Menunggu pesan ini')
  if (data === "wa_repair_session") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Membersihkan sesi enkripsi...");
    const config = await getWaGatewayConfig(env);
    if (!config.url) {
      await sendText(env, chatId, "URL gateway belum dikonfigurasi.");
      return;
    }
    try {
      const resp = await fetch(`${config.url.replace(/\/$/, "")}/repair`, {
        method: "POST",
        headers: { "x-gateway-secret": config.secret || "multimedia-wa-secret-2026" },
        signal: AbortSignal.timeout(15000)
      });
      const resJson = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
      if (resJson.ok) {
        await sendText(env, chatId,
          "🛠️ *Sesi Enkripsi WhatsApp Berhasil Disegarkan!*\n\n" +
          "✅ File session ratchet korup telah dibersihkan secara aman.\n" +
          "🔒 Kredensial login WhatsApp Anda tetap aman & utuh (tidak perlu scan QR ulang).\n\n" +
          "Silakan coba tes kirim pesan lagi di WhatsApp sekarang.",
          { parse_mode: "Markdown" }
        );
      } else {
        await sendText(env, chatId, `⚠️ Gateway merespons: ${resJson.error || "Gagal memperbaiki sesi"}`);
      }
    } catch (e) {
      await sendText(env, chatId,
        `⚠️ Belum dapat menghubungi gateway: ${e.message}\n\n` +
        "Pastikan Termux di HP Anda sedang berjalan."
      );
    }
    return;
  }

  // Restart lembut koneksi WebSocket WhatsApp tanpa logout / scan QR ulang
  if (data === "wa_restart_session") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Menyegarkan koneksi WhatsApp...");
    const config = await getWaGatewayConfig(env);
    if (!config.url) {
      await sendText(env, chatId, "URL gateway belum dikonfigurasi.");
      return;
    }
    try {
      const resp = await fetch(`${config.url.replace(/\/$/, "")}/restart`, {
        method: "POST",
        headers: { "x-gateway-secret": config.secret || "multimedia-wa-secret-2026" },
        signal: AbortSignal.timeout(10000)
      });
      const resJson = await resp.json().catch(() => ({}));
      if (resJson.ok) {
        await sendText(env, chatId,
          "🔁 *Koneksi WhatsApp Sedang Disegarkan!*\n\n" +
          "Socket WhatsApp di Termux sedang dibuka ulang secara bersih (tanpa logout / tanpa scan QR ulang).\n" +
          "Tunggu 5–10 detik lalu klik *🔄 Refresh Status*.",
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "🔄 Refresh Status", callback_data: "wa_refresh_status" }],
                [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
              ]
            }
          }
        );
      } else {
        await sendText(env, chatId, `⚠️ Gateway merespons: ${resJson.error || "Gagal merestart koneksi"}`);
      }
    } catch (e) {
      await sendText(env, chatId,
        `⚠️ Belum dapat menghubungi gateway: ${e.message}\n\n` +
        "Pastikan Termux di HP Anda sedang aktif (jalankan `bash ~/wa-gateway/start.sh`).",
        { parse_mode: "Markdown" }
      );
    }
    return;
  }

  // Diagnostik & Log Gateway WhatsApp (Admin Only)
  if (data === "wa_diag_check") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Mengambil diagnostik gateway...");
    const config = await getWaGatewayConfig(env);
    if (!config.url) {
      await sendText(env, chatId, "URL gateway belum dikonfigurasi.");
      return;
    }
    const baseUrl = config.url.replace(/\/+$/, "");
    const headers = { "x-gateway-secret": config.secret || "multimedia-wa-secret-2026" };
    try {
      const [diagRes, logsRes] = await Promise.all([
        fetch(`${baseUrl}/diag`, { headers, signal: AbortSignal.timeout(10000) }),
        fetch(`${baseUrl}/logs`, { headers, signal: AbortSignal.timeout(10000) }).catch(() => null)
      ]);
      if (!diagRes.ok) {
        const errBody = await diagRes.text().catch(() => "");
        await sendText(env, chatId, `⚠️ Gagal ambil /diag (HTTP ${diagRes.status}): ${errBody.slice(0, 300)}`);
        return;
      }
      const diag = await diagRes.json();
      const lines = [
        `🩺 DIAGNOSTIK GATEWAY WHATSAPP`,
        `PID: ${diag.pid || "-"} | Uptime: ${diag.uptime || 0} detik`,
        ``
      ];
      for (const s of (diag.sessions || [])) {
        lines.push(`• ${s.name || s.id}: ${s.connected ? "TERHUBUNG" : "TERPUTUS"} (${s.status})`);
        lines.push(`  HP: ${s.user?.phone || "-"} | Versi: ${s.waVersion || "-"} (${s.waVersionSource || "-"})`);
        lines.push(`  WS: ${s.wsReadyState ?? "-"} | Ping: ${s.lastPongAgoSec ?? "-"}d lalu | Inbound: ${s.lastInboundAgoSec ?? "-"}d lalu`);
        if (s.offlineSync || s.ackStats) {
          const os = s.offlineSync || {};
          const ak = s.ackStats || {};
          lines.push(`  Real-time: ${os.complete ? "AKTIF" : (os.draining ? `Menguras batch #${os.batchesSent || 1}` : "Siap")} | ACK: msg=${ak.msgAcked || 0} status=${ak.statusAcked || 0}`);
        }
        if (s.lastDisconnect) {
          lines.push(`  Putus terakhir: ${s.lastDisconnect.message || "-"} (kode ${s.lastDisconnect.statusCode || "-"})`);
        }
      }
      const evs = (diag.recentEvents || []).slice(-10);
      lines.push(``);
      lines.push(`📨 Event Terakhir (${evs.length}):`);
      if (evs.length === 0) {
        lines.push(`(Belum ada event pesan masuk sejak gateway restart)`);
      } else {
        for (const ev of evs) {
          const t = (ev.time || "").slice(11, 19);
          const extra = ev.err ? ` err=${ev.err}` : (ev.hasReply !== undefined ? ` reply=${ev.hasReply}` : (ev.text ? ` txt="${String(ev.text).slice(0, 30)}"` : (ev.messages ? ` msgs=${ev.messages.map(m => `${m.fromMe ? "me" : "in"}:${m.hasMessage ? (m.msgTypes?.[0] || "ok") : `stub${m.stubType}`}`).join(",")}` : "")));
          lines.push(`${t} [${ev.session || "def"}] ${ev.step}${extra}`);
        }
      }
      const workerTrace = await getWaMsgTrace(env);
      if (workerTrace.length > 0) {
        lines.push(``);
        lines.push(`🧠 Trace Worker WA (${workerTrace.slice(-5).length} terakhir):`);
        for (const tr of workerTrace.slice(-5)) {
          const t = (tr.at || "").slice(11, 19);
          lines.push(`${t} [${tr.from || "?"}] ${tr.step}${tr.err ? ` err=${tr.err}` : (tr.len ? ` len=${tr.len}` : "")}${tr.txt ? ` "${tr.txt}"` : ""}`);
        }
      }
      if (logsRes && logsRes.ok) {
        const rawLog = await logsRes.text().catch(() => "");
        const lastLogs = rawLog.trim().split("\n").slice(-8).map(l => l.slice(0, 140));
        if (lastLogs.length > 0) {
          lines.push(``);
          lines.push(`📜 Log Terakhir:`);
          lines.push(...lastLogs);
        }
      }
      await sendText(env, chatId, lines.join("\n").slice(0, 3800), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 Muat Ulang Diagnostik", callback_data: "wa_diag_check" }],
            [{ text: "🔁 Restart Koneksi WA", callback_data: "wa_restart_session" }, { text: "🛠️ Perbaiki Sesi", callback_data: "wa_repair_session" }],
            [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
          ]
        }
      });
    } catch (e) {
      await sendText(env, chatId,
        `⚠️ Gateway tidak dapat dijangkau (${e.message}).\n\nKemungkinan Termux atau Cloudflare Tunnel di HP sedang mati. Buka Termux lalu jalankan:\nbash ~/wa-gateway/start.sh`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔄 Coba Lagi", callback_data: "wa_diag_check" }],
              [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
            ]
          }
        }
      );
    }
    return;
  }

  // Aksi Admin: Cek & Ubah Sandi Dashboard
  if (data === "info_password") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const urls = await getAdminDashboardUrls(env);
    const isCustom = await hasCustomAdminPassword(env);
    await sendText(env, chatId,
      "🔐 *Kredensial Login Dashboard Web Admin*\n\n" +
      `🌐 *URL Dashboard:* ${urls.baseUrl}\n` +
      "👤 *Nama Pengguna:* `Multimediatama Ai Bot` (Otomatis terisi)\n" +
      `🔑 *Sandi Aktif:* \`${urls.pass}\`\n` +
      `📌 *Sumber Sandi:* ${isCustom ? "Kustom (Database D1)" : "Default (Cloudflare Secret/Fallback)"}\n\n` +
      "Perintah Pengaturan Sandi:\n" +
      "• /setpass <sandi_baru> : Ubah sandi dashboard langsung\n" +
      "• /resetpass : Reset sandi ke default Cloudflare",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🖥️ Buka Dashboard Web", url: urls.baseUrl }],
            [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
    return;
  }

  // Aksi Cepat: Reset Obrolan
  if (data === "action_reset") {
    await answerCallback(env, query.id, "Obrolan direset!");
    await env.DB.prepare("DELETE FROM messages WHERE telegram_id=?").bind(userId).run();
    await sendText(env, chatId, "✅ Konteks percakapan aktif telah berhasil direset. Anda dapat memulai obrolan baru kapan saja!", {
      reply_markup: {
        inline_keyboard: [[{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]]
      }
    });
    return;
  }

  // Aksi Cepat: Hapus Memori
  if (data === "action_forget") {
    await answerCallback(env, query.id, "Memori dihapus!");
    await env.DB.prepare("UPDATE users SET long_memory='' WHERE telegram_id=?").bind(userId).run();
    await sendText(env, chatId, "✅ Memori jangka panjang akun Anda telah dikosongkan.", {
      reply_markup: {
        inline_keyboard: [[{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]]
      }
    });
    return;
  }

  // Aksi Cepat: Cek Kuota
  if (data === "check_usage") {
    await answerCallback(env, query.id);
    await sendUserQuotaStatus(env, chatId, userId, admin);
    return;
  }

  // Aksi Admin: Ganti Key
  if (data === "edit_key") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_gemini_key')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_gemini_key'
    `).bind(`admin_state_${userId}`).run();

    const currentKey = await getActiveGeminiKey(env);
    const isCustom = await hasCustomGeminiKey(env);

    await sendText(env, chatId,
      `🔑 *Pengaturan API Key Gemini*\n\n` +
      `• Key aktif: \`${maskKey(currentKey)}\`\n` +
      `• Sumber: ${isCustom ? "Kustom (Database D1)" : "Default (Cloudflare Secret)"}\n\n` +
      "Silakan kirimkan API Key Gemini baru Anda pada chat ini.\n\n" +
      "🌐 *Dapatkan API Key Gratis di Google AI Studio:*\n" +
      "https://aistudio.google.com/\n\n" +
      "• Ketik /cancel untuk membatalkan.\n" +
      "• Ketik /resetkey untuk kembali ke default Cloudflare.",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🌐 Buka Google AI Studio", url: "https://aistudio.google.com/" }],
            [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
    return;
  }

  // Aksi Admin: Atur Kuota Pengguna (Menampilkan Daftar Pengguna)
  if (data === "edit_quota" || data.startsWith("menu_quotas_p")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    let page = 1;
    if (data.startsWith("menu_quotas_p")) {
      page = Math.max(1, parseInt(data.replace("menu_quotas_p", ""), 10) || 1);
    }
    await sendAdminUserQuotaMenu(env, chatId, page);
    return;
  }

  // Aksi Admin: Buka Menu Pengaturan Kuota untuk Pengguna Tertentu
  if (data.startsWith("q_user_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const targetId = data.replace("q_user_", "");
    await sendUserQuotaDetailMenu(env, chatId, targetId);
    return;
  }

  // Aksi Admin: Aksi Pengaturan Kuota Cepat (sq_)
  if (data.startsWith("sq_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }

    if (data.startsWith("sq_manual_")) {
      await answerCallback(env, query.id);
      const targetId = data.replace("sq_manual_", "");
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES(?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(`admin_state_${userId}`, `awaiting_user_quota_${targetId}`).run();

      const targetUser = await env.DB.prepare("SELECT first_name, username FROM users WHERE telegram_id=?").bind(targetId).first();
      const displayName = targetUser
        ? `${targetUser.first_name || ""}${targetUser.username ? ` (@${targetUser.username})` : ""}`.trim()
        : `ID ${targetId}`;

      await sendText(env, chatId,
        `✏️ *Masukkan Kuota Khusus Pengguna*\n\n` +
        `• Pengguna: *${escapeHtml(displayName)}* (\`${targetId}\`)\n\n` +
        `Silakan ketikkan angka kuota baru yang Anda inginkan (contoh: 75, 150, 1000) atau ketik 'unlimited'.\n\n` +
        `• Ketik /cancel untuk membatalkan.`
      );
      return;
    }

    if (data.startsWith("sq_resetusage_")) {
      const targetId = data.replace("sq_resetusage_", "");
      const targetTz = await getUserTimezone(env, targetId);
      await env.DB.prepare("DELETE FROM usage_daily WHERE telegram_id=? AND usage_date=?").bind(targetId, today(targetTz)).run();
      await answerCallback(env, query.id, "Pemakaian pesan hari ini berhasil direset ke 0!", true);
      await sendUserQuotaDetailMenu(env, chatId, targetId);
      return;
    }

    if (data.startsWith("sq_del_")) {
      await answerCallback(env, query.id);
      const targetId = data.replace("sq_del_", "");
      if (isAdmin(env, targetId) || (await isUserAdmin(env, targetId))) {
        await answerCallback(env, query.id, "Akun Administrator tidak dapat dihapus!", true);
        return;
      }
      const targetUser = await env.DB.prepare("SELECT telegram_id, username, first_name FROM users WHERE telegram_id=?").bind(targetId).first();
      const displayName = targetUser
        ? `${targetUser.first_name || ""}${targetUser.username ? ` (@${targetUser.username})` : ""}`.trim()
        : `ID ${targetId}`;

      const confirmText =
        `⚠️ *Konfirmasi Hapus Pengguna*\n\n` +
        `Apakah Anda yakin ingin menghapus pengguna ini secara permanen dari database?\n\n` +
        `• 👤 *Nama Pengguna:* *${escapeHtml(displayName)}*\n` +
        `• 🆔 *ID Telegram:* \`${targetId}\`\n\n` +
        `⚠️ *Peringatan:* Semua riwayat pesan, kuota khusus, dan statistik pemakaian pengguna ini akan dihapus secara permanen. Tindakan ini tidak dapat dibatalkan!`;

      await sendText(env, chatId, confirmText, {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🗑️ Ya, Hapus Pengguna Ini", callback_data: `sq_confirmdel_${targetId}` }
            ],
            [
              { text: "❌ Batalkan", callback_data: `q_user_${targetId}` }
            ]
          ]
        }
      });
      return;
    }

    if (data.startsWith("sq_confirmdel_")) {
      const targetId = data.replace("sq_confirmdel_", "");
      if (isAdmin(env, targetId) || (await isUserAdmin(env, targetId))) {
        await answerCallback(env, query.id, "Akun Administrator tidak dapat dihapus!", true);
        return;
      }
      const res = await deleteUserRecord(env, targetId);
      if (res.ok) {
        await answerCallback(env, query.id, "Pengguna berhasil dihapus!", true);
        await sendText(env, chatId,
          `✅ *Pengguna Berhasil Dihapus!*\n\n` +
          `Pengguna dengan ID \`${targetId}\` beserta seluruh data riwayat dan pengaturannya telah dihapus dari database.`,
          {
            reply_markup: {
              inline_keyboard: [
                [{ text: "🔙 Kembali ke Daftar Pengguna", callback_data: "edit_quota" }],
                [{ text: "👑 Panel Admin", callback_data: "menu_admin" }]
              ]
            }
          }
        );
      } else {
        await answerCallback(env, query.id, "Gagal: " + (res.error || "Terjadi kesalahan"), true);
      }
      return;
    }

    const rest = data.replace("sq_", "");
    const lastUnderscore = rest.lastIndexOf("_");
    if (lastUnderscore !== -1) {
      const targetId = rest.slice(0, lastUnderscore);
      const rawVal = rest.slice(lastUnderscore + 1);
      const res = await setUserCustomLimit(env, targetId, rawVal);
      if (res.ok) {
        const alertMsg = res.reset
          ? "Pengguna kini mengikuti kuota umum default."
          : (res.limit === "unlimited" ? "👑 Kuota diatur ke Unlimited!" : `✅ Kuota diatur ke ${res.limit} pesan/hari!`);
        await answerCallback(env, query.id, alertMsg, true);
        await sendUserQuotaDetailMenu(env, chatId, targetId);
        return;
      }
    }
  }

  // Aksi Admin: Atur Kuota Umum (Semua User)
  if (data === "edit_global_quota") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_daily_limit')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_daily_limit'
    `).bind(`admin_state_${userId}`).run();

    const currentLimit = await getDailyLimit(env);
    const isCustom = await hasCustomDailyLimit(env);

    await sendText(env, chatId,
      `🌐 *Pengaturan Kuota Umum (Semua Pengguna)*\n\n` +
      `• Kuota saat ini: ${currentLimit} pesan/hari\n` +
      `• Sumber: ${isCustom ? "Kustom (Database D1)" : "Default (Cloudflare)"}\n\n` +
      "Silakan kirimkan jumlah kuota harian umum baru (contoh: 50 atau 100).\n\n" +
      "• Ketik /cancel untuk membatalkan.\n" +
      "• Ketik /resetkuota untuk kembali ke default Cloudflare."
    );
    return;
  }

  // Aksi Admin: Atur Website Utama
  if (data === "edit_web_main") {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_website_main')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_website_main'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "✏️ *Pengaturan Website Utama*\n\n" +
      "Silakan kirimkan alamat URL baru untuk **Website Utama** (contoh: `https://toko-anda.com`).\n\n" +
      "• Ketik /cancel untuk membatalkan.\n" +
      "• Atau gunakan perintah: `/setweb main <URL>`"
    );
    return;
  }

  // Aksi Admin: Atur Website Katalog
  if (data === "edit_web_catalog") {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_website_catalog')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_website_catalog'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "✏️ *Pengaturan Website Katalog*\n\n" +
      "Silakan kirimkan alamat URL baru untuk **Website Katalog** (contoh: `https://katalog.toko-anda.com`).\n\n" +
      "• Ketik /cancel untuk membatalkan.\n" +
      "• Atau gunakan perintah: `/setweb katalog <URL>`"
    );
    return;
  }

  // Callback dinonaktifkan: Kelola Akses Website AI
  if (data === "menu_managed_web" || data.startsWith("mweb_")) {
    await answerCallback(env, query.id, "Fitur ini telah dinonaktifkan.", true);
    return;
  }

  // Menu Khusus Admin: Kelola Daftar Website
  if (data === "admin_manage_websites") {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Akses Ditolak: Fitur ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminWebsitesMenu(env, chatId);
    return;
  }

  // Aksi Admin: Tambah Website Lain
  if (data === "add_website") {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_add_website')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_add_website'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "➕ *Tambah Website Lain*\n\n" +
      "Silakan kirimkan nama dan alamat URL website baru yang ingin ditambahkan ke daftar.\n\n" +
      "📌 *Format input:*\n" +
      "`<Nama Website> | <URL>`\n\n" +
      "Contoh:\n" +
      "`Toko Shopee | https://shopee.co.id/toko-anda`\n" +
      "`Blog Resmi | https://blog.multimediatama.com`\n\n" +
      "• Ketik /cancel untuk membatalkan.\n" +
      "• Atau gunakan perintah langsung:\n" +
      "`/tambahweb <Nama> | <URL>`",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔙 Batal & Kembali", callback_data: "admin_manage_websites" }]
          ]
        }
      }
    );
    return;
  }

  // Aksi Admin: Kelola / Hapus Website Lain
  if (data === "manage_other_websites") {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const { others } = await getWebsites(env);
    if (!others || others.length === 0) {
      await sendText(env, chatId, "Belum ada website lain yang tersimpan.");
      await sendAdminWebsitesMenu(env, chatId);
      return;
    }
    const keyboard = others.map(w => [
      { text: `❌ Hapus: ${w.name}`, callback_data: `delweb_${w.id}` }
    ]);
    keyboard.push([{ text: "🔙 Kembali", callback_data: "admin_manage_websites" }]);

    await sendText(env, chatId,
      "🗑️ *Pilih Website yang Ingin Dihapus*\n\n" +
      "Klik tombol website di bawah ini untuk menghapusnya dari daftar:",
      { reply_markup: { inline_keyboard: keyboard } }
    );
    return;
  }

  // Aksi Admin: Hapus Website Berdasarkan ID
  if (data.startsWith("delweb_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    const webId = data.slice(7);
    const result = await deleteOtherWebsite(env, webId);
    await answerCallback(env, query.id, result.removed > 0 ? "Website berhasil dihapus!" : "Website tidak ditemukan.");
    await sendAdminWebsitesMenu(env, chatId);
    return;
  }

  // Aksi Admin: Reset Website
  if (data === "reset_websites") {
    if (!admin) {
      await answerCallback(env, query.id, "Perintah ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Semua website dikosongkan.");
    await env.DB.prepare("DELETE FROM settings WHERE key IN ('website_main', 'website_catalog', 'website_others')").run();
    await sendText(env, chatId, "✅ Semua daftar website berhasil dikosongkan.");
    await sendAdminWebsitesMenu(env, chatId);
    return;
  }

  // --- SUBMENU & AKSI PRODUK DIGITAL & PENGIRIMAN OTOMATIS ---
  if (data === "menu_digital_products" || data === "dp_refresh") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminDigitalProductsMenu(env, chatId);
    return;
  }

  if (data === "dp_upload_prompt" || data === "dp_add_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_dp_upload') ON CONFLICT(key) DO UPDATE SET value='awaiting_dp_upload'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      `📤 *Unggah Berkas Produk Langsung ke Bot*\n\n` +
      `Silakan kirimkan/lampirkan file dokumen produk Anda (ZIP, RAR, PDF, APK, gambar, dll) ke chat ini.\n\n` +
      `💡 *Format Caption yang Disarankan:*\n` +
      `\`PROSNAP | PROSNAP SMART STUDIO | [Petunjuk jika ada]\`\n\n` +
      `_Atau cukup kirim berkasnya secara langsung, bot akan otomatis mencatat nama produk berdasarkan nama file Anda!_\n\n` +
      `Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  if (data === "dp_list_all") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await ensureDigitalProductsTable(env);
    const rows = await env.DB.prepare("SELECT * FROM digital_products ORDER BY created_at DESC").all();
    const list = rows?.results || [];
    if (list.length === 0) {
      await sendText(env, chatId, "Belum ada produk digital yang terdaftar.", {
        reply_markup: {
          inline_keyboard: [[{ text: "🔙 Kembali ke Menu Produk Digital", callback_data: "menu_digital_products" }]]
        }
      });
      return;
    }

    let msg = `📋 *Daftar Lengkap Produk Digital (${list.length} item):*\n\n`;
    list.forEach((p, idx) => {
      msg += `*${idx + 1}. ${p.product_name}*\n` +
             `• Kode: \`${p.product_code}\`\n` +
             `• URL File: ${p.file_url || "-"}\n` +
             `• Kirim Otomatis: ${p.direct_send ? "✅ Ya" : "❌ Link Saja"}\n` +
             (p.message_template ? `• Petunjuk: _${p.message_template}_\n` : "") +
             `• Hapus: \`/hapusproduk ${p.product_code}\`\n\n`;
    });

    await sendText(env, chatId, msg, {
      reply_markup: {
        inline_keyboard: [
          [{ text: "🔄 Refresh", callback_data: "dp_list_all" }],
          [{ text: "🔙 Kembali ke Menu Produk Digital", callback_data: "menu_digital_products" }]
        ]
      }
    });
    return;
  }

  if (data === "dp_test_send_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendText(env, chatId,
      `📤 *Uji Coba Kirim Berkas Produk ke WhatsApp*\n\n` +
      `Gunakan perintah:\n` +
      `\`/kirimproduk <NOMOR_WA> <KODE_PRODUK>\`\n\n` +
      `*Contoh:*\n` +
      `\`/kirimproduk 08123456789 PROSNAP\`\n\n` +
      `Bot akan langsung mengirimkan berkas dokumen fisik produk langsung ke nomor WhatsApp tersebut tanpa tautan/link download.`
    );
    return;
  }

  if (data === "dp_delete_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendText(env, chatId,
      `🗑️ *Hapus Produk Digital*\n\n` +
      `Gunakan perintah:\n` +
      `\`/hapusproduk <KODE_PRODUK>\`\n\n` +
      `*Contoh:*\n` +
      `\`/hapusproduk PROSNAP\``
    );
    return;
  }

  // --- SUBMENU & AKSI PENGATURAN REKENING DANA & AI VERIFIKASI ---
  if (data === "menu_admin_dana") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminDanaMenu(env, chatId);
    return;
  }

  if (data === "dana_set_num") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_dana_num') ON CONFLICT(key) DO UPDATE SET value='awaiting_dana_num'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "📱 *Ubah Nomor Akun DANA*\n\n" +
      "Silakan kirimkan nomor HP akun DANA Anda sekarang (contoh: `085318766057`).\n\n" +
      "Ketik /cancel untuk membatalkan."
    );
    return;
  }

  if (data === "dana_set_name") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_dana_name') ON CONFLICT(key) DO UPDATE SET value='awaiting_dana_name'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "👤 *Ubah Nama Penerima Akun DANA*\n\n" +
      "Silakan kirimkan nama penerima akun DANA Anda sekarang (contoh: `Muhdir Abdillah`).\n\n" +
      "Ketik /cancel untuk membatalkan."
    );
    return;
  }

  if (data === "dana_toggle_ai") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const cur = await getDanaConfig(env);
    await setDanaConfig(env, null, null, !cur.enabled);
    await answerCallback(env, query.id, `Verifikasi AI ${!cur.enabled ? "Diaktifkan" : "Dinonaktifkan"}`);
    await sendAdminDanaMenu(env, chatId);
    return;
  }

  if (data === "dana_list_verif") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    let list = [];
    try {
      const rows = await env.DB.prepare("SELECT * FROM receipt_verifications ORDER BY created_at DESC LIMIT 5").all();
      list = rows?.results || [];
    } catch {}

    if (list.length === 0) {
      await sendText(env, chatId, "📋 Belum ada riwayat verifikasi struk DANA yang tercatat.", {
        reply_markup: {
          inline_keyboard: [[{ text: "🔙 Kembali ke Menu DANA", callback_data: "menu_admin_dana" }]]
        }
      });
      return;
    }

    const itemsText = list.map((item, idx) => {
      const date = item.created_at ? item.created_at.slice(0, 16) : "-";
      return `${idx + 1}. 🟢 *\`${item.reference_id || "-"}\`*\n   • Nominal: *Rp ${Number(item.amount).toLocaleString("id-ID")}*\n   • User: \`${item.user_id}\` (${item.platform})\n   • Invoice: \`${item.invoice_number}\`\n   • Waktu: ${date}`;
    }).join("\n\n");

    await sendText(env, chatId,
      `📋 *5 Verifikasi Bukti Bayar DANA Terakhir:*\n\n${itemsText}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 Refresh", callback_data: "dana_list_verif" }],
            [{ text: "🔙 Kembali ke Menu DANA", callback_data: "menu_admin_dana" }]
          ]
        }
      }
    );
    return;
  }

  // --- SUBMENU & AKSI MONITOR & PENGATURAN MODEM WI-FI (UNIVERSAL SEMUA MEREK) ---
  if (data === "menu_admin_modem") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminModemMenu(env, chatId);
    return;
  }

  if (data === "modem_settings_menu") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminModemSettingsMenu(env, chatId);
    return;
  }

  if (data === "modem_pick_brand") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminModemBrandMenu(env, chatId);
    return;
  }

  if (data.startsWith("modem_brand_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const chosen = data.slice("modem_brand_".length);
    if (ALLOWED_MODEM_BRANDS.has(chosen)) {
      await setModemConfig(env, { brand: chosen });
      await answerCallback(env, query.id, `Merek diatur: ${MODEM_BRAND_LABELS[chosen] || chosen}`);
    } else {
      await answerCallback(env, query.id, "Merek tidak dikenal", true);
    }
    await sendAdminModemSettingsMenu(env, chatId);
    return;
  }

  if (data === "modem_toggle_proto") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const cur = await getModemConfig(env);
    const nextProto = cur.protocol === "https" ? "http" : "https";
    await setModemConfig(env, { protocol: nextProto });
    await answerCallback(env, query.id, `Protokol diubah ke ${nextProto.toUpperCase()}`);
    await sendAdminModemSettingsMenu(env, chatId);
    return;
  }

  if (data === "modem_set_host") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_modem_host') ON CONFLICT(key) DO UPDATE SET value='awaiting_modem_host'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "🌐 *Ubah Alamat IP Modem Lokal*\n\n" +
      "Kirim alamat IP LAN modem Anda sekarang (contoh: `192.168.1.1`, `192.168.0.1`, `192.168.8.1`, atau `10.0.0.1`).\n\n" +
      "Ketik /cancel untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data === "modem_set_user") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_modem_user') ON CONFLICT(key) DO UPDATE SET value='awaiting_modem_user'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "👤 *Ubah Username Login Modem*\n\n" +
      "Kirim username login modem Anda (contoh untuk ZTE F670L: `admin` atau `user`).\n\n" +
      "Ketik /cancel untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data === "modem_set_pass") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_modem_pass') ON CONFLICT(key) DO UPDATE SET value='awaiting_modem_pass'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "🔑 *Ubah Password Login Modem*\n\n" +
      "Kirim password login modem Anda sekarang. Password akan disimpan aman di database D1 dan pesan sandi Anda akan otomatis dihapus dari chat jika diizinkan.\n\n" +
      "Ketik /cancel untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data === "modem_set_port") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_modem_port') ON CONFLICT(key) DO UPDATE SET value='awaiting_modem_port'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "🔢 *Ubah Port Modem (Opsional)*\n\n" +
      "Kirim nomor port kustom modem Anda (contoh: `8080` atau `8443`), atau ketik `default` untuk memakai port bawaan (80/443).\n\n" +
      "Ketik /cancel untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data === "modem_auto_probe" || data === "modem_auto_probe_save") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const shouldSave = data === "modem_auto_probe_save";
    await answerCallback(env, query.id, "Mendeteksi modem di Wi-Fi lokal...");
    await sendText(env, chatId, "🔍 Mendeteksi IP gateway lokal & merek modem melalui HP Termux...");
    const res = await callGatewayModem(env, "/modem/probe", { host: "", brand: "auto", protocol: "http", port: "" }, 22000);
    if (res?.ok) {
      if (shouldSave) {
        await setModemConfig(env, {
          host: res.host || "",
          protocol: res.activeProtocol === "https" ? "https" : "http",
          port: res.activePort || "",
          brand: ALLOWED_MODEM_BRANDS.has(res.detectedBrand) ? res.detectedBrand : "auto"
        });
      }
      await sendText(env, chatId,
        `✅ *Modem Wi-Fi Terdeteksi!*\n\n` +
        `• Alamat: \`${res.baseUrl || res.host}\`\n` +
        `• Merek Terdeteksi: *${MODEM_BRAND_LABELS[res.detectedBrand] || res.detectedBrand || "Universal"}*\n` +
        `• Model: *${res.modelGuess || "-"}*\n` +
        (shouldSave ? `\n💾 _IP, protokol, & merek modem sudah otomatis disimpan ke pengaturan!_` : `\n_Klik tombol di bawah jika ingin langsung menyimpan IP & mengatur login._`),
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              ...(shouldSave ? [] : [[{ text: "💾 Simpan IP & Merek Ini", callback_data: "modem_auto_probe_save" }]]),
              [{ text: "⚙️ Pengaturan Login Modem", callback_data: "modem_settings_menu" }],
              [{ text: "📊 Pantau & Diagnosa Live", callback_data: "modem_live_status" }],
              [{ text: "🔙 Kembali ke Menu Modem", callback_data: "menu_admin_modem" }]
            ]
          }
        }
      );
    } else {
      await sendText(env, chatId,
        `⚠️ *Gagal Mendeteksi Modem*\n\n${res?.error || "Pastikan HP Termux sedang tersambung ke Wi-Fi modem."}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔄 Coba Deteksi Lagi", callback_data: data }],
              [{ text: "💻 Scan Wi-Fi via Laptop (Tanpa Termux)", callback_data: "menu_admin_laptop" }],
              [{ text: "⚙️ Atur IP Manual", callback_data: "modem_settings_menu" }],
              [{ text: "🔙 Kembali ke Menu Modem", callback_data: "menu_admin_modem" }]
            ]
          }
        }
      );
    }
    return;
  }

  if (data === "modem_try_http") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await setModemConfig(env, { protocol: "http", port: "" });
    await answerCallback(env, query.id, "Protokol diubah ke HTTP, menguji ulang...");
    const cfg = await getModemConfig(env);
    await sendText(env, chatId, `🔌 Protokol diubah ke *HTTP* (\`http://${cfg.host}\`). Menguji login sekarang...`, { parse_mode: "Markdown" });
    const res = await callGatewayModem(env, "/modem/probe", cfg, 22000);
    if (res?.ok) {
      await sendText(env, chatId,
        `${res.loginOk ? "✅ *Login Modem BERHASIL!*" : "🟡 *Modem Terjangkau via HTTP, Cek Login*"}\n\n` +
        `• Alamat: \`${res.baseUrl || cfg.host}\`\n` +
        `• Merek / Adapter: *${MODEM_BRAND_LABELS[res.activeBrand] || res.activeBrand || "-"}*\n` +
        `• Model: *${res.modelGuess || "-"}*\n` +
        `• Keterangan: ${res.loginMessage || "-"}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "📊 Pantau & Diagnosa Live", callback_data: "modem_live_status" }],
              [{ text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" }],
              [{ text: "🔙 Menu Modem", callback_data: "menu_admin_modem" }]
            ]
          }
        }
      );
    } else {
      await sendText(env, chatId,
        `⚠️ *Tes Login HTTP Belum Berhasil*\n\n${res?.error || "Modem belum dapat dijangkau."}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              ...(res?.suggestedGateway ? [[{ text: `✅ Pakai Gateway ${res.suggestedGateway}`, callback_data: `modem_use_gw_${res.suggestedGateway}` }]] : []),
              [{ text: "🔍 Auto-Deteksi IP Modem", callback_data: "modem_auto_probe_save" }],
              [{ text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" }],
              [{ text: "🔙 Menu Modem", callback_data: "menu_admin_modem" }]
            ]
          }
        }
      );
    }
    return;
  }

  if (data.startsWith("modem_use_gw_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const gwIp = data.slice("modem_use_gw_".length).trim();
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(gwIp)) {
      await answerCallback(env, query.id, "IP gateway tidak valid", true);
      return;
    }
    await setModemConfig(env, { host: gwIp, protocol: "http", port: "" });
    await answerCallback(env, query.id, `IP diubah ke ${gwIp}`);
    await sendText(env, chatId,
      `✅ *IP Modem Berhasil Diubah ke Gateway Aktif:* \`${gwIp}\` (HTTP)\n\nTekan *🧪 Tes Login Modem* untuk menguji login sekarang.`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "🧪 Tes Login Modem Sekarang", callback_data: "modem_test_login" }],
            [{ text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" }]
          ]
        }
      }
    );
    return;
  }

  if (data === "modem_test_login") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Menguji login ke modem...");
    const cfg = await getModemConfig(env);
    if (!cfg.host) {
      await sendText(env, chatId, "⚠️ Alamat IP modem belum diisi. Atur IP terlebih dahulu (misal `192.168.1.1`).", {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🌐 Ubah IP Modem", callback_data: "modem_set_host" }], [{ text: "🔙 Pengaturan Modem", callback_data: "modem_settings_menu" }]] }
      });
      return;
    }
    await sendText(env, chatId, `🧪 Menguji koneksi & login ke \`${cfg.protocol}://${cfg.host}${cfg.port ? `:${cfg.port}` : ""}\` lewat HP Termux...`, { parse_mode: "Markdown" });
    const res = await callGatewayModem(env, "/modem/probe", cfg, 22000);
    if (res?.ok) {
      const autoPatch = {};
      if (res.activeProtocol && res.activeProtocol !== cfg.protocol) autoPatch.protocol = res.activeProtocol;
      if (res.activePort !== undefined && String(res.activePort || "") !== String(cfg.port || "")) autoPatch.port = String(res.activePort || "");
      if (cfg.brand === "auto" && ALLOWED_MODEM_BRANDS.has(res.detectedBrand)) autoPatch.brand = res.detectedBrand;
      if (Object.keys(autoPatch).length > 0) {
        await setModemConfig(env, autoPatch).catch(() => {});
      }
      await sendText(env, chatId,
        `${res.loginOk ? "✅ *Login Modem BERHASIL!*" : "🟡 *Modem Terjangkau, Login Belum Terverifikasi*"}\n\n` +
        `• Alamat: \`${res.baseUrl || cfg.host}\`\n` +
        `• Merek / Adapter: *${MODEM_BRAND_LABELS[res.activeBrand] || res.activeBrand || "-"}*\n` +
        `• Model: *${res.modelGuess || "-"}*\n` +
        `• Keterangan: ${res.loginMessage || "-"}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "📊 Pantau & Diagnosa Live", callback_data: "modem_live_status" }],
              [{ text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" }],
              [{ text: "🔙 Menu Modem", callback_data: "menu_admin_modem" }]
            ]
          }
        }
      );
    } else {
      const failKb = [];
      if (res?.suggestedGateway && res.suggestedGateway !== cfg.host) {
        failKb.push([{ text: `✅ Pakai Gateway ${res.suggestedGateway}`, callback_data: `modem_use_gw_${res.suggestedGateway}` }]);
      }
      if (cfg.protocol === "https") {
        failKb.push([{ text: "🔌 Coba via HTTP (Port 80)", callback_data: "modem_try_http" }]);
      }
      failKb.push([{ text: "🔍 Auto-Deteksi IP Modem", callback_data: "modem_auto_probe_save" }]);
      failKb.push([{ text: "🔄 Coba Tes Lagi", callback_data: "modem_test_login" }]);
      failKb.push([
        { text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" },
        { text: "🔙 Menu Modem", callback_data: "menu_admin_modem" }
      ]);
      await sendText(env, chatId,
        `⚠️ *Tes Login Belum Berhasil*\n\n${res?.error || "Pastikan HP Termux terhubung ke Wi-Fi modem & kredensial sudah benar."}`,
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: failKb }
        }
      );
    }
    return;
  }

  if (data === "modem_live_status") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Memantau status modem...");
    await sendText(env, chatId, "⏳ Memantau status modem, redaman optik, perangkat aktif, & benchmark DNS/kecepatan...");
    const cfg = await getModemConfig(env);
    const lastSnapshot = await getModemLastSnapshot(env);
    const res = await callGatewayModem(env, "/modem/status", cfg, 25000);
    const navKb = {
      inline_keyboard: [
        [
          { text: "🔄 Refresh Live", callback_data: "modem_live_status" },
          { text: "📶 Optimasi Channel", callback_data: "modem_channel_menu" }
        ],
        [
          { text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" },
          { text: "🔄 Reboot Modem", callback_data: "modem_reboot_confirm" }
        ],
        [
          { text: "🔙 Menu Modem", callback_data: "menu_admin_modem" },
          { text: "👑 Panel Admin", callback_data: "menu_admin" }
        ]
      ]
    };
    if (res?.ok) {
      await saveModemLastSnapshot(env, res);
      await sendText(env, chatId, formatModemTelegramReport(res, false), { parse_mode: "Markdown", reply_markup: navKb });
    } else if (lastSnapshot) {
      await sendText(env, chatId,
        `⚠️ ${res?.error || "HP Termux sedang di luar Wi-Fi modem."}\n\n${formatModemTelegramReport(lastSnapshot, true)}`,
        { parse_mode: "Markdown", reply_markup: navKb }
      );
    } else {
      await sendText(env, chatId,
        `⚠️ ${res?.error || "Modem tidak dapat dijangkau saat ini."}\n\nPastikan IP & login modem sudah diatur dan HP Termux sedang terhubung ke Wi-Fi modem.`,
        { parse_mode: "Markdown", reply_markup: navKb }
      );
    }
    return;
  }

  if (data === "modem_dns_bench") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Menjalankan benchmark DNS & kecepatan...");
    await sendText(env, chatId, "⚡ Mengukur ping Wi-Fi ke modem, ping internet, benchmark DNS (Cloudflare/Google/Quad9), & estimasi kecepatan...");
    const cfg = await getModemConfig(env);
    const res = await callGatewayModem(env, "/modem/action", { ...cfg, action: "dns_benchmark" }, 22000);
    if (res?.ok && res.network) {
      const net = res.network;
      const dnsLines = Array.isArray(net.dnsBenchmark)
        ? net.dnsBenchmark.map(d => `• ${d.name} (\`${d.ip}\`): *${d.ok ? `${d.avgMs} ms` : "Timeout"}*`).join("\n")
        : "-";
      await sendText(env, chatId,
        `⚡ *Hasil Benchmark Koneksi & DNS*\n\n` +
        `• Ping Wi-Fi → Modem: *${net.lanPing?.ok ? `${net.lanPing.avgMs} ms (jitter ${net.lanPing.jitterMs} ms)` : "Tidak terjangkau"}*\n` +
        `• Ping Internet: *${net.internetPing?.ok ? `${net.internetPing.avgMs} ms (loss ${net.internetPing.lossPct}%)` : "Timeout"}*\n` +
        `• Estimasi Speed: *${typeof net.downloadMbps === "number" ? `${net.downloadMbps} Mbps` : "-"}*\n` +
        `• 🏆 DNS Tercepat: \`${net.fastestDns || "-"}\`\n\n` +
        `*Detail DNS:*\n${dnsLines}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔄 Uji Lagi", callback_data: "modem_dns_bench" }, { text: "📊 Diagnosa Penuh", callback_data: "modem_live_status" }],
              [{ text: "🔙 Kembali ke Menu Modem", callback_data: "menu_admin_modem" }]
            ]
          }
        }
      );
    } else {
      await sendText(env, chatId, `⚠️ Gagal menjalankan benchmark: ${res?.error || "Gateway tidak merespons."}`, {
        reply_markup: { inline_keyboard: [[{ text: "🔙 Kembali ke Menu Modem", callback_data: "menu_admin_modem" }]] }
      });
    }
    return;
  }

  if (data === "modem_channel_menu") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminModemChannelMenu(env, chatId);
    return;
  }

  if (data.startsWith("modem_ch_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const parts = data.slice("modem_ch_".length).split("_");
    const band = parts[0] || "2.4g";
    const channel = parts[1] || "Auto";
    await answerCallback(env, query.id, `Menerapkan Channel ${channel} (${band})...`);
    const cfg = await getModemConfig(env);
    if (!cfg.host) {
      await sendText(env, chatId, "⚠️ Atur IP & akun login modem terlebih dahulu di Pengaturan Modem.", {
        reply_markup: { inline_keyboard: [[{ text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" }]] }
      });
      return;
    }
    await sendText(env, chatId, `📶 Mengirim perintah ubah Channel Wi-Fi *${band === "5g" ? "5 GHz" : "2.4 GHz"}* ke *Channel ${channel}*...`, { parse_mode: "Markdown" });
    const res = await callGatewayModem(env, "/modem/action", { ...cfg, action: "set_channel", band, channel }, 22000);
    await sendText(env, chatId,
      res?.ok
        ? `✅ ${res.message || `Channel Wi-Fi ${band} berhasil diubah ke ${channel}!`}`
        : `⚠️ ${res?.message || res?.error || "Gagal mengubah channel Wi-Fi."}`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "📶 Menu Channel Wi-Fi", callback_data: "modem_channel_menu" }, { text: "🔙 Menu Modem", callback_data: "menu_admin_modem" }]
          ]
        }
      }
    );
    return;
  }

  if (data === "modem_reboot_confirm") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendText(env, chatId,
      "⚠️ *Konfirmasi Reboot Modem Wi-Fi*\n\n" +
      "Yakin ingin me-restart modem sekarang? Koneksi Wi-Fi di lokasi akan terputus sekitar *1–2 menit* hingga modem kembali online.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✅ Ya, Reboot Sekarang", callback_data: "modem_reboot_exec" },
              { text: "❌ Batal", callback_data: "menu_admin_modem" }
            ]
          ]
        }
      }
    );
    return;
  }

  if (data === "modem_reboot_exec") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Mengirim perintah reboot...");
    const cfg = await getModemConfig(env);
    if (!cfg.host) {
      await sendText(env, chatId, "⚠️ Alamat IP modem belum diatur. Silakan atur di Pengaturan Modem.", {
        reply_markup: { inline_keyboard: [[{ text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" }]] }
      });
      return;
    }
    await sendText(env, chatId, "🔄 Mengirim perintah reboot ke modem Wi-Fi melalui HP Termux...");
    const res = await callGatewayModem(env, "/modem/action", { ...cfg, action: "reboot" }, 22000);
    await sendText(env, chatId,
      res?.ok
        ? `✅ ${res.message || "Perintah reboot berhasil dikirim! Tunggu 1–2 menit hingga Wi-Fi kembali menyala."}`
        : `⚠️ Gagal me-reboot modem: ${res?.message || res?.error || "Modem tidak terjangkau."}`,
      {
        reply_markup: {
          inline_keyboard: [[{ text: "🔙 Kembali ke Menu Modem", callback_data: "menu_admin_modem" }]]
        }
      }
    );
    return;
  }

  if (data === "modem_reset_confirm") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendText(env, chatId,
      "🗑️ *Konfirmasi Reset Pengaturan Modem*\n\n" +
      "Apakah Anda yakin ingin menghapus IP, username, password login modem, dan snapshot terakhir dari database?",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🗑️ Ya, Hapus Semua", callback_data: "modem_reset_exec" },
              { text: "❌ Batal", callback_data: "modem_settings_menu" }
            ]
          ]
        }
      }
    );
    return;
  }

  if (data === "modem_reset_exec") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await env.DB.prepare("DELETE FROM settings WHERE key IN ('modem_wifi_config', 'modem_wifi_last_snapshot')").run();
    await answerCallback(env, query.id, "Pengaturan modem direset");
    await sendText(env, chatId, "✅ Seluruh pengaturan login modem & snapshot terakhir telah dihapus.");
    await sendAdminModemSettingsMenu(env, chatId);
    return;
  }

  // --- SUBMENU & AKSI AI RADAR & FILTER CERDAS WHATSAPP -> TELEGRAM ---
  if (data === "menu_wa_radar") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminWaRadarMenu(env, chatId);
    return;
  }

  if (data === "radar_settings_menu") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminWaRadarSettingsMenu(env, chatId);
    return;
  }

  if (data === "radar_toggle_enabled") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const cur = await getWaRadarConfig(env);
    const next = await setWaRadarConfig(env, { enabled: !cur.enabled });
    await answerCallback(env, query.id, `AI Radar WA ${next.enabled ? "Diaktifkan" : "Dimatikan"}`);
    await sendAdminWaRadarMenu(env, chatId);
    return;
  }

  if (data === "radar_cycle_urgency") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const cur = await getWaRadarConfig(env);
    const order = ["important", "critical", "info"];
    const nextUrg = order[(order.indexOf(cur.minUrgency) + 1) % order.length];
    await setWaRadarConfig(env, { minUrgency: nextUrg });
    const labelMap = { critical: "Hanya Mendesak", important: "Penting & Mendesak", info: "Semua Info" };
    await answerCallback(env, query.id, `Sensitivitas: ${labelMap[nextUrg]}`);
    await sendAdminWaRadarMenu(env, chatId);
    return;
  }

  if (data === "radar_cycle_notify_mode") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const cur = await getWaRadarConfig(env);
    const order = ["loud", "alarm", "normal"];
    const nextMode = order[(order.indexOf(cur.notifyMode) + 1) % order.length];
    await setWaRadarConfig(env, { notifyMode: nextMode });
    const labelMap = {
      loud: "🔔 Bunyi + Pin Kritis",
      alarm: "🚨 Alarm Kuat (2x Ping + Pin)",
      normal: "🔔 Bunyi Standar"
    };
    await answerCallback(env, query.id, `Mode Notifikasi: ${labelMap[nextMode]}`);
    await sendAdminWaRadarMenu(env, chatId);
    return;
  }

  if (data === "radar_test_notify") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Mengirim tes notifikasi bunyi...");
    await sendRadarTestNotification(env, chatId);
    return;
  }

  if (data === "radar_diag_check") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Memuat diagnostik AI Radar...");
    const cfg = await getWaRadarConfig(env);
    const traces = await getWaRadarDiag(env);
    const gw = await getWaGatewayStatus(env);
    const adminEnv = (env.ADMIN_TELEGRAM_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
    const lastAdminRow = await env.DB.prepare("SELECT value FROM settings WHERE key='last_admin_chat_id'").first().catch(() => null);
    const targets = [...new Set([...adminEnv, ...(lastAdminRow?.value ? [String(lastAdminRow.value).trim()] : []), ...(cfg.notifyChatIds || [])])];

    const traceLines = traces.length > 0
      ? traces.slice(-10).reverse().map((t) => {
          const hhmm = t.at ? new Date(t.at).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "-";
          return `• \`${hhmm}\` [${t.src || "?"}] *${escapeRadarMd(t.chat || "-")}*: \`${t.step}\`${t.detail ? ` (${escapeRadarMd(t.detail).slice(0, 70)})` : ""}${t.txt ? `\n  _${escapeRadarMd(t.txt)}_` : ""}`;
        }).join("\n")
      : "_Belum ada pesan WhatsApp yang masuk ke AI Radar sejak update terakhir._";

    const report =
      `🩺 *DIAGNOSTIK AI RADAR WHATSAPP*\n\n` +
      `• Radar: ${cfg.enabled ? "🟢 AKTIF" : "🔴 NONAKTIF"} | Mode: \`${cfg.notifyMode}\` | Min: \`${cfg.minUrgency}\`\n` +
      `• Sumber: Pribadi ${cfg.sources.private ? "✅" : "❌"} | Grup ${cfg.sources.group ? "✅" : "❌"} | Saluran ${cfg.sources.channel ? "✅" : "❌"}\n` +
      `• Gateway WA: ${gw?.ok ? (gw.connected ? "🟢 TERHUBUNG" : `🟡 ${gw.status || "belum terhubung"}`) : `🔴 ${escapeRadarMd(gw?.error || "offline")}`}\n` +
      `• Target Notifikasi Telegram: \`${targets.join(", ") || "kosong"}\`\n\n` +
      `📋 *10 Jejak Evaluasi Pesan Terakhir:*\n${traceLines}\n\n` +
      `💡 *Cara Uji Cepat End-to-End:*\nKirim pesan ke nomor WA Anda sendiri dengan awalan \`#radar\`, contoh:\n\`#radar Tolong cek transfer masuk Rp 500.000 sekarang\``;

    await sendText(env, chatId, report, {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🔄 Refresh Diagnostik", callback_data: "radar_diag_check" }, { text: "🔔 Tes Notifikasi Bunyi", callback_data: "radar_test_notify" }],
          [{ text: "🩺 Diagnostik Gateway WA", callback_data: "wa_diag_check" }, { text: "🔙 Menu Radar WA", callback_data: "menu_wa_radar" }]
        ]
      }
    });
    return;
  }

  if (data.startsWith("radar_toggle_src_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const srcKey = data.slice("radar_toggle_src_".length);
    if (["private", "group", "channel"].includes(srcKey)) {
      const cur = await getWaRadarConfig(env);
      const nextVal = !cur.sources[srcKey];
      await setWaRadarConfig(env, { sources: { [srcKey]: nextVal } });
      await answerCallback(env, query.id, `Sumber ${srcKey}: ${nextVal ? "Aktif" : "Nonaktif"}`);
    } else {
      await answerCallback(env, query.id);
    }
    await sendAdminWaRadarMenu(env, chatId);
    return;
  }

  if (data === "radar_toggle_images") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const cur = await getWaRadarConfig(env);
    const next = await setWaRadarConfig(env, { analyzeImages: !cur.analyzeImages });
    await answerCallback(env, query.id, `Analisis Gambar Vision: ${next.analyzeImages ? "ON" : "OFF"}`);
    await sendAdminWaRadarSettingsMenu(env, chatId);
    return;
  }

  if (data === "radar_set_rules") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_radar_rules') ON CONFLICT(key) DO UPDATE SET value='awaiting_radar_rules'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "📝 *Atur Kriteria Filter AI Kustom*\n\n" +
      "Tuliskan instruksi bebas apa saja yang wajib Anda ketahui dari WhatsApp.\n" +
      "Contoh:\n`_Prioritaskan info BKN/CPNS, transfer pembayaran, komplain pelanggan, jadwal rapat, dan pesan keluarga. Abaikan info promo toko._`\n\n" +
      "Ketik `hapus` untuk kembali ke filter otomatis default, atau `/cancel` untuk batal.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data === "radar_set_keywords") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_radar_keywords') ON CONFLICT(key) DO UPDATE SET value='awaiting_radar_keywords'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "🔑 *Atur Kata Kunci Prioritas AI Radar*\n\n" +
      "Pesan yang mengandung kata kunci ini akan selalu diperiksa prioritas oleh AI.\n" +
      "Kirim daftar kata kunci dipisahkan koma (contoh: `BKN, transfer, rapat, urgent, invoice`).\n\n" +
      "Ketik `hapus` untuk mengosongkan, atau `/cancel` untuk batal.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data === "radar_set_vip") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_radar_vip') ON CONFLICT(key) DO UPDATE SET value='awaiting_radar_vip'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "⭐ *Atur Kontak / Grup VIP*\n\n" +
      "Kirim nomor HP atau nama kontak/grup VIP dipisahkan koma (contoh: `085318766057, Grup Kantor, Ibu`).\n\n" +
      "Ketik `hapus` untuk mengosongkan, atau `/cancel` untuk batal.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data === "radar_manage_muted") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const cfg = await getWaRadarConfig(env);
    if (!cfg.mutedChats || cfg.mutedChats.length === 0) {
      await sendText(env, chatId, "🔕 Belum ada chat, grup, atau saluran WhatsApp yang dibisukan.", {
        reply_markup: { inline_keyboard: [[{ text: "🔙 Pengaturan Radar", callback_data: "radar_settings_menu" }]] }
      });
      return;
    }
    const kb = cfg.mutedChats.slice(0, 15).map((item, idx) => {
      const label = typeof item === "string" ? item : (item.label || item.id);
      return [{ text: `🔔 Aktifkan Lagi: ${String(label).slice(0, 32)}`, callback_data: `radar_unmute_${idx}` }];
    });
    kb.push([{ text: "🔙 Kembali ke Pengaturan Radar", callback_data: "radar_settings_menu" }]);
    await sendText(env, chatId,
      `🔕 *Daftar Chat / Grup / Saluran Dibisukan (${cfg.mutedChats.length}):*\n\nKlik tombol di bawah untuk mengaktifkan kembali pemantauan:`,
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: kb } }
    );
    return;
  }

  if (data.startsWith("radar_unmute_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const idx = parseInt(data.slice("radar_unmute_".length), 10);
    const cfg = await getWaRadarConfig(env);
    if (!isNaN(idx) && idx >= 0 && idx < cfg.mutedChats.length) {
      const removed = cfg.mutedChats.splice(idx, 1)[0];
      await setWaRadarConfig(env, { mutedChats: cfg.mutedChats });
      const label = typeof removed === "string" ? removed : (removed?.label || removed?.id || "Chat");
      await answerCallback(env, query.id, `Diaktifkan kembali: ${label}`);
    } else {
      await answerCallback(env, query.id);
    }
    await sendAdminWaRadarSettingsMenu(env, chatId);
    return;
  }

  if (data === "radar_test_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_radar_test') ON CONFLICT(key) DO UPDATE SET value='awaiting_radar_test'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      "🧪 *Uji Simulasi Filter AI Radar*\n\n" +
      "Kirim contoh pesan WhatsApp apa saja (misal pengumuman grup, komplain, atau obrolan santai) untuk melihat bagaimana AI menilai urgensinya.\n\n" +
      "Ketik `/cancel` untuk batal.",
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data === "radar_recent_logs") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await ensureWaRadarTable(env);
    const rows = await env.DB.prepare(`
      SELECT id, source_type, chat_name, sender_name, urgency, category, summary, original_text, replied, created_at
      FROM wa_radar_alerts
      ORDER BY id DESC
      LIMIT 10
    `).all();
    const list = rows?.results || [];
    if (list.length === 0) {
      await sendText(env, chatId, "📋 Belum ada informasi penting WhatsApp yang tertangkap AI Radar.", {
        reply_markup: { inline_keyboard: [[{ text: "🔙 Menu Radar WA", callback_data: "menu_wa_radar" }]] }
      });
      return;
    }
    const lines = list.map((a, idx) => {
      const icon = a.urgency === "critical" ? "🔴" : (a.urgency === "important" ? "🟠" : "🟡");
      const src = a.source_type === "group" ? "👥" : (a.source_type === "channel" ? "📢" : "💬");
      const status = a.replied ? "✅" : (a.source_type === "channel" ? "📢" : "⏳");
      return `${idx + 1}. ${icon}${src} *${escapeRadarMd(a.chat_name || a.sender_name)}* [${escapeRadarMd(a.category)}] ${status}\n   _${escapeRadarMd((a.summary || a.original_text || "").slice(0, 120))}_`;
    }).join("\n\n");

    const replyBtns = list
      .filter(a => a.source_type !== "channel")
      .slice(0, 4)
      .map(a => [{ text: `✍️ Balas #${a.id} (${(a.chat_name || a.sender_name || "WA").slice(0, 22)})`, callback_data: `radar_reply_${a.id}` }]);

    await sendText(env, chatId,
      `📋 *10 Info Penting WhatsApp Terakhir:*\n\n${lines}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            ...replyBtns,
            [{ text: "🧠 Ringkasan AI 24 Jam", callback_data: "radar_digest" }, { text: "🔄 Refresh", callback_data: "radar_recent_logs" }],
            [{ text: "🔙 Kembali ke Menu Radar", callback_data: "menu_wa_radar" }]
          ]
        }
      }
    );
    return;
  }

  if (data === "radar_digest") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Menyusun ringkasan AI 24 jam...");
    await sendText(env, chatId, "🧠 Menyusun Ringkasan Eksekutif AI dari seluruh pesan penting WhatsApp 24 jam terakhir...");
    const result = await generateWaRadarDigest(env);
    await sendText(env, chatId, result.digest, {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "📋 10 Info Terakhir", callback_data: "radar_recent_logs" }, { text: "🔙 Menu Radar WA", callback_data: "menu_wa_radar" }]
        ]
      }
    });
    return;
  }

  if (data.startsWith("radar_reply_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const alertId = parseInt(data.slice("radar_reply_".length), 10);
    await ensureWaRadarTable(env);
    const alert = alertId ? await env.DB.prepare("SELECT * FROM wa_radar_alerts WHERE id=?").bind(alertId).first() : null;
    if (!alert) {
      await answerCallback(env, query.id, "Data pesan tidak ditemukan", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(`admin_state_${userId}`, `awaiting_radar_reply_${alertId}`).run();

    const targetDesc = alert.source_type === "group"
      ? `Grup *${escapeRadarMd(alert.chat_name)}*`
      : `*${escapeRadarMd(alert.sender_name || alert.chat_name)}*`;
    await sendText(env, chatId,
      `✍️ *Balas Langsung ke WhatsApp*\n\n` +
      `• Tujuan: ${targetDesc}\n` +
      `• Ringkasan: _${escapeRadarMd((alert.summary || alert.original_text || "").slice(0, 160))}_\n\n` +
      `Silakan ketik pesan balasan Anda sekarang. Bot akan langsung mengirimkannya ke WhatsApp tujuan.\n\n` +
      `Ketik /cancel untuk membatalkan.`,
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data.startsWith("radar_send_ai_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const alertId = parseInt(data.slice("radar_send_ai_".length), 10);
    await ensureWaRadarTable(env);
    const alert = alertId ? await env.DB.prepare("SELECT * FROM wa_radar_alerts WHERE id=?").bind(alertId).first() : null;
    if (!alert || !alert.suggested_reply) {
      await answerCallback(env, query.id, "Saran balasan AI tidak tersedia", true);
      return;
    }
    await answerCallback(env, query.id, "Mengirim balasan AI ke WhatsApp...");
    const sendRes = await sendWaDirectReply(env, alert.session_id, alert.chat_jid, alert.suggested_reply);
    if (sendRes.ok) {
      await env.DB.prepare("UPDATE wa_radar_alerts SET replied=1 WHERE id=?").bind(alertId).run();
      await sendText(env, chatId,
        `✅ *Balasan Saran AI Terkirim ke WhatsApp!*\n\n` +
        `• Tujuan: *${escapeRadarMd(alert.chat_name || alert.sender_name)}*\n` +
        `• Pesan: _${escapeRadarMd(alert.suggested_reply)}_`,
        { parse_mode: "Markdown" }
      );
    } else {
      await sendText(env, chatId, `⚠️ Gagal mengirim balasan ke WhatsApp: ${sendRes.error}`);
    }
    return;
  }

  if (data.startsWith("radar_mute_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const alertId = parseInt(data.slice("radar_mute_".length), 10);
    await ensureWaRadarTable(env);
    const alert = alertId ? await env.DB.prepare("SELECT * FROM wa_radar_alerts WHERE id=?").bind(alertId).first() : null;
    if (!alert) {
      await answerCallback(env, query.id, "Data pesan tidak ditemukan", true);
      return;
    }
    const cfg = await getWaRadarConfig(env);
    const exists = cfg.mutedChats.some(x => (typeof x === "string" ? x : x?.id) === alert.chat_jid);
    if (!exists) {
      cfg.mutedChats.push({ id: alert.chat_jid, label: alert.chat_name || alert.sender_name || alert.chat_jid });
      await setWaRadarConfig(env, { mutedChats: cfg.mutedChats });
    }
    await answerCallback(env, query.id, `Dibisukan: ${alert.chat_name || alert.sender_name}`);
    await sendText(env, chatId,
      `🔕 *${escapeRadarMd(alert.chat_name || alert.sender_name)}* telah dibisukan dari AI Radar.\n\nAnda dapat mengaktifkannya lagi kapan saja di *Menu Radar WA → Pengaturan → Kelola Daftar Bisu*.`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔕 Kelola Daftar Bisu", callback_data: "radar_manage_muted" }, { text: "🎯 Menu Radar WA", callback_data: "menu_wa_radar" }]] }
      }
    );
    return;
  }

  // --- SUBMENU & AKSI KUNCI LAPTOP WINDOWS 10 (ADMIN) ---
  if (await handleLaptopCallback(env, query, chatId, admin, "https://multimedia-ai-bot.info-sakahayang.workers.dev")) {
    return;
  }

  // --- SUBMENU & AKSI PEMBUAT FORMULIR WEB INSTAN (ADMIN) ---
  if (await handleWebFormsCallback(env, query, chatId, admin, "https://multimedia-ai-bot.info-sakahayang.workers.dev")) {
    return;
  }

  if (await handleWaDailyReminderCallback(env, query, chatId, admin)) return;
  if (await handlePrayerReminderCallback(env, query, chatId, admin)) return;

  // --- SUBMENU & AKSI PENGINGAT JATUH TEMPO ASET/PAJAK/DOMAIN/SERVIS (ADMIN) ---
  if (await handleExpiryCallback(env, query, chatId, admin, { sendWaFn: (toPhone, txt) => sendWaText(env, toPhone, txt) })) {
    return;
  }

  // --- SUBMENU & AKSI RUANG MATERI AI / NOTEBOOKLM MINI (ADMIN) ---
  if (await handleNotebookCallback(env, query, chatId, admin)) {
    return;
  }

  // --- SUBMENU & AKSI SEWA CS AI PINTAR / SAAS KLIEN (ADMIN) ---
  if (await handleCsSaasCallback(env, query, chatId, admin, "https://multimedia-ai-bot.info-sakahayang.workers.dev")) {
    return;
  }

  // --- SUBMENU & AKSI PANTAU CCTV UNIVERSAL + AI SECURITY GUARD ---
  if (data === "menu_admin_cctv") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminCctvMenu(env, chatId);
    return;
  }

  if (data === "cctv_settings") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminCctvSettingsMenu(env, chatId);
    return;
  }

  if (data === "cctv_history") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendCctvHistoryMenu(env, chatId);
    return;
  }

  if (data === "cctv_del_menu") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendCctvDeleteMenu(env, chatId);
    return;
  }

  if (data.startsWith("cctv_del_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const camId = data.slice("cctv_del_".length);
    const cfg = await getCctvConfig(env);
    const target = cfg.cameras.find(c => c.id === camId);
    cfg.cameras = cfg.cameras.filter(c => c.id !== camId);
    await saveCctvConfig(env, cfg);
    await syncCctvPatrolToGateway(env).catch(() => {});
    await answerCallback(env, query.id, target ? `Kamera ${target.name} dihapus` : "Kamera dihapus");
    await sendAdminCctvMenu(env, chatId);
    return;
  }

  if (data === "cctv_scan") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Memindai CCTV di Wi-Fi...");
    await sendText(env, chatId, "🔍 *Memindai jaringan Wi-Fi lokal (ONVIF + RTSP/HTTP)...*\n_Tunggu sekitar 5-8 detik._", { parse_mode: "Markdown" });
    const scanRes = await callGatewayCctv(env, "/cctv/scan", {}, 24000, "POST");
    if (!scanRes?.ok) {
      await sendText(env, chatId,
        `⚠️ *Auto-Scan CCTV Belum Berhasil*\n\n${scanRes?.error || "Gateway Termux tidak dapat dijangkau."}`,
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: "🔄 Coba Scan Lagi", callback_data: "cctv_scan" }, { text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]] }
        }
      );
      return;
    }

    const devs = Array.isArray(scanRes.devices) ? scanRes.devices : [];
    if (devs.length > 0 && env.DB) {
      await env.DB.prepare("INSERT INTO settings(key, value) VALUES('cctv_last_scan', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .bind(JSON.stringify(devs.slice(0, 15))).run().catch(() => {});
    }

    if (devs.length === 0) {
      await sendText(env, chatId,
        `🔍 *Hasil Auto-Scan Wi-Fi (${scanRes.subnet || "LAN"})*\n\n` +
        `Tidak ditemukan perangkat dengan port CCTV (RTSP/ONVIF) terbuka secara otomatis.\n\n` +
        `💡 *Tips:*\n` +
        `• Pastikan kamera aktif di Wi-Fi yang sama dengan HP Termux (\`${scanRes.wifiIp || "-"}\`).\n` +
        `• Untuk Tapo/V380/EZVIZ, pastikan menu *Camera Account / ONVIF / RTSP* sudah diaktifkan di aplikasi kameranya.\n` +
        `• Anda tetap bisa menambah kamera secara manual lewat tombol di bawah.`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "➕ Tambah Kamera Manual", callback_data: "cctv_add_prompt" }, { text: "🔄 Scan Ulang", callback_data: "cctv_scan" }],
              [{ text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]
            ]
          }
        }
      );
      return;
    }

    const lines = devs.slice(0, 10).map((d, i) =>
      `${i + 1}. \`${d.ip}\` — *${escapeRadarMd(d.hint || d.brand)}*${d.onvif ? " (ONVIF ✅)" : ""}\n   Port: \`${(d.ports || []).join(", ")}\``
    );
    const kb = devs.slice(0, 8).map((d, i) => ([{
      text: `➕ Pasang ${d.ip} (${String(d.hint || d.brand).slice(0, 20)})`,
      callback_data: `cctv_qadd_${i}`
    }]));
    if (!scanRes.ffmpegAvailable) {
      kb.push([{ text: "🎞️ Install FFmpeg Termux (Wajib untuk RTSP)", callback_data: "cctv_install_ffmpeg" }]);
    }
    kb.push([{ text: "🔄 Scan Ulang", callback_data: "cctv_scan" }, { text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]);

    await sendText(env, chatId,
      `✅ *Ditemukan ${devs.length} Perangkat CCTV di Wi-Fi (${scanRes.subnet})!*\n` +
      `• FFmpeg Termux: ${scanRes.ffmpegAvailable ? "✅ Siap" : "⚠️ Belum terpasang"}\n\n` +
      `${lines.join("\n")}\n\n` +
      `Klik salah satu tombol di bawah untuk langsung mendaftarkannya:`,
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: kb } }
    );
    return;
  }

  if (data.startsWith("cctv_qadd_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const idx = parseInt(data.slice("cctv_qadd_".length), 10);
    let devs = [];
    try {
      const row = await env.DB?.prepare("SELECT value FROM settings WHERE key='cctv_last_scan'").first();
      if (row?.value) devs = JSON.parse(row.value);
    } catch {}
    const dev = devs[idx];
    if (!dev) {
      await answerCallback(env, query.id, "Data scan sudah kedaluwarsa, silakan scan ulang.", true);
      return;
    }
    await answerCallback(env, query.id);
    const stateVal = `awaiting_cctv_quick_auth:${dev.ip}|${dev.brand || "auto"}|${dev.rtspPort || 554}|${dev.onvifPort || 80}`;
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(`admin_state_${userId}`, stateVal).run();

    await sendText(env, chatId,
      `➕ *Pasang Kamera CCTV: \`${dev.ip}\`*\n` +
      `• Deteksi Merek: *${escapeRadarMd(dev.hint || dev.brand)}*\n` +
      `• Port Terdeteksi: \`${(dev.ports || []).join(", ")}\`\n\n` +
      `Kirim data kamera dengan format:\n` +
      `\`Nama Kamera | Username | Password\`\n\n` +
      `*Contoh:*\n` +
      `• \`Teras Depan | admin | rahasia123\`\n` +
      `• \`Garasi\` _(jika kamera tanpa password)_\n\n` +
      `Ketik \`/cancel\` untuk membatalkan.`,
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data === "cctv_add_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_cctv_manual_add') ON CONFLICT(key) DO UPDATE SET value='awaiting_cctv_manual_add'")
      .bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      `➕ *Tambah Kamera CCTV Manual (Universal Semua Merek)*\n\n` +
      `Kirim salah satu format di bawah ini:\n\n` +
      `1️⃣ *Format IP Lokal:*\n` +
      `\`Nama | IP | Username | Password | Merek\`\n` +
      `_Contoh:_ \`Depan Rumah | 192.168.1.50 | admin | sandi123 | tapo\`\n` +
      `_(Merek opsional: auto, tapo, hikvision, dahua, ezviz, reolink, v380, xiaomi, ipwebcam, generic)_\n\n` +
      `2️⃣ *Format URL RTSP / HTTP Langsung:*\n` +
      `\`Nama | rtsp://user:pass@192.168.1.50:554/stream1\`\n` +
      `atau \`Nama | http://192.168.1.55:8080/shot.jpg\`\n\n` +
      `Ketik \`/cancel\` untuk batal.`,
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (data.startsWith("cctv_snap_") || data.startsWith("cctv_ai_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const withAi = data.startsWith("cctv_ai_");
    const camId = data.slice(withAi ? "cctv_ai_".length : "cctv_snap_".length);
    const cfg = await getCctvConfig(env);
    const cam = cfg.cameras.find(c => c.id === camId);
    if (!cam) {
      await answerCallback(env, query.id, "Kamera tidak ditemukan!", true);
      return;
    }
    await answerCallback(env, query.id, withAi ? "Mengambil foto & menganalisis AI..." : "Mengambil foto CCTV...");
    await telegram(env, "sendChatAction", { chat_id: chatId, action: "upload_photo" }).catch(() => {});

    const snap = await callGatewayCctv(env, "/cctv/snapshot", { camera: cam }, 24000, "POST");
    if (!snap?.ok || !snap.imageBase64) {
      const kb = [[{ text: "🔄 Coba Lagi", callback_data: data }, { text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]];
      if (snap?.ffmpegMissing) {
        kb.unshift([{ text: "🎞️ Install FFmpeg di Termux Sekarang", callback_data: "cctv_install_ffmpeg" }]);
      }
      await sendText(env, chatId,
        `⚠️ *Gagal Mengambil Foto dari ${escapeRadarMd(cam.name)}*\n\n${escapeRadarMd(snap?.error || "Gateway/kamera tidak merespons.")}`,
        { parse_mode: "Markdown", reply_markup: { inline_keyboard: kb } }
      );
      return;
    }

    const timeWib = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    let caption = `📹 *${escapeRadarMd(cam.name)}* • 🕒 ${timeWib} WIB\n📡 Metode: \`${snap.method || "auto"}\` (${Math.round((snap.bytes || 0) / 1024)} KB)`;

    if (withAi) {
      const aiReport = await analyzeCctvFrameWithAi(env, snap.imageBase64, snap.mimeType || "image/jpeg", cam.name, "inspect", cfg);
      if (aiReport?.summary) {
        caption += `\n\n🧠 *Analisis Keamanan AI (Gemini 4 Hydrogen):*\n${aiReport.summary}`;
      }
      await recordCctvEvent(env, {
        cameraId: cam.id,
        cameraName: cam.name,
        eventType: "manual_ai_inspect",
        severity: aiReport?.severity || "info",
        summary: aiReport?.summary || "Pemeriksaan snapshot manual",
        objects: aiReport?.objects || "",
        motionScore: 0,
        notified: 1
      });
    }

    const imgBytes = base64ToUint8Array(snap.imageBase64);
    await sendPhoto(env, chatId, { bytes: imgBytes, filename: `${cam.id}.jpg` }, caption, {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "🔄 Foto Lagi", callback_data: `cctv_snap_${cam.id}` },
            { text: "🧠 Analisis AI", callback_data: `cctv_ai_${cam.id}` }
          ],
          [
            { text: "🎬 Rekam Klip 8d", callback_data: `cctv_clip_${cam.id}` },
            { text: "🎮 Kontrol PTZ", callback_data: `cctv_ptz_menu_${cam.id}` }
          ],
          [{ text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]
        ]
      }
    });
    return;
  }

  if (data.startsWith("cctv_clip_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const camId = data.slice("cctv_clip_".length);
    const cfg = await getCctvConfig(env);
    const cam = cfg.cameras.find(c => c.id === camId);
    if (!cam) {
      await answerCallback(env, query.id, "Kamera tidak ditemukan!", true);
      return;
    }
    await answerCallback(env, query.id, "Merekam klip 8 detik...");
    await sendText(env, chatId, `🎬 *Merekam klip video 8 detik dari ${escapeRadarMd(cam.name)}...*\n_Mohon tunggu ~12-18 detik._`, { parse_mode: "Markdown" });
    await telegram(env, "sendChatAction", { chat_id: chatId, action: "upload_video" }).catch(() => {});

    const clip = await callGatewayCctv(env, "/cctv/clip", { camera: cam, durationSec: 8 }, 38000, "POST");
    if (!clip?.ok || !clip.videoBase64) {
      const kb = [[{ text: "📸 Ambil Foto Saja", callback_data: `cctv_snap_${cam.id}` }, { text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]];
      if (clip?.ffmpegMissing) {
        kb.unshift([{ text: "🎞️ Install FFmpeg di Termux", callback_data: "cctv_install_ffmpeg" }]);
      }
      await sendText(env, chatId,
        `⚠️ *Gagal Merekam Klip dari ${escapeRadarMd(cam.name)}*\n\n${escapeRadarMd(clip?.error || "Kamera tidak merespons.")}`,
        { parse_mode: "Markdown", reply_markup: { inline_keyboard: kb } }
      );
      return;
    }

    const timeWib = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const videoBytes = base64ToUint8Array(clip.videoBase64);
    try {
      await sendVideo(env, chatId, { bytes: videoBytes, filename: `${cam.id}_${Date.now()}.mp4` },
        `🎬 *Klip CCTV: ${escapeRadarMd(cam.name)}* (${clip.durationSec || 8} detik)\n🕒 ${timeWib} WIB • ${(videoBytes.byteLength / (1024 * 1024)).toFixed(2)} MB`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "🎬 Rekam Lagi", callback_data: `cctv_clip_${cam.id}` }, { text: "📸 Foto + AI", callback_data: `cctv_ai_${cam.id}` }],
              [{ text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]
            ]
          }
        }
      );
    } catch (vErr) {
      await sendText(env, chatId, `⚠️ Klip berhasil direkam, tetapi gagal diunggah ke Telegram: ${vErr.message}`);
    }
    return;
  }

  if (data.startsWith("cctv_ptz_menu_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendCctvPtzMenu(env, chatId, data.slice("cctv_ptz_menu_".length));
    return;
  }

  if (data.startsWith("cctv_ptz_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const rest = data.slice("cctv_ptz_".length);
    const dirs = ["zoom_in", "zoom_out", "left", "right", "up", "down", "home", "stop"];
    const dir = dirs.find(d => rest.startsWith(`${d}_`));
    const camId = dir ? rest.slice(dir.length + 1) : "";
    const cfg = await getCctvConfig(env);
    const cam = cfg.cameras.find(c => c.id === camId);
    if (!dir || !cam) {
      await answerCallback(env, query.id, "Perintah PTZ atau kamera tidak valid.", true);
      return;
    }
    await answerCallback(env, query.id, `Menggerakkan ${dir.toUpperCase()}...`);
    const ptzRes = await callGatewayCctv(env, "/cctv/ptz", { camera: cam, direction: dir }, 14000, "POST");
    if (!ptzRes?.ok) {
      await sendText(env, chatId, `⚠️ ${ptzRes?.error || "Kamera tidak merespons PTZ."}`, { reply_markup: getCctvPtzKeyboard(cam.id) });
      return;
    }
    // Setelah kamera bergerak, otomatis potret tampilan terbaru!
    const snap = await callGatewayCctv(env, "/cctv/snapshot", { camera: cam }, 16000, "POST").catch(() => null);
    if (snap?.ok && snap.imageBase64) {
      const imgBytes = base64ToUint8Array(snap.imageBase64);
      await sendPhoto(env, chatId, { bytes: imgBytes, filename: `${cam.id}_ptz.jpg` },
        `🎮 *${escapeRadarMd(cam.name)}* — ${escapeRadarMd(ptzRes.message || `Digeser ${dir.toUpperCase()}`)}`,
        { parse_mode: "Markdown", reply_markup: getCctvPtzKeyboard(cam.id) }
      );
    } else {
      await sendText(env, chatId, `✅ ${ptzRes.message || "Perintah PTZ terkirim."}`, { reply_markup: getCctvPtzKeyboard(cam.id) });
    }
    return;
  }

  if (data === "cctv_patrol_toggle") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const cfg = await getCctvConfig(env);
    if (!cfg.patrolEnabled && cfg.cameras.length === 0) {
      await answerCallback(env, query.id, "Tambahkan minimal 1 kamera dulu!", true);
      return;
    }
    cfg.patrolEnabled = !cfg.patrolEnabled;
    if (cfg.patrolEnabled) cfg.mutedUntil = 0;
    await saveCctvConfig(env, cfg);
    const sync = await syncCctvPatrolToGateway(env);
    await answerCallback(env, query.id, cfg.patrolEnabled
      ? (sync?.ok ? "Patroli Gerak AI AKTIF!" : "Patroli disimpan (akan aktif saat Termux online)")
      : "Patroli Gerak AI dimatikan");
    await sendAdminCctvMenu(env, chatId);
    return;
  }

  if (data === "cctv_aiverify_toggle") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const cfg = await getCctvConfig(env);
    cfg.aiVerify = !cfg.aiVerify;
    await saveCctvConfig(env, cfg);
    await answerCallback(env, query.id, `Verifikasi AI Vision: ${cfg.aiVerify ? "ON" : "OFF"}`);
    await sendAdminCctvSettingsMenu(env, chatId);
    return;
  }

  if (data.startsWith("cctv_sens_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const sens = data.slice("cctv_sens_".length);
    if (["low", "medium", "high"].includes(sens)) {
      const cfg = await getCctvConfig(env);
      cfg.sensitivity = sens;
      await saveCctvConfig(env, cfg);
      await syncCctvPatrolToGateway(env).catch(() => {});
      await answerCallback(env, query.id, `Sensitivitas diubah ke ${sens.toUpperCase()}`);
    }
    await sendAdminCctvSettingsMenu(env, chatId);
    return;
  }

  if (data.startsWith("cctv_interval_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const sec = parseInt(data.slice("cctv_interval_".length), 10);
    if (sec >= 20 && sec <= 300) {
      const cfg = await getCctvConfig(env);
      cfg.patrolIntervalSec = sec;
      await saveCctvConfig(env, cfg);
      await syncCctvPatrolToGateway(env).catch(() => {});
      await answerCallback(env, query.id, `Interval patroli: tiap ${sec} detik`);
    }
    await sendAdminCctvSettingsMenu(env, chatId);
    return;
  }

  if (data.startsWith("cctv_notif_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const mode = data.slice("cctv_notif_".length);
    if (["normal", "loud", "alarm"].includes(mode)) {
      const cfg = await getCctvConfig(env);
      cfg.notifyMode = mode;
      await saveCctvConfig(env, cfg);
      await answerCallback(env, query.id, `Mode notifikasi CCTV: ${mode.toUpperCase()}`);
    }
    await sendAdminCctvSettingsMenu(env, chatId);
    return;
  }

  if (data === "cctv_mute_30" || data === "cctv_unmute") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const cfg = await getCctvConfig(env);
    cfg.mutedUntil = data === "cctv_mute_30" ? (Date.now() + 30 * 60 * 1000) : 0;
    await saveCctvConfig(env, cfg);
    await syncCctvPatrolToGateway(env).catch(() => {});
    await answerCallback(env, query.id, data === "cctv_mute_30" ? "Alarm CCTV dijeda 30 menit" : "Alarm CCTV aktif kembali!");
    await sendAdminCctvSettingsMenu(env, chatId);
    return;
  }

  if (data === "cctv_install_ffmpeg") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id, "Memeriksa / menginstal FFmpeg di Termux...");
    const res = await callGatewayCctv(env, "/cctv/install-ffmpeg", {}, 12000, "POST");
    await sendText(env, chatId,
      res?.ok
        ? `🎞️ *Status FFmpeg Termux*\n\n✅ ${res.message}`
        : `⚠️ ${res?.error || "Gagal menghubungi Termux. Jalankan manual di Termux: `pkg install ffmpeg -y`"}`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "📹 Kembali ke Menu CCTV", callback_data: "menu_admin_cctv" }]] }
      }
    );
    return;
  }

  // --- SUBMENU & AKSI PEMBAYARAN MULTIMEDIATAMA ---
  if (data === "menu_payment") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminPaymentMenu(env, chatId);
    return;
  }

  if (data === "trans_filter_menu") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminTransactionFilterMenu(env, chatId);
    return;
  }

  if (data === "trans_filter_today") {
    if (!admin) return;
    await answerCallback(env, query.id);
    const nowWib = new Date(Date.now() + 7 * 3600 * 1000);
    const todayStr = nowWib.toISOString().slice(0, 10);
    await sendFilteredTransactionsList(env, chatId, todayStr, todayStr, "Hari Ini", 1);
    return;
  }

  if (data === "trans_filter_yesterday") {
    if (!admin) return;
    await answerCallback(env, query.id);
    const yestWib = new Date(Date.now() + 7 * 3600 * 1000 - 86400000);
    const yestStr = yestWib.toISOString().slice(0, 10);
    await sendFilteredTransactionsList(env, chatId, yestStr, yestStr, "Kemarin", 1);
    return;
  }

  if (data === "trans_filter_7days") {
    if (!admin) return;
    await answerCallback(env, query.id);
    const nowWib = new Date(Date.now() + 7 * 3600 * 1000);
    const todayStr = nowWib.toISOString().slice(0, 10);
    const startWib = new Date(Date.now() + 7 * 3600 * 1000 - 6 * 86400000);
    const startStr = startWib.toISOString().slice(0, 10);
    await sendFilteredTransactionsList(env, chatId, startStr, todayStr, "7 Hari Terakhir", 1);
    return;
  }

  if (data === "trans_filter_30days") {
    if (!admin) return;
    await answerCallback(env, query.id);
    const nowWib = new Date(Date.now() + 7 * 3600 * 1000);
    const todayStr = nowWib.toISOString().slice(0, 10);
    const startWib = new Date(Date.now() + 7 * 3600 * 1000 - 29 * 86400000);
    const startStr = startWib.toISOString().slice(0, 10);
    await sendFilteredTransactionsList(env, chatId, startStr, todayStr, "30 Hari Terakhir", 1);
    return;
  }

  if (data === "trans_filter_this_month") {
    if (!admin) return;
    await answerCallback(env, query.id);
    const nowWib = new Date(Date.now() + 7 * 3600 * 1000);
    const todayStr = nowWib.toISOString().slice(0, 10);
    const startMonth = todayStr.slice(0, 7) + "-01";
    await sendFilteredTransactionsList(env, chatId, startMonth, todayStr, "Bulan Ini", 1);
    return;
  }

  if (data === "trans_filter_last_month") {
    if (!admin) return;
    await answerCallback(env, query.id);
    const nowWib = new Date(Date.now() + 7 * 3600 * 1000);
    const y = nowWib.getUTCFullYear();
    const m = nowWib.getUTCMonth();
    const prevStart = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
    const prevEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    await sendFilteredTransactionsList(env, chatId, prevStart, prevEnd, "Bulan Lalu", 1);
    return;
  }

  if (data === "trans_filter_custom_prompt") {
    if (!admin) return;
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_trans_custom_date') ON CONFLICT(key) DO UPDATE SET value='awaiting_trans_custom_date'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      `🗓️ *Input Rentang Tanggal Kustom*\n\n` +
      `Silakan ketik rentang tanggal transaksi yang ingin Anda cari.\n\n` +
      `*Pilihan Format:*\n` +
      `• \`YYYY-MM-DD s/d YYYY-MM-DD\` (contoh: \`2026-11-01 s/d 2026-11-29\`)\n` +
      `• \`DD-MM-YYYY s/d DD-MM-YYYY\` (contoh: \`01-11-2026 s/d 29-11-2026\`)\n` +
      `• Atau satu tanggal tertentu: \`2026-11-29\`\n\n` +
      `Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  if (data.startsWith("trans_pg:")) {
    if (!admin) return;
    await answerCallback(env, query.id);
    const parts = data.split(":");
    const startDate = parts[1];
    const endDate = parts[2];
    const page = parseInt(parts[3] || "1", 10);
    await sendFilteredTransactionsList(env, chatId, startDate, endDate, `${startDate} s/d ${endDate}`, page);
    return;
  }

  if (data === "doku_list_trans") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    let transList = [];
    try {
      const rows = await env.DB.prepare("SELECT * FROM transactions ORDER BY created_at DESC LIMIT 10").all();
      transList = rows?.results || [];
    } catch {}

    if (transList.length === 0) {
      await sendText(env, chatId, "📋 Belum ada riwayat transaksi yang tercatat di database.", {
        reply_markup: {
          inline_keyboard: [[{ text: "🔙 Kembali ke Manajemen Transaksi", callback_data: "menu_payment" }]]
        }
      });
      return;
    }

    const itemsText = transList.map((t, idx) => {
      const date = t.created_at ? t.created_at.slice(0, 16) : "-";
      const icon = t.status === "SUCCESS" ? "🟢 LUNAS" : (t.status === "FAILED" || t.status === "CANCELLED" ? "🔴 " + t.status : "🟡 PENDING");
      const client = t.customer_name ? `${t.customer_name} (${t.customer_phone || t.user_id})` : (t.customer_phone || t.user_id);
      return `${idx + 1}. *[${icon}]* \`${t.invoice_number}\`\n   • Nominal: *Rp ${Number(t.amount).toLocaleString("id-ID")}*\n   • Tipe: \`${t.transaction_type}\` (${t.platform})\n   • Pelanggan: *${client}*\n   • Waktu: ${date}`;
    }).join("\n\n");

    await sendText(env, chatId,
      `📋 *10 Transaksi Terakhir di Database:*\n\n${itemsText}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🔍 Filter Rentang Tanggal", callback_data: "trans_filter_menu" },
              { text: "🔄 Refresh Riwayat", callback_data: "doku_list_trans" }
            ],
            [{ text: "🔙 Kembali ke Manajemen Transaksi", callback_data: "menu_payment" }]
          ]
        }
      }
    );
    return;
  }

  if (data === "doku_create_invoice_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_doku_invoice') ON CONFLICT(key) DO UPDATE SET value='awaiting_doku_invoice'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      `🧾 *Buat Tagihan Pembayaran Baru*\n\n` +
      `Silakan kirimkan target, nominal, dan keterangan tagihan dengan format:\n` +
      `\`<Nomor HP / Target> <Nominal> <Keterangan Tagihan>\`\n\n` +
      `📌 *Contoh 1 (Ke WhatsApp Klien):*\n` +
      `\`08123456789 50000 Pembayaran Kaos Ukuran L\`\n\n` +
      `📌 *Contoh 2 (Tagihan Jasa):*\n` +
      `\`08987654321 250000 Jasa Desain Grafis & Logo\`\n\n` +
      `_Bot akan otomatis menerbitkan invoice Multimediatama dan mengirimkannya ke WhatsApp target (jika nomor HP)._\n\n` +
      `Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  // --- PENGATURAN KELOLA DAFTAR HARGA KUOTA OLEH ADMIN ---
  if (data === "menu_manage_quota_prices") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminQuotaPricesMenu(env, chatId);
    return;
  }

  if (data.startsWith("edit_qprice_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const pkgId = data.replace("edit_qprice_", "");
    const packages = await getQuotaPackages(env);
    const pkg = packages.find(p => String(p.id) === String(pkgId));
    if (!pkg) {
      await sendText(env, chatId, "❌ Paket tidak ditemukan.");
      return;
    }
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(`admin_state_${userId}`, `awaiting_qprice_${pkgId}`).run();

    await sendText(env, chatId,
      `✏️ *Ubah Harga ${pkg.name}*\n\n` +
      `• Kuota: *${pkg.quota} Pesan*\n` +
      `• Harga saat ini: *Rp ${Number(pkg.price).toLocaleString("id-ID")}*\n\n` +
      `Silakan ketik harga baru yang diinginkan (hanya angka, misal: \`15000\`):\n\n` +
      `_Ketik /cancel untuk membatalkan._`
    );
    return;
  }

  if (data === "add_qpkg_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_add_qpkg')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_add_qpkg'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      `➕ *Tambah Paket Kuota AI Baru*\n\n` +
      `Silakan ketik data paket baru dengan format:\n` +
      `\`<JUMLAH_KUOTA> | <HARGA> | <NAMA_PAKET>\`\n\n` +
      `*Contoh:*\n` +
      `\`1000 | 100000 | Paket Bisnis 1000\`\n\n` +
      `_Ketik /cancel untuk membatalkan._`
    );
    return;
  }

  if (data === "del_qpkg_menu") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const packages = await getQuotaPackages(env);
    const delButtons = packages.map(pkg => [
      { text: `🗑️ Hapus ${pkg.name} (${pkg.quota} Pesan - Rp ${Number(pkg.price).toLocaleString("id-ID")})`, callback_data: `del_qpkg_do_${pkg.id}` }
    ]);
    delButtons.push([{ text: "🔙 Kembali", callback_data: "menu_manage_quota_prices" }]);

    await sendText(env, chatId,
      "🗑️ *Pilih Paket Kuota yang Ingin Dihapus:*",
      { reply_markup: { inline_keyboard: delButtons } }
    );
    return;
  }

  if (data.startsWith("del_qpkg_do_")) {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    const pkgId = data.replace("del_qpkg_do_", "");
    const packages = await getQuotaPackages(env);
    if (packages.length <= 1) {
      await answerCallback(env, query.id, "Minimal harus ada 1 paket kuota aktif!", true);
      return;
    }
    const filtered = packages.filter(p => String(p.id) !== String(pkgId));
    await saveQuotaPackages(env, filtered);
    await answerCallback(env, query.id, "Paket kuota berhasil dihapus!");
    await sendAdminQuotaPricesMenu(env, chatId);
    return;
  }

  if (data === "reset_qprices") {
    if (!admin) {
      await answerCallback(env, query.id, "Khusus administrator!", true);
      return;
    }
    await resetQuotaPackages(env);
    await answerCallback(env, query.id, "Daftar harga kuota berhasil direset!");
    await sendAdminQuotaPricesMenu(env, chatId);
    return;
  }

  // --- MENU PEMBELIAN KUOTA OLEH PENGGUNA ---
  if (data === "user_buy_quota") {
    await answerCallback(env, query.id);
    await sendUserBuyQuotaMenu(env, chatId);
    return;
  }

  if (data.startsWith("buy_quota_")) {
    const quotaStr = data.replace("buy_quota_", "");
    const packages = await getQuotaPackages(env);
    let matched = packages.find(p => String(p.id) === String(quotaStr) || String(p.quota) === String(quotaStr));
    if (!matched) {
      const quotaNum = Number(quotaStr) || 50;
      let price = 5000;
      if (quotaNum === 150) price = 10000;
      else if (quotaNum === 500) price = 30000;
      else price = quotaNum * 100;
      matched = { id: quotaStr, name: `Paket ${quotaNum} Kuota`, quota: quotaNum, price };
    }

    const amount = matched.price;
    const quotaToAdd = matched.quota;
    const label = `${matched.name} (${quotaToAdd} Kuota Pesan AI)`;

    await answerCallback(env, query.id, "Menyiapkan invoice...");
    const invoiceNumber = `INV-TG-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
    const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";
    const userFirstName = query.from?.first_name || "Pengguna";

    const dokuResult = await createDokuPaymentInvoice(env, {
      invoiceNumber,
      amount,
      customerName: userFirstName,
      customerPhone: userId,
      description: `Topup ${label}`,
      callbackUrl: `${workerOrigin}/payment/success?inv=${encodeURIComponent(invoiceNumber)}`
    }, workerOrigin);

    await env.DB.prepare(`
      INSERT INTO transactions (id, invoice_number, user_id, platform, customer_name, customer_phone, amount, status, transaction_type, items_json, payment_url)
      VALUES (?, ?, ?, 'telegram', ?, ?, ?, 'PENDING', 'QUOTA', ?, ?)
    `).bind(
      crypto.randomUUID(),
      invoiceNumber,
      userId,
      userFirstName,
      userId,
      amount,
      JSON.stringify({ package: label, amount, quota: quotaToAdd }),
      dokuResult.paymentUrl
    ).run();

    const danaConfig = await getDanaConfig(env);

    await broadcastToAdmins(env,
      `💎 *PESANAN TOP UP KUOTA AI BARU (TELEGRAM)!* 🛒\n\n` +
      `• *No. Invoice:* \`${invoiceNumber}\`\n` +
      `• *Pelanggan:* *${userFirstName}* (\`${userId}\`)\n` +
      `• *Paket:* ${label}\n` +
      `• *Total Tagihan:* *Rp ${amount.toLocaleString("id-ID")}*\n` +
      `• *Status:* ⏳ Menunggu Pembayaran Transfer DANA\n\n` +
      `Pengguna telah menerima rincian invoice dan instruksi transfer DANA a.n. ${danaConfig.name} (\`${danaConfig.number}\`).`
    );

    await sendText(env, chatId,
      `💎 *Invoice Pembelian Kuota AI Gemini* 💎\n\n` +
      `• *Paket:* ${label}\n` +
      `• *Total Tagihan:* *Rp ${amount.toLocaleString("id-ID")}*\n` +
      `• *No. Invoice:* \`${invoiceNumber}\`\n\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `📱 *TRANSFER DANA (VERIFIKASI AI INSTAN)*\n` +
      `Kirim langsung ke rekening DANA pemilik bot:\n` +
      `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
      `• *Atas Nama:* *${danaConfig.name}*\n` +
      `• *Nominal:* *Rp ${amount.toLocaleString("id-ID")}*\n\n` +
      `📸 *Langkah Konfirmasi:*\n` +
      `1. Transfer sebesar *Rp ${amount.toLocaleString("id-ID")}* ke DANA di atas.\n` +
      `2. Kirim bukti transfer ke chat ini untuk verifikasi (atau klik tombol *📸 Kirim Bukti Transfer DANA* di bawah).\n` +
      `3. AI Vision kami akan langsung memverifikasi struk dan kuota pesan Anda otomatis aktif detik itu juga!`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "📸 Kirim Bukti Transfer DANA", callback_data: `info_upload_receipt_${invoiceNumber}` }],
            [{ text: "🔙 Pilihan Paket Lain", callback_data: "user_buy_quota" }]
          ]
        }
      }
    );
    return;
  }

  if (data.startsWith("info_upload_receipt_")) {
    const invNumber = data.replace("info_upload_receipt_", "");
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(`user_state_${userId}`, `awaiting_dana_receipt_${invNumber}`).run();
    await answerCallback(env, query.id, "Kirimkan bukti bayar...");
    await sendText(env, chatId,
      `📸 *Kirimkan Foto / Screenshot Bukti Transfer DANA*\n\n` +
      `Silakan langsung kirimkan foto struk bukti pembayaran DANA Anda ke chat ini.\n\n` +
      `💡 *Tips agar verifikasi berhasil instan:*\n` +
      `• Pastikan gambar struk jelas dan tidak terpotong\n` +
      `• Status transaksi harus *Berhasil*\n` +
      `• Nomor referensi dan nama penerima terlihat jelas\n\n` +
      `_AI Gemini Vision akan langsung membaca struk dan mengaktifkan kuota Anda detik itu juga!_`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "❌ Batalkan", callback_data: "user_buy_quota" }]
          ]
        }
      }
    );
    return;
  }

  await answerCallback(env, query.id);
}

async function handleMessage(env, message) {
  if (!message?.from || message.from.is_bot) return;
  const chatId = message.chat.id;
  const rawUserId = String(message.from.id);
  const userId = env.BOT_ID && env.BOT_ID !== "main" ? `${env.BOT_ID}:${rawUserId}` : rawUserId;
  const user = await ensureUser(env, { ...message.from, id: userId });
  const admin = !env.IS_CHILD_BOT && (isAdmin(env, rawUserId) || (await isUserAdmin(env, rawUserId)));
  if (admin && chatId) await recordLastAdminChatId(env, chatId);
  const text = (message.text || "").trim();

  // Handle pengiriman lokasi GPS untuk penentuan zona waktu otomatis
  if (message.location) {
    const { latitude, longitude } = message.location;
    const detected = getTimezoneFromCoords(latitude, longitude);
    await setUserTimezone(env, userId, detected.tz);
    const nowFormatted = formatUserDateTime(new Date(), detected.tz);
    await sendText(env, chatId,
      `📍 *Zona Waktu Berhasil Disesuaikan Otomatis!*\n\n` +
      `• Koordinat Terdeteksi: \`${latitude.toFixed(4)}, ${longitude.toFixed(4)}\`\n` +
      `• Zona Waktu: *${detected.label}* (${detected.tz})\n` +
      `• Cakupan Wilayah: ${detected.desc}\n` +
      `• Waktu Lokal Anda: *${nowFormatted}*\n` +
      `• Reset Kuota Harian: Pukul 00:00 ${detected.short}\n\n` +
      `Semua interaksi AI, sapaan bot, dan perhitungan kuota harian Anda kini telah sinkron dengan lokasi Anda!`,
      {
        reply_markup: getPersistentReplyKeyboard(admin)
      }
    );
    return;
  }

  if (text === "❌ Batalkan Kirim Lokasi") {
    await sendText(env, chatId, "Pengiriman lokasi dibatalkan.", {
      reply_markup: getPersistentReplyKeyboard(admin)
    });
    return;
  }

  const lowerText = text.toLowerCase().trim();

  // --- PRIORITAS TERTINGGI: TOMBOL KEYBOARD BAWAH & PERINTAH NAVIGASI UTAMA ---
  // Jika pengguna menekan tombol menu navigasi atau perintah cepat, selalu reset state interaktif
  // agar pengguna tidak terjebak dalam mode input (seperti input formulir atau input admin).

  // 1. Tombol Batal / Cancel
  if (
    text === "/cancel" ||
    text === "❌ Batal" ||
    text === "❌ Batalkan" ||
    lowerText === "cancel" ||
    lowerText === "batal"
  ) {
    await clearAllUserStates(env, userId);
    await sendText(env, chatId, "Operasi telah dibatalkan.", {
      reply_markup: getPersistentReplyKeyboard(admin)
    });
    return;
  }

  // Prioritas khusus Mode Ruang Materi AI (NotebookLM Mini) agar unggahan dokumen atau
  // pertanyaan berisi kata "panduan", "website", "katalog", atau "pengaturan" tidak
  // teralihkan ke shortcut keyboard bawah (kecuali tombol navigasi persis / perintah slash).
  if (admin) {
    const nbNavExact = new Set([
      "🏠 menu utama", "👥 karyawan ai", "🌐 website & katalog",
      "💎 beli kuota pesan", "📊 cek kuota", "💬 chat ai",
      "👑 panel admin", "⚙️ pengaturan", "📖 panduan"
    ]);
    const isNavCommand = /^\/(start|menu|admin|settings|help|karyawan|staff|website|katalog|web|beli|topup|usage|kuota|cekkuota)\b/i.test(text);
    if (!nbNavExact.has(lowerText) && !isNavCommand) {
      const nbStateRow = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
        .bind(`admin_state_${userId}`).first();
      if (nbStateRow?.value && nbStateRow.value.startsWith("awaiting_nb_")) {
        const handled = await handleNotebookAdminInput(env, chatId, userId, nbStateRow.value, message);
        if (handled !== false) return;
      }
      if (nbStateRow?.value && nbStateRow.value.startsWith("awaiting_cs_")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        await handleCsSaasAdminInput(env, chatId, userId, nbStateRow.value, text, "https://multimedia-ai-bot.info-sakahayang.workers.dev");
        return;
      }
    }
  }

  // 2. Tombol Menu Utama dari keyboard bawah & perintah start/menu
  if (
    text.startsWith("/start") ||
    text.startsWith("/menu") ||
    lowerText === "menu" ||
    lowerText === "/menu" ||
    lowerText === "/start" ||
    lowerText === "menu utama" ||
    lowerText === "🏠 menu utama" ||
    lowerText === "kembali ke menu utama" ||
    lowerText === "🔙 menu utama" ||
    lowerText.includes("menu utama")
  ) {
    await clearAllUserStates(env, userId);
    await sendStartMenu(env, chatId, user, admin);
    return;
  }

  // 3. Tombol Karyawan AI dari keyboard bawah
  if (
    text.startsWith("/karyawan") ||
    text.startsWith("/staff") ||
    lowerText === "karyawan ai" ||
    lowerText === "👥 karyawan ai" ||
    lowerText.includes("karyawan ai") ||
    lowerText === "karyawan"
  ) {
    await clearAllUserStates(env, userId);
    const activeRole = await getUserRole(env, userId);
    await sendStaffMenu(env, chatId, activeRole, admin);
    return;
  }

  // 4. Tombol Website & Katalog dari keyboard bawah
  if (
    text.startsWith("/website") ||
    text.startsWith("/katalog") ||
    text.startsWith("/web") ||
    lowerText === "website" ||
    lowerText === "katalog" ||
    lowerText === "website & katalog" ||
    lowerText === "🌐 website & katalog" ||
    lowerText === "🌐 website" ||
    lowerText.includes("website & katalog") ||
    lowerText.includes("website") ||
    lowerText.includes("katalog")
  ) {
    await clearAllUserStates(env, userId);
    await sendWebsitesMenu(env, chatId, admin);
    return;
  }

  // 5. Tombol Beli Kuota Pesan dari keyboard bawah
  if (
    text.startsWith("/beli") ||
    text.startsWith("/topup") ||
    lowerText === "💎 beli kuota pesan" ||
    lowerText === "beli kuota pesan" ||
    lowerText.includes("beli kuota pesan") ||
    lowerText === "💎 beli kuota" ||
    lowerText === "beli kuota" ||
    lowerText.includes("beli kuota") ||
    lowerText === "topup"
  ) {
    await clearAllUserStates(env, userId);
    await sendUserBuyQuotaMenu(env, chatId);
    return;
  }

  // 6. Tombol Cek Kuota dari keyboard bawah
  if (
    text.startsWith("/usage") ||
    text.startsWith("/kuota") ||
    text.startsWith("/cekkuota") ||
    lowerText === "📊 cek kuota" ||
    lowerText === "cek kuota" ||
    lowerText === "sisa kuota" ||
    lowerText === "kuota" ||
    lowerText.includes("cek kuota") ||
    lowerText.includes("sisa kuota")
  ) {
    await clearAllUserStates(env, userId);
    await sendUserQuotaStatus(env, chatId, userId, admin);
    return;
  }

  // 7. Tombol Chat AI dari keyboard bawah
  if (
    lowerText === "💬 chat ai" ||
    lowerText === "chat ai" ||
    lowerText === "tanya ai" ||
    lowerText.includes("chat ai")
  ) {
    await clearAllUserStates(env, userId);
    await sendChatAiMenu(env, chatId, userId, admin);
    return;
  }

  // 8. Tombol Panel Admin dari keyboard bawah
  if (
    lowerText === "👑 panel admin" ||
    lowerText === "panel admin" ||
    lowerText === "admin" ||
    lowerText === "/admin" ||
    text.startsWith("/admin") ||
    lowerText.includes("panel admin")
  ) {
    await clearAllUserStates(env, userId);
    if (admin) {
      await sendAdminMenu(env, chatId);
    } else {
      await sendText(env, chatId, "Perintah ini khusus administrator. Ketik `/claimadmin <password>` untuk klaim akses.", {
        reply_markup: {
          inline_keyboard: [[{ text: "🏠 Menu Utama", callback_data: "menu_home" }]]
        }
      });
    }
    return;
  }

  // 9. Tombol Pengaturan dari keyboard bawah
  if (
    lowerText === "⚙️ pengaturan" ||
    lowerText === "pengaturan" ||
    lowerText === "/settings" ||
    text.startsWith("/settings") ||
    lowerText.includes("pengaturan")
  ) {
    await clearAllUserStates(env, userId);
    await sendSettingsMenu(env, chatId, userId, admin);
    return;
  }

  // 10. Tombol Panduan dari keyboard bawah
  if (
    lowerText === "📖 panduan" ||
    lowerText === "panduan" ||
    lowerText === "/help" ||
    text.startsWith("/help") ||
    lowerText.includes("panduan")
  ) {
    await clearAllUserStates(env, userId);
    await sendGuideSubmenu(env, chatId, admin);
    return;
  }

  // Mode interaktif khusus Admin
  if (admin) {
    const adminStateRow = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(`admin_state_${userId}`).first();
    const adminState = adminStateRow?.value;

    if (text === "/cancel") {
      if (adminState) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        await sendText(env, chatId, "Operasi admin telah dibatalkan.");
        return;
      }
    }

    if (adminState && adminState.startsWith("awaiting_laptop_search_")) {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      await handleLaptopSearchInput(env, chatId, adminState.slice("awaiting_laptop_search_".length), text);
      return;
    }

    if (adminState && adminState.startsWith("awaiting_laptop_fsearch_")) {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      await handleLaptopFileSearchInput(env, chatId, adminState.slice("awaiting_laptop_fsearch_".length), text);
      return;
    }

    if (adminState && adminState.startsWith("awaiting_laptop_upload_")) {
      await handleLaptopUploadMediaInput(env, chatId, userId, adminState.slice("awaiting_laptop_upload_".length), message);
      return;
    }

    if (adminState && adminState.startsWith("awaiting_laptop_print_")) {
      await handleLaptopPrintMediaInput(env, chatId, userId, adminState.slice("awaiting_laptop_print_".length), message);
      return;
    }

    if (adminState && adminState.startsWith("awaiting_laptop_alias_")) {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      await handleLaptopAliasInput(env, chatId, adminState.slice("awaiting_laptop_alias_".length), text);
      return;
    }

    if (adminState && adminState.startsWith("awaiting_laptop_tunnel_")) {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      await handleLaptopTunnelInput(env, chatId, adminState.slice("awaiting_laptop_tunnel_".length), text);
      return;
    }

    if (adminState && adminState.startsWith("awaiting_wf_")) {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      await handleWebFormsAdminInput(env, chatId, userId, adminState, text, "https://multimedia-ai-bot.info-sakahayang.workers.dev");
      return;
    }

    if (adminState === "awaiting_wa_daily_add") {
      const completed = await handleWaDailyReminderInput(env, chatId, userId, text);
      if (completed) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      }
      return;
    }

    if (adminState === "awaiting_prayer_reminder_add") {
      const completed = await handlePrayerReminderInput(env, chatId, userId, text);
      if (completed) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      }
      return;
    }

    if (adminState && adminState.startsWith("awaiting_exp_")) {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      await handleExpiryAdminInput(env, chatId, userId, adminState, text);
      return;
    }

    if (adminState === "awaiting_factory_bot_token") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (text.startsWith("/cancel")) {
        await sendText(env, chatId, "Pendaftaran bot anak dibatalkan.");
        await sendAdminBotFactoryMenu(env, chatId);
        return;
      }

      const parts = text.split("|").map(s => s.trim());
      const token = parts[0];
      const botTitle = parts[1] || "";
      const systemPrompt = parts[2] || "";

      await sendText(env, chatId, "⏳ Sedang memverifikasi token dan memasang webhook Telegram...");
      try {
        const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";
        const result = await registerManagedBot(env, {
          botToken: token,
          botTitle,
          systemPrompt,
          ownerId: rawUserId
        }, workerOrigin);

        await sendText(env, chatId,
          `🎉 *BOT ANAK BERHASIL DIPRODUKSI & AKTIF!* 🚀\n\n` +
          `• *Nama Bot:* ${result.title}\n` +
          `• *Username:* [@${result.username}](https://t.me/${result.username})\n` +
          `• *Bot ID:* \`${result.id}\`\n` +
          `• *Webhook URL:* \`${result.webhookUrl}\`\n` +
          `• *Status:* 🟢 Aktif 100% di Cloudflare Workers\n\n` +
          `_Bot sudah langsung siap digunakan! Silakan buka [@${result.username}](https://t.me/${result.username}) dan klik Start untuk mencoba._`,
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: `🤖 Buka @${result.username}`, url: `https://t.me/${result.username}` }],
                [{ text: "⚙️ Kelola Pabrik Bot", callback_data: "menu_bot_factory" }]
              ]
            }
          }
        );
      } catch (e) {
        await sendText(env, chatId,
          `❌ Gagal memproduksi bot:\n${e.message}\n\nPastikan token dari @BotFather benar dan belum terdaftar.`
        );
        await sendAdminBotFactoryMenu(env, chatId);
      }
      return;
    }

    if (adminState && adminState.startsWith("awaiting_qprice_")) {
      const pkgId = adminState.replace("awaiting_qprice_", "");
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (text.startsWith("/cancel")) {
        await sendText(env, chatId, "Pengubahan harga paket kuota dibatalkan.");
        await sendAdminQuotaPricesMenu(env, chatId);
        return;
      }
      const newPrice = parseInt(text.replace(/\D/g, ""), 10);
      if (isNaN(newPrice) || newPrice < 0) {
        await sendText(env, chatId, "❌ Masukkan angka nominal harga yang valid (contoh: 15000).");
        await sendAdminQuotaPricesMenu(env, chatId);
        return;
      }
      const packages = await getQuotaPackages(env);
      const pkg = packages.find(p => String(p.id) === String(pkgId));
      if (!pkg) {
        await sendText(env, chatId, "❌ Paket tidak ditemukan.");
        await sendAdminQuotaPricesMenu(env, chatId);
        return;
      }
      pkg.price = newPrice;
      await saveQuotaPackages(env, packages);
      await sendText(env, chatId, `✅ *Harga Paket Berhasil Diperbarui!*\n\n• Paket: *${pkg.name}*\n• Kuota: *${pkg.quota} Pesan*\n• Harga Baru: *Rp ${newPrice.toLocaleString("id-ID")}*`);
      await sendAdminQuotaPricesMenu(env, chatId);
      return;
    }

    if (adminState === "awaiting_add_qpkg") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (text.startsWith("/cancel")) {
        await sendText(env, chatId, "Penambahan paket kuota dibatalkan.");
        await sendAdminQuotaPricesMenu(env, chatId);
        return;
      }
      const parts = text.split("|").map(s => s.trim());
      if (parts.length >= 3) {
        const quotaNum = parseInt(parts[0].replace(/\D/g, ""), 10);
        const priceNum = parseInt(parts[1].replace(/\D/g, ""), 10);
        const pkgName = parts[2];
        const emoji = parts[3] || "💎";
        if (quotaNum > 0 && priceNum >= 0 && pkgName) {
          const packages = await getQuotaPackages(env);
          const newId = String(quotaNum);
          const existingIdx = packages.findIndex(p => String(p.id) === newId);
          const newPkg = { id: newId, name: pkgName, quota: quotaNum, price: priceNum, emoji };
          if (existingIdx >= 0) {
            packages[existingIdx] = newPkg;
          } else {
            packages.push(newPkg);
            packages.sort((a, b) => a.quota - b.quota);
          }
          await saveQuotaPackages(env, packages);
          await sendText(env, chatId, `✅ *Paket Kuota Baru Berhasil Disimpan!*\n\n• Nama: *${pkgName}*\n• Kuota: *${quotaNum} Pesan*\n• Harga: *Rp ${priceNum.toLocaleString("id-ID")}*`);
          await sendAdminQuotaPricesMenu(env, chatId);
          return;
        }
      }
      await sendText(env, chatId, "❌ Format salah. Gunakan format:\n`<JUMLAH_KUOTA> | <HARGA> | <NAMA_PAKET>`\nContoh:\n`1000 | 100000 | Paket Bisnis 1000`");
      await sendAdminQuotaPricesMenu(env, chatId);
      return;
    }

    if (adminState === "awaiting_gemini_key") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        await handleSaveApiKey(env, chatId, text);
        return;
      }
    }

    if (adminState === "awaiting_github_token") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const test = await validateGitHubToken(text.trim(), "sakahayang-code/multimedia-ai-bot");
        if (!test.ok) {
          await sendText(env, chatId, `❌ Token GitHub ditolak atau tidak valid:\n${test.error}\n\nKetik /setghtoken lagi untuk mengulang.`);
          return;
        }
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES('github_token', ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
        `).bind(text.trim()).run();
        await sendText(env, chatId,
          `✅ *Token GitHub Berhasil Disimpan!*\n\n` +
          `• Repositori Target: \`sakahayang-code/multimedia-ai-bot\`\n` +
          `• Izin Terverifikasi: OK\n\n` +
          `Mulai sekarang seluruh dokumen arsip yang diunggah akan otomatis dicommit dan disimpan ke repositori GitHub bot ini.`
        );
        return;
      }
    }

    if (adminState === "awaiting_dp_upload") {
      if (text.startsWith("/cancel")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        await sendText(env, chatId, "Unggah berkas produk digital dibatalkan.");
        return;
      }
      if (message.document || message.photo || message.audio || message.video) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        await handleDigitalProductUpload(env, chatId, userId, message);
        return;
      }
    }

    if (adminState === "awaiting_archive_upload") {
      if (text.startsWith("/cancel")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        await sendText(env, chatId, "Unggah dokumen dibatalkan.");
        return;
      }
      if (message.document || message.photo || message.audio || message.video) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        await handleArchiveUploadMessage(env, chatId, userId, message);
        return;
      }
    }

    if (adminState === "awaiting_file_request") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (text.startsWith("/cancel")) {
        await sendText(env, chatId, "Permintaan berkas dibatalkan.");
        return;
      }
      if (text) {
        await handleAdminFileRequest(env, chatId, userId, text);
        return;
      }
    }

    if (adminState === "awaiting_daily_limit") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const num = parseInt(text, 10);
        if (isNaN(num) || num < 1 || num > 100000) {
          await sendText(env, chatId, "❌ Masukkan angka kuota yang valid (antara 1 sampai 100000). Contoh: 50\nKetik /setkuota lagi untuk mengulang.");
          return;
        }
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES('daily_limit', ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
        `).bind(String(num)).run();
        await sendText(env, chatId,
          `✅ Kuota harian pengguna non-admin berhasil diatur ke ${num} pesan/hari!\n\n` +
          `Semua pengguna selain admin kini dibatasi maksimal ${num} pesan per hari. Anda dapat mengeceknya dengan /getkuota atau mengembalikannya ke default dengan /resetkuota.`
        );
        await sendAdminUserQuotaMenu(env, chatId, 1);
        return;
      }
    }

    if (adminState && adminState.startsWith("awaiting_user_quota_")) {
      const targetId = adminState.replace("awaiting_user_quota_", "");
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (text.startsWith("/cancel")) {
        await sendText(env, chatId, "Pengaturan kuota khusus dibatalkan.");
        await sendUserQuotaDetailMenu(env, chatId, targetId);
        return;
      }
      const res = await setUserCustomLimit(env, targetId, text.trim());
      if (!res.ok) {
        await sendText(env, chatId, `❌ ${res.error}\nKetik /cancel untuk membatalkan.`);
        return;
      }
      const limitDesc = res.limit === "unlimited" ? "👑 Unlimited (Tanpa Batas)" : `${res.limit} pesan/hari`;
      await sendText(env, chatId, `✅ Kuota khusus pengguna ID \`${targetId}\` berhasil disimpan ke: *${limitDesc}*.`);
      await sendUserQuotaDetailMenu(env, chatId, targetId);
      return;
    }

    if (adminState === "awaiting_website_main") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        let targetUrl = text.trim();
        if (!/^https?:\/\//i.test(targetUrl)) targetUrl = "https://" + targetUrl;
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES('website_main', ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
        `).bind(targetUrl).run();
        await sendText(env, chatId, `✅ Website Utama berhasil diperbarui:\n${targetUrl}`);
        await sendAdminWebsitesMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_website_catalog") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        let targetUrl = text.trim();
        if (!/^https?:\/\//i.test(targetUrl)) targetUrl = "https://" + targetUrl;
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES('website_catalog', ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
        `).bind(targetUrl).run();
        await sendText(env, chatId, `✅ Website Katalog berhasil diperbarui:\n${targetUrl}`);
        await sendAdminWebsitesMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_admin_password") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const newPass = text.trim();
        if (newPass.length < 12) {
          await sendText(env, chatId, "❌ Sandi minimal 12 karakter.\nKetik /setpass lagi untuk mencoba.");
          return;
        }
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES('admin_password', ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
        `).bind(newPass).run();
        const urls = await getAdminDashboardUrls(env);
        await sendText(env, chatId,
          "✅ *Sandi Administrator Berhasil Diperbarui!*\n\n" +
          `🌐 *Dashboard:* ${urls.baseUrl}\n` +
          "👤 *Username:* `Multimediatama Ai Bot` (Otomatis terisi)\n" +
          "🔐 Sandi baru tersimpan. Nilainya tidak ditampilkan kembali demi keamanan.\n\n" +
          "Gunakan kredensial ini untuk login ke dashboard web:",
          {
            reply_markup: {
              inline_keyboard: [
                [{ text: "🖥️ Buka Dashboard Web", url: urls.baseUrl }],
                [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
              ]
            }
          }
        );
        return;
      }
    }

    if (adminState === "awaiting_abm_creds") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const parts = text.trim().split(/\s+/);
        if (parts.length < 2) {
          await sendText(env, chatId,
            "❌ *Format Salah!*\n\n" +
            "Harap kirimkan dengan format: `<username> <password>` (dipisahkan spasi).\n" +
            "Contoh:\n`10203040 rahasia123`\n\n" +
            "Ketik /abm untuk mengulang.",
            { parse_mode: "Markdown" }
          );
          return;
        }

        const inputUser = parts[0].trim();
        const inputPass = parts.slice(1).join(" ").trim();

        await sendText(env, chatId, "⏳ Menguji login ke Dashboard ABM Kemendikdasmen...");
        const loginRes = await loginAbm(env, inputUser, inputPass);
        if (!loginRes.ok) {
          await sendText(env, chatId,
            `❌ *Login Gagal!*\n\n` +
            `Keterangan: ${loginRes.error}\n\n` +
            "Periksa kembali username dan password Anda, lalu coba lagi di /abm.",
            { parse_mode: "Markdown" }
          );
          return;
        }

        await sendText(env, chatId,
          `🎉 *Akun Operator ABM Berhasil Terhubung!*\n\n` +
          `🏫 *Sekolah:* ${loginRes.schoolName}\n` +
          `👤 *Username:* \`${inputUser}\`\n\n` +
          "✅ Bot sekarang dapat mengambil nomor token secara otomatis saat ada guru/pengawas yang meminta di WhatsApp.",
          { parse_mode: "Markdown" }
        );
        await sendAdminAbmMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_wa_url") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const parts = text.split(/\s+/);
        const inputUrl = parts[0].trim();
        const inputSecret = parts[1] ? parts.slice(1).join(" ").trim() : undefined;

        if (!/^https?:\/\//i.test(inputUrl)) {
          await sendText(env, chatId,
            "⚠️ URL tidak valid. Pastikan dimulai dengan http:// atau https://\n\nContoh: `https://my-wa.up.railway.app`",
            {
              reply_markup: {
                inline_keyboard: [
                  [{ text: "🔄 Coba Lagi", callback_data: "wa_set_url_prompt" }],
                  [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
                ]
              }
            }
          );
          return;
        }

        await setWaGatewayConfig(env, inputUrl, inputSecret);
        await sendText(env, chatId,
          "✅ *URL WhatsApp Gateway Berhasil Disimpan!*\n\n" +
          `🌐 URL: \`${inputUrl}\`\n` +
          `🔐 Secret: \`${inputSecret ? maskKey(inputSecret) : "(tetap / default)"}\`\n\n` +
          "Memeriksa status gateway sekarang...",
          {
            reply_markup: {
              inline_keyboard: [
                [{ text: "📷 Scan QR Code", callback_data: "wa_scan_qr" }],
                [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
              ]
            }
          }
        );
        return;
      }
    }

    if (adminState === "awaiting_wa_keyword_add") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        let parts = text.split("|");
        if (parts.length < 2 && text.includes("\n")) {
          parts = text.split("\n");
        }
        if (parts.length < 2) {
          await sendText(env, chatId,
            "⚠️ Format tidak valid.\n\nHarap gunakan format:\n`<kata_kunci> | <jawaban>`\n\nContoh 1 (Teks tetap):\n`Assalamualaikum | Waalaikumussalam`\n\nContoh 2 (AI Gemini):\n`Tanya ai | [AI]`",
            {
              parse_mode: "Markdown",
              reply_markup: {
                inline_keyboard: [
                  [{ text: "➕ Coba Tambah Lagi", callback_data: "wa_add_keyword" }],
                  [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }]
                ]
              }
            }
          );
          return;
        }

        const keyword = parts[0].trim();
        const reply = parts.slice(1).join("|").trim();

        if (!keyword || !reply) {
          await sendText(env, chatId, "⚠️ Kata kunci dan jawaban tidak boleh kosong.");
          return;
        }

        const keywords = await getWaKeywords(env);
        const existingIdx = keywords.findIndex(k => k.keyword.toLowerCase() === keyword.toLowerCase());
        if (existingIdx >= 0) {
          keywords[existingIdx].reply = reply;
        } else {
          keywords.push({ keyword, reply });
        }
        await setWaKeywords(env, keywords);

        const isAi = reply.toUpperCase() === "[AI]";
        await sendText(env, chatId,
          "✅ *Kata Kunci WhatsApp Berhasil Disimpan!*\n\n" +
          `🔑 Kata Kunci: \`${keyword}\`\n` +
          `💬 Jawaban: ${isAi ? "🤖 _[Dijawab AI Gemini]_" : `"${reply}"`}\n\n` +
          "Kini bot akan menggunakan aturan ini saat ada pesan masuk di WhatsApp.",
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "➕ Tambah Kata Kunci Lagi", callback_data: "wa_add_keyword" }],
                [{ text: "📝 Lihat Daftar Kata Kunci", callback_data: "wa_manage_keywords" }],
                [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
              ]
            }
          }
        );
        return;
      }
    }

    if (adminState === "awaiting_wa_disclaimer") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const trimmed = text.trim();
        await setWaAiDisclaimer(env, trimmed);
        const isOff = ["off", "none", "false", "0"].includes(trimmed.toLowerCase());
        await sendText(env, chatId,
          isOff
            ? "✅ *Keterangan otomatis balasan AI WhatsApp dinonaktifkan.*"
            : `✅ *Keterangan otomatis AI WhatsApp berhasil diperbarui!*\n\n${trimmed}`,
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }],
                [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
              ]
            }
          }
        );
        return;
      }
    }

    if (adminState && adminState.startsWith("awaiting_wa_keyword_edit_")) {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const idx = parseInt(adminState.replace("awaiting_wa_keyword_edit_", ""), 10);
        let parts = text.split("|");
        if (parts.length < 2 && text.includes("\n")) {
          parts = text.split("\n");
        }
        if (parts.length < 2) {
          await sendText(env, chatId,
            "⚠️ Format tidak valid.\n\nHarap gunakan format:\n`<kata_kunci> | <jawaban>`\n\nContoh:\n`TOKEN ABM | Token baru adalah XYZ`\n\nKetik /cancel untuk membatalkan.",
            {
              parse_mode: "Markdown",
              reply_markup: {
                inline_keyboard: [
                  [{ text: "✏️ Coba Edit Lagi", callback_data: `wa_edit_kw_${idx}` }],
                  [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }]
                ]
              }
            }
          );
          return;
        }

        const newKeyword = parts[0].trim();
        const newReply = parts.slice(1).join("|").trim();

        if (!newKeyword || !newReply) {
          await sendText(env, chatId, "⚠️ Kata kunci dan jawaban tidak boleh kosong.");
          return;
        }

        const keywords = await getWaKeywords(env);
        if (idx >= 0 && idx < keywords.length) {
          const oldKeyword = keywords[idx].keyword;
          keywords[idx] = { keyword: newKeyword, reply: newReply };
          await setWaKeywords(env, keywords);

          const isAi = newReply.toUpperCase() === "[AI]";
          await sendText(env, chatId,
            "✅ *Kata Kunci WhatsApp Berhasil Diperbarui!*\n\n" +
            `🔑 Kata Kunci: \`${newKeyword}\` ${oldKeyword.toLowerCase() !== newKeyword.toLowerCase() ? `_(diubah dari \`${oldKeyword}\`)_` : ""}\n` +
            `💬 Jawaban: ${isAi ? "🤖 _[Dijawab AI Gemini]_" : `"${newReply}"`}\n\n` +
            "Perubahan langsung aktif di WhatsApp.",
            {
              parse_mode: "Markdown",
              reply_markup: {
                inline_keyboard: [
                  [{ text: "✏️ Edit Kata Kunci Lain", callback_data: "wa_edit_keyword_prompt" }],
                  [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }],
                  [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
                ]
              }
            }
          );
        } else {
          await sendText(env, chatId, "⚠️ Kata kunci yang ingin diedit tidak ditemukan.");
          await sendAdminWaKeywordsMenu(env, chatId);
        }
        return;
      }
    }

    if (adminState === "awaiting_wa_add_doc_num") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        let parts = text.split("|");
        if (parts.length < 2 && text.includes("\n")) {
          parts = text.split("\n");
        }
        const phoneRaw = parts[0].trim();
        const nameRaw = parts[1] ? parts.slice(1).join("|").trim() : "Pengguna";

        const cleanPhone = normalizePhoneNumber(phoneRaw);
        if (!cleanPhone || cleanPhone.length < 8) {
          await sendText(env, chatId,
            "⚠️ Nomor telepon tidak valid.\nHarap masukkan minimal 8 digit nomor HP yang benar (contoh: `081234567890` atau `6281234567890`).",
            {
              parse_mode: "Markdown",
              reply_markup: {
                inline_keyboard: [
                  [{ text: "➕ Coba Tambah Lagi", callback_data: "wa_add_doc_num" }],
                  [{ text: "🔐 Menu Izin Dokumen", callback_data: "wa_doc_access_menu" }]
                ]
              }
            }
          );
          return;
        }

        const allowed = await getWaDocAllowedNumbers(env);
        const existingIdx = allowed.findIndex(item => item.phone === cleanPhone);
        if (existingIdx >= 0) {
          allowed[existingIdx].name = nameRaw;
        } else {
          allowed.push({ phone: cleanPhone, name: nameRaw });
        }
        await setWaDocAllowedNumbers(env, allowed);

        await sendText(env, chatId,
          "✅ *Izin Akses Dokumen WhatsApp Berhasil Disimpan!*\n\n" +
          `📱 Nomor: \`+${cleanPhone}\`\n` +
          `👤 Nama: *${nameRaw}*\n\n` +
          "Nomor ini sekarang diizinkan untuk mencari, meminta, dan mengunduh berkas fisik arsip dokumen bot di WhatsApp.",
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "➕ Tambah Nomor Lain", callback_data: "wa_add_doc_num" }],
                [{ text: "🔐 Lihat Daftar Izin", callback_data: "wa_doc_access_menu" }],
                [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
              ]
            }
          }
        );
        return;
      }
    }

    if (adminState === "awaiting_add_website") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        let name = "";
        let url = "";
        if (text.includes("|")) {
          const parts = text.split("|");
          name = parts[0].trim();
          url = parts.slice(1).join("|").trim();
        } else if (text.includes(" - ")) {
          const parts = text.split(" - ");
          name = parts[0].trim();
          url = parts.slice(1).join(" - ").trim();
        } else {
          const words = text.split(/\s+/);
          const lastWord = words[words.length - 1];
          if (/^https?:\/\//i.test(lastWord) || lastWord.includes(".")) {
            url = lastWord;
            name = words.slice(0, -1).join(" ").trim();
          }
        }

        if (!name || !url) {
          await sendText(env, chatId,
            "❌ Format tidak sesuai. Gunakan format:\n`<Nama Website> | <URL>`\n\nContoh:\n`Toko Shopee | https://shopee.co.id/toko-kami`\n\nKetik /tambahweb lagi untuk mencoba."
          );
          return;
        }

        const res = await addOtherWebsite(env, name, url);
        await sendText(env, chatId,
          `✅ *Website Berhasil Ditambahkan!*\n\n` +
          `• Nama Website: *${res.item.name}*\n` +
          `• Alamat URL: ${res.item.url}\n\n` +
          `Website ini kini otomatis tampil di menu Daftar Website untuk seluruh pengguna.`
        );
        await sendAdminWebsitesMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_dana_num") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const cleanNum = text.replace(/[^0-9+]/g, "").trim();
        if (cleanNum && cleanNum.length >= 8) {
          await setDanaConfig(env, cleanNum, null);
          await sendText(env, chatId, `✅ *Nomor Akun DANA Berhasil Diperbarui:*\n\`${cleanNum}\``);
        } else {
          await sendText(env, chatId, "❌ Nomor HP tidak valid. Masukkan minimal 8 digit angka.");
        }
        await sendAdminDanaMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_dana_name") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const cleanName = text.trim();
        if (cleanName && cleanName.length >= 2) {
          await setDanaConfig(env, null, cleanName);
          await sendText(env, chatId, `✅ *Nama Penerima DANA Berhasil Diperbarui:*\n*${cleanName}*`);
        } else {
          await sendText(env, chatId, "❌ Nama tidak valid.");
        }
        await sendAdminDanaMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_modem_host") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        let raw = text.trim();
        let protoPatch;
        let portPatch;
        if (/^https:\/\//i.test(raw)) protoPatch = "https";
        else if (/^http:\/\//i.test(raw)) protoPatch = "http";
        raw = raw.replace(/^https?:\/\//i, "").split("/")[0].trim();
        if (raw.includes(":")) {
          const [h, p] = raw.split(":");
          raw = h.trim();
          if (p && /^\d{1,5}$/.test(p.trim())) portPatch = p.trim();
        }
        if (raw && raw.length >= 3) {
          const patch = { host: raw };
          if (protoPatch) patch.protocol = protoPatch;
          if (portPatch) patch.port = portPatch;
          await setModemConfig(env, patch);
          await sendText(env, chatId, `✅ *Alamat IP Modem Berhasil Disimpan:* \`${raw}\`${portPatch ? ` (port ${portPatch})` : ""}`, { parse_mode: "Markdown" });
        } else {
          await sendText(env, chatId, "❌ Alamat IP/host tidak valid. Contoh: `192.168.1.1`", { parse_mode: "Markdown" });
        }
        await sendAdminModemSettingsMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_modem_user") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const cleanUser = text.trim();
        if (cleanUser.length >= 1) {
          await setModemConfig(env, { username: cleanUser });
          await sendText(env, chatId, `✅ *Username Login Modem Disimpan:* \`${cleanUser}\``, { parse_mode: "Markdown" });
        } else {
          await sendText(env, chatId, "❌ Username tidak boleh kosong.");
        }
        await sendAdminModemSettingsMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_modem_pass") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        if (text.length >= 1) {
          await setModemConfig(env, { password: text });
          try {
            if (message?.message_id) {
              await telegram(env, "deleteMessage", { chat_id: chatId, message_id: message.message_id });
            }
          } catch {}
          await sendText(env, chatId, "✅ *Password Login Modem Berhasil Disimpan Aman di D1!* (tersembunyi)", { parse_mode: "Markdown" });
        } else {
          await sendText(env, chatId, "❌ Password tidak boleh kosong.");
        }
        await sendAdminModemSettingsMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_modem_port") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const lower = text.trim().toLowerCase();
        if (lower === "default" || lower === "-" || lower === "0" || lower === "kosong") {
          await setModemConfig(env, { port: "" });
          await sendText(env, chatId, "✅ *Port Modem Direset ke Default (80/443).*", { parse_mode: "Markdown" });
        } else {
          const portNum = parseInt(lower.replace(/\D/g, ""), 10);
          if (portNum >= 1 && portNum <= 65535) {
            await setModemConfig(env, { port: String(portNum) });
            await sendText(env, chatId, `✅ *Port Modem Berhasil Diatur:* \`${portNum}\``, { parse_mode: "Markdown" });
          } else {
            await sendText(env, chatId, "❌ Port tidak valid. Masukkan angka 1–65535 atau ketik `default`.", { parse_mode: "Markdown" });
          }
        }
        await sendAdminModemSettingsMenu(env, chatId);
        return;
      }
    }

    if (adminState && adminState.startsWith("awaiting_cctv_quick_auth:")) {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const metaRaw = adminState.slice("awaiting_cctv_quick_auth:".length);
        const [ip, brand, port, onvifPort] = metaRaw.split("|");
        const parts = text.split("|").map(s => s.trim());
        const camName = (parts[0] || `CCTV ${ip}`).slice(0, 40);
        const username = parts[1] || "";
        const password = parts[2] || "";
        const cfg = await getCctvConfig(env);
        const existingIdx = cfg.cameras.findIndex(c => c.host === ip);
        const camObj = {
          id: existingIdx >= 0 ? cfg.cameras[existingIdx].id : `c_${Date.now().toString(36).slice(-5)}`,
          name: camName,
          brand: brand || "auto",
          host: ip,
          port: port || "554",
          onvifPort: onvifPort || "",
          username,
          password,
          rtspUrl: "",
          snapshotUrl: "",
          patrol: true
        };
        if (existingIdx >= 0) cfg.cameras[existingIdx] = camObj;
        else cfg.cameras.push(camObj);
        await saveCctvConfig(env, cfg);
        await syncCctvPatrolToGateway(env).catch(() => {});
        await sendText(env, chatId,
          `✅ *Kamera CCTV Berhasil Dipasang!*\n\n` +
          `• Nama: *${escapeRadarMd(camObj.name)}*\n` +
          `• IP: \`${camObj.host}\` (${escapeRadarMd(CCTV_BRAND_LABELS[camObj.brand] || camObj.brand)})\n` +
          `• Akun: \`${username || "(tanpa login)"}\`\n\n` +
          `Langsung coba ambil foto di bawah ini:`,
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "📸 Tes Foto Sekarang", callback_data: `cctv_snap_${camObj.id}` }, { text: "🧠 Tes Foto + AI", callback_data: `cctv_ai_${camObj.id}` }],
                [{ text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]
              ]
            }
          }
        );
        return;
      }
    }

    if (adminState === "awaiting_cctv_manual_add") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const parts = text.split("|").map(s => s.trim());
        if (parts.length < 2) {
          await sendText(env, chatId, "❌ Format kurang lengkap. Gunakan `Nama | IP | Username | Password | Merek` atau `Nama | rtsp://...`.", { parse_mode: "Markdown" });
          await sendAdminCctvMenu(env, chatId);
          return;
        }
        const camName = (parts[0] || "CCTV Baru").slice(0, 40);
        const target = parts[1];
        let host = "";
        let rtspUrl = "";
        let snapshotUrl = "";
        let port = "554";
        let username = parts[2] || "";
        let password = parts[3] || "";
        let brand = (parts[4] || "auto").toLowerCase();

        if (/^rtsps?:\/\//i.test(target)) {
          rtspUrl = target;
          try {
            const u = new URL(target);
            host = u.hostname;
            port = u.port || "554";
            if (!username && u.username) username = decodeURIComponent(u.username);
            if (!password && u.password) password = decodeURIComponent(u.password);
          } catch {}
        } else if (/^https?:\/\//i.test(target)) {
          snapshotUrl = target;
          try {
            const u = new URL(target);
            host = u.hostname;
            port = u.port || "80";
            if (!username && u.username) username = decodeURIComponent(u.username);
            if (!password && u.password) password = decodeURIComponent(u.password);
          } catch {}
        } else {
          const hp = target.replace(/^https?:\/\//i, "").replace(/^rtsps?:\/\//i, "").split("/")[0].split(":");
          host = hp[0];
          if (hp[1]) port = hp[1];
        }

        if (!CCTV_BRAND_LABELS[brand]) brand = "auto";
        const cfg = await getCctvConfig(env);
        const camObj = {
          id: `c_${Date.now().toString(36).slice(-5)}`,
          name: camName,
          brand,
          host,
          port,
          onvifPort: "",
          username,
          password,
          rtspUrl,
          snapshotUrl,
          patrol: true
        };
        cfg.cameras.push(camObj);
        await saveCctvConfig(env, cfg);
        await syncCctvPatrolToGateway(env).catch(() => {});
        await sendText(env, chatId,
          `✅ *Kamera CCTV Berhasil Ditambahkan!*\n\n` +
          `• Nama: *${escapeRadarMd(camObj.name)}*\n` +
          `• Target: \`${escapeRadarMd(camObj.host || camObj.rtspUrl || camObj.snapshotUrl)}\`\n` +
          `• Merek: *${escapeRadarMd(CCTV_BRAND_LABELS[camObj.brand] || camObj.brand)}*`,
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "📸 Tes Foto Sekarang", callback_data: `cctv_snap_${camObj.id}` }, { text: "🧠 Tes Foto + AI", callback_data: `cctv_ai_${camObj.id}` }],
                [{ text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]
              ]
            }
          }
        );
        return;
      }
    }

    if (adminState && adminState.startsWith("awaiting_radar_reply_")) {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const alertId = parseInt(adminState.slice("awaiting_radar_reply_".length), 10);
        await ensureWaRadarTable(env);
        const alert = alertId ? await env.DB.prepare("SELECT * FROM wa_radar_alerts WHERE id=?").bind(alertId).first() : null;
        if (!alert) {
          await sendText(env, chatId, "⚠️ Data pesan WhatsApp asal tidak ditemukan.");
          return;
        }
        const replyBody = text.trim();
        if (!replyBody) {
          await sendText(env, chatId, "❌ Balasan tidak boleh kosong.");
          return;
        }
        await sendText(env, chatId, `📤 Mengirim balasan ke *${escapeRadarMd(alert.chat_name || alert.sender_name)}*...`, { parse_mode: "Markdown" });
        const sendRes = await sendWaDirectReply(env, alert.session_id, alert.chat_jid, replyBody);
        if (sendRes.ok) {
          await env.DB.prepare("UPDATE wa_radar_alerts SET replied=1 WHERE id=?").bind(alertId).run();
          await sendText(env, chatId,
            `✅ *Balasan Berhasil Terkirim ke WhatsApp!*\n\n` +
            `• Tujuan: *${escapeRadarMd(alert.chat_name || alert.sender_name)}*\n` +
            `• Pesan: _${escapeRadarMd(replyBody)}_`,
            {
              parse_mode: "Markdown",
              reply_markup: { inline_keyboard: [[{ text: "✍️ Balas Lagi", callback_data: `radar_reply_${alertId}` }, { text: "🎯 Menu Radar WA", callback_data: "menu_wa_radar" }]] }
            }
          );
        } else {
          await sendText(env, chatId, `⚠️ Gagal mengirim balasan ke WhatsApp: ${sendRes.error}`);
        }
        return;
      }
    }

    if (adminState === "awaiting_radar_rules") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const lower = text.trim().toLowerCase();
        if (lower === "hapus" || lower === "reset" || lower === "-") {
          await setWaRadarConfig(env, { customRules: "" });
          await sendText(env, chatId, "✅ Kriteria AI kustom dihapus (kembali ke mode pintar otomatis).");
        } else {
          await setWaRadarConfig(env, { customRules: text.trim() });
          await sendText(env, chatId, `✅ *Kriteria Filter AI Kustom Disimpan:*\n_${escapeRadarMd(text.trim())}_`, { parse_mode: "Markdown" });
        }
        await sendAdminWaRadarSettingsMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_radar_keywords") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const lower = text.trim().toLowerCase();
        if (lower === "hapus" || lower === "reset" || lower === "-") {
          await setWaRadarConfig(env, { priorityKeywords: [] });
          await sendText(env, chatId, "✅ Kata kunci prioritas AI Radar dikosongkan.");
        } else {
          const list = text.split(/[,\n]+/).map(s => s.trim()).filter(Boolean);
          await setWaRadarConfig(env, { priorityKeywords: list });
          await sendText(env, chatId, `✅ *Kata Kunci Prioritas Disimpan (${list.length}):*\n\`${escapeRadarMd(list.join(", "))}\``, { parse_mode: "Markdown" });
        }
        await sendAdminWaRadarSettingsMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_radar_vip") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const lower = text.trim().toLowerCase();
        if (lower === "hapus" || lower === "reset" || lower === "-") {
          await setWaRadarConfig(env, { vipChats: [] });
          await sendText(env, chatId, "✅ Daftar kontak/grup VIP dikosongkan.");
        } else {
          const list = text.split(/[,\n]+/).map(s => s.trim()).filter(Boolean);
          await setWaRadarConfig(env, { vipChats: list });
          await sendText(env, chatId, `✅ *Daftar VIP Disimpan (${list.length}):*\n\`${escapeRadarMd(list.join(", "))}\``, { parse_mode: "Markdown" });
        }
        await sendAdminWaRadarSettingsMenu(env, chatId);
        return;
      }
    }

    if (adminState === "awaiting_radar_test") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const cfg = await getWaRadarConfig(env);
        const sample = text.trim();
        await sendText(env, chatId, "🧪 Menguji contoh pesan melalui filter 2-lapis + Gemini AI...");
        const noise = isTrivialWaNoise(sample);
        if (noise) {
          await sendText(env, chatId,
            `🧪 *Hasil Simulasi AI Radar:*\n\n` +
            `• Keputusan: ⚪ *DIABAIKAN (Pra-Filter Cepat)*\n` +
            `• Alasan: Pesan terdeteksi obrolan pendek/basa-basi sehingga langsung disaring hemat kuota tanpa memanggil AI.`,
            {
              parse_mode: "Markdown",
              reply_markup: { inline_keyboard: [[{ text: "🧪 Uji Pesan Lain", callback_data: "radar_test_prompt" }, { text: "🔙 Pengaturan Radar", callback_data: "radar_settings_menu" }]] }
            }
          );
          return;
        }
        const v = await analyzeWaMessageForRadar(env, {
          sourceType: "group",
          chatName: "Grup Simulasi",
          senderName: "Pengirim Simulasi",
          senderPhone: "",
          text: sample,
          hasImage: false,
          isVip: false,
          matchedKeywords: (cfg.priorityKeywords || []).filter(kw => sample.toLowerCase().includes(kw.toLowerCase()))
        }, cfg);

        const badge = !v || !v.is_important ? "⚪ DIABAIKAN" : (v.urgency === "critical" ? "🔴 MENDESAK (LOLOS)" : (v.urgency === "important" ? "🟠 PENTING (LOLOS)" : "🟡 INFO"));
        await sendText(env, chatId,
          `🧪 *Hasil Simulasi AI Radar:*\n\n` +
          `• Keputusan: *${badge}*\n` +
          `• Kategori: *${escapeRadarMd(v?.category || "-")}*\n` +
          `• Intisari AI: ${escapeRadarMd(v?.summary || "-")}\n` +
          `• Alasan: _${escapeRadarMd(v?.reason || "-")}_` +
          (v?.suggested_reply ? `\n• Saran Balasan: \`${v.suggested_reply.replace(/`/g, "'")}\`` : ""),
          {
            parse_mode: "Markdown",
            reply_markup: { inline_keyboard: [[{ text: "🧪 Uji Pesan Lain", callback_data: "radar_test_prompt" }, { text: "🔙 Pengaturan Radar", callback_data: "radar_settings_menu" }]] }
          }
        );
        return;
      }
    }

    if (adminState === "awaiting_trans_custom_date") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (text.startsWith("/cancel")) {
        await sendText(env, chatId, "Pencarian transaksi dibatalkan.");
        await sendAdminTransactionFilterMenu(env, chatId);
        return;
      }
      const range = parseDateRangeInput(text);
      if (!range) {
        await sendText(env, chatId,
          "❌ *Format Tanggal Tidak Dikenali*\n\n" +
          "Harap masukkan format tanggal yang valid:\n" +
          "• `YYYY-MM-DD s/d YYYY-MM-DD` (contoh: `2026-11-01 s/d 2026-11-29`)\n" +
          "• `DD-MM-YYYY s/d DD-MM-YYYY` (contoh: `01-11-2026 s/d 29-11-2026`)\n" +
          "• Atau satu tanggal tertentu: `2026-11-29`",
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "🔄 Coba Input Lagi", callback_data: "trans_filter_custom_prompt" }],
                [{ text: "🔍 Menu Filter Tanggal", callback_data: "trans_filter_menu" }]
              ]
            }
          }
        );
        return;
      }
      await sendFilteredTransactionsList(env, chatId, range.startDate, range.endDate, `${range.startDate} s/d ${range.endDate}`, 1);
      return;
    }

    if (adminState === "awaiting_doku_invoice") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const parts = text.split(/\s+/);
        if (parts.length >= 2) {
          const target = parts[0].trim();
          const amount = parseInt(parts[1].replace(/\D/g, ""), 10);
          const desc = parts.slice(2).join(" ").trim() || "Tagihan Pembayaran";

          if (amount > 0) {
            const invoiceNumber = `INV-M-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
            const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";
            const dokuResult = await createDokuPaymentInvoice(env, {
              invoiceNumber,
              amount,
              customerName: target,
              customerPhone: target,
              description: desc,
              callbackUrl: `${workerOrigin}/payment/success?inv=${encodeURIComponent(invoiceNumber)}`
            }, workerOrigin);

            await env.DB.prepare(`
              INSERT INTO transactions (id, invoice_number, user_id, platform, customer_name, customer_phone, amount, status, transaction_type, items_json, payment_url)
              VALUES (?, ?, ?, 'manual', ?, ?, ?, 'PENDING', 'INVOICE', ?, ?)
            `).bind(
              crypto.randomUUID(),
              invoiceNumber,
              target,
              target,
              target,
              amount,
              JSON.stringify({ description: desc }),
              dokuResult.paymentUrl
            ).run();

            let waSent = false;
            if (/^\+?[0-9]{9,15}$/.test(target.replace(/\D/g, ""))) {
              const danaConfig = await getDanaConfig(env);
              const waMsg =
                `🧾 *TAGIHAN PEMBAYARAN RESMI* 🧾\n\n` +
                `Halo Kak! Anda menerima tagihan pembayaran:\n` +
                `• *Keterangan:* ${desc}\n` +
                `• *Total Tagihan:* *Rp ${amount.toLocaleString("id-ID")}*\n` +
                `• *No. Invoice:* \`${invoiceNumber}\`\n\n` +
                `━━━━━━━━━━━━━━━━━━\n` +
                `📱 *TRANSFER DANA (VERIFIKASI AI INSTAN)*\n` +
                `Kirim langsung ke akun DANA:\n` +
                `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
                `• *Atas Nama:* *${danaConfig.name}*\n` +
                `• *Nominal:* *Rp ${amount.toLocaleString("id-ID")}*\n\n` +
                `📸 Kirim bukti transfer ke chat ini untuk verifikasi\n\n` +
                `_Setelah bukti transfer diverifikasi oleh AI, status tagihan Anda akan langsung diperbarui._`;
              waSent = await sendWaText(env, target, waMsg);
            }

            await sendText(env, chatId,
              `🧾 *Tagihan Pembayaran Berhasil Dibuat!*\n\n` +
              `• *No. Invoice:* \`${invoiceNumber}\`\n` +
              `• *Tujuan:* \`${target}\`\n` +
              `• *Nominal:* *Rp ${amount.toLocaleString("id-ID")}*\n` +
              `• *Keterangan:* ${desc}\n` +
              `• *Link Pembayaran:* ${dokuResult.paymentUrl}\n\n` +
              (waSent ? `✅ Tagihan juga telah otomatis terkirim ke WhatsApp \`+${target}\`!` : `💡 Anda dapat membagikan link pembayaran di atas kepada pelanggan Anda.`),
              {
                reply_markup: {
                  inline_keyboard: [
                    [{ text: "💳 Buka Halaman Bayar", url: dokuResult.paymentUrl }],
                    [{ text: "💳 Menu Pembayaran Multimediatama", callback_data: "menu_payment" }]
                  ]
                }
              }
            );
            return;
          }
        }
        await sendText(env, chatId, "❌ Format salah. Gunakan format:\n`<Nomor HP / Target> <Nominal> <Keterangan>`\nContoh: `08123456789 50000 Pembayaran Kaos`");
        return;
      }
    }

    if (adminState === "awaiting_dp_add") {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      if (!text.startsWith("/cancel")) {
        const parts = text.split("|").map(s => s.trim());
        if (parts.length >= 3) {
          const code = parts[0].toUpperCase();
          const name = parts[1];
          const fileUrl = parts[2];
          const template = parts[3] || "";
          
          await ensureDigitalProductsTable(env);
          await env.DB.prepare(`
            INSERT INTO digital_products (id, product_code, product_name, file_url, message_template, direct_send, updated_at)
            VALUES (?, ?, ?, ?, ?, 1, datetime('now'))
            ON CONFLICT(product_code) DO UPDATE SET
              product_name = excluded.product_name,
              file_url = excluded.file_url,
              message_template = excluded.message_template,
              updated_at = datetime('now')
          `).bind(crypto.randomUUID(), code, name, fileUrl, template).run();

          await sendText(env, chatId,
            `✅ *Produk Digital Berhasil Disimpan!*\n\n` +
            `• *Kode Produk:* \`${code}\`\n` +
            `• *Nama Produk:* *${name}*\n` +
            `• *URL Unduhan:* ${fileUrl}\n` +
            (template ? `• *Petunjuk:* _${template}_\n\n` : "\n") +
            `Setiap pelanggan yang membeli produk ini di katalog WhatsApp atau menerima tagihan dengan nama/kode tersebut akan otomatis dikirimi berkas fisik dan link download begitu pembayaran LUNAS!`,
            {
              reply_markup: {
                inline_keyboard: [
                  [{ text: "📤 Test Kirim ke WA", callback_data: "dp_test_send_prompt" }],
                  [{ text: "📋 Lihat Semua Produk", callback_data: "dp_list_all" }],
                  [{ text: "🔙 Menu Produk Digital", callback_data: "menu_digital_products" }]
                ]
              }
            }
          );
          return;
        } else {
          await sendText(env, chatId,
            `❌ Format belum lengkap. Gunakan format:\n\`<KODE> | <NAMA_PRODUK> | <URL_DOWNLOAD> | [PETUNJUK]\`\n\nContoh:\n\`PROSNAP | PROSNAP SMART STUDIO | https://example.com/prosnap.zip | Silakan instal aplikasi dan masukkan lisensi.\``
          );
          return;
        }
      }
    }

  }

  // Perintah Tagihan Multimediatama (/tagih)
  if (text.startsWith("/tagih")) {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length >= 3) {
      const target = parts[1].trim();
      const amount = parseInt(parts[2].replace(/\D/g, ""), 10);
      const desc = parts.slice(3).join(" ").trim() || "Tagihan Pembayaran";

      if (amount > 0) {
        const invoiceNumber = `INV-M-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
        const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";
        const dokuResult = await createDokuPaymentInvoice(env, {
          invoiceNumber,
          amount,
          customerName: target,
          customerPhone: target,
          description: desc,
          callbackUrl: `${workerOrigin}/payment/success?inv=${encodeURIComponent(invoiceNumber)}`
        }, workerOrigin);

        await env.DB.prepare(`
          INSERT INTO transactions (id, invoice_number, user_id, platform, customer_name, customer_phone, amount, status, transaction_type, items_json, payment_url)
          VALUES (?, ?, ?, 'manual', ?, ?, ?, 'PENDING', 'INVOICE', ?, ?)
        `).bind(
          crypto.randomUUID(),
          invoiceNumber,
          target,
          target,
          target,
          amount,
          JSON.stringify({ description: desc }),
          dokuResult.paymentUrl
        ).run();

        let waSent = false;
        if (/^\+?[0-9]{9,15}$/.test(target.replace(/\D/g, ""))) {
          const danaConfig = await getDanaConfig(env);
          const waMsg =
            `🧾 *TAGIHAN PEMBAYARAN RESMI* 🧾\n\n` +
            `Halo Kak! Anda menerima tagihan pembayaran:\n` +
            `• *Keterangan:* ${desc}\n` +
            `• *Total Tagihan:* *Rp ${amount.toLocaleString("id-ID")}*\n` +
            `• *No. Invoice:* \`${invoiceNumber}\`\n\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `📱 *TRANSFER DANA (VERIFIKASI AI INSTAN)*\n` +
            `Kirim langsung ke akun DANA:\n` +
            `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
            `• *Atas Nama:* *${danaConfig.name}*\n` +
            `• *Nominal:* *Rp ${amount.toLocaleString("id-ID")}*\n\n` +
            `📸 Kirim bukti transfer ke chat ini untuk verifikasi\n\n` +
            `_Setelah bukti transfer diverifikasi oleh AI, status tagihan Anda akan langsung diperbarui._`;
          waSent = await sendWaText(env, target, waMsg);
        }

        await sendText(env, chatId,
          `🧾 *Tagihan Pembayaran Berhasil Dibuat!*\n\n` +
          `• *No. Invoice:* \`${invoiceNumber}\`\n` +
          `• *Tujuan:* \`${target}\`\n` +
          `• *Nominal:* *Rp ${amount.toLocaleString("id-ID")}*\n` +
          `• *Keterangan:* ${desc}\n` +
          `• *Link Pembayaran:* ${dokuResult.paymentUrl}\n\n` +
          (waSent ? `✅ Tagihan otomatis terkirim ke WhatsApp \`+${target}\`!` : `💡 Silakan salin atau bagikan link pembayaran di atas.`),
          {
            reply_markup: {
              inline_keyboard: [
                [{ text: "💳 Buka Halaman Bayar", url: dokuResult.paymentUrl }]
              ]
            }
          }
        );
        return;
      }
    }
    await sendText(env, chatId,
      `🧾 *Cara Menggunakan Perintah /tagih*\n\n` +
      `Format:\n\`/tagih <Nomor HP / Target> <Nominal> <Keterangan>\`\n\n` +
      `Contoh:\n\`/tagih 08123456789 75000 Pembayaran Kaos Ukuran L\``
    );
    return;
  }

  // Perintah Filter / Cari Transaksi Berdasarkan Tanggal (/filtertransaksi atau /caritransaksi)
  if (text.startsWith("/filtertransaksi") || text.startsWith("/caritransaksi")) {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    const queryStr = text.replace(/^\/(filtertransaksi|caritransaksi)\s*/i, "").trim();
    if (queryStr) {
      const range = parseDateRangeInput(queryStr);
      if (range) {
        await sendFilteredTransactionsList(env, chatId, range.startDate, range.endDate, `${range.startDate} s/d ${range.endDate}`, 1);
        return;
      }
    }
    await sendAdminTransactionFilterMenu(env, chatId);
    return;
  }

  // Perintah Lihat Seluruh Transaksi Database (/transaksi atau /listtransaksi)
  if (text.startsWith("/transaksi") || text.startsWith("/listtransaksi") || lowerText === "transaksi" || lowerText === "daftar transaksi") {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    let transList = [];
    try {
      const rows = await env.DB.prepare("SELECT * FROM transactions ORDER BY created_at DESC LIMIT 10").all();
      transList = rows?.results || [];
    } catch (e) {
      console.error("Gagal load transactions:", e);
    }

    if (transList.length === 0) {
      await sendText(env, chatId, "📋 Belum ada riwayat transaksi yang tercatat di database.", {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔍 Filter Rentang Tanggal", callback_data: "trans_filter_menu" }],
            [{ text: "🔙 Kembali ke Manajemen Transaksi", callback_data: "menu_payment" }]
          ]
        }
      });
      return;
    }

    const itemsText = transList.map((t, idx) => {
      const date = t.created_at ? t.created_at.slice(0, 16) : "-";
      const icon = t.status === "SUCCESS" ? "🟢 LUNAS" : (t.status === "FAILED" || t.status === "CANCELLED" ? "🔴 " + t.status : "🟡 PENDING");
      const client = t.customer_name ? `${t.customer_name} (${t.customer_phone || t.user_id})` : (t.customer_phone || t.user_id);
      return `${idx + 1}. *[${icon}]* \`${t.invoice_number}\`\n   • Nominal: *Rp ${Number(t.amount).toLocaleString("id-ID")}*\n   • Tipe: \`${t.transaction_type}\` (${t.platform})\n   • Pelanggan: *${client}*\n   • Waktu: ${date}`;
    }).join("\n\n");

    await sendText(env, chatId,
      `📊 *10 TRANSAKSI TERAKHIR DI DATABASE:*\n\n${itemsText}\n\n_Seluruh pembelian dan pembayaran tercatat otomatis di database D1 Cloudflare._`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🔍 Filter Rentang Tanggal", callback_data: "trans_filter_menu" },
              { text: "🔄 Refresh", callback_data: "doku_list_trans" }
            ],
            [{ text: "🔙 Manajemen Transaksi", callback_data: "menu_payment" }]
          ]
        }
      }
    );
    return;
  }

  // Perintah Produk Digital (/produk atau /listproduk)
  if (text.startsWith("/produk") || text.startsWith("/listproduk") || lowerText === "produk digital") {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    await sendAdminDigitalProductsMenu(env, chatId);
    return;
  }

  // Perintah Upload Berkas Produk Digital Langsung ke Bot (/uploadproduk)
  if (text.startsWith("/uploadproduk")) {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    await env.DB.prepare("INSERT INTO settings(key, value) VALUES(?, 'awaiting_dp_upload') ON CONFLICT(key) DO UPDATE SET value='awaiting_dp_upload'").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId,
      `📤 *Unggah Berkas Produk Digital Langsung ke Bot*\n\n` +
      `Silakan lampirkan/kirim file dokumen produk Anda (ZIP, PDF, APK, gambar, dll) ke chat ini.\n\n` +
      `💡 *Format Caption yang Disarankan:*\n` +
      `\`PROSNAP | PROSNAP SMART STUDIO | [Petunjuk jika ada]\`\n\n` +
      `_Bot akan langsung mengunduh dan menyimpan berkas secara permanen di dalam sistem bot tanpa memerlukan link luar!_\n\n` +
      `Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  // Perintah Tambah Produk Digital (/tambahproduk)
  if (text.startsWith("/tambahproduk")) {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    const raw = text.replace(/^\/tambahproduk\s*/i, "").trim();
    const parts = raw.split("|").map(s => s.trim());
    if (parts.length >= 3) {
      const code = parts[0].toUpperCase();
      const name = parts[1];
      const fileUrl = parts[2];
      const template = parts[3] || "";
      
      await ensureDigitalProductsTable(env);
      await env.DB.prepare(`
        INSERT INTO digital_products (id, product_code, product_name, file_url, message_template, direct_send, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, datetime('now'))
        ON CONFLICT(product_code) DO UPDATE SET
          product_name = excluded.product_name,
          file_url = excluded.file_url,
          message_template = excluded.message_template,
          updated_at = datetime('now')
      `).bind(crypto.randomUUID(), code, name, fileUrl, template).run();

      await sendText(env, chatId,
        `✅ *Produk Digital Berhasil Ditautkan!*\n\n` +
        `• *Kode Produk:* \`${code}\`\n` +
        `• *Nama Produk:* *${name}*\n` +
        `• *URL Unduhan:* ${fileUrl}\n` +
        (template ? `• *Petunjuk:* _${template}_\n\n` : "\n") +
        `Pengiriman berkas fisik ke WhatsApp & tautan unduhan kini aktif otomatis setiap ada pesanan produk ini yang dibayar lunas.`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "📤 Test Kirim ke WA", callback_data: "dp_test_send_prompt" }],
              [{ text: "📋 Lihat Semua Produk", callback_data: "dp_list_all" }],
              [{ text: "🔙 Menu Produk Digital", callback_data: "menu_digital_products" }]
            ]
          }
        }
      );
      return;
    }

    await sendText(env, chatId,
      `📦 *Format Perintah /tambahproduk*\n\n` +
      `Gunakan:\n` +
      `\`/tambahproduk <KODE> | <NAMA_KATALOG> | <URL_FILE> | [PETUNJUK]\`\n\n` +
      `*Contoh Nyata Katalog WhatsApp:*\n` +
      `\`/tambahproduk PROSNAP | PROSNAP SMART STUDIO | https://example.com/prosnap.zip | Silakan instal aplikasi dan gunakan lisensi resmi.\``
    );
    return;
  }

  // Perintah Hapus Produk Digital (/hapusproduk)
  if (text.startsWith("/hapusproduk")) {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    const code = text.replace(/^\/hapusproduk\s*/i, "").trim().toUpperCase();
    if (!code) {
      await sendText(env, chatId, "Format: `/hapusproduk <KODE>` (Contoh: `/hapusproduk PROSNAP`)");
      return;
    }
    await ensureDigitalProductsTable(env);
    await env.DB.prepare("DELETE FROM digital_products WHERE LOWER(product_code) = LOWER(?)").bind(code).run();
    await sendText(env, chatId, `✅ Produk digital dengan kode \`${code}\` berhasil dihapus.`);
    return;
  }

  // Perintah Kirim Produk Manual ke WhatsApp (/kirimproduk)
  if (text.startsWith("/kirimproduk")) {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length >= 3) {
      const targetPhone = parts[1].trim();
      const code = parts[2].trim().toUpperCase();
      await ensureDigitalProductsTable(env);
      const product = await env.DB.prepare(`
        SELECT * FROM digital_products
        WHERE LOWER(product_code) = LOWER(?) OR LOWER(product_name) = LOWER(?)
        LIMIT 1
      `).bind(code, code).first();

      if (!product) {
        await sendText(env, chatId, `❌ Produk digital dengan kode \`${code}\` tidak ditemukan.`);
        return;
      }

      await sendText(env, chatId, `⏳ Sedang mengirimkan berkas fisik produk *${product.product_name}* langsung ke WhatsApp \`+${targetPhone}\`...`);
      
      const dlUrl = product.file_url ? normalizeDownloadUrl(product.file_url) : "";
      const fileName = product.file_name || `${product.product_name.replace(/[^a-zA-Z0-9._-]/g, "_")}.zip`;
      const mimeType = product.mime_type || "application/octet-stream";

      let fileSent = false;
      const fileCaption =
        `📦 *${product.product_name}*\n` +
        `Kode: \`${product.product_code}\`\n\n` +
        (product.message_template ? `📝 *Petunjuk Akses / Lisensi:*\n${product.message_template}\n\n` : "") +
        `Berkas pesanan resmi Anda.\nTerima kasih banyak telah berbelanja! 🙏`;

      if (dlUrl) {
        fileSent = await sendWaFile(env, targetPhone, {
          url: dlUrl,
          fileName,
          mimeType,
          caption: fileCaption
        });
      }

      if (fileSent) {
        await sendText(env, chatId,
          `✅ *Berkas Fisik Berhasil Dikirim ke WhatsApp!*\n\n` +
          `• Nomor Tujuan: \`+${targetPhone}\`\n` +
          `• Produk: *${product.product_name}* (\`${product.product_code}\`)\n` +
          `• Dokumen Fisik: ✅ Terkirim Langsung (Tanpa Link)\n` +
          `• Keterangan: Pelanggan telah menerima berkas fisik dokumen langsung di chat WhatsApp beserta petunjuknya.`
        );
      } else {
        const fallbackMsg =
          `📦 *${product.product_name}*\n\n` +
          `Halo Kak! Berkas fisik pesanan Anda sedang disiapkan dan akan segera dikirimkan langsung ke chat ini.\n\n` +
          (product.message_template ? `📝 *Petunjuk Akses / Lisensi:*\n${product.message_template}\n\n` : "") +
          `Terima kasih atas kesabaran Anda! 🙏`;
        await sendWaText(env, targetPhone, fallbackMsg);

        await sendText(env, chatId,
          `⚠️ *Pengiriman Berkas Fisik Gagal:*\n\n` +
          `• Nomor Tujuan: \`+${targetPhone}\`\n` +
          `• Produk: *${product.product_name}*\n` +
          `• Keterangan: Berkas gagal dikirim via WhatsApp Gateway (pastikan gateway WA aktif dan berkas tersedia). Pesan teks notifikasi telah dikirim.`
        );
      }
      return;
    }

    await sendText(env, chatId,
      `📤 *Format Perintah /kirimproduk*\n\n` +
      `Gunakan:\n` +
      `\`/kirimproduk <NOMOR_WA> <KODE_PRODUK>\`\n\n` +
      `*Contoh:*\n` +
      `\`/kirimproduk 08123456789 PROSNAP\``
    );
    return;
  }

  // Perintah Beli Kuota (/beli)
  if (text.startsWith("/beli") || lowerText === "beli kuota pesan" || lowerText === "beli kuota" || lowerText === "topup") {
    await sendUserBuyQuotaMenu(env, chatId);
    return;
  }

  // Perintah Pengaturan Zona Waktu (/timezone atau /zonawaktu)
  if (
    text.startsWith("/timezone") ||
    text.startsWith("/zonawaktu") ||
    text.startsWith("/tz") ||
    lowerText === "zona waktu" ||
    lowerText === "atur zona waktu"
  ) {
    const parts = text.split(/\s+/);
    if (parts.length > 1) {
      const arg = parts[1].toLowerCase();
      let targetTz = "";
      if (arg === "wib" || arg === "jakarta" || arg === "utc+7" || arg === "7") targetTz = "Asia/Jakarta";
      else if (arg === "wita" || arg === "makassar" || arg === "bali" || arg === "utc+8" || arg === "8") targetTz = "Asia/Makassar";
      else if (arg === "wit" || arg === "jayapura" || arg === "papua" || arg === "utc+9" || arg === "9") targetTz = "Asia/Jayapura";
      else if (arg === "utc" || arg === "gmt" || arg === "0") targetTz = "UTC";

      if (targetTz) {
        await setUserTimezone(env, userId, targetTz);
        const meta = TIMEZONE_OPTIONS[targetTz] || { name: targetTz, short: targetTz, flag: "🌐" };
        const nowFormatted = formatUserDateTime(new Date(), targetTz);
        await sendText(env, chatId,
          `✅ *Zona Waktu Berhasil Diatur ke ${meta.short}!*\n\n` +
          `• Zona Waktu: *${meta.flag} ${meta.name}* (${targetTz})\n` +
          `• Waktu Lokal Anda Sekarang: *${nowFormatted}*\n` +
          `• Reset Kuota Harian: Pukul 00:00 ${meta.short}`,
          {
            reply_markup: {
              inline_keyboard: [
                [{ text: "🕒 Buka Pengaturan Zona Waktu", callback_data: "menu_timezone" }],
                [{ text: "🔙 Menu Utama", callback_data: "menu_home" }]
              ]
            }
          }
        );
        return;
      }
    }
    await sendTimezoneMenu(env, chatId, userId);
    return;
  }

  // Perintah Pengaturan GitHub Token (/setghtoken, /getghtoken, /resetghtoken)
  if (text.startsWith("/setghtoken") || text.startsWith("/setgithub")) {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length > 1) {
      const directToken = parts.slice(1).join("").trim();
      const test = await validateGitHubToken(directToken, "sakahayang-code/multimedia-ai-bot");
      if (!test.ok) {
        await sendText(env, chatId, `❌ Token GitHub ditolak:\n${test.error}`);
        return;
      }
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('github_token', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(directToken).run();
      await sendText(env, chatId,
        `✅ *Token GitHub Berhasil Disimpan!*\n\n` +
        `• Repositori: \`sakahayang-code/multimedia-ai-bot\`\n` +
        `Mulai sekarang dokumen arsip akan otomatis dicommit ke repositori GitHub bot.`
      );
      return;
    }

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_github_token')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_github_token'
    `).bind(`admin_state_${userId}`).run();

    const currentToken = await getActiveGitHubToken(env);
    const isCustom = await hasCustomGitHubToken(env);

    await sendText(env, chatId,
      `🐙 *Pengaturan GitHub Token (Arsip Dokumen)*\n\n` +
      `• Token aktif: \`${maskGitHubToken(currentToken)}\`\n` +
      `• Sumber: ${isCustom ? "Kustom (Database D1)" : (env.GITHUB_TOKEN ? "Cloudflare Secret" : "Belum Diatur")}\n` +
      `• Repositori: \`sakahayang-code/multimedia-ai-bot\`\n\n` +
      `Silakan kirimkan GitHub Personal Access Token (PAT) Anda sekarang.\n\n` +
      `🌐 *Buat Token GitHub di Sini:*\n` +
      `https://github.com/settings/tokens/new?scopes=repo&description=Multimedia-AI-Bot-Archives\n\n` +
      `Tips:\n` +
      `• Ketik /cancel untuk membatalkan\n` +
      `• Ketik /resetghtoken untuk menghapus token\n` +
      `• Anda juga bisa langsung mengetik: /setghtoken <TOKEN>`
    );
    return;
  }

  if (text.startsWith("/getghtoken") || text.startsWith("/cekgithub")) {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    const currentToken = await getActiveGitHubToken(env);
    const isCustom = await hasCustomGitHubToken(env);
    await sendText(env, chatId,
      `🐙 *Status Integrasi GitHub Bot*\n\n` +
      `• Token aktif: \`${maskGitHubToken(currentToken)}\`\n` +
      `• Sumber Token: ${isCustom ? "Kustom (Database D1)" : (env.GITHUB_TOKEN ? "Cloudflare Secret" : "Belum Diatur")}\n` +
      `• Repositori Target: \`sakahayang-code/multimedia-ai-bot\`\n` +
      `• Direktori Arsip: \`archives/\`\n\n` +
      `Gunakan /setghtoken <TOKEN> untuk memperbarui atau /resetghtoken untuk menghapus.`
    );
    return;
  }

  if (text.startsWith("/resetghtoken") || text.startsWith("/delghtoken")) {
    if (!admin) {
      await sendText(env, chatId, "Perintah ini khusus administrator.");
      return;
    }
    await env.DB.prepare("DELETE FROM settings WHERE key='github_token'").run();
    await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
    await sendText(env, chatId, "✅ Token GitHub kustom telah dihapus dari database D1.");
    return;
  }

  // Perintah Arsip Dokumen Admin (Khusus Admin)
  if (
    text.startsWith("/arsip") ||
    text.startsWith("/dokumen") ||
    lowerText === "arsip dokumen" ||
    lowerText === "dokumen admin"
  ) {
    if (!admin) {
      await sendText(env, chatId, "⚠️ Fitur Arsip Dokumen khusus untuk administrator bot.");
      return;
    }
    await sendAdminArchivesMenu(env, chatId, 1);
    return;
  }

  if (text.startsWith("/uploadarsip") || text.startsWith("/tambaharsip")) {
    if (!admin) {
      await sendText(env, chatId, "⚠️ Fitur Arsip Dokumen khusus untuk administrator bot.");
      return;
    }
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_archive_upload')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_archive_upload'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "📤 *Unggah Arsip Dokumen Admin*\n\n" +
      "Silakan kirimkan dokumen atau berkas arsip Anda sekarang ke chat ini.\n\n" +
      "• Format yang didukung: **ZIP, RAR, 7Z, PDF, DOCX, XLSX, PPTX, TXT, CSV, JSON, Audio, Video, Gambar, atau format apapun**.\n" +
      "• Ketik /cancel untuk membatalkan."
    );
    return;
  }

  if (text.startsWith("/unduharsip") || text.startsWith("/dlarsip")) {
    if (!admin) {
      await sendText(env, chatId, "⚠️ Fitur Arsip Dokumen khusus untuk administrator bot.");
      return;
    }
    const arcId = text.slice(text.indexOf(" ") + 1).trim();
    if (!arcId || arcId.startsWith("/unduharsip")) {
      await sendText(env, chatId, "Gunakan format: /unduharsip <ID_ARSIP>");
      return;
    }
    await handleDownloadArchiveInTelegram(env, chatId, arcId);
    return;
  }

  if (text.startsWith("/hapusarsip") || text.startsWith("/delarsip")) {
    if (!admin) {
      await sendText(env, chatId, "⚠️ Fitur Arsip Dokumen khusus untuk administrator bot.");
      return;
    }
    const arcId = text.slice(text.indexOf(" ") + 1).trim();
    if (!arcId || arcId.startsWith("/hapusarsip")) {
      await sendText(env, chatId, "Gunakan format: /hapusarsip <ID_ARSIP>");
      return;
    }
    await handleDeleteArchive(env, chatId, arcId);
    return;
  }

  // Perintah Minta / Cari Berkas Apapun (Khusus Admin)
  if (
    text.startsWith("/minta") ||
    text.startsWith("/mintafile") ||
    text.startsWith("/getfile") ||
    text.startsWith("/ambilfile") ||
    text.startsWith("/carifile") ||
    text.startsWith("/findfile")
  ) {
    if (!admin) {
      await sendText(env, chatId, "⚠️ Fitur permintaan berkas khusus untuk administrator bot.");
      return;
    }
    const q = text.replace(/^\/(mintafile|minta|getfile|ambilfile|carifile|findfile)\s*/i, "").trim();
    await handleAdminFileRequest(env, chatId, userId, q);
    return;
  }

  // Khusus Admin: Penanganan Unggah Dokumen Produk Digital atau Arsip Apapun
  if (admin && (message.document || message.audio || message.video || message.photo || message.voice)) {
    const caption = (message.caption || "").trim();
    const isProductUpload = caption.startsWith("/uploadproduk") || caption.startsWith("/tambahproduk");
    const isExplicitArchive = caption.startsWith("/arsip") || caption.startsWith("/simpan") || caption.startsWith("/dokumen");
    const doc = message.document;
    const mime = doc?.mime_type || "";
    const isPdf = mime === "application/pdf";

    // Jika diunggah dengan caption /uploadproduk atau /tambahproduk
    if (isProductUpload) {
      await handleDigitalProductUpload(env, chatId, userId, message);
      return;
    }

    // Jika caption eksplisit /arsip ATAU jika berkas bukan PDF (misal .zip, .rar, .docx, .xlsx, .7z, foto, suara, dll)
    if (isExplicitArchive || (doc && !isPdf)) {
      await handleArchiveUploadMessage(env, chatId, userId, message);
      return;
    }
  }

  // Perintah Karyawan AI
  if (text.startsWith("/karyawan") || text.startsWith("/staff") || text.startsWith("/tim") || lowerText === "karyawan ai") {
    const activeRole = await getUserRole(env, userId);
    await sendStaffMenu(env, chatId, activeRole, admin);
    return;
  }

  // Tampilkan menu Website saat diminta
  if (
    text.startsWith("/website") ||
    text.startsWith("/web") ||
    text.startsWith("/katalog") ||
    lowerText === "daftar website" ||
    lowerText === "daftar web"
  ) {
    await sendWebsitesMenu(env, chatId, admin);
    return;
  }

  // Pengaturan Website via Perintah Teks Langsung
  if (text.startsWith("/setweb")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Akses Ditolak: Fitur pengelolaan website hanya bisa dikelola oleh administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length >= 3) {
      const type = parts[1].toLowerCase();
      let targetUrl = parts.slice(2).join("").trim();
      if (!/^https?:\/\//i.test(targetUrl)) targetUrl = "https://" + targetUrl;

      if (type === "main" || type === "utama") {
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES('website_main', ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
        `).bind(targetUrl).run();
        await sendText(env, chatId, `✅ Website Utama berhasil disimpan:\n${targetUrl}`);
        await sendAdminWebsitesMenu(env, chatId);
        return;
      } else if (type === "catalog" || type === "katalog") {
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES('website_catalog', ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
        `).bind(targetUrl).run();
        await sendText(env, chatId, `✅ Website Katalog berhasil disimpan:\n${targetUrl}`);
        await sendAdminWebsitesMenu(env, chatId);
        return;
      }
    }
    await sendAdminWebsitesMenu(env, chatId);
    return;
  }

  // Tambah Website Lain Langsung (/tambahweb <Nama> | <URL>)
  if (text.startsWith("/tambahweb") || text.startsWith("/addweb")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Akses Ditolak: Fitur tambah website hanya bisa dikelola oleh administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const rawArgs = text.slice(text.indexOf(" ") + 1).trim();
    if (text.includes(" ") && rawArgs) {
      let name = "";
      let url = "";
      if (rawArgs.includes("|")) {
        const parts = rawArgs.split("|");
        name = parts[0].trim();
        url = parts.slice(1).join("|").trim();
      } else if (rawArgs.includes(" - ")) {
        const parts = rawArgs.split(" - ");
        name = parts[0].trim();
        url = parts.slice(1).join(" - ").trim();
      } else {
        const words = rawArgs.split(/\s+/);
        const lastWord = words[words.length - 1];
        if (/^https?:\/\//i.test(lastWord) || lastWord.includes(".")) {
          url = lastWord;
          name = words.slice(0, -1).join(" ").trim();
        }
      }

      if (name && url) {
        const res = await addOtherWebsite(env, name, url);
        await sendText(env, chatId,
          `✅ *Website Berhasil Ditambahkan!*\n\n` +
          `• Nama Website: *${res.item.name}*\n` +
          `• Alamat URL: ${res.item.url}\n\n` +
          `Website kini aktif di menu Daftar Website.`
        );
        await sendAdminWebsitesMenu(env, chatId);
        return;
      }
    }

    // Mode interaktif jika tanpa argumen
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_add_website')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_add_website'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "➕ *Tambah Website Lain*\n\n" +
      "Silakan kirimkan nama dan URL website baru dengan format:\n" +
      "`<Nama Website> | <URL>`\n\n" +
      "Contoh:\n" +
      "`Toko Shopee | https://shopee.co.id/toko-kami`\n" +
      "`Blog Resmi | https://blog.multimediatama.com`\n\n" +
      "• Ketik /cancel untuk membatalkan."
    );
    return;
  }

  // Hapus Website Lain (/hapusweb <Nama atau ID>)
  if (text.startsWith("/hapusweb") || text.startsWith("/delweb")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Akses Ditolak: Fitur kelola/hapus website hanya bisa dikelola oleh administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const rawArg = text.slice(text.indexOf(" ") + 1).trim();
    if (text.includes(" ") && rawArg) {
      const res = await deleteOtherWebsite(env, rawArg);
      if (res.removed > 0) {
        await sendText(env, chatId, `✅ Website "${rawArg}" berhasil dihapus dari daftar website.`);
      } else {
        await sendText(env, chatId, `⚠️ Website "${rawArg}" tidak ditemukan.`);
      }
      await sendAdminWebsitesMenu(env, chatId);
      return;
    }

    // Tampilkan tombol untuk memilih website yang akan dihapus
    const { others } = await getWebsites(env);
    if (!others || others.length === 0) {
      await sendText(env, chatId, "Belum ada website lain yang tersimpan.");
      return;
    }
    const keyboard = others.map(w => [
      { text: `❌ Hapus: ${w.name}`, callback_data: `delweb_${w.id}` }
    ]);
    keyboard.push([{ text: "🔙 Kembali", callback_data: "menu_websites" }]);

    await sendText(env, chatId,
      "🗑️ *Pilih Website yang Ingin Dihapus:*",
      { reply_markup: { inline_keyboard: keyboard } }
    );
    return;
  }

  if (text.startsWith("/help")) {
    let msg = "Kirim teks, foto, file PDF, atau pesan suara. Untuk coding, tempel kode dan jelaskan masalahnya.\n\n" +
      "Perintah yang tersedia:\n" +
      "• /start : Buka menu interaktif modern\n" +
      "• /karyawan : Pilih Karyawan AI spesialis Anda\n" +
      "• /website : Daftar Website Utama & Katalog\n" +
      "• /timezone : Atur zona waktu sesuai lokasi Anda (WIB, WITA, WIT, GPS)\n" +
      "• /usage : Cek sisa kuota harian pesan Anda\n" +
      "• /reset : Reset riwayat percakapan pendek\n" +
      "• /forget : Hapus memori jangka panjang AI\n";
    if (admin) {
      msg += "\n👑 *Perintah Khusus Administrator:*\n" +
        "• /admin : Buka Panel Administrator\n" +
        "• /termux : Pusat perintah instalasi dan panduan Termux\n" +
        "• /arsip : Buka Manajemen Arsip Dokumen Admin\n" +
        "• /uploadarsip : Unggah dokumen baru ke arsip\n" +
        "• /unduharsip <ID> : Unduh berkas dari arsip dokumen\n" +
        "• /hapusarsip <ID> : Hapus dokumen dari arsip\n" +
        "• /getpass : Cek kredensial login dashboard web\n" +
        "• /setpass <SANDI> : Ubah sandi dashboard web\n" +
        "• /resetpass : Reset sandi dashboard ke default Cloudflare\n" +
        "• /setweb main <URL> : Atur Website Utama\n" +
        "• /setweb katalog <URL> : Atur Website Katalog\n" +
        "• /tambahweb <Nama> | <URL> : Tambah website lain ke daftar\n" +
        "• /hapusweb <Nama> : Hapus website lain dari daftar\n" +
        "• /setkuota <JUMLAH> : Atur batas kuota harian pengguna\n" +
        "• /getkuota : Cek batas kuota pengguna & statistik pemakaian\n" +
        "• /resetkuota : Kembalikan batas kuota ke default Cloudflare\n" +
        "• /resetuser <ID> : Reset pemakaian hari ini untuk ID user tertentu\n" +
        "• /hapususer <ID> : Hapus pengguna & riwayatnya secara permanen\n" +
        "• /setkey <KEY> : Ganti API Key Gemini bot\n" +
        "• /getkey : Cek status & sumber API Key yang aktif\n" +
        "• /resetkey : Hapus API Key kustom & kembali ke default Cloudflare\n" +
        "• /cancel : Batalkan input interaktif";
    }
    const helpButtons = [
      [{ text: "💬 Chat AI", callback_data: "menu_chat" }, { text: "👥 Karyawan AI", callback_data: "menu_staff" }],
      [{ text: "🌐 Daftar Website", callback_data: "menu_websites" }]
    ];
    if (admin) {
      helpButtons.push([{ text: "👑 Panel Administrator", callback_data: "menu_admin" }]);
    }
    helpButtons.push([{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]);

    await sendText(env, chatId, msg, {
      reply_markup: {
        inline_keyboard: helpButtons
      }
    });
    return;
  }

  // Pengaturan Kuota oleh Admin
  if (text.startsWith("/setkuota") || text.startsWith("/setlimit") || text.startsWith("/aturkuota")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length > 1) {
      const num = parseInt(parts[1], 10);
      if (isNaN(num) || num < 1 || num > 100000) {
        await sendText(env, chatId, "❌ Format salah. Masukkan angka antara 1 sampai 100000.\nContoh: /setkuota 50");
        return;
      }
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('daily_limit', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(String(num)).run();
      await sendText(env, chatId,
        `✅ Kuota umum harian pengguna non-admin berhasil diatur ke ${num} pesan/hari!\n\n` +
        `Semua pengguna selain admin kini memiliki batas ${num} pesan per hari.`
      );
      return;
    }

    // Tampilkan menu interaktif daftar pengguna untuk mengatur kuota
    await sendAdminUserQuotaMenu(env, chatId, 1);
    return;
  }

  if (text.startsWith("/getkuota") || text.startsWith("/getlimit")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const currentLimit = await getDailyLimit(env);
    const isCustom = await hasCustomDailyLimit(env);
    const totalUsers = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
    const activeToday = await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_daily WHERE usage_date=? AND message_count>0").bind(today()).first();
    const messagesToday = await env.DB.prepare("SELECT COALESCE(SUM(message_count),0) AS n FROM usage_daily WHERE usage_date=?").bind(today()).first();

    await sendText(env, chatId,
      `📊 *Informasi Kuota & Statistik Pengguna*\n\n` +
      `• Batas kuota pengguna reguler: ${currentLimit} pesan/hari\n` +
      `• Sumber pengaturan: ${isCustom ? "Kustom (Database D1)" : "Default (Cloudflare Variable)"}\n` +
      `• Pengguna aktif hari ini: ${activeToday?.n || 0} pengguna\n` +
      `• Total pesan hari ini: ${messagesToday?.n || 0} pesan\n` +
      `• Total pengguna terdaftar: ${totalUsers?.n || 0} pengguna\n\n` +
      `Gunakan /setkuota <jumlah> untuk mengubah kuota, atau /resetkuota untuk kembali ke default.`
    );
    return;
  }

  if (text.startsWith("/resetkuota") || text.startsWith("/resetlimit")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    await env.DB.prepare("DELETE FROM settings WHERE key='daily_limit'").run();
    await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
    const defaultLimit = Math.max(1, Number(env.DAILY_FREE_LIMIT || 30));
    await sendText(env, chatId,
      `✅ Kuota harian pengguna non-admin berhasil direset kembali ke default Cloudflare (${defaultLimit} pesan/hari).`
    );
    return;
  }

  if (text.startsWith("/resetuser")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await sendText(env, chatId, "Gunakan format: /resetuser <ID_TELEGRAM_PENGGUNA>\nContoh: /resetuser 123456789");
      return;
    }
    const targetId = parts[1].trim();
    const targetTz = await getUserTimezone(env, targetId);
    await env.DB.prepare("DELETE FROM usage_daily WHERE telegram_id=? AND usage_date=?").bind(targetId, today(targetTz)).run();
    await sendText(env, chatId, `✅ Kuota hari ini (${today(targetTz)}) untuk pengguna ID ${targetId} telah berhasil direset.`);
    return;
  }

  // Pengaturan Kuota Personal / Khusus Pengguna Tertentu oleh Admin
  if (
    text.startsWith("/setkuotauser") ||
    text.startsWith("/setuserquota") ||
    text.startsWith("/setuserlimit")
  ) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length < 3) {
      await sendText(env, chatId,
        "⚙️ *Pengaturan Kuota Khusus Pengguna*\n\n" +
        "Gunakan format:\n" +
        "`/setkuotauser <ID_TELEGRAM> <JUMLAH|unlimited|reset>`\n\n" +
        "• Contoh memberi 100 pesan/hari:\n" +
        "`/setkuotauser 123456789 100`\n\n" +
        "• Contoh memberi akses tanpa batas (Unlimited):\n" +
        "`/setkuotauser 123456789 unlimited`\n\n" +
        "• Contoh mengembalikan ke kuota umum default:\n" +
        "`/setkuotauser 123456789 reset`\n\n" +
        "💡 *Tips:* Anda bisa melihat daftar ID pengguna di Dashboard Web Admin atau perintah /getkuota."
      );
      return;
    }

    const targetId = parts[1].trim();
    const rawLimit = parts[2].trim().toLowerCase();

    const targetUser = await env.DB.prepare("SELECT first_name, username FROM users WHERE telegram_id=?").bind(targetId).first();
    const displayName = targetUser
      ? `${targetUser.first_name || ""}${targetUser.username ? ` (@${targetUser.username})` : ""}`.trim()
      : `ID ${targetId}`;

    const res = await setUserCustomLimit(env, targetId, rawLimit);
    if (!res.ok) {
      await sendText(env, chatId, `❌ ${res.error}`);
      return;
    }

    if (res.reset) {
      const globalLimit = await getDailyLimit(env);
      await sendText(env, chatId,
        `✅ *Kuota Khusus Berhasil Dihapus!*\n\n` +
        `• Pengguna: *${escapeHtml(displayName)}* (\`${targetId}\`)\n` +
        `• Status: Mengikuti Kuota Umum Default (${globalLimit} pesan/hari)`
      );
      return;
    }

    const limitDesc = res.limit === "unlimited" ? "👑 Unlimited (Tanpa Batas)" : `${res.limit} pesan/hari`;
    await sendText(env, chatId,
      `✅ *Kuota Khusus Berhasil Disimpan!*\n\n` +
      `• Pengguna: *${escapeHtml(displayName)}* (\`${targetId}\`)\n` +
      `• Batas Kuota Baru: *${limitDesc}*\n\n` +
      `Pengguna ini sekarang memiliki kuota pesan tersendiri yang berbeda dari pengguna lainnya.`
    );
    return;
  }

  if (
    text.startsWith("/getkuotauser") ||
    text.startsWith("/cekkuotauser") ||
    text.startsWith("/userquota")
  ) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await sendText(env, chatId, "Gunakan format: `/getkuotauser <ID_TELEGRAM>`\nContoh: `/getkuotauser 123456789`");
      return;
    }
    const targetId = parts[1].trim();
    const targetUser = await env.DB.prepare("SELECT first_name, username, is_blocked, last_seen FROM users WHERE telegram_id=?").bind(targetId).first();
    const displayName = targetUser
      ? `${targetUser.first_name || ""}${targetUser.username ? ` (@${targetUser.username})` : ""}`.trim()
      : `ID ${targetId}`;

    const targetTz = await getUserTimezone(env, targetId);
    const tzMeta = TIMEZONE_OPTIONS[targetTz] || { name: targetTz, short: targetTz, flag: "🌐" };
    const row = await env.DB.prepare("SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?")
      .bind(targetId, today(targetTz)).first();
    const count = Number(row?.message_count || 0);

    const effective = await getEffectiveUserLimit(env, targetId);
    const limitLabel = effective.isUnlimited
      ? "👑 Unlimited (Tanpa Batas)"
      : `${effective.limit} pesan/hari ${effective.isCustom ? "(Khusus Personal)" : "(Kuota Umum Global)"}`;

    const remaining = effective.isUnlimited ? "Unlimited" : `${Math.max(0, effective.limit - count)} pesan`;

    await sendText(env, chatId,
      `📊 *Informasi Kuota Pengguna:*\n\n` +
      `• Pengguna: *${escapeHtml(displayName)}*\n` +
      `• ID Telegram: \`${targetId}\`\n` +
      `• Status Akun: ${targetUser?.is_blocked ? "❌ Diblokir" : "✅ Aktif"}\n` +
      `• Batas Kuota: *${limitLabel}*\n` +
      `• Terpakai Hari Ini: ${count} pesan\n` +
      `• Sisa Kuota Hari Ini: ${remaining}\n` +
      `• Zona Waktu: ${tzMeta.flag} ${tzMeta.name}\n\n` +
      `Gunakan:\n` +
      `• \`/setkuotauser ${targetId} <jumlah>\` untuk mengubah kuota\n` +
      `• \`/resetkuotauser ${targetId}\` untuk mengembalikan ke default\n` +
      `• \`/resetuser ${targetId}\` untuk reset pemakaian hari ini`
    );
    return;
  }

  if (
    text.startsWith("/resetkuotauser") ||
    text.startsWith("/deluserquota") ||
    text.startsWith("/deluserlimit")
  ) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await sendText(env, chatId, "Gunakan format: `/resetkuotauser <ID_TELEGRAM>`\nContoh: `/resetkuotauser 123456789`");
      return;
    }
    const targetId = parts[1].trim();
    await setUserCustomLimit(env, targetId, "reset");
    const globalLimit = await getDailyLimit(env);
    await sendText(env, chatId, `✅ Kuota khusus untuk pengguna ID \`${targetId}\` telah dihapus. Pengguna kini mengikuti kuota umum (${globalLimit} pesan/hari).`);
    return;
  }

  if (
    text.startsWith("/hapususer") ||
    text.startsWith("/deluser") ||
    text.startsWith("/hapuspengguna")
  ) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await sendText(env, chatId,
        "🗑️ *Hapus Pengguna dari Database*\n\n" +
        "Gunakan format:\n" +
        "`/hapususer <ID_TELEGRAM>`\n\n" +
        "Contoh: `/hapususer 123456789`\n\n" +
        "⚠️ *Peringatan:* Tindakan ini akan menghapus permanen data pengguna, riwayat pesan, dan kuotanya."
      );
      return;
    }
    const targetId = parts[1].trim();
    if (isAdmin(env, targetId) || (await isUserAdmin(env, targetId))) {
      await sendText(env, chatId, "❌ Akun Administrator tidak dapat dihapus demi keamanan.");
      return;
    }
    const targetUser = await env.DB.prepare("SELECT first_name, username FROM users WHERE telegram_id=?").bind(targetId).first();
    const displayName = targetUser
      ? `${targetUser.first_name || ""}${targetUser.username ? ` (@${targetUser.username})` : ""}`.trim()
      : `ID ${targetId}`;

    const confirmText =
      `⚠️ *Konfirmasi Hapus Pengguna*\n\n` +
      `Apakah Anda yakin ingin menghapus pengguna ini secara permanen dari database?\n\n` +
      `• 👤 *Nama Pengguna:* *${escapeHtml(displayName)}*\n` +
      `• 🆔 *ID Telegram:* \`${targetId}\`\n\n` +
      `⚠️ *Peringatan:* Semua riwayat chat, batas kuota, dan data pemakaian akan dihapus permanen!`;

    await sendText(env, chatId, confirmText, {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "🗑️ Ya, Hapus Pengguna Ini", callback_data: `sq_confirmdel_${targetId}` }
          ],
          [
            { text: "❌ Batalkan", callback_data: "edit_quota" }
          ]
        ]
      }
    });
    return;
  }

  // Pengaturan Daftar Harga Paket Kuota AI oleh Admin
  if (
    text.startsWith("/hargakuota") ||
    text.startsWith("/kelolaharga") ||
    text.startsWith("/kelolakuota") ||
    lowerText === "kelola harga kuota" ||
    lowerText === "daftar harga kuota"
  ) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    await sendAdminQuotaPricesMenu(env, chatId);
    return;
  }

  if (text.startsWith("/sethargakuota")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length >= 3) {
      const targetId = parts[1].trim();
      const newPrice = parseInt(parts[2].replace(/\D/g, ""), 10);
      if (!isNaN(newPrice) && newPrice >= 0) {
        const packages = await getQuotaPackages(env);
        const pkg = packages.find(p => String(p.id) === targetId || String(p.quota) === targetId);
        if (pkg) {
          pkg.price = newPrice;
          await saveQuotaPackages(env, packages);
          await sendText(env, chatId, `✅ Harga paket *${pkg.name}* (${pkg.quota} Pesan) berhasil diubah menjadi *Rp ${newPrice.toLocaleString("id-ID")}*.`);
          return;
        } else {
          await sendText(env, chatId, `❌ Paket dengan ID/Kuota \`${targetId}\` tidak ditemukan. Ketik /hargakuota untuk melihat daftar paket.`);
          return;
        }
      }
    }
    await sendText(env, chatId, "❌ Format salah. Gunakan:\n`/sethargakuota <ID/KUOTA> <HARGA_BARU>`\nContoh:\n`/sethargakuota 50 15000`");
    return;
  }

  if (text.startsWith("/tambahpaketkuota")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length >= 4) {
      const quotaNum = parseInt(parts[1].replace(/\D/g, ""), 10);
      const priceNum = parseInt(parts[2].replace(/\D/g, ""), 10);
      const pkgName = parts.slice(3).join(" ").trim();
      if (quotaNum > 0 && priceNum >= 0 && pkgName) {
        const packages = await getQuotaPackages(env);
        const newId = String(quotaNum);
        const existingIdx = packages.findIndex(p => String(p.id) === newId);
        const newPkg = { id: newId, name: pkgName, quota: quotaNum, price: priceNum, emoji: "💎" };
        if (existingIdx >= 0) {
          packages[existingIdx] = newPkg;
        } else {
          packages.push(newPkg);
          packages.sort((a, b) => a.quota - b.quota);
        }
        await saveQuotaPackages(env, packages);
        await sendText(env, chatId, `✅ Paket baru *${pkgName}* (${quotaNum} Pesan - Rp ${priceNum.toLocaleString("id-ID")}) berhasil disimpan!`);
        return;
      }
    }
    await sendText(env, chatId, "❌ Format salah. Gunakan:\n`/tambahpaketkuota <JUMLAH_KUOTA> <HARGA> <NAMA_PAKET>`\nContoh:\n`/tambahpaketkuota 1000 100000 Paket Bisnis`");
    return;
  }

  if (text.startsWith("/hapuspaketkuota")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length >= 2) {
      const targetId = parts[1].trim();
      const packages = await getQuotaPackages(env);
      const filtered = packages.filter(p => String(p.id) !== targetId && String(p.quota) !== targetId);
      if (filtered.length === packages.length) {
        await sendText(env, chatId, `❌ Paket dengan ID/Kuota \`${targetId}\` tidak ditemukan.`);
        return;
      }
      if (filtered.length === 0) {
        await sendText(env, chatId, "❌ Minimal harus ada 1 paket kuota aktif dalam sistem.");
        return;
      }
      await saveQuotaPackages(env, filtered);
      await sendText(env, chatId, `✅ Paket kuota berhasil dihapus dari daftar.`);
      return;
    }
    await sendText(env, chatId, "❌ Format salah. Gunakan:\n`/hapuspaketkuota <ID/KUOTA>`\nContoh:\n`/hapuspaketkuota 500`");
    return;
  }

  if (text.startsWith("/resethargakuota")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    await resetQuotaPackages(env);
    await sendText(env, chatId, "✅ Daftar paket dan harga kuota AI berhasil direset ke standar:\n• 50 Pesan: Rp 10.000\n• 150 Pesan: Rp 25.000\n• 500 Pesan: Rp 60.000");
    return;
  }

  // Perintah Pabrik Bot AI (Multi-Bot Platform)
  if (text.startsWith("/daftarkanbot") || text.startsWith("/buatbot")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await sendText(env, chatId,
        "🤖 *Format Perintah /daftarkanbot*\n\n" +
        "Gunakan:\n" +
        "`/daftarkanbot <TOKEN_BOTFATHER>`\n\n" +
        "Contoh:\n" +
        "`/daftarkanbot 123456789:ABCdefGHI...`\n\n" +
        "_Atau buka menu *Pabrik Bot AI* di Panel Admin untuk formulir lengkap._"
      );
      return;
    }
    const token = parts[1].trim();
    await sendText(env, chatId, "⏳ Sedang memverifikasi token dan memasang webhook Telegram...");
    try {
      const workerOrigin = "https://multimedia-ai-bot.info-sakahayang.workers.dev";
      const result = await registerManagedBot(env, {
        botToken: token,
        ownerId: rawUserId
      }, workerOrigin);

      await sendText(env, chatId,
        `🎉 *BOT ANAK BERHASIL DIPRODUKSI & AKTIF!* 🚀\n\n` +
        `• *Nama Bot:* ${result.title}\n` +
        `• *Username:* [@${result.username}](https://t.me/${result.username})\n` +
        `• *Bot ID:* \`${result.id}\`\n` +
        `• *Webhook:* \`${result.webhookUrl}\`\n\n` +
        `_Bot sudah langsung aktif! Buka [@${result.username}](https://t.me/${result.username}) dan klik Start untuk mencoba._`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: `🤖 Buka @${result.username}`, url: `https://t.me/${result.username}` }],
              [{ text: "⚙️ Kelola Pabrik Bot", callback_data: "menu_bot_factory" }]
            ]
          }
        }
      );
    } catch (e) {
      await sendText(env, chatId, `❌ Gagal: ${e.message}`);
    }
    return;
  }

  if (text.startsWith("/daftarbot") || text.startsWith("/listbot") || lowerText === "pabrik bot" || lowerText === "daftar bot") {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    await sendAdminBotFactoryMenu(env, chatId);
    return;
  }

  if (text.startsWith("/hapusbot")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await sendText(env, chatId, "Gunakan: `/hapusbot <ID_BOT>` (lihat ID di /daftarbot)");
      return;
    }
    const botId = parts[1].trim();
    try {
      await deleteManagedBot(env, botId);
      await sendText(env, chatId, `✅ Bot \`${botId}\` berhasil dihapus dan webhook Telegram telah dicopot.`);
    } catch (e) {
      await sendText(env, chatId, `❌ Gagal menghapus: ${e.message}`);
    }
    return;
  }

  // Pengaturan Akun DANA & Verifikasi AI
  if (text.startsWith("/setdana")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length >= 3) {
      const danaNum = parts[1].replace(/[^0-9+]/g, "").trim();
      const danaName = parts.slice(2).join(" ").trim();
      if (danaNum && danaName) {
        await setDanaConfig(env, danaNum, danaName);
        await sendText(env, chatId,
          `✅ *Rekening DANA Berhasil Diperbarui!*\n\n` +
          `• *Nomor DANA:* \`${danaNum}\`\n` +
          `• *Atas Nama:* *${danaName}*\n` +
          `• *Verifikasi AI:* 🟢 Aktif (Gemini Vision)\n\n` +
          `Pengguna dapat langsung transfer ke akun ini dan mengirimkan screenshot bukti bayar untuk penambahan kuota instan.`
        );
        return;
      }
    }
    await sendText(env, chatId,
      "❌ *Format perintah /setdana:*\n\n" +
      "`/setdana <NOMOR_HP> <NAMA_PENERIMA>`\n\n" +
      "*Contoh:*\n" +
      "`/setdana 085318766057 Muhdir Abdillah`"
    );
    return;
  }

  if (text === "/dana" || text.startsWith("/getdana") || lowerText === "rekening dana") {
    if (!admin) {
      const danaConfig = await getDanaConfig(env);
      await sendText(env, chatId,
        `💎 *Rekening Pembayaran DANA Resmi*\n\n` +
        `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
        `• *Atas Nama:* *${danaConfig.name}*\n\n` +
        `Transfer sesuai nominal paket kuota yang Anda inginkan, lalu kirimkan screenshot bukti transfer ke chat ini. AI kami akan memverifikasi dan mengaktifkan kuota Anda secara otomatis!`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "💎 Beli Kuota Pesan", callback_data: "user_buy_quota" }],
              [{ text: "🏠 Menu Utama", callback_data: "menu_home" }]
            ]
          }
        }
      );
      return;
    }
    await sendAdminDanaMenu(env, chatId);
    return;
  }

  // Pengaturan API Key oleh Admin
  if (text.startsWith("/setkey") || text.startsWith("/apikey")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}\nTambahkan ID ini ke ADMIN_TELEGRAM_IDS pada environment variable Cloudflare.`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length > 1) {
      const directKey = parts.slice(1).join("").trim();
      await handleSaveApiKey(env, chatId, directKey);
      return;
    }

    // Masuk mode interaktif: simpan state ke database
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_gemini_key')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_gemini_key'
    `).bind(`admin_state_${userId}`).run();

    const currentKey = await getActiveGeminiKey(env);
    const isCustom = await hasCustomGeminiKey(env);

    await sendText(env, chatId,
      `🔑 *Pengaturan API Key Gemini*\n\n` +
      `• Key aktif: \`${maskKey(currentKey)}\`\n` +
      `• Sumber: ${isCustom ? "Kustom (Database D1)" : "Default (Cloudflare Secret)"}\n\n` +
      `Silakan kirimkan API Key Gemini baru Anda sekarang pada chat ini.\n\n` +
      `🌐 *Dapatkan API Key di Google AI Studio:*\n` +
      `https://aistudio.google.com/\n\n` +
      `Tips:\n` +
      `• Ketik /cancel untuk membatalkan.\n` +
      `• Ketik /resetkey untuk kembali menggunakan API Key default dari Cloudflare.\n` +
      `• Anda juga bisa langsung mengetik: /setkey <API_KEY>`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🌐 Buka Google AI Studio", url: "https://aistudio.google.com/" }],
            [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
    return;
  }

  if (text.startsWith("/getkey") || text.startsWith("/cekkey")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const currentKey = await getActiveGeminiKey(env);
    const isCustom = await hasCustomGeminiKey(env);
    const backups = await getBackupGeminiKeys(env);
    const hasWorkersAi = Boolean(env?.AI && typeof env.AI.run === "function");
    const backupLines = backups.length > 0
      ? backups.map((k, idx) => `  ${idx + 1}. \`${maskKey(k)}\``).join("\n")
      : "  _(belum ada — bisa ditambah via /addkey <KEY>)_";
    await sendText(env, chatId,
      `🔑 *Status API Key & Mesin AI*\n\n` +
      `• Key utama: \`${maskKey(currentKey)}\` (${isCustom ? "Kustom D1" : "Cloudflare Secret"})\n` +
      `• Key cadangan (${backups.length}):\n${backupLines}\n` +
      `• Model utama: \`${env.GEMINI_MODEL || "gemini-4-hydrogen"}\`\n` +
      `• Fallback otomatis: Flash-Lite → Gemma 4 (1.500/hari) → Gemma 3 (14.400/hari)${hasWorkersAi ? " → Cloudflare Workers AI (Aktif ✅)" : ""}\n` +
      `• Portal: https://aistudio.google.com/\n\n` +
      `Perintah cepat:\n` +
      `• \`/setkey <KEY>\` — ganti key utama\n` +
      `• \`/addkey <KEY>\` — tambah key cadangan (rotasi otomatis)\n` +
      `• \`/clearkeys\` — hapus semua key cadangan\n` +
      `• \`/testai\` — tes langsung semua model AI aktif`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "🌐 Buka Google AI Studio", url: "https://aistudio.google.com/" }],
            [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
    return;
  }

  if (text.startsWith("/addkey")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.trim().split(/\s+/);
    const newBackupKey = parts.slice(1).join("").trim();
    if (!newBackupKey) {
      await sendText(env, chatId,
        "🔑 *Tambah API Key Gemini Cadangan*\n\n" +
        "Gunakan format: `/addkey <API_KEY_BARU>`\n\n" +
        "Tip: Buat API Key gratis baru di proyek Google Cloud / akun Gmail berbeda di https://aistudio.google.com/ agar bot otomatis berotasi saat kuota key utama habis.",
        { parse_mode: "Markdown" }
      );
      return;
    }
    await sendText(env, chatId, "⏳ Memverifikasi API Key cadangan ke Google AI Studio...");
    const test = await validateGeminiKey(newBackupKey);
    if (!test.ok) {
      await sendText(env, chatId, `❌ API Key cadangan ditolak Google:\n${test.error}`);
      return;
    }
    const saved = await addBackupGeminiKey(env, newBackupKey);
    if (!saved.ok) {
      await sendText(env, chatId, `⚠️ ${saved.error}`);
      return;
    }
    await sendText(env, chatId,
      `✅ *API Key Cadangan Berhasil Ditambahkan!*\n\n` +
      `• Key baru: \`${maskKey(newBackupKey)}\`\n` +
      `• Total key cadangan aktif: *${saved.count}*\n\n` +
      `Bot akan otomatis berpindah ke key cadangan jika key utama mencapai batas kuota harian. Ketik \`/getkey\` untuk melihat daftar atau \`/testai\` untuk menguji.`,
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (text.startsWith("/clearkeys")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    await clearBackupGeminiKeys(env);
    await sendText(env, chatId, "✅ Semua API Key cadangan telah dihapus. Bot kembali menggunakan key utama.");
    return;
  }

  if (text.startsWith("/testai") || text.startsWith("/cekai")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    await sendText(env, chatId, "⏳ Menguji seluruh model Gemini, Gemma 4/3, dan cadangan Cloudflare Workers AI...");
    const diag = await diagnoseGeminiModels(env);
    const lines = (diag.results || []).map(r => {
      if (r.ok) return `✅ \`${r.model}\` (${r.ms}ms)`;
      const reason = /limit:\s*0/i.test(r.error || "")
        ? "tidak gratis (limit 0)"
        : (r.status === 429 ? "kuota harian habis (429)" : (r.status === 404 ? "tidak tersedia (404)" : `error ${r.status || ""}`));
      return `❌ \`${r.model}\` — ${reason}`;
    });
    const okCount = (diag.results || []).filter(r => r.ok).length;
    await sendText(env, chatId,
      `🧪 *Diagnostik Mesin AI (${okCount}/${(diag.results || []).length} Model Siap)*\n\n` +
      `• Pool API Key Gemini: *${diag.keyPoolCount || 0}* key\n` +
      `• Cloudflare Workers AI Backup: ${diag.workersAiBound ? "✅ Aktif (10.000 neuron/hari)" : "⚪ Tidak terpasang"}\n\n` +
      (lines.length > 0 ? lines.join("\n") : "_(Belum ada API Key Gemini)_") +
      `\n\n_Jika model utama kena 429, bot otomatis memakai model bertanda ✅ atau Cloudflare Workers AI._`,
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (text.startsWith("/resetkey") || text.startsWith("/delkey")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    await env.DB.prepare("DELETE FROM settings WHERE key='gemini_api_key'").run();
    await env.DB.prepare("DELETE FROM settings WHERE key='gemini_model_health'").run().catch(() => {});
    await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
    const defaultKey = env.GEMINI_API_KEY || "";
    await sendText(env, chatId,
      `✅ API Key kustom telah dihapus dari database D1.\n\n` +
      `Bot kembali menggunakan API Key default dari Cloudflare Secret (${maskKey(defaultKey)}).`
    );
    return;
  }

  // Pengaturan Sandi Admin Dashboard
  if (text.startsWith("/setpass") || text.startsWith("/changepass")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    const parts = text.split(/\s+/);
    if (parts.length > 1) {
      const newPass = parts.slice(1).join(" ").trim();
      if (newPass.length < 12) {
        await sendText(env, chatId, "❌ Sandi minimal 12 karakter. Gunakan kombinasi huruf besar, huruf kecil, angka, dan simbol.");
        return;
      }
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('admin_password', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(newPass).run();
      const urls = await getAdminDashboardUrls(env);
      await sendText(env, chatId,
        "✅ *Sandi Administrator Berhasil Disimpan!*\n\n" +
        `🌐 *Dashboard:* ${urls.baseUrl}\n` +
        "👤 *Username:* `Multimediatama Ai Bot` (Otomatis terisi)\n" +
        "🔐 Sandi baru tersimpan. Nilainya tidak ditampilkan kembali demi keamanan.\n\n" +
        "Gunakan kredensial ini untuk login ke dashboard web:",
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "🖥️ Buka Dashboard Web", url: urls.baseUrl }],
              [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
            ]
          }
        }
      );
      return;
    }

    // Mode interaktif
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_admin_password')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_admin_password'
    `).bind(`admin_state_${userId}`).run();

    const currentPass = await getActiveAdminPassword(env);
    const isCustom = await hasCustomAdminPassword(env);

    await sendText(env, chatId,
      "🔐 *Pengaturan Sandi Dashboard Admin*\n\n" +
      `• Sandi saat ini: \`${currentPass}\`\n` +
      `• Sumber: ${isCustom ? "Kustom (Database D1)" : "Default (Cloudflare Secret/Fallback)"}\n\n` +
      "Silakan kirimkan sandi baru untuk akun administrator (minimal 12 karakter).\n\n" +
      "Tips:\n" +
      "• Ketik /cancel untuk membatalkan.\n" +
      "• Ketik /resetpass untuk kembali ke default Cloudflare.\n" +
      "• Atau gunakan langsung: /setpass <sandi_baru>"
    );
    return;
  }

  if (text.startsWith("/getpass") || text.startsWith("/cekpass")) {
    if (!admin) {
      await sendText(env, chatId,
        `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\`\n\n` +
        "💡 *Ingin mengaktifkan status admin sekarang?*\n" +
        "Ketik: `/claimadmin <sandi_admin>`"
      );
      return;
    }
    const urls = await getAdminDashboardUrls(env);
    const isCustom = await hasCustomAdminPassword(env);

    await sendText(env, chatId,
      "🔑 *Kredensial Login Dashboard Web Admin*\n\n" +
      `🌐 *URL Dashboard:* ${urls.baseUrl}\n` +
      "👤 *Nama Pengguna:* `Multimediatama Ai Bot` (Otomatis terisi)\n" +
      `🔑 *Sandi Aktif:* \`${urls.pass}\`\n` +
      `📌 *Sumber Sandi:* ${isCustom ? "Kustom (Database D1)" : "Default (Cloudflare Secret/Fallback)"}\n\n` +
      "Perintah bantuan:\n" +
      "• /setpass <sandi> : Ubah sandi dashboard web\n" +
      "• /resetpass : Reset sandi ke default Cloudflare",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🖥️ Buka Dashboard Web", url: urls.baseUrl }],
            [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
    return;
  }

  if (text.startsWith("/claimadmin")) {
    const parts = text.split(/\s+/);
    const pass = parts.slice(1).join(" ").trim();
    const expected = await getActiveAdminPassword(env);
    if (!pass) {
      await sendText(env, chatId,
        "👑 *Klaim Hak Akses Administrator*\n\n" +
        "Format perintah:\n`/claimadmin <sandi_administrator>`\n\n" +
        "Masukkan sandi admin yang telah dikonfigurasi oleh pemilik sistem."
      );
      return;
    }
    if (checkPassMatch(pass, expected, env)) {
      let currentAdmins = [];
      try {
        const row = await env.DB.prepare("SELECT value FROM settings WHERE key='admin_telegram_ids'").first();
        if (row?.value) currentAdmins = String(row.value).split(",").map(x => x.trim()).filter(Boolean);
      } catch {}
      if (!currentAdmins.includes(String(userId))) {
        currentAdmins.push(String(userId));
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES('admin_telegram_ids', ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
        `).bind(currentAdmins.join(",")).run();
      }
      await sendText(env, chatId,
        "👑 *Verifikasi Berhasil!*\n\n" +
        `Akun Telegram Anda (\`${userId}\`) sekarang resmi terdaftar sebagai *Administrator*.\n\n` +
        "Silakan gunakan perintah:\n" +
        "• /admin : Buka Panel Kontrol Administrator\n" +
        "• /getpass : Cek kredensial dan tautan 1-klik dashboard web\n" +
        "• /arsip : Kelola Arsip Dokumen",
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "👑 Panel Admin", callback_data: "menu_admin" }],
              [{ text: "🔙 Menu Utama", callback_data: "menu_home" }]
            ]
          }
        }
      );
    } else {
      await sendText(env, chatId, "❌ Sandi administrator salah. Klaim admin ditolak.");
    }
    return;
  }

  if (text.startsWith("/resetpass")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    await env.DB.prepare("DELETE FROM settings WHERE key='admin_password'").run();
    await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
    const urls = await getAdminDashboardUrls(env);
    await sendText(env, chatId,
      "✅ Sandi administrator kustom telah dihapus dari database D1.\n\n" +
      `Bot kembali menggunakan sandi default: \`${urls.pass}\``,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🖥️ Buka Dashboard Web", url: urls.baseUrl }],
            [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
    return;
  }

  if (text.startsWith("/reset")) {
    await env.DB.prepare("DELETE FROM messages WHERE telegram_id=?").bind(userId).run();
    await sendText(env, chatId, "Riwayat percakapan aktif sudah direset. Memori jangka panjang tetap tersimpan. Gunakan /forget untuk menghapusnya.", {
      reply_markup: {
        inline_keyboard: [[{ text: "🏠 Menu Utama", callback_data: "menu_home" }]]
      }
    });
    return;
  }
  if (text.startsWith("/forget")) {
    await env.DB.prepare("UPDATE users SET long_memory='' WHERE telegram_id=?").bind(userId).run();
    await sendText(env, chatId, "Memori jangka panjang akun ini telah dikosongkan.", {
      reply_markup: {
        inline_keyboard: [[{ text: "🏠 Menu Utama", callback_data: "menu_home" }]]
      }
    });
    return;
  }
  if (text.startsWith("/usage") || text.startsWith("/kuota") || lowerText === "cek kuota" || lowerText === "📊 cek kuota") {
    await sendUserQuotaStatus(env, chatId, userId, admin);
    return;
  }
  if (text.startsWith("/myid") || text.startsWith("/id")) {
    await sendText(env, chatId,
      `🆔 *Informasi Akun Telegram Anda:*\n\n` +
      "• ID Telegram: `" + userId + "`\n" +
      `• Status: ${admin ? "✅ Administrator" : "Pengguna biasa"}\n\n` +
      (admin
        ? "Anda memiliki akses administrator penuh."
        : "Untuk mendaftar sebagai admin, masukkan ID di atas ke variabel ADMIN_TELEGRAM_IDS di Cloudflare Worker Anda.")
    );
    return;
  }
  if (text.startsWith("/admin") || text.startsWith("/dashboard")) {
    const urls = await getAdminDashboardUrls(env);
    if (admin) {
      const isCustomPass = await hasCustomAdminPassword(env);
      await sendText(env, chatId,
        "👑 *Menu Administrator Aktif*\n\n" +
        `🌐 *Tautan Dashboard Web Admin:*\n${urls.baseUrl}\n\n` +
        "🔑 *Kredensial Login Dashboard:*\n" +
        "• *Nama Pengguna:* `Multimediatama Ai Bot` (Otomatis terisi)\n" +
        `• *Sandi:* \`${urls.pass}\`\n` +
        `• *Sumber Sandi:* ${isCustomPass ? "Kustom (Database D1)" : "Default (Cloudflare/Fallback)"}\n\n` +
        "Perintah Pengaturan Bot:\n" +
        "• /getpass : Cek kredensial login dashboard web\n" +
        "• /setpass <SANDI> : Ubah sandi administrator\n" +
        "• /resetpass : Reset sandi ke default Cloudflare\n" +
        "• /arsip : Buka Manajemen Arsip Dokumen Admin\n" +
        "• /karyawan : Pilih Karyawan AI spesialis\n" +
        "• /website : Buka menu pengaturan Daftar Website\n" +
        "• /setweb [main|katalog] <URL> : Atur URL Website\n" +
        "• /tambahweb <Nama> | <URL> : Tambah website lain ke daftar\n" +
        "• /hapusweb <Nama> : Hapus website lain dari daftar\n" +
        "• /setkuota <JUMLAH> : Atur kuota umum pengguna non-admin\n" +
        "• /setkuotauser <ID> <JUMLAH> : Atur kuota khusus untuk 1 pengguna\n" +
        "• /getkuotauser <ID> : Cek status kuota pengguna tertentu\n" +
        "• /resetkuotauser <ID> : Kembalikan kuota user ke kuota umum\n" +
        "• /getkuota : Cek batas kuota umum & statistik pemakaian\n" +
        "• /resetkuota : Kembalikan batas kuota umum ke default\n" +
        "• /resetuser <ID> : Reset pemakaian user tertentu hari ini\n" +
        "• /setkey [KEY] : Ganti API Key Gemini\n" +
        "• /getkey : Cek API Key yang aktif\n" +
        "• /resetkey : Hapus key kustom (kembali ke default)\n" +
        "• /usage : Cek penggunaan & kuota\n" +
        "• /whatsapp : Buka menu integrasi WhatsApp Multi-Device\n" +
        "• /dashboard : Tampilkan tautan dashboard web",
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "🖥️ Buka Dashboard Web", url: urls.baseUrl }],
              [{ text: "👥 Divisi Karyawan AI", callback_data: "menu_staff" }],
              [{ text: "📁 Arsip Dokumen Admin", callback_data: "menu_archives" }],
              [{ text: "🌐 Daftar Website", callback_data: "menu_websites" }],
              [{ text: "👑 Panel Admin Interaktif", callback_data: "menu_admin" }]
            ]
          }
        }
      );
    } else {
      await sendText(env, chatId,
        `⚠️ Perintah ini khusus administrator.\n\n` +
        "🆔 ID Telegram Anda: `" + userId + "`\n\n" +
        "💡 *Cara Mengaktifkan Akses Admin:*\n" +
        "• *Cara Cepat:* Ketik `/claimadmin <sandi_admin>` menggunakan sandi yang telah dikonfigurasi.\n" +
        "• *Cara Manual:* Tambahkan ID Telegram Anda di atas (`" + userId + "`) ke variabel `ADMIN_TELEGRAM_IDS` di Cloudflare Dashboard.\n\n" +
        `Setelah itu, ketik /admin untuk membuka dashboard (${urls.baseUrl}).`
      );
    }
    return;
  }

  // Perintah Integrasi Token ABM
  if (text.startsWith("/abm") || text === "/tokenabm") {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    await sendAdminAbmMenu(env, chatId);
    return;
  }

  // Perintah WhatsApp Gateway
  if (text.startsWith("/whatsapp") || text === "/wa") {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    await sendAdminWhatsAppMenu(env, chatId);
    return;
  }

  // Perintah Kunci & Kontrol Daya Laptop Windows 10 (Admin)
  if (text === "/laptop" || text.startsWith("/laptop ")) {
    await handleLaptopCommand(env, chatId, userId, text, admin, "https://multimedia-ai-bot.info-sakahayang.workers.dev");
    return;
  }

  // Perintah Pembuat Formulir Web Instan (Admin)
  if (text === "/form" || text.startsWith("/form ") || text === "/formulir" || text.startsWith("/formulir ")) {
    await handleWebFormsCommand(env, chatId, userId, text, admin, "https://multimedia-ai-bot.info-sakahayang.workers.dev");
    return;
  }

  if (/^\/waingat(\s|$)/i.test(text)) {
    await handleWaDailyReminderCommand(env, chatId, userId, text, admin);
    return;
  }

  if (/^\/sholat(\s|$)/i.test(text)) {
    await handlePrayerReminderCommand(env, chatId, userId, text, admin);
    return;
  }

  // Perintah Pengingat Jatuh Tempo Aset, Pajak, Domain & Servis (Admin)
  if (/^\/(tempo|jatuh|jatuhtempo|pengingat)(\s|$)/i.test(text)) {
    await handleExpiryCommand(env, chatId, userId, text, admin);
    return;
  }

  // Perintah Ruang Materi AI / NotebookLM Mini (Admin)
  if (/^\/(materi|notebook|tanya)(\s|$)/i.test(text)) {
    await handleNotebookCommand(env, chatId, userId, text, admin);
    return;
  }

  // Perintah Sewa CS AI Pintar / SaaS Klien (Admin)
  if (/^\/(cs|csai)(\s|$)/i.test(text)) {
    await handleCsSaasCommand(env, chatId, userId, text, admin, "https://multimedia-ai-bot.info-sakahayang.workers.dev");
    return;
  }

  // Pusat perintah instalasi dan pengelolaan Termux (Admin)
  if (/^\/termux(\s|$)/i.test(text)) {
    await handleTermuxCommand(env, chatId, text, admin);
    return;
  }

  // Perintah Pantau CCTV Universal & AI Security Guard (Admin)
  if (text === "/cctv" || text.startsWith("/cctv ")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const sub = text.split(/\s+/)[1]?.toLowerCase() || "";
    if (!sub || sub === "menu") {
      await sendAdminCctvMenu(env, chatId);
      return;
    }
    if (sub === "setting" || sub === "settings" || sub === "pengaturan" || sub === "patroli") {
      await sendAdminCctvSettingsMenu(env, chatId);
      return;
    }
    if (sub === "riwayat" || sub === "history" || sub === "log") {
      await sendCctvHistoryMenu(env, chatId);
      return;
    }
    if (sub === "scan") {
      await sendText(env, chatId, "🔍 *Memindai jaringan Wi-Fi lokal untuk mencari CCTV...*", { parse_mode: "Markdown" });
      const scanRes = await callGatewayCctv(env, "/cctv/scan", {}, 24000, "POST");
      if (!scanRes?.ok) {
        await sendText(env, chatId, `⚠️ ${scanRes?.error || "Auto-scan CCTV gagal."}`);
        return;
      }
      const devs = scanRes.devices || [];
      if (devs.length > 0 && env.DB) {
        await env.DB.prepare("INSERT INTO settings(key, value) VALUES('cctv_last_scan', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
          .bind(JSON.stringify(devs.slice(0, 15))).run().catch(() => {});
      }
      if (devs.length === 0) {
        await sendText(env, chatId, `🔍 Tidak ditemukan kamera CCTV di subnet \`${scanRes.subnet}\`. Gunakan tombol Tambah Kamera Manual di /cctv.`, { parse_mode: "Markdown" });
        return;
      }
      const lines = devs.slice(0, 10).map((d, i) => `${i + 1}. \`${d.ip}\` — *${escapeRadarMd(d.hint || d.brand)}* (Port: ${(d.ports || []).join(",")})`);
      const kb = devs.slice(0, 8).map((d, i) => ([{ text: `➕ Pasang ${d.ip} (${String(d.hint || d.brand).slice(0, 20)})`, callback_data: `cctv_qadd_${i}` }]));
      kb.push([{ text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]);
      await sendText(env, chatId, `✅ *Ditemukan ${devs.length} Perangkat CCTV di ${scanRes.subnet}:*\n\n${lines.join("\n")}`, { parse_mode: "Markdown", reply_markup: { inline_keyboard: kb } });
      return;
    }
    if (sub === "foto" || sub === "snap" || sub === "ai") {
      const cfg = await getCctvConfig(env);
      if (cfg.cameras.length === 0) {
        await sendText(env, chatId, "⚠️ Belum ada kamera terdaftar. Jalankan `/cctv scan` atau klik Tambah Kamera di `/cctv`.", { parse_mode: "Markdown" });
        return;
      }
      const cam = cfg.cameras[0];
      await telegram(env, "sendChatAction", { chat_id: chatId, action: "upload_photo" }).catch(() => {});
      const snap = await callGatewayCctv(env, "/cctv/snapshot", { camera: cam }, 24000, "POST");
      if (!snap?.ok || !snap.imageBase64) {
        await sendText(env, chatId, `⚠️ Gagal ambil foto dari *${escapeRadarMd(cam.name)}*: ${snap?.error || "tidak merespons"}`, { parse_mode: "Markdown" });
        return;
      }
      let caption = `📹 *${escapeRadarMd(cam.name)}*`;
      if (sub === "ai") {
        const aiReport = await analyzeCctvFrameWithAi(env, snap.imageBase64, snap.mimeType || "image/jpeg", cam.name, "inspect", cfg);
        if (aiReport?.summary) caption += `\n\n🧠 *Analisis AI:*\n${aiReport.summary}`;
      }
      await sendPhoto(env, chatId, { bytes: base64ToUint8Array(snap.imageBase64), filename: `${cam.id}.jpg` }, caption, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🧠 Analisis AI", callback_data: `cctv_ai_${cam.id}` }, { text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }]] }
      });
      return;
    }
    await sendAdminCctvMenu(env, chatId);
    return;
  }

  // Perintah Monitor & Kontrol Modem Wi-Fi (Admin)
  if (text === "/modem" || text.startsWith("/modem ")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const sub = text.split(/\s+/)[1]?.toLowerCase() || "";
    if (!sub || sub === "menu") {
      await sendAdminModemMenu(env, chatId);
      return;
    }
    if (sub === "setting" || sub === "settings" || sub === "config" || sub === "pengaturan") {
      await sendAdminModemSettingsMenu(env, chatId);
      return;
    }
    const cfg = await getModemConfig(env);
    if (!cfg.host && sub !== "status") {
      await sendText(env, chatId, "⚙️ Konfigurasi modem belum diisi. Silakan atur lewat tombol *⚙️ Pengaturan Modem* di bawah ini:", {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" }]] }
      });
      return;
    }
    if (sub === "reboot") {
      await sendText(env, chatId, "🔄 Mengirim perintah reboot ke modem Wi-Fi lewat jembatan Termux...");
      const res = await callGatewayModem(env, "/modem/action", { ...cfg, action: "reboot" }, 22000);
      if (res?.ok) {
        await sendText(env, chatId, `✅ ${res.message || "Perintah reboot berhasil dikirim! Wi-Fi akan menyala kembali dalam 1-2 menit."}`);
      } else {
        await sendText(env, chatId, `⚠️ Gagal reboot modem: ${res?.message || res?.error || "Modem tidak terjangkau."}`);
      }
      return;
    }

    await sendText(env, chatId, "⏳ Memantau status modem Wi-Fi & menguji kualitas koneksi...");
    const lastSnapshot = await getModemLastSnapshot(env);
    const res = await callGatewayModem(env, "/modem/status", cfg, 25000);
    if (res?.ok) {
      await saveModemLastSnapshot(env, res);
      await sendText(env, chatId, formatModemTelegramReport(res, false));
    } else if (lastSnapshot) {
      await sendText(env, chatId, `⚠️ ${res?.error || "Modem sedang tidak terjangkau."}\n\n${formatModemTelegramReport(lastSnapshot, true)}`);
    } else {
      await sendText(env, chatId, `⚠️ ${res?.error || "Modem belum terjangkau."}\n\nSilakan atur IP & login modem lewat menu pengaturan:`, {
        reply_markup: { inline_keyboard: [[{ text: "⚙️ Pengaturan Modem", callback_data: "modem_settings_menu" }]] }
      });
    }
    return;
  }

  // Perintah AI Radar & Filter Cerdas WhatsApp (Admin)
  if (text === "/radar" || text.startsWith("/radar ")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const sub = text.split(/\s+/)[1]?.toLowerCase() || "";
    if (sub === "on" || sub === "aktif") {
      await setWaRadarConfig(env, { enabled: true });
      await sendText(env, chatId, "🟢 *AI Radar WhatsApp Diaktifkan!* Semua sumber terpilih kini dipantau cerdas oleh AI.", { parse_mode: "Markdown" });
      await sendAdminWaRadarMenu(env, chatId);
      return;
    }
    if (sub === "off" || sub === "mati") {
      await setWaRadarConfig(env, { enabled: false });
      await sendText(env, chatId, "🔴 *AI Radar WhatsApp Dimatikan sementara.*", { parse_mode: "Markdown" });
      await sendAdminWaRadarMenu(env, chatId);
      return;
    }
    if (sub === "setting" || sub === "settings" || sub === "pengaturan") {
      await sendAdminWaRadarSettingsMenu(env, chatId);
      return;
    }
    if (sub === "digest" || sub === "ringkasan") {
      await sendText(env, chatId, "🧠 Menyusun Ringkasan Eksekutif AI 24 jam terakhir...");
      const d = await generateWaRadarDigest(env);
      await sendText(env, chatId, d.digest, { parse_mode: "Markdown" });
      return;
    }
    await sendAdminWaRadarMenu(env, chatId);
    return;
  }

  if (text.startsWith("/setwaurl")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const parts = text.split(/\s+/).slice(1);
    const inputUrl = (parts[0] || "").trim();
    const inputSecret = parts[1] ? parts.slice(1).join(" ").trim() : undefined;

    if (!inputUrl || !/^https?:\/\//i.test(inputUrl)) {
      await sendText(env, chatId,
        "⚙️ *Format Pengaturan URL WhatsApp Gateway:*\n" +
        "`/setwaurl <URL_GATEWAY> [SECRET]`\n\n" +
        "Contoh:\n`/setwaurl https://my-wa.up.railway.app multimedia-wa-secret-2026`"
      );
      return;
    }

    await setWaGatewayConfig(env, inputUrl, inputSecret);
    await sendText(env, chatId,
      "✅ *URL WhatsApp Gateway Berhasil Disimpan!*\n\n" +
      `🌐 URL: \`${inputUrl}\`\n` +
      `🔐 Secret: \`${inputSecret ? maskKey(inputSecret) : "(tetap / default)"}\`\n\n` +
      "Silakan buka menu WhatsApp untuk scan QR code.",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "📷 Scan QR Code", callback_data: "wa_scan_qr" }],
            [{ text: "📱 Kelola WhatsApp", callback_data: "menu_whatsapp" }]
          ]
        }
      }
    );
    return;
  }

  if (text.startsWith("/getwa") || text.startsWith("/cekwa")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    await sendAdminWhatsAppMenu(env, chatId);
    return;
  }

  // Perintah Kata Kunci & Mode WhatsApp
  if (text.startsWith("/wakt") || text.startsWith("/wakeywords") || text.startsWith("/wakeyword")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    await sendAdminWaKeywordsMenu(env, chatId);
    return;
  }

  if (text.startsWith("/setwakt ")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const raw = text.slice(9).trim();
    let parts = raw.split("|");
    if (parts.length < 2 && raw.includes("\n")) {
      parts = raw.split("\n");
    }
    if (parts.length < 2) {
      await sendText(env, chatId,
        "⚙️ *Format Pengaturan Kata Kunci WhatsApp:*\n" +
        "`/setwakt <kata_kunci> | <jawaban>`\n\n" +
        "📌 *Contoh 1 (Teks Tetap):*\n" +
        "`/setwakt Assalamualaikum | Waalaikumussalam`\n\n" +
        "📌 *Contoh 2 (Jawaban AI Gemini):*\n" +
        "`/setwakt tanya ai | [AI]`",
        { parse_mode: "Markdown" }
      );
      return;
    }
    const keyword = parts[0].trim();
    const reply = parts.slice(1).join("|").trim();
    if (!keyword || !reply) {
      await sendText(env, chatId, "⚠️ Kata kunci dan jawaban tidak boleh kosong.");
      return;
    }
    const keywords = await getWaKeywords(env);
    const idx = keywords.findIndex(k => k.keyword.toLowerCase() === keyword.toLowerCase());
    if (idx >= 0) {
      keywords[idx].reply = reply;
    } else {
      keywords.push({ keyword, reply });
    }
    await setWaKeywords(env, keywords);
    const isAi = reply.toUpperCase() === "[AI]";
    await sendText(env, chatId,
      `✅ *Kata Kunci WhatsApp Berhasil Disimpan!*\n\n` +
      `🔑 Kata Kunci: \`${keyword}\`\n` +
      `💬 Jawaban: ${isAi ? "🤖 _[Dijawab AI Gemini]_" : `"${reply}"`}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }],
            [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
          ]
        }
      }
    );
    return;
  }

  if (text.startsWith("/editwakt") || text.startsWith("/editwakeyword")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const raw = text.replace(/^\/(?:editwakt|editwakeyword)\s*/, "").trim();
    if (!raw) {
      const keywords = await getWaKeywords(env);
      if (keywords.length === 0) {
        await sendText(env, chatId, "Belum ada kata kunci terdaftar untuk diedit.");
        return;
      }
      const buttons = keywords.map((k, idx) => [
        { text: `✏️ ${k.keyword}`, callback_data: `wa_edit_kw_${idx}` }
      ]);
      buttons.push([{ text: "🔙 Kembali", callback_data: "wa_manage_keywords" }]);
      await sendText(env, chatId,
        "✏️ *Pilih Kata Kunci yang Ingin Diedit:*\n\nKetuk tombol di bawah untuk langsung mengedit kata kunci:",
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: buttons }
        }
      );
      return;
    }

    let parts = raw.split("|");
    if (parts.length < 2 && raw.includes("\n")) {
      parts = raw.split("\n");
    }
    if (parts.length < 2) {
      await sendText(env, chatId,
        "⚙️ *Format Edit Kata Kunci WhatsApp:*\n\n" +
        "📌 *Cara 1: Mengubah Jawaban Kata Kunci*\n" +
        "`/editwakt <kata_kunci> | <jawaban_baru>`\n" +
        "Contoh:\n" +
        "`/editwakt TOKEN ABM | Token baru: 12345`\n\n" +
        "📌 *Cara 2: Mengubah Kata Kunci Sekaligus Jawaban*\n" +
        "`/editwakt <kata_kunci_lama> | <kata_kunci_baru> | <jawaban_baru>`\n" +
        "Contoh:\n" +
        "`/editwakt TOKEN ABM | TOKEN UJIAN | Token ujian: 99999`\n\n" +
        "Atau ketik `/editwakt` saja untuk memilih lewat tombol interaktif.",
        { parse_mode: "Markdown" }
      );
      return;
    }

    const keywords = await getWaKeywords(env);
    if (parts.length === 2) {
      const targetKw = parts[0].trim().toLowerCase();
      const newReply = parts[1].trim();
      const idx = keywords.findIndex(k => k.keyword.toLowerCase() === targetKw);
      if (idx < 0) {
        await sendText(env, chatId, `⚠️ Kata kunci \`${parts[0].trim()}\` tidak ditemukan dalam daftar. Ketik \`/wakt\` untuk melihat daftar kata kunci.`);
        return;
      }
      keywords[idx].reply = newReply;
      await setWaKeywords(env, keywords);
      const isAi = newReply.toUpperCase() === "[AI]";
      await sendText(env, chatId,
        "✅ *Jawaban Kata Kunci Berhasil Diperbarui!*\n\n" +
        `🔑 Kata Kunci: \`${keywords[idx].keyword}\`\n` +
        `💬 Jawaban Baru: ${isAi ? "🤖 _[Dijawab AI Gemini]_" : `"${newReply}"`}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "✏️ Edit Kata Kunci Lain", callback_data: "wa_edit_keyword_prompt" }],
              [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }]
            ]
          }
        }
      );
      return;
    } else {
      const targetKw = parts[0].trim().toLowerCase();
      const newKeyword = parts[1].trim();
      const newReply = parts.slice(2).join("|").trim();
      const idx = keywords.findIndex(k => k.keyword.toLowerCase() === targetKw);
      if (idx < 0) {
        await sendText(env, chatId, `⚠️ Kata kunci lama \`${parts[0].trim()}\` tidak ditemukan dalam daftar.`);
        return;
      }
      keywords[idx] = { keyword: newKeyword, reply: newReply };
      await setWaKeywords(env, keywords);
      const isAi = newReply.toUpperCase() === "[AI]";
      await sendText(env, chatId,
        "✅ *Kata Kunci WhatsApp Berhasil Diperbarui!*\n\n" +
        `🔑 Kata Kunci: \`${newKeyword}\` _(diubah dari \`${parts[0].trim()}\`)_\n` +
        `💬 Jawaban: ${isAi ? "🤖 _[Dijawab AI Gemini]_" : `"${newReply}"`}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "✏️ Edit Kata Kunci Lain", callback_data: "wa_edit_keyword_prompt" }],
              [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }]
            ]
          }
        }
      );
      return;
    }
  }

  if (text.startsWith("/delwakt ")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const targetKw = text.slice(9).trim().toLowerCase();
    const keywords = await getWaKeywords(env);
    const filtered = keywords.filter(k => k.keyword.toLowerCase() !== targetKw);
    if (filtered.length === keywords.length) {
      await sendText(env, chatId, `⚠️ Kata kunci \`${targetKw}\` tidak ditemukan dalam daftar.`);
      return;
    }
    await setWaKeywords(env, filtered);
    await sendText(env, chatId, `🗑️ Kata kunci \`${targetKw}\` berhasil dihapus!`);
    await sendAdminWaKeywordsMenu(env, chatId);
    return;
  }

  if (text.startsWith("/wamode")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const parts = text.split(/\s+/).slice(1);
    const chosen = (parts[0] || "").toLowerCase().trim();
    if (chosen === "keyword" || chosen === "kata_kunci" || chosen === "hanya_kata_kunci") {
      await setWaReplyMode(env, "keyword_only");
      await sendText(env, chatId, "🔒 *Mode WhatsApp Diubah:* **Hanya Kata Kunci**.\nBot hanya akan membalas pesan yang cocok dengan kata kunci terdaftar. Pesan lain tidak akan dibalas otomatis.", { parse_mode: "Markdown" });
      await sendAdminWhatsAppMenu(env, chatId);
      return;
    } else if (chosen === "all" || chosen === "semua") {
      await setWaReplyMode(env, "all");
      await sendText(env, chatId, "🤖 *Mode WhatsApp Diubah:* **Semua Pesan (AI Bebas)**.\nBot otomatis membalas setiap pesan masuk dengan AI Gemini.", { parse_mode: "Markdown" });
      await sendAdminWhatsAppMenu(env, chatId);
      return;
    } else {
      const current = await getWaReplyMode(env);
      await sendText(env, chatId,
        "⚙️ *Pengaturan Mode Balasan WhatsApp:*\n\n" +
        `• Status saat ini: *${current === "keyword_only" ? "🔒 Hanya Kata Kunci (Dibatasi)" : "🤖 Semua Pesan (AI Bebas)"}*\n\n` +
        "Cara mengubah:\n" +
        "• `/wamode keyword` : Hanya membalas pesan yang cocok kata kunci terdaftar.\n" +
        "• `/wamode all` : Membalas semua pesan WhatsApp yang masuk via AI Gemini.",
        { parse_mode: "Markdown" }
      );
      return;
    }
  }

  // Perintah Izin Akses Dokumen WhatsApp
  if (text.startsWith("/wadoc") || text.startsWith("/listwadoc")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    await sendAdminWaDocAccessMenu(env, chatId);
    return;
  }

  if (text.startsWith("/addwadoc")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const raw = text.replace(/^\/addwadoc\s*/, "").trim();
    if (!raw) {
      await sendText(env, chatId,
        "⚙️ *Format Tambah Izin Akses Dokumen WhatsApp:*\n" +
        "`/addwadoc <nomor_hp> | <nama>`\n\n" +
        "📌 *Contoh 1 (Dengan Nama):*\n" +
        "`/addwadoc 081234567890 | Budi Santoso`\n\n" +
        "📌 *Contoh 2 (Hanya Nomor):*\n" +
        "`/addwadoc 081234567890`",
        { parse_mode: "Markdown" }
      );
      return;
    }
    let parts = raw.split("|");
    if (parts.length < 2 && raw.includes("\n")) {
      parts = raw.split("\n");
    }
    const phoneRaw = parts[0].trim();
    const nameRaw = parts[1] ? parts.slice(1).join("|").trim() : "Pengguna";
    const cleanPhone = normalizePhoneNumber(phoneRaw);
    if (!cleanPhone || cleanPhone.length < 8) {
      await sendText(env, chatId, "⚠️ Nomor telepon tidak valid (minimal 8 digit).");
      return;
    }
    const allowed = await getWaDocAllowedNumbers(env);
    const existingIdx = allowed.findIndex(item => item.phone === cleanPhone);
    if (existingIdx >= 0) {
      allowed[existingIdx].name = nameRaw;
    } else {
      allowed.push({ phone: cleanPhone, name: nameRaw });
    }
    await setWaDocAllowedNumbers(env, allowed);
    await sendText(env, chatId,
      `✅ *Izin Akses Dokumen WhatsApp Diberikan!*\n\n` +
      `📱 Nomor: \`+${cleanPhone}\`\n` +
      `👤 Nama: *${nameRaw}*\n\n` +
      "Nomor ini sekarang diizinkan untuk mencari, meminta, dan mengunduh berkas fisik dokumen di WhatsApp.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔐 Lihat Daftar Izin", callback_data: "wa_doc_access_menu" }],
            [{ text: "📱 Menu WhatsApp", callback_data: "menu_whatsapp" }]
          ]
        }
      }
    );
    return;
  }

  if (text.startsWith("/delwadoc")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const raw = text.replace(/^\/delwadoc\s*/, "").trim();
    if (!raw) {
      const allowed = await getWaDocAllowedNumbers(env);
      if (allowed.length === 0) {
        await sendText(env, chatId, "Belum ada nomor izin terdaftar untuk dihapus.");
        return;
      }
      const buttons = allowed.map((item, idx) => [
        { text: `🗑️ +${item.phone} (${item.name || "Pengguna"})`, callback_data: `wa_del_doc_${idx}` }
      ]);
      buttons.push([{ text: "🔙 Kembali", callback_data: "wa_doc_access_menu" }]);
      await sendText(env, chatId,
        "🗑️ *Pilih Nomor yang Ingin Dicabut Izin Aksesnya:*\n\nKetuk salah satu tombol di bawah:",
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: buttons }
        }
      );
      return;
    }
    const cleanPhone = normalizePhoneNumber(raw);
    const allowed = await getWaDocAllowedNumbers(env);
    const filtered = allowed.filter(item => item.phone !== cleanPhone);
    if (filtered.length === allowed.length) {
      await sendText(env, chatId, `⚠️ Nomor \`+${cleanPhone}\` tidak ditemukan dalam daftar izin akses.`);
      return;
    }
    await setWaDocAllowedNumbers(env, filtered);
    await sendText(env, chatId, `🗑️ Izin akses dokumen untuk *+${cleanPhone}* berhasil dicabut.`);
    await sendAdminWaDocAccessMenu(env, chatId);
    return;
  }

  if (text.startsWith("/waupdate")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const config = await getWaGatewayConfig(env);
    if (!config.url) {
      await sendText(env, chatId, "URL gateway belum dikonfigurasi.");
      return;
    }
    await sendText(env, chatId, "⏳ Mengirim perintah perbaruan kode ke WhatsApp Gateway di Termux...");
    try {
      const resp = await fetch(`${config.url.replace(/\/$/, "")}/update`, {
        method: "POST",
        headers: { "x-gateway-secret": config.secret || "multimedia-wa-secret-2026" },
        signal: AbortSignal.timeout(15000)
      });
      const resJson = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
      if (resJson.ok) {
        await sendText(env, chatId, "✅ *Gateway WhatsApp Berhasil Diperbarui!*\n\nGateway di Termux telah mengunduh kode terbaru dan sedang memulai ulang proses.");
      } else {
        await sendText(env, chatId, `⚠️ Gateway merespons: ${resJson.error || "Gagal memperbarui"}`);
      }
    } catch (e) {
      await sendText(env, chatId,
        `⚠️ Belum dapat memperbarui via remote: ${e.message}\n\n` +
        "Jalankan 1 perintah ini di Termux HP Anda:\n" +
        "`cd ~/wa-gateway && curl -sL https://multimedia-ai-bot.info-sakahayang.workers.dev/wa/files/index.js -o index.js && bash start.sh`"
      );
    }
    return;
  }

  if (text.startsWith("/warepair")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const config = await getWaGatewayConfig(env);
    if (!config.url) {
      await sendText(env, chatId, "URL gateway belum dikonfigurasi.");
      return;
    }
    await sendText(env, chatId, "⏳ Mengirim perintah penyegaran sesi enkripsi ke WhatsApp Gateway di Termux...");
    try {
      const resp = await fetch(`${config.url.replace(/\/$/, "")}/repair`, {
        method: "POST",
        headers: { "x-gateway-secret": config.secret || "multimedia-wa-secret-2026" },
        signal: AbortSignal.timeout(15000)
      });
      const resJson = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
      if (resJson.ok) {
        await sendText(env, chatId,
          "🛠️ *Sesi Enkripsi WhatsApp Berhasil Disegarkan!*\n\n" +
          "✅ File session ratchet korup telah dibersihkan secara aman.\n" +
          "🔒 Kredensial login WhatsApp Anda tetap aman & utuh (tidak perlu scan QR ulang).\n\n" +
          "Silakan coba tes kirim pesan lagi di WhatsApp sekarang."
        );
      } else {
        await sendText(env, chatId, `⚠️ Gateway merespons: ${resJson.error || "Gagal memperbaiki sesi"}`);
      }
    } catch (e) {
      await sendText(env, chatId, `⚠️ Belum dapat menghubungi gateway: ${e.message}`);
    }
    return;
  }

  if (text.startsWith("/setwadisclaimer")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const val = text.slice(16).trim();
    if (!val) {
      const current = await getWaAiDisclaimer(env);
      await sendText(env, chatId,
        "⚙️ *Pengaturan Keterangan Otomatis Balasan AI WhatsApp:*\n\n" +
        `Keterangan saat ini:\n${current}\n\n` +
        "Cara mengubah:\n" +
        "`/setwadisclaimer <teks baru>`\n\n" +
        "Contoh:\n" +
        "`/setwadisclaimer _🤖 Pesan ini dibuat & dijawab secara otomatis oleh asisten AI._`\n\n" +
        "Untuk menonaktifkan keterangan: `/setwadisclaimer off`",
        { parse_mode: "Markdown" }
      );
      return;
    }
    await setWaAiDisclaimer(env, val);
    const isOff = ["off", "none", "false", "0"].includes(val.toLowerCase());
    await sendText(env, chatId,
      isOff
        ? "✅ *Keterangan otomatis balasan AI WhatsApp dinonaktifkan.*"
        : `✅ *Keterangan otomatis balasan AI WhatsApp berhasil diperbarui:*\n\n${val}`,
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (text.startsWith("/wadisclaimer")) {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    const current = await getWaAiDisclaimer(env);
    await sendText(env, chatId,
      "📢 *Keterangan Otomatis Balasan AI WhatsApp Saat Ini:*\n\n" +
      `${current}\n\n` +
      "Ubah dengan perintah:\n`/setwadisclaimer <teks baru>`",
      { parse_mode: "Markdown" }
    );
    return;
  }

  // Permintaan Berkas / Dokumen Apapun Secara Langsung (Bahasa Alami)
  if (text) {
    const explicitFileMatch = text.match(/^(?:tolong\s+)?(?:bisa\s+)?(?:minta|kirimkan|kirim|ambilkan|ambil|unduh|download|carikan|cari|get)\s+(?:file|dokumen|berkas|arsip)\s+(.+)$/i);
    const directMintaMatch = text.match(/^(?:tolong\s+)?(?:bisa\s+)?minta\s+(.+)$/i);

    let candidateQuery = null;
    if (explicitFileMatch) {
      candidateQuery = explicitFileMatch[1].replace(/[?!.]+$/, "").trim();
    } else if (admin && directMintaMatch) {
      const potential = directMintaMatch[1].replace(/[?!.]+$/, "").trim();
      const isConversational = /^(saran|ide|pendapat|penjelasan|rekomendasi|bantuan|tips|cerita|puisi|nasihat|resep|menu|jawaban)\b/i.test(potential);
      if (!isConversational && potential.length >= 2) {
        candidateQuery = potential;
      }
    }

    if (candidateQuery && candidateQuery.length >= 2 && !candidateQuery.startsWith("/")) {
      if (!admin) {
        if (explicitFileMatch) {
          await sendText(env, chatId, "⚠️ Permintaan unduhan berkas/dokumen sistem khusus untuk administrator bot.");
          return;
        }
      } else {
        await handleAdminFileRequest(env, chatId, userId, candidateQuery);
        return;
      }
    }
  }

  const maintenance = await env.DB.prepare("SELECT value FROM settings WHERE key='maintenance'").first();
  if (maintenance?.value === "1" && !admin) {
    await sendText(env, chatId, "Bot sedang dalam pemeliharaan. Silakan coba beberapa saat lagi.");
    return;
  }
  const userTz = await getUserTimezone(env, userId);

  // --- VERIFIKASI BUKTI TRANSFER DANA OTOMATIS OLEH AI VISION ---
  if (message.photo?.length || (message.document && (message.document.mime_type || "").startsWith("image/"))) {
    const isHandledReceipt = await handleIncomingPaymentReceipt(env, chatId, userId, user, admin, message, userTz);
    if (isHandledReceipt) return;
  }

  if (!await allowed(env, userId, admin, userTz)) {
    const effective = await getEffectiveUserLimit(env, userId);
    const tzMeta = TIMEZONE_OPTIONS[userTz] || { name: userTz, short: userTz };
    const quotaExceededText = user.is_blocked
      ? "Akses Anda dibatasi administrator."
      : (effective.extraQuota > 0
          ? `Kuota pesan Anda telah habis. Sisa kuota tambahan: ${effective.extraQuota}.`
          : `Kuota pesan harian Anda (${effective.baseLimit} pesan) telah habis. Coba lagi besok setelah reset harian pukul 00:00 ${tzMeta.short}, atau ketik /beli untuk top-up kuota instan tanpa batas.`);
    await sendText(env, chatId, quotaExceededText);
    return;
  }

  let incoming;
  try {
    incoming = await extractIncoming(env, message);
    if (incoming.skipAI) { await sendText(env, chatId, incoming.prompt); return; }
    if (!incoming.prompt && !incoming.media) {
      await sendText(env, chatId, "Kirim pertanyaan dalam bentuk teks, foto, PDF, atau audio.");
      return;
    }
    const maxBytes = Number(env.MAX_FILE_MB || 15) * 1024 * 1024;
    if (incoming.media && incoming.media.bytes.byteLength > maxBytes) {
      await sendText(env, chatId, `Ukuran file melebihi batas ${env.MAX_FILE_MB || 15} MB.`);
      return;
    }

    await telegram(env, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
    let history = [];
    let userRole = "general";
    try { history = await getHistory(env, userId); } catch (hErr) { console.warn("getHistory TG non-fatal:", hErr?.message || hErr); }
    try { userRole = await getUserRole(env, userId); } catch (rErr) { console.warn("getUserRole TG non-fatal:", rErr?.message || rErr); }
    const selectedRole = ROLE_CONFIG[userRole] || ROLE_CONFIG.general;

    const answer = await askGemini(env, {
      prompt: incoming.prompt,
      history,
      memory: user?.long_memory || "",
      media: incoming.media,
      role: userRole,
      timezone: userTz
    });

    try { await incrementUsage(env, userId, userTz); } catch (iErr) { console.warn("incrementUsage TG non-fatal:", iErr?.message || iErr); }
    try { await saveMessage(env, userId, "user", incoming.prompt || "[Lampiran media]"); } catch {}
    try { await saveMessage(env, userId, "model", answer); } catch {}

    const formattedAnswer = userRole !== "general"
      ? `*${selectedRole.badge}*\n\n${answer}`
      : answer;

    await sendText(env, chatId, formattedAnswer, {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "🏠 Menu Utama", callback_data: "menu_home" },
            { text: "👥 Karyawan AI", callback_data: "menu_staff" }
          ],
          [
            { text: "🌐 Website & Katalog", callback_data: "menu_websites" },
            { text: "💎 Beli Kuota Pesan", callback_data: "user_buy_quota" }
          ]
        ]
      }
    });

    // Refresh long-term memory every 10 user messages; failures do not interrupt replies.
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE telegram_id=? AND role='user'")
      .bind(userId).first();
    if (Number(count?.n || 0) > 0 && Number(count.n) % 10 === 0) {
      try {
        const recent = await getHistory(env, userId);
        const memory = await summarizeMemory(env, user.long_memory || "", recent);
        await env.DB.prepare("UPDATE users SET long_memory=? WHERE telegram_id=?")
          .bind(memory.slice(0, 3000), userId).run();
      } catch (e) { console.error("Memory update failed", e); }
    }
  } catch (error) {
    console.error("Message processing error:", JSON.stringify({
      name: error?.name,
      message: error?.message,
      stack: error?.stack
    }));

    await sendText(
      env,
      chatId,
      `⚠️ ${formatFriendlyAiError(error, admin)}`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🏠 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
  }
}

const ADMIN_HTML = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Multimediatama Ai Bot — Dashboard Admin</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#0b1020;color:#e8edf7;font:15px system-ui,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;min-height:100vh}
main{max-width:1000px;margin:auto;padding:24px}
h1{margin:0 0 6px;font-size:24px}
h2{margin:0 0 8px;font-size:20px}
h3{margin:0 0 12px;font-size:16px;color:#f1f5f9}
.muted{color:#94a3b8}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin:20px 0}
.card{background:#151e33;border:1px solid #263451;border-radius:14px;padding:18px}
.num{font-size:28px;font-weight:700;color:#60a5fa;margin-top:4px}
input,textarea,button{font:inherit;border-radius:10px;padding:12px;border:1px solid #334155;background:#0f172a;color:white;width:100%;transition:border-color .15s}
input:focus,textarea:focus{outline:none;border-color:#3b82f6}
.readonly-input{background:#0f172a;color:#60a5fa;border:1px solid #3b82f6;font-weight:700;cursor:default}
button{background:#2563eb;border:0;font-weight:600;margin-top:8px;cursor:pointer}
button:hover{background:#1d4ed8}
button:active{opacity:0.9}
.panel{background:#151e33;padding:20px;border-radius:14px;margin:16px 0;border:1px solid #263451}
table{width:100%;border-collapse:collapse}
td,th{text-align:left;padding:10px 12px;border-bottom:1px solid #293650;font-size:13px}
th{color:#94a3b8;font-weight:600}
small{color:#94a3b8}
.badge{display:inline-block;padding:3px 8px;border-radius:6px;font-size:12px;font-weight:600}
.badge-blue{background:#1e3a8a;color:#bfdbfe}
.badge-green{background:#064e3b;color:#a7f3d0}
.login-box{max-width:440px;margin:50px auto;background:#151e33;border:1px solid #263451;border-radius:18px;padding:28px;box-shadow:0 12px 36px rgba(0,0,0,0.4)}
.pass-wrapper{position:relative;display:flex;align-items:center}
.pass-wrapper input{padding-right:45px}
.eye-btn{position:absolute;right:6px;width:36px;height:36px;margin:0;padding:0;display:flex;align-items:center;justify-content:center;background:transparent;border:0;color:#94a3b8;cursor:pointer;font-size:18px;border-radius:8px}
.eye-btn:hover{background:rgba(255,255,255,0.06);color:#e2e8f0}
.grid-2{display:grid;grid-template-columns:1fr 1fr;gap:10px}@media(max-width:600px){.grid-2{grid-template-columns:1fr}main{padding:14px}.login-box{margin:24px 8px;padding:20px}.tablewrap{overflow:auto}}
html{scroll-behavior:smooth}
.quick-nav{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 18px;padding:10px 12px;background:#11192e;border:1px solid #263451;border-radius:12px;position:sticky;top:8px;z-index:20;backdrop-filter:blur(8px)}
.quick-nav a{text-decoration:none;color:#cbd5e1;background:#1e293b;border:1px solid #334155;padding:7px 12px;border-radius:9px;font-size:12.5px;font-weight:600;transition:all .15s;white-space:nowrap}
.quick-nav a:hover{background:#2563eb;border-color:#3b82f6;color:#fff}
.quick-nav a.nav-modem{background:#0c4a6e;border-color:#0284c7;color:#e0f2fe}
.quick-nav a.nav-modem:hover{background:#0284c7;color:#fff}
</style>
</head>
<body>

<!-- VIEW: LOGIN CARD -->
<div id="loginView" style="display:block;padding:12px">
  <div class="login-box">
    <div style="text-align:center;margin-bottom:22px">
      <div style="display:inline-flex;align-items:center;justify-content:center;width:60px;height:60px;background:#1e293b;border:2px solid #3b82f6;border-radius:16px;font-size:30px;margin-bottom:12px;box-shadow:0 8px 20px rgba(37,99,235,0.25)">🤖</div>
      <h2>Multimediatama Ai Bot</h2>
      <div class="muted" style="font-size:14px">Masuk ke Panel Administrator</div>
    </div>

    <form onsubmit="event.preventDefault(); handleLogin();">
      <div style="margin-bottom:14px">
        <label style="display:block;margin-bottom:6px;font-size:13px;font-weight:600;color:#cbd5e1">Nama Pengguna (Username)</label>
        <div style="position:relative">
          <input id="loginUsername" type="text" value="Multimediatama Ai Bot" autocomplete="username" class="readonly-input" />
          <span class="badge badge-blue" style="position:absolute;right:10px;top:50%;transform:translateY(-50%)">Otomatis Terisi</span>
        </div>
      </div>

      <div style="margin-bottom:16px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <label style="font-size:13px;font-weight:600;color:#cbd5e1">Sandi Administrator</label>
          <span id="charCount" style="font-size:11px;color:#94a3b8"></span>
        </div>
        <div class="pass-wrapper">
          <input id="loginPassword" type="password" placeholder="Masukkan sandi administrator..." autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" autofocus oninput="updateCharCount()" />
          <button type="button" class="eye-btn" onclick="togglePassVisibility()" title="Lihat/Sembunyikan Sandi">
            <span id="eyeIcon">👁️</span>
          </button>
        </div>
      </div>

      <button type="submit" id="btnLogin">Masuk ke Dashboard</button>
    </form>

    <div id="loginMsg" style="display:none;margin-top:14px;padding:12px 14px;border-radius:10px;font-size:13px;line-height:1.5"></div>

    <div style="margin-top:20px;padding-top:16px;border-top:1px solid #1e293b;text-align:center;font-size:12px;color:#64748b;line-height:1.6">
      Lupa sandi? Periksa atau ubah langsung melalui bot Telegram dengan perintah <code style="color:#93c5fa">/getpass</code> atau <code style="color:#93c5fa">/setpass &lt;sandi_baru&gt;</code>
    </div>
  </div>
</div>

<!-- VIEW: DASHBOARD -->
<main id="dashboardView" style="display:none">
  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:16px;padding-bottom:14px;border-bottom:1px solid #1e293b">
    <div>
      <h1>Multimediatama Ai Bot</h1>
      <div class="muted">Dashboard Administrator</div>
    </div>
    <div style="display:flex;align-items:center;gap:10px;background:#151e33;border:1px solid #263451;padding:8px 14px;border-radius:10px">
      <div style="font-size:13px">
        <span class="muted">Login:</span> <strong style="color:#60a5fa">Multimediatama Ai Bot</strong>
      </div>
      <button onclick="handleLogout()" style="width:auto;margin:0;padding:6px 12px;font-size:12px;background:#334155;border-radius:6px">Keluar</button>
    </div>
  </div>

  <nav class="quick-nav" aria-label="Menu Cepat Admin">
    <a href="#radarPanel" class="nav-modem" style="background:#3b0764;border-color:#9333ea;color:#f3e8ff">🎯 AI Radar WA</a>
    <a href="#cctvPanel" class="nav-modem" style="background:#064e3b;border-color:#10b981;color:#d1fae5">📹 Pantau CCTV AI</a>
    <a href="#modemPanel" class="nav-modem">📡 Modem Wi-Fi &amp; Pengaturan</a>
    <a href="#waPanel">📱 WhatsApp Gateway</a>
    <a href="#webPanel">🌐 Website</a>
    <a href="#archivePanel">📁 Arsip</a>
    <a href="#quotaPanel">💎 Kuota &amp; Harga</a>
    <a href="#factoryPanel">🤖 Pabrik Bot</a>
    <a href="#securityPanel">🔑 API &amp; Sandi</a>
    <a href="#usersPanel">👥 Pengguna</a>
    <a href="#selfHealingPanel" style="background:#4c1d95;border-color:#8b5cf6;color:#ede9fe">🛠️ AI Self-Healing</a>
  </nav>

  <section class="panel" id="selfHealingPanel" style="border:1px solid #7c3aed;background:#17152d">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div>
        <h3 style="margin-bottom:5px">🛠️ AI Self-Healing Core</h3>
        <p class="muted" style="margin:0">Pantau kesehatan bot, kendalikan pemindaian otomatis, dan tinjau insiden dari dashboard admin.</p>
      </div>
      <span id="shRuntimeBadge" style="padding:6px 10px;border-radius:20px;background:#334155;color:#cbd5e1;font-size:12px">Memuat status…</span>
    </div>
    <div class="grid-2" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:16px 0">
      <div style="background:#0f172a;border:1px solid #334155;border-radius:10px;padding:14px">
        <div class="muted" style="font-size:12px">Pemantauan otomatis</div>
        <div id="shEnabledText" style="font-size:19px;font-weight:700;margin:5px 0">—</div>
        <button id="shToggleBtn" onclick="toggleSelfHealing()" style="width:auto;margin:5px 0 0;background:#6d28d9">Memuat…</button>
      </div>
      <div style="background:#0f172a;border:1px solid #334155;border-radius:10px;padding:14px">
        <div class="muted" style="font-size:12px">Pemeriksaan manual</div>
        <div style="font-size:14px;margin:7px 0;color:#cbd5e1">Jalankan health scan sekarang.</div>
        <button id="shScanBtn" onclick="runSelfHealingScan()" style="width:auto;background:#0369a1">🔍 Jalankan Pemindaian</button>
      </div>
    </div>
    <p id="shMessage" class="muted" role="status" style="min-height:20px"></p>
    <p id="shCooldown" class="muted" role="status" style="min-height:18px;font-size:12px"></p>
    <p id="shLastRefresh" class="muted" style="font-size:11px;margin:0 0 8px">Pembaruan otomatis setiap 30 detik saat dashboard terbuka.</p>
    <h4 style="margin:16px 0 8px;color:#c4b5fd">Kesehatan Komponen</h4>
    <div id="shChecks" class="muted">Belum ada data.</div>
    <h4 style="margin:18px 0 8px;color:#c4b5fd">Insiden Terbaru</h4>
    <div id="shIncidents" class="muted">Belum ada data.</div>
    <h4 style="margin:18px 0 8px;color:#c4b5fd">Tindakan &amp; Persetujuan</h4>
    <div id="shActions" class="muted">Belum ada data.</div>
    <p class="muted" style="font-size:12px;margin:14px 0 0">Catatan: persetujuan tindakan berisiko tetap melalui Telegram sesuai kebijakan hybrid. Dashboard ini tidak melakukan merge atau deployment.</p>
  </section>

  <div class="grid">
    <div class="card"><small>Total pengguna</small><div class="num" id="users">—</div></div>
    <div class="card"><small>Pesan hari ini</small><div class="num" id="messages">—</div></div>
    <div class="card"><small>Pengguna aktif hari ini</small><div class="num" id="active">—</div></div>
  </div>

  <div class="panel">
    <h3>Divisi Karyawan AI Spesialis</h3>
    <p class="muted">Sistem dilengkapi 6 Karyawan AI otomatis:</p>
    <ul style="padding-left:20px;line-height:1.8;margin:0">
      <li><strong>🎵 TikTok Affiliate:</strong> Riset hook FYP, naskah video review, CTA keranjang kuning</li>
      <li><strong>🛍️ Shopee Affiliate:</strong> Copy racun Shopee, promo diskon/ongkir, Shopee Video</li>
      <li><strong>📘 Konten Facebook:</strong> Postingan feed storytelling, Cerita/Story, dan FB Reels</li>
      <li><strong>💻 Tim IT & Developer:</strong> Pemrograman, debug bug, arsitektur API & Workers</li>
      <li><strong>📋 Sekretaris Eksekutif:</strong> Korespondensi surat dinas, email bisnis, notula rapat</li>
      <li><strong>💰 Staff Keuangan:</strong> Kalkulasi HPP, margin laba, pencatatan cash flow, budgeting</li>
    </ul>
  </div>

  <div class="panel" id="webPanel">
    <h3>🌐 Pengaturan Daftar Website</h3>
    <p class="muted" style="margin-bottom:14px">Kelola Website Utama, Website Katalog, dan Website Lain yang ditampilkan ke seluruh pengguna.</p>

    <div style="margin-bottom:18px">
      <h4 style="margin:0 0 6px;font-size:14px;color:#93c5fd">1. Website Utama</h4>
      <input id="webMain" placeholder="https://website-utama.com" style="margin-bottom:10px" />
      <h4 style="margin:0 0 6px;font-size:14px;color:#93c5fd">2. Website Katalog</h4>
      <input id="webCatalog" placeholder="https://katalog.website.com" style="margin-bottom:10px" />
      <button onclick="saveWebsites()">Simpan Website Utama &amp; Katalog</button>
      <p id="webMsg" class="muted" style="margin-top:6px"></p>
    </div>

    <hr style="border:0;border-top:1px solid #263451;margin:22px 0" />

    <div>
      <h4 style="margin:0 0 6px;font-size:15px;color:#60a5fa">➕ Tambah Website Lain</h4>
      <p class="muted" style="font-size:13px;margin:0 0 12px">Tambahkan tautan website lainnya (seperti Toko Online, Shopee/Tokopedia, Blog, Portofolio, Media Sosial, dll) untuk ditambahkan ke daftar website bot.</p>
      
      <div class="grid-2" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Nama / Judul Website</label>
          <input id="otherWebName" placeholder="Contoh: Toko Shopee Resmi" />
        </div>
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Alamat URL Website</label>
          <input id="otherWebUrl" placeholder="https://shopee.co.id/toko-anda" />
        </div>
      </div>
      <button onclick="addOtherWeb()" style="background:#059669;font-weight:600">➕ Tambah Website</button>
      <p id="otherWebMsg" class="muted" style="margin-top:6px"></p>

      <div style="margin-top:18px">
        <label style="display:block;margin-bottom:8px;font-size:13px;font-weight:600;color:#cbd5e1">Daftar Website Lain yang Aktif:</label>
        <div class="tablewrap">
          <table>
            <thead>
              <tr>
                <th style="width:36px">No</th>
                <th>Nama Website</th>
                <th>URL Website</th>
                <th style="width:90px;text-align:center">Aksi</th>
              </tr>
            </thead>
            <tbody id="otherWebTableBody">
              <tr><td colspan="4" class="muted" style="text-align:center;padding:12px">Memuat daftar website...</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </div>

  <div class="panel" id="archivePanel">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
      <div>
        <h3 style="margin:0 0 4px">📁 Arsip Dokumen Admin (Khusus Admin)</h3>
        <p class="muted" style="margin:0;font-size:13px">Unggah, kelola, dan unduh dokumen/berkas format apapun (ZIP, RAR, 7Z, PDF, DOCX, XLSX, TXT, kode, gambar, dll).</p>
      </div>
      <div id="archiveStatsBadge" class="badge badge-blue">0 Berkas</div>
    </div>

    <!-- PENGATURAN GITHUB TOKEN -->
    <div style="background:#0f172a;border:1px solid #263451;padding:14px;border-radius:12px;margin-bottom:18px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
        <h4 style="margin:0;font-size:14px;color:#38bdf8">🐙 Integrasi Repositori GitHub Bot</h4>
        <div id="ghStatusBadge" class="badge" style="background:#1e293b;color:#94a3b8">Memuat status GitHub...</div>
      </div>
      <p class="muted" style="margin:0 0 10px;font-size:13px">
        Dokumen yang diunggah akan otomatis dicommit dan disimpan ke repositori GitHub:
        <a href="https://github.com/sakahayang-code/multimedia-ai-bot/tree/main/archives" target="_blank" style="color:#60a5fa;text-decoration:underline">sakahayang-code/multimedia-ai-bot/archives/</a>
      </p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <input type="password" id="newGhToken" placeholder="Tempel GitHub Personal Access Token (ghp_...)" style="flex:1;min-width:240px" />
        <button onclick="saveGhToken()" style="background:#2563eb;width:auto;margin:0;padding:10px 18px">Simpan Token</button>
        <button onclick="resetGhToken()" style="background:#475569;width:auto;margin:0;padding:10px 14px">Reset</button>
      </div>
      <div id="ghTokenMsg" class="muted" style="margin-top:6px;font-size:12px"></div>
      <div style="margin-top:6px;font-size:12px;color:#64748b">
        Belum punya token? <a href="https://github.com/settings/tokens/new?scopes=repo&description=Multimedia-AI-Bot-Archives" target="_blank" style="color:#60a5fa;text-decoration:underline">Buat GitHub Token dengan izin repo di sini</a>.
      </div>
    </div>

    <!-- FORM UNGGAH DOKUMEN -->
    <div style="background:#0f172a;border:1px solid #263451;padding:16px;border-radius:12px;margin-bottom:18px">
      <h4 style="margin:0 0 10px;font-size:14px;color:#60a5fa">📤 Unggah Berkas / Dokumen Baru</h4>
      <div class="grid-2" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:10px">
        <div>
          <label style="display:block;margin-bottom:6px;font-size:12px;color:#94a3b8">Pilih Berkas (Format Bebas)</label>
          <input type="file" id="archiveFileInput" style="padding:8px;background:#151e33;border:1px solid #334155" />
        </div>
        <div>
          <label style="display:block;margin-bottom:6px;font-size:12px;color:#94a3b8">Keterangan / Catatan (Opsional)</label>
          <input type="text" id="archiveFileNotes" placeholder="Contoh: Laporan Keuangan 2026, Skrip Backup, dll." />
        </div>
      </div>
      <button id="btnUploadArchive" onclick="uploadArchiveFile()" style="background:#0284c7;font-weight:600;width:auto;padding:10px 22px">
        📤 Unggah ke Arsip Admin
      </button>
      <div id="archiveUploadMsg" class="muted" style="margin-top:8px;font-size:13px"></div>
    </div>

    <!-- DAFTAR TABEL ARSIP -->
    <div>
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px">
        <label style="font-size:14px;font-weight:600;color:#cbd5e1">Daftar Dokumen Tersimpan:</label>
        <input type="text" id="archiveSearchInput" oninput="filterArchives()" placeholder="🔍 Cari nama file atau catatan..." style="max-width:260px;padding:6px 12px;font-size:13px" />
      </div>
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th style="width:36px">No</th>
              <th>Nama File</th>
              <th style="width:100px">Ukuran</th>
              <th style="width:90px">Format</th>
              <th style="width:130px">Tanggal</th>
              <th>Catatan</th>
              <th style="width:160px;text-align:center">Aksi</th>
            </tr>
          </thead>
          <tbody id="archiveTableBody">
            <tr><td colspan="7" class="muted" style="text-align:center;padding:14px">Memuat arsip dokumen...</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <div class="panel" id="quotaPanel">
    <h3>Pengaturan Kuota Pengguna Non-Admin</h3>
    <p class="muted">Batas kuota harian saat ini: <strong id="activeQuota" style="color:#60a5fa">—</strong> pesan/hari (<span id="quotaSource">—</span>)</p>
    <input id="newQuota" type="number" placeholder="Masukkan batas kuota baru (contoh: 50)" />
    <button onclick="saveQuota()">Simpan Batas Kuota</button>
    <button onclick="resetQuota()" style="background:#475569;margin-top:6px">Reset ke Default Cloudflare</button>
    <p id="quotaMsg" class="muted"></p>
  </div>

  <div class="panel">
    <h3>💎 Pengaturan Daftar Harga Paket Kuota AI</h3>
    <p class="muted">Kelola paket kuota pesan AI yang dapat dibeli oleh pengguna via Telegram dan WhatsApp.</p>
    <div style="overflow-x:auto;margin-top:10px">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead>
          <tr style="border-bottom:1px solid #334155;color:#94a3b8;text-align:left">
            <th style="padding:8px">Nama Paket</th>
            <th style="padding:8px">Jumlah Kuota</th>
            <th style="padding:8px">Harga (Rp)</th>
            <th style="padding:8px">Aksi</th>
          </tr>
        </thead>
        <tbody id="quotaPackagesTable">
          <tr><td colspan="4" class="muted" style="text-align:center;padding:12px">Memuat paket...</td></tr>
        </tbody>
      </table>
    </div>

    <div style="margin-top:16px;padding-top:12px;border-top:1px solid #334155">
      <h4 style="margin:0 0 8px 0;font-size:14px;color:#e2e8f0">Tambah / Perbarui Paket Kuota</h4>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px">
        <input id="pkgName" placeholder="Nama Paket (misal: Paket Hemat)" />
        <input id="pkgQuota" type="number" placeholder="Jumlah Kuota (misal: 50)" />
        <input id="pkgPrice" type="number" placeholder="Harga (misal: 10000)" />
      </div>
      <button onclick="saveQuotaPackage()" style="margin-top:8px">💾 Simpan Paket</button>
      <button onclick="resetQuotaPackagesDefault()" style="background:#475569;margin-top:8px;margin-left:6px">🔄 Reset ke Standar</button>
      <p id="pkgMsg" class="muted"></p>
    </div>
  </div>

  <div class="panel" id="factoryPanel">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
      <div>
        <h3 style="margin:0 0 4px">🤖 Pabrik Bot AI (Multi-Bot Generator)</h3>
        <p class="muted" style="margin:0;font-size:13px">Daftarkan dan produksi bot Telegram baru secara mandiri. Masing-masing bot memiliki persona AI, token, dan kuota terpisah.</p>
      </div>
      <div id="botStatsBadge" class="badge badge-blue">Memuat...</div>
    </div>

    <!-- TABEL BOT ANAK -->
    <div style="overflow-x:auto;margin-top:10px">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead>
          <tr style="border-bottom:1px solid #334155;color:#94a3b8;text-align:left">
            <th style="padding:8px">Nama &amp; Akun</th>
            <th style="padding:8px">Token</th>
            <th style="padding:8px">Kuota/Hari</th>
            <th style="padding:8px">Status</th>
            <th style="padding:8px;text-align:center">Aksi</th>
          </tr>
        </thead>
        <tbody id="botsTableBody">
          <tr><td colspan="5" class="muted" style="text-align:center;padding:12px">Memuat bot anak...</td></tr>
        </tbody>
      </table>
    </div>

    <!-- FORM DAFTARKAN BOT BARU -->
    <div style="margin-top:16px;padding:14px;background:#0f172a;border:1px solid #263451;border-radius:10px">
      <h4 style="margin:0 0 8px;font-size:14px;color:#60a5fa">➕ Daftarkan Bot Telegram Baru</h4>
      <p class="muted" style="font-size:12px;margin:0 0 10px">
        Buat bot baru di <a href="https://t.me/BotFather" target="_blank" style="color:#60a5fa;text-decoration:underline">@BotFather</a> di Telegram, lalu tempel tokennya di bawah ini:
      </p>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:10px">
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Bot Token (@BotFather) *</label>
          <input id="newBotToken" placeholder="Contoh: 123456789:ABCdefGHI..." style="margin:0" />
        </div>
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Nama / Judul Bot (Opsional)</label>
          <input id="newBotTitle" placeholder="Contoh: CS Toko Baju Online" style="margin:0" />
        </div>
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Kuota Pesan Harian</label>
          <input id="newBotQuota" type="number" value="30" placeholder="30" style="margin:0" />
        </div>
      </div>
      <div style="margin-bottom:10px">
        <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Instruksi Sistem / Persona AI (Prompt Khusus)</label>
        <textarea id="newBotPrompt" rows="3" placeholder="Contoh: Anda adalah Asisten Layanan Pelanggan Toko Baju Online. Jawab pertanyaan seputar ukuran, bahan kain, dan pemesanan dengan ramah dan sopan." style="margin:0"></textarea>
      </div>
      <div style="margin-bottom:10px">
        <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">API Key Gemini Khusus (Opsional, kosongkan untuk memakai default server)</label>
        <input id="newBotGeminiKey" placeholder="AIzaSy... (Opsional)" style="margin:0" />
      </div>
      <button id="btnRegisterBot" onclick="registerNewBot()" style="background:#0284c7;font-weight:600;padding:10px 22px">
        🚀 Daftarkan &amp; Pasang Webhook Otomatis
      </button>
      <p id="botMsg" class="muted" style="margin-top:8px;font-size:13px"></p>
    </div>
  </div>

  <div class="panel" id="securityPanel">
    <h3>Pengaturan API Key Gemini</h3>
    <p class="muted">Key aktif: <strong id="activeKey" style="color:#60a5fa">—</strong> (<span id="keySource">—</span>) &bull; Model: <span id="activeModel">—</span></p>
    <p class="muted">Dapatkan API Key di <a href="https://aistudio.google.com/" target="_blank" style="color:#60a5fa;text-decoration:underline">Google AI Studio (https://aistudio.google.com/)</a></p>
    <input id="newKey" placeholder="Tempel API Key baru (AIzaSy...) atau kosongkan untuk reset" />
    <button onclick="saveKey()">Simpan / Update API Key</button>
    <button onclick="resetKey()" style="background:#475569;margin-top:6px">Reset ke Default Cloudflare</button>
    <p id="keyMsg" class="muted"></p>
  </div>

  <div class="panel">
    <h3>🔐 Pengaturan Sandi Administrator Dashboard</h3>
    <p class="muted">Status sandi saat ini: <strong id="passStatus" style="color:#60a5fa">—</strong></p>
    <p class="muted">Username: <strong style="color:#93c5fd">Multimediatama Ai Bot</strong> (Otomatis terisi)</p>
    <input id="newPassword" type="password" placeholder="Masukkan sandi baru (minimal 4 karakter)" style="margin-bottom:8px" />
    <button onclick="savePassword()">Simpan Sandi Baru</button>
    <button onclick="resetPassword()" style="background:#475569;margin-top:6px">Reset Sandi ke Default Cloudflare</button>
    <p id="passMsg" class="muted"></p>
  </div>

  <div class="panel" id="waPanel">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
      <div>
        <h3 style="margin:0 0 4px">📱 Integrasi WhatsApp Multi-Device (Baileys)</h3>
        <p class="muted" style="margin:0;font-size:13px">Hubungkan nomor WhatsApp dengan scan QR code dari bot Telegram atau atur URL WhatsApp Gateway.</p>
      </div>
      <div id="waStatusBadge" class="badge">Memuat status...</div>
    </div>
    <div id="waDetails" class="muted" style="font-size:13px;margin-bottom:12px;line-height:1.6"></div>
    <label style="display:block;margin-bottom:6px;font-size:13px;font-weight:600">URL WhatsApp Gateway (Railway / Render / VPS):</label>
    <input id="waGatewayUrl" type="text" placeholder="https://my-wa-gateway.up.railway.app" style="margin-bottom:8px" />
    <label style="display:block;margin-bottom:6px;font-size:13px;font-weight:600">Secret Token Gateway (Opsional jika default):</label>
    <input id="waGatewaySecret" type="password" placeholder="multimedia-wa-secret-2026" style="margin-bottom:8px" />
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button onclick="saveWaConfig()" style="flex:1">Simpan Pengaturan Gateway</button>
      <button onclick="checkWaStatus()" style="flex:1;background:#334155">Cek Status Gateway</button>
    </div>
    <p id="waMsg" class="muted" style="margin-top:8px"></p>
  </div>

  <div class="panel" id="radarPanel">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
      <div>
        <h3 style="margin:0 0 4px">🎯 AI Radar &amp; Filter Cerdas WhatsApp → Telegram</h3>
        <p class="muted" style="margin:0;font-size:13px">Pantau chat pribadi, grup WA, &amp; saluran secara real-time, saring info penting memakai Gemini AI, lalu kirim notifikasi + tombol balas langsung ke Telegram.</p>
      </div>
      <div id="radarStatusBadge" class="badge">Memuat...</div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;margin-bottom:12px">
      <div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:10px 12px">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer">
          <input id="radarEnabled" type="checkbox" style="width:auto;margin:0" /> Aktifkan AI Radar WA
        </label>
        <div class="muted" style="font-size:11.5px;margin-top:4px">Grup &amp; saluran dipantau senyap tanpa membalas otomatis.</div>
      </div>
      <div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:10px 12px">
        <div style="font-size:12px;font-weight:600;margin-bottom:6px">Sumber Dipantau:</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:12.5px">
          <label style="display:flex;align-items:center;gap:5px;cursor:pointer"><input id="radarSrcPrivate" type="checkbox" style="width:auto;margin:0" /> 💬 Pribadi</label>
          <label style="display:flex;align-items:center;gap:5px;cursor:pointer"><input id="radarSrcGroup" type="checkbox" style="width:auto;margin:0" /> 👥 Grup</label>
          <label style="display:flex;align-items:center;gap:5px;cursor:pointer"><input id="radarSrcChannel" type="checkbox" style="width:auto;margin:0" /> 📢 Saluran</label>
        </div>
      </div>
      <div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:10px 12px">
        <label style="display:block;font-size:12px;font-weight:600;margin-bottom:5px">Sensitivitas AI:</label>
        <select id="radarMinUrgency" style="width:100%;padding:8px;border-radius:8px;border:1px solid #334155;background:#151e33;color:#e2e8f0;font-size:12.5px">
          <option value="critical">🔴 Hanya Mendesak (Ketat)</option>
          <option value="important">🟠 Penting &amp; Mendesak (Disarankan)</option>
          <option value="info">🟡 Semua Info + Penting + Mendesak</option>
        </select>
      </div>
      <div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:10px 12px">
        <label style="display:block;font-size:12px;font-weight:600;margin-bottom:5px">🔔 Notifikasi Telegram:</label>
        <select id="radarNotifyMode" style="width:100%;padding:8px;border-radius:8px;border:1px solid #334155;background:#151e33;color:#e2e8f0;font-size:12.5px">
          <option value="loud">🔔 Bunyi + Pin Kritis (Aktif)</option>
          <option value="alarm">🚨 Alarm Kuat (2x Ping + Pin)</option>
          <option value="normal">🔔 Bunyi Standar</option>
        </select>
      </div>
      <div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:10px 12px">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer">
          <input id="radarAnalyzeImages" type="checkbox" style="width:auto;margin:0" /> 🖼️ Baca Gambar/Poster (Vision)
        </label>
        <div class="muted" style="font-size:11.5px;margin-top:4px">Ekstrak info pengumuman dari foto/poster WA.</div>
      </div>
    </div>

    <div style="margin-bottom:10px">
      <label style="display:block;margin-bottom:5px;font-size:12px;font-weight:600">Kriteria Filter AI Kustom (Opsional — tulis bebas bahasa sehari-hari):</label>
      <textarea id="radarCustomRules" rows="2" placeholder="Kosongkan untuk filter otomatis pintar AI, atau isi misal: Prioritaskan info BKN, transfer pembayaran, komplain pelanggan, jadwal rapat, dan keluarga." style="margin:0"></textarea>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-bottom:10px">
      <div>
        <label style="display:block;margin-bottom:5px;font-size:12px;font-weight:600">Kata Kunci Prioritas (pisah koma):</label>
        <input id="radarKeywords" type="text" placeholder="Contoh: BKN, transfer, rapat, urgent" style="margin:0" />
      </div>
      <div>
        <label style="display:block;margin-bottom:5px;font-size:12px;font-weight:600">Kontak / Grup VIP (pisah koma):</label>
        <input id="radarVip" type="text" placeholder="Contoh: 085318766057, Grup Kantor" style="margin:0" />
      </div>
      <div>
        <label style="display:block;margin-bottom:5px;font-size:12px;font-weight:600">Daftar Dibisukan / Mute (pisah koma):</label>
        <input id="radarMuted" type="text" placeholder="Nama grup/nomor yang ingin diabaikan" style="margin:0" />
      </div>
    </div>

    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <button onclick="saveRadarConfig()" style="flex:1;min-width:160px;background:#7c3aed">💾 Simpan Pengaturan Radar</button>
      <button onclick="testRadarNotifyWeb()" style="flex:1;min-width:160px;background:#059669">🔔 Tes Notifikasi Telegram</button>
      <button onclick="generateRadarDigestWeb()" style="flex:1;min-width:155px;background:#0284c7">🧠 Ringkasan AI 24 Jam</button>
      <button onclick="loadRadarData()" style="flex:1;min-width:120px;background:#334155">🔄 Refresh Log</button>
    </div>
    <p id="radarMsg" class="muted" style="margin:6px 0 10px;font-size:13px"></p>

    <div id="radarDigestBox" style="display:none;background:#0f172a;border:1px solid #4c1d95;border-radius:10px;padding:12px;margin-bottom:12px;font-size:13px;line-height:1.6;white-space:pre-wrap"></div>

    <div style="margin-top:10px">
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;color:#c4b5fd">📋 Info Penting WhatsApp Terbaru (Terfilter AI):</div>
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th style="width:92px">Urgensi</th>
              <th>Sumber &amp; Pengirim</th>
              <th>Intisari AI &amp; Kutipan</th>
              <th style="width:155px;text-align:center">Balas Langsung WA</th>
            </tr>
          </thead>
          <tbody id="radarAlertsBody">
            <tr><td colspan="4" class="muted" style="text-align:center;padding:12px">Memuat riwayat AI Radar...</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <div class="panel" id="modemPanel">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
      <div>
        <h3 style="margin:0 0 4px">📡 Monitor &amp; Optimasi Modem Wi-Fi (Semua Merek)</h3>
        <p class="muted" style="margin:0;font-size:13px">Login ke modem lokal (ZTE F670L, Huawei ONT/Orbit, FiberHome, MikroTik, OpenWrt, TP-Link, Tenda, dll.) lewat jembatan Termux saat terhubung Wi-Fi.</p>
      </div>
      <div id="modemStatusBadge" class="badge">Memuat...</div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-bottom:10px">
      <div>
        <label style="display:block;margin-bottom:5px;font-size:12px;font-weight:600">Merek / Tipe Modem:</label>
        <select id="modemBrand" style="width:100%;padding:10px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;font-size:13px">
          <option value="auto">Auto-Deteksi (Semua Merek)</option>
          <option value="zte">ZTE (F670L / F609 / F660 / F680)</option>
          <option value="huawei_ont">Huawei ONT (HG8245H / EG8145V5)</option>
          <option value="huawei_hilink">Huawei 4G / Telkomsel Orbit HiLink</option>
          <option value="fiberhome">FiberHome (HG6243C / HG6145D2)</option>
          <option value="mikrotik">MikroTik (RouterOS REST API)</option>
          <option value="openwrt">OpenWrt (LuCI)</option>
          <option value="tplink">TP-Link (Archer / TL-WR)</option>
          <option value="tenda">Tenda (N301 / F3 / AC)</option>
          <option value="generic">Merek Lainnya (Universal)</option>
        </select>
      </div>
      <div>
        <label style="display:block;margin-bottom:5px;font-size:12px;font-weight:600">Alamat IP Modem Lokal:</label>
        <input id="modemHost" type="text" placeholder="192.168.1.1" style="margin:0" />
      </div>
      <div>
        <label style="display:block;margin-bottom:5px;font-size:12px;font-weight:600">Protokol &amp; Port (Opsional):</label>
        <div style="display:flex;gap:6px">
          <select id="modemProto" style="width:92px;padding:10px 6px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;font-size:13px">
            <option value="http">HTTP</option>
            <option value="https">HTTPS</option>
          </select>
          <input id="modemPort" type="text" placeholder="80" style="margin:0;flex:1" />
        </div>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-bottom:10px">
      <div>
        <label style="display:block;margin-bottom:5px;font-size:12px;font-weight:600">Username Login Modem:</label>
        <input id="modemUser" type="text" placeholder="admin / user" style="margin:0" />
      </div>
      <div>
        <label style="display:block;margin-bottom:5px;font-size:12px;font-weight:600">Password Login Modem:</label>
        <div style="position:relative">
          <input id="modemPass" type="password" placeholder="Masukkan password modem" style="margin:0;padding-right:42px" />
          <button type="button" onclick="toggleModemPass()" style="position:absolute;right:6px;top:50%;transform:translateY(-50%);width:auto;padding:4px 8px;background:transparent;font-size:14px">👁️</button>
        </div>
      </div>
    </div>

    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <button onclick="saveAndProbeModem()" style="flex:1;min-width:150px">💾 Simpan &amp; Tes Login</button>
      <button onclick="autoDetectModem()" style="flex:1;min-width:140px;background:#0284c7">🔍 Auto-Deteksi IP</button>
      <button onclick="refreshModemStatus()" style="flex:1;min-width:155px;background:#059669">📊 Pantau &amp; Diagnosa</button>
      <button onclick="benchmarkModemDns()" style="flex:1;min-width:140px;background:#d97706">⚡ Uji DNS &amp; Speed</button>
      <button onclick="rebootModem()" style="flex:1;min-width:130px;background:#dc2626">🔄 Reboot Modem</button>
      <button onclick="resetModemConfig()" style="flex:1;min-width:130px;background:#475569">🗑️ Reset Pengaturan</button>
    </div>

    <p id="modemMsg" class="muted" style="margin:6px 0 10px;font-size:13px"></p>

    <div id="modemTelemetryBox" style="display:none;background:#0f172a;border:1px solid #1e293b;border-radius:12px;padding:14px;margin-top:8px">
      <div id="modemSnapshotBanner" style="display:none;background:#422006;border:1px solid #a16207;color:#fef08a;padding:8px 12px;border-radius:8px;font-size:12px;margin-bottom:12px"></div>

      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
        <div style="font-weight:700;font-size:14px" id="modemModelTitle">Modem Wi-Fi</div>
        <div id="modemScorePill" class="badge badge-green">Skor: -/100</div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;margin-bottom:12px" id="modemMetricGrid"></div>

      <div style="background:#1e293b;border-radius:10px;padding:10px 12px;margin-bottom:12px">
        <div style="font-size:12px;font-weight:700;margin-bottom:8px;color:#38bdf8">⚡ Optimasi Channel Wi-Fi (Kurangi Interferensi)</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <select id="modemOptBand" style="padding:8px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;font-size:12px">
            <option value="2.4g">Wi-Fi 2.4 GHz</option>
            <option value="5g">Wi-Fi 5 GHz</option>
          </select>
          <select id="modemOptChannel" style="padding:8px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;font-size:12px">
            <option value="Auto">Auto (Otomatis)</option>
            <option value="1">Channel 1 (2.4 GHz Terbaik)</option>
            <option value="6">Channel 6 (2.4 GHz Terbaik)</option>
            <option value="11">Channel 11 (2.4 GHz Terbaik)</option>
            <option value="36">Channel 36 (5 GHz)</option>
            <option value="40">Channel 40 (5 GHz)</option>
            <option value="44">Channel 44 (5 GHz)</option>
            <option value="48">Channel 48 (5 GHz)</option>
            <option value="149">Channel 149 (5 GHz)</option>
          </select>
          <button onclick="applyModemChannel()" style="width:auto;padding:8px 14px;font-size:12px;background:#7c3aed">⚡ Terapkan Channel</button>
        </div>
      </div>

      <div id="modemRecommendations" style="font-size:12.5px;line-height:1.65;color:#cbd5e1;margin-bottom:10px"></div>

      <div id="modemClientsWrap" style="display:none;margin-top:10px">
        <div style="font-size:12px;font-weight:700;margin-bottom:6px;color:#93c5fd">👥 Perangkat Tersambung ke Wi-Fi / LAN:</div>
        <div class="tablewrap">
          <table>
            <thead>
              <tr><th>Nama Perangkat</th><th>Alamat IP</th><th>MAC Address</th></tr>
            </thead>
            <tbody id="modemClientsList"></tbody>
          </table>
        </div>
      </div>
    </div>
  </div>

  <div class="panel" id="cctvPanel">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px">
      <h3 style="margin:0">📹 Pantau CCTV Universal &amp; AI Security Guard</h3>
      <span id="cctvStatusBadge" class="badge badge-yellow">Memuat status...</span>
    </div>
    <p class="muted" style="margin-bottom:14px">
      Pantau semua merek CCTV di jaringan Wi-Fi yang sama melalui jembatan HP Termux (Tapo, Hikvision, Dahua, Imou, EZVIZ, Reolink, V380/ONVIF, IP Webcam, DVR/NVR). Mendukung <strong>Auto-Scan Wi-Fi</strong>, <strong>Foto Instan</strong>, <strong>Klip Video 8d</strong>, <strong>Kontrol PTZ</strong>, dan <strong>Patroli Gerak + Alarm AI Gemini 4 Hydrogen</strong>.
    </p>

    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
      <button onclick="scanCctvWifi()" style="flex:1;min-width:170px;background:#0284c7">🔍 Auto-Scan CCTV di Wi-Fi</button>
      <button onclick="installCctvFfmpeg()" style="flex:1;min-width:160px;background:#7c3aed">🎞️ Cek / Install FFmpeg</button>
      <button onclick="loadCctvData()" style="flex:1;min-width:130px;background:#334155">🔄 Refresh Data</button>
    </div>

    <p id="cctvMsg" class="muted" style="margin:4px 0 10px;font-size:13px"></p>

    <div id="cctvScanBox" style="display:none;background:#0f172a;border:1px solid #1e3a8a;border-radius:10px;padding:12px;margin-bottom:14px">
      <div style="font-size:12.5px;font-weight:700;color:#60a5fa;margin-bottom:8px" id="cctvScanTitle">Hasil Auto-Scan Wi-Fi:</div>
      <div id="cctvScanList" style="display:flex;flex-direction:column;gap:6px"></div>
    </div>

    <div style="background:#0f172a;border:1px solid #1e293b;border-radius:12px;padding:14px;margin-bottom:14px">
      <div style="font-size:13px;font-weight:700;color:#34d399;margin-bottom:10px">➕ Tambah / Ubah Kamera CCTV</div>
      <input type="hidden" id="cctvCamId" />
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;margin-bottom:8px">
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Nama Kamera</label>
          <input id="cctvCamName" placeholder="mis. Teras Depan / Toko" />
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Merek / Profil</label>
          <select id="cctvCamBrand" style="width:100%;padding:10px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#e2e8f0">
            <option value="auto">Auto-Deteksi (Semua Merek)</option>
            <option value="tapo">TP-Link Tapo</option>
            <option value="hikvision">Hikvision / HiLook</option>
            <option value="dahua">Dahua / Imou</option>
            <option value="ezviz">EZVIZ</option>
            <option value="reolink">Reolink</option>
            <option value="v380">V380 / Bardi / Tuya ONVIF</option>
            <option value="xiaomi">Xiaomi / Yi / Wyze</option>
            <option value="ipwebcam">IP Webcam HP / ESP32-CAM</option>
            <option value="generic">Universal / NVR / DVR</option>
          </select>
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">IP Lokal CCTV</label>
          <input id="cctvCamHost" placeholder="192.168.1.50" />
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Port RTSP / HTTP</label>
          <input id="cctvCamPort" placeholder="554 (atau 8080)" />
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Username Kamera</label>
          <input id="cctvCamUser" placeholder="admin (kosong jika tanpa login)" />
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Password Kamera</label>
          <input id="cctvCamPass" type="password" placeholder="Sandi akun kamera" />
        </div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;margin-bottom:10px">
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">URL RTSP Kustom (Opsional)</label>
          <input id="cctvCamRtsp" placeholder="rtsp://192.168.1.50:554/stream1" />
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">URL HTTP Snapshot Kustom (Opsional)</label>
          <input id="cctvCamSnap" placeholder="http://192.168.1.55:8080/shot.jpg" />
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <label style="font-size:12.5px;display:flex;align-items:center;gap:6px;cursor:pointer">
          <input type="checkbox" id="cctvCamPatrol" checked style="width:auto;margin:0" /> Ikutkan di Patroli Gerak AI
        </label>
        <button onclick="saveCctvCamera()" style="width:auto;padding:8px 16px;background:#059669">💾 Simpan Kamera</button>
        <button onclick="resetCctvForm()" style="width:auto;padding:8px 14px;background:#475569">Batal / Reset Form</button>
      </div>
    </div>

    <div id="cctvCameraList" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:10px;margin-bottom:14px"></div>

    <div id="cctvViewerBox" style="display:none;background:#020617;border:1px solid #1e293b;border-radius:12px;padding:14px;margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
        <strong id="cctvViewerTitle" style="color:#38bdf8">Tampilan Live CCTV</strong>
        <button onclick="document.getElementById('cctvViewerBox').style.display='none'" style="width:auto;padding:4px 10px;font-size:12px;background:#334155;margin:0">Tutup</button>
      </div>
      <img id="cctvViewerImg" style="display:none;max-width:100%;border-radius:10px;border:1px solid #334155;margin-bottom:10px" />
      <video id="cctvViewerVideo" controls playsinline style="display:none;max-width:100%;border-radius:10px;border:1px solid #334155;margin-bottom:10px"></video>
      <div id="cctvViewerAi" style="display:none;background:#0f172a;border:1px solid #334155;border-radius:8px;padding:10px;font-size:13px;line-height:1.6;white-space:pre-wrap;margin-bottom:10px"></div>
      <div id="cctvViewerPtz" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"></div>
    </div>

    <div style="background:#0f172a;border:1px solid #1e293b;border-radius:12px;padding:14px;margin-bottom:14px">
      <div style="font-size:13px;font-weight:700;color:#fbbf24;margin-bottom:10px">🚨 Pengaturan Patroli Gerak &amp; Alarm AI Otomatis</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:10px">
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Status Patroli</label>
          <select id="cctvPatrolEnabled" style="width:100%;padding:9px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#e2e8f0">
            <option value="0">⚪ Nonaktif</option>
            <option value="1">🟢 AKTIF (Pantau Otomatis)</option>
          </select>
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Sensitivitas Gerak</label>
          <select id="cctvSensitivity" style="width:100%;padding:9px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#e2e8f0">
            <option value="high">Tinggi (Peka)</option>
            <option value="medium" selected>Sedang (Seimbang)</option>
            <option value="low">Rendah (Gerak Besar)</option>
          </select>
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Interval Cek (detik)</label>
          <input id="cctvInterval" type="number" min="20" max="300" value="45" />
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Cooldown Alarm (detik)</label>
          <input id="cctvCooldown" type="number" min="30" max="1800" value="120" />
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Verifikasi Gemini Vision</label>
          <select id="cctvAiVerify" style="width:100%;padding:9px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#e2e8f0">
            <option value="1">✅ Aktif (Saring False Alarm)</option>
            <option value="0">⚪ Nonaktif (Semua Gerak)</option>
          </select>
        </div>
        <div>
          <label class="muted" style="font-size:11.5px;display:block;margin-bottom:3px">Mode Notifikasi Telegram</label>
          <select id="cctvNotifyMode" style="width:100%;padding:9px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#e2e8f0">
            <option value="loud">🔔 Bunyi + Pin Kritis</option>
            <option value="alarm">🚨 Alarm Kuat (2x Ping + Pin)</option>
            <option value="normal">🔔 Bunyi Standar</option>
          </select>
        </div>
      </div>
      <button onclick="saveCctvSettings()" style="width:auto;padding:9px 18px;background:#d97706">💾 Simpan &amp; Sinkronkan Patroli ke Termux</button>
    </div>

    <div class="tablewrap">
      <table>
        <thead>
          <tr><th>Waktu</th><th>Kamera</th><th>Level</th><th>Ringkasan AI / Objek</th></tr>
        </thead>
        <tbody id="cctvEventsList">
          <tr><td colspan="4" class="muted">Belum ada riwayat deteksi CCTV.</td></tr>
        </tbody>
      </table>
    </div>
  </div>

  <div class="panel">
    <h3>Broadcast Telegram</h3>
    <textarea id="broadcast" rows="3" placeholder="Tulis pengumuman untuk seluruh pengguna..."></textarea>
    <button onclick="broadcast()">Kirim broadcast</button>
    <p id="status" class="muted"></p>
  </div>

  <div class="panel" id="usersPanel">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
      <div>
        <h3 style="margin:0 0 4px">👥 Daftar Pengguna &amp; Kuota Pesan Individual</h3>
        <p class="muted" style="margin:0;font-size:13px">Kelola kuota pesan khusus per masing-masing akun, reset pemakaian hari ini, atau atur kuota tanpa batas.</p>
      </div>
      <div id="userStatsBadge" class="badge badge-blue">Memuat...</div>
    </div>
    <div class="tablewrap">
      <table>
        <thead>
          <tr>
            <th>ID Telegram</th>
            <th>Nama</th>
            <th>Username</th>
            <th>Hari Ini</th>
            <th>Batas Kuota</th>
            <th>Status</th>
            <th style="text-align:center">Aksi</th>
          </tr>
        </thead>
        <tbody id="list">
          <tr><td colspan="7" class="muted" style="text-align:center;padding:16px">Memuat data pengguna...</td></tr>
        </tbody>
      </table>
    </div>
  </div>
</main>

<script>
const AUTH_KEY = "multimedia_admin_auth";
function getAuth() { return localStorage.getItem(AUTH_KEY); }
function setAuth(t) { localStorage.setItem(AUTH_KEY, t); }
function clearAuth() { localStorage.removeItem(AUTH_KEY); }

function safeBtoa(str) {
  try {
    return btoa(unescape(encodeURIComponent(str)));
  } catch (e) {
    return btoa(str);
  }
}

function togglePassVisibility() {
  const p = document.getElementById("loginPassword");
  const icon = document.getElementById("eyeIcon");
  if (!p) return;
  if (p.type === "password") {
    p.type = "text";
    if (icon) icon.textContent = "🙈";
  } else {
    p.type = "password";
    if (icon) icon.textContent = "👁️";
  }
}

function updateCharCount() {
  const p = document.getElementById("loginPassword");
  const c = document.getElementById("charCount");
  if (p && c) {
    const len = p.value.length;
    c.textContent = len > 0 ? (len + " karakter") : "";
  }
}

async function api(path, opts = {}) {
  const auth = getAuth();
  const r = await fetch(path, {
    ...opts,
    headers: {
      Authorization: auth || "",
      "Content-Type": "application/json",
      ...(opts.headers || {})
    }
  });
  if (r.status === 401) {
    clearAuth();
    showLogin("Sesi berakhir atau sandi tidak valid. Silakan masuk kembali.");
    throw new Error("Akses ditolak (401)");
  }
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(err.error || ("Akses gagal: " + r.status));
  }
  return r.json();
}

function showLogin(msg) {
  document.getElementById("dashboardView").style.display = "none";
  document.getElementById("loginView").style.display = "block";
  const m = document.getElementById("loginMsg");
  if (msg) {
    m.style.display = "block";
    m.style.background = "#1e293b";
    m.style.border = "1px solid #334155";
    m.style.color = "#93c5fd";
    m.innerHTML = msg;
  } else {
    m.style.display = "none";
  }
  setTimeout(() => {
    const p = document.getElementById("loginPassword");
    if (p) {
      p.focus();
      updateCharCount();
    }
  }, 100);
}

function showDashboard(stats) {
  document.getElementById("loginView").style.display = "none";
  document.getElementById("dashboardView").style.display = "block";
  if (stats) {
    document.getElementById("users").textContent = stats.users;
    document.getElementById("messages").textContent = stats.messages;
    document.getElementById("active").textContent = stats.active;
  }
  loadUsers();
  loadWebsites();
  loadQuota();
  loadQuotaPackages();
  loadKey();
  loadPassword();
  loadArchives();
  loadGhToken();
  loadWaConfig();
  loadRadarData();
  loadModemConfig();
  loadCctvData();
  loadBots();
  loadSelfHealingStatus();
  startSelfHealingDashboardRefresh();
  if (window.location.hash && window.location.hash.length > 1) {
    setTimeout(function() {
      const target = document.getElementById(window.location.hash.slice(1));
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 180);
  }
}

async function handleLogin() {
  const pass = (document.getElementById("loginPassword").value || "").trim();
  const btn = document.getElementById("btnLogin");
  const msg = document.getElementById("loginMsg");
  if (!pass) {
    msg.style.display = "block";
    msg.style.background = "#450a0a";
    msg.style.border = "1px solid #7f1d1d";
    msg.style.color = "#fca5a5";
    msg.innerHTML = "⚠️ Masukkan sandi administrator terlebih dahulu.";
    return;
  }
  btn.disabled = true;
  btn.textContent = "Memverifikasi...";
  msg.style.display = "none";

  const user = (document.getElementById("loginUsername")?.value || "Multimediatama Ai Bot").trim() || "Multimediatama Ai Bot";
  const token = "Basic " + safeBtoa(user + ":" + pass);
  let d = null;
  try {
    const r = await fetch("/admin/api/stats", {
      headers: { Authorization: token, "Content-Type": "application/json" }
    });
    if (!r.ok) {
      throw new Error("Sandi salah atau akses ditolak");
    }
    d = await r.json();
    setAuth(token);
  } catch (e) {
    msg.style.display = "block";
    msg.style.background = "#450a0a";
    msg.style.border = "1px solid #7f1d1d";
    msg.style.color = "#fca5a5";
    msg.innerHTML = "❌ Sandi salah atau akses ditolak.<br>Gunakan perintah <code style='color:#93c5fa'>/getpass</code> di bot Telegram untuk melihat sandi aktif.";
    return;
  } finally {
    btn.disabled = false;
    btn.textContent = "Masuk ke Dashboard";
  }

  try {
    showDashboard(d);
  } catch (e) {
    console.error("showDashboard error:", e);
  }
}

function handleLogout() {
  clearAuth();
  const p = document.getElementById("loginPassword");
  if (p) p.value = "";
  updateCharCount();
  showLogin("Anda telah berhasil keluar.");
}

async function init() {
  // Check URL query parameters for 1-click direct login
  try {
    const params = new URLSearchParams(window.location.search);
    let urlToken = params.get("auth") || params.get("token") || params.get("key");
    const rawPass = params.get("pwd") || params.get("password") || params.get("pass");
    if (rawPass) {
      urlToken = "Basic " + safeBtoa("Multimediatama Ai Bot:" + rawPass.trim());
    } else if (urlToken && !urlToken.startsWith("Basic ")) {
      urlToken = "Basic " + urlToken;
    }
    if (urlToken) {
      setAuth(urlToken);
      try {
        window.history.replaceState({}, document.title, window.location.pathname);
      } catch {}
    }
  } catch {}

  const token = getAuth();
  if (token) {
    try {
      const r = await fetch("/admin/api/stats", {
        headers: { Authorization: token, "Content-Type": "application/json" }
      });
      if (r.ok) {
        const d = await r.json();
        try {
          showDashboard(d);
        } catch (e) {
          console.error("showDashboard error in init:", e);
        }
        return;
      }
    } catch {}
    clearAuth();
  }
  showLogin();
}

async function loadUsers() {
  try {
    const res = await api("/admin/api/users");
    const users = res.users || [];
    const globalLimit = res.globalLimit || 30;
    const badge = document.getElementById("userStatsBadge");
    if (badge) badge.textContent = users.length + " Pengguna";

    const tbody = document.getElementById("list");
    if (!tbody) return;
    if (users.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:16px">Belum ada data pengguna.</td></tr>';
      return;
    }

    tbody.innerHTML = users.map(x => {
      let quotaBadge = '';
      if (x.customLimit === 'unlimited') {
        quotaBadge = '<span class="badge" style="background:#065f46;color:#6ee7b7">👑 Unlimited</span>';
      } else if (x.customLimit !== null && x.customLimit !== undefined) {
        quotaBadge = '<span class="badge" style="background:#1e3a8a;color:#93c5fd">Khusus: ' + esc(x.customLimit) + '/hari</span>';
      } else {
        quotaBadge = '<span class="badge" style="background:#1e293b;color:#94a3b8">Default (' + globalLimit + '/hari)</span>';
      }

      return '<tr>' +
        '<td><code>' + esc(x.telegram_id) + '</code></td>' +
        '<td><strong>' + esc(x.first_name || '-') + '</strong></td>' +
        '<td>' + (x.username ? '@' + esc(x.username) : '<span class="muted">-</span>') + '</td>' +
        '<td>' + (x.todayUsage || 0) + ' pesan</td>' +
        '<td>' + quotaBadge + '</td>' +
        '<td>' + (x.is_blocked ? '<span style="color:#f87171">Diblokir</span>' : '<span style="color:#34d399">Aktif</span>') + '</td>' +
        '<td style="text-align:center;white-space:nowrap">' +
          '<button data-id="' + esc(x.telegram_id) + '" data-name="' + esc(x.first_name || x.telegram_id) + '" data-curr="' + esc(x.customLimit || '') + '" onclick="editUserQuota(this.dataset.id, this.dataset.name, this.dataset.curr)" style="background:#2563eb;width:auto;margin:0 2px;padding:5px 9px;font-size:12px;border-radius:6px">⚙️ Kuota</button>' +
          '<button data-id="' + esc(x.telegram_id) + '" onclick="resetUserUsage(this.dataset.id)" style="background:#475569;width:auto;margin:0 2px;padding:5px 9px;font-size:12px;border-radius:6px">🔄 Reset</button>' +
          '<button data-id="' + esc(x.telegram_id) + '" data-name="' + esc(x.first_name || x.telegram_id) + '" onclick="deleteUser(this.dataset.id, this.dataset.name)" style="background:#dc2626;width:auto;margin:0 2px;padding:5px 9px;font-size:12px;border-radius:6px">🗑️ Hapus</button>' +
        '</td>' +
      '</tr>';
    }).join("");
  } catch(e) {
    console.error("loadUsers error:", e);
  }
}

async function editUserQuota(telegramId, name, currentVal) {
  const promptVal = prompt(
    "Atur batas kuota pesan khusus untuk " + name + " (ID: " + telegramId + "):\\n\\n" +
    "• Masukkan angka (contoh: 50, 100, 500)\\n" +
    "• Masukkan 'unlimited' untuk akses tanpa batas\\n" +
    "• Masukkan 'reset' untuk mengembalikan ke kuota umum default",
    currentVal || "100"
  );
  if (promptVal === null) return;
  const val = promptVal.trim();
  if (!val) return;

  try {
    await api("/admin/api/users/quota", {
      method: "POST",
      body: JSON.stringify({ telegram_id: telegramId, limit: val })
    });
    alert("Batas kuota pengguna berhasil diperbarui!");
    await loadUsers();
  } catch (e) {
    alert("Gagal mengubah kuota: " + e.message);
  }
}

async function resetUserUsage(telegramId) {
  if (!confirm("Reset penggunaan pesan hari ini untuk ID: " + telegramId + " menjadi 0?")) return;
  try {
    await api("/admin/api/users/reset-usage", {
      method: "POST",
      body: JSON.stringify({ telegram_id: telegramId })
    });
    alert("Penggunaan pesan hari ini berhasil direset ke 0!");
    await loadUsers();
  } catch (e) {
    alert("Gagal reset penggunaan: " + e.message);
  }
}

async function deleteUser(telegramId, name) {
  if (!confirm("Apakah Anda yakin ingin menghapus pengguna " + name + " (ID: " + telegramId + ")?\\n\\nSemua riwayat percakapan, batas kuota khusus, dan statistik pemakaian pengguna ini akan dihapus secara permanen.")) return;
  try {
    await api("/admin/api/users/delete", {
      method: "POST",
      body: JSON.stringify({ telegram_id: telegramId })
    });
    alert("Pengguna " + name + " berhasil dihapus!");
    await loadUsers();
  } catch (e) {
    alert("Gagal menghapus pengguna: " + e.message);
  }
}

let currentOtherWebsites = [];

async function loadWebsites() {
  try {
    const w = await api("/admin/api/websites");
    document.getElementById("webMain").value = w.main || "";
    document.getElementById("webCatalog").value = w.catalog || "";
    currentOtherWebsites = w.others || [];
    renderOtherWebsites(currentOtherWebsites);
  } catch(e) {}
}

function renderOtherWebsites(list) {
  const tbody = document.getElementById("otherWebTableBody");
  if (!tbody) return;
  if (!list || list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted" style="text-align:center;padding:14px">Belum ada website lain yang ditambahkan. Gunakan formulir di atas untuk menambahkan.</td></tr>';
    return;
  }
  tbody.innerHTML = list.map((w, i) => {
    return '<tr>' +
      '<td>' + (i + 1) + '</td>' +
      '<td><strong>' + esc(w.name) + '</strong></td>' +
      '<td><a href="' + esc(w.url) + '" target="_blank" style="color:#60a5fa;text-decoration:none;word-break:break-all">' + esc(w.url) + '</a></td>' +
      '<td style="text-align:center"><button data-id="' + esc(w.id) + '" onclick="deleteOtherWeb(this.dataset.id)" style="background:#ef4444;width:auto;margin:0;padding:5px 12px;font-size:12px;border-radius:6px">Hapus</button></td>' +
      '</tr>';
  }).join("");
}

async function addOtherWeb() {
  const nameInput = document.getElementById("otherWebName");
  const urlInput = document.getElementById("otherWebUrl");
  const name = nameInput.value.trim();
  const url = urlInput.value.trim();
  const msg = document.getElementById("otherWebMsg");
  if (!name) {
    msg.style.color = "#f87171";
    msg.textContent = "Nama website tidak boleh kosong.";
    return;
  }
  if (!url) {
    msg.style.color = "#f87171";
    msg.textContent = "URL website tidak boleh kosong.";
    return;
  }
  msg.style.color = "#94a3b8";
  msg.textContent = "Menambahkan website...";
  try {
    const res = await api("/admin/api/websites/add", {
      method: "POST",
      body: JSON.stringify({ name, url })
    });
    msg.style.color = "#34d399";
    msg.textContent = '✅ Website "' + name + '" berhasil ditambahkan!';
    nameInput.value = "";
    urlInput.value = "";
    currentOtherWebsites = res.others || [];
    renderOtherWebsites(currentOtherWebsites);
  } catch(e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function deleteOtherWeb(id) {
  if (!confirm("Hapus website ini dari daftar?")) return;
  const msg = document.getElementById("otherWebMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Menghapus...";
  try {
    const res = await api("/admin/api/websites/delete", {
      method: "POST",
      body: JSON.stringify({ id })
    });
    msg.style.color = "#34d399";
    msg.textContent = "✅ Website berhasil dihapus!";
    currentOtherWebsites = res.others || [];
    renderOtherWebsites(currentOtherWebsites);
  } catch(e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function saveWebsites() {
  const m = document.getElementById("webMain").value.trim();
  const c = document.getElementById("webCatalog").value.trim();
  const msg = document.getElementById("webMsg");
  msg.textContent = "Menyimpan...";
  try {
    await api("/admin/api/websites", { method: "POST", body: JSON.stringify({ main: m, catalog: c }) });
    msg.textContent = "Daftar website berhasil disimpan!";
  } catch(e) {
    msg.textContent = e.message;
  }
}

async function loadQuota() {
  try {
    const q = await api("/admin/api/quota");
    document.getElementById("activeQuota").textContent = q.limit;
    document.getElementById("quotaSource").textContent = q.isCustom ? "Kustom (D1)" : "Default (Cloudflare)";
  } catch(e) {}
}

async function saveQuota() {
  const v = document.getElementById("newQuota").value.trim();
  const msg = document.getElementById("quotaMsg");
  if (!v) { msg.textContent = "Masukkan angka kuota terlebih dahulu."; return; }
  msg.textContent = "Menyimpan...";
  try {
    await api("/admin/api/quota", { method: "POST", body: JSON.stringify({ limit: v }) });
    msg.textContent = "Batas kuota berhasil diubah!";
    document.getElementById("newQuota").value = "";
    await loadQuota();
  } catch(e) {
    msg.textContent = e.message;
  }
}

async function resetQuota() {
  if (!confirm("Reset kuota ke default Cloudflare?")) return;
  const msg = document.getElementById("quotaMsg");
  msg.textContent = "Mereset...";
  try {
    await api("/admin/api/quota", { method: "POST", body: JSON.stringify({ reset: true }) });
    msg.textContent = "Berhasil direset ke default Cloudflare!";
    await loadQuota();
  } catch(e) {
    msg.textContent = e.message;
  }
}

async function loadQuotaPackages() {
  try {
    const pkgs = await api("/admin/api/quota-packages");
    const tbody = document.getElementById("quotaPackagesTable");
    if (!tbody) return;
    if (!pkgs || pkgs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="muted" style="text-align:center;padding:12px">Belum ada paket kuota.</td></tr>';
      return;
    }
    tbody.innerHTML = pkgs.map(p => {
      const priceStr = Number(p.price || 0).toLocaleString('id-ID');
      return '<tr style="border-bottom:1px solid #1e293b">' +
        '<td style="padding:8px;font-weight:600">' + esc(p.name) + '</td>' +
        '<td style="padding:8px">' + p.quota + ' Pesan</td>' +
        '<td style="padding:8px;color:#38bdf8">Rp ' + priceStr + '</td>' +
        '<td style="padding:8px">' +
          '<button data-id="' + esc(p.id) + '" data-name="' + esc(p.name) + '" data-quota="' + p.quota + '" data-price="' + p.price + '" onclick="editPkg(this.dataset.id, this.dataset.name, this.dataset.quota, this.dataset.price)" style="padding:4px 9px;font-size:11px;background:#0284c7;margin-right:4px;border-radius:5px">Edit</button>' +
          '<button data-id="' + esc(p.id) + '" onclick="deletePkg(this.dataset.id)" style="padding:4px 9px;font-size:11px;background:#ef4444;border-radius:5px">Hapus</button>' +
        '</td>' +
      '</tr>';
    }).join("");
  } catch(e) {
    const tbody = document.getElementById("quotaPackagesTable");
    if (tbody) tbody.innerHTML = '<tr><td colspan="4" class="muted" style="text-align:center;color:#f87171;padding:12px">Gagal memuat: ' + esc(e.message) + '</td></tr>';
  }
}

function editPkg(id, name, quota, price) {
  document.getElementById("pkgName").value = name;
  document.getElementById("pkgQuota").value = quota;
  document.getElementById("pkgPrice").value = price;
  window._editingPkgId = id;
  const msg = document.getElementById("pkgMsg");
  if (msg) msg.textContent = "Mode edit paket: " + name + ". Ubah nilai lalu klik Simpan Paket.";
}

async function saveQuotaPackage() {
  const name = document.getElementById("pkgName").value.trim();
  const quota = parseInt(document.getElementById("pkgQuota").value, 10);
  const price = parseInt(document.getElementById("pkgPrice").value, 10);
  const msg = document.getElementById("pkgMsg");
  if (!name || isNaN(quota) || isNaN(price) || quota <= 0 || price < 0) {
    if (msg) msg.textContent = "Mohon lengkapi Nama, Jumlah Kuota (>0), dan Harga (>=0).";
    return;
  }
  if (msg) msg.textContent = "Menyimpan...";
  try {
    await api("/admin/api/quota-packages", {
      method: "POST",
      body: JSON.stringify({
        id: window._editingPkgId || String(quota),
        name,
        quota,
        price
      })
    });
    if (msg) msg.textContent = "Paket kuota berhasil disimpan!";
    document.getElementById("pkgName").value = "";
    document.getElementById("pkgQuota").value = "";
    document.getElementById("pkgPrice").value = "";
    window._editingPkgId = null;
    await loadQuotaPackages();
  } catch(e) {
    if (msg) msg.textContent = e.message;
  }
}

async function deletePkg(id) {
  if (!confirm("Hapus paket kuota ini dari daftar?")) return;
  const msg = document.getElementById("pkgMsg");
  if (msg) msg.textContent = "Menghapus...";
  try {
    await api("/admin/api/quota-packages/delete", {
      method: "POST",
      body: JSON.stringify({ id })
    });
    if (msg) msg.textContent = "Paket berhasil dihapus!";
    await loadQuotaPackages();
  } catch(e) {
    if (msg) msg.textContent = e.message;
  }
}

async function resetQuotaPackagesDefault() {
  if (!confirm("Reset daftar harga paket kuota ke pengaturan standar?")) return;
  const msg = document.getElementById("pkgMsg");
  if (msg) msg.textContent = "Mereset...";
  try {
    await api("/admin/api/quota-packages/reset", { method: "POST" });
    if (msg) msg.textContent = "Daftar harga paket kuota berhasil direset ke standar!";
    await loadQuotaPackages();
  } catch(e) {
    if (msg) msg.textContent = e.message;
  }
}

async function loadBots() {
  try {
    const list = await api("/admin/api/bots");
    const badge = document.getElementById("botStatsBadge");
    if (badge) badge.textContent = list.length + " Bot Anak";
    const tbody = document.getElementById("botsTableBody");
    if (!tbody) return;
    if (!list || list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted" style="text-align:center;padding:14px">Belum ada bot anak yang didaftarkan. Gunakan formulir di bawah untuk menambahkan bot baru.</td></tr>';
      return;
    }
    tbody.innerHTML = list.map(b => {
      const activeLabel = b.is_active ? '<span style="color:#34d399">🟢 Aktif</span>' : '<span style="color:#f87171">🔴 Nonaktif</span>';
      const tgLink = b.bot_username ? '<a href="https://t.me/' + esc(b.bot_username) + '" target="_blank" style="color:#60a5fa;text-decoration:none">@' + esc(b.bot_username) + '</a>' : '<span class="muted">-</span>';
      return '<tr style="border-bottom:1px solid #1e293b">' +
        '<td style="padding:8px"><strong>' + esc(b.bot_title || b.id) + '</strong><br>' + tgLink + '</td>' +
        '<td style="padding:8px"><code style="font-size:11px">' + esc(b.bot_token_masked) + '</code></td>' +
        '<td style="padding:8px">' + b.daily_quota + ' / hari</td>' +
        '<td style="padding:8px">' + activeLabel + '</td>' +
        '<td style="padding:8px;text-align:center;white-space:nowrap">' +
          '<button data-id="' + esc(b.id) + '" data-active="' + (b.is_active ? 0 : 1) + '" onclick="toggleBot(this.dataset.id, this.dataset.active)" style="background:' + (b.is_active ? '#475569' : '#16a34a') + ';padding:4px 8px;font-size:11px;margin:0 2px;border-radius:5px">' + (b.is_active ? 'Matikan' : 'Aktifkan') + '</button>' +
          '<button data-id="' + esc(b.id) + '" data-title="' + esc(b.bot_title || b.id) + '" onclick="openWidgetModal(this.dataset.id, this.dataset.title)" style="background:#8b5cf6;padding:4px 8px;font-size:11px;margin:0 2px;border-radius:5px">🌐 Pasang di Web</button>' +
          '<button data-id="' + esc(b.id) + '" onclick="relinkBotWebhook(this.dataset.id)" style="background:#0284c7;padding:4px 8px;font-size:11px;margin:0 2px;border-radius:5px">🔄 Webhook</button>' +
          '<button data-id="' + esc(b.id) + '" onclick="deleteBot(this.dataset.id)" style="background:#ef4444;padding:4px 8px;font-size:11px;margin:0 2px;border-radius:5px">🗑️ Hapus</button>' +
        '</td>' +
      '</tr>';
    }).join("");
  } catch(e) {
    const tbody = document.getElementById("botsTableBody");
    if (tbody) tbody.innerHTML = '<tr><td colspan="5" class="muted" style="text-align:center;color:#f87171;padding:14px">Gagal memuat bot: ' + esc(e.message) + '</td></tr>';
  }
}

function openWidgetModal(botId, title) {
  const origin = window.location.origin;
  const scriptTag = '<script src="' + origin + '/chat-widget.js" data-bot="' + botId + '" data-color="#0284c7"><' + '/script>';
  const demoUrl = origin + '/widget/demo?botId=' + encodeURIComponent(botId);
  prompt("Salin kode script widget asisten AI untuk " + title + " (tempelkan sebelum tag </body> pada website Anda):", scriptTag);
  window.open(demoUrl, "_blank");
}

async function registerNewBot() {
  const token = (document.getElementById("newBotToken").value || "").trim();
  const title = (document.getElementById("newBotTitle").value || "").trim();
  const quota = parseInt(document.getElementById("newBotQuota").value || "30", 10);
  const prompt = (document.getElementById("newBotPrompt").value || "").trim();
  const geminiKey = (document.getElementById("newBotGeminiKey").value || "").trim();
  const msg = document.getElementById("botMsg");
  const btn = document.getElementById("btnRegisterBot");

  if (!token) {
    msg.style.color = "#f87171";
    msg.textContent = "Token bot Telegram wajib diisi!";
    return;
  }
  msg.style.color = "#93c5fd";
  msg.textContent = "Memverifikasi token & memasang webhook...";
  btn.disabled = true;

  try {
    const res = await api("/admin/api/bots", {
      method: "POST",
      body: JSON.stringify({
        botToken: token,
        botTitle: title,
        dailyQuota: quota,
        systemPrompt: prompt,
        customGeminiKey: geminiKey
      })
    });
    msg.style.color = "#34d399";
    msg.innerHTML = "✅ Berhasil mendaftarkan bot <b>@" + esc(res.username || res.title) + "</b>! Webhook aktif.";
    document.getElementById("newBotToken").value = "";
    document.getElementById("newBotTitle").value = "";
    document.getElementById("newBotPrompt").value = "";
    document.getElementById("newBotGeminiKey").value = "";
    await loadBots();
  } catch(e) {
    msg.style.color = "#f87171";
    msg.textContent = "Gagal: " + e.message;
  } finally {
    btn.disabled = false;
  }
}

async function toggleBot(id, targetActive) {
  try {
    await api("/admin/api/bots/toggle", {
      method: "POST",
      body: JSON.stringify({ id, isActive: targetActive === "1" || targetActive === 1 })
    });
    await loadBots();
  } catch(e) {
    alert("Gagal mengubah status: " + e.message);
  }
}

async function relinkBotWebhook(id) {
  if (!confirm("Pasang ulang webhook Telegram untuk bot ini?")) return;
  try {
    await api("/admin/api/bots/relink", {
      method: "POST",
      body: JSON.stringify({ id })
    });
    alert("Webhook berhasil dipasang ulang ke Cloudflare Worker!");
    await loadBots();
  } catch(e) {
    alert("Gagal relink webhook: " + e.message);
  }
}

async function deleteBot(id) {
  if (!confirm("Yakin ingin menghapus bot ini? Webhook di Telegram akan dicopot.")) return;
  try {
    await api("/admin/api/bots/delete", {
      method: "POST",
      body: JSON.stringify({ id })
    });
    await loadBots();
  } catch(e) {
    alert("Gagal menghapus bot: " + e.message);
  }
}

async function loadKey() {
  try {
    const k = await api("/admin/api/key");
    document.getElementById("activeKey").textContent = k.key;
    document.getElementById("keySource").textContent = k.isCustom ? "Kustom (D1)" : "Default (Cloudflare)";
    document.getElementById("activeModel").textContent = k.model;
  } catch(e) {}
}

async function saveKey() {
  const v = document.getElementById("newKey").value.trim();
  const msg = document.getElementById("keyMsg");
  if (!v) { msg.textContent = "Masukkan API Key terlebih dahulu."; return; }
  msg.textContent = "Memverifikasi & menyimpan...";
  try {
    await api("/admin/api/key", { method: "POST", body: JSON.stringify({ key: v }) });
    msg.textContent = "Berhasil diperbarui!";
    document.getElementById("newKey").value = "";
    await loadKey();
  } catch(e) {
    msg.textContent = e.message;
  }
}

async function resetKey() {
  if (!confirm("Reset API Key ke default Cloudflare?")) return;
  const msg = document.getElementById("keyMsg");
  msg.textContent = "Mereset...";
  try {
    await api("/admin/api/key", { method: "POST", body: JSON.stringify({ key: "" }) });
    msg.textContent = "Berhasil direset ke default Cloudflare!";
    await loadKey();
  } catch(e) {
    msg.textContent = e.message;
  }
}

async function loadPassword() {
  try {
    const p = await api("/admin/api/password");
    document.getElementById("passStatus").textContent = p.isCustom ? "Kustom (Database D1)" : (p.hasSecret ? "Default (Cloudflare Secret)" : "Default (Muhdir@1200723476)");
  } catch(e) {}
}

async function savePassword() {
  const p = document.getElementById("newPassword").value.trim();
  const msg = document.getElementById("passMsg");
  if (!p || p.length < 4) { msg.textContent = "Sandi minimal 4 karakter."; return; }
  msg.textContent = "Menyimpan sandi baru...";
  try {
    await api("/admin/api/password", { method: "POST", body: JSON.stringify({ password: p }) });
    msg.textContent = "Sandi berhasil diubah! Memperbarui token sesi...";
    const newAuth = "Basic " + safeBtoa("Multimediatama Ai Bot:" + p);
    setAuth(newAuth);
    document.getElementById("newPassword").value = "";
    await loadPassword();
  } catch(e) {
    msg.textContent = e.message;
  }
}

async function resetPassword() {
  if (!confirm("Reset sandi administrator ke default Cloudflare?")) return;
  const msg = document.getElementById("passMsg");
  msg.textContent = "Mereset sandi...";
  try {
    await api("/admin/api/password", { method: "POST", body: JSON.stringify({ reset: true }) });
    msg.textContent = "Sandi berhasil direset ke default Cloudflare! Silakan login ulang jika sandi berubah.";
    await loadPassword();
  } catch(e) {
    msg.textContent = e.message;
  }
}

function esc(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}

async function broadcast() {
  const msg = document.getElementById("status");
  const txt = document.getElementById("broadcast").value.trim();
  if (!txt) { msg.textContent = "Tulis pengumuman terlebih dahulu."; return; }
  msg.textContent = "Mengirimkan siaran...";
  try {
    const d = await api("/admin/api/broadcast", { method: "POST", body: JSON.stringify({ text: txt }) });
    msg.textContent = "Terkirim: " + d.sent + "; gagal: " + d.failed;
  } catch(e) {
    msg.textContent = e.message;
  }
}

function getFileIconClient(fileName, mimeType) {
  const ext = (fileName || "").split(".").pop().toLowerCase();
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz"].includes(ext)) return "📦";
  if (["pdf"].includes(ext)) return "📄";
  if (["doc", "docx", "odt", "rtf"].includes(ext)) return "📝";
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return "📊";
  if (["ppt", "pptx", "odp"].includes(ext)) return "📽️";
  if (["txt", "md", "log"].includes(ext)) return "📜";
  if (["jpg", "jpeg", "png", "webp", "gif", "svg"].includes(ext) || (mimeType || "").startsWith("image/")) return "🖼️";
  if (["mp3", "ogg", "wav", "m4a", "flac"].includes(ext) || (mimeType || "").startsWith("audio/")) return "🎵";
  if (["mp4", "mkv", "avi", "mov"].includes(ext) || (mimeType || "").startsWith("video/")) return "🎬";
  if (["js", "ts", "json", "py", "html", "css", "sql", "sh", "php"].includes(ext)) return "💻";
  return "📁";
}

function formatBytesClient(bytes) {
  const b = Number(bytes || 0);
  if (b === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(b) / Math.log(k));
  return parseFloat((b / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

let currentArchives = [];

async function loadArchives() {
  try {
    const res = await api("/admin/api/archives");
    currentArchives = res.archives || [];
    const badge = document.getElementById("archiveStatsBadge");
    if (badge) {
      badge.textContent = res.total + " Berkas (" + formatBytesClient(res.totalBytes) + ")";
    }
    renderArchives(currentArchives);
  } catch (e) {
    console.error("Gagal memuat arsip:", e);
  }
}

function renderArchives(list) {
  const tbody = document.getElementById("archiveTableBody");
  if (!tbody) return;
  if (!list || list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:16px">Belum ada arsip dokumen yang diunggah.</td></tr>';
    return;
  }

  tbody.innerHTML = list.map((a, i) => {
    const icon = getFileIconClient(a.file_name, a.mime_type);
    const dateStr = (a.created_at || "").slice(0, 16).replace("T", " ");
    const ext = a.file_name.includes(".") ? a.file_name.split(".").pop().toUpperCase() : (a.mime_type || "FILE").toUpperCase();
    return '<tr>' +
      '<td>' + (i + 1) + '</td>' +
      '<td><strong>' + icon + ' ' + esc(a.file_name) + '</strong></td>' +
      '<td>' + formatBytesClient(a.file_size) + '</td>' +
      '<td><span class="badge" style="background:#1e293b;color:#93c5fd">' + esc(ext) + '</span></td>' +
      '<td style="font-size:12px;color:#94a3b8">' + esc(dateStr) + '</td>' +
      '<td style="font-size:12px;color:#cbd5e1">' + esc(a.notes || "-") + '</td>' +
      '<td style="text-align:center;white-space:nowrap">' +
        (a.github_url ? '<a href="' + esc(a.github_url) + '" target="_blank" style="display:inline-block;background:#1e293b;color:#38bdf8;border:1px solid #334155;margin:0 3px;padding:4px 8px;font-size:12px;border-radius:6px;text-decoration:none">🐙 GitHub</a>' : '') +
        '<button data-id="' + esc(a.id) + '" data-name="' + esc(a.file_name) + '" onclick="downloadArchive(this.dataset.id, this.dataset.name)" style="background:#2563eb;width:auto;margin:0 3px;padding:5px 10px;font-size:12px;border-radius:6px">⬇️ Unduh</button>' +
        '<button data-id="' + esc(a.id) + '" onclick="deleteArchive(this.dataset.id)" style="background:#ef4444;width:auto;margin:0 3px;padding:5px 10px;font-size:12px;border-radius:6px">🗑️ Hapus</button>' +
      '</td>' +
    '</tr>';
  }).join("");
}

function filterArchives() {
  const q = (document.getElementById("archiveSearchInput").value || "").toLowerCase().trim();
  if (!q) {
    renderArchives(currentArchives);
    return;
  }
  const filtered = currentArchives.filter(a =>
    (a.file_name || "").toLowerCase().includes(q) ||
    (a.notes || "").toLowerCase().includes(q)
  );
  renderArchives(filtered);
}

async function uploadArchiveFile() {
  const input = document.getElementById("archiveFileInput");
  const notesInput = document.getElementById("archiveFileNotes");
  const msg = document.getElementById("archiveUploadMsg");
  const btn = document.getElementById("btnUploadArchive");

  if (!input.files || input.files.length === 0) {
    msg.style.color = "#f87171";
    msg.textContent = "Pilih file yang ingin diunggah terlebih dahulu.";
    return;
  }

  const file = input.files[0];
  btn.disabled = true;
  btn.textContent = "Mengunggah...";
  msg.style.color = "#94a3b8";
  msg.textContent = 'Sedang mengunggah "' + file.name + '" (' + formatBytesClient(file.size) + ')...';

  const formData = new FormData();
  formData.append("file", file);
  formData.append("notes", notesInput.value.trim());

  try {
    const res = await fetch("/admin/api/archives/upload", {
      method: "POST",
      headers: {
        Authorization: getAuth()
      },
      body: formData
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || ("Unggah gagal (" + res.status + ")"));
    }
    msg.style.color = "#34d399";
    msg.textContent = '✅ File "' + file.name + '" berhasil diarsipkan!';
    input.value = "";
    notesInput.value = "";
    await loadArchives();
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "📤 Unggah ke Arsip Admin";
  }
}

async function downloadArchive(id, knownName) {
  try {
    const token = getAuth();
    const r = await fetch("/admin/api/archives/download?id=" + encodeURIComponent(id), {
      headers: { Authorization: token }
    });
    if (!r.ok) throw new Error("Gagal mengunduh file (" + r.status + ")");
    const blob = await r.blob();
    const disp = r.headers.get("Content-Disposition") || "";
    let fname = knownName || "";
    if (!fname) {
      const mStar = disp.match(/filename\*=UTF-8''([^;]+)/i);
      if (mStar && mStar[1]) {
        fname = decodeURIComponent(mStar[1]);
      } else {
        const m = disp.match(/filename="?([^";]+)"?/i);
        if (m && m[1]) fname = decodeURIComponent(m[1].replace(/%20/g, " "));
      }
    }
    if (!fname) fname = "dokumen";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) {
    alert("Gagal mengunduh file: " + e.message);
  }
}

async function deleteArchive(id) {
  if (!confirm("Hapus dokumen arsip ini? Tindakan ini tidak dapat dibatalkan.")) return;
  try {
    await api("/admin/api/archives/delete", {
      method: "POST",
      body: JSON.stringify({ id })
    });
    await loadArchives();
  } catch (e) {
    alert("Gagal menghapus arsip: " + e.message);
  }
}

async function loadGhToken() {
  try {
    const res = await api("/admin/api/ghtoken");
    const badge = document.getElementById("ghStatusBadge");
    if (badge) {
      if (res.hasToken) {
        badge.className = "badge badge-green";
        badge.textContent = "✅ GitHub Terhubung (" + res.token + ")";
      } else {
        badge.className = "badge";
        badge.style.background = "#450a0a";
        badge.style.color = "#fca5a5";
        badge.textContent = "⚠️ GitHub Belum Diatur";
      }
    }
  } catch (e) {}
}

async function saveGhToken() {
  const token = document.getElementById("newGhToken").value.trim();
  const msg = document.getElementById("ghTokenMsg");
  if (!token) {
    msg.style.color = "#f87171";
    msg.textContent = "Masukkan GitHub token terlebih dahulu.";
    return;
  }
  msg.style.color = "#94a3b8";
  msg.textContent = "Memverifikasi token ke GitHub...";
  try {
    const res = await api("/admin/api/ghtoken", {
      method: "POST",
      body: JSON.stringify({ token })
    });
    msg.style.color = "#34d399";
    msg.textContent = "✅ Token GitHub valid & berhasil disimpan!";
    document.getElementById("newGhToken").value = "";
    await loadGhToken();
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function resetGhToken() {
  if (!confirm("Reset GitHub Token ke default Cloudflare?")) return;
  const msg = document.getElementById("ghTokenMsg");
  msg.textContent = "Mereset...";
  try {
    await api("/admin/api/ghtoken/reset", { method: "POST" });
    msg.style.color = "#34d399";
    msg.textContent = "Token GitHub kustom berhasil direset.";
    await loadGhToken();
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function loadWaConfig() {
  const badge = document.getElementById("waStatusBadge");
  const details = document.getElementById("waDetails");
  const urlInput = document.getElementById("waGatewayUrl");
  const secretInput = document.getElementById("waGatewaySecret");
  try {
    const res = await api("/admin/api/whatsapp");
    if (urlInput && !urlInput.value) urlInput.value = res.url || "";
    if (secretInput && !secretInput.value && res.hasSecret) secretInput.placeholder = "●●●●●●●● (Tersimpan)";

    if (!res.url) {
      if (badge) {
        badge.className = "badge";
        badge.style.background = "#450a0a";
        badge.style.color = "#fca5a5";
        badge.textContent = "Belum Dikonfigurasi";
      }
      if (details) details.innerHTML = "Gateway WhatsApp belum diatur. Masukkan URL layanan WhatsApp Gateway Anda di bawah ini, atau gunakan bot Telegram menu <b>/whatsapp</b>.";
      return;
    }

    if (res.gatewayStatus && res.gatewayStatus.ok) {
      const gs = res.gatewayStatus;
      // /status Gateway mengirim sessions[] dan hasQr, bukan properti qr.
      // Dashboard hanya menampilkan sesi admin (default/bot2), bukan sesi pelanggan CS AI.
      const adminSessions = Array.isArray(gs.sessions)
        ? gs.sessions.filter(s => s && !String(s.id || "").startsWith("cs_"))
        : [];
      const connectedSessions = adminSessions.filter(s => s.connected);
      const qrSessions = adminSessions.filter(s => s.hasQr);
      const sessionLabel = s => s.name || (s.id === "bot2" ? "Bot Kedua" : "Bot Utama");
      const sessionLines = adminSessions.map(s => {
        const state = s.connected
          ? "🟢 TERHUBUNG" 
          : (s.hasQr ? "🟡 QR SIAP DIPINDAI" : "⚪ " + (s.status || "Terputus"));
        const phone = s.connected && s.user?.phone ? " — +" + esc(s.user.phone) : "";
        return "<div><b>" + esc(sessionLabel(s)) + ":</b> " + state + phone + "</div>";
      }).join("");

      if (connectedSessions.length) {
        const first = connectedSessions[0];
        if (badge) {
          badge.className = "badge badge-green";
          badge.textContent = "🟢 Terhubung (" + connectedSessions.length + ")";
        }
        if (details) {
          details.innerHTML =
            sessionLines +
            "<div style='margin-top:6px'>Gateway: <code>" + esc(res.url) + "</code></div>" +
            (qrSessions.length ? "<div>QR tersedia untuk: " + qrSessions.map(s => esc(sessionLabel(s))).join(", ") + "</div>" : "");
        }
      } else if (qrSessions.length) {
        if (badge) {
          badge.className = "badge";
          badge.style.background = "#854d0e";
          badge.style.color = "#fef08a";
          badge.textContent = "🟡 QR Siap Dipindai";
        }
        if (details) {
          details.innerHTML =
            "Gateway online. QR Code tersedia untuk " + qrSessions.map(s => "<b>" + esc(sessionLabel(s)) + "</b>").join(", ") +
            ". Buka bot Telegram, ketik <code>/whatsapp</code>, lalu pilih tombol Scan QR." +
            "<div style='margin-top:6px'>" + sessionLines + "</div>";
        }
      } else {
        const legacyConnected = !adminSessions.length && Boolean(gs.connected);
        if (badge) {
          badge.className = "badge";
          badge.style.background = legacyConnected ? "#14532d" : "#1e293b";
          badge.style.color = legacyConnected ? "#86efac" : "#94a3b8";
          badge.textContent = legacyConnected
            ? "🟢 Terhubung: " + (gs.user?.phone || gs.user?.id || "WhatsApp")
            : "⚪ " + (adminSessions[0]?.status || gs.status || "Disconnected");
        }
        if (details) {
          details.innerHTML = (sessionLines || "Gateway online, tetapi belum ada sesi WhatsApp admin yang terhubung atau QR tersedia.") +
            "<div style='margin-top:6px'>Gateway: <code>" + esc(res.url) + "</code>. Buka bot Telegram untuk meminta QR.</div>";
        }
      }
    } else {
      if (badge) {
        badge.className = "badge";
        badge.style.background = "#450a0a";
        badge.style.color = "#fca5a5";
        badge.textContent = "🔴 Gateway Offline / Error";
      }
      if (details) details.innerHTML = "Tidak dapat menghubungi gateway di <code>" + esc(res.url) + "</code> (" + esc(res.gatewayStatus?.error || "Gagal fetch") + "). Pastikan service gateway berjalan.";
    }
  } catch (e) {
    if (badge) {
      badge.className = "badge";
      badge.textContent = "Error";
    }
    if (details) details.textContent = e.message;
  }
}
async function saveWaConfig() {
  const url = (document.getElementById("waGatewayUrl").value || "").trim();
  const secret = (document.getElementById("waGatewaySecret").value || "").trim();
  const msg = document.getElementById("waMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Menyimpan pengaturan gateway...";
  try {
    const res = await api("/admin/api/whatsapp", {
      method: "POST",
      body: JSON.stringify({ url, secret })
    });
    msg.style.color = "#34d399";
    msg.textContent = "✅ Konfigurasi WhatsApp Gateway berhasil disimpan!";
    await loadWaConfig();
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function checkWaStatus() {
  const msg = document.getElementById("waMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Memeriksa status gateway...";
  await loadWaConfig();
  msg.style.color = "#38bdf8";
  msg.textContent = "Status diperbarui pada " + new Date().toLocaleTimeString();
}

function toggleModemPass() {
  const el = document.getElementById("modemPass");
  if (!el) return;
  el.type = el.type === "password" ? "text" : "password";
}

function setModemBadge(text, bg, color) {
  const b = document.getElementById("modemStatusBadge");
  if (!b) return;
  b.className = "badge";
  b.style.background = bg || "#1e293b";
  b.style.color = color || "#94a3b8";
  b.textContent = text;
}

function renderModemTelemetry(data, isSnapshot) {
  const box = document.getElementById("modemTelemetryBox");
  const banner = document.getElementById("modemSnapshotBanner");
  const title = document.getElementById("modemModelTitle");
  const scorePill = document.getElementById("modemScorePill");
  const grid = document.getElementById("modemMetricGrid");
  const recBox = document.getElementById("modemRecommendations");
  const clientsWrap = document.getElementById("modemClientsWrap");
  const clientsList = document.getElementById("modemClientsList");
  if (!box || !data) return;

  box.style.display = "block";
  const checkedTime = data.checkedAt ? new Date(data.checkedAt).toLocaleString("id-ID") : "-";

  if (isSnapshot) {
    banner.style.display = "block";
    banner.innerHTML = "📶 <b>Mode Snapshot Terakhir (" + esc(checkedTime) + "):</b> HP Termux sedang di luar jaringan Wi-Fi modem. Sambungkan HP ke Wi-Fi modem lalu klik <b>Pantau &amp; Diagnosa</b> untuk data langsung.";
  } else {
    banner.style.display = "none";
  }

  const m = data.modem || {};
  const net = data.network || {};
  const loginState = data.loginOk ? "🔐 Login OK" : "👁️ Mode Pantau Jaringan";
  title.innerHTML = esc(m.model || data.activeBrand || "Modem Wi-Fi") + " <span style='font-size:11px;color:#94a3b8;font-weight:400'>(" + esc(data.baseUrl || data.host || "") + " • " + loginState + " • " + esc(checkedTime) + ")</span>";

  const sc = typeof data.healthScore === "number" ? data.healthScore : null;
  if (sc !== null) {
    scorePill.textContent = "Skor Koneksi: " + sc + "/100";
    scorePill.style.background = sc >= 80 ? "#064e3b" : (sc >= 55 ? "#713f12" : "#7f1d1d");
    scorePill.style.color = sc >= 80 ? "#6ee7b7" : (sc >= 55 ? "#fef08a" : "#fca5a5");
  }

  const cardStyle = "background:#1e293b;border-radius:10px;padding:10px 12px;font-size:12px;line-height:1.55";
  const cards = [];

  // Card 1: Sistem & Perangkat
  const sysLines = [];
  if (m.firmware) sysLines.push("Firmware: <b>" + esc(m.firmware) + "</b>");
  if (m.uptime) sysLines.push("Uptime: <b>" + esc(m.uptime) + "</b>");
  if (typeof m.cpuPct === "number") sysLines.push("CPU: <b>" + m.cpuPct + "%</b>");
  if (typeof m.memPct === "number") sysLines.push("RAM: <b>" + m.memPct + "%</b>");
  if (m.wan && m.wan.ip) sysLines.push("WAN IP: <code>" + esc(m.wan.ip) + "</code>");
  if (sysLines.length === 0) sysLines.push("Status: <b>" + esc(data.loginMessage || "Terhubung") + "</b>");
  cards.push("<div style='" + cardStyle + "'><div style='color:#38bdf8;font-weight:700;margin-bottom:4px'>🖥️ Sistem Modem</div>" + sysLines.join("<br>") + "</div>");

  // Card 2: Optik GPON / Sinyal 4G
  const sigLines = [];
  if (m.optical) {
    if (m.optical.rxPowerDbm !== null && m.optical.rxPowerDbm !== undefined) {
      const rxColor = (m.optical.rxPowerDbm < -27 || m.optical.rxPowerDbm > -8) ? "#f87171" : (m.optical.rxPowerDbm < -25 ? "#facc15" : "#34d399");
      sigLines.push("RX Power: <b style='color:" + rxColor + "'>" + m.optical.rxPowerDbm + " dBm</b>");
    }
    if (m.optical.txPowerDbm !== null && m.optical.txPowerDbm !== undefined) sigLines.push("TX Power: <b>" + m.optical.txPowerDbm + " dBm</b>");
    if (m.optical.tempC !== null && m.optical.tempC !== undefined) sigLines.push("Suhu ONT: <b>" + m.optical.tempC + " °C</b>");
  } else if (m.cellularSignal) {
    if (m.cellularSignal.rsrp) sigLines.push("RSRP: <b>" + esc(m.cellularSignal.rsrp) + "</b>");
    if (m.cellularSignal.sinr) sigLines.push("SINR: <b>" + esc(m.cellularSignal.sinr) + "</b>");
    if (m.cellularSignal.band) sigLines.push("Band: <b>" + esc(m.cellularSignal.band) + "</b>");
  } else {
    sigLines.push("Channel 2.4G: <b>" + esc(m.wifi?.channel24 || "-") + "</b>");
    sigLines.push("Channel 5G: <b>" + esc(m.wifi?.channel5 || "-") + "</b>");
    sigLines.push("Perangkat: <b>" + (Array.isArray(m.clients) ? m.clients.length : 0) + " aktif</b>");
  }
  cards.push("<div style='" + cardStyle + "'><div style='color:#a78bfa;font-weight:700;margin-bottom:4px'>📶 Sinyal &amp; Optik</div>" + sigLines.join("<br>") + "</div>");

  // Card 3: Latensi LAN & Internet
  const netLines = [];
  if (net.lanPing && net.lanPing.ok) {
    netLines.push("Ping Wi-Fi → Modem: <b>" + net.lanPing.avgMs + " ms</b> (jitter " + net.lanPing.jitterMs + " ms)");
  }
  if (net.internetPing && net.internetPing.ok) {
    netLines.push("Ping Internet: <b>" + net.internetPing.avgMs + " ms</b> (loss " + net.internetPing.lossPct + "%)");
  }
  if (typeof net.downloadMbps === "number") {
    netLines.push("Estimasi Speed: <b style='color:#34d399'>" + net.downloadMbps + " Mbps</b>");
  }
  if (netLines.length === 0) netLines.push("Belum diuji");
  cards.push("<div style='" + cardStyle + "'><div style='color:#34d399;font-weight:700;margin-bottom:4px'>⚡ Kinerja Koneksi</div>" + netLines.join("<br>") + "</div>");

  // Card 4: DNS Benchmark & Wi-Fi
  const dnsLines = [];
  if (Array.isArray(net.dnsBenchmark)) {
    net.dnsBenchmark.forEach(function(d) {
      dnsLines.push(esc(d.name) + " (" + esc(d.ip) + "): <b>" + (d.ok ? d.avgMs + " ms" : "Timeout") + "</b>");
    });
  }
  if (m.wifi && (m.wifi.channel24 || m.wifi.channel5)) {
    dnsLines.push("Wi-Fi Ch: <b>2.4G=" + esc(m.wifi.channel24 || "-") + " | 5G=" + esc(m.wifi.channel5 || "-") + "</b>");
  }
  cards.push("<div style='" + cardStyle + "'><div style='color:#fbbf24;font-weight:700;margin-bottom:4px'>🌐 Benchmark DNS</div>" + (dnsLines.join("<br>") || "-") + "</div>");

  grid.innerHTML = cards.join("");

  // Rekomendasi optimasi
  const recs = Array.isArray(data.recommendations) ? data.recommendations : [];
  if (recs.length > 0) {
    recBox.innerHTML = "<div style='font-weight:700;color:#e2e8f0;margin-bottom:4px'>💡 Analisis &amp; Rekomendasi Optimasi:</div>" +
      recs.map(function(t) { return "<div style='margin-bottom:3px'>" + esc(t) + "</div>"; }).join("");
  } else {
    recBox.innerHTML = "";
  }

  // Daftar perangkat
  if (Array.isArray(m.clients) && m.clients.length > 0) {
    clientsWrap.style.display = "block";
    clientsList.innerHTML = m.clients.map(function(c) {
      return "<tr style='border-bottom:1px solid #1e293b'><td style='padding:6px 8px'>" + esc(c.name || "Perangkat") + "</td><td style='padding:6px 8px'><code>" + esc(c.ip || "-") + "</code></td><td style='padding:6px 8px'><code>" + esc(c.mac || "-") + "</code></td></tr>";
    }).join("");
  } else {
    clientsWrap.style.display = "none";
  }
}

async function loadModemConfig() {
  try {
    const res = await api("/admin/api/modem");
    const cfg = res.config || {};
    if (document.getElementById("modemBrand")) document.getElementById("modemBrand").value = cfg.brand || "auto";
    if (document.getElementById("modemHost")) document.getElementById("modemHost").value = cfg.host || "192.168.1.1";
    if (document.getElementById("modemProto")) document.getElementById("modemProto").value = cfg.protocol || "http";
    if (document.getElementById("modemPort")) document.getElementById("modemPort").value = cfg.port || "";
    if (document.getElementById("modemUser")) document.getElementById("modemUser").value = cfg.username || "";
    if (document.getElementById("modemPass") && cfg.hasPassword) {
      document.getElementById("modemPass").placeholder = "●●●●●●●● (Tersimpan — kosongkan jika tidak diubah)";
    }

    if (!cfg.host) {
      setModemBadge("⚪ Belum Dikonfigurasi", "#1e293b", "#94a3b8");
    } else if (res.lastSnapshot) {
      setModemBadge("📋 Snapshot Tersimpan (" + (res.lastSnapshot.healthScore ?? "-") + "/100)", "#1e3a5f", "#93c5fd");
      renderModemTelemetry(res.lastSnapshot, true);
    } else {
      setModemBadge("⚙️ Siap Dipantau", "#1e3a5f", "#93c5fd");
    }
  } catch (e) {
    setModemBadge("⚠️ Error", "#450a0a", "#fca5a5");
  }
}

function getModemFormPayload() {
  return {
    brand: (document.getElementById("modemBrand")?.value || "auto").trim(),
    host: (document.getElementById("modemHost")?.value || "").trim(),
    protocol: (document.getElementById("modemProto")?.value || "http").trim(),
    port: (document.getElementById("modemPort")?.value || "").trim(),
    username: (document.getElementById("modemUser")?.value || "").trim(),
    password: document.getElementById("modemPass")?.value || ""
  };
}

async function saveAndProbeModem() {
  const msg = document.getElementById("modemMsg");
  const payload = getModemFormPayload();
  if (!payload.host) {
    msg.style.color = "#f87171";
    msg.textContent = "Masukkan alamat IP modem lokal terlebih dahulu (misal 192.168.1.1).";
    return;
  }
  msg.style.color = "#94a3b8";
  msg.textContent = "Menyimpan kredensial aman ke D1 & menguji login ke modem lewat Termux...";
  setModemBadge("⏳ Menguji Login...", "#422006", "#fef08a");
  try {
    const res = await api("/admin/api/modem", {
      method: "POST",
      body: JSON.stringify({ ...payload, testProbe: true })
    });
    if (document.getElementById("modemPass")) {
      document.getElementById("modemPass").value = "";
      document.getElementById("modemPass").placeholder = "●●●●●●●● (Tersimpan — kosongkan jika tidak diubah)";
    }
    const p = res.probe;
    if (p && p.ok) {
      if (p.detectedBrand && document.getElementById("modemBrand") && payload.brand === "auto") {
        document.getElementById("modemBrand").value = p.detectedBrand;
      }
      setModemBadge(p.loginOk ? "🟢 Terhubung & Login OK" : "🟡 Modem Aktif (" + (p.detectedBrand || "universal") + ")", p.loginOk ? "#064e3b" : "#422006", p.loginOk ? "#6ee7b7" : "#fef08a");
      msg.style.color = p.loginOk ? "#34d399" : "#fbbf24";
      msg.textContent = "✅ Konfigurasi tersimpan! " + (p.modelGuess ? "[" + p.modelGuess + "] " : "") + (p.loginMessage || "");
      await refreshModemStatus();
    } else if (p && p.awayFromWifi) {
      setModemBadge("📶 HP di Luar Wi-Fi", "#422006", "#fef08a");
      msg.style.color = "#fbbf24";
      msg.textContent = "✅ Konfigurasi tersimpan! Namun saat ini HP Termux sedang di luar Wi-Fi modem (" + (p.error || "") + "). Sambungkan HP ke Wi-Fi modem lalu klik Pantau & Diagnosa.";
    } else {
      setModemBadge("🟠 Tersimpan (Belum Terjangkau)", "#451a03", "#fdba74");
      msg.style.color = "#fbbf24";
      msg.textContent = "✅ Konfigurasi tersimpan, namun tes koneksi belum berhasil: " + (p?.error || res.warning || "Pastikan HP Termux terhubung ke Wi-Fi modem.");
    }
  } catch (e) {
    setModemBadge("🔴 Error", "#450a0a", "#fca5a5");
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function autoDetectModem() {
  const msg = document.getElementById("modemMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Mendeteksi IP Gateway Wi-Fi lokal & merek modem otomatis dari HP Termux...";
  setModemBadge("🔍 Mendeteksi...", "#1e3a5f", "#93c5fd");
  try {
    const res = await api("/admin/api/modem/probe", {
      method: "POST",
      body: JSON.stringify({ autoDetect: true })
    });
    if (res.ok) {
      if (res.host && document.getElementById("modemHost")) document.getElementById("modemHost").value = res.host;
      if (res.detectedBrand && document.getElementById("modemBrand")) document.getElementById("modemBrand").value = res.detectedBrand;
      setModemBadge("🟢 Terdeteksi: " + (res.modelGuess || res.detectedBrand), "#064e3b", "#6ee7b7");
      msg.style.color = "#34d399";
      msg.textContent = "✅ Modem terdeteksi di " + res.baseUrl + " (" + (res.modelGuess || res.detectedBrand) + "). Masukkan username & password modem lalu klik Simpan & Tes Login.";
    } else {
      setModemBadge(res.awayFromWifi ? "📶 HP di Luar Wi-Fi" : "🟠 Tidak Terdeteksi", "#422006", "#fef08a");
      msg.style.color = "#fbbf24";
      msg.textContent = "⚠️ " + (res.error || "Gagal mendeteksi modem.");
    }
  } catch (e) {
    setModemBadge("🔴 Error", "#450a0a", "#fca5a5");
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function refreshModemStatus() {
  const msg = document.getElementById("modemMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Mengambil status modem, redaman optik, perangkat aktif, & benchmark kecepatan/DNS...";
  setModemBadge("⏳ Memantau...", "#1e3a5f", "#93c5fd");
  try {
    const res = await api("/admin/api/modem/status", { method: "POST", body: JSON.stringify({}) });
    if (res.ok) {
      setModemBadge("🟢 Online • Skor " + (res.healthScore ?? "-") + "/100", "#064e3b", "#6ee7b7");
      msg.style.color = "#34d399";
      msg.textContent = "✅ Pemantauan live berhasil (" + (res.loginOk ? "Login modem sukses" : "Mode pantau jaringan") + ").";
      renderModemTelemetry(res, false);
    } else {
      setModemBadge(res.awayFromWifi ? "📶 HP di Luar Wi-Fi" : "🔴 Modem Tidak Terjangkau", "#422006", "#fef08a");
      msg.style.color = "#fbbf24";
      msg.textContent = "⚠️ " + (res.error || "Modem tidak dapat dijangkau saat ini.");
      if (res.lastSnapshot) {
        renderModemTelemetry(res.lastSnapshot, true);
      }
    }
  } catch (e) {
    setModemBadge("🔴 Error", "#450a0a", "#fca5a5");
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function applyModemChannel() {
  const band = document.getElementById("modemOptBand")?.value || "2.4g";
  const channel = document.getElementById("modemOptChannel")?.value || "Auto";
  const msg = document.getElementById("modemMsg");
  if (!confirm("Ubah Channel Wi-Fi " + (band === "5g" ? "5 GHz" : "2.4 GHz") + " ke Channel " + channel + "? Koneksi Wi-Fi mungkin terputus 3-5 detik saat menerapkan.")) return;
  msg.style.color = "#94a3b8";
  msg.textContent = "Menerapkan pengaturan Channel Wi-Fi ke modem...";
  try {
    const res = await api("/admin/api/modem/action", {
      method: "POST",
      body: JSON.stringify({ action: "set_channel", band, channel })
    });
    if (res.ok) {
      msg.style.color = "#34d399";
      msg.textContent = "✅ " + (res.message || "Channel Wi-Fi berhasil diperbarui!");
    } else {
      msg.style.color = "#fbbf24";
      msg.textContent = "⚠️ " + (res.message || res.error || "Gagal mengubah channel Wi-Fi.");
    }
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function rebootModem() {
  const msg = document.getElementById("modemMsg");
  if (!confirm("Yakin ingin ME-REBOOT modem Wi-Fi sekarang? Koneksi Wi-Fi akan terputus sekitar 1-2 menit sampai modem menyala kembali.")) return;
  msg.style.color = "#94a3b8";
  msg.textContent = "Mengirim perintah Reboot ke modem...";
  try {
    const res = await api("/admin/api/modem/action", {
      method: "POST",
      body: JSON.stringify({ action: "reboot" })
    });
    if (res.ok) {
      setModemBadge("🔄 Sedang Reboot...", "#422006", "#fef08a");
      msg.style.color = "#34d399";
      msg.textContent = "✅ " + (res.message || "Perintah Reboot berhasil dikirim ke modem!");
    } else {
      msg.style.color = "#f87171";
      msg.textContent = "⚠️ " + (res.message || res.error || "Gagal me-reboot modem.");
    }
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function benchmarkModemDns() {
  const msg = document.getElementById("modemMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Mengukur ping lokal, ping internet, benchmark DNS (1.1.1.1 / 8.8.8.8 / 9.9.9.9), & estimasi kecepatan...";
  setModemBadge("⚡ Benchmark DNS...", "#422006", "#fef08a");
  try {
    const res = await api("/admin/api/modem/action", {
      method: "POST",
      body: JSON.stringify({ action: "dns_benchmark" })
    });
    if (res.ok && res.network) {
      const n = res.network;
      const parts = [];
      if (n.lanPing && n.lanPing.ok) parts.push("LAN " + n.lanPing.avgMs + " ms");
      if (n.internetPing && n.internetPing.ok) parts.push("Net " + n.internetPing.avgMs + " ms");
      if (typeof n.downloadMbps === "number") parts.push("Speed ~" + n.downloadMbps + " Mbps");
      if (n.fastestDns) parts.push("DNS Tercepat: " + n.fastestDns);
      setModemBadge("⚡ DNS: " + (n.fastestDns || "OK"), "#064e3b", "#6ee7b7");
      msg.style.color = "#34d399";
      msg.textContent = "✅ Uji koneksi selesai — " + parts.join(" • ");
      renderModemTelemetry({
        checkedAt: new Date().toISOString(),
        host: document.getElementById("modemHost")?.value || "",
        activeBrand: document.getElementById("modemBrand")?.value || "auto",
        loginOk: false,
        loginMessage: "Hasil Benchmark DNS & Kecepatan",
        modem: { model: "Benchmark Koneksi Wi-Fi" },
        network: n,
        recommendations: n.fastestDns ? ["⚡ DNS tercepat dari jaringan Anda saat ini: " + n.fastestDns] : []
      }, false);
    } else {
      setModemBadge("⚠️ Gagal Uji", "#422006", "#fef08a");
      msg.style.color = "#fbbf24";
      msg.textContent = "⚠️ " + (res.error || "Gagal menjalankan benchmark DNS.");
    }
  } catch (e) {
    setModemBadge("🔴 Error", "#450a0a", "#fca5a5");
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function resetModemConfig() {
  const msg = document.getElementById("modemMsg");
  if (!confirm("Yakin ingin mereset seluruh pengaturan login modem (IP, username, password) dan snapshot terakhir dari database?")) return;
  msg.style.color = "#94a3b8";
  msg.textContent = "Menghapus pengaturan modem dari database...";
  try {
    const res = await api("/admin/api/modem", { method: "DELETE" });
    if (res.ok) {
      if (document.getElementById("modemBrand")) document.getElementById("modemBrand").value = "auto";
      if (document.getElementById("modemHost")) document.getElementById("modemHost").value = "192.168.1.1";
      if (document.getElementById("modemProto")) document.getElementById("modemProto").value = "http";
      if (document.getElementById("modemPort")) document.getElementById("modemPort").value = "";
      if (document.getElementById("modemUser")) document.getElementById("modemUser").value = "";
      if (document.getElementById("modemPass")) {
        document.getElementById("modemPass").value = "";
        document.getElementById("modemPass").placeholder = "Masukkan password modem";
      }
      const box = document.getElementById("modemTelemetryBox");
      if (box) box.style.display = "none";
      setModemBadge("⚪ Belum Dikonfigurasi", "#1e293b", "#94a3b8");
      msg.style.color = "#34d399";
      msg.textContent = "✅ Pengaturan login modem & snapshot terakhir telah direset.";
    }
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

window._radarAlertsMap = {};

var cctvCachedCameras = [];

function escCctvHtml(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function resetCctvForm() {
  document.getElementById("cctvCamId").value = "";
  document.getElementById("cctvCamName").value = "";
  document.getElementById("cctvCamBrand").value = "auto";
  document.getElementById("cctvCamHost").value = "";
  document.getElementById("cctvCamPort").value = "";
  document.getElementById("cctvCamUser").value = "";
  document.getElementById("cctvCamPass").value = "";
  document.getElementById("cctvCamRtsp").value = "";
  document.getElementById("cctvCamSnap").value = "";
  document.getElementById("cctvCamPatrol").checked = true;
}

function editCctvCamera(camId) {
  var c = cctvCachedCameras.find(function(x) { return x.id === camId; });
  if (!c) return;
  document.getElementById("cctvCamId").value = c.id || "";
  document.getElementById("cctvCamName").value = c.name || "";
  document.getElementById("cctvCamBrand").value = c.brand || "auto";
  document.getElementById("cctvCamHost").value = c.host || "";
  document.getElementById("cctvCamPort").value = c.port || "";
  document.getElementById("cctvCamUser").value = c.username || "";
  document.getElementById("cctvCamPass").value = "";
  document.getElementById("cctvCamRtsp").value = c.rtspUrl || "";
  document.getElementById("cctvCamSnap").value = c.snapshotUrl || "";
  document.getElementById("cctvCamPatrol").checked = c.patrol !== false;
  document.getElementById("cctvMsg").innerText = "Mengedit kamera: " + c.name + " (kosongkan password jika tidak ingin diubah).";
}

function fillScannedCctv(ip, brand, port, hint) {
  resetCctvForm();
  document.getElementById("cctvCamName").value = hint || ("CCTV " + ip);
  document.getElementById("cctvCamBrand").value = brand || "auto";
  document.getElementById("cctvCamHost").value = ip || "";
  document.getElementById("cctvCamPort").value = String(port || 554);
  document.getElementById("cctvMsg").innerText = "IP " + ip + " diisi ke form. Masukkan username/password kamera (jika ada) lalu klik Simpan Kamera.";
  document.getElementById("cctvCamName").focus();
}

async function loadCctvData() {
  var badge = document.getElementById("cctvStatusBadge");
  try {
    var res = await api("/admin/api/cctv");
    if (!res || !res.ok) return;
    var cfg = res.config || {};
    var info = res.gatewayInfo || null;
    cctvCachedCameras = cfg.cameras || [];

    if (badge) {
      if (!info || !info.ok) {
        badge.className = "badge badge-yellow";
        badge.innerText = "Gateway Termux Offline / Belum Siap";
      } else if (!info.localNet || !info.localNet.onWifi) {
        badge.className = "badge badge-yellow";
        badge.innerText = "Termux di Luar Wi-Fi (Seluler)";
      } else {
        badge.className = "badge badge-green";
        badge.innerText = "Wi-Fi " + info.localNet.wifiIp + " • FFmpeg: " + (info.ffmpegAvailable ? "Siap" : "Belum") + " • Patroli: " + (cfg.patrolEnabled ? "ON" : "OFF");
      }
    }

    document.getElementById("cctvPatrolEnabled").value = cfg.patrolEnabled ? "1" : "0";
    document.getElementById("cctvSensitivity").value = cfg.sensitivity || "medium";
    document.getElementById("cctvInterval").value = cfg.patrolIntervalSec || 45;
    document.getElementById("cctvCooldown").value = cfg.cooldownSec || 120;
    document.getElementById("cctvAiVerify").value = cfg.aiVerify === false ? "0" : "1";
    document.getElementById("cctvNotifyMode").value = cfg.notifyMode || "loud";

    var listEl = document.getElementById("cctvCameraList");
    if (cctvCachedCameras.length === 0) {
      listEl.innerHTML = "<div class='muted' style='font-size:13px;padding:10px;background:#0f172a;border-radius:10px;border:1px dashed #334155'>Belum ada kamera terdaftar. Klik <strong>🔍 Auto-Scan CCTV di Wi-Fi</strong> atau tambah manual di atas.</div>";
    } else {
      listEl.innerHTML = cctvCachedCameras.map(function(c) {
        return "<div style='background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:12px'>" +
          "<div style='display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px'>" +
            "<strong style='color:#f8fafc'>📹 " + escCctvHtml(c.name) + "</strong>" +
            "<span class='badge " + (c.patrol !== false ? "badge-green" : "badge-yellow") + "' style='font-size:11px'>" + (c.patrol !== false ? "Patroli ON" : "Manual") + "</span>" +
          "</div>" +
          "<div class='muted' style='font-size:12px;margin-bottom:10px'>IP: <code>" + escCctvHtml(c.host || "URL Kustom") + "</code> • Merek: " + escCctvHtml(c.brand || "auto") + " • Akun: " + escCctvHtml(c.username || "-") + (c.hasPassword ? " 🔒" : "") + "</div>" +
          "<div style='display:flex;gap:6px;flex-wrap:wrap'>" +
            "<button onclick=\\"viewCctvSnapshot('" + escCctvHtml(c.id) + "', false)\\" style='width:auto;margin:0;padding:6px 10px;font-size:12px;background:#0284c7'>📸 Foto</button>" +
            "<button onclick=\\"viewCctvSnapshot('" + escCctvHtml(c.id) + "', true)\\" style='width:auto;margin:0;padding:6px 10px;font-size:12px;background:#7c3aed'>🧠 AI Cek</button>" +
            "<button onclick=\\"recordCctvClip('" + escCctvHtml(c.id) + "')\\" style='width:auto;margin:0;padding:6px 10px;font-size:12px;background:#059669'>🎬 Klip 8d</button>" +
            "<button onclick=\\"editCctvCamera('" + escCctvHtml(c.id) + "')\\" style='width:auto;margin:0;padding:6px 10px;font-size:12px;background:#334155'>✏️ Edit</button>" +
            "<button onclick=\\"deleteCctvCamera('" + escCctvHtml(c.id) + "')\\" style='width:auto;margin:0;padding:6px 10px;font-size:12px;background:#b91c1c'>🗑️</button>" +
          "</div>" +
        "</div>";
      }).join("");
    }

    var evBody = document.getElementById("cctvEventsList");
    var evs = res.events || [];
    if (evs.length === 0) {
      evBody.innerHTML = "<tr><td colspan='4' class='muted'>Belum ada riwayat deteksi CCTV.</td></tr>";
    } else {
      evBody.innerHTML = evs.map(function(ev) {
        var lvlClass = ev.severity === "critical" ? "badge-red" : (ev.severity === "warning" ? "badge-yellow" : "badge-green");
        return "<tr>" +
          "<td style='font-size:12px'>" + escCctvHtml(ev.created_at || "-") + "</td>" +
          "<td><strong>" + escCctvHtml(ev.camera_name || "-") + "</strong></td>" +
          "<td><span class='badge " + lvlClass + "'>" + escCctvHtml(ev.severity || "info") + "</span></td>" +
          "<td style='font-size:12.5px'>" + escCctvHtml(ev.summary || "-") + (ev.objects_detected ? "<div class='muted' style='font-size:11.5px'>Objek: " + escCctvHtml(ev.objects_detected) + "</div>" : "") + "</td>" +
        "</tr>";
      }).join("");
    }
  } catch (e) {
    console.warn("loadCctvData error:", e);
  }
}

async function scanCctvWifi() {
  var msg = document.getElementById("cctvMsg");
  var box = document.getElementById("cctvScanBox");
  var list = document.getElementById("cctvScanList");
  msg.innerText = "🔍 Memindai jaringan Wi-Fi lokal (ONVIF + RTSP/HTTP)... tunggu ~6 detik.";
  try {
    var res = await api("/admin/api/cctv/scan", { method: "POST", body: JSON.stringify({}) });
    if (!res || !res.ok) {
      msg.innerText = "⚠️ " + (res && res.error ? res.error : "Auto-scan gagal.");
      return;
    }
    var devs = res.devices || [];
    box.style.display = "block";
    document.getElementById("cctvScanTitle").innerText = "Hasil Auto-Scan Wi-Fi (" + (res.subnet || "LAN") + ") • Ditemukan " + devs.length + " kamera • FFmpeg: " + (res.ffmpegAvailable ? "Siap" : "Belum terpasang");
    if (devs.length === 0) {
      list.innerHTML = "<div class='muted' style='font-size:12.5px'>Tidak ditemukan perangkat dengan port CCTV (RTSP/ONVIF) terbuka. Pastikan RTSP/ONVIF aktif di kamera atau tambah manual.</div>";
    } else {
      list.innerHTML = devs.map(function(d) {
        return "<div style='display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;background:#1e293b;padding:8px 10px;border-radius:8px'>" +
          "<div style='font-size:12.5px'><strong>" + escCctvHtml(d.ip) + "</strong> — " + escCctvHtml(d.hint || d.brand) + " <span class='muted'>(Port: " + escCctvHtml((d.ports || []).join(", ")) + ")</span></div>" +
          "<button onclick=\\"fillScannedCctv('" + escCctvHtml(d.ip) + "','" + escCctvHtml(d.brand || "auto") + "'," + Number(d.rtspPort || 554) + ",'" + escCctvHtml(d.hint || "") + "')\\" style='width:auto;margin:0;padding:5px 10px;font-size:12px;background:#059669'>➕ Gunakan IP Ini</button>" +
        "</div>";
      }).join("");
    }
    msg.innerText = "✅ Scan selesai! Ditemukan " + devs.length + " perangkat CCTV.";
  } catch (e) {
    msg.innerText = "⚠️ Gagal scan CCTV: " + e.message;
  }
}

async function saveCctvCamera() {
  var msg = document.getElementById("cctvMsg");
  var payload = {
    id: document.getElementById("cctvCamId").value.trim() || undefined,
    name: document.getElementById("cctvCamName").value.trim(),
    brand: document.getElementById("cctvCamBrand").value,
    host: document.getElementById("cctvCamHost").value.trim(),
    port: document.getElementById("cctvCamPort").value.trim(),
    username: document.getElementById("cctvCamUser").value.trim(),
    password: document.getElementById("cctvCamPass").value,
    rtspUrl: document.getElementById("cctvCamRtsp").value.trim(),
    snapshotUrl: document.getElementById("cctvCamSnap").value.trim(),
    patrol: document.getElementById("cctvCamPatrol").checked
  };
  if (!payload.name || (!payload.host && !payload.rtspUrl && !payload.snapshotUrl)) {
    msg.innerText = "⚠️ Nama kamera dan IP Lokal (atau URL RTSP/Snapshot) wajib diisi.";
    return;
  }
  msg.innerText = "⏳ Menyimpan kamera CCTV...";
  var res = await api("/admin/api/cctv/camera", { method: "POST", body: JSON.stringify(payload) });
  if (res && res.ok) {
    msg.innerText = "✅ Kamera CCTV berhasil disimpan dan disinkronkan!";
    resetCctvForm();
    await loadCctvData();
  } else {
    msg.innerText = "⚠️ " + (res && res.error ? res.error : "Gagal menyimpan kamera.");
  }
}

async function deleteCctvCamera(camId) {
  if (!confirm("Hapus kamera CCTV ini dari daftar?")) return;
  var res = await api("/admin/api/cctv/camera?id=" + encodeURIComponent(camId), { method: "DELETE" });
  if (res && res.ok) {
    document.getElementById("cctvMsg").innerText = "🗑️ Kamera dihapus.";
    await loadCctvData();
  }
}

async function saveCctvSettings() {
  var msg = document.getElementById("cctvMsg");
  msg.innerText = "⏳ Menyimpan & menyinkronkan pengaturan patroli ke Termux...";
  var res = await api("/admin/api/cctv/settings", {
    method: "POST",
    body: JSON.stringify({
      patrolEnabled: document.getElementById("cctvPatrolEnabled").value === "1",
      sensitivity: document.getElementById("cctvSensitivity").value,
      patrolIntervalSec: Number(document.getElementById("cctvInterval").value || 45),
      cooldownSec: Number(document.getElementById("cctvCooldown").value || 120),
      aiVerify: document.getElementById("cctvAiVerify").value === "1",
      notifyMode: document.getElementById("cctvNotifyMode").value
    })
  });
  if (res && res.ok) {
    msg.innerText = res.synced ? "✅ Pengaturan Patroli CCTV tersimpan & aktif di Termux!" : "✅ Pengaturan tersimpan di D1 (akan otomatis aktif saat Termux online).";
    await loadCctvData();
  } else {
    msg.innerText = "⚠️ " + (res && res.error ? res.error : "Gagal menyimpan pengaturan.");
  }
}

function renderViewerPtzBar(camId) {
  var bar = document.getElementById("cctvViewerPtz");
  var btns = [
    ["⬅️ Kiri", "left"], ["⬆️ Atas", "up"], ["⬇️ Bawah", "down"], ["Kanan ➡️", "right"],
    ["🔍+", "zoom_in"], ["🔍-", "zoom_out"], ["🏠 Home", "home"]
  ];
  bar.innerHTML = "<span class='muted' style='font-size:12px;margin-right:4px'>🎮 PTZ:</span>" +
    btns.map(function(b) {
      return "<button onclick=\\"moveCctvPtz('" + escCctvHtml(camId) + "','" + b[1] + "')\\" style='width:auto;margin:0;padding:5px 9px;font-size:12px;background:#1e293b;border:1px solid #334155'>" + b[0] + "</button>";
    }).join("") +
    "<button onclick=\\"viewCctvSnapshot('" + escCctvHtml(camId) + "', false)\\" style='width:auto;margin:0;padding:5px 10px;font-size:12px;background:#0284c7'>🔄 Foto Ulang</button>" +
    "<button onclick=\\"viewCctvSnapshot('" + escCctvHtml(camId) + "', true)\\" style='width:auto;margin:0;padding:5px 10px;font-size:12px;background:#7c3aed'>🧠 Analisis AI</button>";
}

async function viewCctvSnapshot(camId, withAi) {
  var msg = document.getElementById("cctvMsg");
  msg.innerText = withAi ? "⏳ Mengambil foto CCTV & menganalisis dengan Gemini 4 Hydrogen..." : "⏳ Mengambil foto live CCTV...";
  try {
    var res = await api("/admin/api/cctv/snapshot", { method: "POST", body: JSON.stringify({ cameraId: camId, withAi: Boolean(withAi) }) });
    if (!res || !res.ok || !res.imageBase64) {
      msg.innerText = "⚠️ " + (res && res.error ? res.error : "Gagal mengambil foto CCTV.");
      return;
    }
    var box = document.getElementById("cctvViewerBox");
    var img = document.getElementById("cctvViewerImg");
    var vid = document.getElementById("cctvViewerVideo");
    var aiBox = document.getElementById("cctvViewerAi");
    box.style.display = "block";
    document.getElementById("cctvViewerTitle").innerText = "📸 " + (res.cameraName || "CCTV") + " (" + (res.method || "live") + ")";
    vid.style.display = "none";
    img.src = "data:" + (res.mimeType || "image/jpeg") + ";base64," + res.imageBase64;
    img.style.display = "block";
    if (res.aiAnalysis && res.aiAnalysis.summary) {
      aiBox.style.display = "block";
      aiBox.innerText = "🧠 Analisis Keamanan Gemini 4 Hydrogen:\\n" + res.aiAnalysis.summary + (res.aiAnalysis.objects ? "\\nObjek terdeteksi: " + res.aiAnalysis.objects : "");
    } else {
      aiBox.style.display = "none";
    }
    renderViewerPtzBar(camId);
    msg.innerText = "✅ Foto CCTV berhasil dimuat.";
    if (withAi) loadCctvData();
  } catch (e) {
    msg.innerText = "⚠️ Gagal memuat foto CCTV: " + e.message;
  }
}

async function recordCctvClip(camId) {
  var msg = document.getElementById("cctvMsg");
  msg.innerText = "🎬 Merekam klip video 8 detik dari CCTV... tunggu ~14 detik.";
  try {
    var res = await api("/admin/api/cctv/clip", { method: "POST", body: JSON.stringify({ cameraId: camId, durationSec: 8 }) });
    if (!res || !res.ok || !res.videoBase64) {
      msg.innerText = "⚠️ " + (res && res.error ? res.error : "Gagal merekam klip video.");
      return;
    }
    var box = document.getElementById("cctvViewerBox");
    var img = document.getElementById("cctvViewerImg");
    var vid = document.getElementById("cctvViewerVideo");
    box.style.display = "block";
    document.getElementById("cctvViewerTitle").innerText = "🎬 Klip Video " + (res.durationSec || 8) + "d — " + (res.cameraName || "CCTV");
    img.style.display = "none";
    vid.src = "data:video/mp4;base64," + res.videoBase64;
    vid.style.display = "block";
    document.getElementById("cctvViewerAi").style.display = "none";
    renderViewerPtzBar(camId);
    msg.innerText = "✅ Klip video siap diputar!";
  } catch (e) {
    msg.innerText = "⚠️ Gagal merekam klip: " + e.message;
  }
}

async function moveCctvPtz(camId, direction) {
  var msg = document.getElementById("cctvMsg");
  msg.innerText = "🎮 Menggerakkan kamera (" + direction + ")...";
  var res = await api("/admin/api/cctv/ptz", { method: "POST", body: JSON.stringify({ cameraId: camId, direction: direction }) });
  if (res && res.ok) {
    msg.innerText = "✅ " + (res.message || "Kamera digerakkan.") + " Memperbarui tampilan...";
    await viewCctvSnapshot(camId, false);
  } else {
    msg.innerText = "⚠️ " + (res && res.error ? res.error : "Kamera tidak mendukung PTZ.");
  }
}

async function installCctvFfmpeg() {
  var msg = document.getElementById("cctvMsg");
  msg.innerText = "⏳ Memeriksa / memasang FFmpeg di Termux HP Anda...";
  var res = await api("/admin/api/cctv/install-ffmpeg", { method: "POST", body: JSON.stringify({}) });
  msg.innerText = res && res.ok ? ("🎞️ " + res.message) : ("⚠️ " + (res && res.error ? res.error : "Gagal menghubungi Termux."));
}

async function loadRadarData() {
  const badge = document.getElementById("radarStatusBadge");
  const tbody = document.getElementById("radarAlertsBody");
  try {
    const res = await api("/admin/api/radar");
    const cfg = res.config || {};
    if (document.getElementById("radarEnabled")) document.getElementById("radarEnabled").checked = cfg.enabled !== false;
    if (document.getElementById("radarSrcPrivate")) document.getElementById("radarSrcPrivate").checked = cfg.sources?.private !== false;
    if (document.getElementById("radarSrcGroup")) document.getElementById("radarSrcGroup").checked = cfg.sources?.group !== false;
    if (document.getElementById("radarSrcChannel")) document.getElementById("radarSrcChannel").checked = cfg.sources?.channel !== false;
    if (document.getElementById("radarMinUrgency")) document.getElementById("radarMinUrgency").value = cfg.minUrgency || "important";
    if (document.getElementById("radarNotifyMode")) document.getElementById("radarNotifyMode").value = cfg.notifyMode || "loud";
    if (document.getElementById("radarAnalyzeImages")) document.getElementById("radarAnalyzeImages").checked = cfg.analyzeImages !== false;
    if (document.getElementById("radarCustomRules")) document.getElementById("radarCustomRules").value = cfg.customRules || "";
    if (document.getElementById("radarKeywords")) document.getElementById("radarKeywords").value = (cfg.priorityKeywords || []).join(", ");
    if (document.getElementById("radarVip")) {
      document.getElementById("radarVip").value = (cfg.vipChats || []).map(function(x) { return typeof x === "string" ? x : (x.label || x.id || ""); }).filter(Boolean).join(", ");
    }
    if (document.getElementById("radarMuted")) {
      document.getElementById("radarMuted").value = (cfg.mutedChats || []).map(function(x) { return typeof x === "string" ? x : (x.id || x.label || ""); }).filter(Boolean).join(", ");
    }

    if (badge) {
      if (cfg.enabled !== false) {
        badge.style.background = "#064e3b";
        badge.style.color = "#6ee7b7";
        badge.textContent = "🟢 Radar Aktif (" + (res.todayCount || 0) + " alert/24j)";
      } else {
        badge.style.background = "#450a0a";
        badge.style.color = "#fca5a5";
        badge.textContent = "🔴 Radar Nonaktif";
      }
    }

    const alerts = Array.isArray(res.alerts) ? res.alerts : [];
    window._radarAlertsMap = {};
    if (!tbody) return;
    if (alerts.length === 0) {
      tbody.innerHTML = "<tr><td colspan='4' class='muted' style='text-align:center;padding:14px'>Belum ada informasi penting WhatsApp yang tercatat. AI Radar sedang memantau secara real-time.</td></tr>";
      return;
    }

    tbody.innerHTML = alerts.map(function(a) {
      window._radarAlertsMap[a.id] = a;
      const urgColor = a.urgency === "critical" ? "#dc2626" : (a.urgency === "important" ? "#d97706" : "#0284c7");
      const urgText = a.urgency === "critical" ? "🔴 MENDESAK" : (a.urgency === "important" ? "🟠 PENTING" : "🟡 INFO");
      const srcIcon = a.source_type === "group" ? "👥 Grup" : (a.source_type === "channel" ? "📢 Saluran" : "💬 Pribadi");
      const timeStr = a.created_at ? new Date(a.created_at + "Z").toLocaleString("id-ID") : "-";
      const replyHtml = a.source_type === "channel"
        ? "<span class='muted' style='font-size:11px'>Saluran 1 arah</span>"
        : "<div style='display:flex;flex-direction:column;gap:5px'>" +
            "<button onclick='replyRadarAlertWeb(" + a.id + ")' style='margin:0;padding:6px 8px;font-size:11.5px;background:#2563eb'>✍️ Balas WA</button>" +
            (a.suggested_reply ? "<button onclick='sendRadarAiReplyWeb(" + a.id + ")' style='margin:0;padding:6px 8px;font-size:11.5px;background:#059669'>🤖 Kirim Saran AI</button>" : "") +
            (a.replied ? "<span style='font-size:11px;color:#34d399'>✅ Sudah dibalas</span>" : "") +
          "</div>";

      return "<tr>" +
        "<td><span class='badge' style='background:" + urgColor + ";color:#fff'>" + urgText + "</span><div class='muted' style='font-size:11px;margin-top:4px'>" + esc(a.category || "Info") + "</div></td>" +
        "<td><div style='font-weight:700'>" + srcIcon + ": " + esc(a.chat_name || "-") + "</div><div class='muted' style='font-size:11.5px'>" + esc(a.sender_name || "-") + (a.sender_phone ? " (+" + esc(a.sender_phone) + ")" : "") + "</div><div class='muted' style='font-size:11px'>" + esc(timeStr) + "</div></td>" +
        "<td><div style='font-weight:600;color:#f1f5f9;margin-bottom:4px'>" + esc(a.summary || "-") + "</div><div class='muted' style='font-size:12px;font-style:italic'>&ldquo;" + esc((a.original_text || "").slice(0, 180)) + "&rdquo;</div>" + (a.suggested_reply ? "<div style='font-size:11.5px;color:#93c5fd;margin-top:4px'>💡 Saran AI: " + esc(a.suggested_reply) + "</div>" : "") + "</td>" +
        "<td style='text-align:center'>" + replyHtml + "</td>" +
      "</tr>";
    }).join("");
  } catch (e) {
    if (badge) {
      badge.style.background = "#450a0a";
      badge.style.color = "#fca5a5";
      badge.textContent = "⚠️ Error";
    }
  }
}

async function saveRadarConfig() {
  const msg = document.getElementById("radarMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Menyimpan pengaturan AI Radar WA...";
  try {
    const parseList = function(id) {
      return (document.getElementById(id)?.value || "").split(/[,\\n]+/).map(function(s) { return s.trim(); }).filter(Boolean);
    };
    const payload = {
      enabled: Boolean(document.getElementById("radarEnabled")?.checked),
      sources: {
        private: Boolean(document.getElementById("radarSrcPrivate")?.checked),
        group: Boolean(document.getElementById("radarSrcGroup")?.checked),
        channel: Boolean(document.getElementById("radarSrcChannel")?.checked)
      },
      minUrgency: document.getElementById("radarMinUrgency")?.value || "important",
      notifyMode: document.getElementById("radarNotifyMode")?.value || "loud",
      analyzeImages: Boolean(document.getElementById("radarAnalyzeImages")?.checked),
      customRules: (document.getElementById("radarCustomRules")?.value || "").trim(),
      priorityKeywords: parseList("radarKeywords"),
      vipChats: parseList("radarVip"),
      mutedChats: parseList("radarMuted")
    };
    await api("/admin/api/radar", { method: "POST", body: JSON.stringify(payload) });
    msg.style.color = "#34d399";
    msg.textContent = "✅ Pengaturan AI Radar WhatsApp berhasil disimpan & langsung aktif!";
    await loadRadarData();
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function replyRadarAlertWeb(alertId) {
  const a = window._radarAlertsMap[alertId];
  if (!a) return;
  const text = prompt("Balas langsung ke WhatsApp (" + (a.chat_name || a.sender_name) + "):\\n\\nPesan masuk: " + (a.summary || a.original_text || ""), a.suggested_reply || "");
  if (!text || !text.trim()) return;
  const msg = document.getElementById("radarMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Mengirim balasan ke WhatsApp...";
  try {
    const res = await api("/admin/api/radar/reply", {
      method: "POST",
      body: JSON.stringify({ alertId: alertId, text: text.trim() })
    });
    if (res.ok) {
      msg.style.color = "#34d399";
      msg.textContent = "✅ Balasan berhasil dikirim ke WhatsApp (" + (a.chat_name || a.sender_name) + ")!";
      await loadRadarData();
    } else {
      msg.style.color = "#f87171";
      msg.textContent = "⚠️ " + (res.error || "Gagal mengirim balasan.");
    }
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function sendRadarAiReplyWeb(alertId) {
  const a = window._radarAlertsMap[alertId];
  if (!a || !a.suggested_reply) return;
  if (!confirm("Kirim Saran Balasan AI berikut ke " + (a.chat_name || a.sender_name) + "?\\n\\n'" + a.suggested_reply + "'")) return;
  const msg = document.getElementById("radarMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Mengirim balasan Saran AI ke WhatsApp...";
  try {
    const res = await api("/admin/api/radar/reply", {
      method: "POST",
      body: JSON.stringify({ alertId: alertId, text: a.suggested_reply })
    });
    if (res.ok) {
      msg.style.color = "#34d399";
      msg.textContent = "✅ Balasan Saran AI terkirim ke " + (a.chat_name || a.sender_name) + "!";
      await loadRadarData();
    } else {
      msg.style.color = "#f87171";
      msg.textContent = "⚠️ " + (res.error || "Gagal mengirim balasan.");
    }
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function generateRadarDigestWeb() {
  const msg = document.getElementById("radarMsg");
  const box = document.getElementById("radarDigestBox");
  msg.style.color = "#94a3b8";
  msg.textContent = "Menyusun Ringkasan Eksekutif AI dari info penting WA 24 jam terakhir...";
  try {
    const res = await api("/admin/api/radar/digest", { method: "POST", body: JSON.stringify({}) });
    if (res.ok && box) {
      box.style.display = "block";
      box.textContent = res.digest || "Tidak ada data.";
      msg.style.color = "#34d399";
      msg.textContent = "✅ Ringkasan AI 24 jam siap (" + (res.count || 0) + " info penting).";
    }
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

async function testRadarNotifyWeb() {
  const msg = document.getElementById("radarMsg");
  msg.style.color = "#94a3b8";
  msg.textContent = "Mengirim tes notifikasi push berbunyi ke Telegram Admin...";
  try {
    const res = await api("/admin/api/radar/test-notify", { method: "POST", body: JSON.stringify({}) });
    if (res.ok && res.sentCount > 0) {
      msg.style.color = "#34d399";
      msg.textContent = "✅ Tes notifikasi berbunyi berhasil dikirim ke " + res.sentCount + " akun Telegram Admin! Periksa notifikasi HP Anda.";
    } else {
      msg.style.color = "#fbbf24";
      msg.textContent = "⚠️ Belum ada penerima Telegram Admin yang merespons. Buka bot Telegram lalu ketik /radar agar ID chat Anda otomatis tercatat.";
    }
  } catch (e) {
    msg.style.color = "#f87171";
    msg.textContent = e.message;
  }
}

function startApp() {
  const p = document.getElementById("loginPassword");
  if (p) {
    p.addEventListener("keydown", (e) => {
      if (e.key === "Enter") handleLogin();
    });
  }
  init();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", startApp);
} else {
  startApp();
}

async function selfHealingRequest(path, options = {}) {
  const token = getAuth();
  if (!token) throw new Error("Sesi login berakhir. Silakan login kembali.");
  const response = await fetch(path, {
    ...options,
    headers: { Authorization: token, "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    const error = new Error(data.error || ("HTTP " + response.status));
    error.status = response.status;
    error.retryAfterSeconds = Number(data.retryAfterSeconds || response.headers.get("Retry-After") || 0);
    throw error;
  }
  return data;
}

function shDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString("id-ID");
}

function shList(containerId, rows, emptyText, formatter) {
  const root = document.getElementById(containerId);
  if (!root) return;
  root.replaceChildren();
  if (!Array.isArray(rows) || rows.length === 0) {
    root.textContent = emptyText;
    return;
  }
  rows.slice(0, 12).forEach(item => {
    const row = document.createElement("div");
    row.style.cssText = "padding:9px 10px;margin:6px 0;background:#0f172a;border:1px solid #263451;border-radius:8px;font-size:13px;overflow-wrap:anywhere";
    row.textContent = formatter(item);
    root.appendChild(row);
  });
}

let shRefreshTimer = null;
let shNextRefreshAt = 0;
let shCooldownUntil = 0;
let shStatusLoading = false;

function startSelfHealingDashboardRefresh() {
  if (shRefreshTimer) return;
  shNextRefreshAt = Date.now() + 30000;
  shRefreshTimer = window.setInterval(() => {
    const dashboard = document.getElementById("dashboardView");
    if (!dashboard || dashboard.style.display === "none") return;
    const cooldown = document.getElementById("shCooldown");
    const scanButton = document.getElementById("shScanBtn");
    const remaining = Math.max(0, Math.ceil((shCooldownUntil - Date.now()) / 1000));
    if (cooldown && remaining > 0) {
      cooldown.textContent = "Pemindaian manual tersedia dalam " + remaining + " detik.";
    } else if (cooldown && shCooldownUntil) {
      cooldown.textContent = "Pemindaian manual sudah dapat dijalankan.";
      shCooldownUntil = 0;
    }
    if (scanButton && scanButton.dataset.scanning !== "true") {
      scanButton.disabled = remaining > 0;
      scanButton.textContent = remaining > 0 ? "Tunggu " + remaining + " detik" : "🔍 Jalankan Pemindaian";
    }
    if (Date.now() >= shNextRefreshAt && !shStatusLoading &&
        !document.getElementById("shScanBtn")?.disabled &&
        !document.getElementById("shToggleBtn")?.disabled) {
      shNextRefreshAt = Date.now() + 30000;
      loadSelfHealingStatus();
    }
  }, 1000);
}

async function loadSelfHealingStatus() {
  if (shStatusLoading) return;
  shStatusLoading = true;
  const badge = document.getElementById("shRuntimeBadge");
  if (badge) badge.textContent = "Memuat status…";
  try {
    const data = await selfHealingRequest("/admin/api/self-healing");
    const config = data.config || data.settings || {};
    const enabled = Boolean(config.enabled ?? data.enabled);
    const enabledText = document.getElementById("shEnabledText");
    const toggle = document.getElementById("shToggleBtn");
    if (enabledText) enabledText.textContent = enabled ? "AKTIF" : "NONAKTIF";
    if (toggle) {
      toggle.textContent = enabled ? "Matikan Self-Healing" : "Aktifkan Self-Healing";
      toggle.dataset.enabled = String(enabled);
      toggle.style.background = enabled ? "#b45309" : "#6d28d9";
    }
    if (badge) {
      badge.textContent = enabled ? "● Pemantauan aktif" : "● Pemantauan nonaktif";
      badge.style.background = enabled ? "#064e3b" : "#334155";
      badge.style.color = enabled ? "#a7f3d0" : "#cbd5e1";
    }
    const checks = data.checks || data.health_checks || [];
    shList("shChecks", checks, "Belum ada hasil pemeriksaan.", x =>
      (x.component || x.name || "Komponen") + " — " + (x.status || x.state || "unknown") +
      (x.detail ? ": " + x.detail : ""));
    shList("shIncidents", data.incidents || [], "Belum ada insiden tercatat.", x =>
      (x.component || "Insiden") + " — " + (x.status || x.state || "unknown") +
      (x.ai_summary || x.ai_cause ? ": " + (x.ai_summary || x.ai_cause) : "") +
      (x.last_seen_ms ? " • " + shDate(x.last_seen_ms) : ""));
    const actionRows = [...(data.actions || []), ...(data.approvals || [])];
    shList("shActions", actionRows, "Belum ada tindakan atau persetujuan.", x =>
      (x.action_id || x.action || x.component || "Tindakan") + " — " +
      (x.status || x.state || "pending") + (x.risk ? " • Risiko: " + x.risk : "") +
      (x.created_at_ms || x.requested_at_ms ? " • " + shDate(x.created_at_ms || x.requested_at_ms) : ""));
    const message = document.getElementById("shMessage");
    if (message) message.textContent = "Status berhasil diperbarui • " + new Date().toLocaleTimeString("id-ID");
    const refreshed = document.getElementById("shLastRefresh");
    if (refreshed) refreshed.textContent = "Pembaruan terakhir: " + new Date().toLocaleTimeString("id-ID") + " • otomatis setiap 30 detik.";
  } catch (error) {
    if (badge) {
      badge.textContent = "Status tidak tersedia";
      badge.style.background = "#7f1d1d";
      badge.style.color = "#fecaca";
    }
    const message = document.getElementById("shMessage");
    if (message) message.textContent = "Gagal memuat Self-Healing: " + error.message;
  } finally {
    shStatusLoading = false;
  }
}

async function toggleSelfHealing() {
  const button = document.getElementById("shToggleBtn");
  const current = button?.dataset.enabled === "true";
  if (!button) return;
  const next = !current;
  const confirmed = window.confirm(next
    ? "Aktifkan pemantauan AI Self-Healing otomatis? Pemeriksaan terjadwal akan mulai berjalan."
    : "Matikan pemantauan AI Self-Healing otomatis?");
  if (!confirmed) return;
  button.disabled = true;
  const message = document.getElementById("shMessage");
  if (message) message.textContent = "Menyimpan pengaturan…";
  try {
    await selfHealingRequest("/admin/api/self-healing/config", {
      method: "POST", body: JSON.stringify({ enabled: next })
    });
    await loadSelfHealingStatus();
    if (message) message.textContent = next
      ? "AI Self-Healing berhasil diaktifkan."
      : "AI Self-Healing berhasil dinonaktifkan.";
  } catch (error) {
    if (message) message.textContent = "Gagal mengubah pengaturan: " + error.message;
  } finally {
    button.disabled = false;
  }
}

async function runSelfHealingScan() {
  const button = document.getElementById("shScanBtn");
  if (!button) return;
  button.disabled = true;
  button.dataset.scanning = "true";
  const oldLabel = "🔍 Jalankan Pemindaian";
  button.textContent = "Memindai…";
  const message = document.getElementById("shMessage");
  if (message) message.textContent = "Health scan sedang berjalan…";
  try {
    await selfHealingRequest("/admin/api/self-healing/scan", { method: "POST", body: "{}" });
    await loadSelfHealingStatus();
    shCooldownUntil = Date.now() + 60000;
    const cooldown = document.getElementById("shCooldown");
    if (cooldown) cooldown.textContent = "Pemindaian manual tersedia dalam 60 detik.";
    if (message) message.textContent = "Pemindaian selesai. Data status telah diperbarui.";
  } catch (error) {
    if (error.retryAfterSeconds > 0) {
      shCooldownUntil = Date.now() + error.retryAfterSeconds * 1000;
      const cooldown = document.getElementById("shCooldown");
      if (cooldown) cooldown.textContent = "Pemindaian manual tersedia dalam " + error.retryAfterSeconds + " detik.";
    }
    if (message) message.textContent = "Pemindaian gagal: " + error.message;
  } finally {
    button.dataset.scanning = "false";
    const remaining = Math.max(0, Math.ceil((shCooldownUntil - Date.now()) / 1000));
    button.disabled = remaining > 0;
    button.textContent = remaining > 0 ? "Tunggu " + remaining + " detik" : oldLabel;
  }
}

</script>
</body>
</html>`;

// --- MODEM WI-FI MONITOR & OPTIMIZER HELPERS ---
const ALLOWED_MODEM_BRANDS = new Set([
  "auto", "zte", "huawei_ont", "huawei_hilink", "fiberhome",
  "mikrotik", "openwrt", "tplink", "tenda", "generic"
]);

async function getModemConfig(env) {
  const def = { brand: "auto", host: "", protocol: "http", port: "", username: "", password: "" };
  try {
    if (!env.DB) return def;
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='modem_wifi_config'").first();
    if (!row?.value) return def;
    const parsed = JSON.parse(row.value);
    return {
      brand: ALLOWED_MODEM_BRANDS.has(parsed.brand) ? parsed.brand : "auto",
      host: String(parsed.host || "").trim(),
      protocol: parsed.protocol === "https" ? "https" : "http",
      port: String(parsed.port || "").replace(/\D/g, "").slice(0, 5),
      username: String(parsed.username || "").trim(),
      password: String(parsed.password || "")
    };
  } catch {
    return def;
  }
}

function maskModemConfig(cfg) {
  return {
    brand: cfg.brand || "auto",
    host: cfg.host || "",
    protocol: cfg.protocol || "http",
    port: cfg.port || "",
    username: cfg.username || "",
    hasPassword: Boolean(cfg.password)
  };
}

async function setModemConfig(env, patch = {}) {
  const prev = await getModemConfig(env);
  let cleanHost = patch.host !== undefined ? String(patch.host || "").trim() : prev.host;
  cleanHost = cleanHost.replace(/^https?:\/\//i, "").split("/")[0].trim();

  let cleanProto = patch.protocol !== undefined ? String(patch.protocol || "http").toLowerCase() : prev.protocol;
  cleanProto = cleanProto === "https" ? "https" : "http";

  const cleanBrandRaw = patch.brand !== undefined ? String(patch.brand || "auto").toLowerCase() : prev.brand;
  const cleanBrand = ALLOWED_MODEM_BRANDS.has(cleanBrandRaw) ? cleanBrandRaw : "auto";

  const cleanPort = patch.port !== undefined
    ? String(patch.port || "").replace(/\D/g, "").slice(0, 5)
    : prev.port;

  const cleanUser = patch.username !== undefined ? String(patch.username || "").trim() : prev.username;
  let cleanPass = prev.password;
  if (patch.clearPassword === true) {
    cleanPass = "";
  } else if (patch.password !== undefined && String(patch.password).length > 0) {
    cleanPass = String(patch.password);
  }

  const next = {
    brand: cleanBrand,
    host: cleanHost,
    protocol: cleanProto,
    port: cleanPort,
    username: cleanUser,
    password: cleanPass
  };

  await env.DB.prepare(`
    INSERT INTO settings(key, value) VALUES('modem_wifi_config', ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `).bind(JSON.stringify(next)).run();

  return next;
}

async function getModemLastSnapshot(env) {
  try {
    if (!env.DB) return null;
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='modem_wifi_last_snapshot'").first();
    if (!row?.value) return null;
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

async function saveModemLastSnapshot(env, snap) {
  try {
    if (!env.DB || !snap) return;
    const trimmed = {
      ...snap,
      modem: snap.modem
        ? {
            ...snap.modem,
            clients: Array.isArray(snap.modem.clients) ? snap.modem.clients.slice(0, 60) : []
          }
        : undefined
    };
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('modem_wifi_last_snapshot', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(JSON.stringify(trimmed)).run();
  } catch {}
}

// ==========================================
// UNIVERSAL CCTV MONITOR & AI SECURITY GUARD (CLOUDFLARE WORKER BACKEND)
// ==========================================
let cctvTableReady = false;
async function ensureCctvTable(env) {
  if (cctvTableReady || !env.DB) return;
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS cctv_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        camera_id TEXT,
        camera_name TEXT,
        event_type TEXT DEFAULT 'motion',
        severity TEXT DEFAULT 'info',
        summary TEXT,
        objects_detected TEXT,
        motion_score REAL DEFAULT 0,
        notified INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now'))
      )
    `).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_cctv_events_created ON cctv_events(created_at DESC)`).run();
    cctvTableReady = true;
  } catch (e) {
    console.warn("ensureCctvTable warning:", e?.message || e);
  }
}

function getDefaultCctvConfig() {
  return {
    cameras: [],
    patrolEnabled: false,
    patrolIntervalSec: 45,
    sensitivity: "medium",
    cooldownSec: 120,
    aiVerify: true,
    notifyMode: "loud",
    notifyObjects: "orang, kendaraan, kurir/paket, pintu/gerbang terbuka, api/asap, aktivitas mencurigakan",
    mutedUntil: 0
  };
}

async function getCctvConfig(env) {
  const def = getDefaultCctvConfig();
  try {
    if (!env.DB) return def;
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='cctv_config'").first();
    if (!row?.value) return def;
    const parsed = JSON.parse(row.value);
    return {
      ...def,
      ...parsed,
      cameras: Array.isArray(parsed.cameras) ? parsed.cameras : [],
      patrolIntervalSec: Math.max(20, Math.min(300, Number(parsed.patrolIntervalSec || 45))),
      cooldownSec: Math.max(30, Math.min(1800, Number(parsed.cooldownSec || 120))),
      sensitivity: ["low", "medium", "high"].includes(parsed.sensitivity) ? parsed.sensitivity : "medium",
      notifyMode: ["normal", "loud", "alarm"].includes(parsed.notifyMode) ? parsed.notifyMode : "loud",
      aiVerify: parsed.aiVerify !== false
    };
  } catch {
    return def;
  }
}

async function saveCctvConfig(env, cfg) {
  const clean = {
    ...getDefaultCctvConfig(),
    ...cfg,
    cameras: Array.isArray(cfg?.cameras) ? cfg.cameras.slice(0, 16) : []
  };
  if (env.DB) {
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('cctv_config', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(JSON.stringify(clean)).run();
  }
  return clean;
}

function sanitizeCctvConfigForClient(cfg) {
  return {
    ...cfg,
    cameras: (cfg.cameras || []).map(c => ({
      id: c.id,
      name: c.name,
      brand: c.brand || "auto",
      host: c.host || "",
      port: c.port || "",
      onvifPort: c.onvifPort || "",
      username: c.username || "",
      hasPassword: Boolean(c.password),
      rtspUrl: c.rtspUrl ? String(c.rtspUrl).replace(/\/\/[^@]+@/, "//***@") : "",
      snapshotUrl: c.snapshotUrl ? String(c.snapshotUrl).replace(/\/\/[^@]+@/, "//***@") : "",
      patrol: c.patrol !== false
    }))
  };
}

async function callGatewayCctv(env, endpointPath, payload = {}, timeoutMs = 24000, method = "POST") {
  const { url, secret } = await getWaGatewayConfig(env);
  if (!url) {
    return {
      ok: false,
      gatewayOffline: true,
      error: "URL Termux Gateway belum diatur. Pastikan gateway di HP Termux sudah aktif & terhubung."
    };
  }
  try {
    const fetchOpts = {
      method,
      headers: {
        "x-gateway-secret": secret,
        ...(method !== "GET" ? { "Content-Type": "application/json" } : {})
      },
      ...(method !== "GET" ? { body: JSON.stringify(payload || {}) } : {}),
      signal: AbortSignal.timeout(timeoutMs)
    };
    const resp = await fetch(`${url.replace(/\/+$/, "")}${endpointPath}`, fetchOpts);
    if (resp.status === 404) {
      return {
        ok: false,
        gatewayOutdated: true,
        error: "Gateway di HP Termux belum memakai versi CCTV terbaru. Klik 'Update Kode Gateway' di menu /whatsapp terlebih dahulu."
      };
    }
    const data = await resp.json().catch(() => null);
    if (!resp.ok && !data) {
      return { ok: false, error: `Gateway CCTV HTTP ${resp.status}` };
    }
    return data || { ok: false, error: "Respon gateway kosong." };
  } catch (e) {
    return {
      ok: false,
      gatewayOffline: true,
      error: e?.name === "TimeoutError" || e?.name === "AbortError"
        ? "Timeout menghubungi Termux CCTV Gateway. Pastikan HP Termux aktif di Wi-Fi yang sama."
        : `Gagal menghubungi Termux CCTV Gateway: ${e?.message || "offline"}`
    };
  }
}

async function syncCctvPatrolToGateway(env) {
  const cfg = await getCctvConfig(env);
  return await callGatewayCctv(env, "/cctv/patrol/sync", {
    patrolEnabled: cfg.patrolEnabled,
    patrolIntervalSec: cfg.patrolIntervalSec,
    sensitivity: cfg.sensitivity,
    cooldownSec: cfg.cooldownSec,
    mutedUntil: cfg.mutedUntil || 0,
    cameras: cfg.cameras || []
  }, 10000, "POST");
}

async function recordCctvEvent(env, ev) {
  try {
    if (!env.DB) return;
    await ensureCctvTable(env);
    await env.DB.prepare(`
      INSERT INTO cctv_events (camera_id, camera_name, event_type, severity, summary, objects_detected, motion_score, notified)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      String(ev.cameraId || ""),
      String(ev.cameraName || "CCTV").slice(0, 80),
      String(ev.eventType || "motion").slice(0, 40),
      String(ev.severity || "info").slice(0, 20),
      String(ev.summary || "").slice(0, 500),
      String(ev.objects || "").slice(0, 200),
      Number(ev.motionScore || 0),
      ev.notified ? 1 : 0
    ).run();
    // Simpan maksimal 150 log terbaru agar DB tetap ramping
    await env.DB.prepare(`
      DELETE FROM cctv_events WHERE id NOT IN (SELECT id FROM cctv_events ORDER BY id DESC LIMIT 150)
    `).run().catch(() => {});
  } catch {}
}

async function getRecentCctvEvents(env, limit = 15) {
  try {
    if (!env.DB) return [];
    await ensureCctvTable(env);
    const { results } = await env.DB.prepare(
      "SELECT * FROM cctv_events ORDER BY id DESC LIMIT ?"
    ).bind(limit).all();
    return results || [];
  } catch {
    return [];
  }
}

async function resolveAdminTelegramChatIds(env) {
  const adminIds = (env.ADMIN_TELEGRAM_IDS || "").split(",").map(x => x.trim()).filter(Boolean);
  try {
    const dbAdmins = await env.DB?.prepare("SELECT value FROM settings WHERE key='admin_telegram_ids'").first();
    if (dbAdmins?.value) {
      for (const id of String(dbAdmins.value).split(",").map(x => x.trim()).filter(Boolean)) {
        if (!adminIds.includes(id)) adminIds.push(id);
      }
    }
  } catch {}
  try {
    const extraAdmins = await env.DB?.prepare("SELECT value FROM settings WHERE key IN ('last_admin_chat_id', 'admin_chat_id')").all();
    for (const row of (extraAdmins?.results || [])) {
      const val = String(row.value || "").trim();
      if (val && !adminIds.includes(val)) adminIds.push(val);
    }
  } catch {}
  if (adminIds.length === 0) {
    try {
      const latestUser = await env.DB?.prepare("SELECT telegram_id FROM users WHERE telegram_id NOT LIKE '%:%' ORDER BY last_seen DESC LIMIT 1").first();
      if (latestUser?.telegram_id) adminIds.push(String(latestUser.telegram_id).trim());
    } catch {}
  }
  return adminIds;
}

async function analyzeCctvFrameWithAi(env, imageBase64, mimeType, cameraName, mode = "inspect", cfg = null) {
  try {
    const media = {
      bytes: base64ToUint8Array(imageBase64),
      mimeType: mimeType || "image/jpeg"
    };
    const watchTargets = cfg?.notifyObjects || "orang, kendaraan, kurir/paket, pintu/gerbang terbuka, api/asap, aktivitas mencurigakan";

    if (mode === "motion") {
      const prompt =
        `Anda adalah AI Security Guard CCTV profesional. Kamera "${cameraName}" baru saja mendeteksi gerakan.\n` +
        `Target pantauan prioritas: ${watchTargets}.\n\n` +
        `Analisis gambar ini dengan teliti lalu kembalikan HANYA JSON valid (tanpa markdown code block):\n` +
        `{\n` +
        `  "is_alert": true/false (false jika hanya false alarm seperti daun tertiup angin, hujan, bayangan/cahaya berubah, atau kosong tanpa objek penting),\n` +
        `  "severity": "critical" | "warning" | "info" | "ignore" (critical = orang tidak dikenal masuk/mencurigakan/api/asap/bahaya; warning = orang/tamu/kurir/kendaraan masuk area; info = hewan/aktivitas ringan; ignore = kosong/false alarm),\n` +
        `  "objects": "daftar objek utama yang terlihat singkat, mis: 1 orang pria, 1 motor",\n` +
        `  "summary": "ringkasan situasi 1-2 kalimat bahasa Indonesia yang jelas & faktual"\n` +
        `}`;
      const raw = await askGemini(env, {
        prompt,
        media,
        systemPrompt: "Anda adalah sistem analisis keamanan CCTV berbasis komputer vision. Jawab hanya dalam format JSON valid tanpa teks tambahan.",
        timezone: "Asia/Jakarta",
        tier: "light"
      });
      const jsonMatch = String(raw || "").match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          is_alert: Boolean(parsed.is_alert) && parsed.severity !== "ignore",
          severity: ["critical", "warning", "info", "ignore"].includes(parsed.severity) ? parsed.severity : "warning",
          objects: String(parsed.objects || "").slice(0, 180),
          summary: String(parsed.summary || "").slice(0, 450)
        };
      }
    }

    const inspectPrompt =
      `Analisis tangkapan layar CCTV "${cameraName}" ini secara singkat, objektif, dan informatif dalam bahasa Indonesia (maksimal 5 baris):\n` +
      `1. Jumlah & ciri orang / kendaraan / objek penting yang terlihat.\n` +
      `2. Kondisi area & pencahayaan (aman / ada aktivitas / mencurigakan).\n` +
      `3. Status keamanan singkat (🟢 Aman / 🟠 Perlu Perhatian / 🔴 Waspada).`;
    const answer = await askGemini(env, {
      prompt: inspectPrompt,
      media,
      systemPrompt: "Anda adalah asisten keamanan CCTV profesional berbahasa Indonesia. Laporkan hanya apa yang benar-benar terlihat di gambar.",
      timezone: "Asia/Jakarta"
    });
    const isCritical = /🔴|waspada|mencurigakan|api|asap|pencuri/i.test(answer);
    const isWarn = /🟠|orang|tamu|kurir|kendaraan|perhatian/i.test(answer);
    return {
      is_alert: true,
      severity: isCritical ? "critical" : (isWarn ? "warning" : "info"),
      objects: "",
      summary: String(answer || "").trim().slice(0, 650)
    };
  } catch (err) {
    console.warn("analyzeCctvFrameWithAi fallback:", err?.message || err);
    return {
      is_alert: true,
      severity: "warning",
      objects: "Gerakan terdeteksi",
      summary: `Gerakan terdeteksi di kamera ${cameraName} (analisis AI sementara dilewati: ${err?.message || "sibuk"}).`
    };
  }
}

async function processCctvMotionEvent(env, payload) {
  try {
    if (!payload?.imageBase64) return null;
    const cfg = await getCctvConfig(env);
    if (!cfg.patrolEnabled) return null;
    if (cfg.mutedUntil && Date.now() < cfg.mutedUntil) return null;

    const camId = String(payload.cameraId || "cam");
    const camName = String(payload.cameraName || payload.host || "Kamera CCTV");
    const diffScore = Number(payload.diffScore || 0);

    let verdict = {
      is_alert: true,
      severity: "warning",
      objects: "Gerakan Terdeteksi",
      summary: `Terdeteksi perubahan gambar (skor gerak ${diffScore}%) pada kamera ${camName}.`
    };

    if (cfg.aiVerify) {
      verdict = await analyzeCctvFrameWithAi(env, payload.imageBase64, payload.mimeType || "image/jpeg", camName, "motion", cfg);
    }

    await recordCctvEvent(env, {
      cameraId: camId,
      cameraName: camName,
      eventType: "motion_patrol",
      severity: verdict.severity,
      summary: verdict.summary,
      objects: verdict.objects,
      motionScore: diffScore,
      notified: verdict.is_alert ? 1 : 0
    });

    if (!verdict.is_alert || verdict.severity === "ignore") {
      return { ok: true, filtered: true };
    }

    const badge = verdict.severity === "critical"
      ? "🚨 *ALARM KRITIS CCTV!*"
      : (verdict.severity === "warning" ? "🟠 *DETEKSI GERAKAN CCTV*" : "🔵 *INFO AKTIVITAS CCTV*");
    const timeWib = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const caption =
      `${badge}\n` +
      `📹 *Kamera:* ${escapeRadarMd(camName)} • 🕒 ${timeWib} WIB\n` +
      `📊 *Skor Gerak:* ${diffScore}%${verdict.objects ? ` • 👁️ *Objek:* ${escapeRadarMd(verdict.objects)}` : ""}\n\n` +
      `🧠 *Analisis AI:*\n${escapeRadarMd(verdict.summary)}`;

    const adminIds = await resolveAdminTelegramChatIds(env);
    const imgBytes = base64ToUint8Array(payload.imageBase64);
    const replyMarkup = {
      inline_keyboard: [
        [
          { text: "📸 Cek Foto Lagi", callback_data: `cctv_snap_${camId}` },
          { text: "🎬 Rekam Klip 8d", callback_data: `cctv_clip_${camId}` }
        ],
        [
          { text: "🔕 Jeda Alarm 30m", callback_data: "cctv_mute_30" },
          { text: "📹 Menu CCTV", callback_data: "menu_admin_cctv" }
        ]
      ]
    };

    for (const aId of adminIds) {
      try {
        const sent = await sendPhoto(env, aId, { bytes: imgBytes, filename: `${camId}_alert.jpg` }, caption, {
          parse_mode: "Markdown",
          disable_notification: false,
          reply_markup: replyMarkup
        });
        if (verdict.severity === "critical" && (cfg.notifyMode === "loud" || cfg.notifyMode === "alarm") && sent?.message_id) {
          await telegram(env, "pinChatMessage", { chat_id: aId, message_id: sent.message_id, disable_notification: false }).catch(() => {});
        }
      } catch (e) {
        console.warn("Failed sending CCTV alert photo to admin:", aId, e?.message);
      }
    }

    if (verdict.severity === "critical" && cfg.notifyMode === "alarm") {
      try {
        await new Promise(r => setTimeout(r, 1800));
        await broadcastToAdmins(env,
          `🚨 *ALARM KEAMANAN CCTV (${escapeRadarMd(camName)})!*\nSegera periksa foto CCTV di atas: ${escapeRadarMd(verdict.summary)}`,
          { parse_mode: "Markdown", disable_notification: false }
        );
      } catch {}
    }

    return { ok: true, notified: true, severity: verdict.severity };
  } catch (err) {
    console.error("processCctvMotionEvent error:", err);
    return null;
  }
}

async function callGatewayModem(env, endpointPath, payload, timeoutMs = 24000) {
  const { url, secret } = await getWaGatewayConfig(env);
  if (!url) {
    return {
      ok: false,
      gatewayOffline: true,
      error: "URL Termux/WhatsApp Gateway belum diatur. Pastikan gateway di HP Termux sudah aktif & terhubung."
    };
  }
  try {
    const resp = await fetch(`${url}${endpointPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-gateway-secret": secret
      },
      body: JSON.stringify(payload || {}),
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (resp.status === 404) {
      return {
        ok: false,
        gatewayOutdated: true,
        error: "Gateway di HP Termux belum memakai versi terbaru (modul Modem belum terpasang). Perbarui gateway terlebih dahulu."
      };
    }

    const rawText = await resp.text();
    if (
      [502, 503, 522, 524, 530].includes(resp.status) ||
      /error code:\s*(1016|1033|530|502)/i.test(rawText)
    ) {
      return {
        ok: false,
        gatewayOffline: true,
        error:
          `Jembatan *Termux (Cloudflare Tunnel)* di HP sedang terputus / URL tunnel kedaluwarsa (\`HTTP ${resp.status}\`).\n\n` +
          `🔧 *Cara menyambungkan ulang:*\n` +
          `Buka *Termux* di HP lalu jalankan:\n` +
          `\`bash ~/wa-gateway/start.sh\`\n\n` +
          `💡 _Ingin scan perangkat Wi-Fi tanpa Termux? Ketik_ \`/laptop wifi\` _(langsung dari Laptop Windows 10)._`
      };
    }
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        error: `Respon gateway tidak valid (HTTP ${resp.status}): ${rawText.slice(0, 140)}`
      };
    }
    return parsed;
  } catch (err) {
    const msg = err?.name === "TimeoutError" || err?.name === "AbortError"
      ? "Waktu tunggu gateway habis (HP Termux tidak merespons atau modem lokal sedang lambat)."
      : `Tidak dapat menghubungi HP Termux Gateway: ${err.message}`;
    return { ok: false, gatewayOffline: true, error: msg };
  }
}

function formatModemTelegramReport(data, isSnapshot = false) {
  const m = data?.modem || {};
  const net = data?.network || {};
  const checkedStr = data?.checkedAt
    ? new Date(data.checkedAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })
    : "-";

  const lines = [];
  lines.push(isSnapshot ? "📋 *STATUS MODEM WI-FI (SNAPSHOT TERAKHIR)*" : "📡 *MONITOR MODEM WI-FI (LIVE)*");
  if (isSnapshot) {
    lines.push("_HP Termux sedang di luar Wi-Fi modem. Menampilkan rekaman pemantauan terakhir._");
  }
  lines.push("");
  lines.push(`• Perangkat: *${m.model || data?.activeBrand || "Modem Wi-Fi"}*`);
  lines.push(`• Alamat: \`${data?.baseUrl || data?.host || "-"}\``);
  lines.push(`• Login Modem: ${data?.loginOk ? "✅ Berhasil" : "👁️ Mode Pantau Jaringan"}`);
  lines.push(`• Skor Koneksi: *${data?.healthScore ?? "-"}/100*`);
  if (m.uptime) lines.push(`• Uptime: ${m.uptime}`);
  if (typeof m.cpuPct === "number" || typeof m.memPct === "number") {
    lines.push(`• CPU / RAM: ${m.cpuPct ?? "-"}% / ${m.memPct ?? "-"}%`);
  }
  if (m.optical && (m.optical.rxPowerDbm !== null && m.optical.rxPowerDbm !== undefined)) {
    lines.push(`• Optik GPON: RX *${m.optical.rxPowerDbm} dBm*${m.optical.txPowerDbm != null ? ` | TX ${m.optical.txPowerDbm} dBm` : ""}${m.optical.tempC != null ? ` | ${m.optical.tempC}°C` : ""}`);
  } else if (m.cellularSignal?.rsrp) {
    lines.push(`• Sinyal 4G: RSRP *${m.cellularSignal.rsrp}*${m.cellularSignal.sinr ? ` | SINR ${m.cellularSignal.sinr}` : ""}`);
  }
  if (net.lanPing?.ok) {
    lines.push(`• Ping Wi-Fi → Modem: *${net.lanPing.avgMs} ms* (jitter ${net.lanPing.jitterMs} ms)`);
  }
  if (net.internetPing?.ok) {
    lines.push(`• Ping Internet: *${net.internetPing.avgMs} ms* (loss ${net.internetPing.lossPct}%)`);
  }
  if (typeof net.downloadMbps === "number") {
    lines.push(`• Estimasi Speed: *${net.downloadMbps} Mbps*`);
  }
  if (net.fastestDns) {
    lines.push(`• DNS Tercepat: \`${net.fastestDns}\``);
  }
  if (Array.isArray(m.clients) && m.clients.length > 0) {
    lines.push(`• Perangkat Aktif: *${m.clients.length}* perangkat`);
  }
  lines.push(`• Diperiksa: ${checkedStr} WIB`);

  const recs = Array.isArray(data?.recommendations) ? data.recommendations.slice(0, 4) : [];
  if (recs.length > 0) {
    lines.push("");
    lines.push("💡 *Analisis & Rekomendasi:*");
    for (const r of recs) lines.push(`- ${r}`);
  }
  lines.push("");
  lines.push("Ketik `/modem reboot` untuk restart modem jarak jauh saat HP terhubung Wi-Fi.");
  return lines.join("\n");
}

async function adminApi(request, env, pathname, url) {
  if (!(await adminAuthorized(request, env, url))) {
    return json({ error: "Sandi administrator tidak valid atau sesi telah berakhir." }, 401);
  }

  // --- API WHATSAPP GATEWAY ---
  if (pathname === "/admin/api/whatsapp" && request.method === "GET") {
    const config = await getWaGatewayConfig(env);
    const replyMode = await getWaReplyMode(env);
    const keywords = await getWaKeywords(env);
    const aiDisclaimer = await getWaAiDisclaimer(env);
    const docAllowedNumbers = await getWaDocAllowedNumbers(env);
    const connectedPhone = await getWaConnectedPhone(env);
    let gatewayStatus = null;
    if (config.url) {
      gatewayStatus = await getWaGatewayStatus(env);
    }
    return json({
      url: config.url,
      hasSecret: Boolean(config.secret),
      replyMode,
      keywords,
      aiDisclaimer,
      docAllowedNumbers,
      connectedPhone,
      gatewayStatus
    });
  }

  if (pathname === "/admin/api/whatsapp" && request.method === "POST") {
    const body = await request.json();
    const urlVal = body.url !== undefined ? String(body.url).trim() : undefined;
    const secretVal = body.secret !== undefined ? String(body.secret).trim() : undefined;
    if (urlVal !== undefined || secretVal !== undefined) {
      await setWaGatewayConfig(env, urlVal, secretVal);
    }
    if (body.replyMode !== undefined) {
      await setWaReplyMode(env, body.replyMode);
    }
    if (body.keywords !== undefined && Array.isArray(body.keywords)) {
      await setWaKeywords(env, body.keywords);
    }
    if (body.aiDisclaimer !== undefined) {
      await setWaAiDisclaimer(env, String(body.aiDisclaimer));
    }
    if (body.docAllowedNumbers !== undefined && Array.isArray(body.docAllowedNumbers)) {
      await setWaDocAllowedNumbers(env, body.docAllowedNumbers);
    }
    const updated = await getWaGatewayConfig(env);
    const replyMode = await getWaReplyMode(env);
    const keywords = await getWaKeywords(env);
    const aiDisclaimer = await getWaAiDisclaimer(env);
    const docAllowedNumbers = await getWaDocAllowedNumbers(env);
    const connectedPhone = await getWaConnectedPhone(env);
    return json({
      ok: true,
      url: updated.url,
      hasSecret: Boolean(updated.secret),
      replyMode,
      keywords,
      aiDisclaimer,
      docAllowedNumbers,
      connectedPhone
    });
  }

  // --- API MONITOR & OPTIMASI MODEM WI-FI (UNIVERSAL SEMUA MEREK) ---
  if (pathname === "/admin/api/modem" && request.method === "GET") {
    const cfg = await getModemConfig(env);
    const waConfig = await getWaGatewayConfig(env);
    const lastSnapshot = await getModemLastSnapshot(env);
    return json({
      ok: true,
      config: maskModemConfig(cfg),
      gatewayConfigured: Boolean(waConfig.url),
      lastSnapshot
    });
  }

  if (pathname === "/admin/api/modem" && request.method === "POST") {
    const body = await request.json();
    const saved = await setModemConfig(env, body);
    let probe = null;
    if (body.testProbe) {
      probe = await callGatewayModem(env, "/modem/probe", saved, 20000);
    }
    return json({
      ok: true,
      config: maskModemConfig(saved),
      probe
    });
  }

  if (pathname === "/admin/api/modem" && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM settings WHERE key IN ('modem_wifi_config', 'modem_wifi_last_snapshot')").run();
    return json({ ok: true });
  }

  if (pathname === "/admin/api/modem/probe" && request.method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {}
    const saved = await getModemConfig(env);
    const payload = body.autoDetect
      ? {
          host: "",
          brand: "auto",
          protocol: body.protocol || "http",
          port: body.port || ""
        }
      : {
          brand: body.brand || saved.brand,
          host: body.host || saved.host,
          protocol: body.protocol || saved.protocol,
          port: body.port !== undefined ? body.port : saved.port,
          username: body.username !== undefined ? body.username : saved.username,
          password: body.password ? body.password : saved.password
        };
    const result = await callGatewayModem(env, "/modem/probe", payload, 18000);
    return json(result);
  }

  if (pathname === "/admin/api/modem/status" && request.method === "POST") {
    const saved = await getModemConfig(env);
    const lastSnapshot = await getModemLastSnapshot(env);
    const result = await callGatewayModem(env, "/modem/status", saved, 25000);
    if (result?.ok) {
      await saveModemLastSnapshot(env, result);
      return json(result);
    }
    return json({
      ok: false,
      awayFromWifi: Boolean(result?.awayFromWifi),
      gatewayOffline: Boolean(result?.gatewayOffline),
      gatewayOutdated: Boolean(result?.gatewayOutdated),
      error: result?.error || "Modem tidak dapat dijangkau saat ini.",
      lastSnapshot
    });
  }

  if (pathname === "/admin/api/modem/action" && request.method === "POST") {
    const body = await request.json();
    const action = String(body.action || "").toLowerCase();
    if (!["reboot", "set_channel", "dns_benchmark"].includes(action)) {
      return json({ ok: false, error: `Aksi '${action}' tidak didukung.` }, 400);
    }
    const saved = await getModemConfig(env);
    if (!saved.host && action !== "dns_benchmark") {
      return json({ ok: false, error: "Simpan IP & kredensial login modem terlebih dahulu." }, 400);
    }
    const result = await callGatewayModem(env, "/modem/action", {
      ...saved,
      action,
      band: body.band || "2.4g",
      channel: body.channel || "Auto"
    }, 22000);
    return json(result);
  }

  // --- API AI RADAR & FILTER CERDAS WHATSAPP ---
  if (pathname === "/admin/api/radar" && request.method === "GET") {
    await ensureWaRadarTable(env);
    const config = await getWaRadarConfig(env);
    let alerts = [];
    let todayCount = 0;
    try {
      const rows = await env.DB.prepare(`
        SELECT id, session_id, source_type, chat_jid, chat_name, sender_name, sender_phone,
               urgency, category, summary, original_text, suggested_reply, reason, replied, created_at
        FROM wa_radar_alerts
        ORDER BY id DESC
        LIMIT 25
      `).all();
      alerts = rows?.results || [];
      const stat = await env.DB.prepare(`
        SELECT COUNT(*) AS c FROM wa_radar_alerts WHERE created_at >= datetime('now', '-24 hours')
      `).first();
      todayCount = Number(stat?.c || 0);
    } catch {}
    return json({ ok: true, config, alerts, todayCount });
  }

  if (pathname === "/admin/api/radar" && request.method === "POST") {
    const body = await request.json();
    const saved = await setWaRadarConfig(env, body);
    return json({ ok: true, config: saved });
  }

  if (pathname === "/admin/api/radar/reply" && request.method === "POST") {
    const body = await request.json();
    const alertId = parseInt(body.alertId, 10);
    const replyText = String(body.text || "").trim();
    if (!alertId || !replyText) {
      return json({ ok: false, error: "ID pesan dan isi balasan wajib diisi." }, 400);
    }
    await ensureWaRadarTable(env);
    const alert = await env.DB.prepare("SELECT * FROM wa_radar_alerts WHERE id=?").bind(alertId).first();
    if (!alert) {
      return json({ ok: false, error: "Data pesan asal tidak ditemukan." }, 404);
    }
    if (alert.source_type === "channel") {
      return json({ ok: false, error: "Saluran WhatsApp bersifat satu arah dan tidak dapat dibalas." }, 400);
    }
    const sendRes = await sendWaDirectReply(env, alert.session_id, alert.chat_jid, replyText);
    if (sendRes.ok) {
      await env.DB.prepare("UPDATE wa_radar_alerts SET replied=1 WHERE id=?").bind(alertId).run();
    }
    return json(sendRes);
  }

  if (pathname === "/admin/api/radar/digest" && request.method === "POST") {
    const result = await generateWaRadarDigest(env);
    return json(result);
  }

  if (pathname === "/admin/api/radar/test-notify" && request.method === "POST") {
    const delivery = await sendRadarTestNotification(env);
    return json({ ok: true, sentCount: delivery?.sentCount || 0, targets: delivery?.targets?.length || 0 });
  }

  // --- API PANTAU CCTV UNIVERSAL & AI SECURITY GUARD ---
  if (pathname === "/admin/api/cctv" && request.method === "GET") {
    const cfg = await getCctvConfig(env);
    const [events, gatewayInfo] = await Promise.all([
      getRecentCctvEvents(env, 20),
      callGatewayCctv(env, "/cctv/info", null, 5500, "GET").catch(() => null)
    ]);
    return json({ ok: true, config: sanitizeCctvConfigForClient(cfg), events, gatewayInfo });
  }

  if (pathname === "/admin/api/cctv/camera" && request.method === "POST") {
    const body = await request.json();
    const name = String(body.name || "").trim().slice(0, 50);
    const host = String(body.host || "").trim().replace(/^https?:\/\//i, "").replace(/^rtsps?:\/\//i, "").split("/")[0].split(":")[0];
    const rtspUrl = String(body.rtspUrl || "").trim();
    const snapshotUrl = String(body.snapshotUrl || "").trim();
    if (!name || (!host && !rtspUrl && !snapshotUrl)) {
      return json({ ok: false, error: "Nama kamera dan IP Lokal atau URL RTSP/Snapshot wajib diisi." }, 400);
    }
    const cfg = await getCctvConfig(env);
    const existingIdx = body.id ? cfg.cameras.findIndex(c => c.id === body.id) : -1;
    const prev = existingIdx >= 0 ? cfg.cameras[existingIdx] : null;
    const camObj = {
      id: prev ? prev.id : `c_${Date.now().toString(36).slice(-5)}`,
      name,
      brand: CCTV_BRAND_LABELS[body.brand] ? body.brand : "auto",
      host,
      port: String(body.port || "").trim(),
      onvifPort: String(body.onvifPort || prev?.onvifPort || "").trim(),
      username: String(body.username || "").trim(),
      password: (body.password !== undefined && String(body.password).length > 0) ? String(body.password) : (prev?.password || ""),
      rtspUrl: rtspUrl && !rtspUrl.includes("//***@") ? rtspUrl : (prev?.rtspUrl || ""),
      snapshotUrl: snapshotUrl && !snapshotUrl.includes("//***@") ? snapshotUrl : (prev?.snapshotUrl || ""),
      patrol: body.patrol !== false
    };
    if (existingIdx >= 0) cfg.cameras[existingIdx] = camObj;
    else cfg.cameras.push(camObj);
    await saveCctvConfig(env, cfg);
    const sync = await syncCctvPatrolToGateway(env).catch(() => null);
    return json({ ok: true, camera: sanitizeCctvConfigForClient({ cameras: [camObj] }).cameras[0], synced: Boolean(sync?.ok) });
  }

  if (pathname === "/admin/api/cctv/camera" && request.method === "DELETE") {
    const camId = url.searchParams.get("id") || "";
    const cfg = await getCctvConfig(env);
    cfg.cameras = cfg.cameras.filter(c => c.id !== camId);
    await saveCctvConfig(env, cfg);
    await syncCctvPatrolToGateway(env).catch(() => null);
    return json({ ok: true });
  }

  if (pathname === "/admin/api/cctv/settings" && request.method === "POST") {
    const body = await request.json();
    const cur = await getCctvConfig(env);
    const updated = await saveCctvConfig(env, {
      ...cur,
      patrolEnabled: Boolean(body.patrolEnabled),
      sensitivity: ["low", "medium", "high"].includes(body.sensitivity) ? body.sensitivity : cur.sensitivity,
      patrolIntervalSec: Math.max(20, Math.min(300, Number(body.patrolIntervalSec || cur.patrolIntervalSec))),
      cooldownSec: Math.max(30, Math.min(1800, Number(body.cooldownSec || cur.cooldownSec))),
      aiVerify: body.aiVerify !== false,
      notifyMode: ["normal", "loud", "alarm"].includes(body.notifyMode) ? body.notifyMode : cur.notifyMode,
      mutedUntil: body.patrolEnabled ? 0 : cur.mutedUntil
    });
    const sync = await syncCctvPatrolToGateway(env).catch(() => null);
    return json({ ok: true, config: sanitizeCctvConfigForClient(updated), synced: Boolean(sync?.ok) });
  }

  if (pathname === "/admin/api/cctv/scan" && request.method === "POST") {
    const scanRes = await callGatewayCctv(env, "/cctv/scan", {}, 24000, "POST");
    return json(scanRes);
  }

  if (pathname === "/admin/api/cctv/snapshot" && request.method === "POST") {
    const body = await request.json();
    const cfg = await getCctvConfig(env);
    const cam = cfg.cameras.find(c => c.id === body.cameraId);
    if (!cam) return json({ ok: false, error: "Kamera tidak ditemukan." }, 404);
    const snap = await callGatewayCctv(env, "/cctv/snapshot", { camera: cam }, 24000, "POST");
    if (!snap?.ok || !snap.imageBase64) return json(snap || { ok: false, error: "Gagal mengambil foto." });
    let aiAnalysis = null;
    if (body.withAi) {
      aiAnalysis = await analyzeCctvFrameWithAi(env, snap.imageBase64, snap.mimeType || "image/jpeg", cam.name, "inspect", cfg);
      await recordCctvEvent(env, {
        cameraId: cam.id,
        cameraName: cam.name,
        eventType: "web_ai_inspect",
        severity: aiAnalysis?.severity || "info",
        summary: aiAnalysis?.summary || "Pemeriksaan snapshot web",
        objects: aiAnalysis?.objects || "",
        motionScore: 0,
        notified: 0
      });
    }
    return json({ ...snap, cameraName: cam.name, aiAnalysis });
  }

  if (pathname === "/admin/api/cctv/clip" && request.method === "POST") {
    const body = await request.json();
    const cfg = await getCctvConfig(env);
    const cam = cfg.cameras.find(c => c.id === body.cameraId);
    if (!cam) return json({ ok: false, error: "Kamera tidak ditemukan." }, 404);
    const clip = await callGatewayCctv(env, "/cctv/clip", { camera: cam, durationSec: Number(body.durationSec || 8) }, 38000, "POST");
    return json({ ...clip, cameraName: cam.name });
  }

  if (pathname === "/admin/api/cctv/ptz" && request.method === "POST") {
    const body = await request.json();
    const cfg = await getCctvConfig(env);
    const cam = cfg.cameras.find(c => c.id === body.cameraId);
    if (!cam) return json({ ok: false, error: "Kamera tidak ditemukan." }, 404);
    const ptzRes = await callGatewayCctv(env, "/cctv/ptz", { camera: cam, direction: body.direction || "stop" }, 14000, "POST");
    return json(ptzRes);
  }

  if (pathname === "/admin/api/cctv/install-ffmpeg" && request.method === "POST") {
    const res = await callGatewayCctv(env, "/cctv/install-ffmpeg", {}, 12000, "POST");
    return json(res);
  }

  // --- API GITHUB TOKEN ---
  if (pathname === "/admin/api/ghtoken" && request.method === "GET") {
    const token = await getActiveGitHubToken(env);
    const isCustom = await hasCustomGitHubToken(env);
    return json({
      token: maskGitHubToken(token),
      hasToken: Boolean(token),
      isCustom,
      repo: "sakahayang-code/multimedia-ai-bot"
    });
  }

  if (pathname === "/admin/api/ghtoken" && request.method === "POST") {
    const body = await request.json();
    const token = String(body.token || "").trim();
    if (!token) return json({ ok: false, error: "Token tidak boleh kosong." }, 400);

    const test = await validateGitHubToken(token, "sakahayang-code/multimedia-ai-bot");
    if (!test.ok) {
      return json({ ok: false, error: "Token GitHub tidak valid: " + test.error }, 400);
    }

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('github_token', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(token).run();

    return json({ ok: true, repo: test.repo });
  }

  if (pathname === "/admin/api/ghtoken/reset" && request.method === "POST") {
    await env.DB.prepare("DELETE FROM settings WHERE key='github_token'").run();
    return json({ ok: true });
  }

  // --- API ARSIP DOKUMEN ADMIN ---
  if (pathname === "/admin/api/archives" && request.method === "GET") {
    const data = await getAdminArchives(env, 100, 0);
    return json(data);
  }

  if (pathname === "/admin/api/archives/upload" && request.method === "POST") {
    try {
      const formData = await request.formData();
      const file = formData.get("file");
      const notes = String(formData.get("notes") || "").trim();

      if (!file || typeof file === "string") {
        return json({ ok: false, error: "File tidak ditemukan atau format tidak valid." }, 400);
      }

      const arrayBuffer = await file.arrayBuffer();
      const rawFileName = file.name || ("dokumen_" + Date.now());
      const rawMime = file.type || "application/octet-stream";
      const normalized = normalizeFileMeta({
        fileName: rawFileName,
        mimeType: rawMime,
        bytes: arrayBuffer,
        caption: notes
      });

      const fileName = normalized.fileName;
      const mimeType = normalized.mimeType;
      const fileSize = arrayBuffer.byteLength;

      let fileData = null;
      let telegramFileId = null;

      if (fileSize <= 2 * 1024 * 1024) {
        fileData = new Uint8Array(arrayBuffer);
      }

      if (env.ADMIN_TELEGRAM_IDS) {
        try {
          const firstAdmin = env.ADMIN_TELEGRAM_IDS.split(",")[0].trim();
          if (firstAdmin) {
            const form = new FormData();
            form.append("chat_id", firstAdmin);
            form.append("caption", "📁 [Arsip Web Dashboard]\n• Nama: " + fileName + "\n• Ukuran: " + formatBytes(fileSize) + "\n• Catatan: " + (notes || "-"));
            const fileBlob = new Blob([arrayBuffer], { type: mimeType });
            form.append("document", fileBlob, fileName);
            const tgRes = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendDocument", {
              method: "POST",
              body: form,
              signal: AbortSignal.timeout(20000)
            });
            const tgData = await tgRes.json().catch(() => ({}));
            if (tgData?.ok && tgData?.result?.document?.file_id) {
              telegramFileId = tgData.result.document.file_id;
            }
          }
        } catch (tgErr) {
          console.warn("Gagal meneruskan file ke Telegram:", tgErr);
        }
      }

      // Unggah berkas ke repositori GitHub bot
      let githubUrl = null;
      try {
        const ghRes = await uploadFileToGitHub(env, {
          fileName,
          bytes: arrayBuffer,
          notes
        });
        if (ghRes.ok) {
          githubUrl = ghRes.htmlUrl;
        }
      } catch (ghErr) {
        console.warn("Gagal unggah ke GitHub dari Web Dashboard:", ghErr);
      }

      if (fileSize > 2 * 1024 * 1024 && !telegramFileId && !githubUrl) {
        return json({
          ok: false,
          error: "File lebih besar dari 2 MB dan gagal disinkronkan ke Telegram maupun GitHub. Konfigurasi token GitHub di panel atas."
        }, 400);
      }

      const arcId = "arc_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
      await saveAdminArchive(env, {
        id: arcId,
        fileName,
        fileSize,
        mimeType,
        fileId: telegramFileId,
        fileData,
        githubUrl,
        notes,
        uploadedBy: "Web Dashboard (Admin)"
      });

      return json({
        ok: true,
        archive: {
          id: arcId,
          file_name: fileName,
          file_size: fileSize,
          mime_type: mimeType,
          github_url: githubUrl,
          notes,
          created_at: new Date().toISOString()
        }
      });
    } catch (e) {
      console.error("Archive upload error:", e);
      return json({ ok: false, error: e.message || "Gagal mengunggah arsip dokumen." }, 500);
    }
  }

  if (pathname === "/admin/api/archives/download" && request.method === "GET") {
    const id = url?.searchParams?.get("id");
    if (!id) return json({ error: "Parameter ID diperlukan." }, 400);
    const arc = await getAdminArchiveById(env, id);
    if (!arc) return json({ error: "Arsip tidak ditemukan." }, 404);

    let fileName = arc.file_name;
    let mimeType = arc.mime_type || "application/octet-stream";
    if (!getFileExtension(fileName)) {
      const norm = normalizeFileMeta({ fileName, mimeType });
      fileName = norm.fileName;
      mimeType = norm.mimeType;
    }

    if (arc.file_data) {
      const norm = normalizeFileMeta({ fileName, mimeType, bytes: arc.file_data });
      fileName = norm.fileName;
      mimeType = norm.mimeType;
      return new Response(arc.file_data, {
        headers: {
          "Content-Type": mimeType,
          "Content-Disposition": buildContentDisposition(fileName),
          "Cache-Control": "private, max-age=3600"
        }
      });
    }

    if (arc.file_id) {
      try {
        const file = await getTelegramFile(env, arc.file_id);
        const norm = normalizeFileMeta({
          fileName,
          mimeType,
          bytes: file.bytes,
          telegramFilePath: file.path
        });
        fileName = norm.fileName;
        mimeType = norm.mimeType;
        return new Response(file.bytes, {
          headers: {
            "Content-Type": mimeType,
            "Content-Disposition": buildContentDisposition(fileName),
            "Cache-Control": "private, max-age=3600"
          }
        });
      } catch (e) {
        console.warn("Gagal mengunduh file dari Telegram:", e);
      }
    }

    if (arc.github_url) {
      try {
        const token = await getActiveGitHubToken(env);
        const safeName = arc.file_name.replace(/[/\\:*?"<>|\0]/g, "_").trim();
        const path = `archives/${encodeURIComponent(safeName)}`;
        let rawRes = await fetch(`https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/${path}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: AbortSignal.timeout(15000)
        });
        if (!rawRes.ok) {
          const legacyPath = `archives/${encodeURIComponent(arc.file_name.replace(/[^a-zA-Z0-9._-]/g, "_"))}`;
          rawRes = await fetch(`https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/${legacyPath}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            signal: AbortSignal.timeout(15000)
          });
        }
        if (rawRes.ok) {
          const ghBytes = await rawRes.arrayBuffer();
          const norm = normalizeFileMeta({ fileName, mimeType, bytes: ghBytes });
          return new Response(ghBytes, {
            headers: {
              "Content-Type": norm.mimeType,
              "Content-Disposition": buildContentDisposition(norm.fileName),
              "Cache-Control": "private, max-age=3600"
            }
          });
        }
      } catch (ghErr) {
        console.warn("Gagal fetch raw dari GitHub:", ghErr);
      }
      return Response.redirect(arc.github_url, 302);
    }

    return json({ error: "Konten file tidak tersedia." }, 404);
  }

  if (pathname === "/admin/api/archives/delete" && request.method === "POST") {
    const body = await request.json();
    const id = String(body.id || "").trim();
    if (!id) return json({ error: "Parameter ID diperlukan." }, 400);
    const ok = await deleteAdminArchive(env, id);
    return json({ ok });
  }

  // --- API BERKAS REPOSITORI GITHUB ---
  if (pathname === "/admin/api/repo/files" && request.method === "GET") {
    const q = url?.searchParams?.get("q") || "";
    const files = await searchGitHubRepoFiles(env, q);
    return json({ ok: true, files });
  }

  if (pathname === "/admin/api/repo/download" && request.method === "GET") {
    const filePath = url?.searchParams?.get("path");
    if (!filePath) return json({ error: "Parameter path diperlukan." }, 400);
    const ghRes = await getGitHubFile(env, filePath);
    if (!ghRes.ok || !ghRes.bytes) {
      return json({ error: ghRes.error || "Berkas tidak ditemukan di repositori GitHub." }, 404);
    }
    const norm = normalizeFileMeta({
      fileName: ghRes.name,
      bytes: ghRes.bytes
    });
    return new Response(ghRes.bytes, {
      headers: {
        "Content-Type": norm.mimeType,
        "Content-Disposition": buildContentDisposition(norm.fileName),
        "Cache-Control": "private, max-age=3600"
      }
    });
  }
  if (pathname === "/admin/api/stats" && request.method === "GET") {
    const users = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
    const messages = await env.DB.prepare("SELECT COALESCE(SUM(message_count),0) AS n FROM usage_daily WHERE usage_date=?").bind(today()).first();
    const active = await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_daily WHERE usage_date=? AND message_count>0").bind(today()).first();
    return json({ users: users.n, messages: messages.n, active: active.n });
  }
  if (pathname === "/admin/api/users" && request.method === "GET") {
    const globalLimit = await getDailyLimit(env);
    const { results } = await env.DB.prepare("SELECT telegram_id, username, first_name, is_blocked, last_seen FROM users ORDER BY last_seen DESC LIMIT 100").all();
    const userList = results || [];

    const customLimits = await env.DB.prepare("SELECT key, value FROM settings WHERE key LIKE 'user_limit_%'").all();
    const limitMap = new Map();
    (customLimits?.results || []).forEach(r => {
      const uId = r.key.replace("user_limit_", "");
      limitMap.set(uId, r.value);
    });

    const todayUsage = await env.DB.prepare("SELECT telegram_id, message_count FROM usage_daily WHERE usage_date=?").bind(today()).all();
    const usageMap = new Map();
    (todayUsage?.results || []).forEach(r => {
      usageMap.set(r.telegram_id, r.message_count);
    });

    const enriched = userList.map(u => ({
      telegram_id: u.telegram_id,
      username: u.username,
      first_name: u.first_name,
      is_blocked: u.is_blocked,
      last_seen: u.last_seen,
      customLimit: limitMap.get(u.telegram_id) || null,
      todayUsage: usageMap.get(u.telegram_id) || 0,
      globalLimit
    }));

    return json({ users: enriched, globalLimit });
  }

  if (pathname === "/admin/api/users/quota" && request.method === "POST") {
    const body = await request.json();
    const telegramId = String(body.telegram_id || "").trim();
    if (!telegramId) return json({ ok: false, error: "ID Telegram diperlukan." }, 400);
    const limit = body.limit;
    const res = await setUserCustomLimit(env, telegramId, limit);
    return json(res);
  }

  if (pathname === "/admin/api/users/reset-usage" && request.method === "POST") {
    const body = await request.json();
    const telegramId = String(body.telegram_id || "").trim();
    if (!telegramId) return json({ ok: false, error: "ID Telegram diperlukan." }, 400);
    const targetTz = await getUserTimezone(env, telegramId);
    await env.DB.prepare("DELETE FROM usage_daily WHERE telegram_id=? AND usage_date=?").bind(telegramId, today(targetTz)).run();
    return json({ ok: true, telegram_id: telegramId });
  }

  if (pathname === "/admin/api/users/delete" && request.method === "POST") {
    const body = await request.json();
    const telegramId = String(body.telegram_id || "").trim();
    if (!telegramId) return json({ ok: false, error: "ID Telegram diperlukan." }, 400);
    if (isAdmin(env, telegramId) || (await isUserAdmin(env, telegramId))) {
      return json({ ok: false, error: "Akun Administrator tidak dapat dihapus demi keamanan." }, 403);
    }
    const res = await deleteUserRecord(env, telegramId);
    return json(res);
  }
  if (pathname === "/admin/api/websites" && request.method === "GET") {
    const data = await getWebsites(env);
    return json(data);
  }
  if (pathname === "/admin/api/websites" && request.method === "POST") {
    const body = await request.json();
    let main = String(body.main || "").trim();
    let catalog = String(body.catalog || "").trim();
    if (main && !/^https?:\/\//i.test(main)) main = "https://" + main;
    if (catalog && !/^https?:\/\//i.test(catalog)) catalog = "https://" + catalog;

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('website_main', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(main).run();

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('website_catalog', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(catalog).run();

    const current = await getWebsites(env);
    return json({ ok: true, main, catalog, others: current.others });
  }
  if (pathname === "/admin/api/websites/add" && request.method === "POST") {
    const body = await request.json();
    const name = String(body.name || "").trim();
    const url = String(body.url || "").trim();
    if (!name || !url) return json({ ok: false, error: "Nama dan URL website wajib diisi." }, 400);
    const result = await addOtherWebsite(env, name, url);
    return json(result);
  }
  if (pathname === "/admin/api/websites/delete" && request.method === "POST") {
    const body = await request.json();
    const id = String(body.id || "").trim();
    if (!id) return json({ ok: false, error: "ID website wajib diisi." }, 400);
    const result = await deleteOtherWebsite(env, id);
    return json(result);
  }
  if (pathname === "/admin/api/quota" && request.method === "GET") {
    const limit = await getDailyLimit(env);
    const isCustom = await hasCustomDailyLimit(env);
    return json({ limit, isCustom, defaultLimit: Number(env.DAILY_FREE_LIMIT || 30) });
  }
  if (pathname === "/admin/api/quota" && request.method === "POST") {
    const body = await request.json();
    if (body.reset) {
      await env.DB.prepare("DELETE FROM settings WHERE key='daily_limit'").run();
      const defaultLimit = Math.max(1, Number(env.DAILY_FREE_LIMIT || 30));
      return json({ ok: true, reset: true, limit: defaultLimit, isCustom: false });
    }
    const num = parseInt(body.limit, 10);
    if (isNaN(num) || num < 1 || num > 100000) return json({ ok: false, error: "Angka kuota tidak valid (1 - 100000)." }, 400);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('daily_limit', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(String(num)).run();
    return json({ ok: true, limit: num, isCustom: true });
  }
  if (pathname === "/admin/api/quota-packages" && request.method === "GET") {
    const packages = await getQuotaPackages(env);
    return json(packages);
  }
  if (pathname === "/admin/api/quota-packages" && request.method === "POST") {
    const body = await request.json();
    const quota = parseInt(body.quota, 10);
    const price = parseInt(body.price, 10);
    const name = String(body.name || "").trim();
    const emoji = String(body.emoji || "💎").trim();
    if (!name || isNaN(quota) || isNaN(price) || quota <= 0 || price < 0) {
      return json({ ok: false, error: "Data paket tidak lengkap atau tidak valid." }, 400);
    }
    const packages = await getQuotaPackages(env);
    const id = String(body.id || quota);
    const existingIdx = packages.findIndex(p => String(p.id) === id);
    const updatedPkg = { id, name, quota, price, emoji };
    if (existingIdx >= 0) {
      packages[existingIdx] = updatedPkg;
    } else {
      packages.push(updatedPkg);
      packages.sort((a, b) => a.quota - b.quota);
    }
    await saveQuotaPackages(env, packages);
    return json({ ok: true, packages });
  }
  if (pathname === "/admin/api/quota-packages/delete" && request.method === "POST") {
    const body = await request.json();
    const id = String(body.id || "").trim();
    if (!id) return json({ ok: false, error: "ID paket wajib diisi." }, 400);
    const packages = await getQuotaPackages(env);
    const filtered = packages.filter(p => String(p.id) !== id);
    if (filtered.length === 0) {
      return json({ ok: false, error: "Minimal harus ada 1 paket kuota." }, 400);
    }
    await saveQuotaPackages(env, filtered);
    return json({ ok: true, packages: filtered });
  }
  if (pathname === "/admin/api/quota-packages/reset" && request.method === "POST") {
    await resetQuotaPackages(env);
    return json({ ok: true, packages: DEFAULT_QUOTA_PACKAGES });
  }
  if (pathname === "/admin/api/dana" && request.method === "GET") {
    const danaConfig = await getDanaConfig(env);
    return json(danaConfig);
  }
  if (pathname === "/admin/api/dana" && request.method === "POST") {
    const body = await request.json();
    await setDanaConfig(env, body.number, body.name, body.enabled);
    const updated = await getDanaConfig(env);
    return json({ ok: true, dana: updated });
  }
  if (pathname === "/admin/api/key" && request.method === "GET") {
    const currentKey = await getActiveGeminiKey(env);
    const isCustom = await hasCustomGeminiKey(env);
    return json({ key: maskKey(currentKey), isCustom, model: env.GEMINI_MODEL || "gemini-4-hydrogen" });
  }
  if (pathname === "/admin/api/key" && request.method === "POST") {
    const body = await request.json();
    const newKey = String(body.key || "").trim();
    if (!newKey) {
      await env.DB.prepare("DELETE FROM settings WHERE key='gemini_api_key'").run();
      const defaultKey = env.GEMINI_API_KEY || "";
      return json({ ok: true, reset: true, key: maskKey(defaultKey), isCustom: false });
    }
    const test = await validateGeminiKey(newKey);
    if (!test.ok) return json({ ok: false, error: test.error }, 400);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('gemini_api_key', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(newKey).run();
    return json({ ok: true, key: maskKey(newKey), isCustom: true });
  }
  if (pathname === "/admin/api/password" && request.method === "GET") {
    const isCustom = await hasCustomAdminPassword(env);
    return json({ ok: true, isCustom, hasSecret: Boolean(env.ADMIN_PASSWORD) });
  }
  if (pathname === "/admin/api/password" && request.method === "POST") {
    const body = await request.json();
    if (body.reset) {
      await env.DB.prepare("DELETE FROM settings WHERE key='admin_password'").run();
      return json({ ok: true, reset: true, isCustom: false });
    }
    const newPass = String(body.password || "").trim();
    if (!newPass || newPass.length < 12) {
      return json({ ok: false, error: "Sandi minimal 4 karakter." }, 400);
    }
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES('admin_password', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(newPass).run();
    return json({ ok: true, isCustom: true });
  }
  if (pathname === "/admin/api/broadcast" && request.method === "POST") {
    const body = await request.json();
    const message = String(body.text || "").trim();
    if (!message || message.length > 3500) return json({ error: "Pesan kosong atau terlalu panjang." }, 400);
    const { results } = await env.DB.prepare("SELECT telegram_id FROM users WHERE is_blocked=0").all();
    let sent = 0, failed = 0;
    for (const u of results) {
      try { await sendText(env, u.telegram_id, message); sent++; }
      catch { failed++; }
    }
    return json({ sent, failed });
  }

  // --- API PABRIK BOT AI (MULTI-BOT) ---
  if (pathname === "/admin/api/bots" && request.method === "GET") {
    const bots = await getManagedBots(env);
    return json(bots);
  }
  if (pathname === "/admin/api/bots" && request.method === "POST") {
    const body = await request.json();
    try {
      const result = await registerManagedBot(env, body, url.origin);
      return json({ ok: true, ...result });
    } catch (e) {
      return json({ ok: false, error: e.message }, 400);
    }
  }
  if (pathname === "/admin/api/bots/toggle" && request.method === "POST") {
    const body = await request.json();
    const id = String(body.id || "").trim();
    if (!id) return json({ ok: false, error: "ID bot wajib diisi." }, 400);
    const res = await toggleManagedBot(env, id, Boolean(body.isActive));
    return json(res);
  }
  if (pathname === "/admin/api/bots/relink" && request.method === "POST") {
    const body = await request.json();
    const id = String(body.id || "").trim();
    if (!id) return json({ ok: false, error: "ID bot wajib diisi." }, 400);
    try {
      const res = await relinkManagedBotWebhook(env, id, url.origin);
      return json(res);
    } catch (e) {
      return json({ ok: false, error: e.message }, 400);
    }
  }
  if (pathname === "/admin/api/bots/delete" && request.method === "POST") {
    const body = await request.json();
    const id = String(body.id || "").trim();
    if (!id) return json({ ok: false, error: "ID bot wajib diisi." }, 400);
    try {
      await deleteManagedBot(env, id);
      return json({ ok: true });
    } catch (e) {
      return json({ ok: false, error: e.message }, 400);
    }
  }

  return json({ error: "Not found" }, 404);
}

// Perbaikan otomatis sekali jalan untuk transaksi Kuota AI yang sempat salah proses
async function autoFixPendingQuotaTransactions(env) {
  if (!env.DB) return;
  try {
    const flag = await env.DB.prepare("SELECT value FROM settings WHERE key='fix_quota_trans_v2'").first();
    if (flag?.value === "done") return;

    // Transaksi Muhdir yang membeli 500 Kuota AI (Paket Sultan)
    const muhdirId = "8648907467";
    const invoiceNum = "INV-TG-377445-WSEF";

    // 1. Pastikan transaksi di DB berstatus SUCCESS dan bertipe QUOTA
    await env.DB.prepare(`
      UPDATE transactions
      SET transaction_type = 'QUOTA', status = 'SUCCESS', updated_at = datetime('now')
      WHERE invoice_number = ?
    `).bind(invoiceNum).run().catch(() => {});

    // 2. Berikan kuota 500 ke akun Muhdir
    await env.DB.prepare(`
      INSERT INTO settings (key, value)
      VALUES (?, '500')
      ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(settings.value AS INTEGER) + 500 AS TEXT)
    `).bind(`user_extra_quota_${muhdirId}`).run();

    // 3. Kirim notifikasi konfirmasi resmi dan permohonan maaf ke Telegram Muhdir
    const clarifyMsg =
      `🎉 *PEMBERITAHUAN RESMI & AKTIVASI KUOTA AI GEMINI* 💎\n\n` +
      `Halo Kak *Muhdir*! Kami memohon maaf yang sebesar-besarnya atas ketidaknyamanan sebelumnya terkait kekeliruan sistem yang sempat mengirimkan informasi template Canva.\n\n` +
      `Sistem kami telah berhasil diperbaiki dan *500 Kuota Pesan AI Gemini (Paket Sultan)* Anda kini telah resmi aktif 100% di akun Telegram Anda!\n\n` +
      `• *No. Invoice:* \`${invoiceNum}\`\n` +
      `• *Paket:* 👑 Paket Sultan (500 Pesan AI)\n` +
      `• *Total Pembayaran:* Rp 60.000 (✅ Lunas)\n` +
      `• *Status Kuota:* ✅ *+500 Pesan AI Aktif*\n` +
      `• *Masa Berlaku:* Permanen / Tanpa batas kedaluwarsa\n\n` +
      `_Kuota tambahan ini otomatis digunakan setiap kali kuota harian gratis Anda habis. Ketik /kuota kapan saja untuk mengecek status dan sisa kuota Anda._\n\n` +
      `Terima kasih banyak atas kesabaran dan kepercayaannya menggunakan *Multimediatama AI Bot*! 🙏`;

    try {
      await sendText(env, muhdirId, clarifyMsg);
    } catch (msgErr) {
      console.warn("Gagal kirim klarifikasi ke Muhdir:", msgErr);
    }

    // 4. Tandai bahwa migrasi telah selesai
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('fix_quota_trans_v2', 'done') ON CONFLICT(key) DO UPDATE SET value='done'").run();
    console.log("autoFixPendingQuotaTransactions berhasil diproses untuk Muhdir (8648907467)");
  } catch (err) {
    console.warn("autoFixPendingQuotaTransactions error:", err);
  }
}

// Daftarkan menu perintah bawaan Telegram secara permanen
async function registerTelegramBotCommands(env) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  try {
    const flag = await env.DB?.prepare("SELECT value FROM settings WHERE key='tg_commands_registered_v4'").first();
    if (flag?.value === "done") return;

    await telegram(env, "setMyCommands", {
      commands: [
        { command: "menu", description: "🏠 Buka Menu Utama Bot" },
        { command: "karyawan", description: "👥 Pilih Karyawan AI" },
        { command: "website", description: "🌐 Website Resmi & Katalog" },
        { command: "beli", description: "💎 Beli Kuota Pesan AI" },
        { command: "kuota", description: "📊 Cek Sisa Kuota Pesan" },
        { command: "reset", description: "🔄 Reset Riwayat Chat" },
        { command: "help", description: "📖 Panduan Penggunaan" }
      ]
    }).catch(() => {});

    await telegram(env, "setChatMenuButton", {
      menu_button: { type: "commands" }
    }).catch(() => {});

    await env.DB?.prepare("INSERT INTO settings (key, value) VALUES ('tg_commands_registered_v4', 'done') ON CONFLICT(key) DO UPDATE SET value='done'").run().catch(() => {});
    console.log("registerTelegramBotCommands berhasil didaftarkan");
  } catch (err) {
    console.warn("registerTelegramBotCommands error:", err);
  }
}

export default {
  async fetch(request, env, ctx) {
    try {
      await autoFixPendingQuotaTransactions(env);
      await registerTelegramBotCommands(env);
    } catch {}
    const url = new URL(request.url);
    // --- UPDATE URL CLOUDFLARE QUICK TUNNEL WHATSAPP GATEWAY ---
    if (url.pathname === "/api/wa-gateway/tunnel-update") {
      if (request.method !== "POST") {
        return json({ ok: false, error: "Method not allowed" }, 405);
      }
      const expectedSecret = String(env.WA_TUNNEL_UPDATE_SECRET || "");
      const incomingSecret = String(request.headers.get("x-wa-tunnel-secret") || "");
      if (!expectedSecret) {
        return json({ ok: false, error: "Endpoint belum dikonfigurasi" }, 503);
      }
      // Perbandingan tetap memeriksa seluruh karakter untuk mengurangi kebocoran timing.
      let diff = expectedSecret.length ^ incomingSecret.length;
      const maxLength = Math.max(expectedSecret.length, incomingSecret.length);
      for (let i = 0; i < maxLength; i++) {
        diff |= (expectedSecret.charCodeAt(i) || 0) ^ (incomingSecret.charCodeAt(i) || 0);
      }
      if (diff !== 0) return json({ ok: false, error: "Unauthorized" }, 401);
      if (!env.DB) return json({ ok: false, error: "D1 binding tidak tersedia" }, 503);
      const contentLength = Number(request.headers.get("content-length") || 0);
      if (contentLength > 2048) return json({ ok: false, error: "Payload terlalu besar" }, 413);
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ ok: false, error: "JSON tidak valid" }, 400);
      }
      const tunnelUrl = String(body?.url || "").trim();
      let parsed;
      try {
        parsed = new URL(tunnelUrl);
      } catch {
        return json({ ok: false, error: "URL Tunnel tidak valid" }, 400);
      }
      if (
        parsed.protocol !== "https:" ||
        !parsed.hostname.endsWith(".trycloudflare.com") ||
        parsed.hostname === "trycloudflare.com" ||
        parsed.username ||
        parsed.password ||
        parsed.port ||
        parsed.pathname !== "/" ||
        parsed.search ||
        parsed.hash
      ) {
        return json({ ok: false, error: "Hanya URL HTTPS Cloudflare Quick Tunnel yang diizinkan" }, 400);
      }
      try {
        await env.DB.prepare(
          "INSERT INTO settings (key, value) VALUES ('wa_gateway_url', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
        ).bind(parsed.origin).run();
        return json({ ok: true, updated: "wa_gateway_url", url: parsed.origin });
      } catch (error) {
        console.error("Gagal memperbarui URL WhatsApp Tunnel:", error);
        return json({ ok: false, error: "Gagal menyimpan URL Tunnel ke D1" }, 500);
      }
    }
    if (url.pathname === "/health") return json({ ok: true, app: env.APP_NAME || "Multimediatama Ai Bot" });
    if (url.pathname === "/assets/banner.jpg") {
      return Response.redirect("https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/assets/banner.jpg", 302);
    }
    // --- ROUTE WIDGET ASISTEN WEBSITE (LIVE CHAT) ---
    if (request.method === "OPTIONS" && (url.pathname.startsWith("/api/widget/") || url.pathname === "/chat-widget.js")) {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    if (url.pathname === "/chat-widget.js" && request.method === "GET") {
      return new Response(generateWidgetJs(url.origin), {
        headers: {
          "content-type": "application/javascript; charset=utf-8",
          "access-control-allow-origin": "*",
          "cache-control": "public, max-age=3600"
        }
      });
    }
    if (url.pathname === "/api/widget/chat") {
      return handleWidgetChat(request, env);
    }
    if (url.pathname === "/api/widget/config") {
      return handleWidgetConfig(request, env, url);
    }
    if (url.pathname === "/widget/demo") {
      const botId = url.searchParams.get("botId") || "main";
      return new Response(renderWidgetDemoPage(env, botId, url.origin), {
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    }
    if ((url.pathname === "/admin" || url.pathname === "/admin/") && request.method === "GET") {
      return new Response(ADMIN_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store, no-cache, must-revalidate, max-age=0" } });
    }
    if (url.pathname.startsWith("/admin/api/")) return adminApi(request, env, url.pathname, url);
    if (url.pathname === "/webhook" && request.method === "POST") {
      const secret = request.headers.get("x-telegram-bot-api-secret-token");
      if (!env.TELEGRAM_WEBHOOK_SECRET || secret !== env.TELEGRAM_WEBHOOK_SECRET) return new Response("Forbidden", { status: 403 });
      let update = null;
      try {
        update = await request.json();
      } catch {
        return json({ ok: false, error: "Invalid JSON" }, 200);
      }
      try {
        if (update?.message) await handleMessage(env, update.message);
        if (update?.callback_query) await handleCallbackQuery(env, update.callback_query);
        return json({ ok: true });
      } catch (e) {
        console.error("Webhook error", e);
        if (update?.callback_query?.id) {
          await answerCallback(env, update.callback_query.id, "Terjadi kendala sementara, silakan coba lagi.", false).catch(() => {});
        } else if (update?.message?.chat?.id) {
          await sendText(env, update.message.chat.id, "⚠️ Terjadi kendala sementara saat memproses permintaan Anda. Silakan coba lagi beberapa saat.").catch(() => {});
        }
        return json({ ok: false }, 200);
      }
    }
    // Webhook untuk Bot Anak (Child Bots yang diproduksi oleh Pabrik Bot)
    if (url.pathname.startsWith("/webhook/bot/") && request.method === "POST") {
      const botId = url.pathname.replace("/webhook/bot/", "").trim();
      const childBot = await getManagedBotById(env, botId);
      if (!childBot || !childBot.is_active) {
        return new Response("Bot inactive or not found", { status: 404 });
      }
      const secret = request.headers.get("x-telegram-bot-api-secret-token");
      if (childBot.webhook_secret && secret !== childBot.webhook_secret) {
        return new Response("Forbidden", { status: 403 });
      }
      let update = null;
      try {
        update = await request.json();
      } catch {
        return json({ ok: false, error: "Invalid JSON" }, 200);
      }
      const childEnv = createChildBotEnv(env, childBot);
      try {
        if (update?.message) await handleMessage(childEnv, update.message);
        if (update?.callback_query) await handleCallbackQuery(childEnv, update.callback_query);
        return json({ ok: true });
      } catch (e) {
        console.error(`Child bot webhook error (${botId}):`, e);
        if (update?.callback_query?.id) {
          await answerCallback(childEnv, update.callback_query.id, "Terjadi kendala sementara, silakan coba lagi.", false).catch(() => {});
        } else if (update?.message?.chat?.id) {
          await sendText(childEnv, update.message.chat.id, "⚠️ Terjadi kendala sementara saat memproses pesan. Silakan coba lagi.").catch(() => {});
        }
        return json({ ok: false }, 200);
      }
    }
    if (url.pathname === "/whatsapp/webhook" && request.method === "POST") {
      const waConfig = await getWaGatewayConfig(env);
      const incomingSecret = request.headers.get("x-gateway-secret") || "";
      if (waConfig.secret && incomingSecret !== waConfig.secret) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }
      try {
        const payload = await request.json();
        const res = await handleWhatsAppWebhook(env, payload, url.origin, ctx);
        if (res instanceof Response) return res;
        return json(res || { ok: true });
      } catch (e) {
        console.error("WhatsApp webhook error:", e);
        return json({ ok: false, error: e.message }, 500);
      }
    }
    if (url.pathname === "/api/laptop/poll" && request.method === "POST") {
      try {
        return await handleLaptopPoll(request, env, (txt, extra) => broadcastToAdmins(env, txt, extra));
      } catch (e) {
        console.error("Laptop poll error:", e);
        return json({ ok: false, error: e.message }, 500);
      }
    }
    if (url.pathname === "/api/laptop/ack" && request.method === "POST") {
      try {
        return await handleLaptopAck(request, env);
      } catch (e) {
        console.error("Laptop ack error:", e);
        return json({ ok: false, error: e.message }, 500);
      }
    }
    if (url.pathname === "/laptop/install.ps1" && request.method === "GET") {
      const token = url.searchParams.get("token") || request.headers.get("x-laptop-token") || "";
      if (!(await verifyLaptopToken(env, token))) {
        return new Response("Access Denied: Token tidak valid.", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
        });
      }
      return new Response(renderWindowsInstallPs1(url.origin, token), {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
      });
    }
    if (url.pathname === "/laptop/agent.ps1" && request.method === "GET") {
      const token = url.searchParams.get("token") || request.headers.get("x-laptop-token") || "";
      if (!(await verifyLaptopToken(env, token))) {
        return new Response("Access Denied: Token tidak valid.", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
        });
      }
      return new Response(renderWindowsAgentPs1(), {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
      });
    }
    if (url.pathname === "/laptop/shield.ps1" && request.method === "GET") {
      const token = url.searchParams.get("token") || request.headers.get("x-laptop-token") || "";
      if (!(await verifyLaptopToken(env, token))) {
        return new Response("Access Denied: Token tidak valid.", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
        });
      }
      return new Response(renderWindowsShieldPs1(), {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
      });
    }
    if (url.pathname === "/laptop/task_runner.ps1" && request.method === "GET") {
      const token = url.searchParams.get("token") || request.headers.get("x-laptop-token") || "";
      if (!(await verifyLaptopToken(env, token))) {
        return new Response("Access Denied: Token tidak valid.", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
        });
      }
      return new Response(renderWindowsTaskRunnerPs1(), {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
      });
    }
    if (url.pathname === "/api/laptop/file-upload" && request.method === "POST") {
      return await handleLaptopFileUploadRoute(request, env);
    }
    if (url.pathname === "/api/laptop/file-download" && request.method === "GET") {
      return await handleLaptopFileDownloadRoute(request, env);
    }
    if (url.pathname.startsWith("/f/") && request.method === "GET") {
      const formPageResp = await handlePublicFormPageRoute(request, env, url.pathname, url.origin);
      if (formPageResp) return formPageResp;
    }
    if (url.pathname.startsWith("/api/forms/") && url.pathname.includes("/portal/")) {
      const portalApiResp = await handleWebFormPortalApiRoute(request, env, url.pathname, url);
      if (portalApiResp) return portalApiResp;
    }
    if (url.pathname.startsWith("/api/forms/") && url.pathname.includes("/files/") && request.method === "GET") {
      const formFileResp = await handleWebFormFileDownloadRoute(request, env, url.pathname, url);
      if (formFileResp) return formFileResp;
    }
    if (url.pathname.startsWith("/api/forms/") && request.method === "POST") {
      const formSubmitResp = await handlePublicFormSubmitRoute(request, env, ctx, url.pathname, {
        notifyAdminFn: (txt, extra) => broadcastToAdmins(env, txt, extra),
        sendWaFn: (toPhone, txt) => sendWaText(env, toPhone, txt),
        workerOrigin: url.origin
      });
      if (formSubmitResp) return formSubmitResp;
    }
    if (url.pathname.startsWith("/portal/") || url.pathname.startsWith("/api/portal/")) {
      const portalResp = await handleClientPortalRoute(request, env, url);
      if (portalResp) return portalResp;
    }
    if (url.pathname.startsWith("/cs/") && request.method === "GET") {
      const csPageResp = await handleCsSaasPageRoute(request, env, url.pathname, url.origin);
      if (csPageResp) return csPageResp;
    }
    if (url.pathname.startsWith("/api/cs/")) {
      const csApiResp = await handleCsSaasApiRoute(request, env, url.pathname, {
        notifyAdminFn: (txt, extra) => broadcastToAdmins(env, txt, extra),
        sendWaFn: (toPhone, txt) => sendWaText(env, toPhone, txt)
      });
      if (csApiResp) return csApiResp;
    }
    if (url.pathname === "/api/web-order" || url.pathname === "/api/order/create") {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key"
          }
        });
      }
      if (request.method === "POST") {
        try {
          const body = await request.json();
          const ticketCode = (body.ticket_code || body.invoice_number || `INQ-${Date.now().toString().slice(-6)}`).trim();
          const customerName = (body.customer_name || body.name || "Pelanggan").trim();
          const rawPhone = (body.customer_phone || body.phone || "").trim();
          const fromPhone = normalizePhoneNumber(rawPhone);
          const email = (body.customer_email || body.email || "").trim();
          const company = (body.company || "").trim();
          const appName = (body.app_name || body.product_name || "Software").trim();

          if (!fromPhone) {
            return new Response(JSON.stringify({ ok: false, error: "Nomor WhatsApp pelanggan (phone) wajib diisi." }), {
              status: 400,
              headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
            });
          }

          await ensureDigitalProductsTable(env);
          const liveApps = await syncWebsiteCatalogPrices(env).catch(() => []);
          const matchedProd = await findMatchingDigitalProduct(env, appName);
          const appTitle = matchedProd ? matchedProd.product_name : appName;

          let orderAmount = Number(body.amount) > 0 ? Number(body.amount) : 0;
          if (!orderAmount && liveApps.length > 0) {
            const q = appName.toLowerCase();
            const foundLive = liveApps.find(a => {
              const t = (a.title || "").toLowerCase();
              const s = (a.slug || "").toLowerCase();
              return t.includes(q) || q.includes(t) ||
                (q.includes("persuratan") && (t.includes("persuratan") || s.includes("persuratan"))) ||
                (q.includes("service") && (t.includes("service") || s.includes("service"))) ||
                (q.includes("laundry") && (t.includes("laundry") || s.includes("laundry")));
            });
            if (foundLive && Number(foundLive.price) > 0) {
              orderAmount = Number(foundLive.price);
            }
          }
          if (!orderAmount && matchedProd && Number(matchedProd.price) > 0) {
            orderAmount = Number(matchedProd.price);
          }
          if (!orderAmount) orderAmount = 400000;
          const formattedAmount = `Rp ${Number(orderAmount).toLocaleString("id-ID")}`;
          const waUserId = "wa:" + fromPhone;
          const danaConfig = await getDanaConfig(env);

          let existing = await env.DB.prepare("SELECT * FROM transactions WHERE invoice_number = ?").bind(ticketCode).first();
          let paymentUrl = existing?.payment_url || "";

          if (!existing) {
            try {
              const dokuResult = await createDokuPaymentInvoice(env, {
                invoiceNumber: ticketCode,
                amount: orderAmount,
                customerName,
                customerPhone: fromPhone,
                customerEmail: email,
                description: `Pesanan Website: ${appTitle}`,
                callbackUrl: `${url.origin}/payment/success?inv=${encodeURIComponent(ticketCode)}`
              }, url.origin);
              paymentUrl = dokuResult?.paymentUrl || "";
            } catch (dErr) {
              console.warn("Gagal createDokuPaymentInvoice untuk API web order:", dErr);
            }

            await env.DB.prepare(`
              INSERT INTO transactions (id, invoice_number, user_id, platform, customer_name, customer_phone, amount, status, transaction_type, items_json, payment_url)
              VALUES (?, ?, ?, 'whatsapp', ?, ?, ?, 'PENDING', 'PRODUCT', ?, ?)
            `).bind(
              crypto.randomUUID(),
              ticketCode,
              waUserId,
              customerName,
              fromPhone,
              orderAmount,
              JSON.stringify({
                ticketCode,
                appName: appTitle,
                productCode: matchedProd?.product_code || appName,
                company,
                email,
                orderTitle: appTitle,
                amount: orderAmount,
                source: "api_web_order"
              }),
              paymentUrl
            ).run();

            await broadcastToAdmins(env,
              `🌐 *PESANAN BARU VIA WEB API (APPS.MULTIMEDIATAMA.COM)!* 🛍️\n\n` +
              `• *No. Tiket / Invoice:* \`${ticketCode}\`\n` +
              `• *Pelanggan:* *${customerName}* (\`+${fromPhone}\`)\n` +
              (company ? `• *Perusahaan:* ${company}\n` : "") +
              `• *Aplikasi:* *${appTitle}*\n` +
              `• *Total Tagihan:* *${formattedAmount}*\n` +
              `• *Status:* ⏳ Menunggu Pembayaran Transfer\n\n` +
              `Data transaksi telah disimpan dan menunggu verifikasi bukti transfer.`
            );
          }

          let waSent = false;
          if (body.send_whatsapp !== false) {
            const waMsg =
              `👋 *Halo Kak ${customerName}!* Terima kasih telah mengajukan pesanan di website *MultiApps Solutions* (apps.multimediatama.com).\n\n` +
              `📋 *Rincian Pesanan:* \n` +
              `• *No. Tiket / Invoice:* \`${ticketCode}\`\n` +
              `• *Aplikasi:* *${appTitle}*\n` +
              (company ? `• *Perusahaan / Instansi:* ${company}\n` : "") +
              `• *Total Tagihan:* *${formattedAmount}*\n` +
              `• *Status:* ⏳ *MENUNGGU PEMBAYARAN*\n\n` +
              `━━━━━━━━━━━━━━━━━━\n` +
              `💳 *METODE PEMBAYARAN TRANSFER DANA (VERIFIKASI AI INSTAN)*\n` +
              `Kirim pembayaran Anda ke akun DANA resmi:\n` +
              `• *Nomor DANA:* \`${danaConfig.number}\`\n` +
              `• *Atas Nama:* *${danaConfig.name}*\n` +
              `• *Nominal Transfer:* *${formattedAmount}*\n\n` +
              `━━━━━━━━━━━━━━━━━━\n` +
              `📸 *VERIFIKASI OTOMATIS & PENGIRIMAN SOURCE CODE:*\n` +
              `Setelah transfer, cukup *balas chat ini dengan foto/screenshot bukti transfer* Anda.\n\n` +
              `⚡ *Sistem AI kami akan langsung memverifikasi pembayaran Anda dan secara otomatis mengirimkan berkas fisik source code lengkap (.ZIP) ke chat WhatsApp ini!* 🙏`;

            waSent = await sendWaText(env, fromPhone, waMsg);
          }

          return new Response(JSON.stringify({
            ok: true,
            invoice_number: ticketCode,
            status: existing ? existing.status : "PENDING",
            amount: orderAmount,
            product_name: appTitle,
            payment_url: paymentUrl,
            whatsapp_notified: waSent,
            dana: {
              number: danaConfig.number,
              name: danaConfig.name
            }
          }), {
            headers: {
              "Content-Type": "application/json",
              "Access-Control-Allow-Origin": "*"
            }
          });
        } catch (err) {
          console.error("api/web-order error:", err);
          return new Response(JSON.stringify({ ok: false, error: err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
          });
        }
      }
      return json({ ok: false, error: "Method not allowed" }, 405);
    }
    if ((url.pathname === "/payment/doku/notify" || url.pathname === "/payment/multimediatama/notify") && request.method === "POST") {
      try {
        const body = await request.json();
        const invoiceNumber = body.order?.invoice_number;
        const status = (body.transaction?.status || body.order?.status || "").toUpperCase();
        const method = body.payment?.payment_method_type || "Multimediatama QRIS";

        if (!invoiceNumber) {
          return json({ ok: false, error: "Missing invoice_number" }, 400);
        }

        if (status === "SUCCESS") {
          await fulfillTransaction(env, invoiceNumber, method);
        }

        return json({ ok: true, status: "OK" });
      } catch (e) {
        console.error("Multimediatama webhook error:", e);
        return json({ ok: false, error: e.message }, 500);
      }
    }

    if (url.pathname === "/payment/checkout" && request.method === "GET") {
      const inv = url.searchParams.get("inv");
      if (!inv) return new Response("Invoice tidak ditemukan", { status: 404 });
      const trans = await env.DB.prepare("SELECT * FROM transactions WHERE invoice_number = ?").bind(inv).first();
      if (!trans) return new Response("Transaksi tidak ditemukan", { status: 404 });
      const dokuConfig = await getDokuConfig(env);
      return new Response(renderCheckoutHtml(trans, dokuConfig, url.origin), {
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    }

    if (url.pathname === "/payment/checkout/simulate" && request.method === "POST") {
      try {
        const body = await request.json();
        const inv = body.invoice_number;
        if (!inv) return json({ ok: false, error: "Invoice is required" }, 400);
        const res = await fulfillTransaction(env, inv, "Multimediatama QRIS (Simulation)");
        return json(res);
      } catch (e) {
        return json({ ok: false, error: e.message }, 500);
      }
    }

    if (url.pathname === "/payment/success" && request.method === "GET") {
      const inv = url.searchParams.get("inv") || "";
      const trans = inv ? await env.DB.prepare("SELECT * FROM transactions WHERE invoice_number = ?").bind(inv).first() : null;
      let matchedProduct = null;
      if (trans && trans.transaction_type !== "QUOTA" && trans.transaction_type !== "INVOICE") {
        let orderSearchTitle = "";
        if (trans.items_json) {
          try {
            const itemObj = JSON.parse(trans.items_json);
            orderSearchTitle = itemObj.orderTitle || itemObj.title || itemObj.description || itemObj.package || "";
          } catch {}
        }
        if (!orderSearchTitle && trans.description) orderSearchTitle = trans.description;
        matchedProduct = await findMatchingDigitalProduct(env, orderSearchTitle);
      }
      return new Response(renderSuccessHtml(trans, matchedProduct), {
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    }

    if (url.pathname.startsWith("/api/products/file/") && request.method === "GET") {
      const code = decodeURIComponent(url.pathname.replace(/^\/api\/products\/file\//, "").split("/")[0] || "").trim();
      if (!code) return json({ error: "Kode produk tidak valid." }, 400);

      await ensureDigitalProductsTable(env);
      const product = await env.DB.prepare(`
        SELECT * FROM digital_products
        WHERE LOWER(product_code) = LOWER(?) OR LOWER(product_name) = LOWER(?)
        LIMIT 1
      `).bind(code, code).first();

      if (!product) return json({ error: "Produk tidak ditemukan." }, 404);

      let fileName = product.file_name || `${product.product_code}.zip`;
      let mimeType = product.mime_type || "application/octet-stream";

      // 1. Jika ada file_id dari Telegram (Stream langsung via CDN Telegram - nol CPU, nol RAM, anti error 1102)
      if (product.file_id) {
        try {
          const tgFileMeta = await telegram(env, "getFile", { file_id: product.file_id });
          if (tgFileMeta?.file_path) {
            const tgUrl = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${tgFileMeta.file_path}`;
            const upstream = await fetch(tgUrl);
            if (upstream.ok && upstream.body) {
              const headers = new Headers();
              headers.set("Content-Type", mimeType);
              headers.set("Content-Disposition", buildContentDisposition(fileName));
              if (upstream.headers.has("Content-Length")) {
                headers.set("Content-Length", upstream.headers.get("Content-Length"));
              } else if (tgFileMeta.file_size || product.file_size) {
                headers.set("Content-Length", String(tgFileMeta.file_size || product.file_size));
              }
              headers.set("Cache-Control", "public, max-age=86400");
              return new Response(upstream.body, { headers });
            }
          }
        } catch (e) {
          console.warn("Gagal streaming file Telegram untuk produk:", e);
        }
      }

      // 2. Jika ada data BLOB di database D1 (Konversi aman ke Uint8Array agar V8 tidak crash 1102)
      if (product.file_data) {
        try {
          let u8 = null;
          if (product.file_data instanceof ArrayBuffer) {
            u8 = new Uint8Array(product.file_data);
          } else if (ArrayBuffer.isView(product.file_data)) {
            u8 = new Uint8Array(product.file_data.buffer, product.file_data.byteOffset, product.file_data.byteLength);
          } else if (Array.isArray(product.file_data)) {
            u8 = new Uint8Array(product.file_data);
          } else if (typeof product.file_data === "string") {
            const binStr = atob(product.file_data);
            u8 = new Uint8Array(binStr.length);
            for (let i = 0; i < binStr.length; i++) u8[i] = binStr.charCodeAt(i);
          }

          if (u8 && u8.byteLength > 0) {
            const headers = new Headers();
            headers.set("Content-Type", mimeType);
            headers.set("Content-Disposition", buildContentDisposition(fileName));
            headers.set("Content-Length", String(u8.byteLength));
            headers.set("Cache-Control", "public, max-age=86400");
            return new Response(u8, { headers });
          }
        } catch (blobErr) {
          console.warn("Gagal parse BLOB file_data:", blobErr);
        }
      }

      // 3. Jika ada file_url (misal URL direct atau cloud)
      if (product.file_url && !product.file_url.includes("/api/products/file/")) {
        const directUrl = normalizeDownloadUrl(product.file_url);
        try {
          const resp = await fetch(directUrl, {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" }
          });
          if (resp.ok && resp.body) {
            const headers = new Headers();
            headers.set("Content-Type", mimeType);
            headers.set("Content-Disposition", buildContentDisposition(fileName));
            if (resp.headers.has("Content-Length")) {
              headers.set("Content-Length", resp.headers.get("Content-Length"));
            }
            headers.set("Cache-Control", "public, max-age=86400");
            return new Response(resp.body, { headers });
          }
        } catch (err) {
          console.warn("Gagal fetch file_url produk:", err);
        }
        return Response.redirect(directUrl, 302);
      }

      return json({ error: "Berkas fisik produk belum diunggah." }, 404);
    }

    if (url.pathname === "/whatsapp/download" && request.method === "GET") {
      const waConfig = await getWaGatewayConfig(env);
      const incomingSecret = request.headers.get("x-gateway-secret") || url.searchParams.get("secret") || "";
      if (waConfig.secret && incomingSecret !== waConfig.secret) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }

      const id = url.searchParams.get("id");
      if (!id) return json({ ok: false, error: "Missing id" }, 400);

      // Jika dari GitHub repo
      if (id.startsWith("gh:")) {
        const path = id.slice(3);
        const ghFile = await getGitHubFile(env, path);
        if (ghFile?.bytes) {
          return new Response(ghFile.bytes, {
            headers: {
              "Content-Type": ghFile.mimeType || "application/octet-stream",
              "Content-Disposition": buildContentDisposition(ghFile.name)
            }
          });
        }
        return json({ ok: false, error: "File not found on GitHub" }, 404);
      }

      // Jika dari D1 admin_archives
      const arc = await getAdminArchiveById(env, id);
      if (!arc) return json({ ok: false, error: "Archive not found" }, 404);

      let fileName = arc.file_name;
      let mimeType = arc.mime_type || "application/octet-stream";
      if (!getFileExtension(fileName)) {
        const norm = normalizeFileMeta({ fileName, mimeType });
        fileName = norm.fileName;
        mimeType = norm.mimeType;
      }

      if (arc.file_data) {
        return new Response(arc.file_data, {
          headers: {
            "Content-Type": mimeType,
            "Content-Disposition": buildContentDisposition(fileName)
          }
        });
      }

      if (arc.file_id) {
        try {
          const file = await getTelegramFile(env, arc.file_id);
          if (file?.bytes) {
            return new Response(file.bytes, {
              headers: {
                "Content-Type": mimeType,
                "Content-Disposition": buildContentDisposition(fileName)
              }
            });
          }
        } catch (e) {
          console.error("Gagal unduh dari Telegram file_id:", e);
        }
      }

      if (arc.github_url) {
        try {
          const token = await getActiveGitHubToken(env);
          const safeName = fileName.replace(/[/\\:*?"<>|\0]/g, "_").trim();
          const path = `archives/${encodeURIComponent(safeName)}`;
          let rawRes = await fetch(`https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/${path}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            signal: AbortSignal.timeout(15000)
          });
          if (rawRes.ok) {
            const bytes = await rawRes.arrayBuffer();
            return new Response(bytes, {
              headers: {
                "Content-Type": mimeType,
                "Content-Disposition": buildContentDisposition(fileName)
              }
            });
          }
        } catch (e) {
          console.error("Gagal unduh dari GitHub URL:", e);
        }
      }

      return json({ ok: false, error: "File content unavailable" }, 404);
    }
    if (url.pathname === "/wa/files/package.json" && request.method === "GET") {
      const bytes = Uint8Array.from(atob(WA_PACKAGE_BASE64), c => c.charCodeAt(0));
      return new Response(bytes, {
        headers: { "content-type": "application/json; charset=utf-8" }
      });
    }
    if (url.pathname === "/wa/files/index.js" && request.method === "GET") {
      const bytes = Uint8Array.from(atob(WA_INDEX_BASE64), c => c.charCodeAt(0));
      return new Response(bytes, {
        headers: { "content-type": "application/javascript; charset=utf-8" }
      });
    }
    if (url.pathname === "/wa/wa-version" && request.method === "GET") {
      try {
        const swRes = await fetch("https://web.whatsapp.com/sw.js", {
          method: "GET",
          headers: {
            "sec-fetch-site": "none",
            "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
          },
          signal: AbortSignal.timeout(8000)
        });
        if (swRes.ok) {
          const text = await swRes.text();
          const m = text.match(/\\?"client_revision\\?":\s*(\d+)/);
          const rev = m?.[1] ? parseInt(m[1], 10) : 0;
          if (rev >= 1050000000) {
            return new Response(JSON.stringify({ ok: true, version: [2, 3000, rev], source: "worker_sw_js" }), {
              headers: {
                "content-type": "application/json; charset=utf-8",
                "cache-control": "public, max-age=600"
              }
            });
          }
        }
      } catch (e) {
        console.warn("Gagal mengambil client_revision WA Web di Worker:", e);
      }
      return new Response(JSON.stringify({ ok: true, version: [2, 3000, 1056643362], source: "worker_fallback" }), {
        headers: { "content-type": "application/json; charset=utf-8" }
      });
    }
    if (url.pathname === "/wa/trigger-update") {
      try {
        const waConfig = await getWaGatewayConfig(env);
        if (!waConfig.url) {
          return json({ ok: false, error: "URL WhatsApp Gateway belum dikonfigurasi di bot." }, 400);
        }
        const secretKey = waConfig.secret || "multimedia-wa-secret-2026";
        const updateUrl = `${waConfig.url.replace(/\/+$/, "")}/update`;
        const resp = await fetch(updateUrl, {
          method: "POST",
          headers: {
            "x-gateway-secret": secretKey,
            "content-type": "application/json"
          },
          body: JSON.stringify({ trigger: "worker_remote" }),
          signal: AbortSignal.timeout(15000)
        });
        const resJson = await resp.json().catch(() => ({}));
        return json({ ok: resp.ok, status: resp.status, gatewayResponse: resJson });
      } catch (err) {
        return json({ ok: false, error: err.message }, 500);
      }
    }
    if (url.pathname === "/wa/open" && request.method === "GET") {
      const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Membuka Termux...</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700&display=swap" rel="stylesheet">
  <style>body { font-family: 'Plus Jakarta Sans', sans-serif; }</style>
  <script>
    function launch() {
      window.location.href = "intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=com.termux;end";
    }
    window.addEventListener('load', () => {
      launch();
      setTimeout(launch, 1500);
    });
  </script>
</head>
<body class="bg-slate-900 text-white min-h-screen flex items-center justify-center p-6 text-center">
  <div class="max-w-sm w-full bg-slate-800 rounded-2xl p-6 border border-slate-700 shadow-2xl">
    <div class="w-16 h-16 bg-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center text-3xl mx-auto mb-4 animate-pulse">
      🚀
    </div>
    <h2 class="text-xl font-bold mb-2">Membuka Termux...</h2>
    <p class="text-sm text-slate-400 mb-6">
      Sistem sedang meluncurkan aplikasi Termux di ponsel Anda untuk menjalankan WhatsApp Gateway.
    </p>
    <a href="intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=com.termux;end" class="block w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-xl transition shadow-lg shadow-emerald-600/30">
      Buka Termux Sekarang
    </a>
    <button onclick="window.close()" class="mt-4 text-xs text-slate-500 hover:text-slate-400">
      Tutup Halaman
    </button>
  </div>
</body>
</html>`;
      return new Response(html, {
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    }
    if (url.pathname === "/wa/autostart" && request.method === "GET") {
      const autoScript = `#!/data/data/com.termux/files/usr/bin/bash
set -e
echo "⚡ Memasang Auto-Start WhatsApp Gateway di Termux..."
termux-wake-lock || true

mkdir -p ~/wa-gateway

grep -q "wa-gateway/start.sh" ~/.bashrc 2>/dev/null || cat <<'BASHRC' >> ~/.bashrc
# Auto-start WhatsApp Gateway saat Termux dibuka (hanya jika belum aktif)
if [ -f ~/wa-gateway/start.sh ] && ! curl -s --max-time 2 http://127.0.0.1:7860/ping > /dev/null 2>&1 && ! pgrep -f "wa-gateway/index.js|node.*index.js" > /dev/null; then
    bash ~/wa-gateway/start.sh
fi
BASHRC

mkdir -p ~/.termux/boot
cat <<'BOOT' > ~/.termux/boot/wa-gateway.sh
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock || true
bash ~/wa-gateway/start.sh
BOOT
chmod +x ~/.termux/boot/wa-gateway.sh

echo "✅ Auto-start berhasil dipasang!"
echo "Termux sekarang akan otomatis menjalankan gateway saat aplikasi dibuka atau saat HP restart."
if [ -f ~/wa-gateway/start.sh ]; then
  bash ~/wa-gateway/start.sh
fi
`;
      return new Response(autoScript, {
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }
    if (url.pathname === "/wa/setup" && request.method === "GET") {
      const script = `#!/data/data/com.termux/files/usr/bin/bash
set -e

echo ""
echo "=================================================="
echo "  🚀 Pemasangan WhatsApp Gateway Multimediatama"
echo "  (Termux Android • 100% Gratis Selamanya)"
echo "=================================================="
echo ""

echo "📦 [1/5] Memeriksa paket Node.js, git, cloudflared & ffmpeg (untuk CCTV)..."
pkg update -y || true
pkg install nodejs-lts git cloudflared curl ffmpeg -y || pkg install nodejs-lts git cloudflared curl -y

echo "📁 [2/5] Menyiapkan direktori aplikasi..."
mkdir -p ~/wa-gateway
cd ~/wa-gateway
echo "allow-git=all" > ~/.npmrc
echo "allow-git=all" > ~/wa-gateway/.npmrc

echo "⬇️ [3/5] Mengunduh kode bot WhatsApp..."
curl -sL "${url.origin}/wa/files/package.json" -o package.json
curl -sL "${url.origin}/wa/files/index.js" -o index.js

cat <<'STARTSCRIPT' > ~/wa-gateway/start.sh
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock || true
cd ~/wa-gateway
if [ ! -d ~/wa-gateway/node_modules/@whiskeysockets ]; then
  echo "⚙️ Menginstal dependensi Baileys..."
  npm install --omit=dev --allow-git=all
fi
pkill -f "daemon.sh" || true
pkill -f "wa-gateway/index.js|node.*index.js" || true
pkill -f "cloudflared tunnel" || true
sleep 1
nohup node ~/wa-gateway/index.js > ~/wa-gateway/gateway.log 2>&1 &
sleep 2
rm -f ~/wa-gateway/tunnel.log
nohup cloudflared tunnel --url http://127.0.0.1:7860 > ~/wa-gateway/tunnel.log 2>&1 &
echo "⏳ Menghubungkan tunnel ke Cloudflare (5-10 detik)..."
LAST_URL=""
for i in {1..25}; do
  sleep 2
  TUNNEL_URL=$(grep -o 'https://[-a-zA-Z0-9@:%._\\+~#=]*\\.trycloudflare\\.com' ~/wa-gateway/tunnel.log | head -n 1 || true)
  if [ -n "$TUNNEL_URL" ]; then
    LAST_URL="$TUNNEL_URL"
    break
  fi
done
if [ -n "$LAST_URL" ]; then
  echo "🌐 URL: $LAST_URL"
  curl -s -X POST "${url.origin}/whatsapp/webhook" \\
    -H "Content-Type: application/json" \\
    -H "x-gateway-secret: multimedia-wa-secret-2026" \\
    -d "{\\"event\\":\\"register_gateway\\",\\"url\\":\\"$LAST_URL\\"}"
  echo "✅ Terhubung otomatis ke Bot Telegram!"
fi

cat <<'DAEMON' > ~/wa-gateway/daemon.sh
#!/data/data/com.termux/files/usr/bin/bash
LAST_REG=""
NODE_FAILS=0
TUNNEL_FAILS=0
TICK=0
while true; do
  sleep 15
  TICK=$((TICK + 1))

  # 1. Pastikan node index.js benar-benar responsif (bukan hanya hidup tapi macet/hang)
  if curl -s --max-time 4 http://127.0.0.1:7860/ping > /dev/null; then
    NODE_FAILS=0
  else
    NODE_FAILS=$((NODE_FAILS + 1))
    if ! pgrep -f "node.*index.js" > /dev/null || [ "$NODE_FAILS" -ge 3 ]; then
      pkill -f "node.*index.js" 2>/dev/null || true
      sleep 1
      nohup node ~/wa-gateway/index.js >> ~/wa-gateway/gateway.log 2>&1 &
      NODE_FAILS=0
    fi
  fi

  # 2. Pastikan cloudflared tunnel berjalan & URL publiknya benar-benar aktif (anti-tunnel zombie saat ganti WiFi/4G)
  if ! pgrep -f "cloudflared tunnel" > /dev/null; then
    rm -f ~/wa-gateway/tunnel.log
    nohup cloudflared tunnel --url http://127.0.0.1:7860 > ~/wa-gateway/tunnel.log 2>&1 &
    TUNNEL_FAILS=0
    sleep 6
  fi

  CURR_URL=$(grep -o 'https://[-a-zA-Z0-9@:%._\\+~#=]*\\.trycloudflare\\.com' ~/wa-gateway/tunnel.log | tail -n 1 || true)
  if [ -n "$CURR_URL" ] && [ "$CURR_URL" != "$LAST_REG" ]; then
    LAST_REG="$CURR_URL"
    TUNNEL_FAILS=0
    curl -s --max-time 10 -X POST "${url.origin}/whatsapp/webhook" \\
      -H "Content-Type: application/json" \\
      -H "x-gateway-secret: multimedia-wa-secret-2026" \\
      -d "{\\"event\\":\\"register_gateway\\",\\"url\\":\\"$CURR_URL\\"}" > /dev/null 2>&1 || true
  fi

  # Setiap ~60 detik cek kesehatan tunnel publik saat node lokal sehat
  if [ $((TICK % 4)) -eq 0 ] && [ -n "$CURR_URL" ] && [ "$NODE_FAILS" -eq 0 ]; then
    if curl -s --max-time 6 "$CURR_URL/ping" > /dev/null; then
      TUNNEL_FAILS=0
    else
      TUNNEL_FAILS=$((TUNNEL_FAILS + 1))
      if [ "$TUNNEL_FAILS" -ge 3 ]; then
        pkill -f "cloudflared tunnel" 2>/dev/null || true
        rm -f ~/wa-gateway/tunnel.log
        nohup cloudflared tunnel --url http://127.0.0.1:7860 > ~/wa-gateway/tunnel.log 2>&1 &
        LAST_REG=""
        TUNNEL_FAILS=0
        sleep 6
      fi
    fi
  fi

  # Segarkan wake-lock setiap ~5 menit agar Android tidak menidurkan Termux
  if [ $((TICK % 20)) -eq 0 ]; then
    termux-wake-lock 2>/dev/null || true
  fi
done
DAEMON
chmod +x ~/wa-gateway/daemon.sh
nohup bash ~/wa-gateway/daemon.sh > /dev/null 2>&1 &
STARTSCRIPT
chmod +x ~/wa-gateway/start.sh

echo "⚙️ [4/5] Menginstal dependensi Baileys (1-2 menit)..."
npm install --omit=dev --allow-git=all

echo "🚀 [5/5] Menjalankan server dan Cloudflare Tunnel..."
bash ~/wa-gateway/start.sh

echo ""
echo "=================================================="
echo "  🎉 PEMASANGAN / UPDATE SELESAI DENGAN SUKSES!"
echo "=================================================="
echo "✅ Fitur Anti-Logout 24/7 & Auto-Keepalive Aktif"
echo "✅ Auto-Reconnect & Cloud Backup D1 Aktif"
echo ""
echo "💡 TIPS AGAR WHATSAPP TIDAK LOGOUT / MATI SENDIRI:"
echo "1. Pengaturan Baterai Android:"
echo "   Settings HP > Apps / Aplikasi > Termux > Baterai"
echo "   -> Pilih 'Unrestricted' / 'Tidak Dibatasi'"
echo "2. Jangan swipe-close Termux dari Recent Apps (Kunci jika ada)"
echo "3. Pastikan notifikasi 'Termux running' selalu muncul"
echo ""
echo "Jika HP restart atau Termux tertutup, cukup jalankan:"
echo "bash ~/wa-gateway/start.sh"
echo "=================================================="
`;
      return new Response(script, {
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }
    return new Response("Multimediatama Ai Bot is running. See /health.", { status: 200 });
  },
  async scheduled(event, env, ctx) {
    try {
      const waConfig = await getWaGatewayConfig(env);
      if (waConfig && waConfig.url) {
        const pingUrl = `${waConfig.url.replace(/\/+$/, "")}/ping`;
        const headers = {};
        if (waConfig.secret) headers["x-gateway-secret"] = waConfig.secret;
        await fetch(pingUrl, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(10000)
        }).catch(() => {});
      }
    } catch (e) {
      console.error("Scheduled keepalive error:", e);
    }
    try {
      await runWaDailyRemindersCron(env, { sendWaFn: (toPhone, txt) => sendWaText(env, toPhone, txt) });
    } catch (e) {
      console.error("Scheduled WhatsApp daily reminders error:", e);
    }
    try {
      await runPrayerRemindersCron(env, {
        sendWaFn: (toPhone, txt) => sendWaText(env, toPhone, txt, { detailed: true })
      });
    } catch (e) {
      console.error("Scheduled prayer reminders error:", e);
    }
    try {
      await runExpiryRemindersCron(env, {
        notifyAdminFn: (txt, extra) => broadcastToAdmins(env, txt, extra),
        sendWaFn: (toPhone, txt) => sendWaText(env, toPhone, txt)
      });
    } catch (e) {
      console.error("Scheduled expiry reminders error:", e);
    }
    try {
      await runCsSaasCron(env, {
        notifyAdminFn: (txt, extra) => broadcastToAdmins(env, txt, extra),
        sendWaFn: (toPhone, txt) => sendWaText(env, toPhone, txt)
      });
    } catch (e) {
      console.error("Scheduled CS AI SaaS cron error:", e);
    }
  }
};
