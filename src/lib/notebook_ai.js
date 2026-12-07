/**
 * notebook_ai.js - Ruang Materi AI (NotebookLM Mini untuk Juknis & Dokumen Pribadi) (#132)
 *
 * Fitur utama:
 * - Multi-Notebook ("Ruang Materi") di D1 untuk mengelompokkan Juknis, SOP, Perda, Modul, atau Catatan.
 * - Multi-Format Ingest:
 *   • PDF & Foto Dokumen (ekstraksi teks akurat via Gemini Multimodal, batas aman 10 MB)
 *   • Microsoft Office (.docx, .xlsx, .pptx) — pure-JS ZIP + DecompressionStream("deflate-raw"), 0 dependency
 *   • File teks & data (.txt, .md, .csv, .json, .html, .xml, .yaml, kode sumber)
 *   • Link Web publik (https://...) lengkap dengan proteksi anti-SSRF
 *   • Tempel teks/catatan langsung dari chat Telegram
 * - Grounded RAG & Sitasi:
 *   • Chunking cerdas ber-overlap + retrieval BM25/TF-IDF (otomatis kirim penuh jika materi ringkas)
 *   • AI hanya menjawab berdasarkan isi materi yang diunggah disertai sitasi [NamaDokumen, Bag. X]
 *   • Menolak halus jika info tidak ada di materi (anti-halusinasi)
 * - Mode Tanya Jawab Multi-Turn + Perintah Cepat `/materi`, `/notebook`, `/tanya <pertanyaan>`
 * - Studio 1-Klik: Ringkasan Eksekutif (Study Guide), Daftar FAQ Otomatis, dan Kuis/Latihan Soal
 */

import { sendText, answerCallback, getTelegramFile } from "./telegram.js";
import { askGemini } from "./gemini.js";

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB aman untuk memori Worker
const MAX_URL_BYTES = 512 * 1024;        // 512 KB halaman web
const MAX_ZIP_EXTRACT_BYTES = 6 * 1024 * 1024; // 6 MB anti zip-bomb
const MAX_CHUNKS_PER_SOURCE = 2000;
const CHUNK_SIZE = 1200;
const CHUNK_OVERLAP = 150;
const NOTEBOOKS_PER_PAGE = 6;
const MAX_HISTORY_TURNS = 4; // 4 pasang user+model = 8 pesan

const PLAIN_TEXT_EXTS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "xml", "yaml", "yml",
  "log", "ini", "conf", "cfg", "sql", "js", "mjs", "cjs", "ts", "py",
  "sh", "bat", "ps1", "css", "env", "rtf"
]);
const HTML_EXTS = new Set(["html", "htm", "xhtml"]);
const OFFICE_ZIP_EXTS = new Set(["docx", "xlsx", "pptx"]);
const IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

const SOURCE_TYPE_META = {
  pdf: { icon: "📕", label: "PDF" },
  docx: { icon: "📘", label: "Word" },
  xlsx: { icon: "📗", label: "Excel" },
  pptx: { icon: "📙", label: "PPT" },
  text: { icon: "📄", label: "Teks" },
  image: { icon: "🖼️", label: "Foto/OCR" },
  youtube: { icon: "📺", label: "YouTube" },
  url: { icon: "🌐", label: "Web" },
  note: { icon: "📝", label: "Catatan" }
};

const STOPWORDS = new Set([
  // Bahasa Indonesia
  "yang", "dan", "di", "ke", "dari", "untuk", "pada", "dengan", "ini", "itu",
  "adalah", "atau", "sebagai", "oleh", "dalam", "akan", "telah", "sudah", "belum",
  "bisa", "dapat", "harus", "wajib", "juga", "serta", "jika", "bila", "agar",
  "supaya", "karena", "sehingga", "namun", "tetapi", "tapi", "maka", "bahwa",
  "apa", "siapa", "kapan", "dimana", "bagaimana", "mengapa", "kenapa", "berapa",
  "saja", "ada", "tidak", "tak", "bukan", "ya", "iya", "saya", "aku", "kami",
  "kita", "anda", "kamu", "mereka", "nya", "tersebut", "para", "semua", "tiap",
  "setiap", "lebih", "kurang", "sangat", "cukup", "paling", "antara", "tentang",
  "tolong", "jelaskan", "sebutkan", "cari", "carikan", "kasih", "tahu", "mohon",
  // English
  "the", "and", "for", "are", "but", "not", "you", "all", "can", "had", "her",
  "was", "one", "our", "out", "with", "this", "that", "from", "have", "what",
  "when", "where", "which", "who", "how", "why", "about", "into", "please"
]);

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function generateShortId() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function truncateText(text, maxLen = 40) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
}

function formatNumber(n) {
  return (Number(n) || 0).toLocaleString("id-ID");
}

function getFileExtension(fileName = "") {
  const clean = String(fileName || "").trim().toLowerCase();
  const idx = clean.lastIndexOf(".");
  if (idx < 0 || idx === clean.length - 1) return "";
  return clean.slice(idx + 1).replace(/[^a-z0-9]/g, "");
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d{1,7});/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

/**
 * Validasi URL publik agar aman dari SSRF (blokir localhost, IP privat, link-local, metadata cloud, non-HTTP).
 */
export function isSafePublicUrl(urlStr) {
  const raw = String(urlStr || "").trim();
  if (!raw || raw.length > 2048) return false;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "").replace(/^\[|\]$/g, "");
  if (!host) return false;

  // Blokir hostname lokal / internal / metadata
  if (
    host === "localhost" ||
    host === "metadata" ||
    host === "metadata.google.internal" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return false;
  }

  // Blokir IPv6 loopback / private / link-local / mapped IPv4
  if (host.includes(":")) {
    if (
      host === "::1" ||
      host === "::" ||
      host.startsWith("fe80") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("::ffff:") ||
      host.startsWith("0:0:0:0:0:0:0:")
    ) {
      return false;
    }
    return false; // Untuk keamanan ekstra Worker, tolak literal IPv6 langsung
  }

  // Blokir integer / hex / oktal IP (tanpa titik atau format 0x...)
  if (!host.includes(".") || /^0x[0-9a-f]+$/i.test(host) || /^\d+$/.test(host)) {
    return false;
  }

  // Cek IPv4 literal
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c, d] = ipv4.slice(1).map(Number);
    if ([a, b, c, d].some(n => n < 0 || n > 255)) return false;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false; // Link-local & AWS/GCP metadata
    if (a === 192 && b === 168) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
    if (a >= 224) return false; // Multicast / reserved
  }

  return true;
}

/**
 * Konversi HTML menjadi teks bersih yang mudah diindeks & dibaca AI.
 */
export function stripHtmlToText(html) {
  let s = String(html || "");
  s = s
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|canvas|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
    .replace(/<(br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|blockquote|pre|dt|dd)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<[^>]+>/g, " ");
  s = decodeXmlEntities(s);
  return s
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractHtmlTitle(html) {
  const m = String(html || "").match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return "";
  return decodeXmlEntities(m[1]).replace(/\s+/g, " ").trim().slice(0, 90);
}

/**
 * Inflate deflate-raw secara aman dengan batas memori maksimum (anti zip-bomb).
 */
async function inflateRawBounded(compressedBytes, maxBytes = MAX_ZIP_EXTRACT_BYTES) {
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(compressedBytes).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        throw new Error("Ukuran konten dokumen setelah diekstrak melebihi batas aman (6 MB).");
      }
      chunks.push(value);
    }
    await writePromise;
  } catch (err) {
    try { await writer.abort(); } catch {}
    throw err;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Membaca daftar entri ZIP dari Central Directory (pure-JS, 0 dependency).
 */
function parseZipDirectory(bytes) {
  const len = bytes.byteLength;
  if (len < 22) throw new Error("Berkas Office tidak valid (terlalu kecil).");
  const view = new DataView(bytes.buffer, bytes.byteOffset, len);

  // Cari End of Central Directory (0x06054b50) dari belakang
  const minPos = Math.max(0, len - 65557);
  let eocdPos = -1;
  for (let i = len - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error("Format ZIP dokumen Office tidak dikenali.");

  const cdEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (cdOffset + cdSize > len) throw new Error("Struktur ZIP dokumen Office rusak.");

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const entries = new Map();
  let pos = cdOffset;

  for (let i = 0; i < cdEntries && pos + 46 <= len; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
    const name = decoder.decode(nameBytes);
    entries.set(name, { name, method, compSize, uncompSize, localOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

async function readZipEntryText(bytes, entry, budgetRef) {
  if (!entry) return "";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (entry.localOffset + 30 > bytes.byteLength) return "";
  if (view.getUint32(entry.localOffset, true) !== 0x04034b50) return "";

  const localNameLen = view.getUint16(entry.localOffset + 26, true);
  const localExtraLen = view.getUint16(entry.localOffset + 28, true);
  const dataStart = entry.localOffset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compSize;
  if (dataEnd > bytes.byteLength) return "";

  const slice = bytes.subarray(dataStart, dataEnd);
  let rawBytes;
  if (entry.method === 0) {
    if (slice.byteLength > budgetRef.remaining) {
      throw new Error("Ukuran konten dokumen melebihi batas keamanan.");
    }
    rawBytes = slice;
  } else if (entry.method === 8) {
    rawBytes = await inflateRawBounded(slice, budgetRef.remaining);
  } else {
    throw new Error(`Metode kompresi ZIP tidak didukung (method ${entry.method}).`);
  }

  budgetRef.remaining -= rawBytes.byteLength;
  return new TextDecoder("utf-8", { fatal: false }).decode(rawBytes);
}

function extractDocxXmlText(xml) {
  let s = String(xml || "");
  s = s
    .replace(/<w:tab\s*\/>/gi, "\t")
    .replace(/<w:br[^>]*\/>/gi, "\n")
    .replace(/<\/w:tc>/gi, " | ")
    .replace(/<\/w:tr>/gi, "\n")
    .replace(/<\/w:p>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeXmlEntities(s)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseXlsxSharedStrings(xml) {
  const strings = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let m;
  while ((m = siRegex.exec(String(xml || ""))) !== null) {
    const inner = m[1];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
    let tm;
    let buf = "";
    while ((tm = tRegex.exec(inner)) !== null) {
      buf += decodeXmlEntities(tm[1]);
    }
    strings.push(buf);
  }
  return strings;
}

function extractXlsxSheetText(sheetXml, sharedStrings) {
  const rows = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  let rm;
  while ((rm = rowRegex.exec(String(sheetXml || ""))) !== null) {
    const cells = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi;
    let cm;
    while ((cm = cellRegex.exec(rm[1])) !== null) {
      const attrs = cm[1] || "";
      const body = cm[2] || "";
      const typeMatch = attrs.match(/\bt=["']([^"']+)["']/i);
      const cellType = typeMatch ? typeMatch[1] : "";

      let val = "";
      if (cellType === "s") {
        const vm = body.match(/<v[^>]*>(\d+)<\/v>/i);
        if (vm) val = sharedStrings[Number(vm[1])] ?? "";
      } else if (cellType === "inlineStr") {
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
        let tm;
        while ((tm = tRegex.exec(body)) !== null) {
          val += decodeXmlEntities(tm[1]);
        }
      } else {
        const vm = body.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
        if (vm) val = decodeXmlEntities(vm[1]);
      }

      const cleaned = val.replace(/\s+/g, " ").trim();
      if (cleaned) cells.push(cleaned);
    }
    if (cells.length > 0) rows.push(cells.join(" | "));
  }
  return rows.join("\n").trim();
}

function extractPptxSlideText(slideXml) {
  const lines = [];
  const pRegex = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi;
  let pm;
  while ((pm = pRegex.exec(String(slideXml || ""))) !== null) {
    const tRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi;
    let tm;
    let line = "";
    while ((tm = tRegex.exec(pm[1])) !== null) {
      line += decodeXmlEntities(tm[1]);
    }
    const cleaned = line.replace(/\s+/g, " ").trim();
    if (cleaned) lines.push(cleaned);
  }
  return lines.join("\n").trim();
}

/**
 * Ekstrak teks murni dari dokumen Office Open XML (.docx, .xlsx, .pptx) tanpa library eksternal.
 */
export async function extractTextFromZipOffice(uint8Array, ext = "") {
  const bytes = uint8Array instanceof Uint8Array ? uint8Array : new Uint8Array(uint8Array);
  const entries = parseZipDirectory(bytes);
  const budgetRef = { remaining: MAX_ZIP_EXTRACT_BYTES };

  let format = String(ext || "").toLowerCase().replace(/^\./, "");
  if (!OFFICE_ZIP_EXTS.has(format)) {
    if (entries.has("word/document.xml")) format = "docx";
    else if (Array.from(entries.keys()).some(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))) format = "xlsx";
    else if (Array.from(entries.keys()).some(k => /^ppt\/slides\/slide\d+\.xml$/i.test(k))) format = "pptx";
  }

  if (format === "docx") {
    const docEntry = entries.get("word/document.xml");
    if (!docEntry) throw new Error("Berkas Word (.docx) tidak memiliki word/document.xml.");
    const xml = await readZipEntryText(bytes, docEntry, budgetRef);
    return extractDocxXmlText(xml);
  }

  if (format === "xlsx") {
    const sharedEntry = entries.get("xl/sharedStrings.xml");
    const sharedStrings = sharedEntry
      ? parseXlsxSharedStrings(await readZipEntryText(bytes, sharedEntry, budgetRef))
      : [];

    const sheetEntries = Array.from(entries.values())
      .filter(e => /^xl\/worksheets\/sheet(\d+)\.xml$/i.test(e.name))
      .sort((a, b) => {
        const na = Number(a.name.match(/sheet(\d+)\.xml$/i)?.[1] || 0);
        const nb = Number(b.name.match(/sheet(\d+)\.xml$/i)?.[1] || 0);
        return na - nb;
      });

    if (sheetEntries.length === 0) throw new Error("Berkas Excel (.xlsx) tidak memiliki lembar kerja.");
    const parts = [];
    for (let i = 0; i < sheetEntries.length; i++) {
      const sheetXml = await readZipEntryText(bytes, sheetEntries[i], budgetRef);
      const sheetText = extractXlsxSheetText(sheetXml, sharedStrings);
      if (sheetText) parts.push(`=== Sheet ${i + 1} ===\n${sheetText}`);
    }
    return parts.join("\n\n").trim();
  }

  if (format === "pptx") {
    const slideEntries = Array.from(entries.values())
      .filter(e => /^ppt\/slides\/slide(\d+)\.xml$/i.test(e.name))
      .sort((a, b) => {
        const na = Number(a.name.match(/slide(\d+)\.xml$/i)?.[1] || 0);
        const nb = Number(b.name.match(/slide(\d+)\.xml$/i)?.[1] || 0);
        return na - nb;
      });

    if (slideEntries.length === 0) throw new Error("Berkas PowerPoint (.pptx) tidak memiliki slide.");
    const parts = [];
    for (let i = 0; i < slideEntries.length; i++) {
      const slideXml = await readZipEntryText(bytes, slideEntries[i], budgetRef);
      const slideText = extractPptxSlideText(slideXml);
      if (slideText) parts.push(`=== Slide ${i + 1} ===\n${slideText}`);
    }
    return parts.join("\n\n").trim();
  }

  throw new Error("Format dokumen Office tidak didukung (gunakan .docx, .xlsx, atau .pptx).");
}

/* ============================================================================
 * NATIVE PURE-JS PDF TEXT EXTRACTOR (0ms AI, 0 token, mendukung FlateDecode & ToUnicode CMap)
 * ========================================================================== */

const WINANSI_HIGH_MAP = {
  0x80: "\u20AC", 0x82: "\u201A", 0x83: "\u0192", 0x84: "\u201E", 0x85: "\u2026",
  0x86: "\u2020", 0x87: "\u2021", 0x88: "\u02C6", 0x89: "\u2030", 0x8A: "\u0160",
  0x8B: "\u2039", 0x8C: "\u0152", 0x8E: "\u017D", 0x91: "\u2018", 0x92: "\u2019",
  0x93: "\u201C", 0x94: "\u201D", 0x95: "\u2022", 0x96: "\u2013", 0x97: "\u2014",
  0x98: "\u02DC", 0x99: "\u2122", 0x9A: "\u0161", 0x9B: "\u203A", 0x9C: "\u0153",
  0x9E: "\u017E", 0x9F: "\u0178"
};

async function inflatePdfStreamBounded(compressedBytes, format = "deflate", maxBytes = 1024 * 1024) {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(compressedBytes).then(() => writer.close()).catch(() => {});
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        break;
      }
      chunks.push(value);
    }
    await writePromise;
  } catch {
    // Banyak PDF menyisakan 1-2 byte trailing setelah akhir blok zlib; jika data sudah keluar, tetap gunakan!
    try { await writer.abort(); } catch {}
    if (total === 0) return null;
  }

  if (total === 0) return null;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function decodeHexToUtf16Be(hex) {
  const clean = String(hex || "").replace(/\s+/g, "");
  if (clean.length === 0) return "";
  if (clean.length <= 2) {
    const code = parseInt(clean, 16);
    return Number.isFinite(code) ? String.fromCharCode(code) : "";
  }
  let out = "";
  const padded = clean.length % 4 === 0 ? clean : clean.padStart(Math.ceil(clean.length / 4) * 4, "0");
  for (let i = 0; i < padded.length; i += 4) {
    const unit = parseInt(padded.slice(i, i + 4), 16);
    if (Number.isFinite(unit) && unit !== 0) out += String.fromCharCode(unit);
  }
  return out;
}

function parsePdfToUnicodeCMap(cmapText) {
  const map = new Map();
  const widths = new Set();
  const src = String(cmapText || "");

  // 1. beginbfchar ... endbfchar
  const bfcharBlocks = src.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
  for (const bm of bfcharBlocks) {
    const pairs = bm[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const pm of pairs) {
      const key = pm[1].toUpperCase();
      widths.add(key.length);
      map.set(key, decodeHexToUtf16Be(pm[2]));
    }
  }

  // 2. beginbfrange ... endbfrange
  const bfrangeBlocks = src.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
  for (const rm of bfrangeBlocks) {
    const body = rm[1];
    const lineRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([\s\S]*?)\])/g;
    for (const lm of body.matchAll(lineRegex)) {
      const hexLen = lm[1].length;
      const startCode = parseInt(lm[1], 16);
      const endCode = parseInt(lm[2], 16);
      if (!Number.isFinite(startCode) || !Number.isFinite(endCode) || endCode < startCode) continue;
      const span = Math.min(endCode - startCode, 1024);
      widths.add(hexLen);

      if (lm[3]) {
        const dstStartHex = lm[3];
        const dstStartNum = parseInt(dstStartHex.slice(-4), 16);
        const dstPrefix = dstStartHex.length > 4 ? dstStartHex.slice(0, -4) : "";
        for (let offset = 0; offset <= span; offset++) {
          const k = (startCode + offset).toString(16).toUpperCase().padStart(hexLen, "0");
          const dHex = dstPrefix + (dstStartNum + offset).toString(16).toUpperCase().padStart(4, "0");
          map.set(k, decodeHexToUtf16Be(dHex));
        }
      } else if (lm[4]) {
        const arrHexes = Array.from(lm[4].matchAll(/<([0-9a-fA-F]+)>/g), m => m[1]);
        for (let offset = 0; offset <= span && offset < arrHexes.length; offset++) {
          const k = (startCode + offset).toString(16).toUpperCase().padStart(hexLen, "0");
          map.set(k, decodeHexToUtf16Be(arrHexes[offset]));
        }
      }
    }
  }

  return { map, widths: Array.from(widths).sort((a, b) => b - a) };
}

function decodePdfLiteralRaw(raw) {
  const bytes = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === "n") { bytes.push(10); i++; }
      else if (next === "r") { bytes.push(13); i++; }
      else if (next === "t") { bytes.push(9); i++; }
      else if (next === "b") { bytes.push(8); i++; }
      else if (next === "f") { bytes.push(12); i++; }
      else if (next === "\\" || next === "(" || next === ")") { bytes.push(next.charCodeAt(0)); i++; }
      else if (next === "\r") { i++; if (raw[i + 1] === "\n") i++; }
      else if (next === "\n") { i++; }
      else if (next >= "0" && next <= "7") {
        let oct = next;
        i++;
        if (i + 1 < raw.length && raw[i + 1] >= "0" && raw[i + 1] <= "7") { oct += raw[++i]; }
        if (i + 1 < raw.length && raw[i + 1] >= "0" && raw[i + 1] <= "7") { oct += raw[++i]; }
        bytes.push(parseInt(oct, 8) & 0xff);
      } else {
        bytes.push(next.charCodeAt(0) & 0xff);
        i++;
      }
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff);
    }
  }
  return bytes;
}

