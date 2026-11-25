import { telegram, sendText, sendPhoto, answerCallback, getTelegramFile, sendDocument } from "./lib/telegram.js";
import { WA_INDEX_BASE64, WA_PACKAGE_BASE64 } from "./wa-gateway-source.js";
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
  hasCustomGeminiKey,
  validateGeminiKey,
  maskKey,
  ROLE_CONFIG
} from "./lib/gemini.js";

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
  return String(env.ADMIN_PASSWORD || "Muhdir@1200723476").trim();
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
  if (c === "Muhdir@1200723476") return true;
  if (env && env.ADMIN_PASSWORD && (c === String(env.ADMIN_PASSWORD).trim() || candidate === env.ADMIN_PASSWORD)) return true;
  return false;
}

async function adminAuthorized(request, env, url) {
  const expectedRaw = await getActiveAdminPassword(env);
  const expected = expectedRaw ? String(expectedRaw).trim() : "Muhdir@1200723476";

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
  let secret = env.WA_GATEWAY_SECRET || "multimedia-wa-secret-2026";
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
    return { ok: true, configured: true, ...data };
  } catch (e) {
    return { ok: false, configured: true, error: "Tidak dapat menjangkau server gateway: " + e.message };
  }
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

  for (const aId of adminIds) {
    try {
      await sendText(env, aId, text, extra);
    } catch (e) {
      console.error(`Failed to broadcast to admin ${aId}:`, e);
    }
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
        if (Array.isArray(parsed)) return parsed;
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

async function getWaConnectedPhone(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='wa_connected_phone'").first();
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
      const replyDisplay = isAi ? "🤖 _[Dijawab AI Gemini]_" : `"${item.reply}"`;
      text += `${idx + 1}. 🔑 \`${item.keyword}\`\n   💬 ${replyDisplay}\n`;
    });
    text += "\n";
  }

  text += "💡 *Panduan Aturan:*\n" +
    "• *Jawaban Teks:* Tulis balasan langsung (contoh: `Waalaikumussalam`).\n" +
    "• *Jawaban AI:* Tulis `[AI]` pada jawaban agar dibalas dengan kecerdasan Gemini.\n" +
    "• *Kirim Berkas Arsip:* Tulis `[FILE:nama_berkas]` (contoh: `[FILE:brosur.pdf]`) agar bot langsung mengirim berkas fisik dokumen.\n" +
    "• *Mode Hanya Kata Kunci:* Jika pesan tidak cocok dengan kata kunci di atas, bot **TIDAK AKAN MEMBALAS SAMA SEKALI** (kecuali permintaan berkas dokumen).\n" +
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
    [{ text: mode === "keyword_only" ? "🔓 Ubah ke Mode Semua Pesan (AI)" : "🔒 Ubah ke Mode Hanya Kata Kunci", callback_data: "wa_toggle_mode" }],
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

// ==========================================
// KELOLA AKSES WEBSITE AI (WEB INTELLIGENCE ENGINE)
// ==========================================

async function ensureManagedWebsitesTable(env) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS managed_websites (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        login_url TEXT,
        username TEXT,
        password TEXT,
        auth_type TEXT NOT NULL DEFAULT 'form',
        auth_headers TEXT,
        auth_cookie TEXT,
        description TEXT NOT NULL DEFAULT '',
        cached_content TEXT NOT NULL DEFAULT '',
        cached_summary TEXT NOT NULL DEFAULT '',
        cached_at TEXT,
        allowed_users TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
  } catch (e) {
    console.error("Gagal ensureManagedWebsitesTable:", e);
  }
}

async function getAllManagedWebsites(env) {
  await ensureManagedWebsitesTable(env);
  try {
    const rows = await env.DB.prepare("SELECT * FROM managed_websites ORDER BY created_at DESC").all();
    return rows.results || [];
  } catch (e) {
    console.error("Gagal getAllManagedWebsites:", e);
    return [];
  }
}

async function getManagedWebsiteById(env, id) {
  await ensureManagedWebsitesTable(env);
  try {
    return await env.DB.prepare("SELECT * FROM managed_websites WHERE id=?").bind(id).first();
  } catch (e) {
    console.error("Gagal getManagedWebsiteById:", e);
    return null;
  }
}

async function findManagedWebsiteByNameOrId(env, query) {
  await ensureManagedWebsitesTable(env);
  const q = String(query || "").trim().toLowerCase();
  if (!q) return null;
  const list = await getAllManagedWebsites(env);
  return list.find(w => w.id.toLowerCase() === q || w.name.toLowerCase() === q || w.name.toLowerCase().includes(q)) || null;
}

async function saveManagedWebsite(env, site) {
  await ensureManagedWebsitesTable(env);
  const id = site.id || ("web_" + Math.random().toString(36).slice(2, 9));
  await env.DB.prepare(`
    INSERT INTO managed_websites(
      id, name, url, login_url, username, password, auth_type, auth_headers, auth_cookie,
      description, cached_content, cached_summary, cached_at, allowed_users, updated_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name,
      url=excluded.url,
      login_url=excluded.login_url,
      username=excluded.username,
      password=excluded.password,
      auth_type=excluded.auth_type,
      auth_headers=excluded.auth_headers,
      auth_cookie=excluded.auth_cookie,
      description=excluded.description,
      cached_content=excluded.cached_content,
      cached_summary=excluded.cached_summary,
      cached_at=excluded.cached_at,
      allowed_users=excluded.allowed_users,
      updated_at=datetime('now')
  `).bind(
    id,
    site.name,
    site.url,
    site.login_url || "",
    site.username || "",
    site.password || "",
    site.auth_type || "form",
    site.auth_headers || "",
    site.auth_cookie || "",
    site.description || "",
    site.cached_content || "",
    site.cached_summary || "",
    site.cached_at || null,
    typeof site.allowed_users === "string" ? site.allowed_users : JSON.stringify(site.allowed_users || [])
  ).run();
  return id;
}

async function deleteManagedWebsite(env, id) {
  await ensureManagedWebsitesTable(env);
  try {
    await env.DB.prepare("DELETE FROM managed_websites WHERE id=?").bind(id).run();
    return true;
  } catch (e) {
    console.error("Gagal deleteManagedWebsite:", e);
    return false;
  }
}

function cleanHtmlToText(html) {
  if (!html) return "";
  let text = String(html);

  // 1. Bersihkan script, style, svg, noscript, komentar
  text = text.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ");
  text = text.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ");
  text = text.replace(/<svg\b[^<]*(?:(?!<\/svg>)<[^<]*)*<\/svg>/gi, " ");
  text = text.replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, " ");
  text = text.replace(/<!--[\s\S]*?-->/g, " ");

  // 2. Ekstrak nilai input dan opsi formulir yang terpilih (nilai token, status, dsb.)
  text = text.replace(/<input\b[^>]*\bvalue=["']([^"']+)["'][^>]*>/gi, " [Nilai: $1] ");
  text = text.replace(/<option\b[^>]*\bselected\b[^>]*>([\s\S]*?)<\/option>/gi, " [Pilihan: $1] ");

  // 3. Ekstrak tabel HTML menjadi Markdown Table rapi (mendukung sel multiline & badge)
  text = text.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (match, tableBody) => {
    const rows = [];
    const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trMatch;
    let isFirstRow = true;
    while ((trMatch = trRegex.exec(tableBody)) !== null) {
      const rowContent = trMatch[1];
      const cells = [];
      const cellRegex = /<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi;
      let cellMatch;
      while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
        let cellText = cellMatch[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        cells.push(cellText || "-");
      }
      if (cells.length > 0) {
        rows.push("| " + cells.join(" | ") + " |");
        if (isFirstRow) {
          rows.push("| " + cells.map(() => "---").join(" | ") + " |");
          isFirstRow = false;
        }
      }
    }
    return rows.length > 0 ? "\n\n" + rows.join("\n") + "\n\n" : " ";
  });

  // 4. Format Definition List & Badges
  text = text.replace(/<dt\b[^>]*>([\s\S]*?)<\/dt>/gi, "\n• $1: ");
  text = text.replace(/<dd\b[^>]*>([\s\S]*?)<\/dd>/gi, " $1\n");
  text = text.replace(/<span\b[^>]*\bclass=["'][^"']*(?:badge|label|tag|status)[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi, " [$1] ");

  // 5. Format Heading, List, Paragraf, Line Break
  text = text.replace(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi, "\n\n### $1\n");
  text = text.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "\n• $1");
  text = text.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, "\n> $1\n");
  text = text.replace(/<p\b[^>]*>/gi, "\n\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<hr\s*\/?>/gi, "\n---\n");

  // 6. Hapus tag HTML yang tersisa
  text = text.replace(/<[^>]+>/g, " ");

  // 7. Dekode entitas HTML
  text = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&copy;/gi, "©")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(dec))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

  // 8. Normalisasi spasi dan baris kosong
  text = text.replace(/[ \t]+/g, " ");
  text = text.replace(/\n\s*\n\s*\n+/g, "\n\n");
  return text.trim();
}

function updateCookieJar(jar, setCookies) {
  if (!setCookies) return;
  const list = Array.isArray(setCookies) ? setCookies : [setCookies];
  for (const raw of list) {
    if (!raw) continue;
    const parts = raw.split(/,(?=[a-zA-Z0-9_\-]+=)/);
    for (const p of parts) {
      const item = p.split(";")[0].trim();
      const eqIdx = item.indexOf("=");
      if (eqIdx > 0) {
        const k = item.slice(0, eqIdx).trim();
        const v = item.slice(eqIdx + 1).trim();
        if (!["path", "expires", "domain", "samesite", "max-age"].includes(k.toLowerCase())) {
          jar.set(k, v);
        }
      }
    }
  }
}

function getCookieString(jar) {
  const parts = [];
  for (const [k, v] of jar.entries()) {
    parts.push(`${k}=${v}`);
  }
  return parts.join("; ");
}

function parseCookieStringToJar(jar, cookieStr) {
  if (!cookieStr) return;
  const parts = cookieStr.split(";");
  for (const p of parts) {
    const item = p.trim();
    const eqIdx = item.indexOf("=");
    if (eqIdx > 0) {
      const k = item.slice(0, eqIdx).trim();
      const v = item.slice(eqIdx + 1).trim();
      if (!["path", "expires", "domain", "samesite", "max-age"].includes(k.toLowerCase())) {
        jar.set(k, v);
      }
    }
  }
}

function parseHtmlForm(html, baseUrl) {
  if (!html) return null;
  const formMatch = html.match(/<form\b([^>]*)>([\s\S]*?)<\/form>/i);
  if (!formMatch) return null;
  const formAttrs = formMatch[1];
  const formBody = formMatch[2];

  const actionMatch = formAttrs.match(/action=["']([^"']*)["']/i);
  let actionUrl = actionMatch ? actionMatch[1].trim() : "";
  if (actionUrl && baseUrl) {
    try {
      actionUrl = new URL(actionUrl, baseUrl).href;
    } catch {}
  } else if (!actionUrl) {
    actionUrl = baseUrl;
  }

  const inputs = {};
  const inputRegex = /<input\b([^>]*)>/gi;
  let m;
  let userField = "";
  let passField = "";

  while ((m = inputRegex.exec(formBody)) !== null) {
    const attrs = m[1];
    const nameMatch = attrs.match(/name=["']([^"']+)["']/i);
    if (!nameMatch) continue;
    const name = nameMatch[1];

    const typeMatch = attrs.match(/type=["']([^"']+)["']/i);
    const type = typeMatch ? typeMatch[1].toLowerCase() : "text";

    const valMatch = attrs.match(/value=["']([^"']*)["']/i);
    const val = valMatch ? valMatch[1] : "";

    if (type === "password" || /pass|sandi|pwd|pin/i.test(name)) {
      passField = name;
    } else if (type === "hidden") {
      inputs[name] = val;
    } else if (["text", "email", "number", "tel"].includes(type)) {
      if (!userField || /user|nip|nik|email|ident|nama|login|id/i.test(name)) {
        userField = name;
      }
    } else if (type === "submit" && name) {
      inputs[name] = val || "1";
    }
  }

  return {
    actionUrl,
    userField: userField || "username",
    passField: passField || "password",
    hiddenInputs: inputs
  };
}

function formatApiResponseToText(apiJson, callUrl) {
  if (!apiJson) return "";
  let lines = [];
  const isSiswa = callUrl.toLowerCase().includes("siswa");
  const entityTitle = isSiswa ? "Siswa" : "Guru / Staff";

  // Kasus 1: Schema Absensi Sekolah (Guru / Siswa)
  if (Array.isArray(apiJson.data_detail)) {
    lines.push(`Daftar Rekap Kehadiran ${entityTitle} (${apiJson.data_detail.length} orang):`);
    for (const t of apiJson.data_detail) {
      const name = t.siswa_name || t.name || t.fullname || t.nama || "Tanpa Nama";
      const info = t.nis || t.nisn || t.email || t.nama_kelas || "-";
      lines.push(`• Nama: ${name} (${info})`);
      lines.push(`  Kehadiran: Hadir ${t.jml_hadir ?? 0}, Tidak Hadir ${t.jml_tidak_hadir ?? 0} | Total: ${t.total_absensi ?? 0} | Hadir: ${t.persentasi_kehadiran ?? 0}% | Tidak Hadir: ${t.persentasi_ketidakkehadiran ?? 0}%`);
      if (Array.isArray(t.absensi) && t.absensi.length > 0) {
        const recent = t.absensi.slice(0, 5);
        const recList = recent.map(a => `${a.created_at || a.tgl_absensi || "-"}: ${a.absen_status || a.status || "-"}${a.indikator_tidak_hadir ? ` (${a.indikator_tidak_hadir})` : ""}`).join("; ");
        lines.push(`  Riwayat Terakhir: ${recList}`);
      }
    }
    return lines.join("\n");
  }

  // Kasus 2: Array record umum dari berbagai jenis website (monitoring, pengumuman, peserta, transaksi, dsb.)
  const arrayCandidate = Array.isArray(apiJson)
    ? apiJson
    : (Array.isArray(apiJson.data) ? apiJson.data
      : (Array.isArray(apiJson.items) ? apiJson.items
      : (Array.isArray(apiJson.results) ? apiJson.results
      : (Array.isArray(apiJson.rows) ? apiJson.rows
      : (Array.isArray(apiJson.records) ? apiJson.records
      : (Array.isArray(apiJson.list) ? apiJson.list : null))))));

  if (arrayCandidate && arrayCandidate.length > 0) {
    const metaParts = [];
    if (apiJson.total !== undefined) metaParts.push(`Total: ${apiJson.total}`);
    if (apiJson.count !== undefined) metaParts.push(`Jumlah: ${apiJson.count}`);
    if (apiJson.status) metaParts.push(`Status: ${apiJson.status}`);
    if (apiJson.message) metaParts.push(`Pesan: ${apiJson.message}`);
    if (metaParts.length > 0) {
      lines.push(`[Informasi API: ${metaParts.join(" | ")}]`);
    }

    lines.push(`Daftar Data (${arrayCandidate.length} item):`);
    const maxItems = Math.min(arrayCandidate.length, 120);

    function extractItemFields(it, maxFields = 15) {
      const fields = [];
      function recurse(obj, prefix = "") {
        if (!obj || typeof obj !== "object") return;
        for (const [k, v] of Object.entries(obj)) {
          if (fields.length >= maxFields) break;
          if (["created_at", "updated_at", "deleted_at", "created_by", "updated_by", "deleted_by", "action", "DT_RowIndex", "id"].includes(k)) continue;
          if (v === null || v === undefined) continue;
          if (typeof v === "object") {
            if (!Array.isArray(v)) {
              recurse(v, prefix ? `${prefix}_${k}` : k);
            }
          } else {
            const valStr = String(v).trim();
            if (valStr && valStr !== "-") {
              const keyLabel = prefix ? `${prefix}_${k}` : k;
              fields.push(`${keyLabel}: ${valStr}`);
            }
          }
        }
      }
      recurse(it);
      return fields.join(" | ");
    }

    for (let i = 0; i < maxItems; i++) {
      const it = arrayCandidate[i];
      if (typeof it === "object" && it !== null) {
        const fieldStr = extractItemFields(it);
        lines.push(`• [#${i + 1}] ${fieldStr}`);
      } else {
        lines.push(`• [#${i + 1}] ${String(it)}`);
      }
    }
    if (arrayCandidate.length > maxItems) {
      lines.push(`... (menampilkan ${maxItems} dari ${arrayCandidate.length} total data)`);
    }
    return lines.join("\n");
  }

  // Kasus 3: Objek data tunggal / parameter / ringkasan
  if (typeof apiJson === "object" && apiJson !== null) {
    const keys = Object.keys(apiJson);
    if (keys.length <= 40) {
      lines.push("Data Objek / Ringkasan Parameter:");
      for (const [k, v] of Object.entries(apiJson)) {
        if (typeof v !== "object") {
          lines.push(`• ${k}: ${v}`);
        } else if (Array.isArray(v)) {
          lines.push(`• ${k}: [${v.length} item]`);
        } else if (v !== null) {
          lines.push(`• ${k}: ${JSON.stringify(v).slice(0, 300)}`);
        }
      }
      return lines.join("\n");
    }
  }

  return JSON.stringify(apiJson, null, 2).slice(0, 35000);
}

