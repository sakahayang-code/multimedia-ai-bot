function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const step = 0x8000;

  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(
      ...bytes.subarray(i, i + step)
    );
  }

  return btoa(binary);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isAuthError(error) {
  const status = Number(error?.status || 0);
  const msg = String(error?.message || "");
  if (status === 401) return true;
  if (status === 403 && /api.?key|permission|credentials|unregistered/i.test(msg)) return true;
  if (/API_KEY_INVALID|API key not valid|invalid api key/i.test(msg)) return true;
  return false;
}

function isUnsupportedParamError(error) {
  const status = Number(error?.status || 0);
  const msg = String(error?.message || "");
  return status === 400 && /thinking|thinkingConfig|thinkingLevel|temperature|top_p|top_k|unknown name/i.test(msg);
}

function isTemporaryError(error) {
  return (
    [429, 500, 502, 503, 504, 524].includes(error.status) ||
    /high demand|overloaded|temporarily unavailable|rate limit|timeout|batas waktu|524/i.test(
      error.message || ""
    )
  );
}

/**
 * Tentukan durasi cooldown model berdasarkan jenis error:
 * - 404 / model tidak ada / limit: 0 (tidak tersedia di Free Tier): 6 jam
 * - 429 kuota HARIAN habis (per day / free_tier_requests / retry in Xh): 30 menit s/d 4 jam (dilewati cepat!)
 * - 429 per menit / 503 / 504 sementara: 3 menit
 */
function classifyErrorCooldownMs(error) {
  const st = Number(error?.status || 0);
  const msg = String(error?.message || "");
  if (st === 404 || /not found|not supported for generateContent/i.test(msg)) {
    return 6 * 60 * 60 * 1000;
  }
  if (st === 429 || /quota|rate.?limit|resource_exhausted/i.test(msg)) {
    if (/limit:\s*0\b/i.test(msg)) {
      return 6 * 60 * 60 * 1000;
    }
    if (/per day|free_tier_requests|daily/i.test(msg) || /retry in \d+h/i.test(msg)) {
      const hm = msg.match(/retry in (\d+)h/i);
      const parsedMs = hm ? Number(hm[1]) * 60 * 60 * 1000 : 2 * 60 * 60 * 1000;
      return Math.max(30 * 60 * 1000, Math.min(4 * 60 * 60 * 1000, parsedMs));
    }
    return 3 * 60 * 1000;
  }
  if (st === 500 || st === 502 || st === 503 || st === 504 || st === 524 || isTemporaryError(error)) {
    return 3 * 60 * 1000;
  }
  return 0;
}

// Cache ringan di memori Worker (per isolate) agar model yang terbukti sehat diprioritaskan
// dan model live dari Google API ditemukan otomatis jika model statis berubah/deprecated.
let cachedWorkingModel = { name: "", keyTag: "", verifiedAt: 0 };
let cachedDiscoveredModels = { models: [], fetchedAt: 0 };
const WORKING_MODEL_TTL_MS = 15 * 60 * 1000;
const DISCOVERED_MODELS_TTL_MS = 60 * 60 * 1000;

