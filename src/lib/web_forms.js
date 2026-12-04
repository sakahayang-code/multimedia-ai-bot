/**
 * web_forms.js - Pembuat Formulir Web, Buku Tamu, Pendaftaran & Survei Instan (Tanpa Coding)
 * Berjalan 100% di Cloudflare Worker + D1:
 * - Buat formulir dari 4 Template 1-Klik, AI (bahasa sehari-hari), atau format manual cepat
 * - Halaman web publik responsif (GET /f/<slug>) + Poster QR siap cetak (GET /f/<slug>/qr)
 * - Submit real-time (POST /api/forms/<slug>/submit) dengan kode bukti unik (#FRM-0001), anti-spam honeypot, & batas kuota
 * - Notifikasi instan ke Telegram Admin & opsional WhatsApp Gateway
 * - Lihat data berhalaman di Telegram & Export CSV/Excel 1-klik (UTF-8 BOM)
 */

import { sendText, answerCallback, sendDocument, sendPhoto } from "./telegram.js";
import { askGemini } from "./gemini.js";
import {
  getFormPortalConfig,
  deleteFormPortalConfig,
  isPortalExpired,
  verifyPortalRequestAuth,
  handleFormPortalCallback,
  handleFormPortalAdminInput,
  handleClientPortalPageRoute,
  handleClientPortalApiRoute
} from "./web_forms_portal.js";
import {
  MAX_FORM_FILE_BYTES,
  isFormFileDescriptor,
  formatFormFieldValueText,
  formatFormFieldValueCsv,
  ensureWebFormFilesTable,
  deleteFormFilesByForm,
  storeUploadedFormFile,
  handleWebFormFileDownload
} from "./web_forms_files.js";

export const FORM_THEMES = [
  { key: "blue", name: "Biru Modern", hex: "#2563eb", dark: "#1d4ed8", soft: "#eff6ff" },
  { key: "emerald", name: "Hijau Zamrud", hex: "#059669", dark: "#047857", soft: "#ecfdf5" },
  { key: "indigo", name: "Ungu Indigo", hex: "#4f46e5", dark: "#4338ca", soft: "#eef2ff" },
  { key: "amber", name: "Oranye Hangat", hex: "#d97706", dark: "#b45309", soft: "#fffbeb" },
  { key: "rose", name: "Merah Formal", hex: "#e11d48", dark: "#be123c", soft: "#fff1f2" }
];

export const FORM_TEMPLATES = {
  bukutamu: {
    key: "bukutamu",
    buttonLabel: "📖 Buku Tamu Digital",
    slugBase: "buku-tamu",
    title: "Buku Tamu Digital",
    subtitle: "Silakan isi data kunjungan Anda dengan lengkap. Terima kasih atas kunjungan Anda.",
    accentColor: "#2563eb",
    successMsg: "Terima kasih! Data kunjungan Anda telah tercatat di Buku Tamu Digital kami.",
    fields: [
      { key: "nama", label: "Nama Lengkap", type: "text", required: true, placeholder: "Masukkan nama lengkap Anda" },
      { key: "instansi", label: "Asal Instansi / Alamat", type: "text", required: true, placeholder: "Contoh: Dinas Pendidikan / Umum" },
      { key: "whatsapp", label: "No. WhatsApp / HP", type: "tel", required: true, placeholder: "08xxxxxxxxxx" },
      { key: "tujuan", label: "Ingin Bertemu Dengan", type: "text", required: false, placeholder: "Contoh: Kepala / Tata Usaha / Admin" },
      { key: "keperluan", label: "Keperluan Kunjungan", type: "textarea", required: true, placeholder: "Tuliskan tujuan atau keperluan kunjungan" }
    ]
  },
  daftar: {
    key: "daftar",
    buttonLabel: "📋 Pendaftaran Kegiatan",
    slugBase: "pendaftaran",
    title: "Formulir Pendaftaran Kegiatan",
    subtitle: "Lengkapi data diri Anda di bawah ini untuk mendaftar. Simpan kode registrasi setelah mengirim.",
    accentColor: "#059669",
    successMsg: "Pendaftaran Anda berhasil diterima! Harap simpan kode registrasi sebagai bukti pendaftaran.",
    fields: [
      { key: "nama", label: "Nama Lengkap", type: "text", required: true, placeholder: "Sesuai identitas resmi" },
      { key: "instansi", label: "Asal Sekolah / Instansi", type: "text", required: true, placeholder: "Nama sekolah / instansi / umum" },
      { key: "whatsapp", label: "No. WhatsApp Aktif", type: "tel", required: true, placeholder: "08xxxxxxxxxx" },
      { key: "email", label: "Alamat Email", type: "email", required: false, placeholder: "nama@email.com (opsional)" },
      { key: "kategori", label: "Kategori / Sesi", type: "select", required: true, options: ["Peserta Umum", "Pelajar / Mahasiswa", "Guru / Tenaga Pendidik", "Tamu Undangan"] },
      { key: "catatan", label: "Catatan Tambahan", type: "textarea", required: false, placeholder: "Opsional" }
    ]
  },
  layanan: {
    key: "layanan",
    buttonLabel: "🛒 Permintaan Layanan",
    slugBase: "permintaan-layanan",
    title: "Formulir Permintaan & Pemesanan Layanan",
    subtitle: "Sampaikan kebutuhan layanan atau berkas Anda, tim kami akan segera memprosesnya.",
    accentColor: "#4f46e5",
    successMsg: "Permintaan layanan Anda telah kami terima! Tim kami akan segera menghubungi Anda via WhatsApp.",
    fields: [
      { key: "nama", label: "Nama Pemohon", type: "text", required: true, placeholder: "Nama lengkap Anda" },
      { key: "whatsapp", label: "No. WhatsApp", type: "tel", required: true, placeholder: "08xxxxxxxxxx" },
      { key: "jenis", label: "Jenis Layanan", type: "select", required: true, options: ["Pembuatan Dokumen / Surat", "Layanan IT / Komputer", "Desain / Multimedia", "Konsultasi / Lainnya"] },
      { key: "tanggal", label: "Target Tanggal Dibutuhkan", type: "date", required: false, placeholder: "" },
      { key: "rincian", label: "Rincian Kebutuhan", type: "textarea", required: true, placeholder: "Jelaskan secara singkat apa yang dibutuhkan" },
      { key: "lampiran", label: "Lampiran File Pendukung", type: "file", required: false, placeholder: "" }
    ]
  },
  survei: {
    key: "survei",
    buttonLabel: "⭐ Survei Kepuasan",
    slugBase: "survei-kepuasan",
    title: "Survei Kepuasan & Masukan",
    subtitle: "Pendapat Anda sangat berarti untuk meningkatkan kualitas layanan kami.",
    accentColor: "#d97706",
    successMsg: "Terima kasih atas penilaian dan masukan berharga yang Anda berikan!",
    fields: [
      { key: "nama", label: "Nama (Opsional)", type: "text", required: false, placeholder: "Boleh dikosongkan / anonim" },
      { key: "penilaian", label: "Penilaian Layanan", type: "select", required: true, options: ["⭐⭐⭐⭐⭐ Sangat Puas", "⭐⭐⭐⭐ Puas", "⭐⭐⭐ Cukup", "⭐⭐ Kurang Puas", "⭐ Sangat Kurang"] },
      { key: "kelebihan", label: "Hal yang Sudah Baik", type: "textarea", required: false, placeholder: "Apa yang paling Anda sukai?" },
      { key: "saran", label: "Saran & Masukan Perbaikan", type: "textarea", required: true, placeholder: "Tuliskan saran perbaikan untuk kami" }
    ]
  },
  berkas: {
    key: "berkas",
    buttonLabel: "📎 Pengumpulan Berkas / File",
    slugBase: "pengumpulan-berkas",
    title: "Formulir Pengumpulan Berkas & File",
    subtitle: "Unggah dokumen, foto, arsip, atau file jenis apapun secara langsung (maks. 20 MB per file).",
    accentColor: "#2563eb",
    successMsg: "Terima kasih! Berkas Anda telah berhasil diunggah dan tercatat dengan aman.",
    fields: [
      { key: "nama", label: "Nama Lengkap", type: "text", required: true, placeholder: "Masukkan nama lengkap Anda" },
      { key: "instansi", label: "Asal Instansi / Kelas / Unit", type: "text", required: true, placeholder: "Contoh: Kelas XII / Staf TU / Umum" },
      { key: "whatsapp", label: "No. WhatsApp", type: "tel", required: true, placeholder: "08xxxxxxxxxx" },
      { key: "berkas_utama", label: "Upload Berkas Utama", type: "file", required: true, placeholder: "" },
      { key: "lampiran_tambahan", label: "Lampiran Tambahan", type: "file", required: false, placeholder: "" },
      { key: "keterangan", label: "Keterangan", type: "textarea", required: false, placeholder: "Catatan tambahan (opsional)" }
    ]
  }
};

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getThemeByHex(hex) {
  const h = String(hex || "").toLowerCase();
  return FORM_THEMES.find(t => t.hex.toLowerCase() === h) || FORM_THEMES[0];
}

function formatWibDateTime(ms) {
  const d = new Date(Number(ms || Date.now()));
  const datePart = d.toLocaleDateString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
  const timePart = d.toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit"
  });
  return `${datePart} ${timePart} WIB`;
}

export function slugifyFormTitle(raw) {
  const clean = String(raw || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, " ")
    .replace(/_/g, "-")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 36);
  return clean || "formulir";
}

function fieldKeyFromLabel(label, idx, usedSet) {
  let base = String(label || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 24) || `kolom_${idx + 1}`;
  let key = base;
  let n = 2;
  while (usedSet.has(key)) {
    key = `${base}_${n++}`;
  }
  usedSet.add(key);
  return key;
}

/**
 * Parse daftar kolom cepat yang diketik admin menjadi definisi fields terstruktur.
 * Contoh: "Nama Lengkap, Asal Sekolah, No WA, Kategori (Siswa/Guru/Umum), Catatan?"
 * - Akhiran "?" -> opsional (required: false), lainnya wajib (required: true)
 * - "(Opsi 1/Opsi 2/Opsi 3)" -> dropdown select
 * - Deteksi otomatis tipe: tel, email, date, number, textarea, text
 */
