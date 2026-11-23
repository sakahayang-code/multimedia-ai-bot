function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export async function askGemini(env, { prompt, history = [], memory = "", media = null }) {
  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const contents = [];
  for (const item of history) {
    contents.push({
      role: item.role === "model" ? "model" : "user",
      parts: [{ text: item.content }]
    });
  }
  const parts = [];
  const systemText = [
    "Anda adalah Multimedia AI Bot, asisten AI berbahasa Indonesia yang akurat, kritis, dan praktis.",
    "Jika tidak yakin, katakan tidak yakin. Jangan mengarang fakta.",
    "Untuk kode, berikan solusi yang aman, modular, dan jelaskan file yang perlu diubah.",
    memory ? `MEMORI JANGKA PANJANG PENGGUNA (gunakan hanya bila relevan): ${memory}` : ""
  ].filter(Boolean).join("\n\n");
  parts.push({ text: `${systemText}\n\nPesan pengguna:\n${prompt}` });

  if (media) {
    parts.push({
      inline_data: {
        mime_type: media.mimeType,
        data: bytesToBase64(media.bytes)
      }
    });
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 1800 }
      })
    }
  );
  const data = await response.json();
  if (!response.ok) {
    const message = data?.error?.message || `Gemini API error ${response.status}`;
    throw new Error(message);
  }
  const answer = (data.candidates?.[0]?.content?.parts || [])
    .map(p => p.text || "").join("\n").trim();
  if (!answer) throw new Error("AI tidak mengembalikan jawaban. Coba kirim ulang.");
  return answer;
}

export async function summarizeMemory(env, oldMemory, messages) {
  const transcript = messages.map(m => `${m.role}: ${m.content}`).join("\n").slice(-12000);
  const prompt = [
    "Perbarui ringkasan memori jangka panjang pengguna.",
    "Simpan hanya preferensi stabil, proyek aktif, keputusan penting, dan konteks yang berguna untuk percakapan mendatang.",
    "Jangan simpan kata sandi, token, data keuangan sensitif, data kesehatan, atau informasi sensitif.",
    "Jangan menebak. Maksimal 1200 karakter. Kembalikan hanya ringkasan.",
    `Memori sebelumnya:\n${oldMemory || "(kosong)"}`,
    `Percakapan terbaru:\n${transcript}`
  ].join("\n\n");
  return askGemini(env, { prompt, history: [] });
}
