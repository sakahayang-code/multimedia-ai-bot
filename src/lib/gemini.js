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

// Cache ringan di memori Worker (per isolate) agar model yang terbukti sehat diprioritaskan
// dan model live dari Google API ditemukan otomatis jika model statis berubah/deprecated.
let cachedWorkingModel = { name: "", verifiedAt: 0 };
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
      if (!name || !name.startsWith("gemini-")) continue;
      if (/(embedding|imagen|veo|tts|audio|live|robotics|computer-use|aqa|bison|gecko|learnlm|image-generation|gemini-2\.0)/i.test(name)) {
        continue;
      }

      let score = 0;
      if (name.includes("hydrogen")) score += 75;
      else if (name.includes("flash-lite")) score += 45;
      else if (name.includes("flash")) score += 55;
      else if (/(carbon|argon|neon)/i.test(name)) score += 15;
      else if (name.includes("pro")) score += 20;

      const verMatch = name.match(/gemini-(\d+)(?:\.(\d+))?/i);
      if (verMatch) {
        score += Number(verMatch[1]) * 10 + Number(verMatch[2] || 0);
      }
      if (/(preview|exp|experimental|001|002)/i.test(name)) score -= 8;
      if (name.endsWith("-latest")) score += 5;

      scored.push({ name, score });
    }

    scored.sort((a, b) => b.score - a.score);
    const topModels = scored.slice(0, 5).map(item => item.name);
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

export async function getActiveGeminiKey(env) {
  if (env.IS_CHILD_BOT && env.GEMINI_API_KEY) {
    return env.GEMINI_API_KEY.trim();
  }
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='gemini_api_key'").first();
      if (row?.value && row.value.trim().length > 0) {
        return row.value.trim();
      }
    }
  } catch (e) {
    console.error("Gagal membaca gemini_api_key dari settings:", e);
  }
  return env.GEMINI_API_KEY || "";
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