export function parseFieldsSpec(rawSpec) {
  const parts = String(rawSpec || "")
    .split(/[,;\n]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 15);

  const used = new Set();
  const fields = [];
  for (let i = 0; i < parts.length; i++) {
    let item = parts[i];
    let required = true;
    if (item.endsWith("?")) {
      required = false;
      item = item.slice(0, -1).trim();
    } else if (item.endsWith("*")) {
      required = true;
      item = item.slice(0, -1).trim();
    }
    if (/\(opsional\)/i.test(item)) {
      required = false;
      item = item.replace(/\(opsional\)/ig, "").trim();
    }

    let explicitFile = false;
    if (/(\[file\]|\(file\))\s*$/i.test(item)) {
      explicitFile = true;
      item = item.replace(/(\[file\]|\(file\))\s*$/i, "").trim();
    }

    let options = null;
    const optMatch = item.match(/\(([^()]+)\)\s*$/);
    if (!explicitFile && optMatch && (optMatch[1].includes("/") || optMatch[1].includes("|"))) {
      options = optMatch[1]
        .split(/[\/|]+/)
        .map(o => o.trim())
        .filter(Boolean)
        .slice(0, 12);
      item = item.slice(0, optMatch.index).trim();
    }

    const label = item.slice(0, 64);
    if (!label) continue;
    const low = label.toLowerCase();
    let type = "text";
    let placeholder = `Masukkan ${label.toLowerCase()}`;

    if (explicitFile) {
      type = "file";
      placeholder = "";
    } else if (options && options.length >= 2) {
      type = "select";
      placeholder = "";
    } else if (/\b(file|berkas|dokumen|lampiran|upload|unggah|foto|gambar|cv|ktp|ijazah|bukti|surat|pdf|zip|video|audio|karya|scan|sertifikat)\b/.test(low)) {
      type = "file";
      placeholder = "";
    } else if (/\b(wa|whatsapp|hp|telepon|telp|phone|no\.?\s*hp|nomor\s*hp)\b/.test(low)) {
      type = "tel";
      placeholder = "08xxxxxxxxxx";
    } else if (/\b(email|e-mail|surel)\b/.test(low)) {
      type = "email";
      placeholder = "nama@email.com";
    } else if (/\b(tanggal|tgl|date|lahir)\b/.test(low)) {
      type = "date";
      placeholder = "";
    } else if (/\b(jumlah|umur|usia|nominal|nilai|qty|kuantitas)\b/.test(low)) {
      type = "number";
      placeholder = "Masukkan angka";
    } else if (/\b(alamat|catatan|pesan|keperluan|rincian|deskripsi|saran|masukan|keluhan|keterangan|komentar)\b/.test(low)) {
      type = "textarea";
      placeholder = `Tuliskan ${label.toLowerCase()} di sini`;
    }

    const fieldObj = {
      key: fieldKeyFromLabel(label, i, used),
      label,
      type,
      required,
      placeholder
    };
    if (options && options.length >= 2) {
      fieldObj.options = options;
    }
    fields.push(fieldObj);
  }
  return fields;
}

export function sanitizeFieldList(rawFields) {
  if (!Array.isArray(rawFields)) return [];
  const allowedTypes = new Set(["text", "tel", "email", "number", "date", "select", "textarea", "file"]);
  const used = new Set();
  const out = [];
  for (let i = 0; i < Math.min(rawFields.length, 15); i++) {
    const f = rawFields[i];
    if (!f || typeof f !== "object") continue;
    const label = String(f.label || f.name || "").trim().slice(0, 64);
    if (!label) continue;
    let type = String(f.type || "text").toLowerCase();
    if (!allowedTypes.has(type)) type = "text";
    const options = Array.isArray(f.options)
      ? f.options.map(x => String(x || "").trim().slice(0, 60)).filter(Boolean).slice(0, 12)
      : [];
    if (type === "select" && options.length < 2) type = "text";
    const key = fieldKeyFromLabel(String(f.key || label), i, used);
    const clean = {
      key,
      label,
      type,
      required: f.required !== false,
      placeholder: String(f.placeholder || "").trim().slice(0, 80)
    };
    if (type === "select") clean.options = options;
    out.push(clean);
  }
  return out;
}

export async function ensureWebFormsTables(env) {
  if (!env?.DB) return;
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS web_forms (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        subtitle TEXT DEFAULT '',
        accent_color TEXT DEFAULT '#2563eb',
        fields_json TEXT NOT NULL,
        success_msg TEXT DEFAULT '',
        is_open INTEGER NOT NULL DEFAULT 1,
        notify_tg INTEGER NOT NULL DEFAULT 1,
        notify_wa_phone TEXT DEFAULT '',
        max_entries INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS web_form_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        form_id TEXT NOT NULL,
        entry_code TEXT NOT NULL,
        data_json TEXT NOT NULL,
        submitter_ip TEXT,
        user_agent TEXT,
        created_at_ms INTEGER NOT NULL
      )
    `).run();
    await env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS idx_wf_entries_form ON web_form_entries(form_id, created_at_ms DESC)"
    ).run().catch(() => {});
    await ensureWebFormFilesTable(env);
  } catch (e) {
    console.warn("ensureWebFormsTables warning:", e?.message || e);
  }
}

async function generateUniqueSlug(env, baseSlug) {
  const clean = slugifyFormTitle(baseSlug);
  const exists = await env.DB.prepare("SELECT id FROM web_forms WHERE slug = ?").bind(clean).first();
  if (!exists) return clean;
  for (let n = 2; n <= 99; n++) {
    const candidate = `${clean.slice(0, 32)}-${n}`;
    const clash = await env.DB.prepare("SELECT id FROM web_forms WHERE slug = ?").bind(candidate).first();
    if (!clash) return candidate;
  }
  return `${clean.slice(0, 28)}-${crypto.randomUUID().slice(0, 4)}`;
}

export async function createWebForm(env, spec) {
  await ensureWebFormsTables(env);
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const title = String(spec.title || "Formulir Baru").trim().slice(0, 80);
  const subtitle = String(spec.subtitle || "").trim().slice(0, 240);
  const fields = sanitizeFieldList(spec.fields);
  if (fields.length === 0) {
    throw new Error("Formulir harus memiliki minimal 1 kolom isian.");
  }
  const slug = await generateUniqueSlug(env, spec.slugBase || title);
  const accent = getThemeByHex(spec.accentColor).hex;
  const successMsg = String(spec.successMsg || "Terima kasih! Data Anda telah berhasil dikirim.").trim().slice(0, 240);
  const createdBy = String(spec.createdBy || "");

  await env.DB.prepare(`
    INSERT INTO web_forms (id, slug, title, subtitle, accent_color, fields_json, success_msg, is_open, notify_tg, notify_wa_phone, max_entries, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, '', 0, ?)
  `).bind(id, slug, title, subtitle, accent, JSON.stringify(fields), successMsg, createdBy).run();

  return await getWebFormById(env, id);
}

export async function listWebForms(env) {
  await ensureWebFormsTables(env);
  if (!env?.DB) return [];
  const { results } = await env.DB.prepare(`
    SELECT f.*, (SELECT COUNT(*) FROM web_form_entries e WHERE e.form_id = f.id) AS entry_count
    FROM web_forms f
    ORDER BY f.created_at DESC, f.rowid DESC
  `).all();
  return (results || []).map(row => ({
    ...row,
    entry_count: Number(row.entry_count || 0),
    fields: (() => { try { return JSON.parse(row.fields_json || "[]"); } catch { return []; } })()
  }));
}

export async function getWebFormById(env, id) {
  await ensureWebFormsTables(env);
  if (!env?.DB || !id) return null;
  const row = await env.DB.prepare(`
    SELECT f.*, (SELECT COUNT(*) FROM web_form_entries e WHERE e.form_id = f.id) AS entry_count
    FROM web_forms f WHERE f.id = ?
  `).bind(String(id)).first();
  if (!row) return null;
  return {
    ...row,
    entry_count: Number(row.entry_count || 0),
    fields: (() => { try { return JSON.parse(row.fields_json || "[]"); } catch { return []; } })()
  };
}

export async function getWebFormBySlug(env, slug) {
  await ensureWebFormsTables(env);
  if (!env?.DB || !slug) return null;
  const clean = String(slug).trim().toLowerCase();
  const row = await env.DB.prepare(`
    SELECT f.*, (SELECT COUNT(*) FROM web_form_entries e WHERE e.form_id = f.id) AS entry_count
    FROM web_forms f WHERE LOWER(f.slug) = ?
  `).bind(clean).first();
  if (!row) return null;
  return {
    ...row,
    entry_count: Number(row.entry_count || 0),
    fields: (() => { try { return JSON.parse(row.fields_json || "[]"); } catch { return []; } })()
  };
}

export async function deleteWebForm(env, formId) {
  await ensureWebFormsTables(env);
  if (!env?.DB || !formId) return false;
  await env.DB.prepare("DELETE FROM web_form_entries WHERE form_id = ?").bind(String(formId)).run().catch(() => {});
  await deleteFormFilesByForm(env, String(formId));
  await deleteFormPortalConfig(env, String(formId));
  await env.DB.prepare("DELETE FROM web_forms WHERE id = ?").bind(String(formId)).run();
  return true;
}

/**
 * Buat formulir otomatis dari kalimat bebas menggunakan AI (fallback ke parser pintar jika AI sibuk)
 */
async function generateFormSpecWithAi(env, userIdea) {
  const prompt =
    "Anda adalah perancang formulir web berbahasa Indonesia. " +
    "Berdasarkan permintaan pengguna berikut, kembalikan HANYA JSON valid (tanpa markdown fence, tanpa teks tambahan) dengan struktur:\n" +
    "{\"title\":\"Judul Singkat\",\"subtitle\":\"Deskripsi singkat 1 kalimat\",\"slugBase\":\"slug-pendek\",\"accentColor\":\"#2563eb\",\"successMsg\":\"Pesan terima kasih\",\"fields\":[{\"label\":\"Nama Lengkap\",\"type\":\"text\",\"required\":true,\"placeholder\":\"...\"}]}\n" +
    "Tipe field yang diperbolehkan hanya: text, tel, email, number, date, select (wajib punya array options minimal 2 item), textarea, file (untuk unggah file/dokumen/foto/berkas jenis apapun).\n" +
    "Maksimal 10 kolom, gunakan bahasa Indonesia yang sopan dan jelas.\n" +
    "accentColor pilih salah satu: #2563eb, #059669, #4f46e5, #d97706, #e11d48.\n\n" +
    `Permintaan pengguna: ${String(userIdea || "").slice(0, 600)}`;

  try {
    const raw = await askGemini(env, { prompt, tier: "light" });
    const text = String(raw || "").trim();
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      const fields = sanitizeFieldList(parsed.fields);
      if (parsed.title && fields.length > 0) {
        return {
          title: String(parsed.title).slice(0, 80),
          subtitle: String(parsed.subtitle || "").slice(0, 240),
          slugBase: String(parsed.slugBase || parsed.title),
          accentColor: parsed.accentColor || "#2563eb",
          successMsg: String(parsed.successMsg || "Terima kasih! Data Anda telah berhasil kami terima.").slice(0, 240),
          fields
        };
      }
    }
  } catch (err) {
    console.warn("generateFormSpecWithAi fallback:", err?.message || err);
  }

  // Fallback deterministik cerdas jika AI sedang rate-limit
  const cleanTitle = String(userIdea || "Formulir Online").split(/[.,|\n]/)[0].trim().slice(0, 64) || "Formulir Online";
  const wantsFile = /\b(file|berkas|upload|unggah|lampiran|dokumen|foto|cv|ktp|pdf|bukti)\b/i.test(String(userIdea || ""));
  const guessedFields = parseFieldsSpec(
    wantsFile
      ? "Nama Lengkap, No. WhatsApp, Upload File / Berkas, Keterangan?"
      : "Nama Lengkap, No. WhatsApp, Asal Instansi / Alamat?, Keterangan / Catatan"
  );
  return {
    title: cleanTitle,
    subtitle: "Silakan lengkapi formulir di bawah ini dengan benar.",
    slugBase: cleanTitle,
    accentColor: "#2563eb",
    successMsg: "Terima kasih! Data Anda telah berhasil tercatat.",
    fields: guessedFields
  };
}

/**
 * Bangun file CSV siap buka di Microsoft Excel Indonesia (dengan UTF-8 BOM & sanitasi formula)
 */
export function buildFormEntriesCsv(form, entries) {
  const fields = Array.isArray(form.fields) ? form.fields : [];
  const csvCell = (val) => {
    let s = String(val ?? "").replace(/\r\n/g, " ").replace(/[\r\n]/g, " ");
    // Cegah CSV formula injection (=, @, tab) sambil tetap menjaga nomor telepon +62 utuh jika diawali angka/+62
    if (/^[=@\t]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };

  const headers = ["No", "Kode Bukti", "Waktu Kirim (WIB)", ...fields.map(f => f.label)];
  const lines = [headers.map(csvCell).join(",")];

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    let data = {};
    try { data = JSON.parse(e.data_json || "{}"); } catch {}
    const row = [
      i + 1,
      e.entry_code || "-",
      formatWibDateTime(e.created_at_ms),
      ...fields.map(f => formatFormFieldValueCsv(data[f.key]))
    ];
    lines.push(row.map(csvCell).join(","));
  }

  return "\uFEFF" + lines.join("\r\n");
}

// ============================================================================
// TELEGRAM ADMIN UI (/form, /formulir, menu_admin_forms, wf_*)
// ============================================================================

export async function sendAdminWebFormsMenu(env, chatId, workerOrigin, page = 0) {
  const forms = await listWebForms(env);
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");

  const kb = [
    [
      { text: "✨ Buat Form Pakai AI", callback_data: "wf_new_ai" },
      { text: "⚡ Template 1-Klik", callback_data: "wf_templates" }
    ],
    [{ text: "✍️ Buat Form Manual Cepat", callback_data: "wf_new_manual" }]
  ];

  let text = "📝 *Pembuat Formulir Web Instan (Tanpa Coding)*\n\n";
  if (forms.length === 0) {
    text +=
      "Belum ada formulir web yang dibuat.\n\n" +
      "Anda bisa membuat halaman formulir modern (Buku Tamu, Pendaftaran, Pemesanan, atau Survei) langsung dari sini dalam hitungan detik:\n" +
      "• Link publik otomatis (`" + escapeMd(origin) + "/f/...`)\n" +
      "• Kode bukti registrasi & Poster QR siap cetak\n" +
      "• Notifikasi real-time ke Telegram & opsional WhatsApp\n" +
      "• Rekap data bisa langsung di-export ke *CSV/Excel*\n\n" +
      "Pilih cara pembuatan formulir di bawah:";
  } else {
    const PAGE_SIZE = 8;
    const totalPages = Math.max(1, Math.ceil(forms.length / PAGE_SIZE));
    const safePage = Math.min(totalPages - 1, Math.max(0, Number(page) || 0));
    const slice = forms.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
    const totalEntries = forms.reduce((acc, f) => acc + f.entry_count, 0);

    text +=
      `📊 *Ringkasan:* *${forms.length} formulir* | *${totalEntries} total isian*` +
      (totalPages > 1 ? ` — Hal. *${safePage + 1}/${totalPages}*` : "") +
      `\n\n`;

    for (let i = 0; i < slice.length; i++) {
      const f = slice[i];
      const idx = safePage * PAGE_SIZE + i + 1;
      const statusIcon = f.is_open ? "🟢" : "🔴";
      const quotaTxt = f.max_entries > 0 ? `/${f.max_entries}` : "";
      text += `${idx}. ${statusIcon} *${escapeMd(f.title)}* — *${f.entry_count}${quotaTxt} data*\n   🔗 \`/f/${escapeMd(f.slug)}\`\n`;
      kb.push([
        {
          text: `${statusIcon} ${f.title.slice(0, 28)} (${f.entry_count}${quotaTxt})`,
          callback_data: `wf_view_${f.id}`
        }
      ]);
    }

    if (totalPages > 1) {
      const nav = [];
      if (safePage > 0) nav.push({ text: `⬅️ Hal. ${safePage}`, callback_data: `wf_pg_${safePage - 1}` });
      if (safePage < totalPages - 1) nav.push({ text: `Hal. ${safePage + 2} ➡️`, callback_data: `wf_pg_${safePage + 1}` });
      if (nav.length > 0) kb.push(nav);
    }
    text += "\n_Ketuk salah satu formulir di bawah untuk melihat link, QR Code, data masuk, atau export Excel/CSV._";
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

