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

function isTemporaryError(error) {
  return (
    [429, 500, 502, 503, 504, 524].includes(error.status) ||
    /high demand|overloaded|temporarily unavailable|rate limit|timeout|batas waktu|524/i.test(
      error.message || ""
    )
  );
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
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`;
    const response = await fetch(url);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const message = data?.error?.message || `Google API error (${response.status})`;
      return { ok: false, error: message };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message || "Gagal menghubungi server Google." };
  }
}

async function requestGemini(env, model, contents, apiKey) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 35000);

  const isGemini3or4 = String(model).includes("3.") || String(model).includes("4.");
  const generationConfig = {
    temperature: 0.7,
    maxOutputTokens: 1800,
    ...(isGemini3or4 ? { thinkingConfig: { thinkingLevel: "low" } } : {})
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
      throw error;
    }

    const answer = (data.candidates?.[0]?.content?.parts || [])
      .map(part => part.text || "")
      .join("\n")
      .trim();

    if (!answer) {
      throw new Error("AI tidak mengembalikan jawaban.");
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
  const primaryModel = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const fallbackModel =
    env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash";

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
    const role = (item.role === "model" || item.role === "assistant" || item.role === "bot") ? "model" : "user";

    // Pastikan tidak ada dua role berurutan yang sama (aturan Gemini API)
    if (sanitizedHistory.length > 0 && sanitizedHistory[sanitizedHistory.length - 1].role === role) {
      sanitizedHistory[sanitizedHistory.length - 1].parts[0].text += `\n\n${text}`;
    } else {
      sanitizedHistory.push({
        role,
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

  const models = [
    { name: primaryModel, attempts: 2 },
    ...(fallbackModel !== primaryModel
      ? [{ name: fallbackModel, attempts: 1 }]
      : [])
  ];

  let lastError;

  for (let modelIndex = 0; modelIndex < models.length; modelIndex++) {
    const model = models[modelIndex];

    for (let attempt = 1; attempt <= model.attempts; attempt++) {
      try {
        console.log(
          `Gemini request: ${model.name}, role: ${selectedRole.id}, attempt ${attempt}`
        );

        return await requestGemini(env, model.name, contents, activeKey);

      } catch (error) {
        lastError = error;

        console.error("Gemini request failed:", JSON.stringify({
          model: model.name,
          attempt,
          status: error.status || null,
          message: error.message
        }));

        if (!isTemporaryError(error)) {
          throw error;
        }

        if (attempt < model.attempts) {
          await sleep(500 * Math.pow(2, attempt - 1));
        }
      }
    }

    if (modelIndex < models.length - 1) {
      console.warn(
        `Primary model unavailable. Switching to ${fallbackModel}`
      );
    }
  }

  throw lastError || new Error("Semua model AI sedang tidak tersedia.");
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

export function base64ToUint8Array(base64) {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

export function parseImagePromptAndOptions(rawInput) {
  let prompt = String(rawInput || "").trim();
  let aspectRatio = "1:1";

  const directRegex = /--(1:1|16:9|9:16|4:3|3:4)\b/i;
  const arRegex = /(?:--ar|--ratio|--rasio|-ar)\s*(1:1|16:9|9:16|4:3|3:4)\b/i;

  const matchDirect = prompt.match(directRegex);
  const matchAr = prompt.match(arRegex);

  if (matchDirect) {
    aspectRatio = matchDirect[1];
    prompt = prompt.replace(directRegex, "").trim();
  } else if (matchAr) {
    aspectRatio = matchAr[1];
    prompt = prompt.replace(arRegex, "").trim();
  }

  prompt = prompt.replace(/\s+/g, " ").trim();
  return { prompt, aspectRatio };
}

export async function generateImageWithImagen3(env, options = {}) {
  const {
    prompt,
    aspectRatio = "1:1",
    sampleCount = 1,
    apiKey = null,
    optimizePrompt = true
  } = options;

  if (!prompt || !prompt.trim()) {
    return {
      ok: false,
      error: "Deskripsi gambar (prompt) tidak boleh kosong."
    };
  }

  const activeKey = apiKey || (await getActiveGeminiKey(env));
  if (!activeKey) {
    return {
      ok: false,
      error: "API Key Gemini belum dikonfigurasi. Atur melalui perintah /setkey atau di Cloudflare Secret."
    };
  }

  const validAspectRatios = ["1:1", "3:4", "4:3", "9:16", "16:9"];
  const finalAspectRatio = validAspectRatios.includes(aspectRatio) ? aspectRatio : "1:1";

  let finalPrompt = prompt.trim();
  let optimizedPrompt = null;

  if (optimizePrompt) {
    try {
      const opt = await askGemini(env, {
        prompt: `Translate and refine this image generation prompt into a rich, detailed, photorealistic English visual prompt suitable for Google Imagen 3. Describe the scene, subject, camera shot, lighting, atmosphere, and artistic style. Output ONLY the English prompt in 1-2 concise sentences without quotation marks or explanations:\n\n"${finalPrompt}"`,
        history: [],
        apiKey: activeKey
      });
      if (opt && opt.trim().length > 5 && !opt.toLowerCase().includes("error")) {
        optimizedPrompt = opt.trim().replace(/^["']|["']$/g, "");
        finalPrompt = optimizedPrompt;
      }
    } catch (e) {
      console.warn("Gagal mengoptimalkan prompt via Gemini, memakai prompt asli:", e.message);
    }
  }

  const models = ["imagen-3.0-generate-002", "imagen-3.0-generate-001"];
  let lastError = null;

  for (const model of models) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 45000);

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:predict`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": activeKey
          },
          body: JSON.stringify({
            instances: [
              {
                prompt: finalPrompt
              }
            ],
            parameters: {
              sampleCount: Math.min(Math.max(1, sampleCount), 4),
              aspectRatio: finalAspectRatio,
              outputMimeType: "image/jpeg"
            }
          }),
          signal: controller.signal
        }
      );

      clearTimeout(timeoutId);

      const rawText = await response.text();
      let data = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`Respon server tidak valid (${response.status}): ${rawText.slice(0, 100)}`);
      }

      if (!response.ok) {
        const errorMsg = data?.error?.message || `HTTP ${response.status}`;
        const errorCode = data?.error?.code || response.status;
        const err = new Error(errorMsg);
        err.status = errorCode;
        err.raw = data;
        throw err;
      }

      const predictions = data.predictions || [];
      if (predictions.length === 0 || !predictions[0].bytesBase64Encoded) {
        throw new Error("Google Imagen tidak mengembalikan data gambar.");
      }

      return {
        ok: true,
        model,
        originalPrompt: prompt,
        optimizedPrompt: optimizedPrompt || finalPrompt,
        aspectRatio: finalAspectRatio,
        base64: predictions[0].bytesBase64Encoded,
        mimeType: predictions[0].mimeType || "image/jpeg"
      };
    } catch (err) {
      lastError = err;
      console.warn(`Percobaan model ${model} gagal:`, err.message);
      if (err.status === 403 || /billing|permission|denied|quota|unregistered/i.test(err.message || "")) {
        break;
      }
    }
  }

  let userFriendlyMsg = lastError?.message || "Gagal membuat gambar dengan Imagen 3.";
  if (lastError?.status === 403 || /billing|permission|not found|unregistered/i.test(userFriendlyMsg)) {
    userFriendlyMsg =
      "⚠️ *Akses Google Cloud Billing Diperlukan*\n\n" +
      "Model Imagen 3 memerlukan akun Google AI Studio yang telah mengaktifkan penagihan (*Billing Enabled / Pay-As-You-Go*).\n\n" +
      "💡 *Cara Mengaktifkan:*\n" +
      "1. Kunjungi https://aistudio.google.com/\n" +
      "2. Masuk ke menu **Get API key** dan hubungkan Google Cloud Project Anda dengan akun penagihan (*Billing Account*).\n\n" +
      `_Keterangan Google: ${lastError.message}_`;
  } else if (/safety|blocked|violate/i.test(userFriendlyMsg)) {
    userFriendlyMsg = "⚠️ *Prompt Ditolak Filter Keamanan*\n\nDeskripsi gambar terdeteksi melanggar kebijakan konten Google AI. Coba gunakan deskripsi yang lebih umum dan aman.";
  }

  return {
    ok: false,
    error: userFriendlyMsg,
    originalPrompt: prompt,
    optimizedPrompt: optimizedPrompt || finalPrompt
  };
}
