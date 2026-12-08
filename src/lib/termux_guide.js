import { sendText } from "./telegram.js";

const SECTIONS = {
  install: {
    title: "📦 INSTALASI HP BARU",
    body:
      "1. Perbarui Termux dan pasang kebutuhan:\\n\\n" +
      "```bash\\npkg update && pkg upgrade -y\\npkg install -y git nodejs gh nano\\nnode --version\\n```\\n\\n" +
      "2. Login GitHub (akun harus punya akses ke repository privat):\\n\\n" +
      "```bash\\ngh auth login\\ngh auth status\\n```\\n\\n" +
      "3. Clone repository:\\n\\n" +
      "```bash\\nmkdir -p ~/Multimediatama\\ncd ~/Multimediatama\\ngh repo clone sakahayang-code/multimedia-ai-bot\\ncd multimedia-ai-bot\\n```\\n\\n" +
      "4. Jalankan installer (tersedia setelah PR installer di-merge ke main):\\n\\n" +
      "```bash\\nbash install-termux.sh\\n```\\n\\n" +
      "Pilih login GitHub melalui browser/kode yang ditampilkan Termux. Jangan bagikan kode atau token autentikasi."
  },
  run: {
    title: "▶️ MENJALANKAN AGENT",
    body:
      "Jalankan agent pemantau lokal:\\n\\n" +
      "```bash\\ncd ~/Multimediatama/multimedia-ai-bot/local-agent\\nnpm start\\n```\\n\\n" +
      "Tes satu kali:\\n\\n" +
      "```bash\\nnpm run once\\n```\\n\\n" +
      "Periksa sintaks:\\n\\n" +
      "```bash\\nnpm run check\\n```\\n\\n" +
      "Hentikan agent dengan CTRL+C. Untuk pengujian awal, biarkan Termux terbuka."
  },
  update: {
    title: "🔄 MEMPERBARUI KODE",
    body:
      "Perintah ini mengambil versi terbaru dari branch main. Simpan perubahan lokal sebelum update.\\n\\n" +
      "```bash\\ncd ~/Multimediatama/multimedia-ai-bot\\ngit pull origin main\\ncd local-agent\\nnpm run check\\nnpm run once\\nnpm start\\n```"
  },
  config: {
    title: "⚙️ KONFIGURASI AGENT",
    body:
      "Buka konfigurasi layanan yang dipantau:\\n\\n" +
      "```bash\\nnano ~/Multimediatama/multimedia-ai-bot/local-agent/config/services.json\\n```\\n\\n" +
      "File ini tidak boleh berisi token/API key/password. Konfigurasi contoh memantau TCP 127.0.0.1:3000; sesuaikan dengan layanan yang benar-benar ada di HP. Jangan hapus konfigurasi lokal saat memperbarui kode."
  },
  status: {
    title: "🩺 DIAGNOSTIK TERMUX",
    body:
      "```bash\\necho '=== VERSI ==='\\nnode --version\\nnpm --version\\ngit --version\\necho '=== GITHUB LOGIN ==='\\ngh auth status\\necho '=== REPOSITORY ==='\\ncd ~/Multimediatama/multimedia-ai-bot && git status -sb\\necho '=== AGENT ==='\\ncd local-agent && npm run check && npm run once\\n```"
  }
};

const MENU_KEYBOARD = [
  [
    { text: "📦 Instalasi HP Baru", callback_data: "termux_install" },
    { text: "▶️ Jalankan Agent", callback_data: "termux_run" }
  ],
  [
    { text: "🔄 Perbarui Agent", callback_data: "termux_update" },
    { text: "⚙️ Konfigurasi", callback_data: "termux_config" }
  ],
  [
    { text: "🩺 Diagnosa", callback_data: "termux_status" }
  ],
  [
    { text: "⬅️ Menu Utama", callback_data: "menu_home" }
  ]
];

const BACK_KEYBOARD = {
  inline_keyboard: [
    [
      { text: "📱 Menu Termux", callback_data: "termux_menu" },
      { text: "🏠 Menu Utama", callback_data: "menu_home" }
    ]
  ]
};

export async function handleTermuxCommand(env, chatId, text, admin) {
  if (!admin) {
    await sendText(env, chatId, "⚠️ Fitur pengelolaan Termux ini khusus administrator.");
    return;
  }

  const args = String(text || "").trim().split(/\\s+/);
  const sub = (args[1] || "menu").toLowerCase();
  const aliases = {
    install: "install", instalasi: "install", pasang: "install", baru: "install",
    run: "run", start: "run", jalan: "run", mulai: "run",
    update: "update", perbarui: "update",
    config: "config", konfigurasi: "config",
    status: "status", cek: "status", diagnosa: "status",
    menu: "menu", kembali: "menu"
  };
  const key = aliases[sub];

  if (key && key !== "menu") {
    const item = SECTIONS[key];
    await sendText(env, chatId, item.title + "\\n\\n" + item.body, {
      parse_mode: "Markdown",
      reply_markup: BACK_KEYBOARD
    });
    return;
  }

  const menu =
    "📱 *PUSAT PENGELOLAAN TERMUX MULTIMEDIATAMA*\\n\\n" +
    "Pilih salah satu tombol di bawah. Setiap pilihan menampilkan instruksi dan kode yang siap disalin ke aplikasi Termux.\\n\\n" +
    "Catatan: bot Telegram utama tetap berjalan di Cloudflare Workers. Termux hanya menjalankan Local Recovery Agent opsional yang saat ini bersifat read-only; tidak melakukan restart atau perbaikan otomatis.\\n\\n" +
    "Installer `install-termux.sh` tersedia di branch main setelah Pull Request installer disetujui dan di-merge.";
  await sendText(env, chatId, menu, {
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: MENU_KEYBOARD }
  });
}
