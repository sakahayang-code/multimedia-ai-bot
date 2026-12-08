#!/data/data/com.termux/files/usr/bin/bash
# Multimedia AI Bot - Termux Local Recovery Agent installer
# Run from the repository root: bash install-termux.sh

set -Eeuo pipefail

REPO_URL="https://github.com/sakahayang-code/multimedia-ai-bot.git"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
AGENT_DIR="$SCRIPT_DIR/local-agent"
CONFIG_FILE="$AGENT_DIR/config/services.json"
EXAMPLE_CONFIG="$AGENT_DIR/config/services.example.json"
START_AFTER_INSTALL="ask"

log()  { printf '\n[INFO] %s\n' "$*"; }
warn() { printf '\n[PERINGATAN] %s\n' "$*" >&2; }
die()  { printf '\n[ERROR] %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Installer Termux Multimedia AI Bot - Local Recovery Agent

Penggunaan:
  bash install-termux.sh             Instalasi dan tawarkan menjalankan agent
  bash install-termux.sh --start     Instalasi lalu jalankan agent di foreground
  bash install-termux.sh --no-start  Instalasi dan pengujian tanpa menjalankan agent
  bash install-termux.sh --help      Tampilkan bantuan

Catatan:
  - Ini memasang agent pemantau lokal opsional, bukan memindahkan Telegram bot
    atau Gemini dari Cloudflare Workers ke Termux.
  - Agent bersifat read-only; tidak melakukan perbaikan atau restart otomatis.
  - Tidak memasang autostart/background service.
EOF
}

case "${1:-}" in
  --help|-h) usage; exit 0 ;;
  --start) START_AFTER_INSTALL="yes" ;;
  --no-start) START_AFTER_INSTALL="no" ;;
  "") ;;
  *) die "Argumen tidak dikenal: $1. Gunakan --help." ;;
esac

[[ -n "${PREFIX:-}" && "${PREFIX}" == *com.termux* ]] || {
  if ! command -v pkg >/dev/null 2>&1; then
    die "Skrip ini harus dijalankan di aplikasi Termux resmi Android."
  fi
}

command -v pkg >/dev/null 2>&1 || die "Perintah pkg tidak ditemukan. Jalankan dari Termux."

[[ -f "$AGENT_DIR/src/agent.js" ]] || die "Folder local-agent tidak ditemukan. Jalankan skrip dari root repository hasil clone."

log "Memperbarui daftar paket Termux..."
pkg update -y

if ! command -v git >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
  log "Memasang Git dan Node.js..."
  pkg install -y git nodejs
fi

command -v node >/dev/null 2>&1 || die "Node.js gagal dipasang."
command -v npm >/dev/null 2>&1 || die "npm tidak ditemukan setelah pemasangan Node.js."

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if (( NODE_MAJOR < 20 )); then
  die "Agent membutuhkan Node.js 20 atau lebih baru. Versi saat ini: $(node --version). Jalankan pkg upgrade lalu coba lagi."
fi

log "Versi perangkat lunak:"
printf '  Node.js: %s\n' "$(node --version)"
printf '  npm:     %s\n' "$(npm --version)"
printf '  Git:     %s\n' "$(git --version)"

if [[ ! -f "$CONFIG_FILE" ]]; then
  [[ -f "$EXAMPLE_CONFIG" ]] || die "File contoh konfigurasi tidak ditemukan: $EXAMPLE_CONFIG"
  mkdir -p "$(dirname "$CONFIG_FILE")"
  cp "$EXAMPLE_CONFIG" "$CONFIG_FILE"
  log "Konfigurasi awal dibuat: $CONFIG_FILE"
else
  log "Konfigurasi lokal sudah ada; tidak ditimpa: $CONFIG_FILE"
fi

cd "$AGENT_DIR"

log "Memeriksa sintaks agent..."
npm run check

log "Menjalankan pemeriksaan satu kali..."
npm run once

cat <<EOF

============================================================
INSTALASI SELESAI
============================================================
Agent: $AGENT_DIR
Konfigurasi: $CONFIG_FILE

Perintah berikutnya:
  Jalankan terus di terminal : cd "$AGENT_DIR" && npm start
  Tes satu kali              : cd "$AGENT_DIR" && npm run once
  Periksa sintaks            : cd "$AGENT_DIR" && npm run check
  Edit konfigurasi           : nano "$CONFIG_FILE"

Untuk menghentikan agent: tekan CTRL+C.
Konfigurasi lokal tidak akan ditimpa ketika installer dijalankan ulang.
============================================================
EOF

if [[ "$START_AFTER_INSTALL" == "yes" ]]; then
  log "Menjalankan agent di foreground. Tekan CTRL+C untuk berhenti."
  exec npm start
elif [[ "$START_AFTER_INSTALL" == "ask" && -t 0 ]]; then
  printf '\nJalankan agent sekarang di terminal ini? [y/N]: '
  read -r answer
  case "$answer" in
    y|Y|yes|YES)
      log "Menjalankan agent di foreground. Tekan CTRL+C untuk berhenti."
      exec npm start
      ;;
    *)
      log "Agent belum dijalankan. Gunakan perintah npm start saat diperlukan."
      ;;
  esac
else
  log "Mode instalasi tanpa menjalankan agent."
fi