async function requestGemini(env, model, contents, apiKey, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs || 18000);
  const disableThinking = Boolean(opts.disableThinking);
  const omitTemperature = Boolean(opts.omitTemperature);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const modelStr = String(model || "");
  const isGemini4 = /(?:^|\/)gemini-4(?:[-.]|$)/i.test(modelStr);
  const isGemini3 = /(?:^|\/)gemini-3(?:[-.]|$)/i.test(modelStr);

  // Aturan resmi Gemini 4 (Hydrogen): hapus parameter sampling (temperature/top_p/top_k),
  // gunakan thinkingLevel: "LOW" agar chat cepat, dan sediakan maxOutputTokens besar karena
  // token thinking & jawaban akhir berbagi batas output yang sama.
  const generationConfig = {
    maxOutputTokens: Number(opts.maxOutputTokens || (isGemini4 ? 8192 : (isGemini3 ? 4096 : 2048))),
    ...(!isGemini4 && !omitTemperature ? { temperature: 0.7 } : {}),
    ...((isGemini4 || isGemini3) && !disableThinking ? { thinkingConfig: { thinkingLevel: "LOW" } } : {})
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

export async function askGemini(
  env,
  options = {}
) {
  const { prompt, history = [], memory = "", media = null, apiKey = null, role = "general", timezone = "Asia/Jakarta", systemPrompt = null } = options;
  const primaryModel = String(env.GEMINI_MODEL || "gemini-4-hydrogen").trim();
  const fallbackModel = String(env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash").trim();

  const activeKey = apiKey || (await getActiveGeminiKey(env));
  if (!activeKey) {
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
  } catch (e) {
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

  const parts = [
    {
      text: `${systemText}\n\nPesan pengguna:\n${prompt}`
    }
  ];

  if (media) {
    parts.push({
      inlineData: {
        mimeType: media.mimeType || "image/jpeg",
        data: bytesToBase64(media.bytes)
      }
    });
  }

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
    parts.unshift({ text: lastUser.parts[0].text });
  }

  const contents = [
    ...sanitizedHistory,
    {
      role: "user",
      parts
    }
  ];

  // Baca cache model sehat lintas-isolate dari Cloudflare D1 (TTL 20 menit) agar tidak selalu mengulang timeout di model lambat/eror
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

  // Susun rantai model resilien: prioritaskan model sehat ter-cache (RAM/D1), lalu primary, fallback, & model stabil Google
  const candidateModels = [];
  const deferredBadModels = [];
  const pushModel = (m) => {
    const clean = String(m || "").trim().replace(/^models\//, "");
    if (!clean || candidateModels.includes(clean) || deferredBadModels.includes(clean)) return;
    if (d1BadModels[clean] && d1BadModels[clean] > Date.now()) {
      deferredBadModels.push(clean);
    } else {
      candidateModels.push(clean);
    }
  };
  if (
    cachedWorkingModel.name &&
    (Date.now() - cachedWorkingModel.verifiedAt) < WORKING_MODEL_TTL_MS &&
    !d1BadModels[cachedWorkingModel.name]
  ) {
    pushModel(cachedWorkingModel.name);
  }
  if (d1CachedModel) {
    pushModel(d1CachedModel);
  }
  pushModel(primaryModel);
  pushModel(fallbackModel);
  pushModel("gemini-3.8-flash");
  pushModel("gemini-3.5-flash-lite");
  pushModel("gemini-3.5-flash");
  pushModel("gemini-3.6-flash");
  pushModel("gemini-3.7-flash");
  // Model yang sedang cooldown tetap ditaruh di paling belakang sebagai cadangan terakhir
  for (const bm of deferredBadModels) candidateModels.push(bm);

  const startedAt = Date.now();
  const MAX_TOTAL_BUDGET_MS = 28000;
  const triedModels = new Set();
  let lastError;
  let healthDirty = false;

  const tryModelList = async (list) => {
    for (let idx = 0; idx < list.length; idx++) {
      const modelName = list[idx];
      if (triedModels.has(modelName)) continue;

      const elapsed = Date.now() - startedAt;
      if (triedModels.size > 0 && elapsed >= MAX_TOTAL_BUDGET_MS) {
        console.warn(`Gemini total budget exceeded (${elapsed}ms), stopping fallback chain.`);
        break;
      }

      triedModels.add(modelName);
      const remaining = Math.max(7000, MAX_TOTAL_BUDGET_MS - elapsed);
      const timeoutMs = Math.min(remaining, triedModels.size === 1 ? 16000 : 10000);

      try {
        console.log(`Gemini request: ${modelName}, role: ${selectedRole.id}, timeout: ${timeoutMs}ms`);
        const answer = await requestGemini(env, modelName, contents, activeKey, { timeoutMs });
        cachedWorkingModel = { name: modelName, verifiedAt: Date.now() };
        if (d1BadModels[modelName]) {
          delete d1BadModels[modelName];
          healthDirty = true;
        }
        if (modelName !== d1CachedModel || healthDirty) {
          await saveModelHealthToD1(modelName, d1BadModels);
        }
        return answer;
      } catch (error) {
        lastError = error;
        if (cachedWorkingModel.name === modelName) {
          cachedWorkingModel = { name: "", verifiedAt: 0 };
        }

        // Tandai model yang 404 (tidak ada/deprecated) selama 60 menit, atau timeout/429/503 selama 5 menit
        const st = Number(error.status || 0);
        if (st === 404 || /not found|not supported/i.test(error.message || "")) {
          d1BadModels[modelName] = Date.now() + 60 * 60 * 1000;
          healthDirty = true;
        } else if (st === 429 || st === 503 || st === 504 || isTemporaryError(error)) {
          d1BadModels[modelName] = Date.now() + 5 * 60 * 1000;
          healthDirty = true;
        }

        console.error("Gemini request failed:", JSON.stringify({
          model: modelName,
          status: error.status || null,
          message: error.message
        }));

        if (isAuthError(error)) {
          throw error;
        }
        if (error.isContentBlocked) {
          return "Maaf, permintaan ini tidak dapat diproses karena kebijakan keamanan konten AI.";
        }

        if (isTemporaryError(error) && (Date.now() - startedAt) < 10000) {
          await sleep(250);
        }
      }
    }
    return null;
  };

  const staticResult = await tryModelList(candidateModels);
  if (staticResult !== null) return staticResult;

  // Jika semua model statis gagal (mis. 404 karena deprecate) & masih ada waktu, auto-discover model aktif dari Google API
  if ((Date.now() - startedAt) < 22000) {
    const discovered = await discoverGeminiModels(activeKey);
    const freshModels = discovered.filter(m => !triedModels.has(m)).slice(0, 2);
    if (freshModels.length > 0) {
      console.warn(`Static Gemini models failed. Trying discovered models: ${freshModels.join(", ")}`);
      const discoveredResult = await tryModelList(freshModels);
      if (discoveredResult !== null) return discoveredResult;
    }
  }

  if (healthDirty) {
    await saveModelHealthToD1(null, d1BadModels);
  }
  throw lastError || new Error("Semua model AI sedang tidak tersedia.");
}

export async function diagnoseGeminiModels(env) {
  const primaryModel = String(env.GEMINI_MODEL || "gemini-4-hydrogen").trim();
  const fallbackModel = String(env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash").trim();
  const activeKey = await getActiveGeminiKey(env);
  if (!activeKey) {
    return { ok: false, error: "API Key Gemini belum dikonfigurasi", primaryModel, fallbackModel, discovered: [], results: [] };
  }
  const discovered = await discoverGeminiModels(activeKey);
  const modelsToProbe = [];
  for (const m of [primaryModel, fallbackModel, "gemini-3.5-flash-lite", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", ...(discovered || []).slice(0, 3)]) {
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
  return { ok: results.some(r => r.ok), primaryModel, fallbackModel, discovered, healthCache, results };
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
    history: []
  });
}