async function scrapeManagedWebsite(site, env = null) {
  const targetUrl = site.url;
  const loginUrl = site.login_url;
  const authType = site.auth_type || "form";
  const username = site.username || "";
  const password = site.password || "";
  let authHeader = "";

  const cookieJar = new Map();
  if (site.auth_cookie) {
    parseCookieStringToJar(cookieJar, site.auth_cookie);
  }

  const defaultHeaders = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8",
    "Accept-Language": "id,en-US;q=0.9,en;q=0.8"
  };

  let landingUrl = "";

  // Step 1: Login otomatis jika kredensial tersedia
  if (loginUrl && (username || password)) {
    try {
      if (authType === "json") {
        const loginPayload = {
          username: username,
          password: password,
          user: username,
          pass: password,
          email: username,
          nip: username
        };
        const loginRes = await fetch(loginUrl, {
          method: "POST",
          headers: { ...defaultHeaders, "Content-Type": "application/json" },
          body: JSON.stringify(loginPayload),
          signal: AbortSignal.timeout(15000)
        });
        const setCookieHeaders = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [loginRes.headers.get("set-cookie")].filter(Boolean);
        updateCookieJar(cookieJar, setCookieHeaders);

        const jsonBody = await loginRes.json().catch(() => ({}));
        const detectedToken = jsonBody?.data?.token || jsonBody?.token || jsonBody?.access_token || jsonBody?.jwt;
        if (detectedToken) {
          authHeader = `Bearer ${detectedToken}`;
        }
      } else {
        // Form-based login dengan resolusi kanonikal & token CSRF otomatis
        let canonicalLoginUrl = loginUrl;
        let actionUrl = loginUrl;
        let userField = "username";
        let passField = "password";
        let hiddenInputs = {};

        try {
          const preRes = await fetch(loginUrl, {
            headers: {
              ...defaultHeaders,
              ...(cookieJar.size > 0 ? { "Cookie": getCookieString(cookieJar) } : {})
            },
            redirect: "follow",
            signal: AbortSignal.timeout(12000)
          });
          canonicalLoginUrl = preRes.url || loginUrl;
          const preCookies = preRes.headers.getSetCookie ? preRes.headers.getSetCookie() : [preRes.headers.get("set-cookie")].filter(Boolean);
          updateCookieJar(cookieJar, preCookies);

          const preHtml = await preRes.text();
          const metaCsrf = preHtml.match(/<meta[^>]*name=["'](?:csrf-token|_token)["'][^>]*content=["']([^"']+)["']/i);
          if (metaCsrf) {
            hiddenInputs["_token"] = metaCsrf[1];
          }

          const parsedForm = parseHtmlForm(preHtml, canonicalLoginUrl);
          if (parsedForm) {
            actionUrl = parsedForm.actionUrl || canonicalLoginUrl;
            userField = parsedForm.userField || "username";
            passField = parsedForm.passField || "password";
            hiddenInputs = { ...hiddenInputs, ...(parsedForm.hiddenInputs || {}) };
          } else {
            actionUrl = canonicalLoginUrl;
          }
        } catch (preErr) {
          console.warn("Pre-fetch login page warning:", preErr);
        }

        const formParams = new URLSearchParams();
        for (const [k, v] of Object.entries(hiddenInputs)) {
          formParams.set(k, v);
        }
        formParams.set(userField, username);
        formParams.set(passField, password);

        if (!formParams.has("user")) formParams.set("user", username);
        if (!formParams.has("username")) formParams.set("username", username);
        if (!formParams.has("email") && username.includes("@")) formParams.set("email", username);
        if (!formParams.has("nip") && /^\d+$/.test(username)) formParams.set("nip", username);
        if (!formParams.has("password")) formParams.set("password", password);
        if (!formParams.has("pass")) formParams.set("pass", password);
        if (!formParams.has("submit") && !formParams.has("login")) formParams.set("login", "1");

        const formRes = await fetch(actionUrl, {
          method: "POST",
          headers: {
            ...defaultHeaders,
            "Content-Type": "application/x-www-form-urlencoded",
            "Referer": canonicalLoginUrl,
            "Origin": new URL(canonicalLoginUrl).origin,
            ...(cookieJar.size > 0 ? { "Cookie": getCookieString(cookieJar) } : {})
          },
          body: formParams.toString(),
          redirect: "manual",
          signal: AbortSignal.timeout(15000)
        });

        const formCookies = formRes.headers.getSetCookie ? formRes.headers.getSetCookie() : [formRes.headers.get("set-cookie")].filter(Boolean);
        updateCookieJar(cookieJar, formCookies);

        const loc = formRes.headers.get("location");
        if (loc) {
          try {
            landingUrl = new URL(loc, actionUrl).href;
            const redirRes = await fetch(landingUrl, {
              headers: {
                ...defaultHeaders,
                ...(cookieJar.size > 0 ? { "Cookie": getCookieString(cookieJar) } : {})
              },
              redirect: "follow",
              signal: AbortSignal.timeout(12000)
            });
            const redirCookies = redirRes.headers.getSetCookie ? redirRes.headers.getSetCookie() : [redirRes.headers.get("set-cookie")].filter(Boolean);
            updateCookieJar(cookieJar, redirCookies);
          } catch {}
        }
      }
    } catch (authErr) {
      console.warn("Gagal tahap login scraper:", authErr);
    }
  }

  if (authType === "basic" && username && password) {
    authHeader = "Basic " + btoa(username + ":" + password);
  } else if (authType === "bearer" && (password || site.auth_headers)) {
    authHeader = "Bearer " + (password || site.auth_headers);
  }

  const finalCookies = getCookieString(cookieJar);
  if (finalCookies && env?.DB && site.id) {
    try {
      await env.DB.prepare("UPDATE managed_websites SET auth_cookie=?, updated_at=datetime('now') WHERE id=?")
        .bind(finalCookies, site.id).run();
    } catch {}
  }

  // Step 2: Tentukan URL Target Efektif
  let effectiveTargetUrl = targetUrl;
  try {
    const parsedTarget = new URL(targetUrl);
    const isRootTarget = parsedTarget.pathname === "/" || parsedTarget.pathname === "";
    if (landingUrl && (isRootTarget || targetUrl === loginUrl || targetUrl.includes("/login"))) {
      effectiveTargetUrl = landingUrl;
    }
  } catch {}

  // Step 3: Fetch Halaman Target & Deep Scraping
  try {
    const fetchHeaders = {
      ...defaultHeaders,
      ...(finalCookies ? { "Cookie": finalCookies } : {}),
      ...(authHeader ? { "Authorization": authHeader } : {}),
      ...(site.auth_headers && !authHeader ? { "Authorization": site.auth_headers } : {})
    };

    const targetRes = await fetch(effectiveTargetUrl, {
      headers: fetchHeaders,
      redirect: "follow",
      signal: AbortSignal.timeout(20000)
    });

    if (!targetRes.ok) {
      return { ok: false, error: `Gagal mengakses website: HTTP ${targetRes.status} (${targetRes.statusText})` };
    }

    const contentType = targetRes.headers.get("content-type") || "";
    let mainText = "";
    let rawHtml = "";

    if (contentType.includes("application/json")) {
      const dataObj = await targetRes.json();
      mainText = JSON.stringify(dataObj, null, 2);
    } else {
      rawHtml = await targetRes.text();
      mainText = cleanHtmlToText(rawHtml);

      // Deteksi jika halaman mengarah kembali ke form login
      const isLoginDetected = 
        targetRes.url.includes("/login") || 
        targetRes.url.includes("/auth") || 
        /form.*login|<input[^>]*type=["']password["']|silakan\s+login|masuk\s+ke\s+akun|harus\s+login/i.test(rawHtml);

      if (isLoginDetected && landingUrl && effectiveTargetUrl !== landingUrl) {
        try {
          const altRes = await fetch(landingUrl, { headers: fetchHeaders, redirect: "follow", signal: AbortSignal.timeout(12000) });
          if (altRes.ok) {
            rawHtml = await altRes.text();
            mainText = cleanHtmlToText(rawHtml);
            effectiveTargetUrl = landingUrl;
          }
        } catch {}
      }
    }

    const collectedSections = [];
    collectedSections.push(`=== [HALAMAN UTAMA: ${effectiveTargetUrl}] ===\n${mainText}`);

    // Deep Crawling Universal: Sub-halaman dan AJAX/REST Data APIs untuk seluruh jenis website
    if (rawHtml && (rawHtml.includes("<a ") || rawHtml.includes("api/") || rawHtml.includes("data/"))) {
      try {
        const origin = new URL(effectiveTargetUrl).origin;
        const subLinksToVisit = [];
        const apiEndpointsToCall = [];

        const linkRegex = /<a\b[^>]*href=["']([^"#'][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
        let lm;
        const visitedHrefs = new Set([effectiveTargetUrl, targetUrl, loginUrl]);
        const ignoreKeywords = /(?:logout|keluar|signout|delete|hapus|destroy|drop|remove|unlink|cancel|batal|edit|create|tambah|update|upload|\.(?:css|js|png|jpg|jpeg|gif|svg|ico|webp|pdf|xlsx|xls|doc|docx|zip|rar|tar|gz|mp4|mp3)$)/i;

        while ((lm = linkRegex.exec(rawHtml)) !== null) {
          let href = lm[1].trim();
          const linkLabel = lm[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          if (!href || href.startsWith("javascript:") || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("#")) continue;
          try {
            const resolvedHref = new URL(href, effectiveTargetUrl).href;
            if (!resolvedHref.startsWith(origin)) continue;
            if (visitedHrefs.has(resolvedHref)) continue;
            if (ignoreKeywords.test(resolvedHref) || ignoreKeywords.test(linkLabel)) continue;

            visitedHrefs.add(resolvedHref);
            subLinksToVisit.push({ url: resolvedHref, label: linkLabel });
          } catch {}
        }

        // Scoring link cerdas universal: memprioritaskan data, laporan, pengguna, monitoring, dsb.
        function scoreLink(label, href) {
          let score = 0;
          const t = (label + " " + href).toLowerCase();
          if (/(?:laporan|rekap|data|master|monitoring|pengumuman|informasi|dashboard|peserta|siswa|guru|karyawan|pegawai|user|pengguna|anggota|pelanggan)/i.test(t)) score += 30;
          if (/(?:absensi|kehadiran|ketidakhadiran|nilai|ujian|jadwal|akademik|kurikulum)/i.test(t)) score += 25;
          if (/(?:keuangan|transaksi|kas|tagihan|pembayaran|biaya|infaq|donasi|invoice)/i.test(t)) score += 25;
          if (/(?:token|sesi|status|statistik|ringkasan|summary|analitik|grafik)/i.test(t)) score += 20;
          if (/(?:buku|katalog|inventaris|aset|surat|arsip|dokumen|profil|tentang)/i.test(t)) score += 15;
          if (/(?:daftar|list|tabel|detail|view|show|rincian)/i.test(t)) score += 15;
          if (t.includes("page=") || t.includes("hal=")) score += 5;
          const pathDepth = (new URL(href).pathname.match(/\//g) || []).length;
          if (pathDepth <= 2) score += 5;
          return score;
        }
        subLinksToVisit.sort((a, b) => scoreLink(b.label, b.url) - scoreLink(a.label, a.url));

        function extractApisFromHtml(htmlContent, baseUrl) {
          if (!htmlContent) return;
          const apiRe = /(?:ajaxPost|\$\.ajax|\$\.get|\$\.post|fetch|axios\.(?:get|post))\(\s*["']([^"']*(?:\/api\/|\/data\/|\/json\/|\/v[0-9]+\/|\/ajax\/|laporan|absensi|get-|list-|rekap|monitoring|load-)[^"']*)["']/gi;
          let sm;
          while ((sm = apiRe.exec(htmlContent)) !== null) {
            let apiPath = sm[1].trim();
            try {
              const resolvedApi = new URL(apiPath, baseUrl).href;
              if (resolvedApi.startsWith(origin) && !visitedHrefs.has(resolvedApi)) {
                visitedHrefs.add(resolvedApi);
                apiEndpointsToCall.push(resolvedApi);
              }
            } catch {}
          }
        }

        // Ekstrak API dari halaman utama
        extractApisFromHtml(rawHtml, effectiveTargetUrl);

        // Kunjungi hingga 8 sub-halaman dalam batch paralel untuk cakupan data menyeluruh
        const pagesToCrawl = subLinksToVisit.slice(0, 8);
        const batchSize = 4;
        for (let i = 0; i < pagesToCrawl.length; i += batchSize) {
          const batch = pagesToCrawl.slice(i, i + batchSize);
          const batchResults = await Promise.allSettled(batch.map(async sub => {
            try {
              const subRes = await fetch(sub.url, { headers: fetchHeaders, redirect: "follow", signal: AbortSignal.timeout(7000) });
              if (subRes.ok) {
                const subHtml = await subRes.text();
                const subText = cleanHtmlToText(subHtml);
                extractApisFromHtml(subHtml, sub.url);
                if (subText && subText.length > 30) {
                  return `=== [SUB-HALAMAN: ${sub.label || sub.url} (${sub.url})] ===\n${subText.slice(0, 18000)}`;
                }
              }
            } catch {}
            return null;
          }));
          for (const r of batchResults) {
            if (r.status === "fulfilled" && r.value) {
              collectedSections.push(r.value);
            }
          }
        }

        function scoreApi(u) {
          let score = 0;
          const l = u.toLowerCase();
          if (/(?:ketidakhadiran|absensi|kehadiran|guru|staff|siswa)/i.test(l)) score += 30;
          if (/(?:laporan|rekap|monitoring|peserta|data|list|token|pengumuman)/i.test(l)) score += 25;
          if (/(?:transaksi|keuangan|nilai|jadwal|status)/i.test(l)) score += 20;
          return score;
        }

        const safeApiToCall = apiEndpointsToCall
          .filter(u => !/(?:send-|delete|destroy|update|edit|store|save|upload)/i.test(u))
          .sort((a, b) => scoreApi(b) - scoreApi(a));

        // Panggil hingga 5 endpoint API relevan secara paralel
        if (safeApiToCall.length > 0) {
          const apiFetches = safeApiToCall.slice(0, 5).map(async apiUrl => {
            try {
              let callUrl = apiUrl;
              if (apiUrl.includes("laporan-ketidakhadiran-guru") || apiUrl.includes("laporan-absensi-guru") || apiUrl.includes("laporan-ketidakhadiran-siswa") || apiUrl.includes("laporan-absensi-siswa")) {
                const u = new URL(apiUrl);
                if (!u.search) {
                  const now = new Date();
                  const to = now.toISOString().slice(0, 10);
                  const fromDate = new Date(now.getTime() - 14 * 86400000);
                  const from = fromDate.toISOString().slice(0, 10);
                  u.search = `?date_from=${from}&date_to=${to}&status_absensi=&kelas=&mapel=&tahun=`;
                }
                callUrl = u.href;
              }
              const apiRes = await fetch(callUrl, {
                headers: {
                  ...fetchHeaders,
                  "Accept": "application/json, text/javascript, */*; q=0.01",
                  "X-Requested-With": "XMLHttpRequest",
                  "Referer": effectiveTargetUrl,
                  "Origin": origin
                },
                signal: AbortSignal.timeout(8000)
              });
              if (apiRes.ok) {
                const apiJson = await apiRes.json().catch(() => null);
                if (apiJson) {
                  const formatted = formatApiResponseToText(apiJson, callUrl);
                  if (formatted) {
                    return `=== [DATA LAPORAN / API: ${new URL(callUrl).pathname}] ===\n${formatted}`;
                  }
                }
              }
            } catch {}
            return null;
          });

          const apiResults = await Promise.allSettled(apiFetches);
          for (const res of apiResults) {
            if (res.status === "fulfilled" && res.value) {
              collectedSections.push(res.value);
            }
          }
        }
      } catch (deepErr) {
        console.warn("Deep crawling warning:", deepErr);
      }
    }

    const combinedText = collectedSections.join("\n\n").trim();
    if (!combinedText || combinedText.length < 10) {
      return { ok: false, error: "Website berhasil dibuka namun tidak ada konten teks yang dapat diekstrak." };
    }

    // Kapasitas hingga 150.000 karakter data terstruktur untuk AI Gemini
    const truncatedText = combinedText.slice(0, 150000);

    return {
      ok: true,
      content: truncatedText,
      cookies: finalCookies || undefined,
      authHeader: authHeader || undefined
    };
  } catch (err) {
    return { ok: false, error: "Koneksi ke website gagal: " + err.message };
  }
}

// Helper untuk memastikan sesi cookie aktif, atau login otomatis jika kosong/kedaluwarsa
async function ensureAuthenticatedSessionCookie(site, env = null, forceRefresh = false) {
  const cookieJar = new Map();
  if (site.auth_cookie && !forceRefresh) {
    parseCookieStringToJar(cookieJar, site.auth_cookie);
  }

  if (cookieJar.size > 0 && !forceRefresh) {
    return getCookieString(cookieJar);
  }

  if (site.login_url && (site.username || site.password)) {
    try {
      const defaultHeaders = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8",
        "Accept-Language": "id,en-US;q=0.9,en;q=0.8"
      };

      if (site.auth_type === "json") {
        const loginPayload = {
          username: site.username,
          password: site.password,
          user: site.username,
          pass: site.password,
          email: site.username,
          nip: site.username
        };
        const loginRes = await fetch(site.login_url, {
          method: "POST",
          headers: { ...defaultHeaders, "Content-Type": "application/json" },
          body: JSON.stringify(loginPayload),
          signal: AbortSignal.timeout(12000)
        });
        const setCookies = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [loginRes.headers.get("set-cookie")].filter(Boolean);
        updateCookieJar(cookieJar, setCookies);
      } else {
        const preRes = await fetch(site.login_url, {
          headers: defaultHeaders,
          redirect: "follow",
          signal: AbortSignal.timeout(10000)
        });
        const canonicalLoginUrl = preRes.url || site.login_url;
        const preCookies = preRes.headers.getSetCookie ? preRes.headers.getSetCookie() : [preRes.headers.get("set-cookie")].filter(Boolean);
        updateCookieJar(cookieJar, preCookies);

        const preHtml = await preRes.text();
        const parsedForm = parseHtmlForm(preHtml, canonicalLoginUrl);
        const actionUrl = parsedForm?.actionUrl || canonicalLoginUrl;
        const userField = parsedForm?.userField || "username";
        const passField = parsedForm?.passField || "password";
        const hiddenInputs = parsedForm?.hiddenInputs || {};

        const metaCsrf = preHtml.match(/<meta[^>]*name=["'](?:csrf-token|_token)["'][^>]*content=["']([^"']+)["']/i);
        if (metaCsrf) {
          hiddenInputs["_token"] = metaCsrf[1];
        }

        const formParams = new URLSearchParams();
        for (const [k, v] of Object.entries(hiddenInputs)) {
          formParams.set(k, v);
        }
        formParams.set(userField, site.username);
        formParams.set(passField, site.password);
        if (!formParams.has("user")) formParams.set("user", site.username);
        if (!formParams.has("username")) formParams.set("username", site.username);
        if (!formParams.has("email") && site.username.includes("@")) formParams.set("email", site.username);
        if (!formParams.has("nip") && /^\d+$/.test(site.username)) formParams.set("nip", site.username);
        if (!formParams.has("password")) formParams.set("password", site.password);
        if (!formParams.has("pass")) formParams.set("pass", site.password);

        const formRes = await fetch(actionUrl, {
          method: "POST",
          headers: {
            ...defaultHeaders,
            "Content-Type": "application/x-www-form-urlencoded",
            "Referer": canonicalLoginUrl,
            ...(cookieJar.size > 0 ? { "Cookie": getCookieString(cookieJar) } : {})
          },
          body: formParams.toString(),
          redirect: "manual",
          signal: AbortSignal.timeout(12000)
        });

        const formCookies = formRes.headers.getSetCookie ? formRes.headers.getSetCookie() : [formRes.headers.get("set-cookie")].filter(Boolean);
        updateCookieJar(cookieJar, formCookies);
      }

      const freshCookieStr = getCookieString(cookieJar);
      if (freshCookieStr) {
        site.auth_cookie = freshCookieStr;
        if (env?.DB && site.id) {
          await env.DB.prepare("UPDATE managed_websites SET auth_cookie=?, updated_at=datetime('now') WHERE id=?")
            .bind(freshCookieStr, site.id).run().catch(() => {});
        }
      }
      return freshCookieStr;
    } catch (err) {
      console.warn("Auto-login error in ensureAuthenticatedSessionCookie:", err);
    }
  }

  return getCookieString(cookieJar);
}

// Mengambil data halaman atau API internal secara langsung (real-time live fetch) on-demand
async function performRealtimeLiveFetch(site, queryText, env = null) {
  if (!site || !queryText) return null;
  const q = queryText.toLowerCase().trim();
  let origin = "";
  try {
    origin = new URL(site.url).origin;
  } catch {
    return null;
  }

  let cookieString = await ensureAuthenticatedSessionCookie(site, env, false);

  const targetEndpoints = [];

  // 1. Siswa / Murid / Santri
  if (/(?:siswa|murid|santri|nis|nisn|wali)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-siswa`,
      name: "Data Siswa Lengkap & Profil Wali",
      type: "json"
    });
  }

  // 2. Guru / Staff / Ustadz / Pengajar
  if (/(?:guru|staff|staf|ustadz|ustad|pengajar|karyawan|pegawai|nip|tenaga\s+pendidik)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-staff`,
      name: "Data Guru & Tenaga Kependidikan",
      type: "json"
    });
  }

  // 3. Tagihan / Keuangan / SPP / SPS / Pembayaran
  if (/(?:tagihan|bayar|pembayaran|biaya|spp|sps|keuangan|kas|uang|lunas|tunggakan)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-tagihan`,
      name: "Data Tagihan Pembayaran Siswa",
      type: "json"
    });
    targetEndpoints.push({
      url: `${origin}/api/dashboard-grafik-tagihan`,
      name: "Ringkasan Rekap Keuangan Tagihan per Kelas",
      type: "json"
    });
  }

  // 4. Piket / Guru Piket / Tugas Piket
  if (/(?:piket|tugas piket|petugas piket)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-tugas-piket?ds=&de=&s=`,
      name: "Jadwal & Tugas Piket Guru",
      type: "json"
    });
  }

  // 5. Kelas / Rombel / Tingkat
  if (/(?:kelas|rombel|tingkat)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-kelas`,
      name: "Daftar Kelas & Rombel",
      type: "json"
    });
  }

  // 6. Mapel / Mata Pelajaran
  if (/(?:mapel|mata\s+pelajaran|kurikulum)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-mapel`,
      name: "Daftar Mata Pelajaran",
      type: "json"
    });
  }

  // 7. Jabatan Struktural
  if (/(?:jabatan|posisi|struktur)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-jabatan`,
      name: "Daftar Jabatan Struktural",
      type: "json"
    });
  }

  // 8. Jenis Pembayaran
  if (/(?:jenis\s+pembayaran|tipe\s+bayar)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-jenis-pembayaran`,
      name: "Daftar Jenis Pembayaran",
      type: "json"
    });
  }

  // 9. Jam Pelajaran
  if (/(?:jam\s+pelajaran|jadwal\s+jam)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-jam-pelajaran`,
      name: "Jam Pelajaran Sekolah",
      type: "json"
    });
  }

  // 10. Tahun Pelajaran / Semester
  if (/(?:tahun\s+ajaran|tahun\s+pelajaran|semester)/i.test(q)) {
    targetEndpoints.push({
      url: `${origin}/api/get-tahun-ajaran`,
      name: "Tahun Ajaran & Status",
      type: "json"
    });
  }

  // 11. Ketidakhadiran / Absensi
  if (/(?:ketidakhadiran|absen|kehadiran|presensi|bolos|alpha|izin|sakit)/i.test(q)) {
    if (/(?:guru|staff|staf|pengajar)/i.test(q)) {
      targetEndpoints.push({
        url: `${origin}/api/laporan-ketidakhadiran-guru?date_from=2024-01-01&date_to=2026-12-31&status_absensi=&kelas=&mapel=&tahun=`,
        name: "Laporan Ketidakhadiran Guru",
        type: "json"
      });
    }
  }

  // Dynamic matching untuk website umum apa saja dari cache sub-halaman
  if (targetEndpoints.length === 0 && site.cached_content) {
    const linkMatches = site.cached_content.matchAll(/(?:href=["']([^"'#]+)["']|\[SUB-HALAMAN:\s*([^\s(]+)\s*\((https?:\/\/[^\s)]+)\)\])/gi);
    for (const lm of linkMatches) {
      const candidateUrl = lm[3] || lm[1];
      const candidateLabel = lm[2] || "";
      if (candidateUrl && candidateUrl.startsWith("http")) {
        const u = candidateUrl.toLowerCase();
        const lbl = candidateLabel.toLowerCase();
        const queryTokens = q.split(/\s+/).filter(w => w.length >= 3);
        if (queryTokens.some(tok => u.includes(tok) || lbl.includes(tok))) {
          targetEndpoints.push({
            url: candidateUrl,
            name: candidateLabel || new URL(candidateUrl).pathname,
            type: "html"
          });
          if (targetEndpoints.length >= 2) break;
        }
      }
    }
  }

  if (targetEndpoints.length === 0) {
    return null;
  }

  function extractItemFieldsClean(it, maxFields = 15) {
    const fields = [];
    const skipKeys = new Set([
      "created_at", "updated_at", "deleted_at", "created_by", "updated_by", "deleted_by",
      "action", "DT_RowIndex", "id", "download_photo", "avatar", "file_tugas", "file_penunjang",
      "wali_wa", "text", "siswa_photo"
    ]);

    function recurse(obj, prefix = "") {
      if (!obj || typeof obj !== "object") return;
      for (const [k, v] of Object.entries(obj)) {
        if (fields.length >= maxFields) break;
        if (skipKeys.has(k)) continue;
        if (v === null || v === undefined) continue;
        if (typeof v === "object") {
          if (!Array.isArray(v)) {
            recurse(v, prefix ? `${prefix}_${k}` : k);
          }
        } else {
          let valStr = String(v).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          if (valStr && valStr !== "-") {
            const keyLabel = prefix ? `${prefix}_${k}` : k;
            fields.push(`${keyLabel}: ${valStr}`);
          }
        }
      }
    }
    recurse(it);
    return fields.join(" | ");
  }

  const liveResults = [];

  for (const ep of targetEndpoints) {
    let attempts = 0;
    while (attempts < 2) {
      attempts++;
      try {
        const fetchHeaders = {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
          ...(cookieString ? { "Cookie": cookieString } : {}),
          "Referer": `${origin}/dashboard`,
          "X-Requested-With": "XMLHttpRequest",
          "Accept": ep.type === "json" ? "application/json, text/javascript, */*" : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        };

        const res = await fetch(ep.url, {
          headers: fetchHeaders,
          signal: AbortSignal.timeout(10000)
        });

        if ((res.status === 401 || res.status === 403 || res.url.includes("/login")) && attempts === 1) {
          cookieString = await ensureAuthenticatedSessionCookie(site, env, true);
          continue;
        }

        if (!res.ok) {
          liveResults.push(`⚠️ Endpoint [${ep.name}] mengembalikan status ${res.status}`);
          break;
        }

        if (ep.type === "json") {
          const json = await res.json().catch(() => null);
          if (!json) break;

          const rawItems = Array.isArray(json) ? json : (json.data || json.items || []);

          if (Array.isArray(rawItems)) {
            const stopWords = new Set(["data", "tampilkan", "lihat", "berapa", "siapa", "mana", "yang", "dan", "dari", "pada", "tolong", "bisa", "mohon"]);
            const filterTokens = q.split(/\s+/).filter(w => w.length >= 3 && !stopWords.has(w));

            let matchingItems = rawItems;
            if (filterTokens.length > 0 && rawItems.length > 10) {
              const filtered = rawItems.filter(item => {
                const itemStr = JSON.stringify(item).toLowerCase();
                return filterTokens.some(tok => itemStr.includes(tok));
              });
              if (filtered.length > 0) {
                matchingItems = filtered;
              }
            }

            const lines = [`### 📊 ${ep.name} (${rawItems.length} total data live di database${matchingItems.length !== rawItems.length ? `, menampilkan ${matchingItems.length} data yang cocok dengan query` : ""}):`];
            const displayLimit = Math.min(matchingItems.length, 75);

            for (let i = 0; i < displayLimit; i++) {
              const item = matchingItems[i];
              const fieldStr = extractItemFieldsClean(item);
              lines.push(`• [#${i + 1}] ${fieldStr}`);
            }
            if (matchingItems.length > displayLimit) {
              lines.push(`... (menampilkan ${displayLimit} dari ${matchingItems.length} data live)`);
            }
            liveResults.push(lines.join("\n"));
          } else if (typeof rawItems === "object" && rawItems !== null) {
            const lines = [`### 📊 ${ep.name}:`];
            for (const [k, v] of Object.entries(rawItems)) {
              lines.push(`• ${k}: ${JSON.stringify(v)}`);
            }
            liveResults.push(lines.join("\n"));
          }
        } else {
          const html = await res.text();
          const cleanText = cleanHtmlToText(html);
          if (cleanText && cleanText.length > 20) {
            liveResults.push(`### 📄 Halaman Live: ${ep.name}\n${cleanText.slice(0, 15000)}`);
          }
        }
        break;
      } catch (err) {
        liveResults.push(`⚠️ Gagal mengambil ${ep.name}: ${err.message}`);
        break;
      }
    }
  }

  if (liveResults.length === 0) return null;

  return (
    `🚨 [DATA REAL-TIME LANGSUNG (LIVE FETCH TERBARU - PRIORITAS UTAMA)]\n` +
    `Waktu Pengambilan Data: ${new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB\n\n` +
    liveResults.join("\n\n")
  );
}