function decodePdfBytesWithCMap(byteArr, cmap) {
  if (!byteArr || byteArr.length === 0) return "";

  // UTF-16BE BOM (\xFE\xFF)
  if (byteArr.length >= 2 && byteArr[0] === 0xfe && byteArr[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < byteArr.length; i += 2) {
      const cp = (byteArr[i] << 8) | byteArr[i + 1];
      if (cp !== 0) out += String.fromCharCode(cp);
    }
    return out;
  }

  // Jika ada ToUnicode CMap, coba dekode sesuai lebar kode (2-byte atau 1-byte)
  if (cmap && cmap.map && cmap.map.size > 0) {
    const hexStr = byteArr.map(b => b.toString(16).toUpperCase().padStart(2, "0")).join("");
    let matched = 0;
    let totalUnits = 0;
    let out = "";

    const primaryWidth = cmap.widths.includes(4) && hexStr.length % 4 === 0 ? 4 : (cmap.widths[0] || 2);
    for (let i = 0; i < hexStr.length;) {
      let found = false;
      for (const w of [primaryWidth, ...cmap.widths]) {
        if (i + w <= hexStr.length) {
          const key = hexStr.slice(i, i + w);
          if (cmap.map.has(key)) {
            out += cmap.map.get(key);
            i += w;
            matched++;
            totalUnits++;
            found = true;
            break;
          }
        }
      }
      if (!found) {
        const step = primaryWidth === 4 && i + 4 <= hexStr.length ? 4 : 2;
        const val = parseInt(hexStr.slice(i, i + step), 16);
        if (val >= 0x20 && val <= 0x7e) out += String.fromCharCode(val);
        i += step;
        totalUnits++;
      }
    }
    if (totalUnits > 0 && matched / totalUnits >= 0.4) {
      return out;
    }
  }

  // Fallback WinAnsi / Latin-1
  let out = "";
  for (const b of byteArr) {
    if (b === 0) continue;
    if (WINANSI_HIGH_MAP[b]) out += WINANSI_HIGH_MAP[b];
    else out += String.fromCharCode(b);
  }
  return out;
}

function decodePdfHexString(hexRaw, cmap) {
  const clean = String(hexRaw || "").replace(/[^0-9a-fA-F]/g, "");
  if (!clean) return "";
  const padded = clean.length % 2 === 0 ? clean : clean + "0";
  const byteArr = [];
  for (let i = 0; i < padded.length; i += 2) {
    byteArr.push(parseInt(padded.slice(i, i + 2), 16));
  }
  return decodePdfBytesWithCMap(byteArr, cmap);
}

function extractTextFromPdfContentStream(contentStr, fontCmaps, globalCmap) {
  if (!contentStr.includes("Tj") && !contentStr.includes("TJ") && !contentStr.includes("BT")) {
    return "";
  }
  if (contentStr.includes("begincmap") || contentStr.includes("<?xpacket")) {
    return "";
  }

  const out = [];
  let inText = false;
  let currentFont = "";
  let lastTmY = null;
  const operands = [];
  const len = contentStr.length;

  const activeCmap = () => (currentFont && fontCmaps.get(currentFont)) || globalCmap;

  let i = 0;
  while (i < len) {
    const ch = contentStr[i];

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f") {
      i++;
      continue;
    }

    // PDF comment %...
    if (ch === "%") {
      while (i < len && contentStr[i] !== "\n" && contentStr[i] !== "\r") i++;
      continue;
    }

    // Literal string (...)
    if (ch === "(") {
      let depth = 1;
      let j = i + 1;
      let raw = "";
      while (j < len && depth > 0) {
        const c = contentStr[j];
        if (c === "\\" && j + 1 < len) {
          raw += c + contentStr[j + 1];
          j += 2;
          continue;
        }
        if (c === "(") depth++;
        else if (c === ")") {
          depth--;
          if (depth === 0) { j++; break; }
        }
        raw += c;
        j++;
      }
      if (inText) operands.push({ type: "str", bytes: decodePdfLiteralRaw(raw) });
      i = j;
      continue;
    }

    // Dict <<...>> or Hex string <...>
    if (ch === "<") {
      if (contentStr[i + 1] === "<") {
        // Skip inline dictionary <<...>>
        let depth = 1;
        let j = i + 2;
        while (j + 1 < len && depth > 0) {
          if (contentStr[j] === "<" && contentStr[j + 1] === "<") { depth++; j += 2; }
          else if (contentStr[j] === ">" && contentStr[j + 1] === ">") { depth--; j += 2; }
          else j++;
        }
        i = j;
        continue;
      }
      let j = i + 1;
      while (j < len && contentStr[j] !== ">") j++;
      if (inText) operands.push({ type: "hex", raw: contentStr.slice(i + 1, j) });
      i = j + 1;
      continue;
    }

    // Array [...] (digunakan oleh operator TJ)
    if (ch === "[") {
      const items = [];
      let j = i + 1;
      while (j < len && contentStr[j] !== "]") {
        const c = contentStr[j];
        if (c === " " || c === "\t" || c === "\r" || c === "\n") { j++; continue; }
        if (c === "(") {
          let depth = 1;
          let k = j + 1;
          let raw = "";
          while (k < len && depth > 0) {
            const cc = contentStr[k];
            if (cc === "\\" && k + 1 < len) { raw += cc + contentStr[k + 1]; k += 2; continue; }
            if (cc === "(") depth++;
            else if (cc === ")") { depth--; if (depth === 0) { k++; break; } }
            raw += cc;
            k++;
          }
          items.push({ type: "str", bytes: decodePdfLiteralRaw(raw) });
          j = k;
        } else if (c === "<") {
          let k = j + 1;
          while (k < len && contentStr[k] !== ">") k++;
          items.push({ type: "hex", raw: contentStr.slice(j + 1, k) });
          j = k + 1;
        } else {
          let k = j;
          while (k < len && !/[\s()<>\[\]\/]/.test(contentStr[k])) k++;
          const num = Number(contentStr.slice(j, k));
          if (Number.isFinite(num)) items.push({ type: "num", val: num });
          j = Math.max(j + 1, k);
        }
      }
      if (inText) operands.push({ type: "arr", items });
      i = j + 1;
      continue;
    }

    // Name /F1
    if (ch === "/") {
      let j = i + 1;
      while (j < len && !/[\s()<>\[\]\/%]/.test(contentStr[j])) j++;
      if (inText) operands.push({ type: "name", val: contentStr.slice(i + 1, j) });
      i = j;
      continue;
    }

    // Operator or Number token
    let j = i;
    while (j < len && !/[\s()<>\[\]\/%]/.test(contentStr[j])) j++;
    const tok = contentStr.slice(i, j);
    i = Math.max(i + 1, j);

    if (tok === "BT") {
      inText = true;
      operands.length = 0;
      lastTmY = null;
      continue;
    }
    if (tok === "ET") {
      if (inText) out.push("\n");
      inText = false;
      operands.length = 0;
      continue;
    }

    if (!inText) continue;

    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(tok)) {
      operands.push({ type: "num", val: Number(tok) });
      continue;
    }

    // Text operators inside BT ... ET
    if (tok === "Tf") {
      const nameOp = operands.find(o => o.type === "name");
      if (nameOp) currentFont = nameOp.val;
    } else if (tok === "Tj" || tok === "'" || tok === '"') {
      if (tok === "'" || tok === '"') out.push("\n");
      const last = operands[operands.length - 1];
      const cmap = activeCmap();
      if (last?.type === "str") out.push(decodePdfBytesWithCMap(last.bytes, cmap));
      else if (last?.type === "hex") out.push(decodePdfHexString(last.raw, cmap));
    } else if (tok === "TJ") {
      const last = operands[operands.length - 1];
      const cmap = activeCmap();
      if (last?.type === "arr") {
        let seg = "";
        for (const item of last.items) {
          if (item.type === "str") seg += decodePdfBytesWithCMap(item.bytes, cmap);
          else if (item.type === "hex") seg += decodePdfHexString(item.raw, cmap);
          else if (item.type === "num" && item.val < -120) seg += " ";
        }
        out.push(seg);
      }
    } else if (tok === "T*") {
      out.push("\n");
    } else if (tok === "Td" || tok === "TD") {
      const nums = operands.filter(o => o.type === "num");
      const tx = nums.length >= 2 ? nums[nums.length - 2].val : 0;
      const ty = nums.length >= 2 ? nums[nums.length - 1].val : 0;
      if (Math.abs(ty) > 1) out.push("\n");
      else if (Math.abs(tx) > 1.5) out.push(" ");
    } else if (tok === "Tm") {
      const nums = operands.filter(o => o.type === "num");
      if (nums.length >= 6) {
        const y = nums[nums.length - 1].val;
        if (lastTmY !== null && Math.abs(y - lastTmY) > 2) out.push("\n");
        else if (lastTmY !== null) out.push(" ");
        lastTmY = y;
      }
    }

    operands.length = 0;
  }

  return out.join("");
}

/**
 * Menilai apakah hasil ekstraksi PDF native berisi teks manusia yang terbaca (bukan PDF hasil scan / CID rusak).
 */
export function isReadableExtractedPdfText(text, pdfByteLength = 0) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  const minChars = pdfByteLength > 500000 ? 350 : 80;
  const minWords = pdfByteLength > 500000 ? 50 : 12;
  if (clean.length < minChars) return false;

  const words = clean.match(/[A-Za-z0-9\u00c0-\u024f]{2,}/g) || [];
  if (words.length < minWords) return false;

  // Hitung rasio karakter wajar (huruf, angka, spasi, tanda baca umum)
  let printableCount = 0;
  let alphaNumCount = 0;
  for (let i = 0; i < clean.length; i++) {
    const cp = clean.charCodeAt(i);
    if ((cp >= 32 && cp <= 126) || (cp >= 0x00c0 && cp <= 0x024f) || (cp >= 0x2010 && cp <= 0x2026)) {
      printableCount++;
      if ((cp >= 48 && cp <= 57) || (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122)) {
        alphaNumCount++;
      }
    }
  }
  const printableRatio = printableCount / clean.length;
  const alphaRatio = alphaNumCount / clean.length;
  return printableRatio >= 0.78 && alphaRatio >= 0.45;
}

/**
 * Ekstraksi teks PDF murni di Worker (FlateDecode zlib + ToUnicode CMap + parser operator teks).
 * Melewati gambar & font biner agar sangat cepat (<50ms CPU) bahkan pada PDF 5-10 MB.
 */
