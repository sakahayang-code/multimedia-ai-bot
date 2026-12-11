/**
 * web_widget.js - Modul Asisten Website (Floating AI Live Chat Widget)
 * Menyediakan skrip widget chat mengapung, API obrolan pengunjung web,
 * dan halaman live preview demo untuk website klien maupun www.multimediatama.com.
 */

import { askGemini } from "./gemini.js";
import { getManagedBotById, createChildBotEnv } from "./bot_factory.js";

export function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, x-requested-with"
  };
}

export function corsJson(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders()
    }
  });
}

/**
 * Endpoint POST /api/widget/chat
 * Menangani obrolan pengunjung dari web widget
 */
export async function handleWidgetChat(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  try {
    const body = await request.json();
    const botId = String(body.botId || "main").trim();
    const message = String(body.message || "").trim();
    const pageContext = body.pageContext || {};
    const clientHistory = Array.isArray(body.history) ? body.history : [];

    if (!message) {
      return corsJson({ ok: false, error: "Pesan tidak boleh kosong." }, 400);
    }

    let botTitle = "Multimediatama AI";
    let systemPrompt = "";
    let activeEnv = env;

    if (botId && botId !== "main") {
      const childBot = await getManagedBotById(env, botId);
      if (!childBot) {
        return corsJson({ ok: false, error: "Bot tidak ditemukan." }, 404);
      }
      if (!childBot.is_active) {
        return corsJson({ ok: false, error: "Layanan asisten web saat ini sedang dinonaktifkan oleh pemilik bot." }, 403);
      }
      activeEnv = createChildBotEnv(env, childBot);
      botTitle = childBot.bot_title || childBot.bot_username || "Asisten AI";
      systemPrompt = childBot.system_prompt || "";
    } else {
      botTitle = env.APP_NAME || "Multimediatama AI";
      systemPrompt = env.SYSTEM_PROMPT || "";
    }

    // Bangun instruksi kontekstual untuk asisten website
    const webSystemPrompt = [
      systemPrompt || "Anda adalah asisten AI resmi yang ramah, sopan, profesional, dan berpengetahuan luas.",
      "",
      "KONTEKS WEBSITE & HALAMAN PENGUNJUNG:",
      "- Pengunjung saat ini sedang berada di halaman:",
      `  • URL: ${pageContext.url || "https://www.multimediatama.com/"}`,
      `  • Judul Halaman: ${pageContext.title || "Halaman Utama"}`,
      `  • Waktu Akses: ${new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB`,
      "",
      "ATURAN INTERAKSI ASISTEN WEBSITE:",
      "1. Jawablah pertanyaan pengunjung dengan ramah, komunikatif, solutif, dan jelas dalam bahasa Indonesia.",
      "2. Bantu pengunjung memahami artikel, produk, paket layanan, atau solusi yang ditawarkan pada website ini.",
      "3. Jika pengunjung bertanya tentang pemesanan, harga khusus, atau kerja sama, berikan penjelasan ringkas dan sarankan untuk meninggalkan kontak (Nama & No. WhatsApp) agar tim dapat menghubungi mereka.",
      "4. Gunakan format teks yang rapi (gunakan poin-poin/bullet bila menjelaskan beberapa hal) agar nyaman dibaca di layar HP maupun laptop.",
      "5. Jangan pernah mengarang informasi palsu atau tautan yang tidak pasti."
    ].join("\n");

    // Format riwayat chat terakhir (maksimal 6 percakapan terakhir)
    const formattedHistory = [];
    const recentHistory = clientHistory.slice(-6);
    for (const item of recentHistory) {
      const val = item && (item.text || item.content || (item.parts && item.parts[0]?.text));
      if (item && item.role && val) {
        formattedHistory.push({
          role: item.role === "user" ? "user" : "model",
          content: String(val).trim(),
          parts: [{ text: String(val).trim() }]
        });
      }
    }

    const answer = await askGemini(activeEnv, {
      prompt: message,
      history: formattedHistory,
      systemPrompt: webSystemPrompt,
      role: "general",
      timezone: "Asia/Jakarta"
    });

    return corsJson({
      ok: true,
      botId,
      botTitle,
      reply: answer
    });
  } catch (err) {
    console.error("handleWidgetChat error:", err);
    return corsJson({
      ok: false,
      error: `Gagal memproses pesan: ${err.message}`
    }, 500);
  }
}