export async function sendWebFormTemplatesMenu(env, chatId) {
  const kb = [
    [
      { text: FORM_TEMPLATES.bukutamu.buttonLabel, callback_data: "wf_tpl_bukutamu" },
      { text: FORM_TEMPLATES.daftar.buttonLabel, callback_data: "wf_tpl_daftar" }
    ],
    [
      { text: FORM_TEMPLATES.layanan.buttonLabel, callback_data: "wf_tpl_layanan" },
      { text: FORM_TEMPLATES.survei.buttonLabel, callback_data: "wf_tpl_survei" }
    ],
    [
      { text: FORM_TEMPLATES.berkas.buttonLabel, callback_data: "wf_tpl_berkas" }
    ],
    [{ text: "🔙 Kembali ke Daftar Formulir", callback_data: "menu_admin_forms" }]
  ];

  await sendText(env, chatId,
    "⚡ *Pilih Template Formulir 1-Klik*\n\n" +
    "• *📖 Buku Tamu Digital:* Nama, Instansi, No. WA, Bertemu Dengan, Keperluan.\n" +
    "• *📋 Pendaftaran Kegiatan:* Nama, Sekolah/Instansi, No. WA, Email, Kategori, Catatan.\n" +
    "• *🛒 Permintaan Layanan:* Nama, No. WA, Jenis Layanan, Tanggal, Rincian, Lampiran File.\n" +
    "• *⭐ Survei Kepuasan:* Nama (opsional), Rating Bintang, Hal Baik, Saran.\n" +
    "• *📎 Pengumpulan Berkas / Upload File:* Khusus unggah file jenis apapun (PDF, Office, Foto, Video, ZIP, dll. hingga 20 MB).\n\n" +
    "Semua kolom & pengaturan tetap bisa diubah kapan saja setelah dibuat:",
    {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: kb }
    }
  );
}

export async function sendWebFormDetail(env, chatId, form, workerOrigin) {
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const formUrl = `${origin}/f/${form.slug}`;
  const qrPosterUrl = `${origin}/f/${form.slug}/qr`;
  const theme = getThemeByHex(form.accent_color);
  const portal = await getFormPortalConfig(env, form.id);
  const portalStatus = !portal.enabled
    ? "⚪ Nonaktif"
    : (isPortalExpired(portal) ? "⏰ Kedaluwarsa" : `🟢 Aktif (PIN: \`${escapeMd(portal.pinHint)}\`)`);
  const quotaStr = form.max_entries > 0 ? `${form.entry_count} / ${form.max_entries} pendaftar` : `${form.entry_count} isian (tanpa batas)`;
  const fieldPreview = (form.fields || [])
    .map((f, i) => `  ${i + 1}. ${f.type === "file" ? "📎 " : ""}${escapeMd(f.label)}${f.required ? " (wajib)" : " (opsional)"}`)
    .join("\n");

  const text =
    `📝 *${escapeMd(form.title)}*\n` +
    (form.subtitle ? `${escapeMd(form.subtitle)}\n\n` : "\n") +
    `• 📌 *Status:* ${form.is_open ? "🟢 *BUKA* (Menerima isian)" : "🔴 *DITUTUP*"}\n` +
    `• 📊 *Total Data:* *${quotaStr}*\n` +
    `• 🔗 *Link Publik:* ${formUrl}\n` +
    `• 💼 *Portal Klien:* ${portalStatus}\n` +
    `• 🎨 *Tema:* ${theme.name}\n` +
    `• 🔔 *Notif Telegram:* ${form.notify_tg ? "✅ Aktif" : "⚪ Nonaktif"}\n` +
    `• 💬 *Notif WhatsApp:* \`${escapeMd(form.notify_wa_phone || "Nonaktif")}\`\n\n` +
    `*Kolom Formulir (${(form.fields || []).length}):*\n${fieldPreview}`;

  const kb = [
    [
      { text: "🔗 Buka Formulir Web", url: formUrl },
      { text: "📱 Poster QR Cetak", url: qrPosterUrl }
    ],
    [
      { text: `💼 Portal Klien (${portal.enabled ? "Aktif" : "Atur"})`, callback_data: `wf_pt_${form.id}` }
    ],
    [
      { text: `📊 Lihat Data (${form.entry_count})`, callback_data: `wf_ent_${form.id}_0` },
      { text: "📥 Export CSV / Excel", callback_data: `wf_csv_${form.id}` }
    ],
    [
      { text: "🖼️ Kirim Gambar QR", callback_data: `wf_qr_${form.id}` },
      { text: form.is_open ? "🔴 Tutup Form" : "🟢 Buka Form", callback_data: `wf_tog_${form.id}` }
    ],
    [
      { text: "📎 + Kolom File", callback_data: `wf_addf_${form.id}` },
      { text: "✏️ Ubah Kolom", callback_data: `wf_ef_${form.id}` }
    ],
    [
      { text: "🔢 Atur Kuota", callback_data: `wf_qt_${form.id}` },
      { text: "💬 Notif WA", callback_data: `wf_wa_${form.id}` }
    ],
    [
      { text: "🎨 Warna Tema", callback_data: `wf_thm_${form.id}` },
      { text: "🗑️ Hapus Form", callback_data: `wf_delc_${form.id}` }
    ],
    [{ text: "📋 Semua Form", callback_data: "menu_admin_forms" }]
  ];

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: kb }
  });
}