export async function extractTextFromPdfBytes(uint8Array) {
  const bytes = uint8Array instanceof Uint8Array ? uint8Array : new Uint8Array(uint8Array);
  if (bytes.byteLength < 32) return "";

  const latin = new TextDecoder("latin1").decode(bytes);
  if (!latin.slice(0, 1024).includes("%PDF-")) return "";

  // Peta awal fontName -> fontObjNum dan fontObjNum -> toUnicodeObjNum dari teks objek top-level
  const fontNameToObj = new Map();
  const fontObjToCmapObj = new Map();
  const scanFontMappings = (str) => {
    for (const m of str.matchAll(/\/(F[A-Za-z0-9_]+|TT\d+|C\d+_\d+)\s+(\d+)\s+0\s+R/g)) {
      if (!fontNameToObj.has(m[1])) fontNameToObj.set(m[1], m[2]);
    }
    for (const m of str.matchAll(/(\d+)\s+0\s+obj\b([\s\S]{0,900}?)\/ToUnicode\s+(\d+)\s+0\s+R/g)) {
      fontObjToCmapObj.set(m[1], m[3]);
    }
  };
  scanFontMappings(latin);

  // Kumpulkan semua stream non-gambar secara cepat menggunakan indexOf (tanpa regex berat pada buffer 5MB)
  const rawStreams = [];
  let pos = 0;
  let totalDecompressed = 0;
  const MAX_STREAMS = 350;
  const MAX_SINGLE_COMPRESSED = 512 * 1024;
  const MAX_TOTAL_DECOMPRESSED = 2.5 * 1024 * 1024;

  while (pos < latin.length && rawStreams.length < MAX_STREAMS && totalDecompressed < MAX_TOTAL_DECOMPRESSED) {
    const sIdx = latin.indexOf("stream", pos);
    if (sIdx < 0) break;

    const prevCh = sIdx > 0 ? latin[sIdx - 1] : "\n";
    const after6 = latin[sIdx + 6];
    const after7 = latin[sIdx + 7];
    let dataStart = -1;
    if ((prevCh === "\n" || prevCh === "\r" || prevCh === ">" || prevCh === " ") && after6 === "\r" && after7 === "\n") {
      dataStart = sIdx + 8;
    } else if ((prevCh === "\n" || prevCh === "\r" || prevCh === ">" || prevCh === " ") && after6 === "\n") {
      dataStart = sIdx + 7;
    }
    if (dataStart < 0) {
      pos = sIdx + 6;
      continue;
    }

    const eIdx = latin.indexOf("endstream", dataStart);
    if (eIdx < 0) break;

    let dataEnd = eIdx;
    if (dataEnd > dataStart && bytes[dataEnd - 1] === 10) dataEnd--;
    if (dataEnd > dataStart && bytes[dataEnd - 1] === 13) dataEnd--;
    pos = eIdx + 9;

    const compLen = dataEnd - dataStart;
    if (compLen <= 0 || compLen > MAX_SINGLE_COMPRESSED) continue;

    // Inspeksi kamus objek tepat sebelum keyword `stream` (maks 500 byte)
    const headerSlice = latin.slice(Math.max(0, sIdx - 500), sIdx);
    if (
      /\/Subtype\s*\/Image\b/i.test(headerSlice) ||
      /\/(?:DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode)\b/i.test(headerSlice) ||
      /\/Type\s*\/XRef\b/i.test(headerSlice) ||
      /\/Length1\s+\d+/.test(headerSlice)
    ) {
      continue; // Lewati gambar & font TrueType biner!
    }

    const objMatch = headerSlice.match(/(\d+)\s+0\s+obj\b(?![\s\S]*\d+\s+0\s+obj\b)/);
    const objNum = objMatch ? objMatch[1] : "";
    const isFlate = /\/FlateDecode\b/.test(headerSlice);
    const isObjStm = /\/Type\s*\/ObjStm\b/.test(headerSlice);
    const streamSlice = bytes.subarray(dataStart, dataEnd);

    let decodedBytes = null;
    if (isFlate) {
      decodedBytes = await inflatePdfStreamBounded(streamSlice, "deflate", 512 * 1024);
      if (!decodedBytes) {
        decodedBytes = await inflatePdfStreamBounded(streamSlice, "deflate-raw", 512 * 1024);
      }
    } else if (!/\/Filter\b/.test(headerSlice)) {
      decodedBytes = streamSlice;
    }

    if (!decodedBytes || decodedBytes.byteLength === 0) continue;
    totalDecompressed += decodedBytes.byteLength;
    const textStr = new TextDecoder("latin1").decode(decodedBytes);

    if (isObjStm) {
      // Ambil referensi /Font dan /ToUnicode yang mungkin terkompresi di dalam PDF 1.5+ ObjStm
      scanFontMappings(textStr);
      continue;
    }

    rawStreams.push({ objNum, text: textStr });
  }

  // Pass 1: Parse seluruh ToUnicode CMap yang ditemukan di PDF
  const cmapByObj = new Map();
  const mergedMap = new Map();
  const mergedWidths = new Set();

  for (const s of rawStreams) {
    if (s.text.includes("begincmap") && (s.text.includes("beginbfchar") || s.text.includes("beginbfrange"))) {
      const parsed = parsePdfToUnicodeCMap(s.text);
      if (parsed.map.size > 0) {
        if (s.objNum) cmapByObj.set(s.objNum, parsed);
        for (const [k, v] of parsed.map.entries()) {
          if (!mergedMap.has(k)) mergedMap.set(k, v);
        }
        for (const w of parsed.widths) mergedWidths.add(w);
      }
    }
  }

  const fontCmaps = new Map();
  for (const [fontName, fontObj] of fontNameToObj.entries()) {
    const cmapObj = fontObjToCmapObj.get(fontObj);
    if (cmapObj && cmapByObj.has(cmapObj)) {
      fontCmaps.set(fontName, cmapByObj.get(cmapObj));
    }
  }
  const globalCmap = {
    map: mergedMap,
    widths: Array.from(mergedWidths).sort((a, b) => b - a)
  };

  // Pass 2: Ekstrak teks dari seluruh content stream
  const extractedParts = [];
  for (const s of rawStreams) {
    const part = extractTextFromPdfContentStream(s.text, fontCmaps, globalCmap);
    const trimmed = part
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (trimmed.length >= 4) extractedParts.push(trimmed);
  }

  return extractedParts
    .join("\n\n")
    .replace(/\u0000/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Memecah teks panjang menjadi potongan (chunk) teratur dengan overlap agar konteks antar-bagian terjaga.
 */
export function chunkText(rawText, options = {}) {
  const chunkSize = Math.max(200, Number(options.chunkSize || CHUNK_SIZE));
  const overlap = Math.min(Math.floor(chunkSize / 3), Math.max(0, Number(options.overlap ?? CHUNK_OVERLAP)));
  const maxChunks = Math.max(1, Number(options.maxChunks || MAX_CHUNKS_PER_SOURCE));

  const normalized = String(rawText || "")
    .replace(/\r\n/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!normalized) return [];
  if (normalized.length <= chunkSize) return [normalized];

  const chunks = [];
  let start = 0;

  while (start < normalized.length && chunks.length < maxChunks) {
    let end = Math.min(normalized.length, start + chunkSize);

    if (end < normalized.length) {
      const windowStart = start + Math.floor(chunkSize * 0.6);
      const slice = normalized.slice(windowStart, end);
      const paraBreak = slice.lastIndexOf("\n\n");
      const lineBreak = slice.lastIndexOf("\n");
      const sentenceBreak = slice.lastIndexOf(". ");
      const spaceBreak = slice.lastIndexOf(" ");

      if (paraBreak > 0) end = windowStart + paraBreak;
      else if (lineBreak > 0) end = windowStart + lineBreak;
      else if (sentenceBreak > 0) end = windowStart + sentenceBreak + 1;
      else if (spaceBreak > 0) end = windowStart + spaceBreak;
    }

    const piece = normalized.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= normalized.length) break;

    const nextStart = Math.max(start + 1, end - overlap);
    start = nextStart;
  }

  return chunks;
}

function normalizeSearchToken(token) {
  let value = String(token || "").toLowerCase();
  // Normalisasi imbuhan Bahasa Indonesia agar "persyaratan", "disyaratkan",
  // "perpindahan", dan "berpindah" dapat bertemu pada kata dasarnya.
  const prefixes = ["meny", "meng", "men", "mem", "peng", "pen", "pem", "per", "ber", "ter", "di", "ke"];
  for (const prefix of prefixes) {
    if (value.startsWith(prefix) && value.length - prefix.length >= 4) {
      value = value.slice(prefix.length);
      if (["y", "m", "n"].includes(prefix.slice(-1)) && value.length >= 4) {
        // Bentuk seperti menyusun -> susun; mengajar -> ajar.
        if (prefix === "meny") value = "s" + value;
      }
      break;
    }
  }
  for (const suffix of ["kan", "nya", "lah", "kah", "an", "i"]) {
    if (value.endsWith(suffix) && value.length - suffix.length >= 4) {
      value = value.slice(0, -suffix.length);
      break;
    }
  }
  return value;
}

function tokenizeForSearch(text) {
  const tokens = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/g, " ")
    .split(/\s+/)
    .filter(t => t.length >= 2 && !STOPWORDS.has(t))
    .map(normalizeSearchToken)
    .filter(t => t.length >= 2);
  return tokens;
}

/**
 * Mengambil potongan dokumen paling relevan menggunakan BM25 + boost judul/frasa/angka.
 * Jika total potongan ringkas (<= topK dan <= maxTotalChars), seluruh potongan dikembalikan (recall 100%).
 */
export function scoreAndRetrieveChunks(chunks, query, options = {}) {
  const topK = Math.max(1, Number(options.topK || 14));
  const maxTotalChars = Math.max(1000, Number(options.maxTotalChars || 18000));
  if (!Array.isArray(chunks) || chunks.length === 0) return [];

  const queryLower = String(query || "").toLowerCase().trim();
  const isLinearityQuery =
    /\b(linearitas|linieritas|linear|linier)\b/i.test(queryLower) &&
    /\b(mata pelajaran|mapel|ekonomi|sejarah|geografi|sosiologi|matematika|bahasa|ipa|ips|fisika|kimia|biologi|informatika|ppkn|pkn|pai)\b/i.test(queryLower);

  // Pertanyaan linearitas mapel diarahkan ke dokumen regulasi yang diunggah,
  // bukan ke database/data PTK yang kebetulan memuat nama prodi atau jabatan.
  if (isLinearityQuery) {
    const regulationPattern = /(permendikdasmen|permendikbud|peraturan\s+menteri|keputusan\s+menteri|peraturan\s+bersama|juknis|petunjuk\s+teknis)/i;
    const regulationChunks = chunks.filter(c => regulationPattern.test(String(c.source_title || "")));
    if (regulationChunks.length > 0) {
      const subjectMatch = queryLower.match(/\b(ekonomi|sejarah|geografi|sosiologi|matematika|fisika|kimia|biologi|informatika|ppkn|pkn|pai|bahasa indonesia|bahasa inggris|pjok|seni budaya|prakarya)\b/i);
      const subject = subjectMatch ? subjectMatch[1] : "";
      const legalTerms = [
        "linearitas", "linieritas", "kesesuaian", "keselarasan",
        "kualifikasi akademik", "program studi", "bidang studi",
        "mata pelajaran", "guru mata pelajaran", "sertifikat pendidik",
        "rumpun ilmu", "ijazah", "lampiran", "bidang tugas",
        "jenjang", "kualifikasi", "mengajar"
      ];
      const scoredRegulations = regulationChunks.map((chunk, index) => {
        const content = String(chunk.content || "").toLowerCase();
        let score = 0;
        if (subject && (" " + content.replace(/[^a-z0-9]+/g, " ") + " ").includes(" " + subject + " ")) score += 12;
        for (const term of legalTerms) {
          if (content.includes(term)) {
            score += ["linearitas", "linieritas", "kesesuaian", "kualifikasi akademik", "program studi", "bidang studi", "mata pelajaran"].includes(term) ? 3 : 1;
          }
        }
        return { chunk, score, index };
      }).sort((a, b) => b.score - a.score || a.index - b.index);

      const chosen = new Map();
      const add = chunk => {
        if (chunk && !chosen.has(chunk.id)) chosen.set(chunk.id, chunk);
      };
      for (const item of scoredRegulations) {
        if (item.score <= 0 || chosen.size >= Math.min(topK, 5)) break;
        add(item.chunk);
        const sameSource = regulationChunks.filter(c => c.source_id === item.chunk.source_id);
        const pos = sameSource.findIndex(c => c.id === item.chunk.id);
        if (pos > 0) add(sameSource[pos - 1]);
        if (pos >= 0 && pos + 1 < sameSource.length) add(sameSource[pos + 1]);
      }

      const regulationSelected = Array.from(chosen.values()).sort((a, b) =>
        String(a.source_title || "").localeCompare(String(b.source_title || "")) ||
        String(a.source_id || "").localeCompare(String(b.source_id || "")) ||
        (Number(a.chunk_index) || 0) - (Number(b.chunk_index) || 0)
      );
      const limited = [];
      let usedChars = 0;
      for (const chunk of regulationSelected) {
        const len = String(chunk.content || "").length;
        if (limited.length > 0 && usedChars + len > maxTotalChars) continue;
        limited.push(chunk);
        usedChars += len;
        if (limited.length >= topK) break;
      }
      if (limited.length > 0) return limited;
    }
  }

  const baseQueryTokens = tokenizeForSearch(query);
  const educationAliases = [
    [/\b(linearitas|linieritas|linear|linier)\b/i, [
      "kesesuaian", "keselarasan", "kualifikasi akademik", "program studi",
      "prodi", "jurusan", "bidang studi", "rumpun ilmu", "ijazah",
      "sertifikat pendidik", "guru mata pelajaran", "bidang tugas",
      "lampiran", "mengajar", "mata pelajaran"
    ]],
    [/\b(mata pelajaran|mapel)\b/i, ["guru", "mengajar", "bidang studi", "mata pelajaran"]],
    [/\b(mutasi|pindah|perpindahan)\b/i, [
      "persyaratan mutasi siswa", "mutasi peserta didik", "pindah sekolah",
      "surat keterangan pindah", "sekolah asal", "sekolah tujuan",
      "dokumen persyaratan", "rapor", "nisn", "dapodik", "rekomendasi",
      "surat permohonan", "administrasi siswa"
    ]],
    [/\b(siswa|peserta didik|murid)\b/i, [
      "administrasi peserta didik", "mutasi siswa", "pindah sekolah",
      "sekolah asal", "sekolah tujuan"
    ]]
  ];
  const aliasTokens = [];
  for (const [pattern, aliases] of educationAliases) {
    if (pattern.test(queryLower)) aliasTokens.push(...aliases.flatMap(tokenizeForSearch));
  }
  const baseTerms = Array.from(new Set(baseQueryTokens));
  const aliasTerms = Array.from(new Set(aliasTokens)).filter(t => !baseTerms.includes(t));
  const queryTokens = [...baseTerms, ...aliasTerms];
  const baseTermSet = new Set(baseTerms);
  const bigrams = [];
  for (let i = 0; i + 1 < baseTerms.length; i++) bigrams.push(baseTerms[i] + " " + baseTerms[i + 1]);

  const docTokenLists = chunks.map(c => tokenizeForSearch(c.content));
  const avgDocLen = docTokenLists.reduce((sum, list) => sum + list.length, 0) / Math.max(1, chunks.length);
  const N = chunks.length;
  const dfMap = new Map();
  for (const term of queryTokens) {
    let df = 0;
    for (const tokens of docTokenLists) if (tokens.includes(term)) df++;
    dfMap.set(term, df);
  }

  const k1 = 1.5;
  const b = 0.75;
  const scored = chunks.map((chunk, idx) => {
    const tokens = docTokenLists[idx];
    const docLen = Math.max(1, tokens.length);
    const contentLower = String(chunk.content || "").toLowerCase();
    const normalizedContent = " " + tokens.join(" ") + " ";
    const titleTokens = tokenizeForSearch(chunk.source_title || "");
    const tfMap = new Map();
    for (const t of tokens) tfMap.set(t, (tfMap.get(t) || 0) + 1);
    let score = 0;
    let matchedBase = 0;
    let matchedAliases = 0;
    for (const term of queryTokens) {
      const df = dfMap.get(term) || 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const tf = tfMap.get(term) || 0;
      const isBase = baseTermSet.has(term);
      const weight = isBase ? 1.8 : 0.28;
      let matched = false;
      if (tf > 0) {
        matched = true;
        score += weight * idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (docLen / Math.max(1, avgDocLen)))));
        if (/^\\d+$/.test(term)) score += isBase ? 3.5 : 0.5;
      } else if (term.length >= 4 && contentLower.includes(term)) {
        matched = true;
        score += weight * idf * 0.45;
      }
      if (matched) {
        if (isBase) matchedBase++;
        else matchedAliases++;
      }
      if (titleTokens.includes(term)) score += isBase ? 3.2 : 0.45;
    }

    // Frasa hanya dihitung dari kata asli pengguna, bukan sinonim tambahan.
    for (const phrase of bigrams) {
      if (normalizedContent.includes(" " + phrase + " ")) score += 4.5;
    }
    const normalizedQuery = baseTerms.join(" ");
    if (normalizedQuery.length >= 8 && normalizedContent.includes(" " + normalizedQuery + " ")) score += 7;
    const coverage = baseTerms.length ? matchedBase / baseTerms.length : 0;
    score *= 0.65 + Math.min(1, coverage) * 0.7;

    // Cegah hasil yang hanya cocok karena sinonim/alias tanpa bukti dari istilah asli.
    const requiredBaseMatches = baseTerms.length >= 5 ? 2 : 1;
    if (baseTerms.length > 0 && matchedBase < requiredBaseMatches) score = 0;
    if (baseTerms.length === 0 && matchedAliases === 0) score = 0;
    return { chunk, score, idx, matchedBase, coverage };
  });

  scored.sort((a, b) => b.score - a.score || b.coverage - a.coverage || a.idx - b.idx);
  const selected = [];
  let usedChars = 0;
  for (const item of scored) {
    if (selected.length >= topK || item.score <= 0) break;
    const len = String(item.chunk.content || "").length;
    if (selected.length > 0 && usedChars + len > maxTotalChars) continue;
    selected.push({ ...item.chunk, _retrievalScore: item.score, _retrievalCoverage: item.coverage });
    usedChars += len;
  }
  return selected;
}


// Pemeringkatan semantik tahap kedua. BM25 menemukan kandidat; Gemini menilai
// kesesuaian makna pertanyaan dengan isi tiap kandidat, bukan sekadar kata serupa.
async function rerankChunksWithGemini(env, question, candidates, limit = 14) {
  if (!Array.isArray(candidates) || candidates.length <= limit) return candidates || [];
  const indexed = candidates.slice(0, 32).map((chunk, index) => ({
    key: "C" + (index + 1),
    chunk
  }));
  const catalogue = indexed.map(({ key, chunk }) =>
    key + " | " + String(chunk.source_title || "Dokumen") + " | " +
    String(chunk.content || "").replace(/\s+/g, " ").slice(0, 760)
  ).join("\n");
  try {
    const raw = await askGemini(env, {
      tier: "light",
      disableThinking: true,
      timeoutMs: 10000,
      budgetMs: 14000,
      maxOutputTokens: 900,
      systemPrompt: [
        "Anda adalah mesin pemeringkat hasil pencarian dokumen (semantic reranker).",
        "Nilai relevansi berdasarkan maksud, konteks, entitas, syarat, dan hubungan konsep; jangan tertipu kemiripan kata umum.",
        "Jangan menjawab pertanyaan. Jangan menambah pengetahuan dari luar katalog.",
        "Keluarkan JSON valid saja dengan format: {\"ranked_ids\":[\"C3\",\"C1\"]}.",
        "Urutkan kandidat paling relevan ke paling tidak relevan. Abaikan kandidat yang tidak benar-benar membantu menjawab."
      ].join("\n"),
      prompt: "PERTANYAAN ASLI:\n" + String(question || "") +
        "\n\nKANDIDAT DOKUMEN:\n" + catalogue +
        "\n\nPilih maksimal " + limit + " kandidat paling relevan. Balas JSON saja."
    });
    const jsonText = String(raw || "").match(/\{[\s\S]*\}/)?.[0];
    if (!jsonText) return candidates.slice(0, limit);
    const parsed = JSON.parse(jsonText);
    const byKey = new Map(indexed.map(item => [item.key, item.chunk]));
    const ranked = Array.isArray(parsed.ranked_ids)
      ? parsed.ranked_ids.map(key => byKey.get(String(key))).filter(Boolean)
      : [];
    const unique = Array.from(new Map(ranked.map(chunk => [String(chunk.id), chunk])).values());
    return unique.length ? unique.slice(0, limit) : candidates.slice(0, limit);
  } catch (error) {
    console.warn("Notebook semantic reranking fallback to BM25:", error?.message || error);
    return candidates.slice(0, limit);
  }
}
function sampleChunksEvenly(chunks, maxCount = 12, maxChars = 13000) {
  if (!chunks.length) return [];
  const bySource = new Map();
  for (const c of chunks) {
    const key = String(c.source_id || "");
    if (!bySource.has(key)) bySource.set(key, []);
    bySource.get(key).push(c);
  }
  const sourceLists = Array.from(bySource.values()).map(list =>
    list.sort((a, b) => (Number(a.chunk_index) || 0) - (Number(b.chunk_index) || 0))
  );

  const picked = [];
  let usedChars = 0;
  let round = 0;
  while (picked.length < maxCount) {
    let addedInRound = false;
    for (const list of sourceLists) {
      if (picked.length >= maxCount) break;
      if (round < list.length) {
        const c = list[round];
        const len = String(c.content || "").length;
        if (picked.length > 0 && usedChars + len > maxChars) continue;
        picked.push(c);
        usedChars += len;
        addedInRound = true;
      }
    }
    if (!addedInRound) break;
    round++;
  }
  return picked;
}