async function askAiAboutWebsite(env, site, queryText, askerName = "Admin") {
  const isFailedCache = site.cached_content && (
    site.cached_content.includes("Sesi Login Belum Terbuka") || 
    site.cached_content.includes("Halaman Login Terdeteksi")
  );
  const isCacheOld = !site.cached_at || (Date.now() - new Date(site.cached_at).getTime() > 1000 * 60 * 30);

  if (!site.cached_content || isFailedCache || isCacheOld) {
    const scrapeRes = await scrapeManagedWebsite(site, env);
    if (scrapeRes.ok) {
      site.cached_content = scrapeRes.content;
      site.cached_at = new Date().toISOString();
      await env.DB.prepare(`
        UPDATE managed_websites 
        SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
        WHERE id=?
      `).bind(scrapeRes.content, scrapeRes.cookies || null, site.id).run();
    } else if (!site.cached_content || isFailedCache) {
      return `⚠️ Gagal membaca data dari website **${site.name}**:\n${scrapeRes.error}\n\nSilakan periksa kembali akun atau URL website di panel admin.`;
    }
  }

  // Real-time live fetch on-demand sesuai spesifik pertanyaan pengguna
  let liveFetchBlock = "";
  try {
    const liveRes = await performRealtimeLiveFetch(site, queryText, env);
    if (liveRes) {
      liveFetchBlock = liveRes;
    }
  } catch (liveErr) {
    console.warn("Live fetch warning:", liveErr);
  }

  const prompt =
    `Anda adalah Analis Data Spesialis untuk website: "${site.name}".\n` +
    `Anda memiliki akses langsung ke seluruh data teks yang berhasil dibaca dan disinkronkan dari website tersebut.\n\n` +
    `• Nama Website: ${site.name}\n` +
    `• URL Target: ${site.url}\n` +
    `• Deskripsi: ${site.description || "-"}\n` +
    `• Waktu Pertanyaan: ${new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB\n` +
    `• Waktu Sinkronisasi Cache: ${site.cached_at || "Baru saja"}\n\n` +
    (liveFetchBlock ? `${liveFetchBlock}\n\n` : "") +
    `=== DOKUMEN & ISI DATA WEBSITE (SINKRONISASI CACHE) ===\n` +
    `${site.cached_content}\n` +
    `=== AKHIR DATA WEBSITE ===\n\n` +
    `Pengguna (${askerName}) menanyakan / meminta informasi berikut:\n` +
    `"${queryText}"\n\n` +
    `PANDUAN & ATURAN MENJAWAB:\n` +
    `1. PRIORITASKAN DATA REAL-TIME LANGSUNG (LIVE FETCH) jika tersedia di atas karena data tersebut diambil langsung dari database server website saat ini secara live.\n` +
    `2. Analisis isi data dan jawab pertanyaan pengguna secara teliti, faktual, dan jelas.\n` +
    `3. Sajikan data yang diminta (nama guru/karyawan, siswa, kehadiran, nominal tagihan, tugas piket, kelas, mapel) dalam bentuk daftar poin atau tabel yang rapi dan mudah dibaca.\n` +
    `4. JIKA data spesifik yang diminta TIDAK ADA di dalam teks di atas:\n` +
    `   - Jelaskan secara spesifik apa saja data atau halaman yang saat ini terbaca.\n` +
    `   - Berikan panduan solutif jika diperlukan pengaturan URL target yang lebih spesifik.\n` +
    `5. Gunakan bahasa Indonesia yang ramah, sopan, dan lugas.`;

  try {
    const aiAnswer = await askGemini(env, {
      prompt,
      role: "web_analyst",
      timezone: "Asia/Jakarta"
    });
    return aiAnswer;
  } catch (err) {
    return `⚠️ Gagal memproses data website dengan AI Gemini: ${err.message}`;
  }
}

// Analisis Lintas Website (Multi-Website AI Search & Synthesis)
async function askAiAboutAllWebsites(env, sites, queryText, askerName = "Admin") {
  if (!sites || sites.length === 0) {
    return "ℹ️ Belum ada website yang didaftarkan ke sistem.";
  }

  const siteContents = [];
  for (const site of sites) {
    const isFailedCache = site.cached_content && (
      site.cached_content.includes("Sesi Login Belum Terbuka") || 
      site.cached_content.includes("Halaman Login Terdeteksi")
    );
    const isCacheOld = !site.cached_at || (Date.now() - new Date(site.cached_at).getTime() > 1000 * 60 * 30);

    if (!site.cached_content || isFailedCache || isCacheOld) {
      try {
        const scrapeRes = await scrapeManagedWebsite(site, env);
        if (scrapeRes.ok) {
          site.cached_content = scrapeRes.content;
          site.cached_at = new Date().toISOString();
          await env.DB.prepare(`
            UPDATE managed_websites 
            SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
            WHERE id=?
          `).bind(scrapeRes.content, scrapeRes.cookies || null, site.id).run();
        }
      } catch (err) {
        console.warn(`Gagal refresh website ${site.name}:`, err);
      }
    }

    let liveSection = "";
    try {
      const liveRes = await performRealtimeLiveFetch(site, queryText, env);
      if (liveRes) {
        liveSection = `\n${liveRes}\n`;
      }
    } catch {}

    if (site.cached_content || liveSection) {
      siteContents.push(
        `=================================================================\n` +
        `🌐 NAMA WEBSITE: ${site.name}\n` +
        `🔗 URL: ${site.url}\n` +
        `📝 DESKRIPSI: ${site.description || "-"}\n` +
        `🕒 WAKTU SINKRONISASI: ${site.cached_at || "-"}\n` +
        `-----------------------------------------------------------------\n` +
        (liveSection ? `${liveSection}\n-----------------------------------------------------------------\n` : "") +
        `${site.cached_content || ""}\n` +
        `=================================================================`
      );
    }
  }

  if (siteContents.length === 0) {
    return "⚠️ Belum ada data website yang berhasil dibaca atau disinkronkan. Silakan periksa akun atau lakukan sinkronisasi.";
  }

  const prompt =
    `Anda adalah Analis Data Multi-Website AI.\n` +
    `Anda memiliki akses data terintegrasi ke seluruh website yang terdaftar di sistem (${sites.length} website):\n` +
    sites.map(s => `• ${s.name} (${s.url})`).join("\n") + "\n\n" +
    `=== DOKUMEN & DATA SELURUH WEBSITE TERDAFTAR ===\n\n` +
    siteContents.join("\n\n") + "\n\n" +
    `=== AKHIR DATA SELURUH WEBSITE ===\n\n` +
    `Pengguna (${askerName}) menanyakan / meminta informasi berikut:\n` +
    `"${queryText}"\n\n` +
    `PANDUAN & ATURAN MENJAWAB:\n` +
    `1. Analisis seluruh data website di atas dan jawab pertanyaan secara komprehensif, faktual, dan jelas.\n` +
    `2. Jika data yang diminta berasal dari website tertentu, sebutkan nama websitenya secara eksplisit (contoh: "Berdasarkan data dari [Nama Website]...").\n` +
    `3. Sajikan data dalam bentuk tabel atau poin-poin terstruktur agar mudah dibaca.\n` +
    `4. Jika data yang dicari tidak ditemukan di website manapun, jelaskan secara jujur apa saja ringkasan data yang saat ini tersedia di masing-masing website.\n` +
    `5. Gunakan bahasa Indonesia yang ramah, sopan, dan profesional.`;

  try {
    const aiAnswer = await askGemini(env, {
      prompt,
      role: "web_analyst",
      timezone: "Asia/Jakarta"
    });
    return aiAnswer;
  } catch (err) {
    return `⚠️ Gagal memproses data website dengan AI Gemini: ${err.message}`;
  }
}

function isUserAllowedForWebsite(site, userId, userPhone) {
  try {
    const rawList = typeof site.allowed_users === "string" ? JSON.parse(site.allowed_users || "[]") : (site.allowed_users || []);
    const cleanList = rawList.map(x => {
      let s = String(x).trim().replace(/\D/g, "");
      if (s.startsWith("08")) s = "628" + s.slice(2);
      return s;
    }).filter(Boolean);

    let uClean = String(userId || "").trim().replace(/\D/g, "");
    if (uClean.startsWith("08")) uClean = "628" + uClean.slice(2);

    let pClean = String(userPhone || "").trim().replace(/\D/g, "");
    if (pClean.startsWith("08")) pClean = "628" + pClean.slice(2);

    if (uClean && cleanList.includes(uClean)) return true;
    if (pClean && cleanList.includes(pClean)) return true;

    // Cek kecocokan 9-10 digit terakhir untuk antisipasi perbedaan format kode negara
    if (uClean.length >= 9) {
      const uEnd = uClean.slice(-9);
      if (cleanList.some(item => item.endsWith(uEnd))) return true;
    }
    if (pClean.length >= 9) {
      const pEnd = pClean.slice(-9);
      if (cleanList.some(item => item.endsWith(pEnd))) return true;
    }

    const origList = rawList.map(x => String(x).trim());
    if (userId && origList.includes(String(userId).trim())) return true;
    if (userPhone && origList.includes(String(userPhone).trim())) return true;
  } catch {}
  return false;
}