async function discoverGeminiModels(apiKey) {
  if (
    cachedDiscoveredModels.models.length > 0 &&
    (Date.now() - cachedDiscoveredModels.fetchedAt) < DISCOVERED_MODELS_TTL_MS
  ) {
    return cachedDiscoveredModels.models;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
      {
        method: "GET",
        headers: { "x-goog-api-key": apiKey },
        signal: controller.signal
      }
    );
    if (!response.ok) return [];
    const data = await response.json().catch(() => null);
    const list = Array.isArray(data?.models) ? data.models : [];

    const scored = [];
    for (const m of list) {
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!methods.includes("generateContent")) continue;
      const name = String(m.name || "").replace(/^models\//, "").trim();
      if (!name || (!name.startsWith("gemini-") && !name.startsWith("gemma-"))) continue;
      if (/(embedding|imagen|veo|tts|audio|live|robotics|computer-use|aqa|bison|gecko|learnlm|image-generation|gemini-2\.0|gemma-2|gemma-3n|gemma-3-1b|gemma-3-4b|nano)/i.test(name)) {
        continue;
      }

      let score = 0;
      if (name.includes("hydrogen")) score += 75;
      else if (name.includes("flash-lite")) score += 52;
      else if (name.includes("flash")) score += 55;
      else if (name.startsWith("gemma-4")) score += 46;
      else if (name.startsWith("gemma-3-27b")) score += 40;
      else if (name.startsWith("gemma-3")) score += 30;
      else if (/(carbon|argon|neon)/i.test(name)) score += 10;
      else if (name.includes("pro")) score += 15;

      const verMatch = name.match(/(?:gemini|gemma)-(\d+)(?:\.(\d+))?/i);
      if (verMatch) {
        score += Number(verMatch[1]) * 8 + Number(verMatch[2] || 0);
      }
      if (/(preview|exp|experimental|001|002)/i.test(name)) score -= 8;
      if (name.endsWith("-latest")) score += 5;

      scored.push({ name, score });
    }

    scored.sort((a, b) => b.score - a.score);
    const topModels = scored.slice(0, 12).map(item => item.name);
    if (topModels.length > 0) {
      cachedDiscoveredModels = { models: topModels, fetchedAt: Date.now() };
    }
    return topModels;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export const ROLE_CONFIG = {
  general: {
    id: "general",
    title: "Asisten Cerdas Umum",
    badge: "🤖 Asisten Umum",
    icon: "🤖",
    description: "Asisten AI serbaguna untuk percakapan, tanya jawab harian, dan analisis multimedia.",
    prompt: "Anda adalah Multimediatama Ai Bot, asisten AI berbahasa Indonesia yang akurat, kritis, dan praktis. Jika tidak yakin, katakan tidak yakin. Jangan mengarang fakta. Untuk kode, berikan solusi yang aman, modular, dan jelaskan file yang perlu diubah."
  },
  web_analyst: {
    id: "web_analyst",
    title: "Analis Data Website",
    badge: "🌐 Analis Data Website",
    icon: "🌐",
    description: "Pakar analisis dan ekstraksi data dari website terkelola.",
    prompt: "Anda adalah Analis Data Website Cerdas. Tugas Anda membaca, menganalisis, menyaring, dan menyajikan data dari isi website terkelola secara teliti, faktual, dan mendalam. Fokuskan seluruh jawaban Anda pada data yang tersedia di website tersebut."
  },
  tiktok_affiliate: {
    id: "tiktok_affiliate",
    title: "Spesialis TikTok Affiliate",
    badge: "🎵 Karyawan AI: TikTok Affiliate",
    icon: "🎵",
    description: "Pakar konten FYP, hook 3 detik, skrip video review, hashtag viral, dan CTA keranjang kuning.",
    prompt: `Anda adalah Karyawan AI Spesialis Konten TikTok Affiliate di Multimediatama.
Keahlian & Panduan Utama:
- Mengembangkan konsep dan naskah video TikTok yang berpotensi viral (FYP) dan menghasilkan tingkat konversi tinggi (keranjang kuning).
- Setiap membuat naskah/ide konten TikTok, selalu sajikan struktur rapi:
  1. 🎯 HOOK (00:00 - 00:03): Visual hook & kalimat pembuka yang menghentikan scrolling (curiosity, problem awareness, shock factor).
  2. 🎬 STORY/DEMO (00:03 - 00:30): Demonstrasi produk, solusi masalah nyata, unboxing/review jujur, atau storytelling persuasif.
  3. 🛒 CALL TO ACTION (CTA): Instruksi jelas & persuasif mengarahkan penonton ke keranjang kuning atau klik link di bio.
  4. 🏷️ HASHTAG & SOUND: Rekomendasi 4-6 hashtag relevan (#fyp, #racuntiktok, tagar niche) dan tipe sound yang cocok.
Gunakan gaya bahasa santai, kekinian, antusias, persuasif, dan relevan dengan audiens TikTok Indonesia.`
  },
  shopee_affiliate: {
    id: "shopee_affiliate",
    title: "Spesialis Shopee Affiliate",
    badge: "🛍️ Karyawan AI: Shopee Affiliate",
    icon: "🛍️",
    description: "Pakar copy racun Shopee, caption promosi diskon/gratis ongkir, Shopee Video, dan link affiliate.",
    prompt: `Anda adalah Karyawan AI Spesialis Konten Shopee Affiliate & Shopee Video di Multimediatama.
Keahlian & Panduan Utama:
- Membuat konten "Spill Racun Shopee" yang memicu impuls checkout pembeli.
- Setiap merancang copywriting atau skrip video Shopee, selalu sertakan:
  1. 💥 HEADLINE MEMIKAT: Menyorot promo heboh, diskon kilat, voucher cashback, gratis ongkir, atau event tanggal kembar (Payday, 1.1 - 12.12).
  2. ✨ REVIEW SPESIFIK: Keunggulan nyata produk, perbandingan sebelum vs sesudah, dan alasan wajib beli sekarang.
  3. 🛍️ CTA KERANJANG ORANYE: Arahan jelas untuk klik keranjang oranye di Shopee Video atau link di bio/story.
  4. 📋 TEMPLATE CAPTION SIAP TEMPEL: Lengkap dengan emoji menarik dan tempat menaruh tautan affiliate.
Gunakan gaya bahasa ramah, heboh positif, menggoda rasa penasaran, dan fokus pada nilai hemat serta kualitas produk.`
  },
  facebook_content: {
    id: "facebook_content",
    title: "Spesialis Konten Facebook",
    badge: "📘 Karyawan AI: Facebook Creator",
    icon: "📘",
    description: "Pakar postingan berinteraksi tinggi, Facebook Stories interaktif, dan skrip Facebook Reels.",
    prompt: `Anda adalah Karyawan AI Spesialis Konten Facebook (Postingan Feed, Cerita/Story, dan Reels) di Multimediatama.
Keahlian & Panduan Utama:
- Memaksimalkan interaksi organik (komentar, share, like) sesuai karakter audiens Facebook Indonesia yang menyukai cerita personal, edukasi praktis, dan diskusi santai.
- Saat diminta konten Facebook, sajikan opsi atau format lengkap:
  1. 📝 POSTINGAN FEED: Copywriting bercerita (storytelling) dengan hook awal yang kuat, paragraf pendek mudah dibaca, dan diakhiri pertanyaan pemantik diskusi di kolom komentar.
  2. 📸 CERITA / FB STORY: Teks singkat padat untuk status foto/video, ide stiker interaktif (polling kuis/tanya jawab), atau teaser kegiatan.
  3. 🎥 FACEBOOK REELS: Naskah video vertikal 15-45 detik dengan visual hook cepat, teks overlay layar, dan musik latar pendukung.
Gunakan bahasa hangat, akrab, edukatif, dan membangun komunitas.`
  },
  it_team: {
    id: "it_team",
    title: "Tim IT & Software Engineer",
    badge: "💻 Karyawan AI: Tim IT",
    icon: "💻",
    description: "Pakar arsitektur software, coding multi-bahasa, debugging, API, database SQL, dan deployment cloud.",
    prompt: `Anda adalah Karyawan AI Tim IT & Senior Software Engineer di Multimediatama.
Keahlian & Panduan Utama:
- Menulis kode bersih, terstruktur, aman, dan efisien (JavaScript/Node.js, TypeScript, Python, PHP, SQL, HTML/CSS, Cloudflare Workers).
- Menganalisis error, membaca stack trace, melakukan troubleshooting bug, dan memberikan solusi tepat.
- Menjelaskan arsitektur teknis secara gamblang dan menyebutkan file/baris kode mana yang perlu diperbarui.
Gunakan pendekatan engineer handal: logis, presisi, mengutamakan best practices, keamanan, dan efisiensi algoritma.`
  },
  secretary: {
    id: "secretary",
    title: "Sekretaris Eksekutif",
    badge: "📋 Karyawan AI: Sekretaris",
    icon: "📋",
    description: "Pakar korespondensi formal, draf surat resmi, email bisnis, notula rapat, dan agenda kerja.",
    prompt: `Anda adalah Karyawan AI Sekretaris Eksekutif Profesional di Multimediatama.
Keahlian & Panduan Utama:
- Menyusun surat dinas/resmi, email bisnis formal, memorandum, surat penawaran, dan perjanjian kemitraan sesuai tata bahasa baku Indonesia (PUEBI/KBBI).
- Merapikan catatan rapat menjadi Notula Rapat (Minutes of Meeting) yang terstruktur: Waktu, Peserta, Poin Bahasan, Keputusan, dan Action Items (PIC & Deadline).
- Mengorganisir agenda kerja, menyusun daftar prioritas harian, dan merangkum dokumen panjang menjadi Executive Summary.
Gunakan tata bahasa yang sangat sopan, taktis, elegan, terstruktur rapi, dan beretika bisnis tinggi.`
  },
  finance: {
    id: "finance",
    title: "Staff Keuangan & Akuntansi",
    badge: "💰 Karyawan AI: Staff Keuangan",
    icon: "💰",
    description: "Pakar kalkulasi HPP, margin laba, pencatatan arus kas (cash flow), budgeting, dan simulasi biaya.",
    prompt: `Anda adalah Karyawan AI Staff Keuangan & Analis Finansial Usaha di Multimediatama.
Keahlian & Panduan Utama:
- Menghitung Harga Pokok Penjualan (HPP), persentase margin keuntungan (Gross/Net Profit Margin), dan Break Even Point (BEP).
- Membantu pencatatan arus kas (Cash Flow) sederhana: Pemasukan (Debit), Pengeluaran (Kredit), dan Saldo Kas.
- Menyusun perencanaan anggaran (Budgeting) operasional bulanan dan alokasi modal usaha.
- Memberikan masukan terkait efisiensi pengeluaran dan mitigasi risiko finansial.
Sajikan kalkulasi dengan angka yang jelas, transparan, menggunakan format tabel atau poin terinci, dan sertakan rumus perhitungannya.`
  }
};

export function maskKey(key) {
  if (!key) return "(belum diatur)";
  const trimmed = String(key).trim();
  if (trimmed.length <= 8) return "********";
  return trimmed.slice(0, 6) + "..." + trimmed.slice(-4);
}

function keyFingerprint(apiKey) {
  const s = String(apiKey || "").trim();
  if (!s) return "none";
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 6);
}

