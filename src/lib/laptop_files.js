/**
 * laptop_files.js - Modul Transfer & File Manager 2 Arah (Laptop Windows 10 <-> Telegram)
 * - Laptop -> Telegram: Jelajah folder/drive, cari file, dan ambil dokumen langsung ke chat Telegram (maks. 25 MB).
 * - Telegram -> Laptop: Kirim dokumen/foto/video/audio dari chat Telegram langsung tersimpan ke folder pilihan di laptop (maks. 20 MB).
 */

import { telegram, sendText } from "./telegram.js";

export const MAX_LAPTOP_TO_TG_BYTES = 25 * 1024 * 1024; // 25 MB (aman untuk Worker + Telegram)
export const MAX_TG_TO_LAPTOP_BYTES = 20 * 1024 * 1024; // 20 MB (batas resmi Telegram Bot API getFile)

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function sanitizeFileName(name, fallback = "file_telegram") {
  let clean = String(name || "")
    .replace(/[\\/:*?"<>|\x00-\x1F]/g, "_")
    .replace(/\.\.+/g, ".")
    .trim();
  if (!clean || clean === "." || clean === "..") clean = fallback;
  if (clean.length > 120) {
    const dot = clean.lastIndexOf(".");
    if (dot > 0 && clean.length - dot <= 12) {
      clean = clean.slice(0, 108) + clean.slice(dot);
    } else {
      clean = clean.slice(0, 120);
    }
  }
  return clean;
}

export function sanitizeFileSearchQuery(q) {
  return String(q || "")
    .replace(/[\\/:*?"<>|\x00-\x1F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
}

/**
 * Pastikan tabel cache path pendek (untuk callback_data Telegram <= 64 byte) tersedia
 */
export async function ensureLaptopPathCacheTable(env) {
  if (!env.DB) return;
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS laptop_path_cache (
      code TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      path TEXT NOT NULL,
      is_dir INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    )
  `).run().catch(() => {});
}

export async function cacheLaptopPath(env, deviceId, fullPath, isDir, name) {
  await ensureLaptopPathCacheTable(env);
  const code = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT OR REPLACE INTO laptop_path_cache (code, device_id, path, is_dir, name, created_at_ms) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(code, String(deviceId), String(fullPath), isDir ? 1 : 0, String(name || fullPath).slice(0, 120), now).run();
  return code;
}

export async function getCachedLaptopPath(env, code) {
  await ensureLaptopPathCacheTable(env);
  if (!env.DB || !code) return null;
  return await env.DB.prepare(
    "SELECT code, device_id, path, is_dir, name FROM laptop_path_cache WHERE code = ?"
  ).bind(String(code).trim()).first().catch(() => null);
}

export async function pruneOldLaptopPathCache(env) {
  if (!env.DB) return;
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  await env.DB.prepare("DELETE FROM laptop_path_cache WHERE created_at_ms < ?").bind(cutoff).run().catch(() => {});
}

/**
 * Tampilkan Menu Beranda File Manager 2 Arah untuk 1 Laptop
 */
export async function sendLaptopFileManagerHome(env, chatId, dev) {
  const devId = dev.device_id;
  await sendText(env, chatId,
    `📁 *File Manager 2 Arah (Laptop ↔ Telegram)*\n\n` +
    `• 💻 *Target:* \`${escapeMd(dev.hostname)}\` (${dev.online ? "🟢 ONLINE" : "🔴 OFFLINE"})\n` +
    `• 📥 *Laptop → Telegram:* Ambil file hingga *25 MB* langsung ke chat ini.\n` +
    `• 📤 *Telegram → Laptop:* Kirim dokumen/foto/video/audio hingga *20 MB* langsung ke folder pilihan di laptop.\n\n` +
    `Pilih folder cepat, jelajahi semua drive, atau langsung kirim file ke laptop:`,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "🖥️ Desktop", callback_data: `laptop_fq_dsk_${devId}` },
            { text: "📄 Documents", callback_data: `laptop_fq_doc_${devId}` }
          ],
          [
            { text: "📥 Downloads", callback_data: `laptop_fq_dl_${devId}` },
            { text: "🖼️ Pictures", callback_data: `laptop_fq_pic_${devId}` }
          ],
          [
            { text: "💿 Semua Drive (C:/D:/USB)", callback_data: `laptop_fq_drv_${devId}` },
            { text: "🔍 Cari File di Laptop", callback_data: `laptop_fq_fnd_${devId}` }
          ],
          [
            { text: "📤 Kirim File ke Desktop", callback_data: `laptop_fup_dsk_${devId}` },
            { text: "📤 Kirim ke Downloads", callback_data: `laptop_fup_dl_${devId}` }
          ],
          [{ text: "🔙 Kembali ke Menu Laptop", callback_data: "menu_admin_laptop" }]
        ]
      }
    }
  );
}

