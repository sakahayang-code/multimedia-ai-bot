#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

REPO_URL="https://github.com/sakahayang-code/multimedia-ai-bot.git"
APP_DIR="$HOME/multimedia-ai-bot"
CONFIG_DIR="$HOME/.config/multimedia-ai-bot"
CONFIG_FILE="$CONFIG_DIR/clipper.env"

echo ""
echo "=============================================="
echo "  AI AUTO CLIPPER - TERMUX INSTALLER"
echo "=============================================="

if ! command -v pkg >/dev/null 2>&1; then
  echo "ERROR: Script ini hanya untuk Termux Android."
  exit 1
fi

pkg update -y
pkg install -y python git ffmpeg curl deno

if [ -d "$APP_DIR/.git" ]; then
  echo "[1/5] Memperbarui repository..."
  git -C "$APP_DIR" pull --ff-only
else
  echo "[1/5] Mengunduh repository..."
  git clone --depth 1 "$REPO_URL" "$APP_DIR"
fi

CLIPPER_DIR="$APP_DIR/termux-auto-clipper"
if [ ! -f "$CLIPPER_DIR/worker.py" ]; then
  echo "ERROR: worker.py tidak ditemukan di $CLIPPER_DIR"
  exit 1
fi

echo "[2/5] Memasang yt-dlp..."
python -m pip install --upgrade "yt-dlp[default]"

mkdir -p "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR"

if [ -f "$CONFIG_FILE" ]; then
  echo "Konfigurasi lama ditemukan: $CONFIG_FILE"
  read -r -p "Timpa konfigurasi lama? [y/N] " REPLACE
  case "$REPLACE" in y|Y|yes|YES) ;; *) echo "Konfigurasi lama dipertahankan."; REPLACE="no";; esac
else
  REPLACE="yes"
fi

if [ "$REPLACE" != "no" ]; then
  echo ""
  echo "Masukkan URL Worker Cloudflare yang SUDAH di-deploy."
  read -r -p "CLIPPER_WORKER_URL: " WORKER_URL
  case "$WORKER_URL" in https://*) ;; *) echo "ERROR: URL harus diawali https://"; exit 1;; esac
  WORKER_URL="${WORKER_URL%/}"

  read -r -s -p "CLIPPER_AGENT_TOKEN: " AGENT_TOKEN; echo
  read -r -s -p "GEMINI_API_KEY: " GEMINI_KEY; echo
  read -r -s -p "TELEGRAM_BOT_TOKEN: " TELEGRAM_TOKEN; echo
  read -r -p "Path file cookies YouTube (opsional, Enter untuk melewati): " YTDLP_COOKIES_FILE

  for pair in "CLIPPER_AGENT_TOKEN:$AGENT_TOKEN" "GEMINI_API_KEY:$GEMINI_KEY" "TELEGRAM_BOT_TOKEN:$TELEGRAM_TOKEN"; do
    if [ -z "${pair#*:}" ]; then echo "ERROR: Semua token wajib diisi."; exit 1; fi
  done

  umask 077
  {
    printf 'export CLIPPER_WORKER_URL=%q\n' "$WORKER_URL"
    printf 'export CLIPPER_AGENT_TOKEN=%q\n' "$AGENT_TOKEN"
    printf 'export GEMINI_API_KEY=%q\n' "$GEMINI_KEY"
    printf 'export TELEGRAM_BOT_TOKEN=%q\n' "$TELEGRAM_TOKEN"
    printf 'export GEMINI_MODEL=%q\n' "gemini-3.5-flash-lite"
    printf 'export YTDLP_COOKIES_FILE=%q\\n' "$YTDLP_COOKIES_FILE"
  } > "$CONFIG_FILE"
  chmod 600 "$CONFIG_FILE"
  unset AGENT_TOKEN GEMINI_KEY TELEGRAM_TOKEN YTDLP_COOKIES_FILE
fi

cat > "$CLIPPER_DIR/run.sh" <<'RUNNER'
#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
CONFIG_FILE="$HOME/.config/multimedia-ai-bot/clipper.env"
if [ ! -f "$CONFIG_FILE" ]; then
  echo "Konfigurasi tidak ditemukan. Jalankan installer lagi."
  exit 1
fi
chmod 600 "$CONFIG_FILE"
# File ini dibuat oleh installer dari input lokal pengguna.
source "$CONFIG_FILE"
cd "$HOME/multimedia-ai-bot/termux-auto-clipper"
python diagnose.py
echo ""
echo "Menjalankan worker. Tekan Ctrl+C untuk berhenti."
termux-wake-lock 2>/dev/null || true
exec python worker.py
RUNNER
chmod 700 "$CLIPPER_DIR/run.sh"

cat > "$CLIPPER_DIR/diagnose.sh" <<'DIAG'
#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
CONFIG_FILE="$HOME/.config/multimedia-ai-bot/clipper.env"
if [ ! -f "$CONFIG_FILE" ]; then echo "Konfigurasi belum dibuat. Jalankan installer."; exit 1; fi
source "$CONFIG_FILE"
cd "$HOME/multimedia-ai-bot/termux-auto-clipper"
exec python diagnose.py
DIAG
chmod 700 "$CLIPPER_DIR/diagnose.sh"

echo "[3/5] Memeriksa instalasi lokal..."
python --version
ffmpeg -version | head -n 1
ffprobe -version | head -n 1
yt-dlp --version
deno --version
python -c 'import importlib.metadata as m; print("yt-dlp-ejs", m.version("yt-dlp-ejs"))'

echo "[4/5] Installer dan konfigurasi selesai."
echo "File rahasia disimpan lokal di: $CONFIG_FILE"
echo "Izin direktori: 700; izin file konfigurasi: 600."
echo "Jangan unggah atau bagikan file konfigurasi tersebut."

echo "[5/5] Langkah berikutnya:"
echo "  Jalankan diagnostik : bash $CLIPPER_DIR/diagnose.sh"
echo "  Jalankan Auto Clipper: bash $CLIPPER_DIR/run.sh"