async function sendWebFormEntriesPage(env, chatId, form, page = 0) {
  const PAGE_SIZE = 5;
  const safePage = Math.max(0, Number(page) || 0);
  const { results } = await env.DB.prepare(
    "SELECT * FROM web_form_entries WHERE form_id = ? ORDER BY created_at_ms DESC, id DESC LIMIT ? OFFSET ?"
  ).bind(form.id, PAGE_SIZE, safePage * PAGE_SIZE).all();

  const entries = results || [];
  const totalPages = Math.max(1, Math.ceil(form.entry_count / PAGE_SIZE));

  let text = `📊 *Data Masuk: ${escapeMd(form.title)}*\n`;
  text += `Total: *${form.entry_count} data* (Hal. *${safePage + 1}/${totalPages}*)\n\n`;

  if (entries.length === 0) {
    text += "_Belum ada yang mengisi formulir ini._";
  } else {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      let data = {};
      try { data = JSON.parse(e.data_json || "{}"); } catch {}
      text += `*#${escapeMd(e.entry_code)}* — ${formatWibDateTime(e.created_at_ms)}\n`;
      for (const f of (form.fields || [])) {
        const rawV = data[f.key];
        if (isFormFileDescriptor(rawV)) {
          text += `• ${escapeMd(f.label)}: ${escapeMd(formatFormFieldValueText(rawV))}\n`;
          if (rawV.url) text += `  ⬇️ ${rawV.url}\n`;
        } else {
          const val = String(rawV ?? "").trim();
          if (val) {
            text += `• ${escapeMd(f.label)}: ${escapeMd(val.slice(0, 140))}\n`;
          }
        }
      }
      text += "\n";
    }
  }

  const kb = [];
  if (totalPages > 1) {
    const nav = [];
    if (safePage > 0) nav.push({ text: `⬅️ Hal. ${safePage}`, callback_data: `wf_ent_${form.id}_${safePage - 1}` });
    if (safePage < totalPages - 1) nav.push({ text: `Hal. ${safePage + 2} ➡️`, callback_data: `wf_ent_${form.id}_${safePage + 1}` });
    if (nav.length > 0) kb.push(nav);
  }
  kb.push([
    { text: "📥 Export CSV / Excel", callback_data: `wf_csv_${form.id}` },
    { text: "🔄 Refresh", callback_data: `wf_ent_${form.id}_${safePage}` }
  ]);
  kb.push([{ text: "🔙 Detail Formulir", callback_data: `wf_view_${form.id}` }]);

  await sendText(env, chatId, text, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: kb }
  });
}

/**
 * Handler callback tombol Formulir Web (return true jika ditangani)
 */
