export const MIME_TO_EXT = {
  "application/pdf": ".pdf",
  "application/zip": ".zip",
  "application/x-zip-compressed": ".zip",
  "application/x-rar": ".rar",
  "application/x-rar-compressed": ".rar",
  "application/vnd.rar": ".rar",
  "application/x-7z-compressed": ".7z",
  "application/x-tar": ".tar",
  "application/gzip": ".gz",
  "application/x-gzip": ".gz",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.ms-powerpoint": ".ppt",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/bmp": ".bmp",
  "image/x-icon": ".ico",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/ogg": ".ogg",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/flac": ".flac",
  "audio/x-m4a": ".m4a",
  "audio/mp4": ".m4a",
  "video/mp4": ".mp4",
  "video/x-matroska": ".mkv",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "text/html": ".html",
  "text/markdown": ".md",
  "application/json": ".json",
  "application/xml": ".xml",
  "text/xml": ".xml",
  "application/vnd.android.package-archive": ".apk"
};

export const EXT_TO_MIME = {
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".rar": "application/x-rar-compressed",
  ".7z": "application/x-7z-compressed",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".ppt": "application/vnd.ms-powerpoint",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".html": "text/html",
  ".md": "text/markdown",
  ".json": "application/json",
  ".xml": "application/xml",
  ".apk": "application/vnd.android.package-archive",
  ".js": "application/javascript",
  ".ts": "application/typescript",
  ".py": "text/x-python",
  ".sql": "application/sql"
};

export function getFileExtension(filename) {
  const m = String(filename || "").match(/\.([a-zA-Z0-9]{1,10})$/);
  return m ? ("." + m[1].toLowerCase()) : "";
}

/**
 * Deteksi format file & tipe MIME berdasarkan magic bytes.
 */
export function detectFormatFromBytes(bytes, hintName = "", hintMime = "") {
  if (!bytes) {
    const ext = getFileExtension(hintName) || (hintMime ? MIME_TO_EXT[hintMime] : "") || "";
    const mime = hintMime || (ext ? EXT_TO_MIME[ext] : "") || "application/octet-stream";
    return { ext, mime };
  }

  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 2) {
    const ext = getFileExtension(hintName) || (hintMime ? MIME_TO_EXT[hintMime] : "") || "";
    const mime = hintMime || (ext ? EXT_TO_MIME[ext] : "") || "application/octet-stream";
    return { ext, mime };
  }

  // 1. JPEG: FF D8 FF
  if (u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) {
    return { ext: ".jpg", mime: "image/jpeg" };
  }

  // 2. PNG: 89 50 4E 47
  if (u8.length >= 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) {
    return { ext: ".png", mime: "image/png" };
  }

  // 3. GIF: GIF8
  if (u8.length >= 4 && u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) {
    return { ext: ".gif", mime: "image/gif" };
  }

  // 4. PDF: %PDF
  if (u8.length >= 4 && u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46) {
    return { ext: ".pdf", mime: "application/pdf" };
  }

  // 5. WEBP: RIFF....WEBP
  if (
    u8.length >= 12 &&
    u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
    u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50
  ) {
    return { ext: ".webp", mime: "image/webp" };
  }

  // 6. BMP: 42 4D (BM)
  if (u8.length >= 2 && u8[0] === 0x42 && u8[1] === 0x4d) {
    return { ext: ".bmp", mime: "image/bmp" };
  }

  // 7. ZIP / Office documents: 50 4B 03 04 or 50 4B 05 06
  if (u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b && (u8[2] === 0x03 || u8[2] === 0x05)) {
    const origExt = getFileExtension(hintName);
    if ([".docx", ".xlsx", ".pptx", ".apk", ".jar", ".epub", ".zip"].includes(origExt)) {
      return { ext: origExt, mime: EXT_TO_MIME[origExt] || "application/zip" };
    }
    return { ext: ".zip", mime: "application/zip" };
  }

  // 8. RAR: 52 61 72 21 (Rar!)
  if (u8.length >= 4 && u8[0] === 0x52 && u8[1] === 0x61 && u8[2] === 0x72 && u8[3] === 0x21) {
    return { ext: ".rar", mime: "application/x-rar-compressed" };
  }

  // 9. 7Z: 37 7A BC AF
  if (u8.length >= 4 && u8[0] === 0x37 && u8[1] === 0x7a && u8[2] === 0xbc && u8[3] === 0xaf) {
    return { ext: ".7z", mime: "application/x-7z-compressed" };
  }

  // 10. GZIP: 1F 8B
  if (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b) {
    return { ext: ".gz", mime: "application/gzip" };
  }

  // 11. MP3: ID3 or MPEG sync frames (FF FB / FF F3 / FF F2)
  if (
    (u8.length >= 3 && u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33) ||
    (u8.length >= 2 && u8[0] === 0xff && (u8[1] & 0xe0) === 0xe0)
  ) {
    return { ext: ".mp3", mime: "audio/mpeg" };
  }

  // 12. OGG: OggS
  if (u8.length >= 4 && u8[0] === 0x4f && u8[1] === 0x67 && u8[2] === 0x67 && u8[3] === 0x53) {
    return { ext: ".ogg", mime: "audio/ogg" };
  }

  // 13. WAV: RIFF....WAVE
  if (
    u8.length >= 12 &&
    u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
    u8[8] === 0x57 && u8[9] === 0x41 && u8[10] === 0x56 && u8[11] === 0x45
  ) {
    return { ext: ".wav", mime: "audio/wav" };
  }

  // 14. FLAC: fLaC
  if (u8.length >= 4 && u8[0] === 0x66 && u8[1] === 0x4c && u8[2] === 0x61 && u8[3] === 0x43) {
    return { ext: ".flac", mime: "audio/flac" };
  }

  // 15. MP4 / M4A: ftyp at offset 4
  if (u8.length >= 8 && u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) {
    let brand = "";
    if (u8.length >= 12) {
      brand = String.fromCharCode(u8[8], u8[9], u8[10], u8[11]).trim();
    }
    if (brand === "M4A" || brand === "m4a") {
      return { ext: ".m4a", mime: "audio/mp4" };
    }
    if (brand === "qt") {
      return { ext: ".mov", mime: "video/quicktime" };
    }
    return { ext: ".mp4", mime: "video/mp4" };
  }

  // 16. Matroska / MKV: 1A 45 DF A3
  if (u8.length >= 4 && u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) {
    return { ext: ".mkv", mime: "video/x-matroska" };
  }

  // Fallback ke hint name / mime
  const ext = getFileExtension(hintName) || (hintMime ? MIME_TO_EXT[hintMime] : "") || "";
  const mime = hintMime || (ext ? EXT_TO_MIME[ext] : "") || "application/octet-stream";
  return { ext, mime };
}