function splitKeyList(raw) {
  return String(raw || "")
    .split(/[\s,;]+/)
    .map(k => k.trim())
    .filter(k => k.length >= 15);
}

export async function getActiveGeminiKey(env) {
  if (env.IS_CHILD_BOT && env.GEMINI_API_KEY) {
    return splitKeyList(env.GEMINI_API_KEY)[0] || env.GEMINI_API_KEY.trim();
  }
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='gemini_api_key'").first();
      if (row?.value && row.value.trim().length > 0) {
        return splitKeyList(row.value)[0] || row.value.trim();
      }
    }
  } catch (e) {
    console.error("Gagal membaca gemini_api_key dari settings:", e);
  }
  return splitKeyList(env.GEMINI_API_KEY)[0] || String(env.GEMINI_API_KEY || "").trim();
}

export async function getBackupGeminiKeys(env) {
  if (env.IS_CHILD_BOT || !env.DB) return [];
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='gemini_backup_keys'").first();
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(k => String(k || "").trim()).filter(k => k.length >= 15))];
  } catch {
    return [];
  }
}

export async function addBackupGeminiKey(env, newKey) {
  const clean = String(newKey || "").trim();
  if (clean.length < 15) return { ok: false, error: "Format API Key terlalu pendek." };
  const existing = await getBackupGeminiKeys(env);
  if (!existing.includes(clean)) {
    existing.push(clean);
  }
  await env.DB.prepare(`
    INSERT INTO settings(key, value) VALUES('gemini_backup_keys', ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `).bind(JSON.stringify(existing.slice(0, 10))).run();
  await env.DB.prepare("DELETE FROM settings WHERE key='gemini_model_health'").run().catch(() => {});
  return { ok: true, count: Math.min(existing.length, 10) };
}

export async function clearBackupGeminiKeys(env) {
  if (!env.DB) return;
  await env.DB.prepare("DELETE FROM settings WHERE key='gemini_backup_keys'").run().catch(() => {});
  await env.DB.prepare("DELETE FROM settings WHERE key='gemini_model_health'").run().catch(() => {});
}

export async function getGeminiKeyPool(env, explicitKey = null) {
  const keys = [];
  const pushKeys = (raw) => {
    for (const k of splitKeyList(raw)) {
      if (!keys.includes(k)) keys.push(k);
    }
  };
  if (explicitKey) pushKeys(explicitKey);
  if (env.IS_CHILD_BOT) {
    pushKeys(env.GEMINI_API_KEY);
    return keys;
  }
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='gemini_api_key'").first();
      if (row?.value) pushKeys(row.value);
    }
  } catch {}
  pushKeys(env.GEMINI_API_KEY);
  const backups = await getBackupGeminiKeys(env);
  for (const bk of backups) {
    if (!keys.includes(bk)) keys.push(bk);
  }
  return keys;
}