/**
 * Bersihkan format Markdown GFM mentah dan tag sitasi kurung siku berulang dari jawaban AI
 * agar rapi di Telegram dan langsung siap dibaca/disalin.
 */
export function formatAiPlainForTelegram(rawText) {
  return String(rawText || "")
    .replace(/\r\n/g, "\n")
    // Hapus tag sitasi inline seperti [Foto Dokumen (09.52 WIB), Bag. 1], [NamaFile.pdf, Bag. 2], [Sumber: ...]
    .replace(/[ \t]*\[[^\]\n]*(?:,\s*(?:Bag\.?|Bagian|Potongan)\s*\d+|Sumber\s*:|Dokumen\s*:|Foto Dokumen\s*\([^)\n]*\))[^\]\n]*\]/gi, "")
    .replace(/^#{1,6}\s+(.+)$/gm, (_, h) => `▸ ${h.replace(/\*\*/g, "").trim().toUpperCase()}`)
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/^(\s*)[*-]\s+/gm, "$1• ")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ============================================================================
 * DATABASE LAYER (D1 Self-Bootstrapping)
 * ========================================================================== */

export async function ensureNotebookTables(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS ai_notebooks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      created_by TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS ai_notebook_sources (
      id TEXT PRIMARY KEY,
      notebook_id TEXT NOT NULL,
      title TEXT NOT NULL,
      source_type TEXT NOT NULL,
      char_count INTEGER DEFAULT 0,
      chunk_count INTEGER DEFAULT 0,
      preview TEXT DEFAULT '',
      created_at_ms INTEGER NOT NULL
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS ai_notebook_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      notebook_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL
    )
  `).run();

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_nb_chunks_nb
    ON ai_notebook_chunks(notebook_id, source_id, chunk_index)
  `).run();
}

async function setSetting(env, key, value) {
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
  ).bind(key, String(value ?? "")).run();
}

async function getSetting(env, key) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first();
  return row?.value ?? null;
}

async function deleteSetting(env, key) {
  await env.DB.prepare("DELETE FROM settings WHERE key=?").bind(key).run();
}

export async function createNotebook(env, { title, description = "", createdBy = "" }) {
  await ensureNotebookTables(env);
  const cleanTitle = String(title || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!cleanTitle) throw new Error("Judul Ruang Materi tidak boleh kosong.");
  const id = generateShortId();
  await env.DB.prepare(
    "INSERT INTO ai_notebooks (id, title, description, created_by) VALUES (?, ?, ?, ?)"
  ).bind(id, cleanTitle, String(description || "").trim().slice(0, 200), String(createdBy || "")).run();
  return await getNotebookById(env, id);
}

export async function getNotebookById(env, notebookId) {
  await ensureNotebookTables(env);
  const nb = await env.DB.prepare("SELECT * FROM ai_notebooks WHERE id=?").bind(notebookId).first();
  if (!nb) return null;
  const stats = await env.DB.prepare(
    "SELECT COUNT(*) AS source_count, COALESCE(SUM(char_count), 0) AS total_chars, COALESCE(SUM(chunk_count), 0) AS total_chunks FROM ai_notebook_sources WHERE notebook_id=?"
  ).bind(notebookId).first();
  return {
    ...nb,
    source_count: Number(stats?.source_count || 0),
    total_chars: Number(stats?.total_chars || 0),
    total_chunks: Number(stats?.total_chunks || 0)
  };
}

export async function listNotebooks(env) {
  await ensureNotebookTables(env);
  const { results } = await env.DB.prepare(`
    SELECT n.*,
      (SELECT COUNT(*) FROM ai_notebook_sources s WHERE s.notebook_id = n.id) AS source_count,
      (SELECT COALESCE(SUM(s.char_count), 0) FROM ai_notebook_sources s WHERE s.notebook_id = n.id) AS total_chars,
      (SELECT COALESCE(SUM(s.chunk_count), 0) FROM ai_notebook_sources s WHERE s.notebook_id = n.id) AS total_chunks
    FROM ai_notebooks n
    ORDER BY n.created_at DESC, n.id DESC
  `).all();
  return results || [];
}

// Ruang milik tenant CS adalah basis pengetahuan privat klien.
// Daftar ini khusus dipakai oleh fitur Ruang Materi admin Telegram.
export async function listAdminNotebooks(env) {
  await ensureNotebookTables(env);
  try {
    const { results } = await env.DB.prepare(`
      SELECT n.*,
        (SELECT COUNT(*) FROM ai_notebook_sources s WHERE s.notebook_id = n.id) AS source_count,
        (SELECT COALESCE(SUM(s.char_count), 0) FROM ai_notebook_sources s WHERE s.notebook_id = n.id) AS total_chars,
        (SELECT COALESCE(SUM(s.chunk_count), 0) FROM ai_notebook_sources s WHERE s.notebook_id = n.id) AS total_chunks
      FROM ai_notebooks n
      WHERE NOT EXISTS (
        SELECT 1 FROM cs_ai_tenants t WHERE t.notebook_id = n.id
      )
      ORDER BY n.created_at DESC, n.id DESC
    `).all();
    return results || [];
  } catch (err) {
    // Instalasi lama tanpa tabel CS: belum ada tenant yang bisa dikecualikan.
    if (/no such table.*cs_ai_tenants/i.test(String(err?.message || err))) return await listNotebooks(env);
    throw err;
  }
}

export async function isAdminNotebookId(env, notebookId) {
  if (!notebookId) return false;
  const notebooks = await listAdminNotebooks(env);
  return notebooks.some(nb => String(nb.id) === String(notebookId));
}

export async function deleteNotebook(env, notebookId) {
  await ensureNotebookTables(env);
  await env.DB.prepare("DELETE FROM ai_notebook_chunks WHERE notebook_id=?").bind(notebookId).run();
  await env.DB.prepare("DELETE FROM ai_notebook_sources WHERE notebook_id=?").bind(notebookId).run();
  await env.DB.prepare("DELETE FROM ai_notebooks WHERE id=?").bind(notebookId).run();
}

export async function addNotebookSource(env, { notebookId, title, sourceType = "text", rawText }) {
  await ensureNotebookTables(env);
  const cleanTitle = String(title || "Materi Tanpa Judul").replace(/\s+/g, " ").trim().slice(0, 90);
  const chunks = chunkText(rawText, {
    chunkSize: CHUNK_SIZE,
    overlap: CHUNK_OVERLAP,
    maxChunks: MAX_CHUNKS_PER_SOURCE
  });

  if (chunks.length === 0) {
    throw new Error("Tidak ada teks yang dapat diekstrak dari sumber ini.");
  }

  const sourceId = generateShortId();
  const totalChars = chunks.reduce((sum, c) => sum + c.length, 0);
  const normalizedRawText = String(rawText || "")
    .replace(/\r\n/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const lastChunk = chunks[chunks.length - 1] || "";
  const indexedEnd = lastChunk ? normalizedRawText.lastIndexOf(lastChunk) + lastChunk.length : 0;
  const wasTruncated = chunks.length >= MAX_CHUNKS_PER_SOURCE && indexedEnd < normalizedRawText.length;
  const preview = truncateText(chunks[0], 110);
  const nowMs = Date.now();

  await env.DB.prepare(`
    INSERT INTO ai_notebook_sources (id, notebook_id, title, source_type, char_count, chunk_count, preview, created_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(sourceId, notebookId, cleanTitle, sourceType, totalChars, chunks.length, preview, nowMs).run();

  for (let i = 0; i < chunks.length; i++) {
    await env.DB.prepare(`
      INSERT INTO ai_notebook_chunks (notebook_id, source_id, source_title, chunk_index, content)
      VALUES (?, ?, ?, ?, ?)
    `).bind(notebookId, sourceId, cleanTitle, i + 1, chunks[i]).run();
  }

  return {
    id: sourceId,
    notebook_id: notebookId,
    title: cleanTitle,
    source_type: sourceType,
    char_count: totalChars,
    chunk_count: chunks.length,
    preview,
    wasTruncated
  };
}

export async function listNotebookSources(env, notebookId) {
  await ensureNotebookTables(env);
  const { results } = await env.DB.prepare(
    "SELECT * FROM ai_notebook_sources WHERE notebook_id=? ORDER BY created_at_ms DESC"
  ).bind(notebookId).all();
  return results || [];
}

export async function getNotebookSourceById(env, sourceId) {
  await ensureNotebookTables(env);
  return await env.DB.prepare("SELECT * FROM ai_notebook_sources WHERE id=?").bind(sourceId).first();
}

export async function deleteNotebookSource(env, sourceId) {
  await ensureNotebookTables(env);
  await env.DB.prepare("DELETE FROM ai_notebook_chunks WHERE source_id=?").bind(sourceId).run();
  await env.DB.prepare("DELETE FROM ai_notebook_sources WHERE id=?").bind(sourceId).run();
}

export async function getNotebookChunks(env, notebookId) {
  await ensureNotebookTables(env);
  const { results } = await env.DB.prepare(
    "SELECT id, notebook_id, source_id, source_title, chunk_index, content FROM ai_notebook_chunks WHERE notebook_id=? ORDER BY source_id ASC, chunk_index ASC"
  ).bind(notebookId).all();
  return results || [];
}

async function loadNotebookHistory(env, userId, notebookId) {
  const raw = await getSetting(env, `nb_hist_${userId}_${notebookId}`);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.slice(-(MAX_HISTORY_TURNS * 2)) : [];
  } catch {
    return [];
  }
}

async function saveNotebookHistory(env, userId, notebookId, history) {
  const trimmed = (Array.isArray(history) ? history : [])
    .slice(-(MAX_HISTORY_TURNS * 2))
    .map(item => ({
      role: item.role === "model" ? "model" : "user",
      text: String(item.text || "").slice(0, 900)
    }));
  await setSetting(env, `nb_hist_${userId}_${notebookId}`, JSON.stringify(trimmed));
}

/* ============================================================================
 * DOCUMENT INGESTION ENGINE (PDF, Word, Excel, PPT, Text, Photo OCR, URL, Note)
 * ========================================================================== */

const PDF_OCR_EXTRACTION_PROMPT = [
  "Ekstrak SELURUH isi teks dari dokumen ini secara lengkap, akurat, dan terstruktur dalam teks polos.",
  "Pertahankan judul bab/pasal, poin daftar, angka, nominal, tanggal, syarat, dan isi tabel (format tabel pakai tanda | antar kolom).",
  "Jangan meringkas, jangan menambahkan opini, jangan mengarang teks yang tidak terbaca. Jika halaman berisi formulir atau surat, tulis semua informasi penting secara utuh."
].join(" ");

/**
 * Ekstrak 11-karakter ID video YouTube dari berbagai format link YouTube (watch, youtu.be, shorts, live, embed).
 */
export function extractYouTubeVideoId(urlStr) {
  let parsed;
  try {
    parsed = new URL(String(urlStr || "").trim());
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  let candidate = "";

  if (host === "youtu.be") {
    candidate = parsed.pathname.split("/").filter(Boolean)[0] || "";
  } else if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com" || host === "youtube-nocookie.com") {
    const pathParts = parsed.pathname.split("/").filter(Boolean);
    if (parsed.pathname === "/watch") {
      candidate = parsed.searchParams.get("v") || "";
    } else if (["shorts", "live", "embed", "v"].includes(pathParts[0])) {
      candidate = pathParts[1] || "";
    }
  } else {
    return null;
  }

  return /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
}

/**
 * Konversi tautan publik Google Docs / Sheets / Slides ke endpoint ekspor teks/CSV resmi.
 */
export function resolveGoogleDocsExportUrl(urlStr) {
  let parsed;
  try {
    parsed = new URL(String(urlStr || "").trim());
  } catch {
    return null;
  }
  if (parsed.hostname.toLowerCase() !== "docs.google.com") return null;

  const docMatch = parsed.pathname.match(/^\/document\/d\/([A-Za-z0-9_-]+)/);
  if (docMatch) return { exportUrl: `https://docs.google.com/document/d/${docMatch[1]}/export?format=txt`, label: "Google Docs" };

  const sheetMatch = parsed.pathname.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
  if (sheetMatch) return { exportUrl: `https://docs.google.com/spreadsheets/d/${sheetMatch[1]}/export?format=csv`, label: "Google Sheets" };

  const slideMatch = parsed.pathname.match(/^\/presentation\/d\/([A-Za-z0-9_-]+)/);
  if (slideMatch) return { exportUrl: `https://docs.google.com/presentation/d/${slideMatch[1]}/export?format=txt`, label: "Google Slides" };

  return null;
}

async function fetchYouTubeOEmbedMeta(canonicalUrl) {
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
    const res = await fetch(oembedUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data?.title) return null;
    return {
      title: String(data.title).trim(),
      author: String(data.author_name || "").trim()
    };
  } catch {
    return null;
  }
}

async function extractYouTubeVideoSource(env, videoId, customTitle = "") {
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const meta = await fetchYouTubeOEmbedMeta(canonicalUrl);
  const resolvedTitle = customTitle
    || (meta?.title ? (meta.author ? `${meta.title} (${meta.author})` : meta.title) : `Video YouTube (${videoId})`);

  const ytPrompt = [
    "Analisis video YouTube ini secara menyeluruh untuk diindeks sebagai materi belajar/referensi (NotebookLM).",
    "Tulis catatan materi yang lengkap, terstruktur, dan akurat dalam teks polos Bahasa Indonesia mencakup:",
    "1. Topik utama, narasumber/instansi (jika disebut), dan tujuan pembahasan.",
    "2. Seluruh poin penting yang disampaikan secara lisan maupun teks/grafik/diagram yang tampil di layar (sertakan perkiraan timestamp [MM:SS] pada tiap bagian utama).",
    "3. Data, angka, persentase, syarat, jadwal, langkah-langkah, atau peraturan yang dibahas di video.",
    "Jangan mengarang fakta di luar isi video. Tulis rapi agar mudah dicari dan disitasi."
  ].join("\n");

  const extracted = await askGemini(env, {
    prompt: ytPrompt,
    media: { fileUri: canonicalUrl },
    tier: "standard",
    timeoutMs: 42000,
    budgetMs: 52000,
    disableThinking: true,
    maxOutputTokens: 8192
  });

  const headerPrefix = [
    `Judul Video: ${resolvedTitle}`,
    `Tautan: ${canonicalUrl}`,
    ""
  ].join("\n");

  return {
    title: truncateText(resolvedTitle, 85),
    sourceType: "youtube",
    rawText: `${headerPrefix}${extracted}`.trim(),
    methodLabel: "📺 Analisis Video YouTube (Gemini Native)"
  };
}

async function extractPdfBytesWithFallback(env, bytes, title, fileName = "dokumen.pdf") {
  try {
    const nativeText = await extractTextFromPdfBytes(bytes);
    if (isReadableExtractedPdfText(nativeText, bytes.byteLength)) {
      return {
        title,
        sourceType: "pdf",
        rawText: nativeText,
        methodLabel: "⚡ Ekstraksi PDF Langsung (Instan)"
      };
    }
  } catch (nativeErr) {
    console.warn("Native PDF extraction skipped, falling back to Gemini OCR:", nativeErr?.message || nativeErr);
  }

  const scannedPdfPrompt = [
    "Dokumen PDF ini adalah hasil scan/gambar. Ekstrak seluruh informasi dan isi penting secara akurat, terstruktur, dan padat dalam teks polos Bahasa Indonesia.",
    "Pertahankan nomor keputusan/surat, judul bab/pasal, ketentuan, syarat, tanggal, nominal, daftar poin, dan isi tabel (pakai tanda | antar kolom).",
    "Abaikan kop/header/footer halaman yang berulang dan dekorasi. Jangan mengarang fakta di luar dokumen."
  ].join(" ");

  const extracted = await askGemini(env, {
    prompt: scannedPdfPrompt,
    media: { bytes, mimeType: "application/pdf", fileName },
    tier: "standard",
    timeoutMs: 42000,
    budgetMs: 52000,
    disableThinking: true,
    maxOutputTokens: 8192
  });
  return {
    title,
    sourceType: "pdf",
    rawText: extracted,
    methodLabel: "🤖 OCR AI Gemini (PDF Scan)"
  };
}

async function fetchPublicUrlSource(env, url, customTitle = "") {
  if (!isSafePublicUrl(url)) {
    throw new Error("URL ditolak demi keamanan. Hanya tautan publik http:// atau https:// yang diperbolehkan.");
  }

  // 1. Deteksi tautan YouTube -> analisis langsung via Gemini Native Video Understanding (bebas HTTP 429!)
  const ytId = extractYouTubeVideoId(url);
  if (ytId) {
    return await extractYouTubeVideoSource(env, ytId, customTitle);
  }

  // 2. Deteksi tautan publik Google Docs / Sheets / Slides -> gunakan URL ekspor teks/CSV resmi
  const gdoc = resolveGoogleDocsExportUrl(url);
  const targetUrl = gdoc ? gdoc.exportUrl : url;

  const res = await fetch(targetUrl, {
    method: "GET",
    redirect: "follow",
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; MultimediaAIBot-Notebook/1.0; +https://multimedia-ai-bot.info-sakahayang.workers.dev)",
      "Accept": "text/html,application/xhtml+xml,text/plain,application/pdf,*/*;q=0.8",
      "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7"
    },
    signal: AbortSignal.timeout(15000)
  });

  if (!res.ok) {
    if (res.status === 429 || res.status === 403) {
      throw new Error(
        `Situs membatasi akses otomatis dari server (HTTP ${res.status}).\n` +
        "💡 Solusi cepat: salin isi teks halaman lalu tempel langsung ke chat ini, atau simpan halaman sebagai PDF lalu unggah."
      );
    }
    throw new Error(`Gagal membuka halaman web (HTTP ${res.status}).`);
  }
  if (res.url && !isSafePublicUrl(res.url)) {
    throw new Error("Redirect URL mengarah ke alamat non-publik dan diblokir.");
  }

  const contentType = String(res.headers.get("content-type") || "").toLowerCase();
  const parsedUrl = new URL(res.url || targetUrl);
  const pathExt = getFileExtension(parsedUrl.pathname);

  // 3. Tautan langsung ke file PDF publik
  if (contentType.includes("application/pdf") || pathExt === "pdf") {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > MAX_FILE_BYTES) {
      throw new Error("Ukuran PDF dari tautan melebihi batas maksimal 10 MB.");
    }
    const fileName = decodeURIComponent(parsedUrl.pathname.split("/").pop() || "dokumen.pdf");
    return await extractPdfBytesWithFallback(env, new Uint8Array(ab), customTitle || fileName, fileName);
  }

  // 4. Tautan langsung ke file Office (.docx, .xlsx, .pptx)
  if (
    OFFICE_ZIP_EXTS.has(pathExt) ||
    contentType.includes("wordprocessingml") ||
    contentType.includes("spreadsheetml") ||
    contentType.includes("presentationml")
  ) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > MAX_FILE_BYTES) {
      throw new Error("Ukuran dokumen Office dari tautan melebihi batas maksimal 10 MB.");
    }
    const officeExt = OFFICE_ZIP_EXTS.has(pathExt)
      ? pathExt
      : (contentType.includes("spreadsheetml") ? "xlsx" : contentType.includes("presentationml") ? "pptx" : "docx");
    const rawText = await extractTextFromZipOffice(new Uint8Array(ab), officeExt);
    const fileName = decodeURIComponent(parsedUrl.pathname.split("/").pop() || `dokumen.${officeExt}`);
    return {
      title: truncateText(customTitle || fileName, 85),
      sourceType: officeExt,
      rawText
    };
  }

  if (
    !contentType.includes("text/") &&
    !contentType.includes("json") &&
    !contentType.includes("xml") &&
    !contentType.includes("html") &&
    contentType !== ""
  ) {
    throw new Error(`Tipe konten URL tidak dapat dibaca sebagai teks (${contentType}). Unduh berkasnya lalu unggah langsung ke chat.`);
  }

  const rawBody = (await res.text()).slice(0, MAX_URL_BYTES);
  const isHtml = contentType.includes("html") || /<html[\s>]|<body[\s>]/i.test(rawBody.slice(0, 500));
  const extracted = isHtml ? stripHtmlToText(rawBody) : rawBody.trim();
  if (!extracted || extracted.length < 20) {
    throw new Error("Halaman web tidak memiliki konten teks yang cukup (mungkin membutuhkan login atau JavaScript penuh).");
  }

  const inferredTitle = customTitle
    || (gdoc ? `${gdoc.label} (${parsedUrl.pathname.split("/")[3]?.slice(0, 8) || "dokumen"})` : "")
    || (isHtml ? extractHtmlTitle(rawBody) : "")
    || `${parsedUrl.hostname}${parsedUrl.pathname !== "/" ? parsedUrl.pathname : ""}`;

  return {
    title: truncateText(inferredTitle, 85),
    sourceType: "url",
    rawText: extracted,
    methodLabel: gdoc ? `🌐 Ekspor ${gdoc.label}` : "🌐 Ekstraksi Halaman Web"
  };
}

