/**
 * web_forms_files.js - Penyimpanan & Unduhan File Lampiran Formulir Web (Mendukung SEMUA Jenis File)
 * Arsitektur hibrida tanpa butuh R2/S3 eksternal:
 * - File ukuran berapa pun hingga 20 MB (PDF, Word, Excel, Foto, Video, Audio, ZIP/RAR, APK, CAD, dll.)
 *   disimpan langsung ke Telegram Cloud (sendDocument dengan disable_content_type_detection=true) dan
 *   di-stream balik via CDN Telegram (nol beban RAM/D1), sekaligus admin langsung menerima filenya!
 * - Fallback otomatis ke BLOB D1 untuk file <= 700 KB apabila penyimpanan Telegram sedang tidak tersedia.
 * - Unduhan aman berproteksi token acak (?t=...) ATAU sesi Cookie Portal Klien (#90), selalu dikirim dengan
 *   Content-Disposition: attachment + X-Content-Type-Options: nosniff + CSP sandbox (anti Stored XSS).
 */

import { telegram } from "./telegram.js";

export const MAX_FORM_FILE_BYTES = 20 * 1024 * 1024; // 20 MB (batas download Telegram Bot API getFile)
export const D1_INLINE_MAX_BYTES = 700 * 1024;       // 700 KB batas fallback BLOB D1

function randomHex(byteLen = 12) {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return Array.from(buf, b => b.toString(16).padStart(2, "0")).join("");
}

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

export function formatFormFileSize(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function sanitizeUploadFileName(raw, fallback = "lampiran.bin") {
  const base = String(raw || "")
    .replace(/^.*[\\/]/, "")
    .replace(/[\x00-\x1f\x7f"<>|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
  return base || fallback;
}

function buildAttachmentDisposition(fileName) {
  const clean = sanitizeUploadFileName(fileName, "lampiran.bin");
  const asciiFallback = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const utf8Encoded = encodeURIComponent(clean);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`;
}

export function isFormFileDescriptor(val) {
  return Boolean(val && typeof val === "object" && val.__wf_file === true && val.id && val.name);
}

export function formatFormFieldValueText(val) {
  if (isFormFileDescriptor(val)) {
    return `📎 ${val.name} (${formatFormFileSize(val.size)})`;
  }
  return String(val ?? "").trim();
}

export function formatFormFieldValueCsv(val) {
  if (isFormFileDescriptor(val)) {
    return val.url ? `${val.name} (${val.url})` : `${val.name} (${formatFormFileSize(val.size)})`;
  }
  return String(val ?? "").trim();
}

export async function ensureWebFormFilesTable(env) {
  if (!env?.DB) return;
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS web_form_files (
        id TEXT PRIMARY KEY,
        form_id TEXT NOT NULL,
        entry_code TEXT NOT NULL,
        field_key TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        tg_file_id TEXT DEFAULT '',
        file_data BLOB,
        dl_token TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      )
    `).run();
    await env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS idx_wf_files_form_entry ON web_form_files(form_id, entry_code)"
    ).run().catch(() => {});
  } catch (e) {
    console.warn("ensureWebFormFilesTable warning:", e?.message || e);
  }
}

export async function deleteFormFilesByForm(env, formId) {
  if (!env?.DB || !formId) return;
  await ensureWebFormFilesTable(env);
  await env.DB.prepare("DELETE FROM web_form_files WHERE form_id = ?").bind(String(formId)).run().catch(() => {});
}

export async function deleteFormFilesByEntryCode(env, formId, entryCode) {
  if (!env?.DB || !formId || !entryCode) return;
  await ensureWebFormFilesTable(env);
  await env.DB.prepare("DELETE FROM web_form_files WHERE form_id = ? AND entry_code = ?")
    .bind(String(formId), String(entryCode)).run().catch(() => {});
}