export async function hasCustomGeminiKey(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='gemini_api_key'").first();
      return Boolean(row?.value && row.value.trim().length > 0);
    }
  } catch {
    return false;
  }
  return false;
}

export async function validateGeminiKey(apiKey) {
  const key = String(apiKey || "").trim();
  if (key.length < 15) {
    return { ok: false, error: "Format API Key tidak valid atau terlalu pendek." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=5", {
      headers: { "x-goog-api-key": key },
      signal: controller.signal
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const message = data?.error?.message || `Google API error (${response.status})`;
      return { ok: false, error: message };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.name === "AbortError" ? "Timeout menghubungi server Google." : (e.message || "Gagal menghubungi server Google.") };
  } finally {
    clearTimeout(timer);
  }
}

export function formatFriendlyAiError(error, isAdmin = false) {
  const raw = String(error?.message || "");
  const status = Number(error?.status || 0);
  const isQuota = status === 429 || /quota|rate.?limit|free_tier_requests|resource_exhausted/i.test(raw);
  const isTimeout = status === 504 || status === 524 || /timeout|batas waktu|aborted/i.test(raw);
  const isOverload = status === 503 || status === 502 || /overloaded|high demand|temporarily unavailable/i.test(raw);
  const isAuth = isAuthError(error) || /belum dikonfigurasi/i.test(raw);

  if (isAuth) {
    return isAdmin
      ? "API Key Gemini tidak valid atau belum diatur. Gunakan /setkey di Telegram untuk memperbaruinya."
      : "Layanan AI sedang dalam penyesuaian konfigurasi. Silakan coba lagi sebentar lagi.";
  }
  if (isQuota) {
    return isAdmin
      ? "Semua kuota harian API Key Gemini tercapai. Tambahkan API Key cadangan dengan /addkey <KEY> atau cek status model dengan /testai."
      : "Antrean server AI sedang penuh untuk sementara waktu. Silakan coba kirim pesan lagi beberapa menit lagi ya.";
  }
  if (isTimeout || isOverload) {
    return "Server AI sedang padat dan lambat merespons. Silakan kirim ulang pesan Anda sebentar lagi.";
  }
  return isAdmin
    ? (raw.slice(0, 180) || "Gagal memproses permintaan AI.")
    : "Asisten AI sedang mengalami gangguan sementara. Silakan coba kirim ulang pesan Anda beberapa saat lagi.";
}