async function extractSourceFromTelegramMessage(env, message) {
  const caption = String(message?.caption || "").trim();
  const text = String(message?.text || "").trim();

  // 1. Dokumen Telegram (PDF, DOCX, XLSX, PPTX, TXT/CSV/MD/JSON/HTML, atau gambar sebagai file)
  if (message?.document) {
    const doc = message.document;
    const fileName = String(doc.file_name || "dokumen").trim();
    const mime = String(doc.mime_type || "").toLowerCase();
    const ext = getFileExtension(fileName);
    const size = Number(doc.file_size || 0);

    if (size > MAX_FILE_BYTES) {
      throw new Error(`Ukuran file terlalu besar (${(size / (1024 * 1024)).toFixed(1)} MB). Batas maksimal per dokumen adalah 10 MB.`);
    }

    const tgFile = await getTelegramFile(env, doc.file_id);
    const bytes = new Uint8Array(tgFile.bytes);
    if (bytes.byteLength > MAX_FILE_BYTES) {
      throw new Error("Ukuran file melebihi batas 10 MB.");
    }

    const title = caption || fileName;

    // A. Teks polos / Markdown / CSV / JSON / kode
    if (PLAIN_TEXT_EXTS.has(ext) || mime.startsWith("text/plain") || mime === "text/csv" || mime === "application/json" || mime === "text/markdown") {
      const rawText = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      return { title, sourceType: "text", rawText };
    }

    // B. HTML
    if (HTML_EXTS.has(ext) || mime === "text/html") {
      const html = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      return { title, sourceType: "text", rawText: stripHtmlToText(html) };
    }

    // C. Office Open XML (.docx, .xlsx, .pptx) — pure JS, 0 AI cost
    if (
      OFFICE_ZIP_EXTS.has(ext) ||
      mime.includes("wordprocessingml") ||
      mime.includes("spreadsheetml") ||
      mime.includes("presentationml")
    ) {
      const officeExt = OFFICE_ZIP_EXTS.has(ext)
        ? ext
        : (mime.includes("spreadsheetml") ? "xlsx" : mime.includes("presentationml") ? "pptx" : "docx");
      const rawText = await extractTextFromZipOffice(bytes, officeExt);
      return { title, sourceType: officeExt, rawText };
    }

    // D. PDF: Prioritas 1 = Ekstraksi Native Pure-JS, Prioritas 2 = Gemini Files API OCR
    if (ext === "pdf" || mime === "application/pdf") {
      return await extractPdfBytesWithFallback(env, bytes, title, fileName);
    }

    // E. Gambar dikirim sebagai file (JPG/PNG/WEBP) via Gemini Vision OCR
    if (IMAGE_MIMES.has(mime) || ["jpg", "jpeg", "png", "webp"].includes(ext)) {
      const imgMime = IMAGE_MIMES.has(mime) ? (mime === "image/jpg" ? "image/jpeg" : mime) : (ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg");
      const extracted = await askGemini(env, {
        prompt: PDF_OCR_EXTRACTION_PROMPT,
        media: { bytes, mimeType: imgMime },
        tier: "standard",
        timeoutMs: 30000,
        budgetMs: 42000,
        disableThinking: true,
        maxOutputTokens: 4096
      });
      return { title, sourceType: "image", rawText: extracted, methodLabel: "🤖 OCR AI Gambar" };
    }

    throw new Error(
      `Format berkas "${fileName}" belum didukung untuk ekstraksi materi.\nFormat yang didukung: PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), TXT/MD/CSV/JSON/HTML, Foto Dokumen, Video YouTube, Link Web, atau Teks Tempel.`
    );
  }

  // 2. Foto langsung (Photo OCR)
  if (Array.isArray(message?.photo) && message.photo.length > 0) {
    const largest = message.photo[message.photo.length - 1];
    const tgFile = await getTelegramFile(env, largest.file_id);
    const bytes = new Uint8Array(tgFile.bytes);
    if (bytes.byteLength > MAX_FILE_BYTES) {
      throw new Error("Ukuran foto melebihi batas 10 MB.");
    }
    const extracted = await askGemini(env, {
      prompt: PDF_OCR_EXTRACTION_PROMPT,
      media: { bytes, mimeType: "image/jpeg" },
      tier: "standard",
      timeoutMs: 30000,
      budgetMs: 42000,
      disableThinking: true,
      maxOutputTokens: 4096
    });
    const stamp = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false });
    return {
      title: caption || `Foto Dokumen (${stamp} WIB)`,
      sourceType: "image",
      rawText: extracted,
      methodLabel: "🤖 OCR AI Foto"
    };
  }

  // 3. Tautan Web publik / YouTube / Google Docs / PDF URL (`https://...` atau `https://... | Judul`)
  const urlMatch = text.match(/^(https?:\/\/\S+)(?:\s*\|\s*(.+))?$/i);
  if (urlMatch) {
    return await fetchPublicUrlSource(env, urlMatch[1], (urlMatch[2] || "").trim());
  }

  // 3b. Pesan bagikan singkat (<= 240 huruf) yang menyertakan tautan YouTube (mis. dari tombol Share YouTube)
  if (text.length <= 240) {
    const embeddedUrlMatch = text.match(/https?:\/\/\S+/i);
    if (embeddedUrlMatch && extractYouTubeVideoId(embeddedUrlMatch[0])) {
      const cleanedCaption = text.replace(embeddedUrlMatch[0], "").replace(/^[\s\-:|]+|[\s\-:|]+$/g, "").trim();
      return await fetchPublicUrlSource(env, embeddedUrlMatch[0], cleanedCaption);
    }
  }

  // 4. Catatan / Teks tempel langsung
  if (text.length >= 20) {
    let title = "";
    let body = text;
    const pipeIdx = text.indexOf("|");
    if (pipeIdx > 2 && pipeIdx <= 70 && !text.slice(0, pipeIdx).includes("\n")) {
      title = text.slice(0, pipeIdx).trim();
      body = text.slice(pipeIdx + 1).trim();
    } else {
      const firstLine = text.split("\n")[0].trim();
      title = truncateText(firstLine, 55);
    }
    if (body.length < 10) {
      throw new Error("Isi teks catatan terlalu pendek. Tempel minimal beberapa kalimat materi.");
    }
    return { title: title || "Catatan Materi", sourceType: "note", rawText: body };
  }

  throw new Error("Kirim dokumen (PDF/Word/Excel/PPT/TXT), foto halaman dokumen, link YouTube/Web (https://...), atau tempel teks materi minimal 20 karakter.");
}

/* ============================================================================
 * GROUNDED Q&A & STUDIO TOOLS (RINGKASAN, FAQ, KUIS)
 * ========================================================================== */

export async function answerFromNotebook(env, notebookId, question, options = {}) {
  // Pertahanan kedua: meskipun ID ruang tenant diketahui/tersimpan sebagai ruang aktif,
  // mesin Q&A admin Telegram tidak boleh membaca materi milik klien CS.
  let tenantOwner = null;
  try {
    tenantOwner = await env.DB.prepare(
      "SELECT id FROM cs_ai_tenants WHERE notebook_id=? LIMIT 1"
    ).bind(String(notebookId || "")).first();
  } catch (err) {
    if (!/no such table.*cs_ai_tenants/i.test(String(err?.message || err))) throw err;
  }
  if (tenantOwner) {
    throw new Error("Akses ditolak: ruang materi ini khusus untuk CS AI klien.");
  }
  const nb = await getNotebookById(env, notebookId);
  if (!nb) throw new Error("Ruang Materi tidak ditemukan.");

  const allChunks = await getNotebookChunks(env, notebookId);
  if (allChunks.length === 0) {
    return {
      empty: true,
      notebook: nb,
      answer: "⚠️ Ruang Materi ini belum memiliki dokumen sumber. Klik \"📎 Tambah Materi\" untuk mengunggah PDF, Word, Excel, foto, link web, atau teks terlebih dahulu."
    };
  }

  const userId = options.userId ? String(options.userId) : "";
  const history = options.history ?? (userId ? await loadNotebookHistory(env, userId, notebookId) : []);

  // Gabungkan kata kunci pertanyaan terakhir jika pertanyaan lanjutan sangat pendek ("bagaimana syaratnya?")
  let retrievalQuery = String(question || "").trim();
  if (retrievalQuery.split(/\s+/).length <= 5 && history.length > 0) {
    const lastUserMsg = [...history].reverse().find(h => h.role === "user")?.text || "";
    if (lastUserMsg) retrievalQuery = `${retrievalQuery} ${lastUserMsg.slice(0, 120)}`;
  }

  const isLinearityQuery =
    /\b(linearitas|linieritas|linear|linier)\b/i.test(retrievalQuery) &&
    /\b(mata pelajaran|mapel|ekonomi|sejarah|geografi|sosiologi|matematika|bahasa|ipa|ips|fisika|kimia|biologi|informatika|ppkn|pkn|pai)\b/i.test(retrievalQuery);

  // Mode pencarian menyeluruh: jika pertanyaan membahas linearitas mapel,
  // masukkan SEMUA chunk dari setiap sumber regulasi yang terunggah.
  // Jangan batasi dengan topK/11.000 karakter karena tabel dan ketentuan
  // yang saling melengkapi bisa berada di halaman/lampiran yang berjauhan.
  let selectedChunks = [];
  if (isLinearityQuery) {
    const regulationTitlePattern = /(permendikdasmen|permendikbud|peraturan\s+menteri|keputusan\s+menteri|peraturan\s+bersama)/i;
    const regulationSourceIds = new Set(
      allChunks
        .filter(c => regulationTitlePattern.test(String(c.source_title || "")))
        .map(c => c.source_id)
    );
    if (regulationSourceIds.size > 0) {
      selectedChunks = allChunks.filter(c => regulationSourceIds.has(c.source_id));
    }
  }
  if (selectedChunks.length === 0) {
    const lexicalCandidates = scoreAndRetrieveChunks(allChunks, retrievalQuery, {
      topK: 32,
      maxTotalChars: 36000
    });
    selectedChunks = await rerankChunksWithGemini(env, retrievalQuery, lexicalCandidates, 14);
  }

  if (selectedChunks.length === 0) {
    return {
      empty: true,
      notebook: nb,
      answer: "⚠️ Saya belum menemukan potongan materi yang cukup relevan untuk menjawab pertanyaan tersebut. Saya tidak akan menyimpulkan jawaban dari data yang hanya memiliki kemiripan satu kata. Coba gunakan istilah lain atau pastikan dokumen yang membahas topik tersebut sudah diunggah.",
      citations: [],
      chunkCountUsed: 0,
      totalChunks: allChunks.length
    };
  }

  const contextBlock = selectedChunks
    .map(c => `=== DOKUMEN: ${c.source_title} ===\n${c.content}`)
    .join("\n\n");

  const systemPrompt = [
    `Anda adalah Asisten Peneliti Dokumen (NotebookLM Mini) untuk Ruang Materi "${nb.title}".`,
    "ATURAN KETAT ANTI-HALUSINASI (WAJIB DIPATUHI):",
    "1. Jawab HANYA berdasarkan potongan dokumen sumber yang disediakan pada konteks di bawah.",
    "2. DILARANG KERAS mengarang, menebak, atau menambahkan angka, aturan, tanggal, atau syarat dari pengetahuan luar yang tidak tertulis pada konteks.",
    "3. JANGAN menulis tag sitasi kurung siku seperti [NamaSumber, Bag. X], [Foto Dokumen (...)], [Sumber: ...], atau nama file/waktu unggah di dalam maupun di akhir poin/kalimat jawaban. Tulis jawaban yang bersih, natural, dan langsung siap dibaca atau disalin (daftar sumber sudah ditampilkan terpisah oleh sistem di bagian bawah).",
    "4. Jika informasi yang ditanyakan TIDAK ADA di dalam konteks sumber, jawab secara jujur dan tegas: \"⚠️ Informasi tersebut tidak ditemukan di dalam materi pada ruang ini.\" Lalu sebutkan singkat topik terdekat yang memang tersedia di dokumen (jika ada).",
    "5. Jawab dalam Bahasa Indonesia yang jelas, ringkas, rapi, menggunakan poin bernomor atau bullet (•), tanpa sintaks Markdown yang rumit.",
    "6. Untuk pertanyaan linearitas mata pelajaran, telaah SELURUH potongan dari dokumen peraturan yang diberikan, termasuk semua halaman, pasal, tabel, dan lampiran; jangan hanya memakai beberapa potongan teratas. Cari semua kemunculan nama mapel dan padanan/kelompok bidang studi, periksa ketentuan umum dan pengecualiannya, lalu gabungkan bukti dari bagian yang berbeda. Prioritaskan Permendikdasmen/Permendikbud dan lampirannya, bukan data daftar PTK. Sebut nomor/tahun peraturan, pasal/lampiran/tabel/halaman jika tersedia, jenjang, nama mapel, bidang studi atau kualifikasi yang dipersyaratkan, serta syarat dan pengecualian. Bedakan kutipan/isi eksplisit dokumen dari interpretasi. Jika ada tabel yang tidak terbaca atau dokumen yang tidak lengkap, jelaskan keterbatasannya. Jangan mengganti jawaban dengan daftar nama/alamat PTK dan jangan mengarang dasar hukum."
  ].join("\n");

  const prompt = [
    `KONTEKS DOKUMEN RUANG MATERI "${nb.title}":`,
    contextBlock,
    "",
    `PERTANYAAN PENGGUNA:\n${String(question || "").trim()}`
  ].join("\n");

  const rawAnswer = await askGemini(env, {
    prompt,
    systemPrompt,
    history,
    tier: "standard"
  });

  const cleanAnswer = formatAiPlainForTelegram(rawAnswer);

  if (userId) {
    const nextHistory = [
      ...history,
      { role: "user", text: String(question || "").trim() },
      { role: "model", text: cleanAnswer }
    ];
    await saveNotebookHistory(env, userId, notebookId, nextHistory);
  }

  const uniqueSources = Array.from(new Set(selectedChunks.map(c => c.source_title)));
  return {
    empty: false,
    notebook: nb,
    answer: cleanAnswer,
    citations: uniqueSources,
    chunkCountUsed: selectedChunks.length,
    totalChunks: allChunks.length
  };
}