async function resolveStorageChatId(env, preferredChatId = "") {
  const pref = String(preferredChatId || "").trim();
  if (pref && /^-?\d+$/.test(pref)) return pref;

  const envIds = String(env?.ADMIN_TELEGRAM_IDS || "").split(",").map(x => x.trim()).filter(Boolean);
  if (envIds.length > 0) return envIds[0];

  if (env?.DB) {
    try {
      const r1 = await env.DB.prepare("SELECT value FROM settings WHERE key='admin_telegram_ids'").first();
      if (r1?.value) {
        const first = String(r1.value).split(",").map(x => x.trim()).filter(Boolean)[0];
        if (first) return first;
      }
      const r2 = await env.DB.prepare(
        "SELECT value FROM settings WHERE key IN ('last_admin_chat_id', 'admin_chat_id') LIMIT 1"
      ).first();
      if (r2?.value && String(r2.value).trim()) return String(r2.value).trim();
    } catch {}
  }
  return "";
}

async function uploadBytesToTelegram(env, chatId, bytes, fileName, mimeType, caption) {
  if (!env?.TELEGRAM_BOT_TOKEN || !chatId) return "";
  try {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("disable_content_type_detection", "true");
    if (caption) form.append("caption", String(caption).slice(0, 950));
    const blob = new Blob([bytes], { type: mimeType || "application/octet-stream" });
    form.append("document", blob, fileName);

    const resp = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(25000)
    });
    const raw = await resp.text();
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch {}
    if (!resp.ok || !parsed?.ok || !parsed?.result) return "";
    const r = parsed.result;
    return String(
      r.document?.file_id ||
      r.video?.file_id ||
      r.audio?.file_id ||
      r.animation?.file_id ||
      r.voice?.file_id ||
      r.sticker?.file_id ||
      (Array.isArray(r.photo) && r.photo.length > 0 ? r.photo[r.photo.length - 1]?.file_id : "") ||
      ""
    ).trim();
  } catch (e) {
    console.warn("uploadBytesToTelegram warning:", e?.message || e);
    return "";
  }
}

/**
 * Simpan 1 file unggahan dari form publik (menerima SEMUA jenis file hingga 20 MB)
 */