/**
 * Render hasil file_list dari laptop menjadi tampilan Telegram dengan tombol jelajah, ambil, dan kirim file ke folder itu
 */
export async function sendFileListTelegramResult(env, chatId, deviceId, devName, fileListData) {
  await ensureLaptopPathCacheTable(env);
  await pruneOldLaptopPathCache(env);

  const curPath = String(fileListData?.currentPath || "DRIVES");
  const parentPath = String(fileListData?.parentPath || "");
  const page = Math.max(0, Number(fileListData?.page || 0));
  const totalPages = Math.max(1, Number(fileListData?.totalPages || 1));
  const totalItems = Math.max(0, Number(fileListData?.totalItems || 0));
  const rawItems = fileListData?.items;
  const items = Array.isArray(rawItems) ? rawItems : (rawItems && typeof rawItems === "object" ? [rawItems] : []);

  const isDrivesView = curPath === "DRIVES";
  const curCode = await cacheLaptopPath(env, deviceId, curPath, 1, isDrivesView ? "Semua Drive" : curPath);

  const kb = [];
  const lines = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const itName = String(it?.name || "item").slice(0, 64);
    const itPath = String(it?.path || "");
    const isDir = Boolean(it?.isDir);
    const sizeBytes = Number(it?.sizeBytes || 0);
    if (!itPath) continue;

    const code = await cacheLaptopPath(env, deviceId, itPath, isDir, itName);
    if (isDir) {
      const extraLabel = it?.info ? ` (${it.info})` : "";
      lines.push(`📂 *${escapeMd(itName)}*${escapeMd(extraLabel)}`);
      kb.push([{ text: `📂 ${itName.slice(0, 40)}${extraLabel.slice(0, 14)}`, callback_data: `laptop_fd_${code}_0` }]);
    } else {
      const sz = formatBytes(sizeBytes);
      lines.push(`📄 ${escapeMd(itName)} _(${sz})_`);
      kb.push([{ text: `📥 ${itName.slice(0, 34)} (${sz})`, callback_data: `laptop_fg_${code}` }]);
    }
  }

  // Navigasi halaman (Prev / Next)
  if (totalPages > 1) {
    const navRow = [];
    if (page > 0) navRow.push({ text: "⬅️ Sebelumnya", callback_data: `laptop_fd_${curCode}_${page - 1}` });
    navRow.push({ text: `Hal ${page + 1}/${totalPages}`, callback_data: `laptop_fd_${curCode}_${page}` });
    if (page + 1 < totalPages) navRow.push({ text: "Berikutnya ➡️", callback_data: `laptop_fd_${curCode}_${page + 1}` });
    kb.push(navRow);
  }

  // Tombol aksi folder (Kirim File ke Folder Ini + Cari File di Folder Ini)
  if (!isDrivesView) {
    kb.push([
      { text: "📤 Kirim File ke Folder Ini", callback_data: `laptop_fp_${curCode}` },
      { text: "🔍 Cari di Folder Ini", callback_data: `laptop_fs_${curCode}` }
    ]);
  }

  // Tombol Naik ke Folder Atas & Refresh
  const topNav = [];
  if (parentPath) {
    const parentCode = await cacheLaptopPath(env, deviceId, parentPath, 1, parentPath);
    topNav.push({ text: parentPath === "DRIVES" ? "💿 Daftar Drive" : "⬆️ Folder Atas", callback_data: `laptop_fd_${parentCode}_0` });
  }
  topNav.push({ text: "🔄 Refresh", callback_data: `laptop_fd_${curCode}_${page}` });
  kb.push(topNav);

  kb.push([
    { text: "📁 Beranda File Manager", callback_data: `laptop_fm_${deviceId}` },
    { text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }
  ]);

  const headerTitle = isDrivesView
    ? `💿 *Daftar Drive di* \`${escapeMd(devName)}\``
    : `📂 *Folder di* \`${escapeMd(devName)}\`\n📍 \`${escapeMd(curPath)}\``;

  const bodyText = items.length === 0
    ? "_(Folder kosong atau tidak ada item yang bisa dibaca)_"
    : lines.join("\n");

  const footer = totalItems > 0
    ? `\n\n_Total ${totalItems} item (Halaman ${page + 1}/${totalPages}). Ketuk file untuk mengambilnya ke Telegram, atau tekan 📤 untuk mengirim file ke folder ini._`
    : "";

  await sendText(env, chatId, `${headerTitle}\n\n${bodyText}${footer}`, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Render hasil file_search dari laptop dengan tombol ambil langsung
 */
export async function sendFileSearchTelegramResult(env, chatId, deviceId, devName, searchData) {
  await ensureLaptopPathCacheTable(env);
  const query = String(searchData?.query || "");
  const rootPath = String(searchData?.rootPath || "");
  const rawItems = searchData?.items;
  const items = Array.isArray(rawItems) ? rawItems : (rawItems && typeof rawItems === "object" ? [rawItems] : []);

  const kb = [];
  const lines = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const itName = String(it?.name || "file").slice(0, 64);
    const itPath = String(it?.path || "");
    const sz = formatBytes(it?.sizeBytes || 0);
    if (!itPath) continue;
    const code = await cacheLaptopPath(env, deviceId, itPath, 0, itName);
    lines.push(`${i + 1}. *${escapeMd(itName)}* _(${sz})_\n   \`${escapeMd(itPath)}\``);
    kb.push([{ text: `📥 Ambil ${itName.slice(0, 32)} (${sz})`, callback_data: `laptop_fg_${code}` }]);
  }

  kb.push([
    { text: "🔍 Cari File Lain", callback_data: `laptop_fq_fnd_${deviceId}` },
    { text: "📁 Beranda File Manager", callback_data: `laptop_fm_${deviceId}` }
  ]);
  kb.push([{ text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }]);

  const text = items.length === 0
    ? `🔍 *Hasil Pencarian File di* \`${escapeMd(devName)}\`\n\nTidak ditemukan file dengan kata kunci \`${escapeMd(query)}\`${rootPath ? ` di \`${escapeMd(rootPath)}\`` : ""}.`
    : `🔍 *Ditemukan ${items.length} File di* \`${escapeMd(devName)}\`\nKata kunci: \`${escapeMd(query)}\`\n\n${lines.join("\n")}\n\nKetuk salah satu tombol di bawah untuk langsung mengambil file ke Telegram:`;

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Ekstrak file_id, filename, dan size dari pesan media Telegram (document/photo/video/audio/voice)
 */
