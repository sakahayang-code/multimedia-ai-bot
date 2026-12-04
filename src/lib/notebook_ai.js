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
const MAX_CHUNKS_PER_SOURCE = 60;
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

function tokenizeForSearch(text) {
  const tokens = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/g, " ")
    .split(/\s+/)
    .filter(t => t.length >= 2 && !STOPWORDS.has(t));
  return tokens;
}

/**
 * Mengambil potongan dokumen paling relevan menggunakan BM25 + boost judul/frasa/angka.
 * Jika total potongan ringkas (<= topK dan <= maxTotalChars), seluruh potongan dikembalikan (recall 100%).
 */
export function scoreAndRetrieveChunks(chunks, query, options = {}) {
  const topK = Math.max(1, Number(options.topK || 8));
  const maxTotalChars = Math.max(1000, Number(options.maxTotalChars || 11000));
  if (!Array.isArray(chunks) || chunks.length === 0) return [];

  const totalCharsAll = chunks.reduce((acc, c) => acc + String(c.content || "").length, 0);
  if (chunks.length <= topK && totalCharsAll <= maxTotalChars) {
    return [...chunks].sort((a, b) =>
      String(a.source_title || "").localeCompare(String(b.source_title || "")) ||
      (Number(a.chunk_index) || 0) - (Number(b.chunk_index) || 0)
    );
  }

  const queryTokens = tokenizeForSearch(query);
  const uniqueQueryTerms = Array.from(new Set(queryTokens));
  const queryLower = String(query || "").toLowerCase().trim();

  // Bangun bigram untuk boost kecocokan frasa persis
  const bigrams = [];
  for (let i = 0; i + 1 < queryTokens.length; i++) {
    bigrams.push(`${queryTokens[i]} ${queryTokens[i + 1]}`);
  }

  const docTokenLists = chunks.map(c => tokenizeForSearch(c.content));
  const avgDocLen = docTokenLists.reduce((sum, list) => sum + list.length, 0) / Math.max(1, chunks.length);
  const N = chunks.length;

  // Hitung document frequency untuk tiap term query
  const dfMap = new Map();
  for (const term of uniqueQueryTerms) {
    let df = 0;
    for (const tokens of docTokenLists) {
      if (tokens.includes(term)) df++;
    }
    dfMap.set(term, df);
  }

  const k1 = 1.5;
  const b = 0.75;

  const scored = chunks.map((chunk, idx) => {
    const tokens = docTokenLists[idx];
    const docLen = Math.max(1, tokens.length);
    const contentLower = String(chunk.content || "").toLowerCase();
    const titleLower = String(chunk.source_title || "").toLowerCase();

    // Hitung frekuensi term di chunk
    const tfMap = new Map();
    for (const t of tokens) tfMap.set(t, (tfMap.get(t) || 0) + 1);

    let score = 0;
    for (const term of uniqueQueryTerms) {
      const df = dfMap.get(term) || 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const tf = tfMap.get(term) || 0;
      if (tf > 0) {
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (docLen / Math.max(1, avgDocLen)))));
        if (/^\d+$/.test(term)) score += 2.5; // Boost angka persis (tahun, pasal, persen, biaya)
      } else if (term.length >= 4 && contentLower.includes(term)) {
        // Substring match (mis. imbuhan bahasa Indonesia: "honor" cocok dengan "honorarium")
        score += idf * 0.65;
      }

      if (titleLower.includes(term)) {
        score += 2.0;
      }
    }

    for (const bg of bigrams) {
      if (contentLower.includes(bg)) score += 3.5;
    }
    if (queryLower.length >= 6 && contentLower.includes(queryLower)) {
      score += 5.0;
    }

    return { chunk, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  let selected = [];
  if (scored[0]?.score > 0) {
    let usedChars = 0;
    for (const item of scored) {
      if (selected.length >= topK) break;
      const len = String(item.chunk.content || "").length;
      if (selected.length > 0 && usedChars + len > maxTotalChars) continue;
      selected.push(item.chunk);
      usedChars += len;
    }
  } else {
    // Jika tidak ada kecocokan kata kunci (mis. pertanyaan umum "apa inti dokumen ini?"),
    // ambil sampel merata dari setiap sumber di notebook
    selected = sampleChunksEvenly(chunks, topK, maxTotalChars);
  }

  return selected.sort((a, b) =>
    String(a.source_title || "").localeCompare(String(b.source_title || "")) ||
    (Number(a.chunk_index) || 0) - (Number(b.chunk_index) || 0)
  );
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
 * Bersihkan format Markdown GFM mentah dari jawaban AI agar rapi di Telegram tanpa risiko parse error.
 */
function formatAiPlainForTelegram(rawText) {
  return String(rawText || "")
    .replace(/\r\n/g, "\n")
    .replace(/^#{1,6}\s+(.+)$/gm, (_, h) => `▸ ${h.replace(/\*\*/g, "").trim().toUpperCase()}`)
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/^(\s*)[*-]\s+/gm, "$1• ")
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
    wasTruncated: String(rawText || "").length > totalChars + CHUNK_SIZE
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

async function getNotebookChunks(env, notebookId) {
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

async function fetchPublicUrlSource(url, customTitle = "") {
  if (!isSafePublicUrl(url)) {
    throw new Error("URL ditolak demi keamanan. Hanya tautan publik http:// atau https:// yang diperbolehkan.");
  }

  const res = await fetch(url, {
    method: "GET",
    redirect: "follow",
    headers: {
      "User-Agent": "MultimediaAIBot-Notebook/1.0 (+https://multimedia-ai-bot.info-sakahayang.workers.dev)"
    },
    signal: AbortSignal.timeout(12000)
  });

  if (!res.ok) {
    throw new Error(`Gagal membuka halaman web (HTTP ${res.status}).`);
  }
  if (res.url && !isSafePublicUrl(res.url)) {
    throw new Error("Redirect URL mengarah ke alamat non-publik dan diblokir.");
  }

  const contentType = String(res.headers.get("content-type") || "").toLowerCase();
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

  const parsedUrl = new URL(res.url || url);
  const inferredTitle = customTitle || (isHtml ? extractHtmlTitle(rawBody) : "") || `${parsedUrl.hostname}${parsedUrl.pathname !== "/" ? parsedUrl.pathname : ""}`;

  return {
    title: truncateText(inferredTitle, 85),
    sourceType: "url",
    rawText: extracted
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

    // D. PDF via Gemini Multimodal
    if (ext === "pdf" || mime === "application/pdf") {
      const extracted = await askGemini(env, {
        prompt: PDF_OCR_EXTRACTION_PROMPT,
        media: { bytes, mimeType: "application/pdf" },
        tier: "standard"
      });
      return { title, sourceType: "pdf", rawText: extracted };
    }

    // E. Gambar dikirim sebagai file (JPG/PNG/WEBP) via Gemini Vision OCR
    if (IMAGE_MIMES.has(mime) || ["jpg", "jpeg", "png", "webp"].includes(ext)) {
      const imgMime = IMAGE_MIMES.has(mime) ? (mime === "image/jpg" ? "image/jpeg" : mime) : (ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg");
      const extracted = await askGemini(env, {
        prompt: PDF_OCR_EXTRACTION_PROMPT,
        media: { bytes, mimeType: imgMime },
        tier: "standard"
      });
      return { title, sourceType: "image", rawText: extracted };
    }

    throw new Error(
      `Format berkas "${fileName}" belum didukung untuk ekstraksi materi.\nFormat yang didukung: PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), TXT/MD/CSV/JSON/HTML, Foto Dokumen, Link Web, atau Teks Tempel.`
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
      tier: "standard"
    });
    const stamp = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false });
    return {
      title: caption || `Foto Dokumen (${stamp} WIB)`,
      sourceType: "image",
      rawText: extracted
    };
  }

  // 3. Tautan Web publik (https://... atau https://... | Judul)
  const urlMatch = text.match(/^(https?:\/\/\S+)(?:\s*\|\s*(.+))?$/i);
  if (urlMatch) {
    return await fetchPublicUrlSource(urlMatch[1], (urlMatch[2] || "").trim());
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

  throw new Error("Kirim dokumen (PDF/Word/Excel/PPT/TXT), foto halaman dokumen, link web (https://...), atau tempel teks materi minimal 20 karakter.");
}

/* ============================================================================
 * GROUNDED Q&A & STUDIO TOOLS (RINGKASAN, FAQ, KUIS)
 * ========================================================================== */

export async function answerFromNotebook(env, notebookId, question, options = {}) {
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

  const selectedChunks = scoreAndRetrieveChunks(allChunks, retrievalQuery, {
    topK: 8,
    maxTotalChars: 11000
  });

  const contextBlock = selectedChunks
    .map(c => `--- [Sumber: ${c.source_title}, Bag. ${c.chunk_index}] ---\n${c.content}`)
    .join("\n\n");

  const systemPrompt = [
    `Anda adalah Asisten Peneliti Dokumen (NotebookLM Mini) untuk Ruang Materi "${nb.title}".`,
    "ATURAN KETAT ANTI-HALUSINASI (WAJIB DIPATUHI):",
    "1. Jawab HANYA berdasarkan potongan dokumen sumber yang disediakan pada konteks di bawah.",
    "2. DILARANG KERAS mengarang, menebak, atau menambahkan angka, aturan, tanggal, atau syarat dari pengetahuan luar yang tidak tertulis pada konteks.",
    "3. WAJIB sertakan sitasi sumber tepat di akhir kalimat/poin relevan dengan format persis: [NamaSumber, Bag. X].",
    "4. Jika informasi yang ditanyakan TIDAK ADA di dalam konteks sumber, jawab secara jujur dan tegas: \"⚠️ Informasi tersebut tidak ditemukan di dalam materi pada ruang ini.\" Lalu sebutkan singkat topik terdekat yang memang tersedia di dokumen (jika ada).",
    "5. Jawab dalam Bahasa Indonesia yang jelas, ringkas, rapi, menggunakan poin bernomor atau bullet (•), tanpa sintaks Markdown yang rumit."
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

export async function generateNotebookStudyTool(env, notebookId, toolType = "summary") {
  const nb = await getNotebookById(env, notebookId);
  if (!nb) throw new Error("Ruang Materi tidak ditemukan.");

  const allChunks = await getNotebookChunks(env, notebookId);
  if (allChunks.length === 0) {
    throw new Error("Ruang Materi masih kosong. Unggah minimal 1 materi terlebih dahulu.");
  }

  const sampledChunks = sampleChunksEvenly(allChunks, 12, 13000);
  const contextBlock = sampledChunks
    .map(c => `--- [Sumber: ${c.source_title}, Bag. ${c.chunk_index}] ---\n${c.content}`)
    .join("\n\n");

  const toolPrompts = {
    summary: {
      title: "📋 RINGKASAN EKSEKUTIF (STUDY GUIDE)",
      instruction: [
        "Buat RINGKASAN EKSEKUTIF (Study Guide) yang terstruktur dan mudah dipahami dari seluruh materi sumber di atas:",
        "1. Gambaran Umum (2-3 kalimat inti).",
        "2. Poin Aturan / Ketentuan / Syarat Penting (dalam bentuk poin • disertai sitasi [NamaSumber, Bag. X]).",
        "3. Angka, Nominal, Kuota, atau Jadwal Penting (jika ada di dokumen, dengan sitasi).",
        "4. Daftar Istilah / Poin Kunci yang Wajib Diingat.",
        "Hanya gunakan fakta yang benar-benar tertulis pada dokumen sumber."
      ].join("\n")
    },
    faq: {
      title: "❓ DAFTAR FAQ OTOMATIS",
      instruction: [
        "Susun 7 sampai 10 pertanyaan yang paling sering ditanyakan (FAQ) berdasarkan dokumen sumber di atas, lengkap dengan jawaban singkat, akurat, dan sitasi [NamaSumber, Bag. X] pada tiap jawaban.",
        "Format tiap nomor:",
        "1. Q: <pertanyaan>",
        "   A: <jawaban akurat dari dokumen> [NamaSumber, Bag. X]",
        "Dilarang membuat fakta di luar dokumen."
      ].join("\n")
    },
    quiz: {
      title: "📝 KUIS & LATIHAN SOAL",
      instruction: [
        "Buat 5 soal pilihan ganda (A, B, C, D) yang menguji pemahaman penting terhadap dokumen sumber di atas.",
        "Setelah 5 soal, sertakan bagian \"KUNCI JAWABAN & PEMBAHASAN\" di bagian paling bawah lengkap dengan sitasi [NamaSumber, Bag. X] untuk tiap soal.",
        "Pastikan hanya ada satu jawaban paling benar sesuai dokumen sumber."
      ].join("\n")
    }
  };

  const spec = toolPrompts[toolType] || toolPrompts.summary;
  const systemPrompt = [
    `Anda adalah Studio Analis Dokumen untuk Ruang Materi "${nb.title}".`,
    "Gunakan HANYA isi dokumen yang diberikan. Jangan mengarang informasi di luar sumber.",
    "Sertakan sitasi [NamaSumber, Bag. X] untuk fakta penting. Gunakan Bahasa Indonesia yang rapi."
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
  const notebooks = await listNotebooks(env);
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
      "• 🌐 *Link Halaman Web* (`https://...` atau `https://... | Judul`)\n" +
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
      "AI akan menjawab *hanya berdasarkan dokumen* lengkap dengan sitasi `[NamaFile, Bag. X]`.\n\n" +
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
    await deleteNotebookSource(env, srcId);
    await answerCallback(env, query.id, `Terhapus: ${truncateText(src.title, 30)}`);
    await sendNotebookSourcesMenu(env, chatId, src.notebook_id);
    return true;
  }

  if (data.startsWith("nb_delc_")) {
    const nbId = data.slice("nb_delc_".length);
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
      receipt += `📊 Terindeks: *${saved.chunk_count} bagian* (${formatNumber(saved.char_count)} huruf)\n`;
      if (saved.wasTruncated) {
        receipt += `⚠️ _Dokumen sangat panjang — ${MAX_CHUNKS_PER_SOURCE} bagian pertama disimpan agar pencarian tetap cepat._\n`;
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
      await sendText(env, chatId,
        `❌ Gagal mengindeks materi: ${err?.message || err}\n\nKirim ulang file/teks lain, atau klik tombol di bawah.`,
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
    const notebooks = await listNotebooks(env);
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
    let targetNb = notebooks.find(n => n.id === activeId) || notebooks[0];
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