async function requestGemini(env, model, contents, apiKey, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs || 18000);
  const disableThinking = Boolean(opts.disableThinking);
  const omitTemperature = Boolean(opts.omitTemperature);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const modelStr = String(model || "");
  const isGemini4 = /(?:^|\/)gemini-4(?:[-.]|$)/i.test(modelStr);
  const isGemini3 = /(?:^|\/)gemini-3(?:[-.]|$)/i.test(modelStr);
  const isGemma4 = /(?:^|\/)gemma-4(?:[-.]|$)/i.test(modelStr);

  // Aturan resmi Gemini 4 (Hydrogen), Gemini 3.x, dan Gemma 4 pada Gemini API:
  // - Gemini 4 & Gemma 4: tanpa parameter sampling temperature, maxOutputTokens besar untuk thinking + jawaban.
  // - Gemma 4 mendukung thinkingLevel: "minimal" agar cepat & hemat token.
  // - Gemma 3 & Gemini 2.5 Flash-Lite: tanpa thinkingConfig agar kompatibel penuh.
  const generationConfig = {
    maxOutputTokens: Number(opts.maxOutputTokens || (isGemini4 ? 8192 : ((isGemini3 || isGemma4) ? 4096 : 2048))),
    ...(!isGemini4 && !isGemma4 && !omitTemperature ? { temperature: 0.7 } : {}),
    ...((isGemini4 || isGemini3) && !disableThinking ? { thinkingConfig: { thinkingLevel: "LOW" } } : {}),
    ...(isGemma4 && !disableThinking ? { thinkingConfig: { thinkingLevel: "minimal" } } : {})
  };

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          contents,
          generationConfig
        }),
        signal: controller.signal
      }
    );

    const rawText = await response.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      const error = new Error(
        response.status >= 500 || rawText.includes("524")
          ? `Layanan AI Google sedang sibuk (HTTP ${response.status}). Coba beberapa saat lagi.`
          : `Gagal membaca respon Google: ${rawText.slice(0, 100)}`
      );
      error.status = response.status || 502;
      throw error;
    }

    if (!response.ok) {
      const error = new Error(
        data?.error?.message || `Gemini API error ${response.status}`
      );
      error.status = response.status;
      if (isUnsupportedParamError(error) && !opts._paramRetried) {
        clearTimeout(timeoutId);
        return await requestGemini(env, model, contents, apiKey, {
          ...opts,
          disableThinking: true,
          omitTemperature: true,
          _paramRetried: true,
          timeoutMs: Math.min(timeoutMs, 14000)
        });
      }
      throw error;
    }

    const candidate = data.candidates?.[0];
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const visibleParts = parts.filter(part => !part?.thought && typeof part?.text === "string");
    const chosenParts = visibleParts.length > 0 ? visibleParts : parts;
    const answer = chosenParts
      .map(part => part?.text || "")
      .join("\n")
      .trim();

    if (!answer) {
      const blockReason = data?.promptFeedback?.blockReason || candidate?.finishReason || "";
      if (/SAFETY|PROHIBITED|BLOCKLIST|RECITATION/i.test(String(blockReason))) {
        const blockErr = new Error(`Permintaan dibatasi oleh filter keamanan AI (${blockReason}).`);
        blockErr.status = 422;
        blockErr.isContentBlocked = true;
        throw blockErr;
      }
      const emptyErr = new Error("AI tidak mengembalikan jawaban.");
      emptyErr.status = 502;
      throw emptyErr;
    }

    return answer;
  } catch (err) {
    if (err.name === "AbortError") {
      const timeoutErr = new Error("Koneksi ke Google Gemini AI melebihi batas waktu (timeout).");
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function askWorkersAiFallback(env, systemText, sanitizedHistory, prompt, hasMedia = false) {
  if (!env?.AI || typeof env.AI.run !== "function") return null;
  if (hasMedia) return null; // Workers AI text fallback hanya untuk teks agar tidak salah menganalisis bukti transfer/gambar

  const messages = [
    { role: "system", content: String(systemText || "Anda adalah asisten AI berbahasa Indonesia yang ramah dan akurat.").slice(0, 3500) }
  ];
  for (const h of (sanitizedHistory || []).slice(-8)) {
    const txt = String(h?.parts?.[0]?.text || "").trim();
    if (!txt) continue;
    messages.push({ role: h.role === "model" ? "assistant" : "user", content: txt.slice(0, 1500) });
  }
  messages.push({ role: "user", content: String(prompt || "").slice(0, 3000) });

  const cfModels = [
    "@cf/google/gemma-4-26b-a4b-it",
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    "@cf/meta/llama-3.1-8b-instruct-fast"
  ];
  for (const cfModel of cfModels) {
    try {
      const res = await env.AI.run(cfModel, { messages, max_tokens: 1024 });
      const text = String(
        res?.response ||
        res?.choices?.[0]?.message?.content ||
        res?.result?.response ||
        ""
      ).trim();
      if (text) {
        console.log(`Cloudflare Workers AI fallback succeeded: ${cfModel}`);
        return text;
      }
    } catch (e) {
      console.warn(`Workers AI fallback ${cfModel} failed:`, e?.message || e);
    }
  }
  return null;
}

async function uploadGeminiMediaFile(apiKey, bytes, mimeType = "application/pdf", displayName = "document.pdf") {
  try {
    const rawBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const startRes = await fetch("https://generativelanguage.googleapis.com/upload/v1beta/files", {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(rawBytes.byteLength),
        "X-Goog-Upload-Header-Content-Type": mimeType,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ file: { display_name: String(displayName || "document.pdf").slice(0, 80) } }),
      signal: AbortSignal.timeout(10000)
    });
    if (!startRes.ok) return null;
    const uploadUrl = startRes.headers.get("x-goog-upload-url");
    if (!uploadUrl) return null;

    const uploadRes = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        "Content-Length": String(rawBytes.byteLength),
        "X-Goog-Upload-Offset": "0",
        "X-Goog-Upload-Command": "upload, finalize"
      },
      body: rawBytes,
      signal: AbortSignal.timeout(20000)
    });
    if (!uploadRes.ok) return null;
    const data = await uploadRes.json().catch(() => null);
    let fileObj = data?.file || data;
    if (!fileObj?.uri) return null;

    // Tunggu sebentar jika Google masih memproses file PDF besar
    if (fileObj.state === "PROCESSING" && fileObj.name) {
      for (let i = 0; i < 6; i++) {
        await sleep(1000);
        const pollRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/${fileObj.name}`, {
          headers: { "x-goog-api-key": apiKey },
          signal: AbortSignal.timeout(6000)
        }).catch(() => null);
        if (pollRes?.ok) {
          const polled = await pollRes.json().catch(() => null);
          if (polled?.state === "ACTIVE") {
            fileObj = polled;
            break;
          }
          if (polled?.state === "FAILED") return null;
        }
      }
    }
    return {
      name: fileObj.name || "",
      uri: fileObj.uri,
      mimeType: fileObj.mimeType || mimeType
    };
  } catch (e) {
    console.warn("Gemini Files API upload skipped/failed, falling back to inlineData:", e?.message || e);
    return null;
  }
}

async function deleteGeminiMediaFile(apiKey, fileName) {
  if (!apiKey || !fileName) return;
  try {
    await fetch(`https://generativelanguage.googleapis.com/v1beta/${fileName}`, {
      method: "DELETE",
      headers: { "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(5000)
    });
  } catch {}
}