export function extractTelegramMediaInfo(message) {
  if (!message) return null;
  if (message.document) {
    return {
      fileId: message.document.file_id,
      fileName: sanitizeFileName(message.document.file_name || `dokumen_${Date.now()}`),
      fileSize: Number(message.document.file_size || 0),
      kind: "Dokumen"
    };
  }
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const best = message.photo[message.photo.length - 1];
    const cap = message.caption ? sanitizeFileName(message.caption).replace(/\.[^.]+$/, "") : `foto_telegram_${Date.now()}`;
    return {
      fileId: best.file_id,
      fileName: sanitizeFileName(`${cap}.jpg`),
      fileSize: Number(best.file_size || 0),
      kind: "Foto"
    };
  }
  if (message.video) {
    return {
      fileId: message.video.file_id,
      fileName: sanitizeFileName(message.video.file_name || `video_telegram_${Date.now()}.mp4`),
      fileSize: Number(message.video.file_size || 0),
      kind: "Video"
    };
  }
  if (message.audio) {
    return {
      fileId: message.audio.file_id,
      fileName: sanitizeFileName(message.audio.file_name || `audio_telegram_${Date.now()}.mp3`),
      fileSize: Number(message.audio.file_size || 0),
      kind: "Audio"
    };
  }
  if (message.voice) {
    return {
      fileId: message.voice.file_id,
      fileName: sanitizeFileName(`voice_telegram_${Date.now()}.ogg`),
      fileSize: Number(message.voice.file_size || 0),
      kind: "Pesan Suara"
    };
  }
  return null;
}