/**
 * Pilih ruang materi admin yang paling relevan dengan pertanyaan.
 * Ini mencegah /tanya selalu memakai notebook aktif/pertama (mis. DATABASE PTK)
 * ketika pertanyaan sebenarnya membahas administrasi siswa atau topik lain.
 */
function expandNotebookQuestion(question) {
  const q = String(question || "").trim();
  const lower = q.toLowerCase();
  const aliases = [];
  if (/\b(mutasi|pindah|perpindahan)\b/.test(lower) && /\b(siswa|peserta didik|murid|sekolah)\b/.test(lower)) {
    aliases.push(
      "mutasi peserta didik", "persyaratan mutasi siswa", "pindah sekolah",
      "surat keterangan pindah", "sekolah asal", "sekolah tujuan",
      "dokumen persyaratan", "rapor", "NISN", "Dapodik",
      "rekomendasi", "surat permohonan", "administrasi siswa"
    );
  }
  if (/\b(linearitas|linieritas|linear|linier)\b/.test(lower)) {
    aliases.push("kesesuaian bidang studi", "kualifikasi akademik", "program studi", "mata pelajaran", "lampiran peraturan");
  }
  return aliases.length ? `${q} ${aliases.join(" ")}` : q;
}

async function findBestAdminNotebookForQuestion(env, notebooks, question, preferredId = "") {
  const lower = String(question || "").toLowerCase();
  const isStudentTransferQuery =
    /\b(mutasi|pindah|perpindahan)\b/.test(lower) &&
    /\b(siswa|peserta didik|murid|sekolah)\b/.test(lower);

  const candidates = [];
  for (const notebook of notebooks || []) {
    const chunks = await getNotebookChunks(env, notebook.id);
    if (!chunks.length) continue;

    const title = String(notebook.title || "").toLowerCase();
    const sourceTitles = Array.from(new Set(chunks.map(c => String(c.source_title || ""))));
    const titleText = (title + " " + sourceTitles.join(" ")).toLowerCase();
    let score = 0;
    let evidenceChunks = 0;
    const matchedSignals = new Set();

    if (isStudentTransferQuery) {
      // Hanya sinyal khusus mutasi peserta didik yang boleh menentukan ruang.
      // Kata generik seperti "sekolah", "akun", atau "operator" tidak cukup.
      const signalPatterns = [
        [/\b(mutasi|pindah|perpindahan)\b/g, 5, "mutasi/pindah"],
        [/\b(siswa|peserta didik|murid)\b/g, 4, "siswa/peserta didik"],
        [/\b(surat keterangan pindah|surat pindah|surat mutasi)\b/g, 7, "surat pindah"],
        [/\b(sekolah asal|sekolah tujuan)\b/g, 5, "asal/tujuan"],
        [/\b(rapor|nisn|dapodik|ijazah|akta kelahiran|kartu keluarga)\b/g, 3, "dokumen siswa"]
      ];

      for (const chunk of chunks) {
        const text = String(chunk.content || "").toLowerCase();
        let chunkScore = 0;
        for (const [pattern, weight, label] of signalPatterns) {
          pattern.lastIndex = 0;
          const matches = text.match(pattern);
          if (matches?.length) {
            chunkScore += weight * Math.min(matches.length, 3);
            matchedSignals.add(label);
          }
        }
        if (chunkScore >= 7) {
          evidenceChunks++;
          score += Math.min(chunkScore, 18);
        }
      }

      if (/mutasi|siswa|peserta didik|kesiswaan|administrasi peserta didik|pindah sekolah/.test(titleText)) score += 12;
      if (/diba gtk|gtk|operator sekolah|login|password|verifikasi akun|keamanan akun/.test(titleText)) score -= 18;

      // Jangan memilih ruang yang hanya cocok karena kata generik.
      if (evidenceChunks === 0 || matchedSignals.size < 2) continue;
    } else {
      const matched = scoreAndRetrieveChunks(chunks, question, {
        topK: 10,
        maxTotalChars: 14000
      });
      if (!matched.length) continue;
      evidenceChunks = matched.length;
      score = matched.reduce((sum, chunk) => sum + Number(chunk._retrievalScore || 0), 0) + new Set(matched.map(c => c.source_id)).size * 2;
      if (String(notebook.id) === String(preferredId)) score += 0.25;
    }

    candidates.push({ notebook, score, evidenceChunks, matchedSignals: Array.from(matchedSignals) });
  }

  candidates.sort((a, b) => b.score - a.score || b.evidenceChunks - a.evidenceChunks);
  return candidates[0]?.notebook || null;
}

export async function generateNotebookStudyTool(env, notebookId, toolType = "summary") {
  const nb = await getNotebookById(env, notebookId);
  if (!nb) throw new Error("Ruang Materi tidak ditemukan.");

  const allChunks = await getNotebookChunks(env, notebookId);
  if (allChunks.length === 0) {
    throw new Error("Ruang Materi masih kosong. Unggah minimal 1 materi terlebih dahulu.");
  }

  const sampledChunks = sampleChunksEvenly(allChunks, 12, 13000);
  const contextBlock = sampledChunks
    .map(c => `=== DOKUMEN: ${c.source_title} ===\n${c.content}`)
    .join("\n\n");

  const toolPrompts = {
    summary: {
      title: "📋 RINGKASAN EKSEKUTIF (STUDY GUIDE)",
      instruction: [
        "Buat RINGKASAN EKSEKUTIF (Study Guide) yang terstruktur dan mudah dipahami dari seluruh materi sumber di atas:",
        "1. Gambaran Umum (2-3 kalimat inti).",
        "2. Poin Aturan / Ketentuan / Syarat Penting (dalam bentuk poin • yang bersih dan jelas).",
        "3. Angka, Nominal, Kuota, atau Jadwal Penting (jika ada di dokumen).",
        "4. Daftar Istilah / Poin Kunci yang Wajib Diingat.",
        "Hanya gunakan fakta yang benar-benar tertulis pada dokumen sumber, tanpa menempelkan tag sitasi kurung siku di akhir kalimat."
      ].join("\n")
    },
    faq: {
      title: "❓ DAFTAR FAQ OTOMATIS",
      instruction: [
        "Susun 7 sampai 10 pertanyaan yang paling sering ditanyakan (FAQ) berdasarkan dokumen sumber di atas, lengkap dengan jawaban singkat dan akurat.",
        "Format tiap nomor:",
        "1. Q: <pertanyaan>",
        "   A: <jawaban akurat dari dokumen>",
        "Dilarang membuat fakta di luar dokumen dan jangan menulis tag sitasi kurung siku [NamaSumber, Bag. X] di dalam jawaban."
      ].join("\n")
    },
    quiz: {
      title: "📝 KUIS & LATIHAN SOAL",
      instruction: [
        "Buat 5 soal pilihan ganda (A, B, C, D) yang menguji pemahaman penting terhadap dokumen sumber di atas.",
        "Setelah 5 soal, sertakan bagian \"KUNCI JAWABAN & PEMBAHASAN\" di bagian paling bawah.",
        "Pastikan hanya ada satu jawaban paling benar sesuai dokumen sumber, tanpa tag sitasi kurung siku [NamaSumber, Bag. X]."
      ].join("\n")
    }
  };

  const spec = toolPrompts[toolType] || toolPrompts.summary;
  const systemPrompt = [
    `Anda adalah Studio Analis Dokumen untuk Ruang Materi "${nb.title}".`,
    "Gunakan HANYA isi dokumen yang diberikan. Jangan mengarang informasi di luar sumber.",
    "JANGAN menulis tag sitasi dalam kurung siku seperti [NamaSumber, Bag. X] atau nama file/waktu unggah di akhir poin. Gunakan Bahasa Indonesia yang bersih dan rapi."
  ].join("\n");

  const rawOutput = await askGemini(env, {
    prompt: `DOKUMEN SUMBER:\n${contextBlock}\n\nTUGAS:\n${spec.instruction}`,
    systemPrompt,
    tier: "standard"
  });

  return {
    notebook: nb,
    toolType,
    heading: spec.title,
    content: formatAiPlainForTelegram(rawOutput),
    sourceCountUsed: new Set(sampledChunks.map(c => c.source_id)).size
  };
}

/* ============================================================================
 * TELEGRAM UI & INTERACTIVE FLOWS
 * ========================================================================== */