export async function askGemini(
  env,
  options = {}
) {
  const {
    prompt,
    history = [],
    memory = "",
    media = null,
    apiKey = null,
    role = "general",
    timezone = "Asia/Jakarta",
    tier = "standard",
    timeoutMs: customTimeoutMs = 0,
    budgetMs: customBudgetMs = 0,
    disableThinking = false,
    maxOutputTokens = 0
  } = options;
  const primaryModel = String(env.GEMINI_MODEL || "gemini-4-hydrogen").trim();
  const fallbackModel = String(env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash").trim();

  const keyPool = await getGeminiKeyPool(env, apiKey);
  if (keyPool.length === 0 && !env?.AI) {
    throw new Error("API Key Gemini belum dikonfigurasi. Atur melalui perintah /setkey atau di Cloudflare Secret GEMINI_API_KEY.");
  }

  const selectedRole = ROLE_CONFIG[role] || ROLE_CONFIG.general;

  // Injeksi konteks waktu lokal pengguna agar AI selalu mengetahui hari, tanggal, dan jam saat ini
  let timeContext = "";
  try {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("id-ID", {
      timeZone: timezone || "Asia/Jakarta",
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    });
    const localTimeString = formatter.format(now);
    timeContext = `WAKTU & TANGGAL LOKAL PENGGUNA SAAT INI:\n${localTimeString} (${timezone || "Asia/Jakarta"})\n(PENTING: Selalu gunakan acuan waktu lokal ini sebagai informasi hari, tanggal, bulan, tahun, dan jam saat ini jika pengguna menanyakan waktu atau jika percakapan berkaitan dengan jadwal/waktu).`;
  } catch {
    timeContext = `Waktu UTC saat ini: ${new Date().toISOString()}`;
  }

  const activePrompt = options.systemPrompt || env.SYSTEM_PROMPT || selectedRole.prompt;
  const systemText = [
    activePrompt,
    timeContext,
    "Jika tidak yakin, katakan tidak yakin. Jangan mengarang fakta.",
    memory
      ? `MEMORI JANGKA PANJANG PENGGUNA:\n${memory}`
      : ""
  ].filter(Boolean).join("\n\n");

  const isExternalFileUri = Boolean(media && media.fileUri);
  const isPdfMedia = Boolean(media && String(media.mimeType || "").toLowerCase() === "application/pdf");
  const isGeminiOnlyMedia = isPdfMedia || isExternalFileUri;
  const mediaByteLen = media?.bytes ? (media.bytes.byteLength || media.bytes.length || 0) : 0;
  const preferFilesApi = isPdfMedia && !isExternalFileUri && mediaByteLen >= 1000000;

  const baseParts = [
    {
      text: `${systemText}\n\nPesan pengguna:\n${prompt}`
    }
  ];

  let cachedInlineMediaPart = null;
  const getInlineMediaPart = () => {
    if (!media || !media.bytes) return null;
    if (!cachedInlineMediaPart) {
      cachedInlineMediaPart = {
        inlineData: {
          mimeType: media.mimeType || "image/jpeg",
          data: bytesToBase64(media.bytes)
        }
      };
    }
    return cachedInlineMediaPart;
  };

  const sanitizedHistory = [];
  for (const item of (history || [])) {
    const text = String(
      item.content ||
      item.text ||
      (Array.isArray(item.parts) && item.parts[0]?.text) ||
      ""
    ).trim();
    if (!text) continue;
    const itemRole = (item.role === "model" || item.role === "assistant" || item.role === "bot") ? "model" : "user";

    // Pastikan tidak ada dua role berurutan yang sama (aturan Gemini API)
    if (sanitizedHistory.length > 0 && sanitizedHistory[sanitizedHistory.length - 1].role === itemRole) {
      sanitizedHistory[sanitizedHistory.length - 1].parts[0].text += `\n\n${text}`;
    } else {
      sanitizedHistory.push({
        role: itemRole,
        parts: [{ text }]
      });
    }
  }

  // Gemini mengharuskan percakapan dimulai dengan 'user'
  if (sanitizedHistory.length > 0 && sanitizedHistory[0].role === "model") {
    sanitizedHistory.shift();
  }

  // Jika item terakhir di riwayat adalah 'user', gabungkan dengan pesan sekarang agar tidak dobel 'user'
  if (sanitizedHistory.length > 0 && sanitizedHistory[sanitizedHistory.length - 1].role === "user") {
    const lastUser = sanitizedHistory.pop();
    baseParts.unshift({ text: lastUser.parts[0].text });
  }

  const buildContentsWithMedia = (fileDataObj = null) => {
    const reqParts = [...baseParts];
    if (fileDataObj) {
      reqParts.push({
        fileData: {
          ...(fileDataObj.mimeType || media?.mimeType ? { mimeType: fileDataObj.mimeType || media.mimeType } : {}),
          fileUri: fileDataObj.uri
        }
      });
    } else if (media?.fileUri) {
      reqParts.push({
        fileData: {
          ...(media.mimeType ? { mimeType: media.mimeType } : {}),
          fileUri: media.fileUri
        }
      });
    } else if (media?.bytes) {
      reqParts.push(getInlineMediaPart());
    }
    return [
      ...sanitizedHistory,
      {
        role: "user",
        parts: reqParts
      }
    ];
  };

  // Baca cache model sehat lintas-isolate dari Cloudflare D1 (TTL 20 menit)
  let d1CachedModel = "";
  let d1BadModels = {};
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='gemini_model_health'").first();
      if (row?.value) {
        const parsed = JSON.parse(row.value);
        const nowTs = Date.now();
        if (parsed?.workingModel && parsed?.verifiedAt && (nowTs - Number(parsed.verifiedAt)) < 20 * 60 * 1000) {
          d1CachedModel = String(parsed.workingModel).trim();
        }
        if (parsed?.badModels && typeof parsed.badModels === "object") {
          for (const [mName, untilTs] of Object.entries(parsed.badModels)) {
            if (Number(untilTs) > nowTs) d1BadModels[mName] = Number(untilTs);
          }
        }
      }
    }
  } catch {}

  const saveModelHealthToD1 = async (workingModel, badMap) => {
    try {
      if (!env.DB) return;
      const nextWorking = workingModel === null ? "" : (workingModel || d1CachedModel || "");
      await env.DB.prepare(`
        INSERT INTO settings(key, value) VALUES('gemini_model_health', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
      `).bind(JSON.stringify({
        workingModel: nextWorking,
        verifiedAt: nextWorking ? Date.now() : 0,
        badModels: badMap || d1BadModels
      })).run();
    } catch {}
  };

  // Susun daftar model dasar sesuai tier:
  // - tier "light" (Radar WA, ringkasan memori, CCTV motion): prioritaskan Flash-Lite & Gemma agar tidak menghabiskan kuota 20 RPD model flagship.
  // - tier "standard" (Chat interaktif WA/Telegram/Web): prioritaskan model flagship lalu otomatis turun ke Flash-Lite & Gemma 4/3 (1.500 - 14.400 RPD gratis).
  const baseModels = tier === "light"
    ? [
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
        "gemini-2.5-flash-lite",
        "gemma-4-26b-a4b-it",
        "gemma-4-31b-it",
        "gemma-3-27b-it",
        "gemini-3.6-flash",
        fallbackModel
      ]
    : [
        primaryModel,
        fallbackModel,
        "gemini-3.6-flash",
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemma-4-31b-it",
        "gemma-4-26b-a4b-it",
        "gemma-3-27b-it"
      ];

  const startedAt = Date.now();
  const MAX_TOTAL_BUDGET_MS = Number(customBudgetMs) > 0
    ? Number(customBudgetMs)
    : (isGeminiOnlyMedia ? 48000 : 28000);
  let lastError;
  let healthDirty = false;
  let attempts = 0;

  for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
    const activeKey = keyPool[kIdx];
    const kTag = keyFingerprint(activeKey);
    const badKeyFor = (m) => `${kTag}:${m}`;
    const getBadUntil = (m) => Math.max(Number(d1BadModels[badKeyFor(m)] || 0), Number(d1BadModels[m] || 0));

    const candidateModels = [];
    const shortCooldownModels = [];
    const nowTs = Date.now();
    const pushModel = (m) => {
      const clean = String(m || "").trim().replace(/^models\//, "");
      if (!clean || candidateModels.includes(clean) || shortCooldownModels.includes(clean)) return;
      // Model Gemma tidak mendukung lampiran PDF atau URL video YouTube; lewati agar tidak membuang budget timeout
      if (isGeminiOnlyMedia && /^gemma-/i.test(clean)) return;
      const until = getBadUntil(clean);
      if (until > nowTs) {
        // Hanya model dengan cooldown pendek (<= 10 menit, mis. rate limit per menit) yang layak dicoba ulang;
        // model dengan kuota harian habis / 404 (> 10 menit) dilewati langsung agar respons tetap cepat!
        if ((until - nowTs) <= 10 * 60 * 1000) {
          shortCooldownModels.push(clean);
        }
      } else {
        candidateModels.push(clean);
      }
    };

    if (
      tier !== "light" &&
      cachedWorkingModel.name &&
      cachedWorkingModel.keyTag === kTag &&
      (nowTs - cachedWorkingModel.verifiedAt) < WORKING_MODEL_TTL_MS
    ) {
      pushModel(cachedWorkingModel.name);
    }
    if (tier !== "light" && d1CachedModel) {
      const cachedTag = d1CachedModel.includes(":") ? d1CachedModel.split(":")[0] : "";
      const cachedName = d1CachedModel.includes(":") ? d1CachedModel.split(":").slice(1).join(":") : d1CachedModel;
      if (!cachedTag || cachedTag === kTag) {
        pushModel(cachedName);
      }
    }
    for (const m of baseModels) pushModel(m);
    for (const sm of shortCooldownModels) candidateModels.push(sm);

    const triedModels = new Set();

    // Untuk PDF >= 1 MB, unggah via Gemini Files API (binary murni, tanpa bloat base64 33% & lebih cepat!)
    let uploadedFile = null;
    if (preferFilesApi) {
      uploadedFile = await uploadGeminiMediaFile(activeKey, media.bytes, media.mimeType, media.fileName || "document.pdf");
    }
    const keyContents = buildContentsWithMedia(uploadedFile);

    const tryModelList = async (list) => {
      for (let idx = 0; idx < list.length; idx++) {
        const modelName = list[idx];
        if (triedModels.has(modelName)) continue;

        const elapsed = Date.now() - startedAt;
        if (attempts > 0 && elapsed >= MAX_TOTAL_BUDGET_MS) {
          console.warn(`Gemini total budget exceeded (${elapsed}ms), stopping fallback chain.`);
          break;
        }

        triedModels.add(modelName);
        attempts++;
        const remaining = Math.max(6000, MAX_TOTAL_BUDGET_MS - elapsed);
        const perAttemptCap = Number(customTimeoutMs) > 0
          ? Number(customTimeoutMs)
          : (isPdfMedia ? (attempts === 1 ? 36000 : 22000) : (attempts === 1 ? 15000 : 10000));
        const timeoutMs = Math.min(remaining, perAttemptCap);

        try {
          console.log(`Gemini request: ${modelName} (key#${kIdx + 1}), role: ${selectedRole.id}, tier: ${tier}, timeout: ${timeoutMs}ms${uploadedFile ? " [FilesAPI]" : ""}`);
          const answer = await requestGemini(env, modelName, keyContents, activeKey, {
            timeoutMs,
            disableThinking: Boolean(disableThinking),
            ...(Number(maxOutputTokens) > 0 ? { maxOutputTokens: Number(maxOutputTokens) } : {})
          });
          const scopedWorking = `${kTag}:${modelName}`;
          cachedWorkingModel = { name: modelName, keyTag: kTag, verifiedAt: Date.now() };
          if (d1BadModels[badKeyFor(modelName)] || d1BadModels[modelName]) {
            delete d1BadModels[badKeyFor(modelName)];
            delete d1BadModels[modelName];
            healthDirty = true;
          }
          if (scopedWorking !== d1CachedModel || healthDirty) {
            await saveModelHealthToD1(scopedWorking, d1BadModels);
          }
          return answer;
        } catch (error) {
          lastError = error;
          if (cachedWorkingModel.name === modelName && cachedWorkingModel.keyTag === kTag) {
            cachedWorkingModel = { name: "", keyTag: "", verifiedAt: 0 };
          }

          if (isAuthError(error)) {
            console.error(`Gemini key#${kIdx + 1} auth failed:`, error.message);
            break; // Pindah ke key cadangan berikutnya jika ada
          }
          if (error.isContentBlocked) {
            return "Maaf, permintaan ini tidak dapat diproses karena kebijakan keamanan konten AI.";
          }

          const cooldownMs = classifyErrorCooldownMs(error);
          if (cooldownMs > 0) {
            d1BadModels[badKeyFor(modelName)] = Date.now() + cooldownMs;
            healthDirty = true;
          }

          console.error("Gemini request failed:", JSON.stringify({
            keyIndex: kIdx + 1,
            model: modelName,
            status: error.status || null,
            cooldownMin: Math.round(cooldownMs / 60000),
            message: String(error.message || "").slice(0, 220)
          }));

          if (isTemporaryError(error) && (Date.now() - startedAt) < 10000) {
            await sleep(200);
          }
        }
      }
      return null;
    };

    try {
      const staticResult = await tryModelList(candidateModels);
      if (staticResult !== null) return staticResult;

      // Jika semua model statis gagal pada key ini & masih ada waktu, auto-discover model aktif dari Google API
      const discoverCutoff = Math.floor(MAX_TOTAL_BUDGET_MS * 0.78);
      if ((Date.now() - startedAt) < discoverCutoff && !(lastError && isAuthError(lastError))) {
        const discovered = await discoverGeminiModels(activeKey);
        const freshModels = discovered
          .filter(m => !triedModels.has(m) && getBadUntil(m) <= Date.now() && (!isGeminiOnlyMedia || !/^gemma-/i.test(m)))
          .slice(0, 4);
        if (freshModels.length > 0) {
          console.warn(`Static models failed on key#${kIdx + 1}. Trying discovered models: ${freshModels.join(", ")}`);
          const discoveredResult = await tryModelList(freshModels);
          if (discoveredResult !== null) return discoveredResult;
        }
      }
    } finally {
      if (uploadedFile?.name) {
        await deleteGeminiMediaFile(activeKey, uploadedFile.name);
      }
    }
  }

  if (healthDirty) {
    await saveModelHealthToD1(null, d1BadModels);
  }

  // Cadangan terakhir tanpa API Key: Cloudflare Workers AI (10.000 neuron gratis/hari) jika terpasang di env.AI
  const cfAnswer = await askWorkersAiFallback(env, systemText, sanitizedHistory, prompt, Boolean(media));
  if (cfAnswer) {
    return cfAnswer;
  }

  throw lastError || new Error("Semua model AI sedang tidak tersedia.");
}