export async function handleWebFormsCallback(env, query, chatId, admin, workerOrigin) {
  const data = query?.data || "";
  if (data !== "menu_admin_forms" && !data.startsWith("wf_")) {
    return false;
  }
  if (!admin) {
    await answerCallback(env, query.id, "Fitur Formulir Web khusus administrator!", true);
    return true;
  }
  const userId = String(query?.from?.id || chatId);
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");

  if (data === "menu_admin_forms") {
    await answerCallback(env, query.id, "Memuat formulir web...");
    await sendAdminWebFormsMenu(env, chatId, origin, 0);
    return true;
  }

  if (data.startsWith("wf_pg_")) {
    const pg = Math.max(0, parseInt(data.slice("wf_pg_".length), 10) || 0);
    await answerCallback(env, query.id, `Halaman ${pg + 1}`);
    await sendAdminWebFormsMenu(env, chatId, origin, pg);
    return true;
  }

  if (data === "wf_templates") {
    await answerCallback(env, query.id, "Template siap pakai");
    await sendWebFormTemplatesMenu(env, chatId);
    return true;
  }

  if (data.startsWith("wf_tpl_")) {
    const key = data.slice("wf_tpl_".length);
    const tpl = FORM_TEMPLATES[key];
    if (!tpl) {
      await answerCallback(env, query.id, "Template tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, `Membuat ${tpl.title}...`);
    const created = await createWebForm(env, {
      title: tpl.title,
      subtitle: tpl.subtitle,
      slugBase: tpl.slugBase,
      accentColor: tpl.accentColor,
      successMsg: tpl.successMsg,
      fields: tpl.fields,
      createdBy: userId
    });
    await sendText(env, chatId, `✅ *Formulir Web Berhasil Dibuat & Langsung Online!*`, { parse_mode: "Markdown" });
    await sendWebFormDetail(env, chatId, created, origin);
    return true;
  }

  if (data === "wf_new_ai") {
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, "awaiting_wf_ai").run();
    await answerCallback(env, query.id, "Ketik deskripsi formulir...");
    await sendText(env, chatId,
      "✨ *Buat Formulir Web Pakai AI*\n\n" +
      "Cukup ceritakan formulir apa yang ingin dibuat dalam bahasa sehari-hari.\n\n" +
      "*Contoh:*\n" +
      "`Buatkan formulir pendaftaran lomba cerdas cermat, minta nama lengkap, asal sekolah, kelas, no WA, pilihan cabang (IPA/IPS/Matematika), dan catatan opsional`\n\n" +
      "Ketik `/cancel` untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data === "wf_new_manual") {
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, "awaiting_wf_manual").run();
    await answerCallback(env, query.id, "Ketik format formulir...");
    await sendText(env, chatId,
      "✍️ *Buat Formulir Manual Cepat*\n\n" +
      "Kirim 1 pesan dengan format:\n" +
      "`Judul | Deskripsi Singkat | Kolom 1, Kolom 2, Kolom 3`\n\n" +
      "*Tips Pintar:*\n" +
      "• Tambahkan `?` di akhir nama kolom jika opsional (misal `Catatan?`)\n" +
      "• Tambahkan `(Opsi A/Opsi B/Opsi C)` untuk membuat pilihan dropdown\n" +
      "• Tambahkan `[file]` atau pakai kata *Upload / File / Berkas / Foto / Lampiran* untuk kolom unggah file jenis apapun (maks. 20 MB)\n\n" +
      "*Contoh:*\n" +
      "`Pengumpulan Tugas | Upload berkas tugas akhir Anda | Nama Siswa, Kelas, No WA, Upload File Tugas, Lampiran Tambahan?`\n\n" +
      "Ketik `/cancel` untuk membatalkan.",
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("wf_view_")) {
    const formId = data.slice("wf_view_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, form.title.slice(0, 32));
    await sendWebFormDetail(env, chatId, form, origin);
    return true;
  }

  if (data.startsWith("wf_ent_")) {
    const rest = data.slice("wf_ent_".length);
    const sep = rest.lastIndexOf("_");
    const formId = sep > 0 ? rest.slice(0, sep) : rest;
    const pg = sep > 0 ? (parseInt(rest.slice(sep + 1), 10) || 0) : 0;
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Memuat data masuk...");
    await sendWebFormEntriesPage(env, chatId, form, pg);
    return true;
  }

  if (data.startsWith("wf_csv_")) {
    const formId = data.slice("wf_csv_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const { results } = await env.DB.prepare(
      "SELECT * FROM web_form_entries WHERE form_id = ? ORDER BY created_at_ms ASC, id ASC"
    ).bind(form.id).all();
    const entries = results || [];
    if (entries.length === 0) {
      await answerCallback(env, query.id, "Belum ada data untuk di-export", true);
      return true;
    }
    await answerCallback(env, query.id, "Menyiapkan file CSV/Excel...");
    const csvStr = buildFormEntriesCsv(form, entries);
    const bytes = new TextEncoder().encode(csvStr);
    const filename = `rekap-${form.slug}.csv`;
    await sendDocument(
      env,
      chatId,
      { bytes, filename, mimeType: "text/csv; charset=utf-8" },
      `📥 *Rekap Data Formulir:* ${escapeMd(form.title)}\n• Total: *${entries.length} baris*\n• Siap dibuka langsung di Microsoft Excel / Google Sheets.`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🔙 Detail Formulir", callback_data: `wf_view_${form.id}` }]] }
      }
    );
    return true;
  }

  if (data.startsWith("wf_qr_")) {
    const formId = data.slice("wf_qr_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const formUrl = `${origin}/f/${form.slug}`;
    const qrPosterUrl = `${origin}/f/${form.slug}/qr`;
    const qrApiUrl = `https://api.qrserver.com/v1/create-qr-code/?size=512x512&margin=16&data=${encodeURIComponent(formUrl)}`;
    await answerCallback(env, query.id, "Membuat QR Code...");

    let photoPayload = qrApiUrl;
    try {
      const resp = await fetch(qrApiUrl, { signal: AbortSignal.timeout(8000) });
      if (resp.ok) {
        const arr = new Uint8Array(await resp.arrayBuffer());
        if (arr.length > 200) {
          photoPayload = { bytes: arr, filename: `qr-${form.slug}.png` };
        }
      }
    } catch {}

    await sendPhoto(
      env,
      chatId,
      photoPayload,
      `📱 *QR Code: ${escapeMd(form.title)}*\n\n🔗 ${formUrl}\n\nScan QR di atas untuk langsung mengisi formulir. Anda juga bisa meneruskan gambar ini ke grup WA atau membuka versi Poster Siap Cetak.`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "🖨️ Buka Poster QR Siap Cetak", url: qrPosterUrl }],
            [{ text: "🔙 Detail Formulir", callback_data: `wf_view_${form.id}` }]
          ]
        }
      }
    );
    return true;
  }

  if (data.startsWith("wf_tog_")) {
    const formId = data.slice("wf_tog_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const nextOpen = form.is_open ? 0 : 1;
    await env.DB.prepare("UPDATE web_forms SET is_open = ? WHERE id = ?").bind(nextOpen, form.id).run();
    await answerCallback(env, query.id, nextOpen ? "Formulir DIBUKA" : "Formulir DITUTUP");
    const updated = await getWebFormById(env, form.id);
    await sendWebFormDetail(env, chatId, updated, origin);
    return true;
  }

  if (data.startsWith("wf_addf_")) {
    const formId = data.slice("wf_addf_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    const curFields = Array.isArray(form.fields) ? [...form.fields] : [];
    if (curFields.length >= 15) {
      await answerCallback(env, query.id, "Maksimal 15 kolom per formulir", true);
      return true;
    }
    const fileCount = curFields.filter(f => f.type === "file").length;
    const newLabel = fileCount === 0 ? "Upload File / Lampiran" : `Upload File / Lampiran ${fileCount + 1}`;
    const used = new Set(curFields.map(f => f.key));
    curFields.push({
      key: fieldKeyFromLabel(newLabel, curFields.length, used),
      label: newLabel,
      type: "file",
      required: false,
      placeholder: ""
    });
    await env.DB.prepare("UPDATE web_forms SET fields_json = ? WHERE id = ?")
      .bind(JSON.stringify(curFields), form.id).run();
    await answerCallback(env, query.id, `Kolom "${newLabel}" ditambahkan!`);
    const updated = await getWebFormById(env, form.id);
    await sendWebFormDetail(env, chatId, updated, origin);
    return true;
  }

  if (data.startsWith("wf_ef_")) {
    const formId = data.slice("wf_ef_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_wf_fields_${form.id}`).run();
    await answerCallback(env, query.id, "Ketik daftar kolom baru...");
    const curCols = (form.fields || []).map(f => {
      const opts = f.type === "select" && f.options ? ` (${f.options.join("/")})` : (f.type === "file" ? " [file]" : "");
      return `${f.label}${opts}${f.required ? "" : "?"}`;
    }).join(", ");
    await sendText(env, chatId,
      `✏️ *Ubah Kolom Formulir:* ${escapeMd(form.title)}\n\n` +
      `Kolom saat ini:\n\`${escapeMd(curCols)}\`\n\n` +
      `Kirim daftar kolom baru dipisahkan koma:\n` +
      `• Akhiri \`?\` untuk opsional\n` +
      `• Tambahkan \`(Opsi A/Opsi B)\` untuk dropdown\n` +
      `• Tambahkan \`[file]\` (atau kata *Upload/File/Berkas/Foto*) untuk unggah file jenis apapun\n` +
      `Ketik \`/cancel\` untuk batal.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("wf_qt_")) {
    const formId = data.slice("wf_qt_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_wf_quota_${form.id}`).run();
    await answerCallback(env, query.id, "Ketik angka kuota...");
    await sendText(env, chatId,
      `🔢 *Atur Kuota Maksimal:* ${escapeMd(form.title)}\n\n` +
      `Kuota saat ini: *${form.max_entries > 0 ? `${form.max_entries} pendaftar` : "Tanpa batas"}*\n` +
      `Ketik angka kuota maksimal (contoh: \`50\` atau \`100\`), atau ketik \`0\` untuk tanpa batas.\n` +
      `Ketik \`/cancel\` untuk batal.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("wf_wa_")) {
    const formId = data.slice("wf_wa_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`admin_state_${userId}`, `awaiting_wf_wa_${form.id}`).run();
    await answerCallback(env, query.id, "Ketik nomor WA tujuan...");
    await sendText(env, chatId,
      `💬 *Notifikasi WhatsApp Otomatis:* ${escapeMd(form.title)}\n\n` +
      `Tujuan saat ini: \`${escapeMd(form.notify_wa_phone || "Nonaktif")}\`\n\n` +
      `Ketik *nomor WhatsApp* (contoh \`6281234567890\`) atau *ID Grup WA* (\`120363...@g.us\`) yang akan menerima notifikasi otomatis setiap ada isian baru.\n` +
      `Ketik \`off\` untuk menonaktifkan, atau \`/cancel\` untuk batal.`,
      { parse_mode: "Markdown" }
    );
    return true;
  }

  if (data.startsWith("wf_thm_")) {
    const formId = data.slice("wf_thm_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Pilih warna tema");
    const kb = FORM_THEMES.map(t => [
      {
        text: `${form.accent_color.toLowerCase() === t.hex.toLowerCase() ? "✅ " : "🎨 "}${t.name}`,
        callback_data: `wf_setthm_${t.key}_${form.id}`
      }
    ]);
    kb.push([{ text: "🔙 Kembali", callback_data: `wf_view_${form.id}` }]);
    await sendText(env, chatId, `🎨 *Pilih Warna Tema Formulir:* ${escapeMd(form.title)}`, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: kb }
    });
    return true;
  }

  if (data.startsWith("wf_setthm_")) {
    const rest = data.slice("wf_setthm_".length);
    const sep = rest.indexOf("_");
    const themeKey = sep > 0 ? rest.slice(0, sep) : "";
    const formId = sep > 0 ? rest.slice(sep + 1) : "";
    const theme = FORM_THEMES.find(t => t.key === themeKey);
    const form = await getWebFormById(env, formId);
    if (!theme || !form) {
      await answerCallback(env, query.id, "Tema atau formulir tidak ditemukan", true);
      return true;
    }
    await env.DB.prepare("UPDATE web_forms SET accent_color = ? WHERE id = ?").bind(theme.hex, form.id).run();
    await answerCallback(env, query.id, `Tema diubah: ${theme.name}`);
    const updated = await getWebFormById(env, form.id);
    await sendWebFormDetail(env, chatId, updated, origin);
    return true;
  }

  if (data.startsWith("wf_delc_")) {
    const formId = data.slice("wf_delc_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await answerCallback(env, query.id, "Formulir tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Konfirmasi hapus formulir");
    await sendText(env, chatId,
      `⚠️ *Konfirmasi Hapus Formulir*\n\n` +
      `Apakah Anda yakin ingin menghapus formulir *${escapeMd(form.title)}* beserta seluruh *${form.entry_count} data isian* di dalamnya?`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🗑️ Ya, Hapus Permanen", callback_data: `wf_deld_${form.id}` },
              { text: "❌ Batal", callback_data: `wf_view_${form.id}` }
            ]
          ]
        }
      }
    );
    return true;
  }

  if (data.startsWith("wf_deld_")) {
    const formId = data.slice("wf_deld_".length);
    await answerCallback(env, query.id, "Menghapus formulir...");
    await deleteWebForm(env, formId);
    await sendText(env, chatId, "✅ Formulir dan seluruh datanya telah dihapus.", {
      reply_markup: { inline_keyboard: [[{ text: "📝 Daftar Formulir", callback_data: "menu_admin_forms" }]] }
    });
    return true;
  }

  if (data.startsWith("wf_pt_")) {
    return await handleFormPortalCallback(env, query, chatId, userId, data, origin, getWebFormById);
  }

  return false;
}

/**
 * Handler input teks interaktif admin (state awaiting_wf_*)
 */
export async function handleWebFormsAdminInput(env, chatId, userId, adminState, rawText, workerOrigin) {
  const text = String(rawText || "").trim();
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");

  if (await handleFormPortalAdminInput(env, chatId, adminState, text, origin, getWebFormById)) {
    return;
  }

  if (adminState === "awaiting_wf_ai") {
    if (text.length < 4) {
      await sendText(env, chatId, "⚠️ Deskripsi terlalu singkat. Jelaskan formulir yang ingin dibuat.");
      return;
    }
    await sendText(env, chatId, "✨ *Sedang merancang formulir web dengan AI...* Tunggu sebentar.", { parse_mode: "Markdown" });
    const spec = await generateFormSpecWithAi(env, text);
    const created = await createWebForm(env, { ...spec, createdBy: userId });
    await sendText(env, chatId, "✅ *Formulir Web AI Berhasil Dibuat & Langsung Online!*", { parse_mode: "Markdown" });
    await sendWebFormDetail(env, chatId, created, origin);
    return;
  }

  if (adminState === "awaiting_wf_manual") {
    const parts = text.split("|").map(s => s.trim());
    let title = "";
    let subtitle = "";
    let fieldsStr = "";
    if (parts.length >= 3) {
      title = parts[0];
      subtitle = parts[1];
      fieldsStr = parts.slice(2).join(" ");
    } else if (parts.length === 2) {
      title = parts[0];
      fieldsStr = parts[1];
    } else {
      await sendText(env, chatId,
        "⚠️ Format belum lengkap. Gunakan pemisah `|`:\n`Judul Formulir | Deskripsi | Kolom 1, Kolom 2, Kolom 3`",
        { parse_mode: "Markdown" }
      );
      return;
    }
    const fields = parseFieldsSpec(fieldsStr);
    if (!title || fields.length === 0) {
      await sendText(env, chatId, "⚠️ Judul atau daftar kolom kosong. Silakan coba lagi dari menu `/form`.", { parse_mode: "Markdown" });
      return;
    }
    const created = await createWebForm(env, { title, subtitle, fields, createdBy: userId });
    await sendText(env, chatId, "✅ *Formulir Web Berhasil Dibuat & Langsung Online!*", { parse_mode: "Markdown" });
    await sendWebFormDetail(env, chatId, created, origin);
    return;
  }

  if (adminState.startsWith("awaiting_wf_fields_")) {
    const formId = adminState.slice("awaiting_wf_fields_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await sendText(env, chatId, "⚠️ Formulir tidak ditemukan.");
      return;
    }
    const fields = parseFieldsSpec(text);
    if (fields.length === 0) {
      await sendText(env, chatId, "⚠️ Daftar kolom tidak valid (minimal 1 kolom).");
      await sendWebFormDetail(env, chatId, form, origin);
      return;
    }
    await env.DB.prepare("UPDATE web_forms SET fields_json = ? WHERE id = ?")
      .bind(JSON.stringify(fields), form.id).run();
    await sendText(env, chatId, `✅ *Kolom formulir diperbarui!* (${fields.length} kolom aktif)`, { parse_mode: "Markdown" });
    const updated = await getWebFormById(env, form.id);
    await sendWebFormDetail(env, chatId, updated, origin);
    return;
  }

  if (adminState.startsWith("awaiting_wf_quota_")) {
    const formId = adminState.slice("awaiting_wf_quota_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await sendText(env, chatId, "⚠️ Formulir tidak ditemukan.");
      return;
    }
    const q = Math.max(0, Math.min(100000, parseInt(text, 10) || 0));
    await env.DB.prepare("UPDATE web_forms SET max_entries = ? WHERE id = ?").bind(q, form.id).run();
    await sendText(env, chatId,
      `✅ *Kuota diperbarui:* ${q > 0 ? `*${q} pendaftar*` : "*Tanpa batas*"}.`,
      { parse_mode: "Markdown" }
    );
    const updated = await getWebFormById(env, form.id);
    await sendWebFormDetail(env, chatId, updated, origin);
    return;
  }

  if (adminState.startsWith("awaiting_wf_wa_")) {
    const formId = adminState.slice("awaiting_wf_wa_".length);
    const form = await getWebFormById(env, formId);
    if (!form) {
      await sendText(env, chatId, "⚠️ Formulir tidak ditemukan.");
      return;
    }
    const low = text.toLowerCase();
    let waTarget = "";
    if (low !== "off" && low !== "hapus" && low !== "-" && low !== "0") {
      if (text.includes("@g.us")) {
        waTarget = text.replace(/[^0-9@a-zA-Z._-]/g, "").slice(0, 64);
      } else {
        let digits = text.replace(/[^0-9]/g, "");
        if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
        waTarget = digits.slice(0, 20);
      }
    }
    await env.DB.prepare("UPDATE web_forms SET notify_wa_phone = ? WHERE id = ?").bind(waTarget, form.id).run();
    await sendText(env, chatId,
      waTarget
        ? `✅ *Notifikasi WhatsApp diaktifkan* ke \`${escapeMd(waTarget)}\`.`
        : "✅ *Notifikasi WhatsApp dinonaktifkan* untuk formulir ini.",
      { parse_mode: "Markdown" }
    );
    const updated = await getWebFormById(env, form.id);
    await sendWebFormDetail(env, chatId, updated, origin);
  }
}