/**
 * Endpoint GET /api/widget/config
 * Mengembalikan konfigurasi awal bot untuk widget
 */
export async function handleWidgetConfig(request, env, url) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  const botId = String(url.searchParams.get("botId") || "main").trim();
  let botTitle = "Multimediatama AI";
  let greeting = "Halo! Selamat datang di website kami. Ada yang bisa saya bantu hari ini?";
  let username = "";

  if (botId && botId !== "main") {
    const childBot = await getManagedBotById(env, botId);
    if (childBot) {
      botTitle = childBot.bot_title || childBot.bot_username || "Asisten AI";
      greeting = childBot.greeting_message || `Halo! Saya adalah ${botTitle}, asisten AI resmi. Ada yang bisa saya bantu?`;
      username = childBot.bot_username || "";
    }
  }

  return corsJson({
    ok: true,
    botId,
    botTitle,
    greeting,
    username,
    starters: [
      "Layanan Multimedia & Jasa",
      "Tentang Multimediatama",
      "Konsultasi Pembuatan AI Bot",
      "Kontak & Pemesanan"
    ]
  });
}

/**
 * Template skrip widget JavaScript
 */
const WIDGET_SCRIPT_TEMPLATE = `(function() {
  if (window.__MMA_CHAT_WIDGET_LOADED__) return;
  window.__MMA_CHAT_WIDGET_LOADED__ = true;

  var currentScript = document.currentScript || (function() {
    var scripts = document.getElementsByTagName('script');
    for (var i = scripts.length - 1; i >= 0; i--) {
      if (scripts[i].src && scripts[i].src.indexOf('chat-widget.js') !== -1) return scripts[i];
    }
    return null;
  })();

  var botId = (currentScript && currentScript.getAttribute('data-bot')) || 'main';
  var themeColor = (currentScript && currentScript.getAttribute('data-color')) || '#0284c7';
  var customTitle = (currentScript && currentScript.getAttribute('data-title')) || '';
  var customGreeting = (currentScript && currentScript.getAttribute('data-greeting')) || '';
  var customPosition = (currentScript && currentScript.getAttribute('data-position')) || 'right';
  var customBottom = (currentScript && currentScript.getAttribute('data-bottom')) || '24px';
  var customMobileBottom = (currentScript && currentScript.getAttribute('data-mobile-bottom')) || '85px';
  var isLeft = customPosition === 'left';
  var horizDesktop = isLeft ? 'left: 24px; right: auto;' : 'right: 24px; left: auto;';
  var horizMobile = isLeft ? 'left: 16px; right: auto;' : 'right: 16px; left: auto;';
  var windowAlign = isLeft ? 'left: 0; right: auto;' : 'right: 0; left: auto;';
  var apiUrl = '{{ORIGIN}}/api/widget/chat';
  var configUrl = '{{ORIGIN}}/api/widget/config?botId=' + encodeURIComponent(botId);

  var storageKey = 'mma_chat_history_' + botId;
  var sessionKey = 'mma_chat_session_' + botId;

  var sessionId = localStorage.getItem(sessionKey);
  if (!sessionId) {
    sessionId = 'sess_' + Math.random().toString(36).substring(2, 12) + Date.now().toString(36);
    localStorage.setItem(sessionKey, sessionId);
  }

  var chatHistory = [];
  try {
    var saved = localStorage.getItem(storageKey);
    if (saved) chatHistory = JSON.parse(saved);
  } catch(e) { chatHistory = []; }

  var botConfig = {
    botTitle: customTitle || 'Multimediatama AI',
    greeting: customGreeting || 'Halo! Selamat datang di website kami. Ada yang bisa saya bantu hari ini?',
    starters: ['Layanan Multimedia & Jasa', 'Tentang Multimediatama', 'Konsultasi Pembuatan Bot', 'Kontak Tim']
  };

  var isOpen = false;
  var isSending = false;

  var cssText = [
    '.mma-widget-root { position: fixed; bottom: ' + customBottom + '; ' + horizDesktop + ' z-index: 9999999; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.5; box-sizing: border-box; touch-action: none; transition: bottom 0.2s ease; }',
    '.mma-widget-root * { box-sizing: border-box; }',
    '.mma-launcher-btn { width: 56px; height: 56px; border-radius: 50%; background: linear-gradient(135deg, ' + themeColor + ', #0f172a); color: #ffffff; border: none; cursor: pointer; box-shadow: 0 8px 24px rgba(0,0,0,0.25), 0 2px 6px rgba(0,0,0,0.15); display: flex; align-items: center; justify-content: center; transition: transform 0.25s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.2s ease; position: relative; user-select: none; -webkit-user-select: none; }',
    '.mma-launcher-btn:hover { transform: scale(1.08); box-shadow: 0 12px 30px rgba(0,0,0,0.32); }',
    '.mma-launcher-btn:active { transform: scale(0.95); }',
    '.mma-launcher-badge { position: absolute; top: -2px; right: -2px; width: 14px; height: 14px; background: #10b981; border: 2.5px solid #ffffff; border-radius: 50%; }',
    '.mma-chat-window { position: absolute; bottom: 70px; ' + windowAlign + ' width: 380px; max-width: calc(100vw - 32px); height: 580px; max-height: calc(100vh - 120px); background: #ffffff; border-radius: 20px; box-shadow: 0 20px 40px -8px rgba(15,23,42,0.3), 0 0 0 1px rgba(15,23,42,0.06); display: flex; flex-direction: column; overflow: hidden; opacity: 0; transform: translateY(20px) scale(0.95); pointer-events: none; transition: opacity 0.25s ease, transform 0.25s cubic-bezier(0.16, 1, 0.3, 1); }',
    '.mma-chat-window.mma-open { opacity: 1; transform: translateY(0) scale(1); pointer-events: auto; }',
    '.mma-header { background: linear-gradient(135deg, ' + themeColor + ', #0f172a); color: #ffffff; padding: 16px 18px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(255,255,255,0.1); }',
    '.mma-header-left { display: flex; align-items: center; gap: 12px; }',
    '.mma-avatar { width: 40px; height: 40px; border-radius: 12px; background: rgba(255,255,255,0.2); display: flex; align-items: center; justify-content: center; font-size: 20px; flex-shrink: 0; }',
    '.mma-title-wrap { display: flex; flex-direction: column; }',
    '.mma-bot-title { font-weight: 700; font-size: 15px; color: #ffffff; line-height: 1.2; }',
    '.mma-status-indicator { display: flex; align-items: center; gap: 6px; font-size: 11px; color: rgba(255,255,255,0.85); margin-top: 3px; }',
    '.mma-dot { width: 7px; height: 7px; background: #10b981; border-radius: 50%; box-shadow: 0 0 6px #10b981; }',
    '.mma-header-actions { display: flex; align-items: center; gap: 8px; }',
    '.mma-btn-icon { background: rgba(255,255,255,0.15); border: none; color: #ffffff; width: 30px; height: 30px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: background 0.2s; font-size: 14px; }',
    '.mma-btn-icon:hover { background: rgba(255,255,255,0.28); }',
    '.mma-body { flex: 1; overflow-y: auto; padding: 16px; background: #f8fafc; display: flex; flex-direction: column; gap: 14px; scroll-behavior: smooth; }',
    '.mma-msg-row { display: flex; flex-direction: column; max-width: 85%; }',
    '.mma-msg-user { align-self: flex-end; }',
    '.mma-msg-bot { align-self: flex-start; }',
    '.mma-bubble { padding: 10px 14px; border-radius: 16px; font-size: 13.5px; line-height: 1.45; word-break: break-word; }',
    '.mma-msg-user .mma-bubble { background: ' + themeColor + '; color: #ffffff; border-bottom-right-radius: 4px; }',
    '.mma-msg-bot .mma-bubble { background: #ffffff; color: #1e293b; border-bottom-left-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.06), 0 0 0 1px rgba(0,0,0,0.04); }',
    '.mma-bubble a { color: #0284c7; text-decoration: underline; }',
    '.mma-msg-user .mma-bubble a { color: #ffffff; text-decoration: underline; }',
    '.mma-bubble strong { font-weight: 600; }',
    '.mma-bubble ul, .mma-bubble ol { margin: 6px 0 6px 18px; padding: 0; }',
    '.mma-bubble li { margin-bottom: 4px; }',
    '.mma-time { font-size: 10px; color: #94a3b8; margin-top: 4px; padding: 0 4px; }',
    '.mma-msg-user .mma-time { text-align: right; }',
    '.mma-starters-wrap { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }',
    '.mma-starter-chip { background: #ffffff; border: 1px solid #e2e8f0; color: #334155; padding: 7px 12px; border-radius: 12px; font-size: 12px; cursor: pointer; text-align: left; transition: all 0.15s; }',
    '.mma-starter-chip:hover { background: #f1f5f9; border-color: ' + themeColor + '; color: ' + themeColor + '; transform: translateX(3px); }',
    '.mma-typing-row { display: flex; align-items: center; gap: 4px; background: #ffffff; padding: 10px 14px; border-radius: 16px; border-bottom-left-radius: 4px; width: fit-content; box-shadow: 0 1px 3px rgba(0,0,0,0.06); }',
    '.mma-typing-dot { width: 6px; height: 6px; background: #94a3b8; border-radius: 50%; display: inline-block; animation: mmaPulse 1.2s infinite ease-in-out; }',
    '.mma-typing-dot:nth-child(2) { animation-delay: 0.2s; }',
    '.mma-typing-dot:nth-child(3) { animation-delay: 0.4s; }',
    '@keyframes mmaPulse { 0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; } 40% { transform: scale(1.1); opacity: 1; } }',
    '.mma-footer { background: #ffffff; border-top: 1px solid #f1f5f9; padding: 12px; display: flex; flex-direction: column; gap: 6px; }',
    '.mma-input-form { display: flex; align-items: center; gap: 8px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 14px; padding: 6px 10px 6px 14px; transition: border-color 0.2s; }',
    '.mma-input-form:focus-within { border-color: ' + themeColor + '; box-shadow: 0 0 0 3px rgba(2,132,199,0.15); background: #ffffff; }',
    '.mma-input-field { flex: 1; border: none; background: transparent; outline: none; font-size: 13.5px; color: #1e293b; padding: 4px 0; }',
    '.mma-send-btn { background: ' + themeColor + '; border: none; color: #ffffff; width: 32px; height: 32px; border-radius: 10px; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: opacity 0.15s, transform 0.15s; flex-shrink: 0; }',
    '.mma-send-btn:hover { opacity: 0.9; transform: scale(1.05); }',
    '.mma-send-btn:disabled { opacity: 0.4; cursor: not-allowed; transform: none; }',
    '.mma-branding { text-align: center; font-size: 10px; color: #94a3b8; display: flex; align-items: center; justify-content: center; gap: 4px; }',
    '.mma-branding a { color: #64748b; text-decoration: none; font-weight: 500; }',
    '.mma-branding a:hover { text-decoration: underline; }',
    '@media (max-width: 768px) { ' +
      '.mma-widget-root { bottom: ' + customMobileBottom + '; ' + horizMobile + ' } ' +
      '.mma-launcher-btn { width: 54px; height: 54px; box-shadow: 0 6px 20px rgba(0,0,0,0.28); } ' +
      '.mma-chat-window { position: fixed; bottom: 0; right: 0; left: 0; width: 100vw; max-width: 100vw; height: 100vh; max-height: 100vh; border-radius: 0; } ' +
    '}'
  ].join(' ');

  var style = document.createElement('style');
  style.id = 'mma-widget-styles';
  style.textContent = cssText;
  document.head.appendChild(style);

  var root = document.createElement('div');
  root.className = 'mma-widget-root';
  root.innerHTML = [
    '<div class="mma-chat-window" id="mmaChatWindow">',
    '  <div class="mma-header">',
    '    <div class="mma-header-left">',
    '      <div class="mma-avatar">🤖</div>',
    '      <div class="mma-title-wrap">',
    '        <span class="mma-bot-title" id="mmaBotTitle"></span>',
    '        <div class="mma-status-indicator">',
    '          <span class="mma-dot"></span>',
    '          <span>Aktif Melayani 24 Jam</span>',
    '        </div>',
    '      </div>',
    '    </div>',
    '    <div class="mma-header-actions">',
    '      <button class="mma-btn-icon" id="mmaResetBtn" title="Reset Percakapan">↺</button>',
    '      <button class="mma-btn-icon" id="mmaCloseBtn" title="Tutup Chat">✕</button>',
    '    </div>',
    '  </div>',
    '  <div class="mma-body" id="mmaBody"></div>',
    '  <div class="mma-footer">',
    '    <form class="mma-input-form" id="mmaForm">',
    '      <input type="text" class="mma-input-field" id="mmaInput" placeholder="Ketik pertanyaan Anda..." autocomplete="off" />',
    '      <button type="submit" class="mma-send-btn" id="mmaSendBtn" title="Kirim">',
    '        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">',
    '          <line x1="22" y1="2" x2="11" y2="13"></line>',
    '          <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>',
    '        </svg>',
    '      </button>',
    '    </form>',
    '    <div class="mma-branding">',
    '      <span>⚡ Didukung oleh</span>',
    '      <a href="https://www.multimediatama.com/" target="_blank" rel="noopener">Multimediatama AI</a>',
    '    </div>',
    '  </div>',
    '</div>',
    '<button class="mma-launcher-btn" id="mmaLauncherBtn" title="Buka Asisten AI">',
    '  <span class="mma-launcher-badge"></span>',
    '  <svg id="mmaIconChat" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">',
    '    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>',
    '  </svg>',
    '  <svg id="mmaIconClose" style="display:none;" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">',
    '    <line x1="18" y1="6" x2="6" y2="18"></line>',
    '    <line x1="6" y1="6" x2="18" y2="18"></line>',
    '  </svg>',
    '</button>'
  ].join('');
  document.body.appendChild(root);

  var chatWindow = document.getElementById('mmaChatWindow');
  var launcherBtn = document.getElementById('mmaLauncherBtn');
  var closeBtn = document.getElementById('mmaCloseBtn');
  var resetBtn = document.getElementById('mmaResetBtn');
  var bodyEl = document.getElementById('mmaBody');
  var formEl = document.getElementById('mmaForm');
  var inputEl = document.getElementById('mmaInput');
  var sendBtn = document.getElementById('mmaSendBtn');
  var iconChat = document.getElementById('mmaIconChat');
  var iconClose = document.getElementById('mmaIconClose');
  var titleEl = document.getElementById('mmaBotTitle');
  titleEl.textContent = botConfig.botTitle;

  fetch(configUrl).then(function(r) { return r.json(); }).then(function(res) {
    if (res && res.ok) {
      if (res.botTitle && !customTitle) {
        botConfig.botTitle = res.botTitle;
        titleEl.textContent = res.botTitle;
      }
      if (res.greeting && !customGreeting) {
        botConfig.greeting = res.greeting;
      }
      if (Array.isArray(res.starters) && res.starters.length) {
        botConfig.starters = res.starters;
      }
      renderInitialMessages();
    }
  }).catch(function() {
    renderInitialMessages();
  });

  function formatTime(d) {
    var date = d ? new Date(d) : new Date();
    return date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function parseMarkdown(text) {
    var t = escapeHtml(text);
    t = t.replace(/\\*\\*(.*?)\\*\\*/g, '<strong>$1</strong>');
    t = t.replace(/\\*(.*?)\\*/g, '<em>$1</em>');
    t = t.replace(/\\[(.*?)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    t = t.replace(/^[•\\-] (.*)$/gm, '<li>$1</li>');
    t = t.replace(/(<li>.*<\\/li>)/s, '<ul>$1</ul>');
    t = t.replace(/\\n/g, '<br/>');
    return t;
  }

  function renderInitialMessages() {
    bodyEl.innerHTML = '';
    appendMessage('bot', botConfig.greeting, null, false);

    if (chatHistory.length > 0) {
      chatHistory.forEach(function(item) {
        appendMessage(item.role === 'user' ? 'user' : 'bot', item.text, item.time, false);
      });
    }

    if (chatHistory.length === 0 && botConfig.starters && botConfig.starters.length) {
      var startersDiv = document.createElement('div');
      startersDiv.className = 'mma-starters-wrap';
      startersDiv.id = 'mmaStarters';
      botConfig.starters.forEach(function(q) {
        var btn = document.createElement('button');
        btn.className = 'mma-starter-chip';
        btn.textContent = '💡 ' + q;
        btn.onclick = function() { submitMessage(q); };
        startersDiv.appendChild(btn);
      });
      bodyEl.appendChild(startersDiv);
    }
    scrollToBottom();
  }

  function appendMessage(role, text, timeStr, save) {
    if (save === undefined) save = true;
    var row = document.createElement('div');
    row.className = 'mma-msg-row ' + (role === 'user' ? 'mma-msg-user' : 'mma-msg-bot');

    var bubble = document.createElement('div');
    bubble.className = 'mma-bubble';
    bubble.innerHTML = parseMarkdown(text);

    var time = document.createElement('div');
    time.className = 'mma-time';
    time.textContent = timeStr || formatTime();

    row.appendChild(bubble);
    row.appendChild(time);
    bodyEl.appendChild(row);

    if (save) {
      chatHistory.push({ role: role, text: text, time: time.textContent });
      if (chatHistory.length > 30) chatHistory.shift();
      try { localStorage.setItem(storageKey, JSON.stringify(chatHistory)); } catch(e){}
    }
    scrollToBottom();
  }

  function showTyping() {
    var row = document.createElement('div');
    row.className = 'mma-msg-row mma-msg-bot';
    row.id = 'mmaTyping';
    row.innerHTML = '<div class="mma-typing-row"><span class="mma-typing-dot"></span><span class="mma-typing-dot"></span><span class="mma-typing-dot"></span></div>';
    bodyEl.appendChild(row);
    scrollToBottom();
  }

  function removeTyping() {
    var el = document.getElementById('mmaTyping');
    if (el) el.remove();
  }

  function scrollToBottom() {
    setTimeout(function() {
      bodyEl.scrollTop = bodyEl.scrollHeight;
    }, 50);
  }

  function toggleChat(force) {
    isOpen = force !== undefined ? force : !isOpen;
    if (isOpen) {
      chatWindow.classList.add('mma-open');
      iconChat.style.display = 'none';
      iconClose.style.display = 'block';
      inputEl.focus();
    } else {
      chatWindow.classList.remove('mma-open');
      iconChat.style.display = 'block';
      iconClose.style.display = 'none';
    }
  }

  var isDragging = false;
  var hasDragged = false;
  var dragStartY = 0;
  var initialBottom = 0;

  launcherBtn.addEventListener('touchstart', function(e) {
    if (isOpen) return;
    var t = e.touches[0];
    isDragging = true;
    hasDragged = false;
    dragStartY = t.clientY;
    var rect = root.getBoundingClientRect();
    initialBottom = window.innerHeight - rect.bottom;
  }, { passive: true });

  window.addEventListener('touchmove', function(e) {
    if (!isDragging || isOpen) return;
    var t = e.touches[0];
    var deltaY = dragStartY - t.clientY;
    if (Math.abs(deltaY) > 8) {
      hasDragged = true;
      var newBottom = initialBottom + deltaY;
      var maxBottom = window.innerHeight - 80;
      var minBottom = 65;
      if (newBottom < minBottom) newBottom = minBottom;
      if (newBottom > maxBottom) newBottom = maxBottom;
      root.style.bottom = newBottom + 'px';
    }
  }, { passive: true });

  window.addEventListener('touchend', function() {
    isDragging = false;
  });

  launcherBtn.onclick = function() {
    if (!hasDragged) {
      toggleChat();
    }
    hasDragged = false;
  };
  closeBtn.onclick = function() { toggleChat(false); };

  resetBtn.onclick = function() {
    if (confirm('Bersihkan riwayat percakapan ini?')) {
      chatHistory = [];
      localStorage.removeItem(storageKey);
      renderInitialMessages();
    }
  };

  async function submitMessage(userText) {
    var text = String(userText || inputEl.value || '').trim();
    if (!text || isSending) return;

    inputEl.value = '';
    isSending = true;
    sendBtn.disabled = true;

    var starters = document.getElementById('mmaStarters');
    if (starters) starters.remove();

    appendMessage('user', text);
    showTyping();

    var pageContext = {
      url: window.location.href,
      title: document.title,
      referrer: document.referrer || ''
    };

    try {
      var res = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botId: botId,
          sessionId: sessionId,
          message: text,
          pageContext: pageContext,
          history: chatHistory.slice(-8)
        })
      });

      var data = await res.json();
      removeTyping();

      if (data && data.ok && data.reply) {
        appendMessage('bot', data.reply);
      } else {
        appendMessage('bot', '⚠️ ' + ((data && data.error) || 'Maaf, terjadi kendala saat memproses jawaban. Silakan coba kembali.'));
      }
    } catch (err) {
      removeTyping();
      appendMessage('bot', '⚠️ Gagal terhubung ke server asisten AI. Periksa koneksi internet Anda.');
    } finally {
      isSending = false;
      sendBtn.disabled = false;
      inputEl.focus();
    }
  }

  formEl.onsubmit = function(e) {
    e.preventDefault();
    submitMessage();
  };

})();`;