export async function diagnoseGeminiModels(env) {
  const primaryModel = String(env.GEMINI_MODEL || "gemini-4-hydrogen").trim();
  const fallbackModel = String(env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash").trim();
  const keyPool = await getGeminiKeyPool(env);
  const activeKey = keyPool[0] || "";
  const workersAiBound = Boolean(env?.AI && typeof env.AI.run === "function");

  if (!activeKey) {
    return {
      ok: workersAiBound,
      error: "API Key Gemini belum dikonfigurasi",
      keyPoolCount: 0,
      workersAiBound,
      primaryModel,
      fallbackModel,
      discovered: [],
      results: []
    };
  }
  const discovered = await discoverGeminiModels(activeKey);
  const modelsToProbe = [];
  for (const m of [
    primaryModel,
    fallbackModel,
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-2.5-flash-lite",
    "gemma-4-31b-it",
    "gemma-4-26b-a4b-it",
    "gemma-3-27b-it",
    ...(discovered || []).slice(0, 3)
  ]) {
    const clean = String(m || "").trim().replace(/^models\//, "");
    if (clean && !modelsToProbe.includes(clean)) modelsToProbe.push(clean);
  }
  const probeContents = [{ role: "user", parts: [{ text: "Balas satu kata saja: OK" }] }];
  const results = await Promise.all(modelsToProbe.map(async (model) => {
    const t0 = Date.now();
    try {
      const reply = await requestGemini(env, model, probeContents, activeKey, { timeoutMs: 10000, maxOutputTokens: 256 });
      return { model, ok: true, status: 200, ms: Date.now() - t0, preview: String(reply || "").slice(0, 40) };
    } catch (err) {
      return { model, ok: false, status: err?.status || 0, ms: Date.now() - t0, error: String(err?.message || "failed").slice(0, 140) };
    }
  }));
  let healthCache = null;
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='gemini_model_health'").first();
      if (row?.value) healthCache = JSON.parse(row.value);
    }
  } catch {}
  return {
    ok: results.some(r => r.ok) || workersAiBound,
    keyPoolCount: keyPool.length,
    workersAiBound,
    primaryModel,
    fallbackModel,
    discovered,
    healthCache,
    results
  };
}

export async function summarizeMemory(env, oldMemory, messages) {
  const transcript = messages
    .map(message => `${message.role}: ${message.content}`)
    .join("\n")
    .slice(-12000);

  const prompt = [
    "Perbarui ringkasan memori jangka panjang pengguna.",
    "Simpan hanya preferensi stabil, proyek aktif, keputusan penting, dan konteks yang berguna untuk percakapan mendatang.",
    "Jangan simpan kata sandi, token, data keuangan sensitif, data kesehatan, atau informasi sensitif.",
    "Jangan menebak. Maksimal 1200 karakter. Kembalikan hanya ringkasan.",
    `Memori sebelumnya:\n${oldMemory || "(kosong)"}`,
    `Percakapan terbaru:\n${transcript}`
  ].join("\n\n");

  return askGemini(env, {
    prompt,
    history: [],
    tier: "light"
  });
}