/**
 * Handler perintah teks /form atau /formulir
 */
export async function handleWebFormsCommand(env, chatId, userId, text, admin, workerOrigin) {
  if (!admin) {
    await sendText(env, chatId, `⚠️ Perintah \`/form\` khusus administrator.\nID Telegram Anda: \`${userId}\``, {
      parse_mode: "Markdown"
    });
    return;
  }
  const rest = String(text || "").replace(/^\/(form|formulir)\b/i, "").trim();
  if (!rest || rest.toLowerCase() === "menu" || rest.toLowerCase() === "list") {
    await sendAdminWebFormsMenu(env, chatId, workerOrigin, 0);
    return;
  }
  if (rest.toLowerCase() === "template" || rest.toLowerCase() === "templates") {
    await sendWebFormTemplatesMenu(env, chatId);
    return;
  }
  // Shortcut cepat: /form buat <deskripsi AI> atau /form Judul | Deskripsi | Kolom...
  if (rest.includes("|")) {
    await handleWebFormsAdminInput(env, chatId, userId, "awaiting_wf_manual", rest, workerOrigin);
    return;
  }
  const aiDesc = rest.replace(/^(buat|new|create|ai)\s+/i, "").trim();
  if (aiDesc.length >= 4) {
    await handleWebFormsAdminInput(env, chatId, userId, "awaiting_wf_ai", aiDesc, workerOrigin);
    return;
  }
  await sendAdminWebFormsMenu(env, chatId, workerOrigin, 0);
}

// ============================================================================
// PUBLIC WEB FORM HTML, QR POSTER HTML & SUBMISSION API
// ============================================================================