export function generateWidgetJs(workerOrigin) {
  const origin = (workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  return WIDGET_SCRIPT_TEMPLATE.replace(/\{\{ORIGIN\}\}/g, origin);
}

/**
 * Halaman Demo Live Preview Interaktif (GET /widget/demo)
 */
export function renderWidgetDemoPage(env, botId, workerOrigin) {
  const origin = (workerOrigin || "https://multimedia-ai-bot.info-sakahayang.workers.dev").replace(/\/+$/, "");
  const targetBotId = botId || "main";

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Live Preview Asisten Website AI - Multimediatama</title>
  <style>
    :root {
      --primary: #0284c7;
      --primary-dark: #0369a1;
      --slate-900: #0f172a;
      --slate-800: #1e293b;
      --slate-700: #334155;
      --slate-100: #f1f5f9;
      --slate-50: #f8fafc;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #f8fafc;
      color: #1e293b;
      line-height: 1.6;
    }
    .demo-bar {
      background: #0f172a;
      color: #ffffff;
      padding: 12px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 2px solid #0284c7;
      position: sticky;
      top: 0;
      z-index: 9999;
      box-shadow: 0 4px 12px rgba(0,0,0,0.15);
    }
    .demo-bar-left {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .demo-badge {
      background: #0284c7;
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 6px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .demo-bar-title {
      font-size: 14px;
      font-weight: 600;
    }
    .demo-btn-copy {
      background: #10b981;
      color: #ffffff;
      border: none;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 6px;
      transition: background 0.2s, transform 0.1s;
    }
    .demo-btn-copy:hover {
      background: #059669;
      transform: translateY(-1px);
    }
    .site-nav {
      background: #ffffff;
      border-bottom: 1px solid #e2e8f0;
      padding: 18px 32px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .site-logo {
      font-size: 20px;
      font-weight: 800;
      color: #0f172a;
      text-decoration: none;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .site-logo span { color: #0284c7; }
    .site-links {
      display: flex;
      gap: 24px;
      list-style: none;
    }
    .site-links a {
      text-decoration: none;
      color: #475569;
      font-weight: 500;
      font-size: 14px;
      transition: color 0.15s;
    }
    .site-links a:hover { color: #0284c7; }
    .hero {
      max-width: 1100px;
      margin: 40px auto;
      padding: 0 24px;
      text-align: center;
    }
    .hero-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: #e0f2fe;
      color: #0369a1;
      padding: 6px 14px;
      border-radius: 20px;
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 20px;
    }
    .hero h1 {
      font-size: 40px;
      font-weight: 800;
      color: #0f172a;
      line-height: 1.25;
      margin-bottom: 16px;
    }
    .hero p {
      font-size: 17px;
      color: #64748b;
      max-width: 720px;
      margin: 0 auto 30px;
    }
    .install-box {
      max-width: 900px;
      margin: 30px auto;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 16px;
      padding: 24px;
      text-align: left;
      box-shadow: 0 10px 25px -5px rgba(0,0,0,0.05);
    }
    .install-box h3 {
      font-size: 17px;
      font-weight: 700;
      margin-bottom: 10px;
      color: #0f172a;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .code-snippet {
      background: #0f172a;
      color: #38bdf8;
      padding: 16px;
      border-radius: 10px;
      font-family: "Courier New", Courier, monospace;
      font-size: 13px;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-all;
      margin: 12px 0;
    }
    .steps-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 16px;
      margin-top: 20px;
    }
    .step-card {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 16px;
    }
    .step-card h4 {
      font-size: 14px;
      font-weight: 700;
      color: #0284c7;
      margin-bottom: 6px;
    }
    .step-card p {
      font-size: 12.5px;
      color: #475569;
    }
    .services-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 24px;
      max-width: 1100px;
      margin: 40px auto;
      padding: 0 24px;
    }
    .service-card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 16px;
      padding: 24px;
      text-align: left;
      transition: transform 0.2s, box-shadow 0.2s;
    }
    .service-card:hover {
      transform: translateY(-4px);
      box-shadow: 0 12px 20px -5px rgba(0,0,0,0.08);
    }
    .service-icon {
      font-size: 32px;
      margin-bottom: 14px;
    }
    .service-card h3 {
      font-size: 18px;
      font-weight: 700;
      margin-bottom: 8px;
      color: #0f172a;
    }
    .service-card p {
      font-size: 13.5px;
      color: #64748b;
    }
    .callout-arrow {
      position: fixed;
      bottom: 95px;
      right: 95px;
      background: #0f172a;
      color: #ffffff;
      padding: 8px 16px;
      border-radius: 20px;
      font-size: 13px;
      font-weight: 600;
      box-shadow: 0 8px 20px rgba(0,0,0,0.25);
      animation: bounceCallout 1.5s infinite;
      z-index: 99999;
      pointer-events: none;
    }
    @keyframes bounceCallout {
      0%, 100% { transform: translateY(0); }
      50% { transform: translateY(-8px); }
    }
  </style>
</head>
<body>

  <div class="demo-bar">
    <div class="demo-bar-left">
      <span class="demo-badge">Live Preview</span>
      <span class="demo-bar-title">Asisten Web AI Aktif di Pojok Kanan Bawah 👉</span>
    </div>
    <button class="demo-btn-copy" onclick="copySnippet()">
      📋 Salin Kode Script Widget
    </button>
  </div>

  <nav class="site-nav">
    <a href="#" class="site-logo">
      <span>🌐</span> Multimediatama<span>.com</span>
    </a>
    <ul class="site-links">
      <li><a href="#layanan">Layanan</a></li>
      <li><a href="#tentang">Tentang Kami</a></li>
      <li><a href="#artikel">Artikel & Blog</a></li>
      <li><a href="#kontak">Hubungi Tim</a></li>
    </ul>
  </nav>

  <section class="hero">
    <div class="hero-badge">✨ Solusi Multimedia Kreatif & Kecerdasan Buatan (AI)</div>
    <h1>Membangun Ekosistem Digital Masa Depan Bersama Multimediatama</h1>
    <p>Kami menghadirkan layanan pembuatan website, produksi konten multimedia kreatif, dan integrasi asisten cerdas AI 24/7 untuk mengembangkan bisnis Anda.</p>
  </section>

  <div class="install-box">
    <h3>⚙️ Cara Memasang Asisten AI Ini di Website Anda:</h3>
    <p style="font-size: 13.5px; color: #475569;">Cukup salin 1 baris kode script di bawah ini dan tempelkan ke website Anda (sebelum penutup tag &lt;/body&gt;):</p>
    
    <div class="code-snippet" id="snippetText">&lt;script src="${origin}/chat-widget.js" data-bot="${targetBotId}" data-color="#0284c7"&gt;&lt;/script&gt;</div>
    
    <div class="steps-grid">
      <div class="step-card">
        <h4>1. WordPress</h4>
        <p>Gunakan plugin <em>"Insert Headers and Footers"</em> atau edit <code>footer.php</code>, lalu tempel kode script sebelum tag <code>&lt;/body&gt;</code>.</p>
      </div>
      <div class="step-card">
        <h4>2. Blogger / Blogspot</h4>
        <p>Buka menu <strong>Tata Letak (Layout)</strong> &rarr; Tambah Gadget <strong>HTML/JavaScript</strong>, lalu simpan kode script di sana.</p>
      </div>
      <div class="step-card">
        <h4>3. Website HTML / Custom</h4>
        <p>Buka file template utama (misal <code>index.html</code>) lalu tempel tepat sebelum tag penutup <code>&lt;/body&gt;</code>.</p>
      </div>
    </div>
  </div>

  <section class="services-grid" id="layanan">
    <div class="service-card">
      <div class="service-icon">🎨</div>
      <h3>Desain & Produksi Multimedia</h3>
      <p>Layanan visual branding profesional, grafis promosi, dan video editing kreatif untuk memperkuat citra bisnis Anda.</p>
    </div>
    <div class="service-card">
      <div class="service-icon">💻</div>
      <h3>Pembuatan Website Modern</h3>
      <p>Pengembangan website responsif, cepat, SEO-friendly, dan siap dikonversikan menjadi mesin penjualan otomatis.</p>
    </div>
    <div class="service-card">
      <div class="service-icon">🤖</div>
      <h3>Integrasi Chatbot AI 24/7</h3>
      <p>Asisten virtual otomatis yang melayani pengunjung website, menjawab pertanyaan, dan mengumpulkan prospek tanpa henti.</p>
    </div>
  </section>

  <div class="callout-arrow">
    👇 Coba klik tombol chat di sini!
  </div>

  <script src="${origin}/chat-widget.js" data-bot="${targetBotId}" data-color="#0284c7"></script>

  <script>
    function copySnippet() {
      var text = document.getElementById("snippetText").innerText;
      navigator.clipboard.writeText(text).then(function() {
        alert("✅ Kode script widget berhasil disalin ke clipboard! Siap ditempel ke website Anda.");
      }).catch(function() {
        alert("Gagal menyalin otomatis. Silakan blok dan salin teks pada kotak hitam.");
      });
    }
  </script>
</body>
</html>`;
}