export async function sendAdminNotebooksMenu(env, chatId, userId = "", page = 0) {
  const notebooks = await listAdminNotebooks(env);
  const activeId = userId ? await getSetting(env, `nb_active_${userId}`) : null;
  const totalPages = Math.max(1, Math.ceil(notebooks.length / NOTEBOOKS_PER_PAGE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = notebooks.slice(safePage * NOTEBOOKS_PER_PAGE, (safePage + 1) * NOTEBOOKS_PER_PAGE);

  let msg = "📚 *RUANG MATERI AI (NotebookLM Mini)*\n";
  msg += "_Unggah Juknis, PDF, Word, Excel, PPT, Foto, Link Web, atau Catatan — lalu tanya jawab akurat bersitasi sumber!_\n\n";

  if (notebooks.length === 0) {
    msg += "Belum ada Ruang Materi.\n";
    msg += "Klik *➕ Buat Ruang Materi Baru* atau ketik `/materi buat Juknis BOS 2026` untuk memulai.";
  } else {
    msg += `Total Ruang: *${notebooks.length}* (Hal. ${safePage + 1}/${totalPages})\n\n`;
    for (const nb of slice) {
      const mark = nb.id === activeId ? " ✅ _(Aktif)_" : "";
      msg += `• *${escapeMd(nb.title)}*${mark}\n`;
      msg += `  📄 ${nb.source_count} sumber • ${nb.total_chunks} bagian • ${formatNumber(nb.total_chars)} huruf\n`;
    }
    msg += "\n💡 _Tip: Gunakan_ `/tanya <pertanyaan>` _untuk bertanya langsung ke Ruang Aktif._";
  }

  const keyboard = [
    [{ text: "➕ Buat Ruang Materi Baru", callback_data: "nb_new" }]
  ];

  for (const nb of slice) {
    const prefix = nb.id === activeId ? "✅ " : "📚 ";
    keyboard.push([
      {
        text: `${prefix}${truncateText(nb.title, 28)} (${nb.source_count})`,
        callback_data: `nb_view_${nb.id}`
      }
    ]);
  }

  if (totalPages > 1) {
    const navRow = [];
    if (safePage > 0) navRow.push({ text: "⬅️ Sebelumnya", callback_data: `nb_pg_${safePage - 1}` });
    if (safePage + 1 < totalPages) navRow.push({ text: "Berikutnya ➡️", callback_data: `nb_pg_${safePage + 1}` });
    if (navRow.length > 0) keyboard.push(navRow);
  }

  keyboard.push([{ text: "🔙 Kembali ke Panel Admin", callback_data: "menu_admin" }]);

  await sendText(env, chatId, msg, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function sendNotebookDetailMenu(env, chatId, userId, notebookId) {
  // Jangan membaca metadata/sumber ruang tenant melalui callback lama.
  if (!(await isAdminNotebookId(env, notebookId))) {
    await sendText(env, chatId, "🔒 Ruang ini bukan milik Bot Utama atau sudah tidak tersedia.", {
      reply_markup: { inline_keyboard: [[{ text: "📚 Daftar Ruang Materi Bot Utama", callback_data: "menu_admin_notebooks" }]] }
    });
    return;
  }
  const nb = await getNotebookById(env, notebookId);
  if (!nb) {
    await sendText(env, chatId, "⚠️ Ruang Materi tidak ditemukan atau sudah dihapus.", {
      reply_markup: { inline_keyboard: [[{ text: "📚 Daftar Ruang Materi", callback_data: "menu_admin_notebooks" }]] }
    });
    return;
  }

  if (userId) {
    await setSetting(env, `nb_active_${userId}`, nb.id);
  }

  const sources = await listNotebookSources(env, nb.id);
  let msg = `📚 *RUANG MATERI: ${escapeMd(nb.title)}*\n`;
  msg += `ID: \`${nb.id}\` • Status: *Aktif untuk /tanya*\n`;
  msg += `📊 *${nb.source_count}* sumber • *${nb.total_chunks}* bagian • *${formatNumber(nb.total_chars)}* karakter\n\n`;

  if (sources.length === 0) {
    msg += "📂 _Belum ada materi di ruang ini._\n";
    msg += "Klik *📎 Tambah Materi* untuk mengunggah PDF, Word (.docx), Excel (.xlsx), PPT (.pptx), Foto Dokumen, Link Web, atau tempel teks.";
  } else {
    msg += "*Daftar Materi Terbaru:*\n";
    for (const s of sources.slice(0, 6)) {
      const meta = SOURCE_TYPE_META[s.source_type] || SOURCE_TYPE_META.text;
      msg += `${meta.icon} ${escapeMd(truncateText(s.title, 42))} _(${meta.label}, ${s.chunk_count} bag.)_\n`;
    }
    if (sources.length > 6) {
      msg += `_...dan ${sources.length - 6} sumber lainnya._\n`;
    }
    msg += "\n💡 Klik *💬 Mulai Tanya Jawab* untuk diskusi interaktif, atau gunakan Studio 1-Klik di bawah.";
  }

  const keyboard = [
    [
      { text: "💬 Mulai Tanya Jawab", callback_data: `nb_chat_${nb.id}` },
      { text: "📎 Tambah Materi", callback_data: `nb_add_${nb.id}` }
    ],
    [
      { text: "📋 Ringkasan", callback_data: `nb_sum_${nb.id}` },
      { text: "❓ Buat FAQ", callback_data: `nb_faq_${nb.id}` },
      { text: "📝 Buat Kuis", callback_data: `nb_quiz_${nb.id}` }
    ],
    [
      { text: `📄 Kelola Sumber (${nb.source_count})`, callback_data: `nb_srcs_${nb.id}` },
      { text: "🧹 Reset Chat", callback_data: `nb_clr_${nb.id}` }
    ],
    [
      { text: "🤖 Jadikan CS AI Klien (Web/Widget)", callback_data: `cs_fromnb_${nb.id}` }
    ],
    [
      { text: "🗑️ Hapus Ruang", callback_data: `nb_delc_${nb.id}` },
      { text: "🔙 Daftar Ruang", callback_data: "menu_admin_notebooks" }
    ]
  ];

  await sendText(env, chatId, msg, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: keyboard }
  });
}

async function sendNotebookSourcesMenu(env, chatId, notebookId) {
  if (!(await isAdminNotebookId(env, notebookId))) {
    await sendText(env, chatId, "🔒 Sumber materi ini bukan milik Bot Utama.");
    return;
  }
  const nb = await getNotebookById(env, notebookId);
  if (!nb) {
    await sendText(env, chatId, "⚠️ Ruang Materi tidak ditemukan.");
    return;
  }

  const sources = await listNotebookSources(env, notebookId);
  let msg = `📄 *SUMBER MATERI — ${escapeMd(nb.title)}*\n\n`;

  const keyboard = [];
  if (sources.length === 0) {
    msg += "_Belum ada sumber materi di ruang ini._";
  } else {
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      const meta = SOURCE_TYPE_META[s.source_type] || SOURCE_TYPE_META.text;
      msg += `${i + 1}. ${meta.icon} *${escapeMd(truncateText(s.title, 48))}*\n`;
      msg += `   _${meta.label} • ${s.chunk_count} bagian • ${formatNumber(s.char_count)} huruf_\n`;
      if (i < 10) {
        keyboard.push([{
          text: `🗑️ Hapus: ${truncateText(s.title, 28)}`,
          callback_data: `nb_delsrc_${s.id}`
        }]);
      }
    }
    if (sources.length > 10) {
      msg += `\n_Menampilkan tombol hapus untuk 10 sumber terbaru._`;
    }
  }

  keyboard.push([
    { text: "📎 Tambah Materi", callback_data: `nb_add_${notebookId}` },
    { text: "🔙 Kembali ke Ruang", callback_data: `nb_view_${notebookId}` }
  ]);

  await sendText(env, chatId, msg, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function handleNotebookCallback(env, query, chatId, admin) {
  const data = String(query?.data || "");
  if (data !== "menu_admin_notebooks" && !data.startsWith("nb_")) {
    return false;
  }

  if (!admin) {
    await answerCallback(env, query.id, "Khusus administrator!", true);
    return true;
  }

  const userId = String(query.from?.id || chatId);

  if (data === "menu_admin_notebooks") {
    await deleteSetting(env, `admin_state_${userId}`);
    await answerCallback(env, query.id, "Membuka Ruang Materi AI...");
    await sendAdminNotebooksMenu(env, chatId, userId, 0);
    return true;
  }

  if (data.startsWith("nb_pg_")) {
    const page = parseInt(data.slice("nb_pg_".length), 10) || 0;
    await answerCallback(env, query.id, `Halaman ${page + 1}`);
    await sendAdminNotebooksMenu(env, chatId, userId, page);
    return true;
  }

  if (data === "nb_new") {
    await setSetting(env, `admin_state_${userId}`, "awaiting_nb_new");
    await answerCallback(env, query.id, "Masukkan judul Ruang Materi");
    await sendText(env, chatId,
      "➕ *BUAT RUANG MATERI AI BARU*\n\n" +
      "Ketik *nama/judul Ruang Materi* yang ingin dibuat.\n" +
      "Contoh:\n" +
      "• `Juknis BOS Reguler 2026`\n" +
      "• `SOP Layanan & Tarif Multimediatama`\n" +
      "• `Materi Ujian & Modul PKL`\n\n" +
      "_Ketik_ `/cancel` _untuk membatalkan._",
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "❌ Batal", callback_data: "menu_admin_notebooks" }]] }
      }
    );
    return true;
  }

  if (data.startsWith("nb_view_")) {
    const nbId = data.slice("nb_view_".length);
    await deleteSetting(env, `admin_state_${userId}`);
    await answerCallback(env, query.id, "Membuka Ruang Materi...");
    await sendNotebookDetailMenu(env, chatId, userId, nbId);
    return true;
  }

  if (data.startsWith("nb_exit_")) {
    const nbId = data.slice("nb_exit_".length);
    await deleteSetting(env, `admin_state_${userId}`);
    await answerCallback(env, query.id, "Keluar dari mode interaktif");
    await sendNotebookDetailMenu(env, chatId, userId, nbId);
    return true;
  }

  if (data.startsWith("nb_add_")) {
    const nbId = data.slice("nb_add_".length);
    if (!(await isAdminNotebookId(env, nbId))) {
      await answerCallback(env, query.id, "Ruang ini bukan milik Bot Utama.", true);
      return true;
    }
    const nb = await getNotebookById(env, nbId);
    if (!nb) {
      await answerCallback(env, query.id, "Ruang tidak ditemukan", true);
      return true;
    }
    await setSetting(env, `admin_state_${userId}`, `awaiting_nb_src_${nbId}`);
    await setSetting(env, `nb_active_${userId}`, nbId);
    await answerCallback(env, query.id, "Siap menerima materi!");
    await sendText(env, chatId,
      `📎 *TAMBAH MATERI KE: ${escapeMd(nb.title)}*\n\n` +
      "Silakan kirim *1 atau banyak materi berturut-turut* ke chat ini:\n" +
      "• 📕 *PDF* (maks. 10 MB)\n" +
      "• 📘 *Microsoft Office* (`.docx`, `.xlsx`, `.pptx`)\n" +
      "• 📄 *File Teks/Data* (`.txt`, `.md`, `.csv`, `.json`, `.html`)\n" +
      "• 🖼️ *Foto Halaman Dokumen* (otomatis di-OCR AI)\n" +
      "• 📺 *Video YouTube* (`https://youtu.be/...` atau `youtube.com/watch?v=...`)\n" +
      "• 🌐 *Link Web / Google Docs / PDF URL* (`https://...` atau `https://... | Judul`)\n" +
      "• 📝 *Tempel Teks Langsung* (`Judul | Isi materi...` atau tempel langsung)\n\n" +
      "_Jika sudah selesai mengunggah, klik tombol di bawah atau ketik_ `/selesai`.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[
            { text: "✅ Selesai Unggah", callback_data: `nb_view_${nbId}` },
            { text: "💬 Langsung Tanya Jawab", callback_data: `nb_chat_${nbId}` }
          ]]
        }
      }
    );
    return true;
  }

  if (data.startsWith("nb_chat_")) {
    const nbId = data.slice("nb_chat_".length);
    if (!(await isAdminNotebookId(env, nbId))) {
      await answerCallback(env, query.id, "Ruang ini bukan milik Bot Utama.", true);
      return true;
    }
    const nb = await getNotebookById(env, nbId);
    if (!nb) {
      await answerCallback(env, query.id, "Ruang tidak ditemukan", true);
      return true;
    }
    if (nb.source_count === 0) {
      await answerCallback(env, query.id, "Unggah minimal 1 dokumen dulu!", true);
      await sendNotebookDetailMenu(env, chatId, userId, nbId);
      return true;
    }
    await setSetting(env, `admin_state_${userId}`, `awaiting_nb_ask_${nbId}`);
    await setSetting(env, `nb_active_${userId}`, nbId);
    await answerCallback(env, query.id, "Mode Tanya Jawab aktif!");
    await sendText(env, chatId,
      `💬 *MODE TANYA JAWAB AKTIF*\n` +
      `📚 Ruang: *${escapeMd(nb.title)}* (${nb.source_count} sumber, ${nb.total_chunks} bagian)\n\n` +
      "Ketik pertanyaan apa saja tentang isi dokumen di ruang ini.\n" +
      "AI akan menjawab *hanya berdasarkan dokumen* di ruang ini secara bersih & rapi.\n\n" +
      "_Anda bisa bertanya berkali-kali. Klik tombol di bawah atau ketik_ `/selesai` _untuk keluar._",
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[
            { text: "🧹 Reset Riwayat", callback_data: `nb_clr_${nbId}` },
            { text: "🚪 Keluar Mode Tanya", callback_data: `nb_exit_${nbId}` }
          ]]
        }
      }
    );
    return true;
  }

  if (data.startsWith("nb_clr_")) {
    const nbId = data.slice("nb_clr_".length);
    await deleteSetting(env, `nb_hist_${userId}_${nbId}`);
    await answerCallback(env, query.id, "Riwayat chat ruang ini dibersihkan!");
    await sendText(env, chatId, "🧹 Riwayat percakapan untuk Ruang Materi ini telah direset.", {
      reply_markup: { inline_keyboard: [[{ text: "📚 Kembali ke Ruang Materi", callback_data: `nb_view_${nbId}` }]] }
    });
    return true;
  }

  if (data.startsWith("nb_sum_") || data.startsWith("nb_faq_") || data.startsWith("nb_quiz_")) {
    const requestedId = data.replace(/^nb_(sum|faq|quiz)_/, "");
    if (!(await isAdminNotebookId(env, requestedId))) {
      await answerCallback(env, query.id, "Ruang ini bukan milik Bot Utama.", true);
      return true;
    }
    const toolType = data.startsWith("nb_sum_") ? "summary" : data.startsWith("nb_faq_") ? "faq" : "quiz";
    const nbId = data.replace(/^nb_(sum|faq|quiz)_/, "");
    const labelMap = { summary: "Ringkasan Eksekutif", faq: "Daftar FAQ", quiz: "Kuis & Latihan Soal" };

    await answerCallback(env, query.id, `Menyusun ${labelMap[toolType]}...`);
    await sendText(env, chatId, `⏳ Sedang menyusun *${labelMap[toolType]}* berdasarkan dokumen di Ruang Materi...`, {
      parse_mode: "Markdown"
    });

    try {
      const res = await generateNotebookStudyTool(env, nbId, toolType);
      const outMsg = `${res.heading}\n📚 Ruang: ${res.notebook.title} (${res.sourceCountUsed} sumber)\n━━━━━━━━━━━━━━━━━━━━\n\n${res.content}`;
      await sendText(env, chatId, outMsg, {
        reply_markup: {
          inline_keyboard: [[
            { text: "💬 Tanya Jawab", callback_data: `nb_chat_${nbId}` },
            { text: "📚 Buka Ruang Materi", callback_data: `nb_view_${nbId}` }
          ]]
        }
      });
    } catch (err) {
      await sendText(env, chatId, `❌ Gagal menyusun ${labelMap[toolType]}: ${err?.message || err}`, {
        reply_markup: { inline_keyboard: [[{ text: "📚 Kembali ke Ruang Materi", callback_data: `nb_view_${nbId}` }]] }
      });
    }
    return true;
  }

  if (data.startsWith("nb_srcs_")) {
    const nbId = data.slice("nb_srcs_".length);
    if (!(await isAdminNotebookId(env, nbId))) {
      await answerCallback(env, query.id, "Ruang ini bukan milik Bot Utama.", true);
      return true;
    }
    await answerCallback(env, query.id, "Membuka daftar sumber...");
    await sendNotebookSourcesMenu(env, chatId, nbId);
    return true;
  }

  if (data.startsWith("nb_delsrc_")) {
    const srcId = data.slice("nb_delsrc_".length);
    const src = await getNotebookSourceById(env, srcId);
    if (!src) {
      await answerCallback(env, query.id, "Sumber sudah terhapus", true);
      return true;
    }
    if (!(await isAdminNotebookId(env, src.notebook_id))) {
      await answerCallback(env, query.id, "Sumber ini bukan milik Bot Utama.", true);
      return true;
    }
    await deleteNotebookSource(env, srcId);
    await answerCallback(env, query.id, `Terhapus: ${truncateText(src.title, 30)}`);
    await sendNotebookSourcesMenu(env, chatId, src.notebook_id);
    return true;
  }

  if (data.startsWith("nb_delc_")) {
    const nbId = data.slice("nb_delc_".length);
    if (!(await isAdminNotebookId(env, nbId))) {
      await answerCallback(env, query.id, "Ruang ini bukan milik Bot Utama.", true);
      return true;
    }
    const nb = await getNotebookById(env, nbId);
    if (!nb) {
      await answerCallback(env, query.id, "Ruang tidak ditemukan", true);
      return true;
    }
    await answerCallback(env, query.id, "Konfirmasi hapus Ruang Materi");
    await sendText(env, chatId,
      `⚠️ *KONFIRMASI HAPUS RUANG MATERI*\n\n` +
      `Yakin ingin menghapus permanen ruang *${escapeMd(nb.title)}* beserta *${nb.source_count} dokumen* di dalamnya?`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[
            { text: "✅ Ya, Hapus Permanen", callback_data: `nb_deld_${nbId}` },
            { text: "❌ Batal", callback_data: `nb_view_${nbId}` }
          ]]
        }
      }
    );
    return true;
  }

  if (data.startsWith("nb_deld_")) {
    const nbId = data.slice("nb_deld_".length);
    if (!(await isAdminNotebookId(env, nbId))) {
      await answerCallback(env, query.id, "Ruang ini bukan milik Bot Utama.", true);
      return true;
    }
    await deleteNotebook(env, nbId);
    await deleteSetting(env, `nb_hist_${userId}_${nbId}`);
    const activeId = await getSetting(env, `nb_active_${userId}`);
    if (activeId === nbId) await deleteSetting(env, `nb_active_${userId}`);
    await deleteSetting(env, `admin_state_${userId}`);
    await answerCallback(env, query.id, "Ruang Materi dihapus!");
    await sendAdminNotebooksMenu(env, chatId, userId, 0);
    return true;
  }

  return false;
}

/**
 * Menangani input interaktif admin saat berada di state `awaiting_nb_*`.
 * Mengembalikan `false` jika admin mengetik perintah slash lain (agar langsung diproses router utama).
 */
export async function handleNotebookAdminInput(env, chatId, userId, adminState, message) {
  const uid = String(userId);
  const rawText = String(message?.text || "").trim();
  const lower = rawText.toLowerCase();

  // 1. Pembuatan Ruang Materi baru
  if (adminState === "awaiting_nb_new") {
    await deleteSetting(env, `admin_state_${uid}`);
    if (!rawText) {
      await sendText(env, chatId, "⚠️ Judul tidak boleh kosong. Ketik `/materi buat <Judul>` atau buka menu Ruang Materi AI.");
      return true;
    }
    if (rawText.startsWith("/") && !/^\/(materi|notebook)\b/i.test(rawText)) {
      return false;
    }
    try {
      const nb = await createNotebook(env, { title: rawText, createdBy: uid });
      await setSetting(env, `nb_active_${uid}`, nb.id);
      await setSetting(env, `admin_state_${uid}`, `awaiting_nb_src_${nb.id}`);
      await sendText(env, chatId,
        `✅ Ruang Materi *${escapeMd(nb.title)}* berhasil dibuat!\n\n` +
        "📎 Sekarang Anda bisa langsung *mengunggah dokumen* (PDF, Word `.docx`, Excel `.xlsx`, PPT `.pptx`, TXT/CSV/MD, Foto, Link Web, atau tempel teks) ke chat ini.\n\n" +
        "_Ketik_ `/selesai` _atau klik tombol di bawah jika ingin membuka dashboard ruang._",
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [[{ text: "📚 Buka Dashboard Ruang", callback_data: `nb_view_${nb.id}` }]]
          }
        }
      );
    } catch (err) {
      await sendText(env, chatId, `❌ Gagal membuat Ruang Materi: ${err?.message || err}`);
    }
    return true;
  }

  // 2. Mode Unggah Multi-Sumber (`awaiting_nb_src_<nbId>`) — tetap aktif sampai /selesai atau klik tombol
  if (adminState.startsWith("awaiting_nb_src_")) {
    const nbId = adminState.slice("awaiting_nb_src_".length);
    if (!(await isAdminNotebookId(env, nbId))) {
      await deleteSetting(env, `admin_state_${uid}`);
      const activeId = await getSetting(env, `nb_active_${uid}`);
      if (activeId === nbId) await deleteSetting(env, `nb_active_${uid}`);
      await sendText(env, chatId, "🔒 Sesi unggah lama dibatalkan. Bot Utama tidak dapat menambah atau membaca materi di ruang CS AI klien.");
      return true;
    }

    if (lower === "/selesai" || lower === "selesai") {
      await deleteSetting(env, `admin_state_${uid}`);
      await sendNotebookDetailMenu(env, chatId, uid, nbId);
      return true;
    }
    if (rawText.startsWith("/")) {
      await deleteSetting(env, `admin_state_${uid}`);
      if (/^\/(materi|notebook|tanya)(\s|$)/i.test(rawText)) {
        await handleNotebookCommand(env, chatId, uid, rawText, true);
        return true;
      }
      return false;
    }

    const nb = await getNotebookById(env, nbId);
    if (!nb) {
      await deleteSetting(env, `admin_state_${uid}`);
      await sendText(env, chatId, "⚠️ Ruang Materi tidak ditemukan.");
      return true;
    }

    await sendText(env, chatId, "⏳ Sedang membaca dan mengindeks materi ke Ruang Materi AI...");
    try {
      const extracted = await extractSourceFromTelegramMessage(env, message);
      const saved = await addNotebookSource(env, {
        notebookId: nbId,
        title: extracted.title,
        sourceType: extracted.sourceType,
        rawText: extracted.rawText
      });
      const meta = SOURCE_TYPE_META[saved.source_type] || SOURCE_TYPE_META.text;
      const updatedNb = await getNotebookById(env, nbId);

      let receipt = `✅ *Materi Berhasil Diindeks!*\n\n`;
      receipt += `${meta.icon} *${escapeMd(saved.title)}*\n`;
      receipt += `📚 Ruang: *${escapeMd(nb.title)}*\n`;
      if (extracted.methodLabel) {
        receipt += `⚙️ Metode: ${escapeMd(extracted.methodLabel)}\n`;
      }
      receipt += `📊 Terindeks: *${saved.chunk_count} bagian* (${formatNumber(saved.char_count)} huruf)\n`;
      if (saved.wasTruncated) {
        receipt += `⚠️ _Dokumen melampaui batas indeks; ${MAX_CHUNKS_PER_SOURCE} bagian pertama disimpan. Pecah dokumen menjadi beberapa file agar seluruh isi dapat dicari._\n`;
      }
      receipt += `📦 Total ruang ini: *${updatedNb.source_count} sumber* (${updatedNb.total_chunks} bagian)\n\n`;
      receipt += "_Kirim file/link/teks berikutnya untuk menambah materi lagi, atau klik tombol di bawah._";

      await sendText(env, chatId, receipt, {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[
            { text: "💬 Mulai Tanya Jawab", callback_data: `nb_chat_${nbId}` },
            { text: "✅ Selesai & Buka Ruang", callback_data: `nb_view_${nbId}` }
          ]]
        }
      });
    } catch (err) {
      const errMsg = String(err?.message || err);
      const isTimeoutErr = /timeout|batas waktu|aborted/i.test(errMsg);
      const tip = isTimeoutErr
        ? "\n\n💡 Tip untuk PDF scan berukuran besar: coba kirim ulang sekali lagi, atau pecah PDF menjadi beberapa bagian (maks 10-15 halaman per file) / kirim foto halaman pentingnya."
        : "\n\nKirim ulang file/teks lain, atau klik tombol di bawah.";
      await sendText(env, chatId,
        `❌ Gagal mengindeks materi: ${errMsg}${tip}`,
        {
          reply_markup: {
            inline_keyboard: [[{ text: "📚 Buka Ruang Materi", callback_data: `nb_view_${nbId}` }]]
          }
        }
      );
    }
    return true;
  }

  // 3. Mode Tanya Jawab Multi-Turn (`awaiting_nb_ask_<nbId>`)
  if (adminState.startsWith("awaiting_nb_ask_")) {
    const nbId = adminState.slice("awaiting_nb_ask_".length);

    if (lower === "/selesai" || lower === "selesai" || lower === "keluar") {
      await deleteSetting(env, `admin_state_${uid}`);
      await sendNotebookDetailMenu(env, chatId, uid, nbId);
      return true;
    }
    if (rawText.startsWith("/")) {
      await deleteSetting(env, `admin_state_${uid}`);
      if (/^\/(materi|notebook|tanya)(\s|$)/i.test(rawText)) {
        await handleNotebookCommand(env, chatId, uid, rawText, true);
        return true;
      }
      return false;
    }

    // State lama dapat masih menunjuk notebook klien CS. Validasi ke daftar
    // admin SEBELUM menampilkan status pencarian atau membaca satu chunk pun.
    const adminNotebooks = await listAdminNotebooks(env);
    const isAllowedNotebook = adminNotebooks.some(nb => nb.id === nbId);
    if (!isAllowedNotebook) {
      await deleteSetting(env, `admin_state_${uid}`);
      const activeId = await getSetting(env, `nb_active_${uid}`);
      if (activeId === nbId) await deleteSetting(env, `nb_active_${uid}`);
      await sendText(env, chatId,
        "🔒 Mode Tanya Jawab sebelumnya sudah tidak valid. Bot Utama hanya dapat menggunakan Ruang Materi milik administrator. Materi CS AI klien tidak pernah dicari atau dibaca.",
        { reply_markup: { inline_keyboard: [[{ text: "📚 Buka Ruang Materi Bot Utama", callback_data: "menu_admin_notebooks" }]] } }
      );
      return true;
    }

    if (!rawText) {
      await sendText(env, chatId, "💬 Anda sedang di Mode Tanya Jawab. Ketik pertanyaan teks, atau klik *📎 Tambah Materi* untuk mengunggah dokumen.", {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[
            { text: "📎 Tambah Materi", callback_data: `nb_add_${nbId}` },
            { text: "🚪 Keluar Mode Tanya", callback_data: `nb_exit_${nbId}` }
          ]]
        }
      });
      return true;
    }

    await sendText(env, chatId, "🔎 Mencari referensi di Ruang Materi...");
    try {
      const res = await answerFromNotebook(env, nbId, rawText, { userId: uid });
      const footer = res.empty
        ? ""
        : `\n\n━━━━━━━━━━━━━━━━━━━━\n📚 Ruang: ${res.notebook.title}\n🔎 Referensi diperiksa: ${res.chunkCountUsed}/${res.totalChunks} bagian (${res.citations.join(", ")})`;

      await sendText(env, chatId, `${res.answer}${footer}`, {
        reply_markup: {
          inline_keyboard: [[
            { text: "📋 Ringkasan", callback_data: `nb_sum_${nbId}` },
            { text: "🧹 Reset Chat", callback_data: `nb_clr_${nbId}` },
            { text: "🚪 Keluar", callback_data: `nb_exit_${nbId}` }
          ]]
        }
      });
    } catch (err) {
      await sendText(env, chatId, `❌ Gagal menjawab pertanyaan: ${err?.message || err}`, {
        reply_markup: { inline_keyboard: [[{ text: "🚪 Keluar Mode Tanya", callback_data: `nb_exit_${nbId}` }]] }
      });
    }
    return true;
  }

  return false;
}