/**
 * Normalisasi nama berkas dan tipe MIME agar sesuai dengan format aslinya.
 */
export function normalizeFileMeta({
  fileName,
  mimeType,
  bytes,
  telegramFilePath = "",
  messageType = "",
  caption = ""
}) {
  let cleanName = String(fileName || "").trim();
  let cleanMime = String(mimeType || "").trim();

  // Jika nama tidak ada, buat nama deskriptif dari caption atau default
  if (!cleanName || cleanName === "dokumen") {
    let base = "";
    if (caption) {
      base = caption
        .replace(/^\/(arsip|simpan|dokumen)\s*/i, "")
        .replace(/[/\\:*?"<>|\0]/g, "_")
        .trim();
    }
    if (!base) {
      if (messageType === "photo") base = `foto_${Date.now()}`;
      else if (messageType === "voice") base = `suara_${Date.now()}`;
      else if (messageType === "video") base = `video_${Date.now()}`;
      else if (messageType === "audio") base = `audio_${Date.now()}`;
      else base = `dokumen_${Date.now()}`;
    }
    cleanName = base;
  }

  let currentExt = getFileExtension(cleanName);

  // Jika ada bytes, deteksi ekstensi & mime sebenarnya
  if (bytes) {
    const detected = detectFormatFromBytes(bytes, cleanName, cleanMime);
    if (!currentExt && detected.ext) {
      cleanName += detected.ext;
      currentExt = detected.ext;
    }
    if (detected.mime && (!cleanMime || cleanMime === "application/octet-stream")) {
      cleanMime = detected.mime;
    }
  }

  // Jika belum ada ekstensi, periksa file_path dari Telegram (misal photos/file_1.jpg)
  if (!currentExt && telegramFilePath) {
    const tgExt = getFileExtension(telegramFilePath);
    if (tgExt) {
      cleanName += tgExt;
      currentExt = tgExt;
    }
  }

  // Jika belum ada ekstensi, periksa messageType Telegram
  if (!currentExt) {
    if (messageType === "photo") {
      cleanName += ".jpg";
      currentExt = ".jpg";
      cleanMime = "image/jpeg";
    } else if (messageType === "voice") {
      cleanName += ".ogg";
      currentExt = ".ogg";
      cleanMime = "audio/ogg";
    } else if (messageType === "video") {
      cleanName += ".mp4";
      currentExt = ".mp4";
      cleanMime = "video/mp4";
    } else if (messageType === "audio") {
      cleanName += ".mp3";
      currentExt = ".mp3";
      cleanMime = "audio/mpeg";
    }
  }

  // Jika belum ada ekstensi, periksa cleanMime
  if (!currentExt && cleanMime && MIME_TO_EXT[cleanMime]) {
    cleanName += MIME_TO_EXT[cleanMime];
    currentExt = MIME_TO_EXT[cleanMime];
  }

  // Pastikan MIME akurat sesuai ekstensi jika MIME saat ini generik
  if ((!cleanMime || cleanMime === "application/octet-stream") && currentExt && EXT_TO_MIME[currentExt]) {
    cleanMime = EXT_TO_MIME[currentExt];
  }

  if (!cleanMime) cleanMime = "application/octet-stream";

  return {
    fileName: cleanName,
    mimeType: cleanMime,
    ext: currentExt
  };
}

/**
 * Format header Content-Disposition sesuai RFC 6266 / RFC 5987.
 * Menjamin file yang diunduh mempertahankan nama dan ekstensi asli.
 */
export function buildContentDisposition(fileName) {
  const clean = String(fileName || "dokumen")
    .replace(/[\u2010-\u2015]/g, "-")
    .trim();
  const safeAscii = clean
    .replace(/["\r\n\\]/g, "_")
    .replace(/[^\x20-\x7E]/g, "_");
  const encoded = encodeURIComponent(clean)
    .replace(/['()]/g, escape)
    .replace(/\*/g, "%2A");
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}