export function renderPublicFormHtml(form, workerOrigin, appName = "Multimediatama Ai Bot") {
  const theme = getThemeByHex(form.accent_color);
  const quotaReached = form.max_entries > 0 && form.entry_count >= form.max_entries;
  const closed = !form.is_open || quotaReached;
  const origin = String(workerOrigin || "").replace(/\/+$/, "");

  const hasFileField = (form.fields || []).some(f => f.type === "file");

  const fieldBlocks = (form.fields || []).map(f => {
    const reqMark = f.required ? `<span class="req" aria-hidden="true">*</span>` : `<span class="opt">Opsional</span>`;
    const reqAttr = f.required ? "required" : "";
    const phAttr = escapeHtml(f.placeholder || "");
    const idAttr = `fld_${escapeHtml(f.key)}`;
    const nameAttr = escapeHtml(f.key);

    let controlHtml = "";
    if (f.type === "file") {
      controlHtml =
        `<div class="file-drop" data-for="${idAttr}">` +
        `<input id="${idAttr}" name="${nameAttr}" type="file" class="file-inp" ${reqAttr}>` +
        `<div class="file-idle">` +
        `<div class="file-ico">📎</div>` +
        `<div class="file-cta">Klik pilih file atau tarik ke sini</div>` +
        `<div class="file-hint">Mendukung semua jenis file (PDF, Office, Foto, Video, Audio, ZIP, dll. — maks. 20 MB)</div>` +
        `</div>` +
        `<div class="file-picked" style="display:none">` +
        `<span class="file-name"></span>` +
        `<button type="button" class="file-clr" title="Hapus file">✕</button>` +
        `</div>` +
        `</div>`;
    } else if (f.type === "textarea") {
      controlHtml = `<textarea id="${idAttr}" name="${nameAttr}" rows="3" placeholder="${phAttr}" maxlength="1200" ${reqAttr}></textarea>`;
    } else if (f.type === "select") {
      const opts = (f.options || []).map(o => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join("");
      controlHtml = `<select id="${idAttr}" name="${nameAttr}" ${reqAttr}><option value="">-- Pilih salah satu --</option>${opts}</select>`;
    } else {
      const inputType = ["tel", "email", "number", "date"].includes(f.type) ? f.type : "text";
      const autoAttr = f.type === "tel" ? 'autocomplete="tel"' : (f.type === "email" ? 'autocomplete="email"' : "");
      controlHtml = `<input id="${idAttr}" name="${nameAttr}" type="${inputType}" placeholder="${phAttr}" maxlength="260" ${autoAttr} ${reqAttr}>`;
    }
    return `<div class="field"><label for="${idAttr}">${escapeHtml(f.label)} ${reqMark}</label>${controlHtml}</div>`;
  }).join("\n");

  const quotaPill = form.max_entries > 0
    ? `<span class="pill">Kuota terisi ${form.entry_count} / ${form.max_entries}</span>`
    : "";

  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(form.title)} — ${escapeHtml(appName)}</title>
<style>
  :root{--accent:${theme.hex};--accent-dark:${theme.dark};--accent-soft:${theme.soft};--bg:#f1f5f9;--card:#ffffff;--ink:#0f172a;--muted:#475569;--line:#e2e8f0;--danger:#dc2626;--ok:#059669;}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif;background:radial-gradient(circle at top,var(--accent-soft) 0%,var(--bg) 52%);color:var(--ink);padding:24px 14px 48px;line-height:1.55}
  .wrap{max-width:600px;margin:0 auto}
  .card{background:var(--card);border:1px solid var(--line);border-radius:18px;box-shadow:0 12px 32px rgba(15,23,42,.07);overflow:hidden}
  .top-bar{height:7px;background:linear-gradient(90deg,var(--accent),var(--accent-dark))}
  .head{padding:26px 26px 18px;border-bottom:1px solid var(--line)}
  .badge{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--accent-dark);background:var(--accent-soft);padding:4px 11px;border-radius:999px;margin-bottom:10px}
  .pill{display:inline-block;margin-left:8px;font-size:12px;color:var(--muted);background:#f8fafc;border:1px solid var(--line);padding:3px 10px;border-radius:999px}
  h1{margin:0 0 6px;font-size:24px;line-height:1.28;letter-spacing:-.01em}
  .sub{margin:0;color:var(--muted);font-size:14.5px}
  form{padding:22px 26px 26px}
  .field{margin-bottom:18px}
  label{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:14px;font-weight:600;color:#1e293b;margin-bottom:7px}
  .req{color:var(--danger);font-weight:700;margin-left:3px}
  .opt{font-size:11.5px;font-weight:500;color:#64748b;background:#f1f5f9;padding:2px 8px;border-radius:999px}
  input,select,textarea{width:100%;font:inherit;font-size:15px;color:var(--ink);background:#fff;border:1.5px solid #cbd5e1;border-radius:11px;padding:11px 13px;transition:border-color .15s,box-shadow .15s;min-height:45px}
  textarea{min-height:92px;resize:vertical}
  input:focus,select:focus,textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3.5px color-mix(in srgb,var(--accent) 18%,transparent)}
  .file-drop{position:relative;border:2px dashed #cbd5e1;border-radius:13px;background:#f8fafc;padding:18px 14px;text-align:center;cursor:pointer;transition:border-color .15s,background .15s}
  .file-drop:hover,.file-drop.drag{border-color:var(--accent);background:var(--accent-soft)}
  .file-inp{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;padding:0;border:0;min-height:0}
  .file-ico{font-size:24px;line-height:1;margin-bottom:6px}
  .file-cta{font-size:14px;font-weight:700;color:#1e293b}
  .file-hint{font-size:12px;color:#64748b;margin-top:3px}
  .file-picked{position:relative;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:10px;background:#fff;border:1px solid var(--accent);border-radius:10px;padding:10px 12px;text-align:left}
  .file-name{font-size:13.5px;font-weight:600;color:var(--ink);word-break:break-word}
  .file-clr{flex-shrink:0;border:0;background:#fee2e2;color:#b91c1c;width:28px;height:28px;border-radius:8px;font-weight:700;cursor:pointer}
  .hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none}
  .btn{width:100%;display:inline-flex;align-items:center;justify-content:center;gap:8px;border:0;border-radius:12px;background:var(--accent);color:#fff;font-weight:700;font-size:15.5px;padding:13px 18px;cursor:pointer;transition:background .15s,transform .08s;min-height:48px}
  .btn:hover{background:var(--accent-dark)}
  .btn:active{transform:scale(.99)}
  .btn:disabled{opacity:.65;cursor:not-allowed}
  .btn-ghost{background:#f1f5f9;color:var(--ink);margin-top:12px}
  .btn-ghost:hover{background:#e2e8f0}
  .err{display:none;margin-bottom:16px;padding:12px 14px;border-radius:11px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:14px}
  .state-box{padding:34px 26px;text-align:center}
  .icon-ok{width:62px;height:62px;border-radius:50%;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;background:#ecfdf5;color:var(--ok);font-size:32px;font-weight:700}
  .icon-lock{width:62px;height:62px;border-radius:50%;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;background:#fef2f2;color:var(--danger);font-size:28px}
  .receipt{display:inline-block;margin:12px 0 16px;padding:8px 18px;border-radius:12px;background:var(--accent-soft);border:1px dashed var(--accent);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:18px;font-weight:800;color:var(--accent-dark);letter-spacing:.04em}
  .summary{text-align:left;background:#f8fafc;border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:14px 0 18px;font-size:13.5px}
  .summary div{padding:4px 0;border-bottom:1px dashed #e2e8f0}
  .summary div:last-child{border-bottom:0}
  .summary b{color:#334155}
  .foot{text-align:center;margin-top:18px;font-size:12.5px;color:#64748b}
  .foot a{color:var(--accent-dark);text-decoration:none;font-weight:600}
  @media(max-width:480px){.head,form{padding-left:18px;padding-right:18px}h1{font-size:21px}}
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <div class="top-bar"></div>
    <div class="head">
      <div><span class="badge">📝 Formulir Online</span>${quotaPill}</div>
      <h1>${escapeHtml(form.title)}</h1>
      ${form.subtitle ? `<p class="sub">${escapeHtml(form.subtitle)}</p>` : ""}
    </div>

    ${closed ? `
    <div class="state-box">
      <div class="icon-lock">🔒</div>
      <h2 style="margin:0 0 8px;font-size:20px">${quotaReached ? "Kuota Formulir Telah Penuh" : "Formulir Sedang Ditutup"}</h2>
      <p class="sub">${quotaReached ? "Mohon maaf, batas maksimal pengisi untuk formulir ini sudah tercapai." : "Formulir ini saat ini tidak menerima isian baru. Silakan hubungi administrator."}</p>
    </div>
    ` : `
    <form id="wfForm" ${hasFileField ? 'enctype="multipart/form-data"' : ""} novalidate>
      <div id="errBox" class="err" role="alert"></div>
      <input class="hp" type="text" name="_hp_website" tabindex="-1" autocomplete="off" value="">
      ${fieldBlocks}
      <button id="submitBtn" class="btn" type="submit">Kirim Formulir</button>
    </form>
    <div id="okBox" class="state-box" style="display:none">
      <div class="icon-ok">✓</div>
      <h2 style="margin:0 0 6px;font-size:21px">Berhasil Dikirim!</h2>
      <p class="sub" id="okMsg">${escapeHtml(form.success_msg || "Terima kasih! Data Anda telah berhasil tercatat.")}</p>
      <div class="receipt" id="okCode">#FRM-0001</div>
      <div style="font-size:12.5px;color:#64748b;margin-bottom:8px" id="okTime"></div>
      <div class="summary" id="okSummary"></div>
      <button type="button" class="btn btn-ghost" onclick="location.reload()">Isi Formulir Lagi</button>
    </div>
    `}
  </div>
  <div class="foot">Didukung oleh <strong>${escapeHtml(appName)}</strong>${origin ? ` · <a href="${escapeHtml(origin)}/f/${escapeHtml(form.slug)}/qr">Lihat QR Code</a>` : ""}</div>
</div>
${closed ? "" : `
<script>
(function(){
  const formEl = document.getElementById('wfForm');
  const errBox = document.getElementById('errBox');
  const btn = document.getElementById('submitBtn');
  const okBox = document.getElementById('okBox');
  const slug = ${JSON.stringify(form.slug)};
  const MAX_BYTES = ${MAX_FORM_FILE_BYTES};

  function fmtBytes(n){
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }

  document.querySelectorAll('.file-drop').forEach(box => {
    const inp = box.querySelector('.file-inp');
    const idle = box.querySelector('.file-idle');
    const picked = box.querySelector('.file-picked');
    const nameEl = box.querySelector('.file-name');
    const clrBtn = box.querySelector('.file-clr');
    const sync = () => {
      const f = inp.files && inp.files[0];
      if (f) {
        if (f.size > MAX_BYTES) {
          errBox.textContent = 'File "' + f.name + '" (' + fmtBytes(f.size) + ') melebihi batas maksimal 20 MB.';
          errBox.style.display = 'block';
          inp.value = '';
          idle.style.display = 'block';
          picked.style.display = 'none';
          return;
        }
        errBox.style.display = 'none';
        nameEl.textContent = '📄 ' + f.name + ' (' + fmtBytes(f.size) + ')';
        idle.style.display = 'none';
        picked.style.display = 'flex';
      } else {
        idle.style.display = 'block';
        picked.style.display = 'none';
      }
    };
    inp.addEventListener('change', sync);
    clrBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); inp.value = ''; sync(); });
    box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drag'); });
    box.addEventListener('dragleave', () => box.classList.remove('drag'));
    box.addEventListener('drop', () => box.classList.remove('drag'));
  });

  formEl.addEventListener('submit', async function(ev){
    ev.preventDefault();
    errBox.style.display = 'none';
    if (!formEl.reportValidity()) return;
    const fileInputs = Array.from(formEl.querySelectorAll('input[type="file"]'));
    let hasFiles = false;
    for (const fi of fileInputs) {
      const f = fi.files && fi.files[0];
      if (f) {
        hasFiles = true;
        if (f.size > MAX_BYTES) {
          errBox.textContent = 'File "' + f.name + '" melebihi batas maksimal 20 MB.';
          errBox.style.display = 'block';
          return;
        }
      }
    }
    btn.disabled = true;
    btn.textContent = hasFiles ? 'Mengunggah File & Mengirim...' : 'Mengirim...';
    const fd = new FormData(formEl);
    try {
      let resp;
      if (fileInputs.length > 0) {
        resp = await fetch('/api/forms/' + encodeURIComponent(slug) + '/submit', {
          method: 'POST',
          body: fd
        });
      } else {
        const payload = {};
        fd.forEach((v, k) => { payload[k] = String(v || '').trim(); });
        resp = await fetch('/api/forms/' + encodeURIComponent(slug) + '/submit', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }
      const json = await resp.json().catch(() => ({ ok: false, error: 'Respon server tidak valid.' }));
      if (!resp.ok || !json.ok) {
        errBox.textContent = json.error || 'Gagal mengirim formulir. Periksa isian Anda.';
        errBox.style.display = 'block';
        btn.disabled = false;
        btn.textContent = 'Kirim Formulir';
        return;
      }
      document.getElementById('okCode').textContent = '#' + (json.entryCode || 'TERCATAT');
      document.getElementById('okTime').textContent = json.submittedAtWib || '';
      if (json.successMsg) document.getElementById('okMsg').textContent = json.successMsg;
      const sumEl = document.getElementById('okSummary');
      sumEl.innerHTML = '';
      (json.summary || []).forEach(item => {
        const d = document.createElement('div');
        const b = document.createElement('b');
        b.textContent = item.label + ': ';
        d.appendChild(b);
        d.appendChild(document.createTextNode(item.value));
        sumEl.appendChild(d);
      });
      formEl.style.display = 'none';
      okBox.style.display = 'block';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      errBox.textContent = 'Koneksi terganggu. Silakan coba kirim ulang.';
      errBox.style.display = 'block';
      btn.disabled = false;
      btn.textContent = 'Kirim Formulir';
    }
  });
})();
</script>`}
</body>
</html>`;
}

export function renderFormQrPosterHtml(form, workerOrigin, appName = "Multimediatama Ai Bot") {
  const theme = getThemeByHex(form.accent_color);
  const origin = String(workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const formUrl = `${origin}/f/${form.slug}`;
  const qrImgUrl = `https://api.qrserver.com/v1/create-qr-code/?size=420x420&margin=16&data=${encodeURIComponent(formUrl)}`;

  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>QR Poster: ${escapeHtml(form.title)}</title>
<style>
  :root{--accent:${theme.hex};--accent-dark:${theme.dark};--accent-soft:${theme.soft};}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif;background:#f1f5f9;color:#0f172a}
  .poster{width:100%;max-width:460px;background:#fff;border:1px solid #e2e8f0;border-radius:24px;overflow:hidden;box-shadow:0 16px 40px rgba(15,23,42,.09);text-align:center}
  .banner{background:linear-gradient(135deg,var(--accent),var(--accent-dark));color:#fff;padding:26px 24px}
  .banner h1{margin:0 0 6px;font-size:24px;line-height:1.25}
  .banner p{margin:0;font-size:14px;opacity:.92}
  .body{padding:28px 24px 26px}
  .qr-frame{display:inline-block;padding:14px;background:#fff;border:2px solid var(--accent-soft);border-radius:20px;box-shadow:0 6px 20px rgba(15,23,42,.06)}
  .qr-frame img{display:block;width:250px;height:250px;border-radius:8px}
  .cta{margin:18px 0 8px;font-size:16px;font-weight:700;color:#0f172a}
  .url{display:inline-block;margin-top:4px;padding:7px 14px;background:var(--accent-soft);color:var(--accent-dark);border-radius:999px;font-size:12.5px;font-weight:600;word-break:break-all;text-decoration:none}
  .brand{margin-top:16px;font-size:12px;color:#64748b}
  .actions{margin-top:18px;display:flex;gap:10px;flex-wrap:wrap;justify-content:center}
  .btn{border:0;border-radius:11px;padding:11px 18px;font:inherit;font-size:14px;font-weight:700;cursor:pointer;text-decoration:none}
  .btn-p{background:var(--accent);color:#fff}
  .btn-s{background:#fff;color:#0f172a;border:1px solid #cbd5e1}
  @media print{body{background:#fff;padding:0}.actions{display:none!important}.poster{box-shadow:none;border:2px solid #cbd5e1;max-width:480px}}
</style>
</head>
<body>
  <div class="poster">
    <div class="banner">
      <h1>${escapeHtml(form.title)}</h1>
      ${form.subtitle ? `<p>${escapeHtml(form.subtitle)}</p>` : ""}
    </div>
    <div class="body">
      <div class="qr-frame">
        <img src="${escapeHtml(qrImgUrl)}" alt="QR Code ${escapeHtml(form.title)}">
      </div>
      <div class="cta">📷 Scan QR dengan Kamera HP untuk Mengisi</div>
      <a class="url" href="${escapeHtml(formUrl)}">${escapeHtml(formUrl)}</a>
      <div class="brand">${escapeHtml(appName)}</div>
    </div>
  </div>
  <div class="actions">
    <button class="btn btn-p" onclick="window.print()">🖨️ Cetak Poster / PDF</button>
    <a class="btn btn-s" href="${escapeHtml(formUrl)}">📝 Buka Formulir</a>
  </div>
</body>
</html>`;
}

/**
 * Handler HTTP GET /f/<slug>, GET /f/<slug>/qr, dan GET /f/<slug>/portal
 */
export async function handlePublicFormPageRoute(request, env, pathname, workerOrigin) {
  const portalMatch = pathname.match(/^\/f\/([a-z0-9_-]{1,64})\/portal\/?$/i);
  if (portalMatch) {
    return await handleClientPortalPageRoute(request, env, portalMatch[1].toLowerCase(), workerOrigin, getWebFormBySlug);
  }
  const match = pathname.match(/^\/f\/([a-z0-9_-]{1,64})(\/qr)?\/?$/i);
  if (!match) return null;
  const slug = match[1].toLowerCase();
  const isQr = Boolean(match[2]);
  const form = await getWebFormBySlug(env, slug);
  if (!form) {
    return new Response(
      `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Formulir Tidak Ditemukan</title></head><body style="font-family:sans-serif;text-align:center;padding:60px 16px;color:#334155"><h2>404 — Formulir Tidak Ditemukan</h2><p>Link formulir yang Anda buka mungkin salah atau sudah dihapus.</p></body></html>`,
      { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }
    );
  }
  const portal = await getFormPortalConfig(env, form.id);
  const appName = (portal?.clientName || "").trim() || env?.APP_NAME || "Multimediatama Ai Bot";
  const html = isQr
    ? renderFormQrPosterHtml(form, workerOrigin, appName)
    : renderPublicFormHtml(form, workerOrigin, appName);
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
  });
}

/**
 * Handler HTTP API Portal Klien (/api/forms/<slug>/portal/*)
 */
export async function handleWebFormPortalApiRoute(request, env, pathname, url) {
  return await handleClientPortalApiRoute(request, env, pathname, url, {
    getFormBySlugFn: getWebFormBySlug,
    buildCsvFn: buildFormEntriesCsv
  });
}

/**
 * Handler HTTP Unduh File Lampiran Formulir (GET /api/forms/<slug>/files/<fileId>?t=...)
 */
export async function handleWebFormFileDownloadRoute(request, env, pathname, url) {
  return await handleWebFormFileDownload(request, env, pathname, url, {
    getFormBySlugFn: getWebFormBySlug,
    getPortalConfigFn: getFormPortalConfig,
    verifyPortalAuthFn: verifyPortalRequestAuth
  });
}

/**
 * Handler HTTP POST /api/forms/<slug>/submit (mendukung multipart/form-data unggah file jenis apapun & JSON)
 */
export async function handlePublicFormSubmitRoute(request, env, ctx, pathname, { notifyAdminFn, sendWaFn, workerOrigin } = {}) {
  const match = pathname.match(/^\/api\/forms\/([a-z0-9_-]{1,64})\/submit\/?$/i);
  if (!match) return null;
  const slug = match[1].toLowerCase();

  const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });

  const form = await getWebFormBySlug(env, slug);
  if (!form) {
    return jsonRes({ ok: false, error: "Formulir tidak ditemukan." }, 404);
  }
  if (!form.is_open) {
    return jsonRes({ ok: false, error: "Formulir ini sedang ditutup dan tidak menerima isian baru." }, 403);
  }
  if (form.max_entries > 0 && form.entry_count >= form.max_entries) {
    return jsonRes({ ok: false, error: "Mohon maaf, kuota formulir ini sudah penuh." }, 403);
  }

  const contentType = String(request.headers.get("content-type") || "").toLowerCase();
  const isMultipart = contentType.includes("multipart/form-data");
  let body = {};
  const uploadedFiles = new Map(); // fieldKey -> File/Blob

  if (isMultipart) {
    try {
      const fd = await request.formData();
      for (const [k, v] of fd.entries()) {
        if (v && typeof v === "object" && typeof v.arrayBuffer === "function") {
          if (Number(v.size || 0) > 0) {
            uploadedFiles.set(k, v);
          }
        } else {
          body[k] = String(v ?? "");
        }
      }
    } catch {
      return jsonRes({ ok: false, error: "Format unggahan formulir tidak valid." }, 400);
    }
  } else {
    try {
      body = await request.json();
    } catch {
      return jsonRes({ ok: false, error: "Format data tidak valid." }, 400);
    }
  }

  // Anti-spam honeypot: jika bot mengisi field tersembunyi, balas sukses palsu tanpa simpan/notif
  if (body && String(body._hp_website || "").trim().length > 0) {
    return jsonRes({ ok: true, entryCode: "FRM-OK", submittedAtWib: formatWibDateTime(Date.now()), summary: [] }, 200);
  }

  const origin = String(workerOrigin || (() => {
    try { return new URL(request.url).origin; } catch { return ""; }
  })()).replace(/\/+$/, "");

  const nowMs = Date.now();
  const nextSeq = form.entry_count + 1;
  const entryCode = `FRM-${String(nextSeq).padStart(4, "0")}`;

  // Validasi awal semua kolom sebelum menyimpan file agar tidak meninggalkan file yatim jika ada kolom lain tidak valid
  for (const f of (form.fields || [])) {
    if (f.type === "file") {
      const fileObj = uploadedFiles.get(f.key);
      if (f.required && !fileObj) {
        return jsonRes({ ok: false, error: `File pada kolom "${f.label}" wajib diunggah.` }, 400);
      }
      if (fileObj && Number(fileObj.size || 0) > MAX_FORM_FILE_BYTES) {
        return jsonRes({ ok: false, error: `File pada kolom "${f.label}" melebihi batas maksimal 20 MB.` }, 400);
      }
      continue;
    }
    const rawVal = String(body?.[f.key] ?? "").trim();
    const maxLen = f.type === "textarea" ? 1200 : 260;
    const val = rawVal.slice(0, maxLen);
    if (f.required && !val) {
      return jsonRes({ ok: false, error: `Kolom "${f.label}" wajib diisi.` }, 400);
    }
    if (val && f.type === "select" && Array.isArray(f.options) && f.options.length > 0 && !f.options.includes(val)) {
      return jsonRes({ ok: false, error: `Pilihan untuk kolom "${f.label}" tidak valid.` }, 400);
    }
    if (val && f.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
      return jsonRes({ ok: false, error: `Format email pada kolom "${f.label}" kurang tepat.` }, 400);
    }
  }

  const cleanData = {};
  const summary = [];
  const fileLinks = [];
  for (const f of (form.fields || [])) {
    if (f.type === "file") {
      const fileObj = uploadedFiles.get(f.key);
      if (fileObj) {
        try {
          const stored = await storeUploadedFormFile(env, {
            form,
            entryCode,
            fieldKey: f.key,
            fieldLabel: f.label,
            file: fileObj,
            workerOrigin: origin
          });
          cleanData[f.key] = stored;
          summary.push({ label: f.label, value: formatFormFieldValueText(stored), fileUrl: stored.url });
          fileLinks.push({ label: f.label, name: stored.name, size: stored.size, url: stored.url });
        } catch (err) {
          return jsonRes({ ok: false, error: err?.message || `Gagal menyimpan file pada kolom "${f.label}".` }, 400);
        }
      } else {
        cleanData[f.key] = "";
      }
      continue;
    }
    const rawVal = String(body?.[f.key] ?? "").trim();
    const maxLen = f.type === "textarea" ? 1200 : 260;
    const val = rawVal.slice(0, maxLen);
    cleanData[f.key] = val;
    if (val) summary.push({ label: f.label, value: val });
  }

  const ip = String(request.headers.get("cf-connecting-ip") || "").slice(0, 64);
  const ua = String(request.headers.get("user-agent") || "").slice(0, 160);

  await env.DB.prepare(`
    INSERT INTO web_form_entries (form_id, entry_code, data_json, submitter_ip, user_agent, created_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(form.id, entryCode, JSON.stringify(cleanData), ip, ua, nowMs).run();

  const submittedAtWib = formatWibDateTime(nowMs);
  const notifyWork = async () => {
    const tgLines = summary.map(s =>
      s.fileUrl
        ? `• *${escapeMd(s.label)}:* ${escapeMd(s.value)}\n  ⬇️ ${s.fileUrl}`
        : `• *${escapeMd(s.label)}:* ${escapeMd(s.value.slice(0, 260))}`
    ).join("\n");
    const quotaNote = form.max_entries > 0 ? ` (${nextSeq}/${form.max_entries})` : "";

    if (form.notify_tg && typeof notifyAdminFn === "function") {
      await notifyAdminFn(
        `📥 *Isian Formulir Baru!*${quotaNote}\n\n` +
        `• 📝 *Formulir:* ${escapeMd(form.title)}\n` +
        `• 🔖 *Kode Bukti:* \`#${entryCode}\`\n` +
        `• 🕒 *Waktu:* ${submittedAtWib}\n\n` +
        `${tgLines}`,
        {
          parse_mode: "Markdown",
          disable_web_page_preview: true,
          reply_markup: {
            inline_keyboard: [
              [
                { text: `📊 Lihat Data (${nextSeq})`, callback_data: `wf_ent_${form.id}_0` },
                { text: "📥 Export CSV", callback_data: `wf_csv_${form.id}` }
              ],
              [{ text: "📝 Kelola Formulir", callback_data: `wf_view_${form.id}` }]
            ]
          }
        }
      ).catch(() => {});
    }

    if (form.notify_wa_phone && typeof sendWaFn === "function") {
      const waLines = summary.map(s =>
        s.fileUrl
          ? `• *${s.label}:* ${s.value}\n  Link Unduh: ${s.fileUrl}`
          : `• *${s.label}:* ${s.value.slice(0, 260)}`
      ).join("\n");
      const waMsg =
        `📥 *ISIAN FORMULIR BARU*${quotaNote}\n` +
        `Formulir: *${form.title}*\n` +
        `Kode Bukti: *#${entryCode}*\n` +
        `Waktu: ${submittedAtWib}\n\n` +
        waLines;
      await sendWaFn(form.notify_wa_phone, waMsg).catch(() => {});
    }
  };

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(notifyWork());
  } else {
    await notifyWork();
  }

  return jsonRes({
    ok: true,
    entryCode,
    submittedAtWib,
    successMsg: form.success_msg || "Terima kasih! Data Anda telah berhasil tercatat.",
    summary: summary.map(s => ({ label: s.label, value: s.value }))
  }, 200);
}
