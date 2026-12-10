export async function telegram(env, method, payload) {
  const maxAttempts = 2;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000)
      });
      const rawText = await response.text();
      let data = null;
      try {
        data = JSON.parse(rawText);
      } catch {
        data = { ok: false, description: `HTTP ${response.status}: ${rawText.slice(0, 120)}` };
      }
      if (response.ok && data?.ok) {
        return data.result;
      }
      const err = new Error(data?.description || `Telegram ${method} failed (${response.status})`);
      err.status = response.status;
      lastErr = err;
      // Only HTTP 429 is an explicit Telegram rate-limit rejection and safe to retry.
      // A 5xx response may follow an accepted send; leave it for reconciliation.
      if (attempt < maxAttempts && response.status === 429) {
        const retryAfterMs = Math.min(2000, Math.max(400, Number(data?.parameters?.retry_after || 1) * 500));
        await new Promise(r => setTimeout(r, retryAfterMs));
        continue;
      }
      throw err;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && err?.status === 429) {
        await new Promise(r => setTimeout(r, 500));
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error(`Telegram ${method} failed`);
}

export async function sendText(env, chatId, text, extra = {}) {
  const safeText = String(text ?? "").trim();
  if (!safeText) return null;
  // Telegram message text is limited; split conservatively.
  const chunks = [];
  for (let i = 0; i < safeText.length; i += 3900) chunks.push(safeText.slice(i, i + 3900));
  let lastResult = null;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const chunkExtra = (i === chunks.length - 1)
      ? extra
      : (extra.disable_notification !== undefined ? { disable_notification: extra.disable_notification } : {});
    try {
      lastResult = await telegram(env, "sendMessage", {
        chat_id: chatId, text: chunk, disable_web_page_preview: true, ...chunkExtra
      });
    } catch (err) {
      // Jika gagal karena entitas parse_mode (Markdown error), fallback kirim teks polos
      if (chunkExtra.parse_mode) {
        const fallbackExtra = { ...chunkExtra };
        delete fallbackExtra.parse_mode;
        lastResult = await telegram(env, "sendMessage", {
          chat_id: chatId, text: chunk, disable_web_page_preview: true, ...fallbackExtra
        });
      } else {
        throw err;
      }
    }
  }
  return lastResult;
}

export async function sendPhoto(env, chatId, photo, caption = "", extra = {}) {
  const safeCaption = String(caption ?? "");
  const photoCaption = safeCaption.length > 1000 ? `${safeCaption.slice(0, 995)}...` : safeCaption;
  try {
    if (typeof photo === "string") {
      return await telegram(env, "sendPhoto", {
        chat_id: chatId,
        photo,
        caption: photoCaption,
        ...extra
      });
    }

    const form = new FormData();
    form.append("chat_id", String(chatId));
    if (photoCaption) form.append("caption", photoCaption);
    for (const [k, v] of Object.entries(extra)) {
      if (typeof v === "object") form.append(k, JSON.stringify(v));
      else form.append(k, String(v));
    }
    const blob = photo instanceof Blob ? photo : (photo.blob || new Blob([photo.bytes || photo], { type: "image/png" }));
    const filename = photo.filename || "qrcode.png";
    form.append("photo", blob, filename);

    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(20000)
    });
    const rawText = await response.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch {}
    if (!response.ok || !data.ok) throw new Error(data.description || `Gagal mengirim foto (HTTP ${response.status})`);
    return data.result;
  } catch (e) {
    console.error("sendPhoto error, falling back to sendText:", e);
    return await sendText(env, chatId, safeCaption || "📷 Gambar", extra);
  }
}

export async function sendDocument(env, chatId, document, caption = "", extra = {}) {
  const safeCaption = String(caption ?? "");
  const docCaption = safeCaption.length > 1000 ? `${safeCaption.slice(0, 995)}...` : safeCaption;
  try {
    if (typeof document === "string") {
      return await telegram(env, "sendDocument", {
        chat_id: chatId,
        document,
        caption: docCaption,
        ...extra
      });
    }

    const form = new FormData();
    form.append("chat_id", String(chatId));
    if (docCaption) form.append("caption", docCaption);
    for (const [k, v] of Object.entries(extra)) {
      if (typeof v === "object") form.append(k, JSON.stringify(v));
      else form.append(k, String(v));
    }
    const mimeType = document.mimeType || document.type || "application/octet-stream";
    const blob = document.blob || new Blob([document.bytes || document], { type: mimeType });
    const filename = document.filename || "dokumen";
    form.append("document", blob, filename);

    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(25000)
    });
    const rawText = await response.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch {}
    if (!response.ok || !data.ok) throw new Error(data.description || `Gagal mengirim dokumen (HTTP ${response.status})`);
    return data.result;
  } catch (e) {
    console.error("sendDocument error:", e);
    throw e;
  }
}

export async function sendVideo(env, chatId, video, caption = "", extra = {}) {
  const safeCaption = String(caption ?? "");
  const videoCaption = safeCaption.length > 1000 ? `${safeCaption.slice(0, 995)}...` : safeCaption;
  try {
    if (typeof video === "string") {
      return await telegram(env, "sendVideo", {
        chat_id: chatId,
        video,
        caption: videoCaption,
        supports_streaming: true,
        ...extra
      });
    }

    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("supports_streaming", "true");
    if (videoCaption) form.append("caption", videoCaption);
    for (const [k, v] of Object.entries(extra)) {
      if (typeof v === "object") form.append(k, JSON.stringify(v));
      else form.append(k, String(v));
    }
    const mimeType = video.mimeType || video.type || "video/mp4";
    const blob = video instanceof Blob ? video : (video.blob || new Blob([video.bytes || video], { type: mimeType }));
    const filename = video.filename || "cctv_clip.mp4";
    form.append("video", blob, filename);

    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendVideo`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(35000)
    });
    const rawText = await response.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch {}
    if (!response.ok || !data.ok) throw new Error(data.description || `Gagal mengirim video (HTTP ${response.status})`);
    return data.result;
  } catch (e) {
    console.error("sendVideo error:", e);
    throw e;
  }
}

export async function answerCallback(env, callbackQueryId, text = "", showAlert = false) {
  if (!callbackQueryId) return;
  try {
    await telegram(env, "answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      text: String(text || "").slice(0, 190),
      show_alert: showAlert
    });
  } catch (e) {
    console.error("answerCallback failed", e);
  }
}

export async function getTelegramFile(env, fileId) {
  const result = await telegram(env, "getFile", { file_id: fileId });
  if (!result.file_path) throw new Error("File Telegram tidak memiliki file_path.");
  const url = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${result.file_path}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error("Gagal mengunduh file dari Telegram.");
  return {
    bytes: await response.arrayBuffer(),
    path: result.file_path,
    size: result.file_size || 0
  };
}