export async function storeUploadedFormFile(env, { form, entryCode, fieldKey, fieldLabel, file, workerOrigin }) {
  await ensureWebFormFilesTable(env);

  const fileName = sanitizeUploadFileName(file?.name, "lampiran.bin");
  const mimeType = String(file?.type || "application/octet-stream").trim().slice(0, 120) || "application/octet-stream";
  const fileSize = Number(file?.size || 0);

  if (fileSize <= 0) {
    throw new Error(`File pada kolom "${fieldLabel}" kosong (0 byte).`);
  }
  if (fileSize > MAX_FORM_FILE_BYTES) {
    throw new Error(`File "${fileName}" (${formatFormFileSize(fileSize)}) melebihi batas maksimal 20 MB.`);
  }

  const ab = await file.arrayBuffer();
  const bytes = new Uint8Array(ab);
  const actualSize = bytes.byteLength;
  if (actualSize <= 0 || actualSize > MAX_FORM_FILE_BYTES) {
    throw new Error(`Ukuran file "${fileName}" tidak valid (maks. 20 MB).`);
  }

  const fileId = randomHex(6);    // 12 hex chars
  const dlToken = randomHex(12);  // 24 hex chars
  const nowMs = Date.now();
  const storageChatId = await resolveStorageChatId(env, form.created_by);
  const caption = `📎 Lampiran Formulir: ${form.title}\n🔖 Kode: #${entryCode}\n📋 Kolom: ${fieldLabel}\n📄 File: ${fileName} (${formatFormFileSize(actualSize)})`;

  let tgFileId = "";
  let inlineBlob = null;

  if (storageChatId && env?.TELEGRAM_BOT_TOKEN) {
    tgFileId = await uploadBytesToTelegram(env, storageChatId, bytes, fileName, mimeType, caption);
  }

  if (!tgFileId) {
    if (actualSize <= D1_INLINE_MAX_BYTES) {
      inlineBlob = bytes;
    } else {
      throw new Error(`Gagal menyimpan file besar "${fileName}" ke penyimpanan cloud. Silakan coba kirim ulang.`);
    }
  }

  await env.DB.prepare(`
    INSERT INTO web_form_files (id, form_id, entry_code, field_key, file_name, mime_type, file_size, tg_file_id, file_data, dl_token, created_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(fileId, form.id, entryCode, fieldKey, fileName, mimeType, actualSize, tgFileId, inlineBlob, dlToken, nowMs).run();

  const origin = String(workerOrigin || "").replace(/\/+$/, "");
  const pathUrl = `/api/forms/${encodeURIComponent(form.slug)}/files/${fileId}?t=${dlToken}`;
  return {
    __wf_file: true,
    id: fileId,
    name: fileName,
    size: actualSize,
    mime: mimeType,
    url: origin ? `${origin}${pathUrl}` : pathUrl
  };
}

/**
 * Handler HTTP GET /api/forms/<slug>/files/<fileId>?t=<dlToken>
 * Diizinkan jika: token ?t=... cocok ATAU klien sudah login di Portal Klien (#90)
 */
export async function handleWebFormFileDownload(request, env, pathname, url, { getFormBySlugFn, getPortalConfigFn, verifyPortalAuthFn }) {
  const m = pathname.match(/^\/api\/forms\/([a-z0-9_-]{1,64})\/files\/([a-z0-9_-]{4,32})\/?$/i);
  if (!m) return null;
  const slug = m[1].toLowerCase();
  const fileId = m[2];

  const form = await getFormBySlugFn(env, slug);
  if (!form) return new Response("Formulir tidak ditemukan.", { status: 404 });

  await ensureWebFormFilesTable(env);
  const fileRow = await env.DB.prepare(
    "SELECT * FROM web_form_files WHERE id = ? AND form_id = ?"
  ).bind(fileId, form.id).first();
  if (!fileRow) return new Response("File lampiran tidak ditemukan.", { status: 404 });

  const tokenParam = String(url?.searchParams?.get("t") || "").trim();
  const tokenOk = Boolean(tokenParam && timingSafeEqualStr(tokenParam, fileRow.dl_token));
  let portalOk = false;
  if (!tokenOk && typeof getPortalConfigFn === "function" && typeof verifyPortalAuthFn === "function") {
    const portal = await getPortalConfigFn(env, form.id);
    portalOk = await verifyPortalAuthFn(request, form.id, portal);
  }
  if (!tokenOk && !portalOk) {
    return new Response("Akses file ditolak. Silakan login Portal Klien atau gunakan link unduhan resmi.", { status: 401 });
  }

  const secHeaders = {
    "content-type": fileRow.mime_type || "application/octet-stream",
    "content-disposition": buildAttachmentDisposition(fileRow.file_name),
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cache-control": "private, max-age=3600"
  };

  // 1. Stream langsung dari Telegram CDN bila tersimpan dengan tg_file_id
  if (fileRow.tg_file_id && env?.TELEGRAM_BOT_TOKEN) {
    try {
      const meta = await telegram(env, "getFile", { file_id: fileRow.tg_file_id });
      if (meta?.file_path) {
        const tgUrl = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${meta.file_path}`;
        const upstream = await fetch(tgUrl, { signal: AbortSignal.timeout(25000) });
        if (upstream.ok && upstream.body) {
          const headers = new Headers(secHeaders);
          if (upstream.headers.has("content-length")) {
            headers.set("content-length", upstream.headers.get("content-length"));
          } else if (fileRow.file_size) {
            headers.set("content-length", String(fileRow.file_size));
          }
          return new Response(upstream.body, { status: 200, headers });
        }
      }
    } catch (e) {
      console.warn("Stream file formulir dari Telegram gagal:", e?.message || e);
    }
  }

  // 2. Fallback BLOB D1
  if (fileRow.file_data) {
    let u8 = null;
    if (fileRow.file_data instanceof ArrayBuffer) {
      u8 = new Uint8Array(fileRow.file_data);
    } else if (ArrayBuffer.isView(fileRow.file_data)) {
      u8 = new Uint8Array(fileRow.file_data.buffer, fileRow.file_data.byteOffset, fileRow.file_data.byteLength);
    } else if (Array.isArray(fileRow.file_data)) {
      u8 = new Uint8Array(fileRow.file_data);
    }
    if (u8) {
      return new Response(u8, { status: 200, headers: { ...secHeaders, "content-length": String(u8.byteLength) } });
    }
  }

  return new Response("File tidak tersedia di penyimpanan.", { status: 404 });
}