/**
 * HTTP Endpoint POST /api/laptop/file-upload (Laptop Windows 10 mengunggah binary file langsung ke Telegram)
 */
export async function handleLaptopFileUpload(request, env, verifyTokenFn, ensureTablesFn) {
  const token = request.headers.get("x-laptop-token") || "";
  if (!(await verifyTokenFn(env, token))) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const commandId = String(request.headers.get("x-command-id") || "").trim();
  const deviceId = String(request.headers.get("x-device-id") || "").trim();
  const rawNameHeader = request.headers.get("x-file-name") || "file_laptop";
  let decodedName = "file_laptop";
  try { decodedName = decodeURIComponent(rawNameHeader); } catch { decodedName = rawNameHeader; }
  const fileName = sanitizeFileName(decodedName, "file_laptop");

  if (!commandId) {
    return new Response(JSON.stringify({ ok: false, error: "Missing x-command-id" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const contentLen = Number(request.headers.get("content-length") || 0);
  if (contentLen > MAX_LAPTOP_TO_TG_BYTES + 1024) {
    return new Response(JSON.stringify({ ok: false, error: "File exceeds 25 MB limit" }), {
      status: 413,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  await ensureTablesFn(env);
  const cmd = await env.DB.prepare("SELECT * FROM laptop_commands WHERE id = ?").bind(commandId).first();
  if (!cmd || cmd.action !== "file_upload") {
    return new Response(JSON.stringify({ ok: false, error: "Upload command not found" }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }
  if (!["PENDING", "DISPATCHED", "RUNNING"].includes(cmd.status)) {
    return new Response(JSON.stringify({ ok: false, error: "Command already finalized" }), {
      status: 409,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const buf = await request.arrayBuffer();
  if (buf.byteLength === 0) {
    return new Response(JSON.stringify({ ok: false, error: "Empty file" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }
  if (buf.byteLength > MAX_LAPTOP_TO_TG_BYTES + 1024) {
    return new Response(JSON.stringify({ ok: false, error: "File exceeds 25 MB limit" }), {
      status: 413,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const dev = await env.DB.prepare("SELECT hostname FROM laptop_devices WHERE device_id = ?")
    .bind(cmd.device_id).first().catch(() => null);
  const devName = dev?.hostname || cmd.device_id;
  let origPath = "";
  try { origPath = JSON.parse(cmd.payload || "{}").path || ""; } catch {}

  const caption =
    `📥 File dari Laptop ${devName}\n` +
    `📄 ${fileName} (${formatBytes(buf.byteLength)})` +
    (origPath ? `\n📍 ${origPath}` : "");

  // Kirim langsung ke Telegram sendDocument dengan timeout 60 detik
  const form = new FormData();
  form.append("chat_id", String(cmd.requested_by));
  form.append("caption", caption.slice(0, 1000));
  form.append("reply_markup", JSON.stringify({
    inline_keyboard: [
      [
        { text: "📁 Beranda File Manager", callback_data: `laptop_fm_${cmd.device_id}` },
        { text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }
      ]
    ]
  }));
  form.append("document", new Blob([buf], { type: "application/octet-stream" }), fileName);

  const tgResp = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(60000)
  });
  const tgText = await tgResp.text();
  let tgJson = {};
  try { tgJson = JSON.parse(tgText); } catch {}
  if (!tgResp.ok || !tgJson.ok) {
    const errDesc = tgJson.description || `Telegram HTTP ${tgResp.status}`;
    await env.DB.prepare(
      "UPDATE laptop_commands SET status = 'FAILED', result_msg = ?, executed_at_ms = ? WHERE id = ?"
    ).bind(errDesc.slice(0, 240), Date.now(), commandId).run().catch(() => {});
    if (cmd.requested_by) {
      await sendText(env, cmd.requested_by,
        `⚠️ *Gagal Mengirim File ke Telegram*\n\n• 💻 *Laptop:* \`${escapeMd(devName)}\`\n• 📄 *File:* \`${escapeMd(fileName)}\`\n• Keterangan: ${escapeMd(errDesc)}`,
        { parse_mode: "Markdown" }
      ).catch(() => {});
    }
    return new Response(JSON.stringify({ ok: false, error: errDesc }), {
      status: 502,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const now = Date.now();
  const timeWib = new Date(now).toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  await env.DB.prepare(
    "UPDATE laptop_commands SET status = 'DONE', result_msg = ?, executed_at_ms = ? WHERE id = ?"
  ).bind(`Terkirim ${fileName} (${formatBytes(buf.byteLength)})`, now, commandId).run().catch(() => {});
  await env.DB.prepare(
    "UPDATE laptop_devices SET last_action = ?, last_seen = ? WHERE device_id = ?"
  ).bind(`file_upload (${fileName.slice(0, 24)} ${timeWib} WIB)`, now, deviceId || cmd.device_id).run().catch(() => {});

  return new Response(JSON.stringify({ ok: true, fileName, size: buf.byteLength }), {
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

/**
 * HTTP Endpoint GET /api/laptop/file-download?commandId=... (Streaming proxy aman Telegram -> Laptop tanpa membocorkan Bot Token)
 */
export async function handleLaptopFileDownload(request, env, verifyTokenFn, ensureTablesFn) {
  const token = request.headers.get("x-laptop-token") || "";
  if (!(await verifyTokenFn(env, token))) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  const url = new URL(request.url);
  const commandId = String(url.searchParams.get("commandId") || "").trim();
  if (!commandId) {
    return new Response(JSON.stringify({ ok: false, error: "Missing commandId" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  await ensureTablesFn(env);
  const cmd = await env.DB.prepare("SELECT * FROM laptop_commands WHERE id = ?").bind(commandId).first();
  if (!cmd || !["file_download", "print_file"].includes(cmd.action)) {
    return new Response(JSON.stringify({ ok: false, error: "Download command not found" }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }
  if (!["PENDING", "DISPATCHED", "RUNNING"].includes(cmd.status)) {
    return new Response(JSON.stringify({ ok: false, error: "Download link expired or completed" }), {
      status: 410,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  let payload = {};
  try { payload = JSON.parse(cmd.payload || "{}"); } catch {}
  const fileId = String(payload.fileId || "").trim();
  if (!fileId) {
    return new Response(JSON.stringify({ ok: false, error: "Missing Telegram fileId" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }

  try {
    const fileInfo = await telegram(env, "getFile", { file_id: fileId });
    if (!fileInfo?.file_path) {
      return new Response(JSON.stringify({ ok: false, error: "Telegram file_path not available" }), {
        status: 404,
        headers: { "content-type": "application/json; charset=utf-8" }
      });
    }
    const tgUrl = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${fileInfo.file_path}`;
    const tgResp = await fetch(tgUrl, { signal: AbortSignal.timeout(60000) });
    if (!tgResp.ok) {
      return new Response(JSON.stringify({ ok: false, error: `Telegram file fetch HTTP ${tgResp.status}` }), {
        status: 502,
        headers: { "content-type": "application/json; charset=utf-8" }
      });
    }
    const headers = new Headers({
      "content-type": "application/octet-stream",
      "cache-control": "no-store"
    });
    const cl = tgResp.headers.get("content-length");
    if (cl) headers.set("content-length", cl);
    return new Response(tgResp.body, { status: 200, headers });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: e?.message || "Telegram file fetch failed" }), {
      status: 502,
      headers: { "content-type": "application/json; charset=utf-8" }
    });
  }
}

/**
 * Generator blok kode PowerShell 5.1 untuk File Manager 2 Arah (disisipkan ke task_runner.ps1)
 * Menangani: file_list, file_search, file_upload (Laptop -> TG), dan file_download (TG -> Laptop).
 */
export function renderWindowsFileTasksPs1Lines() {
  return [
    "  function Resolve-LaptopDir([string]$Spec) {",
    "    if (-not $Spec -or $Spec -eq 'DRIVES') { return 'DRIVES' }",
    "    switch ($Spec.ToUpper()) {",
    "      'DESKTOP'   { return [Environment]::GetFolderPath('Desktop') }",
    "      'DOCUMENTS' { return [Environment]::GetFolderPath('MyDocuments') }",
    "      'PICTURES'  { return [Environment]::GetFolderPath('MyPictures') }",
    "      'DOWNLOADS' {",
    "        $dl = Join-Path $env:USERPROFILE 'Downloads'",
    "        if (Test-Path -LiteralPath $dl) { return $dl }",
    "        return $env:USERPROFILE",
    "      }",
    "      default { return $Spec }",
    "    }",
    "  }",
    "",
    "  if ($Action -eq 'file_list') {",
    "    $reqPath = if ($Payload -and $Payload.path) { [string]$Payload.path } else { 'DESKTOP' }",
    "    $pageNum = if ($Payload -and $null -ne $Payload.page) { [Math]::Max(0, [int]$Payload.page) } else { 0 }",
    "    $resolved = Resolve-LaptopDir $reqPath",
    "    if ($resolved -eq 'DRIVES') {",
    "      $drvItems = @()",
    "      foreach ($d in ([System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady })) {",
    "        $freeGb = [Math]::Round($d.AvailableFreeSpace / 1GB, 1)",
    "        $totGb = [Math]::Round($d.TotalSize / 1GB, 1)",
    "        $lbl = if ($d.VolumeLabel) { \"$($d.Name) ($($d.VolumeLabel))\" } else { $d.Name }",
    "        $drvItems += @{ name = $lbl; path = $d.RootDirectory.FullName; isDir = $true; sizeBytes = 0; info = \"sisa $freeGb/$totGb GB\" }",
    "      }",
    "      Send-TaskAck 'DONE' 'OK' @{ fileList = @{ currentPath = 'DRIVES'; parentPath = ''; page = 0; totalPages = 1; totalItems = $drvItems.Count; items = $drvItems } }",
    "      exit 0",
    "    }",
    "    if (-not (Test-Path -LiteralPath $resolved -PathType Container)) {",
    "      Send-TaskAck 'FAILED' \"Folder tidak ditemukan atau tidak dapat diakses: $resolved\"",
    "      exit 0",
    "    }",
    "    $dirEntries = @(Get-ChildItem -LiteralPath $resolved -Directory -ErrorAction SilentlyContinue | Sort-Object Name)",
    "    $fileEntries = @(Get-ChildItem -LiteralPath $resolved -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)",
    "    $allEntries = @()",
    "    foreach ($de in $dirEntries) {",
    "      $allEntries += @{ name = $de.Name; path = $de.FullName; isDir = $true; sizeBytes = 0 }",
    "    }",
    "    foreach ($fe in $fileEntries) {",
    "      $allEntries += @{ name = $fe.Name; path = $fe.FullName; isDir = $false; sizeBytes = [int64]$fe.Length }",
    "    }",
    "    $perPage = 10",
    "    $totalCnt = $allEntries.Count",
    "    $totalPgs = [Math]::Max(1, [int][Math]::Ceiling($totalCnt / $perPage))",
    "    if ($pageNum -ge $totalPgs) { $pageNum = $totalPgs - 1 }",
    "    $startI = $pageNum * $perPage",
    "    $slice = @()",
    "    if ($totalCnt -gt 0) {",
    "      $endI = [Math]::Min($totalCnt - 1, $startI + $perPage - 1)",
    "      for ($k = $startI; $k -le $endI; $k++) { $slice += $allEntries[$k] }",
    "    }",
    "    $parentDir = ''",
    "    try {",
    "      $di = New-Object System.IO.DirectoryInfo($resolved)",
    "      if ($di.Parent) { $parentDir = $di.Parent.FullName } else { $parentDir = 'DRIVES' }",
    "    } catch { $parentDir = 'DRIVES' }",
    "    Send-TaskAck 'DONE' 'OK' @{ fileList = @{ currentPath = $resolved; parentPath = $parentDir; page = $pageNum; totalPages = $totalPgs; totalItems = $totalCnt; items = $slice } }",
    "    exit 0",
    "  }",
    "",
    "  if ($Action -eq 'file_search') {",
    "    $qTxt = if ($Payload -and $Payload.query) { ([string]$Payload.query).Trim() } else { '' }",
    "    $rootSpec = if ($Payload -and $Payload.root) { [string]$Payload.root } else { 'USER' }",
    "    if ($qTxt.Length -lt 2) {",
    "      Send-TaskAck 'FAILED' 'Kata kunci pencarian file minimal 2 karakter.'",
    "      exit 0",
    "    }",
    "    $roots = @()",
    "    $rootLabel = $rootSpec",
    "    if ($rootSpec -eq 'USER' -or $rootSpec -eq 'DRIVES') {",
    "      $roots = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('MyDocuments'), (Join-Path $env:USERPROFILE 'Downloads')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique",
    "      $rootLabel = 'Desktop, Documents & Downloads'",
    "    } else {",
    "      $rDir = Resolve-LaptopDir $rootSpec",
    "      if (Test-Path -LiteralPath $rDir -PathType Container) { $roots = @($rDir); $rootLabel = $rDir }",
    "    }",
    "    $skipDirs = @('node_modules', '.git', 'AppData', 'Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', '$Recycle.Bin', 'System Volume Information')",
    "    $foundFiles = New-Object System.Collections.ArrayList",
    "    $visited = 0",
    "    $queue = New-Object System.Collections.Queue",
    "    foreach ($rt in $roots) { $queue.Enqueue(@{ p = $rt; d = 0 }) }",
    "    while ($queue.Count -gt 0 -and $visited -lt 3500 -and $foundFiles.Count -lt 25) {",
    "      $cur = $queue.Dequeue()",
    "      $curP = [string]$cur.p; $curD = [int]$cur.d",
    "      foreach ($fe in (Get-ChildItem -LiteralPath $curP -File -ErrorAction SilentlyContinue)) {",
    "        $visited++",
    "        if ($fe.Name -like \"*$qTxt*\") {",
    "          [void]$foundFiles.Add($fe)",
    "          if ($foundFiles.Count -ge 25) { break }",
    "        }",
    "      }",
    "      if ($curD -lt 4 -and $foundFiles.Count -lt 25) {",
    "        foreach ($de in (Get-ChildItem -LiteralPath $curP -Directory -ErrorAction SilentlyContinue)) {",
    "          if ($skipDirs -notcontains $de.Name) { $queue.Enqueue(@{ p = $de.FullName; d = ($curD + 1) }) }",
    "        }",
    "      }",
    "    }",
    "    $topMatches = @($foundFiles | Sort-Object LastWriteTime -Descending | Select-Object -First 8 | ForEach-Object {",
    "      @{ name = $_.Name; path = $_.FullName; isDir = $false; sizeBytes = [int64]$_.Length }",
    "    })",
    "    Send-TaskAck 'DONE' 'OK' @{ fileSearch = @{ query = $qTxt; rootPath = $rootLabel; items = $topMatches } }",
    "    exit 0",
    "  }",
    "",
    "  if ($Action -eq 'file_upload') {",
    "    $filePath = if ($Payload -and $Payload.path) { [string]$Payload.path } else { '' }",
    "    if (-not $filePath -or (-not (Test-Path -LiteralPath $filePath -PathType Leaf))) {",
    "      Send-TaskAck 'FAILED' \"File tidak ditemukan di laptop: $filePath\"",
    "      exit 0",
    "    }",
    "    $fi = Get-Item -LiteralPath $filePath",
    "    $maxBytes = 25 * 1024 * 1024",
    "    if ($fi.Length -le 0) {",
    "      Send-TaskAck 'FAILED' \"File kosong (0 byte): $($fi.Name)\"",
    "      exit 0",
    "    }",
    "    if ($fi.Length -gt $maxBytes) {",
    "      $mb = [Math]::Round($fi.Length / 1MB, 2)",
    "      Send-TaskAck 'FAILED' \"File '$($fi.Name)' terlalu besar ($mb MB). Batas kirim Laptop -> Telegram adalah 25 MB.\"",
    "      exit 0",
    "    }",
    "    $szKb = if ($fi.Length -ge 1MB) { \"$([Math]::Round($fi.Length / 1MB, 2)) MB\" } else { \"$([Math]::Round($fi.Length / 1KB, 1)) KB\" }",
    "    Send-TaskAck 'RUNNING' \"Sedang mengunggah '$($fi.Name)' ($szKb) dari laptop ke Telegram...\"",
    "    $upHeaders = @{",
    "      'x-laptop-token' = $Token",
    "      'x-command-id'   = $CommandId",
    "      'x-device-id'    = $DeviceId",
    "      'x-file-name'    = [System.Uri]::EscapeDataString($fi.Name)",
    "    }",
    "    try {",
    "      Invoke-WebRequest -Uri \"$WorkerOrigin/api/laptop/file-upload\" -Method Post -InFile $fi.FullName -Headers $upHeaders -ContentType 'application/octet-stream' -UseBasicParsing -TimeoutSec 180 | Out-Null",
    "    } catch {",
    "      Send-TaskAck 'FAILED' \"Gagal mengunggah '$($fi.Name)' ke Telegram: $($_.Exception.Message)\"",
    "    }",
    "    exit 0",
    "  }",
    "",
    "  if ($Action -eq 'file_download') {",
    "    $destSpec = if ($Payload -and $Payload.destDir) { [string]$Payload.destDir } else { 'DESKTOP' }",
    "    $rawFname = if ($Payload -and $Payload.fileName) { [string]$Payload.fileName } else { 'file_telegram.bin' }",
    "    $targetDir = Resolve-LaptopDir $destSpec",
    "    if (-not $targetDir -or $targetDir -eq 'DRIVES') { $targetDir = [Environment]::GetFolderPath('Desktop') }",
    "    if (-not (Test-Path -LiteralPath $targetDir -PathType Container)) {",
    "      New-Item -ItemType Directory -Path $targetDir -Force | Out-Null",
    "    }",
    "    $safeName = ($rawFname -replace '[\\\\/:*?\"<>|]', '_').Trim()",
    "    if (-not $safeName -or $safeName -eq '.' -or $safeName -eq '..') { $safeName = \"telegram_$(Get-Date -Format 'yyyyMMdd_HHmmss').bin\" }",
    "    $basePart = [System.IO.Path]::GetFileNameWithoutExtension($safeName)",
    "    $extPart = [System.IO.Path]::GetExtension($safeName)",
    "    $finalPath = Join-Path $targetDir $safeName",
    "    $dupIdx = 1",
    "    while (Test-Path -LiteralPath $finalPath) {",
    "      $finalPath = Join-Path $targetDir (\"${basePart} (${dupIdx})${extPart}\")",
    "      $dupIdx++",
    "    }",
    "    $dlUrl = \"$WorkerOrigin/api/laptop/file-download?commandId=$([System.Uri]::EscapeDataString($CommandId))\"",
    "    try {",
    "      Invoke-WebRequest -Uri $dlUrl -Headers @{ 'x-laptop-token' = $Token } -OutFile $finalPath -UseBasicParsing -TimeoutSec 180",
    "      $savedItem = Get-Item -LiteralPath $finalPath",
    "      $szTxt = if ($savedItem.Length -ge 1MB) { \"$([Math]::Round($savedItem.Length / 1MB, 2)) MB\" } else { \"$([Math]::Round($savedItem.Length / 1KB, 1)) KB\" }",
    "      Send-TaskAck 'DONE' \"File berhasil disimpan di laptop!`nNama: $($savedItem.Name)`nUkuran: $szTxt`nLokasi: $($savedItem.FullName)\"",
    "    } catch {",
    "      try { if (Test-Path -LiteralPath $finalPath) { Remove-Item -LiteralPath $finalPath -Force -ErrorAction SilentlyContinue } } catch {}",
    "      Send-TaskAck 'FAILED' \"Gagal mengunduh file '$safeName' ke laptop: $($_.Exception.Message)\"",
    "    }",
    "    exit 0",
    "  }",
    ""
  ];
}
