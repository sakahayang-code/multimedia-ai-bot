#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
APP_DIR="${MULTIMEDIA_AI_HOME:-$HOME/multimedia-ai-bot}"
SERVICE_NAME="multimedia-ai-updater"
SERVICE_DIR="$PREFIX/var/service/$SERVICE_NAME"
[[ "${PREFIX:-}" == *com.termux* ]] || { echo "Jalankan dari Termux."; exit 1; }
[[ -d "$APP_DIR/.git" ]] || { echo "Repository tidak ditemukan: $APP_DIR"; exit 1; }
pkg install -y git termux-services
mkdir -p "$SERVICE_DIR" "$HOME/.local/state/multimedia-ai-bot/updater"
cp "$APP_DIR/termux-updater/service/run" "$SERVICE_DIR/run"
chmod 700 "$SERVICE_DIR/run"
if command -v sv-enable >/dev/null 2>&1; then sv-enable "$SERVICE_NAME"; else ln -sfn "$SERVICE_DIR" "$PREFIX/var/service/$SERVICE_NAME"; fi
command -v sv >/dev/null 2>&1 && sv up "$SERVICE_NAME" || true
# Termux:Boot invokes this script at Android startup if the companion app is installed.
BOOT_DIR="$HOME/.termux/boot"
mkdir -p "$BOOT_DIR"
cat > "$BOOT_DIR/10-multimedia-ai-services" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/sh
. "$PREFIX/etc/profile.d/start-services.sh"
BOOT
chmod 700 "$BOOT_DIR/10-multimedia-ai-services"
echo "Auto-updater aktif: pemeriksaan setiap 5 menit."
echo "Log: $HOME/.local/state/multimedia-ai-bot/auto-update.log"
echo "Pasang Termux:Boot dari sumber yang sama agar layanan aktif kembali setelah reboot."
