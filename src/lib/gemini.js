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
    [429, 500, 502, 503, 504].includes(error.status) ||
    /high demand|overloaded|temporarily unavailable|rate limit/i.test(
      error.message || ""
    )
  );
}

export function maskKey(key) {
  if (!key) return "(belum diatur)";
  const trimmed = String(key).trim();
  if (trimmed.length <= 8) return "********";
  return trimmed.slice(0, 6) + "..." + trimmed.slice(-4);
}

export async function getActiveGeminiKey(env) {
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
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 1800
        }
      })
    }
  );

  const data = await response.json();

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
}

export async function askGemini(
  env,
  { prompt, history = [], memory = "", media = null, apiKey = null }
) {
  const primaryModel = env.GEMINI_MODEL || "gemini-3.8-flash";
  const fallbackModel =
    env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite";

  const activeKey = apiKey || (await getActiveGeminiKey(env));
  if (!activeKey) {
    throw new Error("API Key Gemini belum dikonfigurasi. Atur melalui perintah /setkey atau di Cloudflare Secret GEMINI_API_KEY.");
  }

  const systemText = [
    "Anda adalah Multimediatama Ai Bot, asisten AI berbahasa Indonesia yang akurat, kritis, dan praktis.",
    "Jika tidak yakin, katakan tidak yakin. Jangan mengarang fakta.",
    "Untuk kode, berikan solusi yang aman, modular, dan jelaskan file yang perlu diubah.",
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
      inline_data: {
        mime_type: media.mimeType,
        data: bytesToBase64(media.bytes)
      }
    });
  }

  const contents = [
    ...history.map(item => ({
      role: item.role === "model" ? "model" : "user",
      parts: [{ text: item.content }]
    })),
    {
      role: "user",
      parts
    }
  ];

  const models = [
    { name: primaryModel, attempts: 3 },
    ...(fallbackModel !== primaryModel
      ? [{ name: fallbackModel, attempts: 2 }]
      : [])
  ];

  let lastError;

  for (let modelIndex = 0; modelIndex < models.length; modelIndex++) {
    const model = models[modelIndex];

    for (let attempt = 1; attempt <= model.attempts; attempt++) {
      try {
        console.log(
          `Gemini request: ${model.name}, attempt ${attempt}`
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
