export async function telegram(env, method, payload) {
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.description || `Telegram ${method} failed`);
  return data.result;
}

export async function sendText(env, chatId, text, extra = {}) {
  // Telegram message text is limited; split conservatively.
  const chunks = [];
  for (let i = 0; i < text.length; i += 3900) chunks.push(text.slice(i, i + 3900));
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
  try {
    if (typeof photo === "string") {
      return await telegram(env, "sendPhoto", {
        chat_id: chatId,
        photo,
        caption,
        ...extra
      });
    }

    const form = new FormData();
    form.append("chat_id", String(chatId));
    if (caption) form.append("caption", caption);
    for (const [k, v] of Object.entries(extra)) {
      if (typeof v === "object") form.append(k, JSON.stringify(v));
      else form.append(k, String(v));
    }
    const blob = photo instanceof Blob ? photo : (photo.blob || new Blob([photo.bytes || photo], { type: "image/png" }));
    const filename = photo.filename || "qrcode.png";
    form.append("photo", blob, filename);

    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, {
      method: "POST",
      body: form
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.description || "Gagal mengirim foto");
    return data.result;
  } catch (e) {
    console.error("sendPhoto error, falling back to sendText:", e);
    return await sendText(env, chatId, caption, extra);
  }
}

export async function sendDocument(env, chatId, document, caption = "", extra = {}) {
  try {
    if (typeof document === "string") {
      return await telegram(env, "sendDocument", {
        chat_id: chatId,
        document,
        caption,
        ...extra
      });
    }

    const form = new FormData();
    form.append("chat_id", String(chatId));
    if (caption) form.append("caption", caption);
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
      body: form
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.description || "Gagal mengirim dokumen");
    return data.result;
  } catch (e) {
    console.error("sendDocument error:", e);
    throw e;
  }
}

export async function answerCallback(env, callbackQueryId, text = "", showAlert = false) {
  try {
    await telegram(env, "answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      text,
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
  const response = await fetch(url);
  if (!response.ok) throw new Error("Gagal mengunduh file dari Telegram.");
  return {
    bytes: await response.arrayBuffer(),
    path: result.file_path,
    size: result.file_size || 0
  };
}