/**
 * Menangani perintah slash: `/materi`, `/notebook`, dan `/tanya <pertanyaan>`.
 */
export async function handleNotebookCommand(env, chatId, userId, text, admin) {
  if (!admin) {
    await sendText(env, chatId, `⚠️ Perintah Ruang Materi AI khusus administrator.\nID Telegram Anda: \`${userId}\``, {
      parse_mode: "Markdown"
    });
    return;
  }

  const uid = String(userId);
  const raw = String(text || "").trim();

  // Perintah cepat /tanya <pertanyaan>
  const tanyaMatch = raw.match(/^\/tanya(?:\s+([\s\S]+))?$/i);
  if (tanyaMatch) {
    const question = (tanyaMatch[1] || "").trim();
    // Bot Utama hanya boleh memilih ruang yang tidak dimiliki tenant CS.
    const notebooks = await listAdminNotebooks(env);
    if (notebooks.length === 0) {
      await sendText(env, chatId,
        "📚 Anda belum memiliki Ruang Materi.\nKetik `/materi buat <Judul>` untuk membuat ruang pertama Anda.",
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: "➕ Buat Ruang Materi", callback_data: "nb_new" }]] }
        }
      );
      return;
    }

    let activeId = await getSetting(env, `nb_active_${uid}`);
    let targetNb = question
      ? await findBestAdminNotebookForQuestion(env, notebooks, question, activeId)
      : (notebooks.find(n => n.id === activeId) || notebooks[0]);

    if (question && !targetNb) {
      await sendText(env, chatId,
        "⚠️ Saya belum menemukan Ruang Materi yang benar-benar memuat pembahasan tentang mutasi siswa. Saya tidak akan mengarahkan pertanyaan ini ke DIBA GTK atau DATABASE PTK hanya karena ada kata yang mirip.\n\nSilakan periksa apakah dokumen persyaratan mutasi peserta didik sudah diunggah ke salah satu Ruang Materi administrator.",
        { reply_markup: { inline_keyboard: [[{ text: "📚 Buka Daftar Ruang Materi", callback_data: "menu_admin_notebooks" }]] } }
      );
      return;
    }

    if (!question) {
      await setSetting(env, `admin_state_${uid}`, `awaiting_nb_ask_${targetNb.id}`);
      await setSetting(env, `nb_active_${uid}`, targetNb.id);
      await sendText(env, chatId,
        `💬 *Mode Tanya Jawab Aktif* untuk ruang *${escapeMd(targetNb.title)}*.\n` +
        "Silakan langsung ketik pertanyaan Anda, atau gunakan format `/tanya <pertanyaan>`.",
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: "📚 Ganti / Buka Ruang", callback_data: "menu_admin_notebooks" }]] }
        }
      );
      return;
    }

    await setSetting(env, `nb_active_${uid}`, targetNb.id);
    await sendText(env, chatId, `🔎 Mencari jawaban di *${escapeMd(targetNb.title)}*...`, { parse_mode: "Markdown" });
    try {
      const res = await answerFromNotebook(env, targetNb.id, question, { userId: uid });
      const footer = res.empty
        ? ""
        : `\n\n━━━━━━━━━━━━━━━━━━━━\n📚 Ruang: ${res.notebook.title}\n🔎 Referensi: ${res.chunkCountUsed}/${res.totalChunks} bagian (${res.citations.join(", ")})`;

      await sendText(env, chatId, `${res.answer}${footer}`, {
        reply_markup: {
          inline_keyboard: [[
            { text: "💬 Masuk Mode Tanya", callback_data: `nb_chat_${targetNb.id}` },
            { text: "📚 Buka Ruang", callback_data: `nb_view_${targetNb.id}` }
          ]]
        }
      });
    } catch (err) {
      await sendText(env, chatId, `❌ Gagal menjawab: ${err?.message || err}`);
    }
    return;
  }

  // Perintah /materi buat <Judul> atau /notebook buat <Judul>
  const createMatch = raw.match(/^\/(?:materi|notebook)\s+(?:buat|baru|new|create)\s+(.+)$/i);
  if (createMatch) {
    const title = createMatch[1].trim();
    try {
      const nb = await createNotebook(env, { title, createdBy: uid });
      await setSetting(env, `nb_active_${uid}`, nb.id);
      await setSetting(env, `admin_state_${uid}`, `awaiting_nb_src_${nb.id}`);
      await sendText(env, chatId,
        `✅ Ruang Materi *${escapeMd(nb.title)}* berhasil dibuat!\n\n` +
        "📎 Silakan langsung kirim dokumen (PDF, `.docx`, `.xlsx`, `.pptx`, `.txt`, Foto, Link Web, atau tempel teks) ke chat ini.\n" +
        "_Ketik_ `/selesai` _atau klik tombol di bawah jika sudah selesai._",
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: "📚 Buka Dashboard Ruang", callback_data: `nb_view_${nb.id}` }]] }
        }
      );
    } catch (err) {
      await sendText(env, chatId, `❌ Gagal membuat ruang: ${err?.message || err}`);
    }
    return;
  }

  // Default: tampilkan daftar Ruang Materi
  await deleteSetting(env, `admin_state_${uid}`);
  await sendAdminNotebooksMenu(env, chatId, uid, 0);
}

/* ============================================================================
 * INGEST UNTUK PORTAL KLIEN (upload file web / link / teks tempel)
 * ========================================================================== */

const MEDIA_EXT_MIME = {
  jpg: "image/jpeg", jpeg: "image/jpeg", jfif: "image/jpeg", png: "image/png", webp: "image/webp",
  heic: "image/heic", heif: "image/heif", gif: "image/png", bmp: "image/png",
  mp3: "audio/mp3", wav: "audio/wav", m4a: "audio/aac", aac: "audio/aac", ogg: "audio/ogg",
  opus: "audio/ogg", flac: "audio/flac", amr: "audio/aac", "3gp": "video/3gpp",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/webm", avi: "video/x-msvideo"
};

const MEDIA_ANALYSIS_PROMPT = [
  "Ekstrak seluruh informasi dari berkas media ini menjadi teks polos berbahasa Indonesia yang lengkap dan akurat.",
  "Jika ada tulisan (gambar/video), salin semua teks apa adanya termasuk harga, angka, tanggal, dan tabel (pakai tanda | antar kolom).",
  "Jika ada ucapan (audio/video), buat transkrip lengkap. Jika gambar tanpa teks, deskripsikan isinya secara faktual.",
  "Jangan mengarang, jangan meringkas berlebihan."
].join(" ");

function sniffMime(u8) {
  const b = u8;
  const ascii = (a, n) => String.fromCharCode(...b.subarray(a, a + n));
  if (b.length < 12) return "";
  if (ascii(0, 4) === "%PDF") return "application/pdf";
  if (b[0] === 0xFF && b[1] === 0xD8) return "image/jpeg";
  if (b[0] === 0x89 && ascii(1, 3) === "PNG") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "image/webp";
  if (ascii(0, 3) === "GIF") return "image/png";
  if (ascii(4, 4) === "ftyp") {
    const brand = ascii(8, 4);
    return /^(heic|heix|mif1|heif)/.test(brand) ? "image/heic" : "video/mp4";
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WAVE") return "audio/wav";
  if (ascii(0, 3) === "ID3" || (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0)) return "audio/mp3";
  if (ascii(0, 4) === "OggS") return "audio/ogg";
  if (ascii(0, 4) === "fLaC") return "audio/flac";
  if (b[0] === 0x50 && b[1] === 0x4B) return "application/zip";
  if (b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0) return "application/x-ole";
  return "";
}

function extractPrintableText(u8) {
  // Ambil rangkaian teks terbaca (ASCII/UTF-8 & UTF-16LE) dari berkas biner, mis. .doc/.xls/.ppt lama
  const out = [];
  const latin = new TextDecoder("latin1").decode(u8);
  const asciiRuns = latin.match(/[\x20-\x7E\u00C0-\u00FF\r\n\t]{6,}/g) || [];
  out.push(...asciiRuns);
  let cur = "";
  for (let i = 0; i + 1 < u8.length; i += 2) {
    const code = u8[i] | (u8[i + 1] << 8);
    if ((code >= 32 && code < 0x2FFF) || code === 10 || code === 13 || code === 9) {
      cur += String.fromCharCode(code);
    } else {
      if (cur.length >= 6) out.push(cur);
      cur = "";
    }
  }
  if (cur.length >= 6) out.push(cur);
  const seen = new Set();
  const lines = [];
  for (const run of out) {
    const t = run.replace(/\s+/g, " ").trim();
    if (t.length < 6 || seen.has(t)) continue;
    // buang noise biner (terlalu banyak simbol)
    const letters = (t.match(/[A-Za-z0-9À-ÿ]/g) || []).length;
    if (letters / t.length < 0.6) continue;
    seen.add(t);
    lines.push(t);
  }
  return lines.join("\n");
}

async function extractGenericZipText(u8) {
  // OpenDocument (odt/ods/odp), EPUB, dan zip lain: baca semua entri XML/HTML/teks lalu strip tag
  const entries = parseZipDirectory(u8);
  const budgetRef = { remaining: MAX_ZIP_EXTRACT_BYTES };
  const parts = [];
  for (const e of entries.values()) {
    if (!/(^|\/)(content\.xml|[^/]+\.(xhtml|html|htm|txt|md|csv))$/i.test(e.name)) continue;
    if (/^META-INF\//i.test(e.name)) continue;
    const raw = await readZipEntryText(u8, e, budgetRef);
    const text = /\.(txt|md|csv)$/i.test(e.name) ? raw : stripHtmlToText(raw.replace(/<\/(text:p|text:h|table:table-row)>/g, "\n"));
    if (text.trim()) parts.push(text.trim());
    if (budgetRef.remaining <= 0) break;
  }
  return parts.join("\n\n");
}

async function extractMediaWithGemini(env, u8, mimeType, title) {
  const rawText = await askGemini(env, {
    prompt: MEDIA_ANALYSIS_PROMPT,
    media: { bytes: u8, mimeType },
    tier: "standard",
    timeoutMs: 45000,
    budgetMs: 55000,
    disableThinking: true,
    maxOutputTokens: 8192
  });
  return { title, sourceType: mimeType.startsWith("image/") ? "image" : "text", rawText };
}

export async function extractSourceFromWebFile(env, { fileName = "dokumen", mime = "", bytes, title = "" }) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength > MAX_FILE_BYTES) {
    throw new Error("Ukuran file melebihi batas 10 MB.");
  }
  if (u8.byteLength === 0) throw new Error("File kosong.");
  const cleanName = String(fileName || "dokumen").trim();
  const ext = getFileExtension(cleanName);
  let mt = String(mime || "").toLowerCase().split(";")[0].trim();
  const finalTitle = String(title || "").trim() || cleanName;
  const sniffed = sniffMime(u8);

  // 1. Teks / HTML
  if (PLAIN_TEXT_EXTS.has(ext) || mt.startsWith("text/plain") || mt === "text/csv" || mt === "application/json" || mt === "text/markdown") {
    return { title: finalTitle, sourceType: "text", rawText: new TextDecoder("utf-8", { fatal: false }).decode(u8) };
  }
  if (HTML_EXTS.has(ext) || mt === "text/html") {
    return { title: finalTitle, sourceType: "text", rawText: stripHtmlToText(new TextDecoder("utf-8", { fatal: false }).decode(u8)) };
  }

  // 2. Office modern
  if (OFFICE_ZIP_EXTS.has(ext)) {
    const rawText = await extractTextFromZipOffice(u8, ext);
    return { title: finalTitle, sourceType: ext, rawText };
  }

  // 3. PDF
  if (ext === "pdf" || mt === "application/pdf" || sniffed === "application/pdf") {
    return await extractPdfBytesWithFallback(env, u8, finalTitle, cleanName);
  }

  // 4. Gambar / audio / video via Gemini (OCR, transkrip, deskripsi)
  const mediaMime = MEDIA_EXT_MIME[ext]
    || (/^(image|audio|video)\//.test(mt) ? (MEDIA_EXT_MIME[mt.split("/")[1]] || mt) : "")
    || (/^(image|audio|video)\//.test(sniffed) ? sniffed : "");
  if (mediaMime) {
    return await extractMediaWithGemini(env, u8, mediaMime, finalTitle);
  }

  // 5. Zip lain: OpenDocument, EPUB, atau Office tanpa ekstensi benar
  if (sniffed === "application/zip" || ["odt", "ods", "odp", "epub", "zip"].includes(ext)) {
    let rawText = "";
    try { rawText = await extractTextFromZipOffice(u8, ext); } catch {}
    if (!rawText || rawText.trim().length < 10) rawText = await extractGenericZipText(u8);
    if (rawText && rawText.trim().length >= 10) return { title: finalTitle, sourceType: "text", rawText };
  }

  // 6. Format biner lama (.doc/.xls/.ppt) atau tak dikenal: ambil teks yang terbaca
  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(u8);
  const nonPrintable = (decoded.match(/[\x00-\x08\x0E-\x1F\uFFFD]/g) || []).length;
  if (nonPrintable / Math.max(1, decoded.length) < 0.02) {
    return { title: finalTitle, sourceType: "text", rawText: decoded };
  }
  const printable = extractPrintableText(u8);
  if (printable.length >= 20) {
    return { title: finalTitle, sourceType: "text", rawText: printable };
  }

  throw new Error(`Tidak ada teks yang dapat dibaca dari file "${cleanName}". Coba simpan ulang sebagai PDF/Word/gambar, atau tempel teksnya langsung.`);
}

export async function extractSourceFromWebUrl(env, url, customTitle = "") {
  return await fetchPublicUrlSource(env, String(url || "").trim(), customTitle);
}