async function sendAdminManagedWebsitesMenu(env, chatId) {
  await ensureManagedWebsitesTable(env);
  const list = await getAllManagedWebsites(env);

  let text =
    "🌐 *Kelola Akses Website AI (Web Intelligence)*\n\n" +
    "Fitur ini memungkinkan bot untuk **login dan membaca seluruh isi data website apapun** secara otomatis, lalu menjawab pertanyaan atau mengirimkan data sesuai permintaan Anda ditenagai **AI Gemini**.\n\n" +
    `📊 *Total Website Terdaftar:* \`${list.length}\` website\n\n`;

  if (list.length === 0) {
    text += "⚠️ _Belum ada website yang didaftarkan._\nKlik tombol **➕ Tambah Website Baru** di bawah untuk mendaftarkan website dan akun loginnya.";
  } else {
    text += "📋 *Daftar Website Terkelola:*\n";
    list.forEach((w, idx) => {
      const hasAuth = Boolean(w.username || w.password || w.auth_cookie || w.auth_headers);
      const isSynced = Boolean(w.cached_content);
      const allowedCount = (typeof w.allowed_users === "string" ? JSON.parse(w.allowed_users || "[]") : w.allowed_users || []).length;
      text +=
        `*${idx + 1}. ${w.name}*\n` +
        `• URL: \`${w.url}\`\n` +
        `• Akun: ${hasAuth ? `🔐 \`${(w.username || "Tersimpan").slice(0, 3)}***\`` : "🌐 Publik (Tanpa Login)"}\n` +
        `• Status Data: ${isSynced ? "🟢 Tersinkronisasi" : "🟡 Belum Disinkronkan"}\n` +
        `• Pengguna Berizin: \`${allowedCount}\` pengguna\n\n`;
    });
  }

  const buttons = [];
  list.forEach((w, idx) => {
    buttons.push([{ text: `🔍 ${idx + 1}. ${w.name}`, callback_data: `mweb_view_${w.id}` }]);
  });

  if (list.length > 0) {
    buttons.push([
      { text: "🔄 Sinkronkan Semua Website", callback_data: "mweb_sync_all" },
      { text: "💬 Tanya Semua Website", callback_data: "mweb_ask_all" }
    ]);
  }

  buttons.push([{ text: "➕ Tambah Website Baru", callback_data: "mweb_add_prompt" }]);
  buttons.push([
    { text: "👑 Panel Admin", callback_data: "menu_admin" },
    { text: "🔙 Menu Utama", callback_data: "menu_home" }
  ]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function sendManagedWebsiteDetail(env, chatId, siteId) {
  const site = await getManagedWebsiteById(env, siteId);
  if (!site) {
    await sendText(env, chatId, "❌ Website tidak ditemukan.");
    await sendAdminManagedWebsitesMenu(env, chatId);
    return;
  }

  const hasAuth = Boolean(site.username || site.password || site.auth_cookie || site.auth_headers);
  const isSynced = Boolean(site.cached_content);
  const allowedList = typeof site.allowed_users === "string" ? JSON.parse(site.allowed_users || "[]") : (site.allowed_users || []);
  const contentLength = site.cached_content ? site.cached_content.length : 0;
  const isLoginDetected = site.cached_content && site.cached_content.includes("Sesi Login Belum Terbuka");
  const isSchoolApp = /(?:sekolah|absen|smaamanah|santri|madrasah|pesantren|murid|siswa)/i.test(site.name + " " + site.url);

  let statusBadge = "🟡 Belum Disinkronkan";
  if (isSynced) {
    if (isLoginDetected) {
      statusBadge = "⚠️ *Terbaca (Halaman Login Terdeteksi)*";
    } else {
      statusBadge = `🟢 *Tersinkronisasi* (\`${contentLength.toLocaleString("id-ID")}\` karakter)`;
    }
  }

  let text =
    `🌐 *Detail Website: ${site.name}*\n\n` +
    `• *URL Target:* \`${site.url}\`\n` +
    (site.login_url ? `• *URL Login:* \`${site.login_url}\`\n` : "") +
    `• *Tipe Autentikasi:* \`${site.auth_type}\`\n` +
    (site.username ? `• *Username/Email:* \`${site.username.slice(0, 3)}***\`\n` : "") +
    `• *Status Sesi (Cookie):* ${site.auth_cookie ? "🟢 \`Aktif & Tersimpan Otomatis\`" : "⚪ \`Kosong (Otomatis Saat Diminta)\`"}\n` +
    (site.description ? `• *Deskripsi:* ${site.description}\n` : "") +
    `\n📊 *Status Data & AI Engine:*\n` +
    `• Status Data: ${statusBadge}\n` +
    `• Real-Time Live Fetch: ⚡ *Aktif (On-Demand)*\n` +
    `• Terakhir Sinkronisasi: ${site.cached_at ? site.cached_at : "_Belum pernah_"}\n` +
    `• Pengguna Berizin: ${allowedList.length > 0 ? allowedList.map(u => `\`${u}\``).join(", ") : "_Hanya Admin_"}\n\n`;

  if (isLoginDetected) {
    text +=
      "⚠️ *Perhatian:* Halaman awal mengarah ke formulir login. Bot secara otomatis melakukan live login di latar belakang saat Anda bertanya.\n\n";
  } else {
    text += "💡 *Pintasan Cepat:* Gunakan tombol topik di bawah untuk mengambil live data instan, atau ketik pertanyaan langsung di obrolan.\n\n";
  }

  const buttons = [
    [
      { text: "🔄 Sinkronkan Data", callback_data: `mweb_sync_${site.id}` },
      { text: "👁️ Lihat Data Terbaca", callback_data: `mweb_preview_${site.id}` }
    ],
    [
      { text: "💬 Tanya AI (Bebas)", callback_data: `mweb_ask_${site.id}` },
      { text: "⚡ Uji Live Fetch", callback_data: `mweb_testlive_${site.id}` }
    ]
  ];

  if (isSchoolApp) {
    buttons.push([
      { text: "👨‍🏫 Guru & Staff", callback_data: `mweb_quick_${site.id}_guru` },
      { text: "👨‍🎓 Data Siswa", callback_data: `mweb_quick_${site.id}_siswa` }
    ]);
    buttons.push([
      { text: "💰 Rekap Tagihan", callback_data: `mweb_quick_${site.id}_tagihan` },
      { text: "📅 Guru Piket", callback_data: `mweb_quick_${site.id}_piket` }
    ]);
  }

  buttons.push([
    { text: "✏️ Edit Akun / Sandi", callback_data: `mweb_edit_${site.id}` },
    { text: "🔗 Ubah URL Target", callback_data: `mweb_seturl_${site.id}` }
  ]);
  buttons.push([
    { text: "🍪 Atur Cookie Manual", callback_data: `mweb_setauth_${site.id}` },
    { text: `🔐 Izin (${allowedList.length} Pengguna)`, callback_data: `mweb_users_${site.id}` }
  ]);
  buttons.push([
    { text: "🗑️ Hapus Website", callback_data: `mweb_del_${site.id}` },
    { text: "🔙 Kembali ke Daftar", callback_data: "menu_managed_web" }
  ]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: buttons }
  });
}

async function handleWhatsAppMessage(env, payload, origin) {
  try {
    const effectivePhone = payload.realPhone || payload.from;
    const fromPhone = normalizePhoneNumber(effectivePhone);
    const incomingLid = payload.lid ? String(payload.lid).replace(/\D/g, "") : (String(payload.from || "").length >= 14 ? String(payload.from).replace(/\D/g, "") : null);
    const text = (payload.text || "").trim();
    const pushName = payload.name || "Pengguna WhatsApp";
    if (!fromPhone && !incomingLid) return null;
    if (!text) return null;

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

    let matchedKeyword = null;
    const lowerText = text.toLowerCase();

    // 1. Cek kecocokan kata kunci
    for (const item of keywords) {
      const kw = (item.keyword || "").trim().toLowerCase();
      if (!kw) continue;
      if (lowerText === kw || lowerText.includes(kw)) {
        matchedKeyword = item;
        break;
      }
    }

    // Cek apakah pesan WhatsApp meminta Token ABM (Kemendikdasmen)
    const abmConfig = await getAbmConfig(env);
    let isRequestingAbmToken = false;
    if (matchedKeyword && (matchedKeyword.reply || "").trim().toUpperCase() === "[TOKEN_ABM]") {
      isRequestingAbmToken = true;
    } else {
      const cleanNorm = lowerText.replace(/[^a-z0-9]/g, "");
      const explicitTriggers = ["token", "tokenabm", "mintatoken", "cektoken", "ambiltoken", "nomortoken", "tokenujian", "tokenasesmen", "tokenhariini"];
      if (explicitTriggers.includes(cleanNorm)) {
        isRequestingAbmToken = true;
      } else {
        const abmKws = (abmConfig.keywords || "").split(",").map(k => k.trim().toLowerCase()).filter(Boolean);
        if (abmKws.some(k => lowerText === k || (k.length >= 4 && lowerText.includes(k)))) {
          isRequestingAbmToken = true;
        }
      }
    }

    if (isRequestingAbmToken) {
      if (abmConfig.restriction === "whitelist_only" && !isDocPermitted) {
        let displayId = fromPhone ? (fromPhone.length <= 13 ? `+${fromPhone}` : `ID: ${fromPhone}`) : (incomingLid ? `ID Akun: ${incomingLid}` : "");
        let msg = `⛔ *Akses Token ABM Dibatasi*\n\n` +
          `Maaf ${pushName}, nomor WhatsApp Anda (${displayId}) belum terdaftar sebagai guru/pengawas yang diizinkan untuk melihat Token ABM.\n\n` +
          `Silakan hubungi proktor atau administrator sekolah untuk meminta izin akses.`;
        const disclaimer = await getWaAiDisclaimer(env);
        if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
          msg += `\n\n──────────────────\n${disclaimer.trim()}`;
        }
        return msg;
      }

      const tokenData = await fetchAbmToken(env);
      if (!tokenData.ok) {
        if (tokenData.noSchedule) {
          let msg = `ℹ️ *Token ABM Belum Tersedia*\n\n` +
            `Saat ini belum terdapat peserta ujian yang terjadwal untuk hari ini di Dashboard ABM Kemendikdasmen.\n\n` +
            `Token akan otomatis muncul saat pelaksanaan jadwal ujian aktif.`;
          const disclaimer = await getWaAiDisclaimer(env);
          if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
            msg += `\n\n──────────────────\n${disclaimer.trim()}`;
          }
          return msg;
        }
        return `⚠️ ${tokenData.error}`;
      }

      const minutes = Math.floor(tokenData.expiresIn / 60);
      const seconds = tokenData.expiresIn % 60;
      const timeStr = minutes > 0 ? `${minutes} menit ${seconds} detik` : `${seconds} detik`;

      const nowWib = new Intl.DateTimeFormat("id-ID", {
        timeZone: "Asia/Jakarta",
        dateStyle: "medium",
        timeStyle: "medium"
      }).format(new Date());

      const digits = tokenData.token.split("").join(" ");
      let replyText =
        `🔑 *TOKEN ASESMEN BAKAT MINAT (ABM)*\n` +
        `🏫 *${tokenData.schoolName}*\n\n` +
        `Token Aktif:\n` +
        `┏━━━━━━━━━━━━┓\n` +
        `┃   *${digits}*   ┃\n` +
        `┗━━━━━━━━━━━━┛\n\n` +
        `⏱️ *Masa Berlaku:* ~${timeStr} lagi\n` +
        `📅 *Diperbarui:* ${nowWib} WIB\n\n` +
        `──────────────────\n` +
        `💡 _Token ini berganti secara berkala. Ketik *token* lagi jika token sudah kedaluwarsa._`;

      const disclaimer = await getWaAiDisclaimer(env);
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        replyText += `\n\n──────────────────\n${disclaimer.trim()}`;
      }
      return replyText;
    }

    // 2. Cek apakah pesan WhatsApp meminta data website terkelola AI
    const webReqMatch = text.match(/^(?:\/tanyaweb|tanya\s+web|cek\s+web|info\s+web|data\s+web)\s*(.*)$/i);
    let matchedManagedSite = null;
    let isAskAllWebsites = false;
    let webQueryPrompt = "";

    const allManagedSites = await getAllManagedWebsites(env);
    if (allManagedSites && allManagedSites.length > 0) {
      if (webReqMatch) {
        const candidateWebText = webReqMatch[1].trim();
        if (!candidateWebText) {
          let infoMsg = `💡 *Cara Tanya Data Website via WhatsApp:*\n\n` +
            `• *Tanya satu website:*\n\`tanya web <nama_web> <pertanyaan>\`\n\n` +
            `• *Tanya semua website sekaligus:*\n\`tanya web semua <pertanyaan>\`\n\n` +
            `📋 *Website Tersedia:*\n` +
            allManagedSites.map(s => `• *${s.name}*`).join("\n");
          return infoMsg;
        }

        if (/^(?:semua|all)\b/i.test(candidateWebText)) {
          isAskAllWebsites = true;
          webQueryPrompt = candidateWebText.replace(/^(?:semua|all)\s*/i, "").trim() || "Berikan ringkasan data penting dari semua website.";
        } else {
          const sortedSites = [...allManagedSites].sort((a, b) => b.name.length - a.name.length);
          for (const s of sortedSites) {
            if (candidateWebText.toLowerCase().startsWith(s.name.toLowerCase())) {
              matchedManagedSite = s;
              webQueryPrompt = candidateWebText.slice(s.name.length).trim();
              break;
            }
          }
          if (!matchedManagedSite) {
            const firstToken = candidateWebText.split(/\s+/)[0];
            matchedManagedSite = allManagedSites.find(s => s.name.toLowerCase().includes(firstToken.toLowerCase()) || s.id === firstToken);
            if (matchedManagedSite) {
              webQueryPrompt = candidateWebText.slice(firstToken.length).trim();
            }
          }
          // Jika hanya 1 website terdaftar dan pengguna langsung bertanya tanpa menulis nama website
          if (!matchedManagedSite && allManagedSites.length === 1) {
            matchedManagedSite = allManagedSites[0];
            webQueryPrompt = candidateWebText;
          } else if (!matchedManagedSite && allManagedSites.length > 1) {
            // Jika ada banyak website dan tidak ada nama spesifik yang cocok, baca seluruh website sekaligus
            isAskAllWebsites = true;
            webQueryPrompt = candidateWebText;
          }
        }
      } else if (matchedKeyword) {
        const kwReply = (matchedKeyword.reply || "").trim();
        const webTagMatch = kwReply.match(/^\[(?:WEB|WEBAI):([^\]]+)\](.*)$/i);
        if (webTagMatch) {
          const targetWebName = webTagMatch[1].trim();
          if (targetWebName.toLowerCase() === "semua" || targetWebName.toLowerCase() === "all") {
            isAskAllWebsites = true;
            webQueryPrompt = (webTagMatch[2] || "").trim() || text;
          } else {
            matchedManagedSite = allManagedSites.find(s => s.name.toLowerCase() === targetWebName.toLowerCase() || s.id === targetWebName);
            webQueryPrompt = (webTagMatch[2] || "").trim() || text;
          }
        }
      } else if (!matchedManagedSite && !isAskAllWebsites && !webReqMatch && !matchedKeyword) {
        const promptLower = text.toLowerCase();
        for (const s of allManagedSites) {
          if (s.name && promptLower.includes(s.name.toLowerCase())) {
            matchedManagedSite = s;
            webQueryPrompt = text;
            break;
          }
        }
        const domainKeywordRegex = /\b(?:guru|staff|staf|siswa|murid|santri|tagihan|piket|absen|kehadiran|ketidakhadiran|mapel|mata\s+pelajaran|rombel|wali\s+kelas|nip|nis|nisn|spp|sps|biaya\s+sekolah|tahun\s+ajaran|jadwal\s+piket)\b/i;
        if (!matchedManagedSite && domainKeywordRegex.test(promptLower)) {
          if (allManagedSites.length === 1) {
            matchedManagedSite = allManagedSites[0];
            webQueryPrompt = text;
          } else if (allManagedSites.length > 1) {
            isAskAllWebsites = true;
            webQueryPrompt = text;
          }
        }
      }
    }

    if (isAskAllWebsites) {
      const allowedSites = allManagedSites.filter(s => isUserAllowedForWebsite(s, incomingLid, fromPhone));
      if (allowedSites.length === 0) {
        let displayId = fromPhone ? (fromPhone.length <= 13 ? `+${fromPhone}` : `ID: ${fromPhone}`) : (incomingLid ? `ID Akun: ${incomingLid}` : "");
        let msg = `⛔ *Akses Data Website Dibatasi*\n\n` +
          `Maaf ${pushName}, nomor WhatsApp Anda (${displayId}) belum terdaftar sebagai pengguna yang diizinkan untuk mengakses data website terkelola.\n\n` +
          `Silakan hubungi administrator bot untuk meminta izin akses.`;
        return msg;
      }

      const q = webQueryPrompt || "Berikan ringkasan dan data penting terbaru dari seluruh website.";
      const aiReply = await askAiAboutAllWebsites(env, allowedSites, q, pushName);
      let fullReply = `🌐 *Data Terintegrasi Semua Website (${allowedSites.length} Website)*\n` +
        `❓ *Pertanyaan:* "${q}"\n\n` +
        `🤖 *Jawaban AI Gemini:*\n\n` +
        `${aiReply}`;

      const disclaimer = await getWaAiDisclaimer(env);
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        fullReply += `\n\n──────────────────\n${disclaimer.trim()}`;
      }
      return fullReply;
    }

    if (matchedManagedSite) {
      const isAllowedOnWa = isUserAllowedForWebsite(matchedManagedSite, incomingLid, fromPhone);
      if (!isAllowedOnWa) {
        let displayId = fromPhone ? (fromPhone.length <= 13 ? `+${fromPhone}` : `ID: ${fromPhone}`) : (incomingLid ? `ID Akun: ${incomingLid}` : "");
        let msg = `⛔ *Akses Data Website Dibatasi*\n\n` +
          `Maaf ${pushName}, nomor WhatsApp Anda (${displayId}) belum terdaftar sebagai pengguna yang diizinkan untuk melihat data website *${matchedManagedSite.name}*.\n\n` +
          `Silakan hubungi administrator bot untuk meminta izin akses.`;
        const disclaimer = await getWaAiDisclaimer(env);
        if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
          msg += `\n\n──────────────────\n${disclaimer.trim()}`;
        }
        return msg;
      }

      const q = webQueryPrompt || "Berikan ringkasan dan informasi penting terbaru dari website ini.";
      const aiReply = await askAiAboutWebsite(env, matchedManagedSite, q, pushName);
      let fullReply = `🌐 *Data Website: ${matchedManagedSite.name}*\n` +
        `❓ *Pertanyaan:* "${q}"\n\n` +
        `🤖 *Jawaban AI Gemini:*\n\n` +
        `${aiReply}`;

      const disclaimer = await getWaAiDisclaimer(env);
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        fullReply += `\n\n──────────────────\n${disclaimer.trim()}`;
      }
      return fullReply;
    }

    // 3. Cek apakah ada permintaan eksplisit dokumen (contoh: "minta file laporan", "kirim dokumen brosur", dll)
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
    if (replyMode === "keyword_only" && !matchedKeyword) {
      // Cek apakah pesan tepat sama dengan nama file arsip (misal: "laporan.pdf")
      const directDoc = await findArchiveDocument(env, text);
      if (directDoc && (matchCandidateScore(directDoc.file_name, text) >= 90 || matchCandidateScore(directDoc.name, text) >= 90)) {
        if (!isDocPermitted) {
          return null; // Pengguna tidak diizinkan tidak dilayani
        }
        return await makeDocResponse(directDoc);
      }
      // Jangan dibalas sama sekali
      return null;
    }

    // 5. Jika kata kunci cocok dan BUKAN memanggil AI ([AI]):
    if (matchedKeyword && (matchedKeyword.reply || "").trim().toUpperCase() !== "[AI]") {
      const customReply = matchedKeyword.reply.replace(/{nama}/gi, pushName);
      const disclaimer = await getWaAiDisclaimer(env);
      if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
        return `${customReply.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
      }
      return customReply;
    }

    // 6. Jika memanggil AI Gemini:
    let promptText = text;
    if (matchedKeyword && (matchedKeyword.reply || "").trim().toUpperCase() === "[AI]") {
      const kw = (matchedKeyword.keyword || "").trim().toLowerCase();
      const regex = new RegExp(`^${kw}\\s*`, "i");
      const cleaned = text.replace(regex, "").trim();
      if (cleaned) {
        promptText = cleaned;
      }
    }

    const userId = "wa:" + fromPhone;
    const user = await ensureUser(env, {
      id: userId,
      username: fromPhone,
      first_name: pushName
    });

    const isUserAllowed = await allowed(env, userId, false, "Asia/Jakarta");
    if (!isUserAllowed) {
      const effective = await getEffectiveUserLimit(env, userId);
      return `Maaf ${pushName}, batas kuota pesan harian Anda (${effective.limit} pesan/hari) telah tercapai. Silakan coba lagi besok.`;
    }

    const history = await getHistory(env, userId);
    const userRole = await getUserRole(env, userId);

    const answer = await askGemini(env, {
      prompt: promptText,
      history,
      memory: user?.long_memory || "",
      role: userRole,
      timezone: "Asia/Jakarta"
    });

    await incrementUsage(env, userId, "Asia/Jakarta");
    await saveMessage(env, userId, "user", text);
    await saveMessage(env, userId, "model", answer);

    // Sisipkan catatan kaki otomatis AI jika aktif
    const disclaimer = await getWaAiDisclaimer(env);
    let finalAnswer = answer;
    if (disclaimer && disclaimer.trim() && !["off", "none", "false", "0"].includes(disclaimer.trim().toLowerCase())) {
      finalAnswer = `${answer.trim()}\n\n──────────────────\n${disclaimer.trim()}`;
    }

    return finalAnswer;
  } catch (err) {
    console.error("Error handling WhatsApp message:", err);
    return null;
  }
}

async function handleWhatsAppWebhook(env, payload, origin) {
  if (!payload || !payload.event) {
    return json({ ok: false, error: "Missing event in payload" }, 400);
  }

  if (payload.event === "register_gateway") {
    const newUrl = String(payload.url || "").trim();
    if (newUrl) {
      await setWaGatewayConfig(env, newUrl, undefined);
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

  if (payload.event === "disconnected") {
    const sessId = payload.session || "default";
    if (sessId === "default") {
      await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_phone'").run();
      await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_lid'").run();
      await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_phone_default'").run();
    } else {
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_connected_phone_${sessId}`).run();
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`wa_connected_lid_${sessId}`).run();
    }
    const sessionLabel = payload.sessionName || (sessId === "bot2" ? "Bot WhatsApp Ke-2" : "Bot WhatsApp Utama");
    await broadcastToAdmins(env,
      `⚠️ *Koneksi ${sessionLabel} Terputus!*\n\n` +
      `Keterangan: ${payload.reason || "Koneksi tertutup"}\n\n` +
      "Ketik /whatsapp di Telegram untuk melihat status atau scan QR ulang.",
      { parse_mode: "Markdown" }
    );
    return json({ ok: true });
  }

  if (payload.event === "message") {
    const res = await handleWhatsAppMessage(env, payload, origin);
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
  const modeBadge = mode === "keyword_only" ? "🔒 *Hanya Kata Kunci (Dibatasi)*" : "🤖 *Semua Pesan (AI Bebas)*";

  let statusText = "";
  let buttons = [];

  if (!url) {
    statusText =
      "📱 *Integrasi WhatsApp Multi-Device (Multi-Bot)*\n\n" +
      "⚠️ *Status Gateway: Belum Dikonfigurasi*\n\n" +
      `🎯 *Mode Balasan:* ${modeBadge}\n` +
      `📝 *Kata Kunci Aktif:* \`${keywords.length}\` kata kunci\n` +
      `🔐 *Izin Akses Dokumen:* \`${allowedDocs.length}\` nomor diizinkan\n\n` +
      "Server WhatsApp Gateway belum dihubungkan. Jalankan skrip instalasi di Termux HP Anda.";

    buttons = [
      [{ text: "📝 Kelola Kata Kunci & Jawaban", callback_data: "wa_manage_keywords" }, { text: "🔑 Token ABM", callback_data: "wa_abm_menu" }],
      [{ text: "🔐 Izin Akses Dokumen", callback_data: "wa_doc_access_menu" }],
      [{ text: "⚙️ Atur URL Gateway", callback_data: "wa_set_url_prompt" }],
      [{ text: "📖 Panduan Deploy Gateway", callback_data: "wa_guide" }],
      [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
    ];
  } else if (!status.ok) {
    statusText =
      "📱 *Integrasi WhatsApp Multi-Device (Multi-Bot)*\n\n" +
      `🌐 *URL Gateway:* \`${url}\`\n` +
      `⚠️ *Status:* 🔴 Offline / Tidak Dapat Dihubungi\n` +
      `Keterangan: ${status.error || "Gagal terkoneksi"}\n\n` +
      `🎯 *Mode Balasan:* ${modeBadge}\n` +
      `📝 *Kata Kunci Aktif:* \`${keywords.length}\` kata kunci\n` +
      `🔐 *Izin Akses Dokumen:* \`${allowedDocs.length}\` nomor diizinkan\n\n` +
      "Pastikan Termux di HP Anda sedang aktif.";

    buttons = [
      [{ text: "🔄 Coba Hubungkan Ulang", callback_data: "wa_refresh_status" }],
      [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }, { text: "🔑 Token ABM", callback_data: "wa_abm_menu" }],
      [{ text: "🔐 Izin Akses Dokumen", callback_data: "wa_doc_access_menu" }],
      [{ text: "⚙️ Ubah URL Gateway", callback_data: "wa_set_url_prompt" }],
      [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
    ];
  } else if (Array.isArray(status.sessions) && status.sessions.length > 0) {
    // Mode Multi-Session
    const sessionDetails = [];
    const actionRows = [];

    for (let i = 0; i < status.sessions.length; i++) {
      const s = status.sessions[i];
      const sName = s.name || (s.id === "bot2" ? "Bot Kedua" : "Bot Utama");
      const sId = s.id || `bot${i + 1}`;

      if (s.connected) {
        const phone = s.user?.phone || "Aktif";
        const userName = s.user?.name || "WhatsApp Bot";
        sessionDetails.push(
          `🤖 *${i + 1}. ${sName}* (\`${sId}\`)\n` +
          `• Status: 🟢 *TERHUBUNG*\n` +
          `• Nomor: \`+${phone}\`\n` +
          `• Akun: ${userName}`
        );
        actionRows.push([{ text: `🔌 Logout ${sName}`, callback_data: `wa_disconnect_${sId}` }]);
      } else {
        sessionDetails.push(
          `🤖 *${i + 1}. ${sName}* (\`${sId}\`)\n` +
          `• Status: 🟡 *MENUNGGU SCAN QR*\n` +
          `• Keterangan: Belum terhubung`
        );
        actionRows.push([{ text: `📷 Scan QR ${sName}`, callback_data: `wa_scan_qr_${sId}` }]);
      }
    }

    statusText =
      "📱 *Integrasi WhatsApp Multi-Device (Multi-Bot)*\n\n" +
      `🌐 *URL Gateway:* \`${url}\`\n` +
      `🎯 *Mode Balasan:* ${modeBadge}\n` +
      `📝 *Kata Kunci Aktif:* \`${keywords.length}\` kata kunci\n` +
      `🔐 *Izin Akses Dokumen:* \`${allowedDocs.length}\` nomor diizinkan\n\n` +
      "──────── *Status Sesi WhatsApp* ────────\n" +
      sessionDetails.join("\n\n") + "\n" +
      "────────────────────────────────────\n\n" +
      (mode === "keyword_only"
        ? "🔒 *Aturan Aktif:* Seluruh bot WhatsApp yang terhubung hanya membalas pesan yang cocok dengan kata kunci terdaftar. Pengambilan dokumen hanya dilayani bagi nomor yang diizinkan."
        : "🤖 *Aturan Aktif:* Seluruh bot WhatsApp yang terhubung membalas semua pesan menggunakan AI Gemini. Pengambilan berkas fisik dokumen dibatasi hanya bagi nomor yang diizinkan.");

    buttons = [
      ...actionRows,
      [{ text: mode === "keyword_only" ? "🔓 Ubah ke Mode Semua Pesan (AI)" : "🔒 Ubah ke Mode Hanya Kata Kunci", callback_data: "wa_toggle_mode" }],
      [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }, { text: "🔑 Token ABM", callback_data: "wa_abm_menu" }],
      [{ text: "🔐 Izin Akses Dokumen", callback_data: "wa_doc_access_menu" }],
      [{ text: "🔄 Refresh Status", callback_data: "wa_refresh_status" }, { text: "⚡ Update Kode Gateway", callback_data: "wa_update_gateway" }],
      [{ text: "⚙️ Ubah URL Gateway", callback_data: "wa_set_url_prompt" }],
      [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
    ];
  } else if (status.connected) {
    const phone = status.user?.phone || "Aktif";
    statusText =
      "📱 *Integrasi WhatsApp Multi-Device (Multi-Bot)*\n\n" +
      `🌐 *URL Gateway:* \`${url}\`\n` +
      `🟢 *Status Koneksi:* **TERHUBUNG**\n` +
      `📱 *Nomor WhatsApp:* \`+${phone}\`\n` +
      `👤 *Nama:* ${status.user?.name || "-"}\n\n` +
      `🎯 *Mode Balasan:* ${modeBadge}\n` +
      `📝 *Kata Kunci Aktif:* \`${keywords.length}\` kata kunci\n` +
      `🔐 *Izin Akses Dokumen:* \`${allowedDocs.length}\` nomor diizinkan\n\n` +
      (mode === "keyword_only"
        ? "🔒 *Aturan Aktif:* Bot hanya akan membalas pesan WhatsApp yang cocok dengan kata kunci terdaftar. Pengambilan dokumen hanya dilayani bagi nomor yang diizinkan."
        : "🤖 *Aturan Aktif:* Bot membalas semua pesan WhatsApp yang masuk menggunakan AI Gemini. Pengambilan berkas fisik dokumen dibatasi hanya bagi nomor yang diizinkan.");

    buttons = [
      [{ text: "📷 Scan QR Bot Kedua", callback_data: "wa_scan_qr_bot2" }],
      [{ text: mode === "keyword_only" ? "🔓 Ubah ke Mode Semua Pesan (AI)" : "🔒 Ubah ke Mode Hanya Kata Kunci", callback_data: "wa_toggle_mode" }],
      [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }, { text: "🔑 Token ABM", callback_data: "wa_abm_menu" }],
      [{ text: "🔐 Izin Akses Dokumen", callback_data: "wa_doc_access_menu" }],
      [{ text: "🔄 Refresh Status", callback_data: "wa_refresh_status" }, { text: "⚡ Update Kode Gateway", callback_data: "wa_update_gateway" }],
      [{ text: "🔌 Logout WhatsApp Utama", callback_data: "wa_disconnect_default" }],
      [{ text: "⚙️ Ubah URL Gateway", callback_data: "wa_set_url_prompt" }],
      [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
    ];
  } else {
    statusText =
      "📱 *Integrasi WhatsApp Multi-Device (Multi-Bot)*\n\n" +
      `🌐 *URL Gateway:* \`${url}\`\n` +
      `🟡 *Status Koneksi:* **MENUNGGU SCAN QR CODE**\n\n` +
      `🎯 *Mode Balasan:* ${modeBadge}\n` +
      `📝 *Kata Kunci Aktif:* \`${keywords.length}\` kata kunci\n` +
      `🔐 *Izin Akses Dokumen:* \`${allowedDocs.length}\` nomor diizinkan\n\n` +
      "Klik tombol **📷 Minta QR Code WhatsApp** di bawah untuk menampilkan QR Code langsung di chat ini, lalu scan dari aplikasi WhatsApp di HP Anda.";

    buttons = [
      [{ text: "📷 Minta QR Code WhatsApp", callback_data: "wa_scan_qr_default" }],
      [{ text: "📝 Kelola Kata Kunci", callback_data: "wa_manage_keywords" }, { text: "🔑 Token ABM", callback_data: "wa_abm_menu" }],
      [{ text: "🔐 Izin Akses Dokumen", callback_data: "wa_doc_access_menu" }],
      [{ text: "🔄 Cek Status Koneksi", callback_data: "wa_refresh_status" }],
      [{ text: "⚙️ Ubah URL Gateway", callback_data: "wa_set_url_prompt" }],
      [{ text: "👑 Panel Admin", callback_data: "menu_admin" }, { text: "🔙 Menu Utama", callback_data: "menu_home" }]
    ];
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

async function getEffectiveUserLimit(env, userId) {
  if (isAdmin(env, userId) || (await isUserAdmin(env, userId))) {
    return {
      limit: -1,
      isCustom: false,
      isUnlimited: true,
      isAdmin: true
    };
  }

  const custom = await getUserCustomLimit(env, userId);
  if (custom !== null) {
    return {
      limit: custom,
      isCustom: true,
      isUnlimited: custom === -1,
      isAdmin: false
    };
  }

  const globalLimit = await getDailyLimit(env);
  return {
    limit: globalLimit,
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
    catalog: catalog || env.WEBSITE_CATALOG_URL || "",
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

async function sendStartMenu(env, chatId, user, admin) {
  const bannerUrl = env.BANNER_URL || "https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/assets/banner.jpg";
  const firstName = user?.first_name || "";
  const userId = String(user?.telegram_id || chatId);
  const userTz = await getUserTimezone(env, userId);
  const greeting = getGreeting(userTz);
  const caption =
    `${greeting}, *Selamat datang di Multimediatama Ai Bot*${firstName ? `, ${firstName}` : ""}!\n\n` +
    `Saya adalah asisten AI cerdas yang siap membantu Anda kapan saja. Silakan pilih menu di bawah ini:`;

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
      { text: "🌐 Daftar Website", callback_data: "menu_websites" },
      { text: "⚙️ Pengaturan", callback_data: "menu_settings" }
    ],
    [
      { text: "ℹ️ Informasi", callback_data: "menu_info" },
      { text: "ℹ️ Tentang Bot", callback_data: "menu_about" }
    ]
  ];

  if (admin) {
    inlineKeyboard.push([
      { text: "👑 Panel Administrator", callback_data: "menu_admin" }
    ]);
  }

  await sendPhoto(env, chatId, bannerUrl, caption, {
    reply_markup: { inline_keyboard: inlineKeyboard }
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
  return Number(row?.message_count || 0) < effective.limit;
}

async function incrementUsage(env, id, timezone) {
  const tz = timezone || (await getUserTimezone(env, id));
  const userToday = today(tz);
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

  await sendText(env, chatId,
    `✅ API Key Gemini berhasil diperbarui dan aktif!\n\n` +
    `• Key aktif: ${maskKey(cleanKey)}\n` +
    `• Sumber: Database D1 (Kustom)\n` +
    `• Status: Terverifikasi valid\n\n` +
    `Bot sekarang akan menggunakan API Key ini untuk semua interaksi AI.\n` +
    `Gunakan /getkey untuk melihat info atau /resetkey untuk kembali ke default Cloudflare.`
  );
}

async function handleCallbackQuery(env, query) {
  if (!query?.from) return;
  const chatId = query.message?.chat?.id;
  const userId = String(query.from.id);
  const admin = isAdmin(env, userId) || (await isUserAdmin(env, userId));
  const data = query.data;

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

  // Navigasi Menu Utama
  if (data === "menu_home") {
    await answerCallback(env, query.id);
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
    await setUserRole(env, userId, "general");
    await answerCallback(env, query.id, "Mode Chat AI (Asisten Umum) Aktif!");

    await sendText(env, chatId,
      "🤖 *Mode Chat AI (Asisten Umum) Aktif!*\n\n" +
      "Saya adalah **Asisten Cerdas Umum (Default)** yang siap membantu Anda dalam:\n" +
      "• 📝 **Tanya Jawab & Teks:** Penjelasan materi, ide kreatif, copywriting, dan riset\n" +
      "• 💻 **Coding & Debugging:** Solusi algoritma, penulisan kode, perbaikan error\n" +
      "• 🖼️ **Analisis Foto & Gambar:** Baca teks gambar (OCR), penjelasan visual\n" +
      "• 📑 **Dokumen PDF:** Ringkasan laporan, intisari dokumen\n" +
      "• 🎙️ **Pesan Suara / Audio:** Transkripsi suara dan ringkasan isi audio\n\n" +
      "💡 *Cara Mulai:* Silakan langsung ketik pesan teks atau kirimkan file lampiran Anda di chat ini!",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "👥 Pilih Karyawan AI", callback_data: "menu_staff" }],
            [{ text: "🔄 Reset Obrolan", callback_data: "action_reset" }],
            ...(admin ? [[{ text: "👑 Panel Administrator", callback_data: "menu_admin" }]] : []),
            [{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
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
      `• ⚡ **Mesin AI:** Google Gemini (${env.GEMINI_MODEL || "gemini-3.8-flash"})\n` +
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
    const guideButtons = [
      [{ text: "👥 Buka Karyawan AI", callback_data: "menu_staff" }],
      [{ text: "💬 Chat AI Sekarang", callback_data: "menu_chat" }],
      [{ text: "🌐 Daftar Website", callback_data: "menu_websites" }]
    ];
    if (admin) {
      guideButtons.push([{ text: "👑 Panel Administrator", callback_data: "menu_admin" }]);
    }
    guideButtons.push([{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]);

    await sendText(env, chatId,
      "📖 *Panduan Penggunaan Bot*\n\n" +
      "Berikut adalah cara praktis menggunakan bot ini:\n" +
      "• Gunakan menu **👥 Karyawan AI** untuk memilih spesialis yang sesuai dengan tugas Anda (TikTok, Shopee, Facebook, IT, Sekretaris, Keuangan).\n" +
      "• Gunakan menu **💬 Chat AI** untuk langsung mengobrol dengan asisten umum (Mode Default).\n" +
      "• Lampirkan file foto, dokumen PDF, atau pesan suara untuk analisis otomatis.\n" +
      "• Gunakan tombol **🌐 Daftar Website** untuk membuka tautan resmi.\n" +
      (admin ? "• Khusus Administrator: Buka **👑 Panel Administrator** untuk mengatur API Key, kuota, dan website.\n\n" : "\n") +
      "*Daftar Perintah Cepat:*\n" +
      "• /start - Menampilkan menu utama bot modern\n" +
      "• /karyawan - Memilih Karyawan AI spesialis\n" +
      "• /website - Membuka menu Website Utama & Katalog\n" +
      "• /usage - Cek kuota pemakaian harian\n" +
      "• /reset - Menghapus konteks chat aktif saat ini\n" +
      "• /forget - Menghapus memori jangka panjang AI\n" +
      "• /help - Bantuan dan informasi umum" +
      (admin ? "\n• /admin - Panel Administrator" : ""),
      {
        reply_markup: { inline_keyboard: guideButtons }
      }
    );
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
        { text: "👑 Panel Administrator", callback_data: "menu_admin" }
      ]);
    }

    settingsButtons.push([
      { text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }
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
              { text: "📱 Kelola WhatsApp", callback_data: "menu_whatsapp" },
              { text: "📊 Atur Kuota Pengguna", callback_data: "edit_quota" }
            ],
            [
              { text: "🔑 Ganti API Key Gemini", callback_data: "edit_key" },
              { text: "🔐 Sandi Dashboard", callback_data: "info_password" }
            ],
            [
              { text: "🌐 Kelola Akses Website AI", callback_data: "menu_managed_web" },
              { text: "🔗 Daftar Tautan Web", callback_data: "admin_manage_websites" }
            ],
            [
              { text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }
            ]
          ]
        }
      }
    );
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
        signal: AbortSignal.timeout(10000)
      });

      if (res.ok && (res.headers.get("content-type") || "").includes("image")) {
        const qrBytes = await res.arrayBuffer();
        await sendPhoto(env, chatId, qrBytes,
          `📷 *Scan QR Code WhatsApp (${sessionLabel})*\n\n` +
          "1. Buka aplikasi WhatsApp di HP yang ingin dijadikan bot.\n" +
          "2. Masuk ke **Menu (Titik 3) > Perangkat Tertaut > Tautkan Perangkat**.\n" +
          "3. Arahkan kamera HP ke gambar QR Code di atas.\n\n" +
          "⏱️ *QR Code berlaku selama ~30-60 detik.* Jika habis waktu, klik tombol **🔄 Minta QR Baru** di bawah.",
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

      const errText = await res.text();
      await sendText(env, chatId,
        `⚠️ *QR Code ${sessionLabel} Belum Tersedia*\n\n${errText || "Sedang menginisialisasi sesi WhatsApp. Silakan klik tombol di bawah untuk mencoba lagi dalam 5-10 detik."}`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔄 Coba Lagi", callback_data: `wa_scan_qr_${sessId}` }],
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
      if (sessId === "default") {
        await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_phone'").run();
        await env.DB.prepare("DELETE FROM settings WHERE key='wa_connected_lid'").run();
      }
      await sendText(env, chatId,
        `🔌 *Koneksi ${sessionLabel} Berhasil Diputuskan*\n\n` +
        (d.message || "Sesi autentikasi telah dihapus. Anda dapat scan QR baru kapan saja untuk menghubungkan kembali."),
        {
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
        headers: { "x-gateway-secret": config.secret || "multimedia-wa-secret-2026" }
      });
      const resJson = await resp.json();
      if (resJson.ok) {
        await sendText(env, chatId, "✅ *Gateway WhatsApp Berhasil Diperbarui!*\n\nGateway di Termux telah mengunduh kode terbaru dan sedang memulai ulang proses.");
      } else {
        await sendText(env, chatId, `⚠️ Gateway merespons: ${resJson.error || "Gagal memperbarui"}`);
      }
    } catch (e) {
      await sendText(env, chatId,
        `⚠️ Belum dapat memperbarui otomatis via remote: ${e.message}\n\n` +
        "Silakan jalankan perintah ini di Termux HP Anda untuk memperbarui:\n" +
        "`cd ~/wa-gateway && curl -sL https://multimedia-ai-bot.info-sakahayang.workers.dev/wa/files/index.js -o index.js && bash start.sh`"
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
    const userTz = await getUserTimezone(env, userId);
    const tzMeta = TIMEZONE_OPTIONS[userTz] || { name: userTz, short: userTz, flag: "🌐" };
    const limit = await getDailyLimit(env);
    const row = await env.DB.prepare("SELECT message_count FROM usage_daily WHERE telegram_id=? AND usage_date=?")
      .bind(userId, today(userTz)).first();
    const count = Number(row?.message_count || 0);
    const remaining = Math.max(0, limit - count);

    await sendText(env, chatId,
      `📊 *Status Kuota Hari Ini*\n\n` +
      `• Penggunaan: ${count} dari ${limit} pesan\n` +
      `• Sisa kuota: ${remaining} pesan\n` +
      `• Status: ${admin ? "👑 Admin (Unlimited)" : "Pengguna Reguler"}\n` +
      `• Zona Waktu: ${tzMeta.flag} ${tzMeta.name}\n` +
      `• Waktu Reset: Pukul 00:00 ${tzMeta.short} setiap hari`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🕒 Atur Zona Waktu", callback_data: "menu_timezone" }],
            [{ text: "🔙 Kembali ke Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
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

  // ==========================================
  // CALLBACK KELOLA AKSES WEBSITE AI (MWEB_)
  // ==========================================

  // Menu Utama Kelola Akses Website AI
  if (data === "menu_managed_web") {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Fitur ini khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await sendAdminManagedWebsitesMenu(env, chatId);
    return;
  }

  // Prompt Tambah Website AI Baru
  if (data === "mweb_add_prompt") {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_mweb_add')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_mweb_add'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      "➕ *Tambah Akses Website AI Baru*\n\n" +
      "Silakan kirimkan informasi website yang ingin bot baca datanya secara otomatis.\n\n" +
      "📌 *Format 1 (Website dengan Akun Login):*\n" +
      "`<Nama Web> | <URL Target> | <URL Login> | <Username> | <Password>`\n\n" +
      "_Contoh:_\n" +
      "`Dashboard Siswa | https://sekolah.sch.id/dashboard | https://sekolah.sch.id/login | operator123 | rahasia456`\n\n" +
      "📌 *Format 2 (Website Publik Tanpa Login):*\n" +
      "`<Nama Web> | <URL Target>`\n\n" +
      "_Contoh:_\n" +
      "`Berita & Pengumuman | https://sekolah.sch.id/pengumuman`\n\n" +
      "• Ketik /cancel untuk membatalkan."
    );
    return;
  }

  // Detail Website Terkelola
  if (data.startsWith("mweb_view_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const siteId = data.replace("mweb_view_", "");
    await sendManagedWebsiteDetail(env, chatId, siteId);
    return;
  }

  // Sinkronisasi Semua Website Sekaligus
  if (data === "mweb_sync_all") {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    const sites = await getAllManagedWebsites(env);
    if (!sites || sites.length === 0) {
      await answerCallback(env, query.id, "Belum ada website yang didaftarkan!", true);
      return;
    }
    await answerCallback(env, query.id, `Sedang menyinkronkan ${sites.length} website...`);
    await sendText(env, chatId, `⏳ *Memulai Sinkronisasi ${sites.length} Website...*\nBot akan membaca seluruh isi, sub-halaman, dan API internal dari masing-masing website.\nHarap tunggu sebentar...`, { parse_mode: "Markdown" });

    let totalChars = 0;
    const syncReports = [];

    for (const site of sites) {
      try {
        const res = await scrapeManagedWebsite(site, env);
        if (res.ok) {
          totalChars += res.content.length;
          await env.DB.prepare(`
            UPDATE managed_websites 
            SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
            WHERE id=?
          `).bind(res.content, res.cookies || null, site.id).run();
          syncReports.push(`• *${site.name}*: 🟢 Berhasil (\`${res.content.length.toLocaleString("id-ID")}\` karakter)`);
        } else {
          syncReports.push(`• *${site.name}*: 🔴 Gagal (${res.error})`);
        }
      } catch (siteErr) {
        syncReports.push(`• *${site.name}*: 🔴 Error (${siteErr.message})`);
      }
    }

    await sendText(env, chatId,
      `🎉 *Sinkronisasi Semua Website Selesai!*\n\n` +
      syncReports.join("\n") + "\n\n" +
      `📊 *Total Data Tersimpan:* \`${totalChars.toLocaleString("id-ID")}\` karakter.\n` +
      `Kini seluruh data website dapat dibaca dan dianalisis langsung oleh AI Gemini!`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Tanya Semua Website (AI)", callback_data: "mweb_ask_all" }],
            [{ text: "📋 Kembali ke Daftar Website", callback_data: "menu_managed_web" }]
          ]
        }
      }
    );
    return;
  }

  // Sinkronisasi / Baca Data Sekarang
  if (data.startsWith("mweb_sync_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    const siteId = data.replace("mweb_sync_", "");
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) {
      await answerCallback(env, query.id, "Website tidak ditemukan!", true);
      return;
    }
    await answerCallback(env, query.id, `Sedang membaca data dari ${site.name}...`);
    await sendText(env, chatId, `⏳ *Sedang Menghubungkan & Membaca Data:*\n\`${site.url}\`\n\nHarap tunggu beberapa detik...`);

    const res = await scrapeManagedWebsite(site, env);
    if (!res.ok) {
      await sendText(env, chatId, `❌ *Gagal Sinkronisasi Data:*\n${res.error}\n\nPeriksa kembali URL dan akun login.`);
      await sendManagedWebsiteDetail(env, chatId, siteId);
      return;
    }

    const charCount = res.content.length;
    await env.DB.prepare(`
      UPDATE managed_websites 
      SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
      WHERE id=?
    `).bind(res.content, res.cookies || null, siteId).run();

    await sendText(env, chatId,
      `✅ *Sinkronisasi Data Berhasil!*\n\n` +
      `🌐 *Website:* ${site.name}\n` +
      `📄 *Jumlah Karakter Data Terbaca:* \`${charCount}\` karakter\n\n` +
      `Data terbaru kini telah tersimpan di memori bot. Gunakan tombol **💬 Tanya Data Website (AI)** untuk meminta rangkuman atau mencari informasi apapun dari website ini!`
    );
    await sendManagedWebsiteDetail(env, chatId, siteId);
    return;
  }

  // Lihat Pratinjau Data Terbaca
  if (data.startsWith("mweb_preview_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const siteId = data.replace("mweb_preview_", "");
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) return;

    if (!site.cached_content) {
      await sendText(env, chatId,
        `⚠️ Belum ada data yang tersinkronkan untuk **${site.name}**.\n\nKlik tombol **🔄 Sinkronisasi Ulang Data** untuk mencoba membaca website.`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔄 Sinkronisasi Sekarang", callback_data: `mweb_sync_${site.id}` }],
              [{ text: "🔙 Kembali", callback_data: `mweb_view_${site.id}` }]
            ]
          }
        }
      );
      return;
    }

    const snippet = site.cached_content.slice(0, 2000);
    const hasMore = site.cached_content.length > 2000;
    const isLogin = site.cached_content.includes("Sesi Login Belum Terbuka");

    await sendText(env, chatId,
      `👁️ *Pratinjau Data Terbaca: ${site.name}*\n` +
      `📊 *Total Karakter:* \`${site.cached_content.length}\` karakter\n` +
      `🕒 *Waktu Baca:* ${site.cached_at || "-"}\n\n` +
      (isLogin ? "⚠️ *PERINGATAN:* Konten yang terbaca di bawah mengarah ke halaman login. Anda disarankan untuk mengatur cookie sesi secara manual.\n\n" : "") +
      `\`\`\`\n${snippet}\n\`\`\`\n` +
      (hasMore ? `_... (Menampilkan 2.000 dari ${site.cached_content.length} karakter)_\n\n` : "\n") +
      `Gunakan tombol di bawah untuk tindakan selanjutnya:`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Tanya AI", callback_data: `mweb_ask_${site.id}` }],
            [{ text: "🍪 Atur Cookie / Sesi", callback_data: `mweb_setauth_${site.id}` }, { text: "🔗 Ubah URL Target", callback_data: `mweb_seturl_${site.id}` }],
            [{ text: "🔙 Kembali ke Detail", callback_data: `mweb_view_${site.id}` }]
          ]
        }
      }
    );
    return;
  }

  // Prompt Atur Cookie / Auth Sesi Manual
  if (data.startsWith("mweb_setauth_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const siteId = data.replace("mweb_setauth_", "");
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) return;

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(`admin_state_${userId}`, `awaiting_mweb_setauth_${siteId}`).run();

    await sendText(env, chatId,
      `🍪 *Atur Cookie / Sesi Login: ${site.name}*\n\n` +
      `Fitur ini berguna jika website menggunakan proteksi login khusus, CAPTCHA, atau Single Sign-On (SSO) yang sulit ditembus formulir otomatis.\n\n` +
      `📌 *Cara Mengambil Cookie dari Browser:*\n` +
      `1. Buka website di browser Chrome / Edge / Firefox dan login dengan akun Anda.\n` +
      `2. Buka DevTools (tekan \`F12\` atau Klik Kanan ➡️ Inspect ➡️ Tab **Application** / **Storage** ➡️ Cookies).\n` +
      `3. Atau pada tab **Network**, klik sembarang request dan salin isi header **\`Cookie\`** (misal: \`ci_session=...; PHPSESSID=...\`).\n\n` +
      `Kirimkan teks cookie atau Authorization header ke sini:\n\n` +
      `• Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  // Prompt Ubah URL Target
  if (data.startsWith("mweb_seturl_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const siteId = data.replace("mweb_seturl_", "");
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) return;

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(`admin_state_${userId}`, `awaiting_mweb_seturl_${siteId}`).run();

    await sendText(env, chatId,
      `🔗 *Ubah URL Target Data: ${site.name}*\n\n` +
      `URL Target saat ini: \`${site.url}\`\n\n` +
      `Silakan kirimkan alamat URL halaman spesifik yang memuat tabel / data yang ingin dibaca bot (misal: halaman rekap absensi, daftar siswa, pengumuman, dll).\n\n` +
      `_Contoh:_\n` +
      `\`https://sekolah.sch.id/absensi/rekap-kehadiran-hari-ini\`\n\n` +
      `• Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  // Tanya Semua Website Sekaligus (AI)
  if (data === "mweb_ask_all") {
    const sites = await getAllManagedWebsites(env);
    if (!sites || sites.length === 0) {
      await answerCallback(env, query.id, "Belum ada website yang didaftarkan!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, 'awaiting_mweb_query_all')
      ON CONFLICT(key) DO UPDATE SET value='awaiting_mweb_query_all'
    `).bind(`admin_state_${userId}`).run();

    await sendText(env, chatId,
      `💬 *Tanya Data Semua Website (${sites.length} Website Terdaftar)*\n\n` +
      `AI Gemini akan membaca dan menganalisis data dari **seluruh website** sekaligus:\n` +
      sites.map(s => `• *${s.name}*`).join("\n") + "\n\n" +
      `Silakan ketik pertanyaan atau data apa yang ingin Anda cari:\n` +
      `• _Contoh:_ "Rangkum data penting dan status terbaru dari semua sistem"\n` +
      `• _Contoh:_ "Bandingkan informasi antara web A dan web B"\n\n` +
      `Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  // Tanya Data Website (AI)
  if (data.startsWith("mweb_ask_")) {
    const siteId = data.replace("mweb_ask_", "");
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) {
      await answerCallback(env, query.id, "Website tidak ditemukan!", true);
      return;
    }
    const isAllowed = admin || isUserAllowedForWebsite(site, userId, null);
    if (!isAllowed) {
      await answerCallback(env, query.id, "⛔ Akses ditolak: Anda belum diizinkan oleh Admin bot untuk melihat data website ini!", true);
      return;
    }
    await answerCallback(env, query.id);
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(`admin_state_${userId}`, `awaiting_mweb_query_${siteId}`).run();

    await sendText(env, chatId,
      `💬 *Tanya Data Website: ${site.name}*\n\n` +
      `Ditenagai oleh **Google Gemini AI** yang membaca seluruh isi data website ini.\n\n` +
      `Silakan ketik pertanyaan atau permintaan data yang Anda inginkan:\n` +
      `• _Contoh:_ "Berapa jumlah siswa yang sudah terdaftar?"\n` +
      `• _Contoh:_ "Rangkum pengumuman penting terbaru"\n` +
      `• _Contoh:_ "Tampilkan jadwal yang masih aktif"\n\n` +
      `Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  // Uji Cepat Live Fetch Real-Time
  if (data.startsWith("mweb_testlive_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    const siteId = data.replace("mweb_testlive_", "");
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) return;

    await answerCallback(env, query.id, "Sedang menguji Live Fetch...", false);
    await sendText(env, chatId, `⚡ *Menguji Live Fetch Real-Time:* \`${site.name}\`...\nBot sedang mengambil data langsung dari API dan database website saat ini.`);

    const liveRes = await performRealtimeLiveFetch(site, "siswa guru tagihan piket kelas mapel", env);
    if (liveRes) {
      await sendText(env, chatId,
        `✅ *Uji Live Fetch Berhasil!*\n\n` +
        `Data live langsung diambil dari database server website:\n\n` +
        `${liveRes.slice(0, 3000)}\n\n` +
        `_... Sistem Live Fetch bekerja optimal dan siap menjawab pertanyaan Anda secara langsung._`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "💬 Tanya AI Sekarang", callback_data: `mweb_ask_${site.id}` }],
              [{ text: "🔙 Kembali ke Detail", callback_data: `mweb_view_${site.id}` }]
            ]
          }
        }
      );
    } else {
      await sendText(env, chatId,
        `⚠️ *Uji Live Fetch:* Belum ada endpoint API yang cocok langsung dengan kata kunci uji coba, atau website merespons konten statis. AI tetap dapat membaca konten dari sinkronisasi utama.`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔙 Kembali ke Detail", callback_data: `mweb_view_${site.id}` }]
            ]
          }
        }
      );
    }
    return;
  }

  // Pintasan Pertanyaan Cepat (Quick Query)
  if (data.startsWith("mweb_quick_")) {
    const parts = data.replace("mweb_quick_", "").split("_");
    const siteId = parts[0];
    const topic = parts[1];
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) return;

    const isAllowed = admin || isUserAllowedForWebsite(site, userId, null);
    if (!isAllowed) {
      await answerCallback(env, query.id, "⛔ Akses Ditolak!", true);
      return;
    }

    let promptQuery = "";
    if (topic === "guru") promptQuery = "Tampilkan ringkasan lengkap data guru, staff, dan jabatan struktural yang terdaftar";
    else if (topic === "siswa") promptQuery = "Tampilkan ringkasan data siswa, jumlah per kelas, dan status keaktifan murid";
    else if (topic === "tagihan") promptQuery = "Tampilkan ringkasan tagihan pembayaran siswa, nominal, dan status pembayaran";
    else if (topic === "piket") promptQuery = "Siapa saja guru yang bertugas piket hari ini dan apa saja rincian tugasnya?";
    else promptQuery = "Rangkum data penting terbaru dari website ini";

    await answerCallback(env, query.id, `Memproses ${topic}...`);
    await sendText(env, chatId, `⏳ *Mengambil live data & menganalisis dengan AI Gemini...*\nTopik: *${promptQuery}*`, { parse_mode: "Markdown" });

    const askerName = query.from?.first_name || "Admin";
    const aiAnswer = await askAiAboutWebsite(env, site, promptQuery, askerName);

    await sendText(env, chatId,
      `🌐 *Data Website: ${site.name} (Live Sync)*\n` +
      `📌 *Topik:* "${promptQuery}"\n\n` +
      `🤖 *Jawaban AI Gemini:*\n\n` +
      `${aiAnswer}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Tanya Pertanyaan Lain", callback_data: `mweb_ask_${site.id}` }],
            [{ text: "🔙 Kembali ke Detail Web", callback_data: `mweb_view_${site.id}` }]
          ]
        }
      }
    );
    return;
  }

  // Edit Akun / Sandi Login Website
  if (data.startsWith("mweb_edit_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const siteId = data.replace("mweb_edit_", "");
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) return;

    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(`admin_state_${userId}`, `awaiting_mweb_edit_${siteId}`).run();

    await sendText(env, chatId,
      `✏️ *Edit Akun & Kredensial Website: ${site.name}*\n\n` +
      `Username saat ini: \`${site.username || "-"}\`\n` +
      `Login URL saat ini: \`${site.login_url || "-"}\`\n\n` +
      `Kirimkan data akun baru dengan format:\n` +
      `\`<Username/Email> | <Password>\`\n\n` +
      `Atau jika ingin mengubah URL Login sekaligus:\n` +
      `\`<URL Login> | <Username/Email> | <Password>\`\n\n` +
      `_Contoh:_\n` +
      `\`adminweb@gmail.com | SandiBaru123\`\n\n` +
      `Ketik /cancel untuk membatalkan.`
    );
    return;
  }

  // Kelola Izin Pengguna
  if (data.startsWith("mweb_users_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const siteId = data.replace("mweb_users_", "");
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) return;

    const rawUsers = typeof site.allowed_users === "string" ? JSON.parse(site.allowed_users || "[]") : (site.allowed_users || []);
    let userListText = rawUsers.length === 0 ? "⚠️ _Belum ada pengguna tambahan (hanya Admin yang bisa mengakses)_" : rawUsers.map((u, i) => `${i + 1}. \`${u}\``).join("\n");

    const userButtons = [];
    for (const u of rawUsers) {
      const label = u.startsWith("62") ? `📱 +${u}` : `🆔 ${u}`;
      userButtons.push([{ text: `❌ Hapus: ${label}`, callback_data: `mweb_rmu_${site.id}_${encodeURIComponent(u)}` }]);
    }
    userButtons.push([
      { text: "➕ Tambah ID / Nomor", callback_data: `mweb_adduser_${site.id}` },
      { text: "👤 Tambahkan Akun Saya", callback_data: `mweb_addself_${site.id}` }
    ]);
    if (rawUsers.length > 0) {
      userButtons.push([{ text: "🗑️ Reset Semua Izin", callback_data: `mweb_resetusers_${site.id}` }]);
    }
    userButtons.push([{ text: "🔙 Kembali ke Detail Web", callback_data: `mweb_view_${site.id}` }]);

    await sendText(env, chatId,
      `🔐 *Kelola Izin Pengguna: ${site.name}*\n\n` +
      `Pengguna yang terdaftar di sini dapat meminta dan menanyakan data dari website ini melalui Telegram atau WhatsApp.\n\n` +
      `📋 *Daftar Pengguna Berizin Saat Ini:*\n${userListText}\n\n` +
      `_Klik tombol silang merah di bawah untuk mencabut izin pengguna tertentu, atau tombol tambah untuk memasukkan akun baru._`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: userButtons }
      }
    );
    return;
  }

  // Tambahkan Diri Sendiri ke Izin Pengguna
  if (data.startsWith("mweb_addself_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    const siteId = data.replace("mweb_addself_", "");
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) return;

    const currentUsers = typeof site.allowed_users === "string" ? JSON.parse(site.allowed_users || "[]") : (site.allowed_users || []);
    const myIdStr = String(userId);
    if (!currentUsers.includes(myIdStr)) {
      currentUsers.push(myIdStr);
      await env.DB.prepare("UPDATE managed_websites SET allowed_users=?, updated_at=datetime('now') WHERE id=?")
        .bind(JSON.stringify(currentUsers), siteId).run();
      await answerCallback(env, query.id, "ID Telegram Anda berhasil didaftarkan!", true);
    } else {
      await answerCallback(env, query.id, "ID Anda sudah terdaftar!", true);
    }
    const refreshedSite = await getManagedWebsiteById(env, siteId);
    const rawUsers = typeof refreshedSite.allowed_users === "string" ? JSON.parse(refreshedSite.allowed_users || "[]") : (refreshedSite.allowed_users || []);
    let userListText = rawUsers.length === 0 ? "⚠️ _Belum ada pengguna tambahan (hanya Admin yang bisa mengakses)_" : rawUsers.map((u, i) => `${i + 1}. \`${u}\``).join("\n");
    const userButtons = [];
    for (const u of rawUsers) {
      const label = u.startsWith("62") ? `📱 +${u}` : `🆔 ${u}`;
      userButtons.push([{ text: `❌ Hapus: ${label}`, callback_data: `mweb_rmu_${refreshedSite.id}_${encodeURIComponent(u)}` }]);
    }
    userButtons.push([
      { text: "➕ Tambah ID / Nomor", callback_data: `mweb_adduser_${refreshedSite.id}` },
      { text: "👤 Tambahkan Akun Saya", callback_data: `mweb_addself_${refreshedSite.id}` }
    ]);
    if (rawUsers.length > 0) userButtons.push([{ text: "🗑️ Reset Semua Izin", callback_data: `mweb_resetusers_${refreshedSite.id}` }]);
    userButtons.push([{ text: "🔙 Kembali ke Detail Web", callback_data: `mweb_view_${refreshedSite.id}` }]);

    await sendText(env, chatId,
      `🔐 *Kelola Izin Pengguna: ${refreshedSite.name}*\n\n` +
      `📋 *Daftar Pengguna Berizin Saat Ini:*\n${userListText}\n\n` +
      `_Klik tombol silang merah di bawah untuk mencabut izin pengguna tertentu, atau tombol tambah untuk memasukkan akun baru._`,
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: userButtons } }
    );
    return;
  }

  // Hapus Satu Pengguna dari Izin
  if (data.startsWith("mweb_rmu_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    const rest = data.replace("mweb_rmu_", "");
    const firstUnderscore = rest.indexOf("_");
    const siteId = rest.slice(0, firstUnderscore);
    const targetUser = decodeURIComponent(rest.slice(firstUnderscore + 1));

    const site = await getManagedWebsiteById(env, siteId);
    if (!site) return;

    let currentUsers = typeof site.allowed_users === "string" ? JSON.parse(site.allowed_users || "[]") : (site.allowed_users || []);
    currentUsers = currentUsers.filter(u => u !== targetUser);

    await env.DB.prepare("UPDATE managed_websites SET allowed_users=?, updated_at=datetime('now') WHERE id=?")
      .bind(JSON.stringify(currentUsers), siteId).run();

    await answerCallback(env, query.id, `Izin ${targetUser} berhasil dihapus!`, true);

    const refreshedSite = await getManagedWebsiteById(env, siteId);
    const rawUsers = typeof refreshedSite.allowed_users === "string" ? JSON.parse(refreshedSite.allowed_users || "[]") : (refreshedSite.allowed_users || []);
    let userListText = rawUsers.length === 0 ? "⚠️ _Belum ada pengguna tambahan (hanya Admin yang bisa mengakses)_" : rawUsers.map((u, i) => `${i + 1}. \`${u}\``).join("\n");
    const userButtons = [];
    for (const u of rawUsers) {
      const label = u.startsWith("62") ? `📱 +${u}` : `🆔 ${u}`;
      userButtons.push([{ text: `❌ Hapus: ${label}`, callback_data: `mweb_rmu_${refreshedSite.id}_${encodeURIComponent(u)}` }]);
    }
    userButtons.push([
      { text: "➕ Tambah ID / Nomor", callback_data: `mweb_adduser_${refreshedSite.id}` },
      { text: "👤 Tambahkan Akun Saya", callback_data: `mweb_addself_${refreshedSite.id}` }
    ]);
    if (rawUsers.length > 0) userButtons.push([{ text: "🗑️ Reset Semua Izin", callback_data: `mweb_resetusers_${refreshedSite.id}` }]);
    userButtons.push([{ text: "🔙 Kembali ke Detail Web", callback_data: `mweb_view_${refreshedSite.id}` }]);

    await sendText(env, chatId,
      `🔐 *Kelola Izin Pengguna: ${refreshedSite.name}*\n\n` +
      `📋 *Daftar Pengguna Berizin Saat Ini:*\n${userListText}\n\n` +
      `_Klik tombol silang merah di bawah untuk mencabut izin pengguna tertentu, atau tombol tambah untuk memasukkan akun baru._`,
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: userButtons } }
    );
    return;
  }

  // Prompt Tambah Pengguna Berizin
  if (data.startsWith("mweb_adduser_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    await answerCallback(env, query.id);
    const siteId = data.replace("mweb_adduser_", "");
    await env.DB.prepare(`
      INSERT INTO settings(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).bind(`admin_state_${userId}`, `awaiting_mweb_adduser_${siteId}`).run();

    await sendText(env, chatId,
      "➕ *Tambah Pengguna Berizin*\n\n" +
      "Silakan kirimkan **ID Telegram** (contoh: `1200723476`) atau **Nomor WhatsApp** (contoh: `6285318766057`) yang ingin Anda izinkan untuk mengakses data website ini.\n\n" +
      "Bisa kirim beberapa nomor/ID sekaligus dipisahkan koma atau spasi.\n\n" +
      "Ketik /cancel untuk membatalkan."
    );
    return;
  }

  // Reset Semua Izin Pengguna
  if (data.startsWith("mweb_resetusers_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    const siteId = data.replace("mweb_resetusers_", "");
    await env.DB.prepare("UPDATE managed_websites SET allowed_users='[]', updated_at=datetime('now') WHERE id=?").bind(siteId).run();
    await answerCallback(env, query.id, "Daftar izin pengguna telah direset!", true);
    await sendManagedWebsiteDetail(env, chatId, siteId);
    return;
  }

  // Hapus Website Terkelola
  if (data.startsWith("mweb_del_")) {
    if (!admin) {
      await answerCallback(env, query.id, "⚠️ Khusus administrator!", true);
      return;
    }
    const siteId = data.replace("mweb_del_", "");
    await deleteManagedWebsite(env, siteId);
    await answerCallback(env, query.id, "Website berhasil dihapus!", true);
    await sendAdminManagedWebsitesMenu(env, chatId);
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

  await answerCallback(env, query.id);
}

async function handleMessage(env, message) {
  if (!message?.from || message.from.is_bot) return;
  const chatId = message.chat.id;
  const userId = String(message.from.id);
  const user = await ensureUser(env, message.from);
  const admin = isAdmin(env, userId) || (await isUserAdmin(env, userId));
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
        reply_markup: { remove_keyboard: true }
      }
    );
    return;
  }

  if (text === "❌ Batalkan Kirim Lokasi") {
    await sendText(env, chatId, "Pengiriman lokasi dibatalkan.", {
      reply_markup: { remove_keyboard: true }
    });
    return;
  }

  // Handle interaktif tanya data website AI untuk admin dan pengguna berizin
  const userStateRow = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
    .bind(`admin_state_${userId}`).first();
  const userState = userStateRow?.value;

  if (userState && userState.startsWith("awaiting_mweb_query_")) {
    await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
    if (text === "/cancel" || text === "❌ Batal" || text.toLowerCase() === "batal") {
      await sendText(env, chatId, "Pertanyaan data website dibatalkan.");
      return;
    }
    const target = userState.replace("awaiting_mweb_query_", "");
    if (target === "all") {
      const sites = await getAllManagedWebsites(env);
      if (!sites || sites.length === 0) {
        await sendText(env, chatId, "❌ Belum ada website yang didaftarkan.");
        return;
      }
      const allowedSites = admin ? sites : sites.filter(s => isUserAllowedForWebsite(s, userId, null));
      if (allowedSites.length === 0) {
        await sendText(env, chatId, "⛔ Akses Ditolak: Anda belum diizinkan oleh Admin bot untuk mengakses website terdaftar.");
        return;
      }

      await sendText(env, chatId, `⏳ *Menganalisis data dari ${allowedSites.length} website dengan AI Gemini...*\nHarap tunggu beberapa detik.`, { parse_mode: "Markdown" });
      const askerName = message.from?.first_name || "Pengguna";
      const aiAnswer = await askAiAboutAllWebsites(env, allowedSites, text, askerName);

      await sendText(env, chatId,
        `🌐 *Data Terintegrasi Semua Website (${allowedSites.length} Website)*\n` +
        `❓ *Pertanyaan:* "${text}"\n\n` +
        `🤖 *Jawaban AI Gemini:*\n\n` +
        `${aiAnswer}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "💬 Tanya Semua Lagi", callback_data: "mweb_ask_all" }],
              admin ? [{ text: "⚙️ Kelola Website", callback_data: "menu_managed_web" }] : [{ text: "🔙 Menu Utama", callback_data: "menu_home" }]
            ]
          }
        }
      );
      return;
    }

    const siteId = target;
    const site = await getManagedWebsiteById(env, siteId);
    if (!site) {
      await sendText(env, chatId, "❌ Website tidak ditemukan.");
      return;
    }
    const isAllowed = admin || isUserAllowedForWebsite(site, userId, null);
    if (!isAllowed) {
      await sendText(env, chatId, "⛔ Akses Ditolak: Anda belum diizinkan oleh Admin bot untuk mengakses data website ini.");
      return;
    }

    await sendText(env, chatId, `⏳ *Menganalisis data ${site.name} dengan AI Gemini...*\nHarap tunggu beberapa detik.`, { parse_mode: "Markdown" });
    const askerName = message.from?.first_name || "Pengguna";
    const aiAnswer = await askAiAboutWebsite(env, site, text, askerName);

    await sendText(env, chatId,
      `🌐 *Data Website: ${site.name}*\n` +
      `❓ *Pertanyaan:* "${text}"\n\n` +
      `🤖 *Jawaban AI Gemini:*\n\n` +
      `${aiAnswer}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Tanya Lagi", callback_data: `mweb_ask_${site.id}` }],
            admin ? [{ text: "⚙️ Kelola Website", callback_data: `mweb_view_${site.id}` }] : [{ text: "🔙 Menu Utama", callback_data: "menu_home" }]
          ]
        }
      }
    );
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
        if (newPass.length < 4) {
          await sendText(env, chatId, "❌ Sandi minimal 4 karakter.\nKetik /setpass lagi untuk mencoba.");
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
          `🔑 *Sandi Baru:* \`${newPass}\`\n\n` +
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

    if (adminState === "awaiting_mweb_add") {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const parts = text.split("|").map(p => p.trim());
        if (parts.length < 2) {
          await sendText(env, chatId,
            "❌ Format tidak sesuai.\n\n" +
            "Gunakan format:\n" +
            "• Public: `<Nama Web> | <URL Target>`\n" +
            "• Dengan Login: `<Nama Web> | <URL Target> | <URL Login> | <Username> | <Password>`\n\n" +
            "Ketik /webai untuk mengulang.",
            { parse_mode: "Markdown" }
          );
          return;
        }

        const name = parts[0];
        let url = parts[1];
        if (!/^https?:\/\//i.test(url)) url = "https://" + url;

        let loginUrl = "";
        let username = "";
        let password = "";
        let authType = "none";

        if (parts.length >= 5) {
          loginUrl = parts[2];
          if (loginUrl && !/^https?:\/\//i.test(loginUrl)) loginUrl = "https://" + loginUrl;
          username = parts[3];
          password = parts.slice(4).join("|").trim();
          authType = "form";
        } else if (parts.length === 4) {
          loginUrl = url;
          username = parts[2];
          password = parts[3];
          authType = "form";
        }

        const siteId = "site_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
        const newSite = {
          id: siteId,
          name,
          url,
          login_url: loginUrl,
          username,
          password,
          auth_type: authType,
          allowed_users: "[]",
          cached_content: "",
          cached_summary: "",
          cached_at: ""
        };

        await saveManagedWebsite(env, newSite);

        await sendText(env, chatId,
          `✅ *Website Berhasil Didaftarkan!*\n\n` +
          `🌐 *Nama:* ${name}\n` +
          `🔗 *URL Target:* ${url}\n` +
          `${loginUrl ? `🔐 *Login URL:* ${loginUrl}\n👤 *Username:* \`${username}\`\n` : `🔓 *Tipe:* Akses Publik (Tanpa Login)\n`}\n` +
          `⏳ Sedang melakukan pembacaan data awal (sinkronisasi)...`,
          { parse_mode: "Markdown" }
        );

        // Initial scrape
        const scrapeRes = await scrapeManagedWebsite(newSite, env);
        if (scrapeRes.ok) {
          await env.DB.prepare(`
            UPDATE managed_websites 
            SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
            WHERE id=?
          `).bind(scrapeRes.content, scrapeRes.cookies || null, siteId).run();

          await sendText(env, chatId,
            `🎉 *Data Website Berhasil Dibaca & Disimpan!*\n\n` +
            `📄 Total Data Terbaca: \`${scrapeRes.content.length}\` karakter.\n\n` +
            `Kini Anda dan pengguna yang diizinkan dapat meminta informasi atau bertanya seputar data website ini via perintah:\n` +
            `👉 \`/tanyaweb ${name} <pertanyaan>\`\n` +
            `Atau gunakan tombol menu di bawah:`,
            { parse_mode: "Markdown" }
          );
        } else {
          await sendText(env, chatId,
            `⚠️ *Catatan Sinkronisasi Awal:*\n` +
            `Gagal membaca konten otomatis: ${scrapeRes.error}\n` +
            `Anda tetap bisa memperbarui atau mencoba sinkronisasi ulang nanti melalui detail website.`,
            { parse_mode: "Markdown" }
          );
        }

        await sendManagedWebsiteDetail(env, chatId, siteId);
        return;
      }
    }

    if (adminState && adminState.startsWith("awaiting_mweb_adduser_")) {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const siteId = adminState.replace("awaiting_mweb_adduser_", "");
        const site = await getManagedWebsiteById(env, siteId);
        if (!site) {
          await sendText(env, chatId, "❌ Website tidak ditemukan.");
          return;
        }

        const rawTokens = text.split(/[\s,\n]+/).map(t => t.trim()).filter(Boolean);
        if (rawTokens.length === 0) {
          await sendText(env, chatId, "⚠️ Tidak ada ID atau nomor yang dimasukkan.");
          await sendManagedWebsiteDetail(env, chatId, siteId);
          return;
        }

        const currentUsers = typeof site.allowed_users === "string" 
          ? JSON.parse(site.allowed_users || "[]") 
          : (site.allowed_users || []);

        const addedList = [];
        for (const token of rawTokens) {
          let clean = token.replace(/[^0-9]/g, "");
          if (clean.startsWith("08")) clean = "628" + clean.slice(2);
          const finalVal = clean.length >= 8 ? clean : token;
          if (!currentUsers.includes(finalVal)) {
            currentUsers.push(finalVal);
            addedList.push(finalVal);
          }
        }

        await env.DB.prepare(`
          UPDATE managed_websites 
          SET allowed_users=?, updated_at=datetime('now') 
          WHERE id=?
        `).bind(JSON.stringify(currentUsers), siteId).run();

        await sendText(env, chatId,
          `✅ *Pengguna Berizin Berhasil Ditambahkan!*\n\n` +
          `🌐 *Website:* ${site.name}\n` +
          `👥 *Ditambahkan (${addedList.length}):* ${addedList.map(u => `\`${u}\``).join(", ") || "(Sudah terdaftar sebelumnya)"}\n` +
          `📋 *Total Pengguna Berizin:* ${currentUsers.length} pengguna\n\n` +
          `Kini pengguna-pengguna di atas dapat bertanya dan meminta data dari website ini melalui Telegram atau WhatsApp.`,
          { parse_mode: "Markdown" }
        );
        await sendManagedWebsiteDetail(env, chatId, siteId);
        return;
      }
    }

    if (adminState && adminState.startsWith("awaiting_mweb_setauth_")) {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const siteId = adminState.replace("awaiting_mweb_setauth_", "");
        const site = await getManagedWebsiteById(env, siteId);
        if (!site) {
          await sendText(env, chatId, "❌ Website tidak ditemukan.");
          return;
        }

        const inputAuth = text.trim();
        let cookieVal = inputAuth;
        let authHeaderVal = "";
        if (inputAuth.toLowerCase().startsWith("bearer ")) {
          authHeaderVal = inputAuth;
          cookieVal = "";
        } else if (inputAuth.toLowerCase().startsWith("cookie:")) {
          cookieVal = inputAuth.slice(7).trim();
        }

        await env.DB.prepare(`
          UPDATE managed_websites 
          SET auth_cookie=?, auth_headers=?, updated_at=datetime('now')
          WHERE id=?
        `).bind(cookieVal || null, authHeaderVal || null, siteId).run();

        await sendText(env, chatId, `✅ *Kredensial Sesi Tersimpan!*\n\nSedang menguji sinkronisasi data dari \`${site.url}\` dengan sesi baru...`, { parse_mode: "Markdown" });

        const updatedSite = await getManagedWebsiteById(env, siteId);
        const scrapeRes = await scrapeManagedWebsite(updatedSite, env);
        if (scrapeRes.ok) {
          await env.DB.prepare(`
            UPDATE managed_websites 
            SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
            WHERE id=?
          `).bind(scrapeRes.content, scrapeRes.cookies || null, siteId).run();

          const isLogin = scrapeRes.content.includes("Sesi Login Belum Terbuka");
          await sendText(env, chatId,
            isLogin
              ? `⚠️ *Sinkronisasi Selesai tapi Masih Mengarah ke Login*\n\nTotal Karakter: \`${scrapeRes.content.length}\`\nPastikan cookie yang disalin masih aktif dan belum kedaluwarsa.`
              : `🎉 *Sinkronisasi Data Berhasil!*\n\nData terbaca: \`${scrapeRes.content.length}\` karakter.\nBot kini dapat membaca dan menjawab pertanyaan berdasarkan data website ini!`,
            { parse_mode: "Markdown" }
          );
        } else {
          await sendText(env, chatId, `❌ Gagal membaca konten: ${scrapeRes.error}`);
        }

        await sendManagedWebsiteDetail(env, chatId, siteId);
        return;
      }
    }

    if (adminState && adminState.startsWith("awaiting_mweb_seturl_")) {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const siteId = adminState.replace("awaiting_mweb_seturl_", "");
        const site = await getManagedWebsiteById(env, siteId);
        if (!site) {
          await sendText(env, chatId, "❌ Website tidak ditemukan.");
          return;
        }

        let newUrl = text.trim();
        if (!/^https?:\/\//i.test(newUrl)) newUrl = "https://" + newUrl;

        await env.DB.prepare(`
          UPDATE managed_websites 
          SET url=?, updated_at=datetime('now')
          WHERE id=?
        `).bind(newUrl, siteId).run();

        await sendText(env, chatId, `✅ *URL Target Diperbarui ke:*\n\`${newUrl}\`\n\nSedang membaca data dari URL baru...`, { parse_mode: "Markdown" });

        const updatedSite = await getManagedWebsiteById(env, siteId);
        const scrapeRes = await scrapeManagedWebsite(updatedSite, env);
        if (scrapeRes.ok) {
          await env.DB.prepare(`
            UPDATE managed_websites 
            SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
            WHERE id=?
          `).bind(scrapeRes.content, scrapeRes.cookies || null, siteId).run();

          await sendText(env, chatId,
            `🎉 *Data Berhasil Dibaca dari URL Baru!*\n\nTotal Data: \`${scrapeRes.content.length}\` karakter.`,
            { parse_mode: "Markdown" }
          );
        } else {
          await sendText(env, chatId, `⚠️ Catatan: ${scrapeRes.error}`);
        }

        await sendManagedWebsiteDetail(env, chatId, siteId);
        return;
      }
    }

    if (adminState && adminState.startsWith("awaiting_mweb_edit_")) {
      if (text.startsWith("/")) {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
      } else {
        await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(`admin_state_${userId}`).run();
        const siteId = adminState.replace("awaiting_mweb_edit_", "");
        const site = await getManagedWebsiteById(env, siteId);
        if (!site) {
          await sendText(env, chatId, "❌ Website tidak ditemukan.");
          return;
        }

        const parts = text.split("|").map(p => p.trim());
        let newLoginUrl = site.login_url;
        let newUsername = site.username;
        let newPassword = site.password;

        if (parts.length >= 3) {
          newLoginUrl = parts[0];
          newUsername = parts[1];
          newPassword = parts.slice(2).join("|").trim();
        } else if (parts.length === 2) {
          newUsername = parts[0];
          newPassword = parts[1];
        } else {
          await sendText(env, chatId, "❌ Format tidak sesuai. Kirim: `<username> | <password>` atau `<url_login> | <username> | <password>`");
          await sendManagedWebsiteDetail(env, chatId, siteId);
          return;
        }

        await env.DB.prepare(`
          UPDATE managed_websites 
          SET login_url=?, username=?, password=?, auth_type='form', updated_at=datetime('now')
          WHERE id=?
        `).bind(newLoginUrl, newUsername, newPassword, siteId).run();

        await sendText(env, chatId, `✅ *Kredensial Akun Diperbarui!*\n\nSedang menguji koneksi & login ke \`${site.url}\`...`, { parse_mode: "Markdown" });

        const updatedSite = await getManagedWebsiteById(env, siteId);
        const testCookie = await ensureAuthenticatedSessionCookie(updatedSite, env, true);
        if (testCookie) {
          await sendText(env, chatId, `🎉 *Login Berhasil!*\nSesi cookies baru telah otomatis didapatkan dan disimpan.`);
        } else {
          await sendText(env, chatId, `⚠️ *Peringatan:* Bot belum berhasil mendapatkan cookies dari kredensial baru. Periksa kembali username/password.`);
        }

        await sendManagedWebsiteDetail(env, chatId, siteId);
        return;
      }
    }
  }

  // Tampilkan Menu Utama Modern
  const lowerText = text.toLowerCase();
  if (text.startsWith("/start") || lowerText === "menu" || lowerText === "/menu") {
    await sendStartMenu(env, chatId, user, admin);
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

  // Khusus Admin: Penanganan Unggah Dokumen / Arsip Apapun
  if (admin && (message.document || message.audio || message.video || message.photo || message.voice)) {
    const caption = (message.caption || "").trim();
    const isExplicitArchive = caption.startsWith("/arsip") || caption.startsWith("/simpan") || caption.startsWith("/dokumen");
    const doc = message.document;
    const mime = doc?.mime_type || "";
    const isPdf = mime === "application/pdf";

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
    await sendText(env, chatId,
      `🔑 *Status API Key Gemini*\n\n` +
      `• Key aktif: \`${maskKey(currentKey)}\`\n` +
      `• Sumber: ${isCustom ? "Kustom (Database D1)" : "Default (Cloudflare Secret)"}\n` +
      `• Model: ${env.GEMINI_MODEL || "gemini-3.8-flash"}\n` +
      `• Portal: https://aistudio.google.com/\n\n` +
      `Gunakan /setkey untuk mengganti atau /resetkey untuk kembali ke default.`,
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

  if (text.startsWith("/resetkey") || text.startsWith("/delkey")) {
    if (!admin) {
      await sendText(env, chatId, `Perintah ini khusus administrator.\nID Telegram Anda: ${userId}`);
      return;
    }
    await env.DB.prepare("DELETE FROM settings WHERE key='gemini_api_key'").run();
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
      if (newPass.length < 4) {
        await sendText(env, chatId, "❌ Sandi minimal 4 karakter. Contoh: /setpass rahasia123");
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
        `🔑 *Sandi Baru:* \`${newPass}\`\n\n` +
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
      "Silakan kirimkan sandi baru untuk akun administrator (minimal 4 karakter).\n\n" +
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
        "Contoh:\n`/claimadmin Muhdir@1200723476`"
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
    await sendText(env, chatId, "Riwayat percakapan aktif sudah direset. Memori jangka panjang tetap tersimpan. Gunakan /forget untuk menghapusnya.");
    return;
  }
  if (text.startsWith("/forget")) {
    await env.DB.prepare("UPDATE users SET long_memory='' WHERE telegram_id=?").bind(userId).run();
    await sendText(env, chatId, "Memori jangka panjang akun ini telah dikosongkan.");
    return;
  }
  if (text.startsWith("/usage") || text.startsWith("/kuota")) {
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
        `• /getkuota : Statistik ringkasan seluruh pengguna`
      );
    } else if (effective.isUnlimited) {
      await sendText(env, chatId,
        `📊 *Status Kuota Pesan Anda:*\n\n` +
        `• Kuota Anda: 👑 **Khusus Unlimited (Tanpa Batas)**\n` +
        `• Pesan terkirim hari ini: ${count} pesan\n` +
        `• Zona waktu: ${tzMeta.flag} ${tzMeta.name}\n` +
        `• Status: Anda memiliki kuota khusus tanpa batas dari administrator.`
      );
    } else {
      const remaining = Math.max(0, effective.limit - count);
      const customTag = effective.isCustom ? " _(Kuota Khusus Personal)_" : "";
      await sendText(env, chatId,
        `📊 *Kuota Penggunaan Anda Hari Ini:*\n\n` +
        `• Terpakai: ${count}/${effective.limit} pesan${customTag}\n` +
        `• Sisa kuota: ${remaining} pesan\n` +
        `• Zona waktu: ${tzMeta.flag} ${tzMeta.name}\n` +
        `• Reset kuota: Setiap hari pukul 00:00 ${tzMeta.short}`
      );
    }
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
        "• *Cara Cepat:* Ketik `/claimadmin <sandi_admin>` langsung di sini (contoh: `/claimadmin Muhdir@1200723476`)\n" +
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

  // Perintah Kelola Akses Website AI (Web Intelligence)
  if (text.startsWith("/webai") || text === "/managedweb" || text === "/mweb") {
    if (!admin) {
      await sendText(env, chatId, `⚠️ Perintah kelola website AI ini khusus administrator.\nID Telegram Anda: \`${userId}\``);
      return;
    }
    await sendAdminManagedWebsitesMenu(env, chatId);
    return;
  }

  // Perintah Tanya Data Website AI
  if (text.startsWith("/tanyaweb")) {
    const rawRest = text.replace(/^\/tanyaweb(@\w+)?/i, "").trim();
    const sites = await getAllManagedWebsites(env);
    if (!sites || sites.length === 0) {
      await sendText(env, chatId, "ℹ️ Belum ada website yang didaftarkan ke sistem.\nHubungi administrator untuk mendaftarkan website.");
      return;
    }

    if (!rawRest) {
      const askButtons = sites.map(s => [{ text: `💬 Tanya ${s.name}`, callback_data: `mweb_ask_${s.id}` }]);
      if (sites.length > 1) {
        askButtons.unshift([{ text: "🌐 Tanya Semua Website Sekaligus", callback_data: "mweb_ask_all" }]);
      }
      await sendText(env, chatId,
        "💡 *Cara Menggunakan Perintah /tanyaweb:*\n\n" +
        "• *Tanya satu website:*\n`/tanyaweb <nama_website> <pertanyaan_anda>`\n\n" +
        "• *Tanya semua website sekaligus:*\n`/tanyaweb semua <pertanyaan_anda>`\n\n" +
        "_Contoh:_\n" +
        "`/tanyaweb APLIKASI ABSEN Siapa guru yang hadir hari ini?`\n" +
        "`/tanyaweb semua Rangkum data penting dan status sistem`\n\n" +
        `📋 *Website yang Tersedia:*\n` +
        sites.map(s => `• *${s.name}*`).join("\n"),
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: askButtons }
        }
      );
      return;
    }

    // 1. Cek apakah meminta tanya SEMUA website
    const isAskAll = /^(?:semua|all)\b/i.test(rawRest);
    if (isAskAll) {
      const queryQuestion = rawRest.replace(/^(?:semua|all)\s*/i, "").trim();
      const allowedSites = admin ? sites : sites.filter(s => isUserAllowedForWebsite(s, userId, null));
      if (allowedSites.length === 0) {
        await sendText(env, chatId, "⛔ Akses Ditolak: Anda belum diizinkan oleh Administrator untuk mengakses data website terdaftar.");
        return;
      }

      if (!queryQuestion) {
        await env.DB.prepare(`
          INSERT INTO settings(key, value) VALUES(?, 'awaiting_mweb_query_all')
          ON CONFLICT(key) DO UPDATE SET value='awaiting_mweb_query_all'
        `).bind(`admin_state_${userId}`).run();

        await sendText(env, chatId,
          `💬 *Tanya Data Semua Website (${allowedSites.length} Website)*\n\n` +
          `Silakan ketik pertanyaan Anda. AI Gemini akan membaca dan menganalisis seluruh data website secara terpadu!\n\n` +
          `Ketik /cancel untuk membatalkan.`,
          { parse_mode: "Markdown" }
        );
        return;
      }

      await sendText(env, chatId, `⏳ *Menganalisis data dari ${allowedSites.length} website dengan AI Gemini...*\nHarap tunggu beberapa detik.`, { parse_mode: "Markdown" });
      const askerName = message.from?.first_name || "Pengguna";
      const aiAnswer = await askAiAboutAllWebsites(env, allowedSites, queryQuestion, askerName);

      await sendText(env, chatId,
        `🌐 *Data Terintegrasi Semua Website (${allowedSites.length} Website)*\n` +
        `❓ *Pertanyaan:* "${queryQuestion}"\n\n` +
        `🤖 *Jawaban AI Gemini:*\n\n` +
        `${aiAnswer}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "💬 Tanya Semua Lagi", callback_data: "mweb_ask_all" }]
            ]
          }
        }
      );
      return;
    }

    let matchedSite = null;
    let queryQuestion = "";

    const sortedSites = [...sites].sort((a, b) => b.name.length - a.name.length);
    for (const site of sortedSites) {
      const siteNameLower = site.name.toLowerCase();
      if (rawRest.toLowerCase().startsWith(siteNameLower)) {
        matchedSite = site;
        queryQuestion = rawRest.slice(siteNameLower.length).trim();
        break;
      }
    }

    if (!matchedSite) {
      const firstToken = rawRest.split(/\s+/)[0];
      matchedSite = sites.find(s => s.name.toLowerCase().includes(firstToken.toLowerCase()) || s.id === firstToken);
      if (matchedSite) {
        queryQuestion = rawRest.slice(firstToken.length).trim();
      }
    }

    // Jika hanya ada 1 website dan pengguna tidak menyebut nama website, otomatis gunakan website tersebut
    if (!matchedSite && sites.length === 1) {
      matchedSite = sites[0];
      queryQuestion = rawRest;
    } else if (!matchedSite && sites.length > 1) {
      // Jika ada banyak website dan tidak ada nama spesifik yang cocok, baca seluruh website sekaligus!
      const allowedSites = admin ? sites : sites.filter(s => isUserAllowedForWebsite(s, userId, null));
      if (allowedSites.length === 0) {
        await sendText(env, chatId, "⛔ Akses Ditolak: Anda belum diizinkan oleh Administrator untuk mengakses data website terdaftar.");
        return;
      }
      await sendText(env, chatId, `⏳ *Menganalisis data dari ${allowedSites.length} website dengan AI Gemini...*\nHarap tunggu beberapa detik.`, { parse_mode: "Markdown" });
      const askerName = message.from?.first_name || "Pengguna";
      const aiAnswer = await askAiAboutAllWebsites(env, allowedSites, rawRest, askerName);

      await sendText(env, chatId,
        `🌐 *Data Terintegrasi Semua Website (${allowedSites.length} Website)*\n` +
        `❓ *Pertanyaan:* "${rawRest}"\n\n` +
        `🤖 *Jawaban AI Gemini:*\n\n` +
        `${aiAnswer}`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "💬 Tanya Semua Lagi", callback_data: "mweb_ask_all" }]
            ]
          }
        }
      );
      return;
    }

    // Cek izin akses pengguna
    const isAllowed = admin || isUserAllowedForWebsite(matchedSite, userId, null);
    if (!isAllowed) {
      await sendText(env, chatId,
        `⛔ *Akses Ditolak!*\n\nAnda belum diizinkan oleh Administrator untuk mengakses data website *${matchedSite.name}*.\nID Anda: \`${userId}\``,
        { parse_mode: "Markdown" }
      );
      return;
    }

    if (!queryQuestion) {
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES(?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(`admin_state_${userId}`, `awaiting_mweb_query_${matchedSite.id}`).run();

      await sendText(env, chatId,
        `💬 *Tanya Data Website: ${matchedSite.name}*\n\n` +
        `Silakan ketik pertanyaan atau data apa yang ingin Anda cari dari website ini:\n\n` +
        `Ketik /cancel untuk membatalkan.`,
        { parse_mode: "Markdown" }
      );
      return;
    }

    await sendText(env, chatId, `⏳ *Menganalisis data ${matchedSite.name} dengan AI Gemini...*\nHarap tunggu beberapa detik.`, { parse_mode: "Markdown" });
    const askerName = message.from?.first_name || "Pengguna";
    const aiAnswer = await askAiAboutWebsite(env, matchedSite, queryQuestion, askerName);

    await sendText(env, chatId,
      `🌐 *Data Website: ${matchedSite.name}*\n` +
      `❓ *Pertanyaan:* "${queryQuestion}"\n\n` +
      `🤖 *Jawaban AI Gemini:*\n\n` +
      `${aiAnswer}`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "💬 Tanya Lagi", callback_data: `mweb_ask_${matchedSite.id}` }]
          ]
        }
      }
    );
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
        headers: { "x-gateway-secret": config.secret || "multimedia-wa-secret-2026" }
      });
      const resJson = await resp.json();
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
  if (!await allowed(env, userId, admin, userTz)) {
    const effective = await getEffectiveUserLimit(env, userId);
    const tzMeta = TIMEZONE_OPTIONS[userTz] || { name: userTz, short: userTz };
    await sendText(env, chatId, user.is_blocked ? "Akses Anda dibatasi administrator." : `Kuota harian Anda (${effective.limit} pesan) telah habis. Coba lagi besok setelah reset harian pukul 00:00 ${tzMeta.short}.`);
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

    // Deteksi pertanyaan website secara alami (tanpa harus mengetik /tanyaweb)
    if (incoming.prompt && !incoming.media && !text.startsWith("/")) {
      const allManagedSites = await getAllManagedWebsites(env);
      if (allManagedSites && allManagedSites.length > 0) {
        const promptLower = incoming.prompt.toLowerCase();
        let matchedSiteForPrompt = null;
        for (const s of allManagedSites) {
          if (s.name && promptLower.includes(s.name.toLowerCase())) {
            matchedSiteForPrompt = s;
            break;
          }
        }
        const domainKeywordRegex = /\b(?:guru|staff|staf|siswa|murid|santri|tagihan|piket|absen|kehadiran|ketidakhadiran|mapel|mata\s+pelajaran|rombel|wali\s+kelas|nip|nis|nisn|spp|sps|biaya\s+sekolah|tahun\s+ajaran|jadwal\s+piket)\b/i;
        if (!matchedSiteForPrompt && domainKeywordRegex.test(promptLower)) {
          if (allManagedSites.length === 1) {
            matchedSiteForPrompt = allManagedSites[0];
          }
        }

        if (matchedSiteForPrompt) {
          const isAllowed = admin || isUserAllowedForWebsite(matchedSiteForPrompt, userId, null);
          if (isAllowed) {
            await telegram(env, "sendChatAction", { chat_id: chatId, action: "typing" });
            const askerName = message.from?.first_name || "Pengguna";
            const aiAnswer = await askAiAboutWebsite(env, matchedSiteForPrompt, incoming.prompt, askerName);

            await incrementUsage(env, userId, userTz);
            await saveMessage(env, userId, "user", incoming.prompt);
            await saveMessage(env, userId, "model", aiAnswer);

            await sendText(env, chatId,
              `🌐 *Data Website: ${matchedSiteForPrompt.name} (Live Sync)*\n` +
              `❓ *Pertanyaan:* "${incoming.prompt}"\n\n` +
              `🤖 *Jawaban AI Gemini:*\n\n` +
              `${aiAnswer}`,
              {
                parse_mode: "Markdown",
                reply_markup: {
                  inline_keyboard: [
                    [{ text: "💬 Tanya Lagi", callback_data: `mweb_ask_${matchedSiteForPrompt.id}` }]
                  ]
                }
              }
            );
            return;
          }
        }
      }
    }

    await telegram(env, "sendChatAction", { chat_id: chatId, action: "typing" });
    const history = await getHistory(env, userId);
    const userRole = await getUserRole(env, userId);
    const selectedRole = ROLE_CONFIG[userRole] || ROLE_CONFIG.general;

    const answer = await askGemini(env, {
      prompt: incoming.prompt,
      history,
      memory: user.long_memory || "",
      media: incoming.media,
      role: userRole,
      timezone: userTz
    });

    await incrementUsage(env, userId, userTz);
    await saveMessage(env, userId, "user", incoming.prompt || "[Lampiran media]");
    await saveMessage(env, userId, "model", answer);

    const formattedAnswer = userRole !== "general"
      ? `*${selectedRole.badge}*\n\n${answer}`
      : answer;

    await sendText(env, chatId, formattedAnswer);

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
      "Terjadi kendala saat memproses pesan. Silakan coba lagi nanti."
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

  <div class="panel">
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

  <!-- PANEL: KELOLA AKSES WEBSITE AI -->
  <div class="panel" style="border:1px solid #1e40af">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
      <div>
        <h3 style="margin:0 0 4px;color:#60a5fa">🌐 Kelola Akses Website AI (Web Intelligence)</h3>
        <p class="muted" style="margin:0;font-size:13px">Daftarkan akun login website apapun. Bot dapat membaca seluruh data otomatis dan menjawab pertanyaan ditenagai Google Gemini AI.</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        <button onclick="syncAllManagedWebsites()" style="width:auto;margin:0;background:#0284c7;font-size:12px;padding:6px 12px">🔄 Sinkronkan Semua</button>
        <div id="mwebStatsBadge" class="badge badge-blue">Memuat...</div>
      </div>
    </div>

    <!-- FORM TAMBAH / EDIT WEBSITE AI -->
    <div style="background:#0f172a;border:1px solid #263451;padding:16px;border-radius:12px;margin-bottom:18px">
      <h4 id="mwebFormTitle" style="margin:0 0 10px;font-size:14px;color:#38bdf8">➕ Tambah Akses Website AI Baru</h4>
      <div class="grid-2" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Nama / Label Website *</label>
          <input id="mwebName" placeholder="Contoh: APLIKASI ABSEN / Dashboard ABM" />
        </div>
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">URL Target (Dashboard / Halaman Data) *</label>
          <input id="mwebUrl" placeholder="https://www.smaamanah.xyz/dashboard" />
        </div>
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">URL Login (Jika Membutuhkan Login)</label>
          <input id="mwebLoginUrl" placeholder="https://www.smaamanah.xyz/login" />
        </div>
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Username / Email / NIP Login</label>
          <input id="mwebUsername" placeholder="operator@sekolah.sch.id" />
        </div>
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Password / Sandi Akun</label>
          <input id="mwebPassword" type="password" placeholder="Sandi akun website..." />
        </div>
        <div>
          <label style="display:block;margin-bottom:4px;font-size:12px;color:#94a3b8">Deskripsi / Catatan Tambahan</label>
          <input id="mwebDescription" placeholder="Data siswa, guru, tagihan, dan piket" />
        </div>
      </div>
      <input type="hidden" id="mwebEditId" value="" />
      <div style="display:flex;gap:10px;align-items:center">
        <button id="btnSaveMweb" onclick="saveManagedWebsiteFromForm()" style="background:#059669;font-weight:600;flex:1">💾 Simpan Akses Website</button>
        <button id="btnCancelEditMweb" onclick="cancelEditManagedWebsite()" style="background:#475569;display:none;width:auto;margin-top:8px">Batal Edit</button>
      </div>
      <p id="mwebFormMsg" class="muted" style="margin-top:8px;font-size:13px"></p>
    </div>

    <!-- PENGUJIAN TANYA AI LANGSUNG DARI DASHBOARD -->
    <div style="background:#0f172a;border:1px solid #1e3a8a;padding:16px;border-radius:12px;margin-bottom:18px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
        <h4 style="margin:0;font-size:14px;color:#60a5fa">💬 Uji Tanya Data Website AI (Langsung dari Dashboard)</h4>
        <small class="muted">Ditenagai Real-Time Live Fetch &amp; Gemini AI</small>
      </div>
      <div style="display:flex;gap:10px;margin-bottom:8px;flex-wrap:wrap">
        <select id="mwebQuerySiteSelect" style="min-width:200px;background:#151e33;color:white;border:1px solid #334155;border-radius:10px;padding:10px">
          <option value="">Pilih Website...</option>
        </select>
        <input id="mwebQueryInput" placeholder="Ketik pertanyaan (contoh: Siapa saja guru piket hari ini? / Rekap tagihan siswa)..." style="flex:1;min-width:260px" onkeydown="if(event.key==='Enter') testAskManagedWebsite()" />
        <button id="btnAskMweb" onclick="testAskManagedWebsite()" style="width:auto;background:#2563eb;padding:0 20px;margin-top:0">Tanya AI</button>
      </div>
      <div id="mwebAnswerBox" style="display:none;margin-top:12px;background:#151e33;border:1px solid #263451;padding:14px;border-radius:10px;white-space:pre-wrap;font-size:13px;line-height:1.6;max-height:400px;overflow-y:auto"></div>
    </div>

    <!-- TABEL WEBSITE TERKELOLA -->
    <div style="margin-top:10px">
      <label style="display:block;margin-bottom:8px;font-size:13px;font-weight:600;color:#cbd5e1">Daftar Website Terkelola &amp; Status Sesi:</label>
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th style="width:36px">No</th>
              <th>Nama Website</th>
              <th>URL &amp; Akun</th>
              <th>Status Data &amp; Live Fetch</th>
              <th>Pengguna Berizin</th>
              <th style="text-align:center;width:220px">Aksi</th>
            </tr>
          </thead>
          <tbody id="mwebTableBody">
            <tr><td colspan="6" class="muted" style="text-align:center;padding:16px">Memuat data website...</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <div class="panel">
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

  <div class="panel">
    <h3>Pengaturan Kuota Pengguna Non-Admin</h3>
    <p class="muted">Batas kuota harian saat ini: <strong id="activeQuota" style="color:#60a5fa">—</strong> pesan/hari (<span id="quotaSource">—</span>)</p>
    <input id="newQuota" type="number" placeholder="Masukkan batas kuota baru (contoh: 50)" />
    <button onclick="saveQuota()">Simpan Batas Kuota</button>
    <button onclick="resetQuota()" style="background:#475569;margin-top:6px">Reset ke Default Cloudflare</button>
    <p id="quotaMsg" class="muted"></p>
  </div>

  <div class="panel">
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

  <div class="panel">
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

  <div class="panel">
    <h3>Broadcast Telegram</h3>
    <textarea id="broadcast" rows="3" placeholder="Tulis pengumuman untuk seluruh pengguna..."></textarea>
    <button onclick="broadcast()">Kirim broadcast</button>
    <p id="status" class="muted"></p>
  </div>

  <div class="panel">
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
  loadManagedWebsites();
  loadQuota();
  loadKey();
  loadPassword();
  loadArchives();
  loadGhToken();
  loadWaConfig();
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

let currentManagedWebsites = [];

async function loadManagedWebsites() {
  try {
    const res = await api("/admin/api/managed-websites");
    currentManagedWebsites = res.sites || [];
    const badge = document.getElementById("mwebStatsBadge");
    if (badge) badge.textContent = currentManagedWebsites.length + " Website Terdaftar";

    const select = document.getElementById("mwebQuerySiteSelect");
    if (select) {
      const currentSelected = select.value;
      select.innerHTML = '<option value="">-- Pilih Website --</option>' +
        (currentManagedWebsites.length > 1 ? '<option value="all">🌐 Semua Website Sekaligus</option>' : '') +
        currentManagedWebsites.map(s => '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>').join("");
      if (currentSelected) select.value = currentSelected;
    }

    renderManagedWebsites(currentManagedWebsites);
  } catch(e) {
    console.error("loadManagedWebsites error:", e);
  }
}

function renderManagedWebsites(list) {
  const tbody = document.getElementById("mwebTableBody");
  if (!tbody) return;
  if (!list || list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;padding:16px">Belum ada website yang didaftarkan. Gunakan formulir di atas untuk mendaftarkan website baru.</td></tr>';
    return;
  }

  tbody.innerHTML = list.map((s, i) => {
    const hasAuth = Boolean(s.username || s.password || s.auth_cookie);
    const isSynced = Boolean(s.cached_content);
    const isLoginDetected = s.cached_content && s.cached_content.includes("Sesi Login Belum Terbuka");
    const allowed = typeof s.allowed_users === "string" ? JSON.parse(s.allowed_users || "[]") : (s.allowed_users || []);

    let statusHtml = '<span class="badge" style="background:#451a03;color:#fbbf24">🟡 Belum Disinkronkan</span>';
    if (isSynced) {
      if (isLoginDetected) {
        statusHtml = '<span class="badge" style="background:#7f1d1d;color:#fca5a5">⚠️ Form Login Terdeteksi</span>';
      } else {
        statusHtml = '<span class="badge" style="background:#064e3b;color:#a7f3d0">🟢 Tersinkronisasi (' + (s.cached_content.length).toLocaleString("id-ID") + ' kar)</span><br><span style="font-size:11px;color:#38bdf8">⚡ Live Fetch Siap</span>';
      }
    }

    let authInfo = '<span class="muted" style="font-size:11px">Tanpa Login</span>';
    if (hasAuth) {
      authInfo = '<div><strong style="color:#60a5fa">👤 ' + esc(s.username || 'Tersimpan') + '</strong></div>' +
        '<div style="font-size:11px;color:#94a3b8">' + (s.auth_cookie ? '🟢 Cookie Aktif' : '⚪ Auto Login') + '</div>';
    }

    let usersInfo = '<span class="muted" style="font-size:12px">Hanya Admin</span>';
    if (allowed.length > 0) {
      usersInfo = '<strong style="color:#a7f3d0">' + allowed.length + ' Akun</strong><br><span style="font-size:11px;color:#94a3b8">' + esc(allowed.slice(0, 2).join(", ")) + (allowed.length > 2 ? '...' : '') + '</span>';
    }

    return '<tr>' +
      '<td>' + (i + 1) + '</td>' +
      '<td><strong style="color:#f1f5f9;font-size:14px">' + esc(s.name) + '</strong>' + (s.description ? '<div class="muted" style="font-size:11px">' + esc(s.description) + '</div>' : '') + '</td>' +
      '<td>' +
        '<a href="' + esc(s.url) + '" target="_blank" style="color:#60a5fa;text-decoration:none;font-size:12px;word-break:break-all">🔗 ' + esc(s.url) + '</a>' +
        authInfo +
      '</td>' +
      '<td>' + statusHtml + '</td>' +
      '<td>' + usersInfo + '</td>' +
      '<td style="text-align:center;white-space:nowrap">' +
        '<button onclick="syncManagedWebsite(\'' + esc(s.id) + '\', \'' + esc(s.name) + '\')" style="background:#0284c7;width:auto;margin:2px;padding:4px 8px;font-size:11px;border-radius:6px" title="Sinkronkan Data">🔄 Sync</button>' +
        '<button onclick="prepareAskManagedWebsite(\'' + esc(s.id) + '\')" style="background:#2563eb;width:auto;margin:2px;padding:4px 8px;font-size:11px;border-radius:6px" title="Tanya AI">💬 Tanya</button>' +
        '<button onclick="manageWebsiteUsersPrompt(\'' + esc(s.id) + '\', \'' + esc(s.name) + '\')" style="background:#059669;width:auto;margin:2px;padding:4px 8px;font-size:11px;border-radius:6px" title="Kelola Izin Pengguna">🔐 Izin</button>' +
        '<button onclick="editManagedWebsite(\'' + esc(s.id) + '\')" style="background:#475569;width:auto;margin:2px;padding:4px 8px;font-size:11px;border-radius:6px" title="Edit Akun">✏️ Edit</button>' +
        '<button onclick="deleteManagedWebsitePrompt(\'' + esc(s.id) + '\', \'' + esc(s.name) + '\')" style="background:#dc2626;width:auto;margin:2px;padding:4px 8px;font-size:11px;border-radius:6px" title="Hapus Website">🗑️ Hapus</button>' +
      '</td>' +
      '</tr>';
  }).join("");
}

async function saveManagedWebsiteFromForm() {
  const editId = document.getElementById("mwebEditId").value.trim();
  const name = document.getElementById("mwebName").value.trim();
  const url = document.getElementById("mwebUrl").value.trim();
  const loginUrl = document.getElementById("mwebLoginUrl").value.trim();
  const username = document.getElementById("mwebUsername").value.trim();
  const password = document.getElementById("mwebPassword").value;
  const description = document.getElementById("mwebDescription").value.trim();
  const msg = document.getElementById("mwebFormMsg");
  const btn = document.getElementById("btnSaveMweb");

  if (!name || !url) {
    msg.style.color = "#f87171";
    msg.textContent = "Nama website dan URL target wajib diisi.";
    return;
  }

  btn.disabled = true;
  btn.textContent = "Menyimpan & Menghubungkan...";
  msg.style.color = "#94a3b8";
  msg.textContent = "Menghubungkan ke website dan memverifikasi akses...";

  try {
    const payload = {
      id: editId || undefined,
      name,
      url,
      login_url: loginUrl,
      username,
      description
    };
    if (password) payload.password = password;

    await api("/admin/api/managed-websites/save", {
      method: "POST",
      body: JSON.stringify(payload)
    });

    msg.style.color = "#34d399";
    msg.textContent = "✅ Website " + name + " berhasil disimpan dan disinkronkan!";
    cancelEditManagedWebsite();
    await loadManagedWebsites();
  } catch (err) {
    msg.style.color = "#f87171";
    msg.textContent = "❌ Gagal menyimpan: " + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "💾 Simpan Akses Website";
  }
}

function editManagedWebsite(siteId) {
  const site = currentManagedWebsites.find(s => s.id === siteId);
  if (!site) return;
  document.getElementById("mwebEditId").value = site.id;
  document.getElementById("mwebName").value = site.name || "";
  document.getElementById("mwebUrl").value = site.url || "";
  document.getElementById("mwebLoginUrl").value = site.login_url || "";
  document.getElementById("mwebUsername").value = site.username || "";
  document.getElementById("mwebPassword").value = "";
  document.getElementById("mwebPassword").placeholder = "Kosongkan jika sandi tidak diubah";
  document.getElementById("mwebDescription").value = site.description || "";

  document.getElementById("mwebFormTitle").textContent = "✏️ Edit Akses Website: " + site.name;
  document.getElementById("btnCancelEditMweb").style.display = "inline-block";
  document.getElementById("mwebName").focus();
}

function cancelEditManagedWebsite() {
  document.getElementById("mwebEditId").value = "";
  document.getElementById("mwebName").value = "";
  document.getElementById("mwebUrl").value = "";
  document.getElementById("mwebLoginUrl").value = "";
  document.getElementById("mwebUsername").value = "";
  document.getElementById("mwebPassword").value = "";
  document.getElementById("mwebPassword").placeholder = "Sandi akun website...";
  document.getElementById("mwebDescription").value = "";
  document.getElementById("mwebFormTitle").textContent = "➕ Tambah Akses Website AI Baru";
  document.getElementById("btnCancelEditMweb").style.display = "none";
}

async function deleteManagedWebsitePrompt(id, name) {
  if (!confirm('Yakin ingin menghapus akses website "' + name + '"?\\nData sinkronisasi dan izin pengguna untuk website ini akan dihapus.')) return;
  try {
    await api("/admin/api/managed-websites/delete", {
      method: "POST",
      body: JSON.stringify({ id })
    });
    alert('Website "' + name + '" berhasil dihapus!');
    await loadManagedWebsites();
  } catch(e) {
    alert("Gagal menghapus website: " + e.message);
  }
}

async function syncManagedWebsite(id, name) {
  if (!confirm('Mulai sinkronisasi ulang data untuk website "' + name + '"?\\nBot akan membaca seluruh sub-halaman dan internal API.')) return;
  try {
    const res = await api("/admin/api/managed-websites/sync", {
      method: "POST",
      body: JSON.stringify({ id })
    });
    alert('✅ Sinkronisasi Berhasil!\\n' + (res.length || 0).toLocaleString("id-ID") + ' karakter data tersimpan.');
    await loadManagedWebsites();
  } catch(e) {
    alert("Gagal sinkronisasi: " + e.message);
  }
}

async function syncAllManagedWebsites() {
  if (!confirm("Mulai sinkronisasi seluruh website sekaligus?")) return;
  try {
    const res = await api("/admin/api/managed-websites/sync-all", {
      method: "POST",
      body: JSON.stringify({})
    });
    alert("🎉 Sinkronisasi selesai untuk " + res.synced + " website!");
    await loadManagedWebsites();
  } catch(e) {
    alert("Gagal sinkronisasi semua: " + e.message);
  }
}

async function manageWebsiteUsersPrompt(siteId, siteName) {
  const site = currentManagedWebsites.find(s => s.id === siteId);
  const users = site ? (typeof site.allowed_users === "string" ? JSON.parse(site.allowed_users || "[]") : (site.allowed_users || [])) : [];
  const promptVal = prompt(
    'Kelola Izin Pengguna untuk Website: "' + siteName + '"\\n\\n' +
    'Pengguna saat ini:\\n' + (users.length > 0 ? users.join(", ") : '(Hanya Admin)') + '\\n\\n' +
    '• Masukkan ID Telegram atau Nomor WhatsApp untuk MENAMBAH (pisahkan koma jika banyak)\\n' +
    '• Awali dengan tanda minus (-) untuk MENGHAPUS (contoh: -6285318766057)\\n' +
    '• Ketik "reset" untuk mengosongkan seluruh izin pengguna',
    ''
  );
  if (promptVal === null) return;
  const val = promptVal.trim();
  if (!val) return;

  try {
    if (val.toLowerCase() === "reset") {
      await api("/admin/api/managed-websites/users", {
        method: "POST",
        body: JSON.stringify({ id: siteId, action: "reset" })
      });
      alert("Seluruh izin pengguna berhasil direset!");
    } else if (val.startsWith("-")) {
      const removeTarget = val.slice(1).trim();
      await api("/admin/api/managed-websites/users", {
        method: "POST",
        body: JSON.stringify({ id: siteId, action: "remove", user: removeTarget })
      });
      alert('Izin pengguna "' + removeTarget + '" berhasil dihapus!');
    } else {
      await api("/admin/api/managed-websites/users", {
        method: "POST",
        body: JSON.stringify({ id: siteId, action: "add", user: val })
      });
      alert("Pengguna berhasil ditambahkan!");
    }
    await loadManagedWebsites();
  } catch(e) {
    alert("Gagal mengubah izin pengguna: " + e.message);
  }
}

function prepareAskManagedWebsite(siteId) {
  const select = document.getElementById("mwebQuerySiteSelect");
  if (select) select.value = siteId;
  const inp = document.getElementById("mwebQueryInput");
  if (inp) {
    inp.focus();
    inp.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

async function testAskManagedWebsite() {
  const siteId = document.getElementById("mwebQuerySiteSelect").value;
  const question = document.getElementById("mwebQueryInput").value.trim();
  const box = document.getElementById("mwebAnswerBox");
  const btn = document.getElementById("btnAskMweb");

  if (!siteId) {
    alert("Pilih website terlebih dahulu.");
    return;
  }
  if (!question) {
    alert("Ketik pertanyaan Anda.");
    return;
  }

  btn.disabled = true;
  btn.textContent = "Menganalisis...";
  box.style.display = "block";
  box.style.color = "#93c5fd";
  box.textContent = "⏳ Mengambil live data real-time & menganalisis dengan Google Gemini AI...";

  try {
    const res = await api("/admin/api/managed-websites/ask", {
      method: "POST",
      body: JSON.stringify({ id: siteId, question })
    });

    box.style.color = "#f1f5f9";
    box.innerHTML = '<strong>🤖 Jawaban AI Gemini (' + esc(res.siteName || "Semua Website") + '):</strong><br><br>' + esc(res.answer);
  } catch (err) {
    box.style.color = "#f87171";
    box.textContent = "❌ Gagal memproses pertanyaan: " + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Tanya AI";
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
      if (gs.connected) {
        if (badge) {
          badge.className = "badge badge-green";
          badge.textContent = "🟢 Terhubung: " + (gs.user?.phone || gs.user?.id || "WhatsApp");
        }
        if (details) details.innerHTML = "WhatsApp aktif dan terhubung sebagai <b>+" + (gs.user?.phone || gs.user?.id || "") + "</b> (" + esc(gs.user?.name || "WhatsApp Bot") + "). Gateway: <code>" + esc(res.url) + "</code>";
      } else if (gs.qr) {
        if (badge) {
          badge.className = "badge";
          badge.style.background = "#854d0e";
          badge.style.color = "#fef08a";
          badge.textContent = "🟡 Siap Scan QR";
        }
        if (details) details.innerHTML = "Gateway online, QR Code tersedia! Buka bot Telegram dan ketik <code>/whatsapp</code> lalu klik <b>📷 Scan QR Code</b> untuk menghubungkan perangkat.";
      } else {
        if (badge) {
          badge.className = "badge";
          badge.style.background = "#1e293b";
          badge.style.color = "#94a3b8";
          badge.textContent = "⚪ " + (gs.status || "Disconnected");
        }
        if (details) details.innerHTML = "Gateway online di <code>" + esc(res.url) + "</code>, status: <b>" + esc(gs.status || "disconnected") + "</b>. Buka bot Telegram untuk scan QR.";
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
</script>
</body>
</html>`;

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
              body: form
            });
            const tgData = await tgRes.json();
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
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
        if (!rawRes.ok) {
          const legacyPath = `archives/${encodeURIComponent(arc.file_name.replace(/[^a-zA-Z0-9._-]/g, "_"))}`;
          rawRes = await fetch(`https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/${legacyPath}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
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
  if (pathname === "/admin/api/managed-websites" && request.method === "GET") {
    await ensureManagedWebsitesTable(env);
    const sites = await getAllManagedWebsites(env);
    return json({ ok: true, sites });
  }
  if (pathname === "/admin/api/managed-websites/delete" && request.method === "POST") {
    const body = await request.json();
    const id = String(body.id || "").trim();
    if (!id) return json({ ok: false, error: "ID website wajib diisi." }, 400);
    const result = await deleteManagedWebsite(env, id);
    return json({ ok: result });
  }
  if (pathname === "/admin/api/managed-websites/sync" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const id = String(body.id || "").trim();
    if (!id) return json({ ok: false, error: "ID website wajib diisi." }, 400);
    const site = await getManagedWebsiteById(env, id);
    if (!site) return json({ ok: false, error: "Website tidak ditemukan." }, 404);
    const scrapeRes = await scrapeManagedWebsite(site, env);
    if (!scrapeRes.ok) return json({ ok: false, error: scrapeRes.error }, 500);
    await env.DB.prepare(`
      UPDATE managed_websites 
      SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
      WHERE id=?
    `).bind(scrapeRes.content, scrapeRes.cookies || null, id).run();
    return json({ ok: true, length: scrapeRes.content.length, cookies: Boolean(scrapeRes.cookies) });
  }
  if (pathname === "/admin/api/managed-websites/sync-all" && request.method === "POST") {
    await ensureManagedWebsitesTable(env);
    const sites = await getAllManagedWebsites(env);
    const results = [];
    for (const site of sites) {
      try {
        const scrapeRes = await scrapeManagedWebsite(site, env);
        if (scrapeRes.ok) {
          await env.DB.prepare(`
            UPDATE managed_websites 
            SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
            WHERE id=?
          `).bind(scrapeRes.content, scrapeRes.cookies || null, site.id).run();
          results.push({ id: site.id, name: site.name, ok: true, length: scrapeRes.content.length });
        } else {
          results.push({ id: site.id, name: site.name, ok: false, error: scrapeRes.error });
        }
      } catch (e) {
        results.push({ id: site.id, name: site.name, ok: false, error: e.message });
      }
    }
    return json({ ok: true, synced: results.length, results });
  }
  if (pathname === "/admin/api/managed-websites/save" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const name = String(body.name || "").trim();
    const url = String(body.url || "").trim();
    if (!name || !url) {
      return json({ ok: false, error: "Nama website dan URL wajib diisi." }, 400);
    }
    const id = String(body.id || "").trim();
    let site = null;
    if (id) {
      const existing = await getManagedWebsiteById(env, id);
      if (existing) {
        site = {
          ...existing,
          name,
          url,
          login_url: body.login_url !== undefined ? String(body.login_url).trim() : existing.login_url,
          username: body.username !== undefined ? String(body.username).trim() : existing.username,
          password: body.password ? String(body.password).trim() : existing.password,
          description: body.description !== undefined ? String(body.description).trim() : existing.description
        };
      }
    }
    if (!site) {
      site = {
        id: id || ("web_" + Math.random().toString(36).slice(2, 9)),
        name,
        url,
        login_url: String(body.login_url || "").trim(),
        username: String(body.username || "").trim(),
        password: String(body.password || "").trim(),
        description: String(body.description || "").trim(),
        auth_type: "form",
        allowed_users: "[]"
      };
    }
    await saveManagedWebsite(env, site);

    // Auto-sync website data and establish session cookie immediately
    try {
      const scrapeRes = await scrapeManagedWebsite(site, env);
      if (scrapeRes.ok) {
        await env.DB.prepare(`
          UPDATE managed_websites 
          SET cached_content=?, cached_at=datetime('now'), auth_cookie=COALESCE(?, auth_cookie)
          WHERE id=?
        `).bind(scrapeRes.content, scrapeRes.cookies || null, site.id).run();
      }
    } catch (e) {
      console.warn("Auto scrape on save error:", e);
    }

    return json({ ok: true, id: site.id });
  }
  if (pathname === "/admin/api/managed-websites/users" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const id = String(body.id || "").trim();
    const action = String(body.action || "").trim();
    if (!id) return json({ ok: false, error: "ID website wajib diisi." }, 400);
    const site = await getManagedWebsiteById(env, id);
    if (!site) return json({ ok: false, error: "Website tidak ditemukan." }, 404);

    let users = [];
    try {
      users = typeof site.allowed_users === "string" ? JSON.parse(site.allowed_users || "[]") : (site.allowed_users || []);
    } catch {
      users = [];
    }
    if (!Array.isArray(users)) users = [];

    if (action === "reset") {
      users = [];
    } else if (action === "remove") {
      const target = String(body.user || "").trim();
      users = users.filter(u => String(u).trim() !== target);
    } else if (action === "add") {
      const input = String(body.user || "").trim();
      const parts = input.split(/[,;\s]+/).map(p => p.trim()).filter(Boolean);
      for (const p of parts) {
        if (!users.includes(p)) users.push(p);
      }
    } else {
      return json({ ok: false, error: "Aksi tidak dikenal." }, 400);
    }

    await env.DB.prepare(`
      UPDATE managed_websites
      SET allowed_users=?, updated_at=datetime('now')
      WHERE id=?
    `).bind(JSON.stringify(users), id).run();

    return json({ ok: true, allowed_users: users });
  }
  if (pathname === "/admin/api/managed-websites/ask" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const id = String(body.id || "").trim();
    const question = String(body.question || "").trim();
    if (!id || !question) {
      return json({ ok: false, error: "Target website dan pertanyaan wajib diisi." }, 400);
    }

    if (id === "all") {
      await ensureManagedWebsitesTable(env);
      const sites = await getAllManagedWebsites(env);
      if (!sites || sites.length === 0) {
        return json({ ok: false, error: "Belum ada website yang didaftarkan ke sistem." }, 400);
      }
      const answer = await askAiAboutAllWebsites(env, sites, question, "Web Admin");
      return json({ ok: true, siteName: "Semua Website Terdaftar", answer });
    }

    const site = await getManagedWebsiteById(env, id);
    if (!site) return json({ ok: false, error: "Website tidak ditemukan." }, 404);

    const answer = await askAiAboutWebsite(env, site, question, "Web Admin");
    return json({ ok: true, siteName: site.name, answer });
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
  if (pathname === "/admin/api/key" && request.method === "GET") {
    const currentKey = await getActiveGeminiKey(env);
    const isCustom = await hasCustomGeminiKey(env);
    return json({ key: maskKey(currentKey), isCustom, model: env.GEMINI_MODEL || "gemini-3.8-flash" });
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
    if (!newPass || newPass.length < 4) {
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
  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return json({ ok: true, app: env.APP_NAME || "Multimediatama Ai Bot" });
    if (url.pathname === "/assets/banner.jpg") {
      return Response.redirect("https://raw.githubusercontent.com/sakahayang-code/multimedia-ai-bot/main/assets/banner.jpg", 302);
    }
    if ((url.pathname === "/admin" || url.pathname === "/admin/") && request.method === "GET") {
      return new Response(ADMIN_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store, no-cache, must-revalidate, max-age=0" } });
    }
    if (url.pathname.startsWith("/admin/api/")) return adminApi(request, env, url.pathname, url);
    if (url.pathname === "/webhook" && request.method === "POST") {
      const secret = request.headers.get("x-telegram-bot-api-secret-token");
      if (!env.TELEGRAM_WEBHOOK_SECRET || secret !== env.TELEGRAM_WEBHOOK_SECRET) return new Response("Forbidden", { status: 403 });
      const update = await request.json();
      try {
        if (update.message) await handleMessage(env, update.message);
        if (update.callback_query) await handleCallbackQuery(env, update.callback_query);
        return json({ ok: true });
      } catch (e) {
        console.error("Webhook error", e);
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
        const res = await handleWhatsAppWebhook(env, payload, url.origin);
        if (res instanceof Response) return res;
        return json(res || { ok: true });
      } catch (e) {
        console.error("WhatsApp webhook error:", e);
        return json({ ok: false, error: e.message }, 500);
      }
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
            headers: token ? { Authorization: `Bearer ${token}` } : {}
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
      return new Response(atob(WA_PACKAGE_BASE64), {
        headers: { "content-type": "application/json; charset=utf-8" }
      });
    }
    if (url.pathname === "/wa/files/index.js" && request.method === "GET") {
      return new Response(atob(WA_INDEX_BASE64), {
        headers: { "content-type": "application/javascript; charset=utf-8" }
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

echo "📦 [1/5] Memeriksa paket Node.js, git & cloudflared..."
pkg update -y || true
pkg install nodejs-lts git cloudflared curl -y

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
pkill -f "node index.js" || true
pkill -f "cloudflared tunnel" || true
nohup node index.js > ~/wa-gateway/gateway.log 2>&1 &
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
while true; do
  sleep 15
  if ! pgrep -f "node index.js" > /dev/null; then
    nohup node ~/wa-gateway/index.js >> ~/wa-gateway/gateway.log 2>&1 &
  fi
  if ! pgrep -f "cloudflared tunnel" > /dev/null; then
    rm -f ~/wa-gateway/tunnel.log
    nohup cloudflared tunnel --url http://127.0.0.1:7860 > ~/wa-gateway/tunnel.log 2>&1 &
    sleep 6
  fi
  CURR_URL=$(grep -o 'https://[-a-zA-Z0-9@:%._\\+~#=]*\\.trycloudflare\\.com' ~/wa-gateway/tunnel.log | tail -n 1 || true)
  if [ -n "$CURR_URL" ] && [ "$CURR_URL" != "$LAST_REG" ]; then
    LAST_REG="$CURR_URL"
    curl -s -X POST "${url.origin}/whatsapp/webhook" \\
      -H "Content-Type: application/json" \\
      -H "x-gateway-secret: multimedia-wa-secret-2026" \\
      -d "{\\"event\\":\\"register_gateway\\",\\"url\\":\\"$CURR_URL\\"}" > /dev/null 2>&1 || true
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
echo "  🎉 PEMASANGAN SELESAI DENGAN SUKSES!"
echo "=================================================="
echo "Bot Telegram Anda telah otomatis menerima URL gateway ini."
echo "Silakan buka Telegram, ketik /whatsapp lalu klik:"
echo "📷 Minta QR Code WhatsApp"
echo ""
echo "💡 Catatan:"
echo "Jika Termux tertutup atau HP restart, cukup ketik:"
echo "bash ~/wa-gateway/start.sh"
echo "=================================================="
`;
      return new Response(script, {
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }
    return new Response("Multimediatama Ai Bot is running. See /health.", { status: 200 });
  }
};
