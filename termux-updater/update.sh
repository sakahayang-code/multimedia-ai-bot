#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
APP_DIR="${MULTIMEDIA_AI_HOME:-$HOME/multimedia-ai-bot}"
STATE_DIR="$HOME/.local/state/multimedia-ai-bot/updater"
LOCK_DIR="$STATE_DIR/lock"
REPO_URL="https://github.com/sakahayang-code/multimedia-ai-bot.git"
BRANCH="${MULTIMEDIA_AI_BRANCH:-main}"
mkdir -p "$STATE_DIR" "$HOME/.local/state/multimedia-ai-bot"
exec >>"$HOME/.local/state/multimedia-ai-bot/auto-update.log" 2>&1
log(){ printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
die(){ log "ERROR: $*"; exit 1; }
if ! mkdir "$LOCK_DIR" 2>/dev/null; then log "Siklus updater lain masih berjalan; lewati."; exit 0; fi
trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT
[[ -d "$APP_DIR/.git" ]] || die "Repository tidak ditemukan: $APP_DIR"
ORIGIN="$(git -C "$APP_DIR" remote get-url origin 2>/dev/null)" || die "Remote origin tidak tersedia."
case "$ORIGIN" in "$REPO_URL"|git@github.com:sakahayang-code/multimedia-ai-bot.git) ;; *) die "Remote origin bukan repository resmi; dibatalkan." ;; esac
[[ "$(git -C "$APP_DIR" branch --show-current)" == "$BRANCH" ]] || die "Branch aktif bukan $BRANCH."
# Installer lama membuat dua helper lokal yang memang tidak dilacak Git.
DIRTY=0
while IFS= read -r entry; do
  path="${entry:3}"
  case "$path" in
    termux-auto-clipper/run.sh|termux-auto-clipper/diagnose.sh) ;;
    *) log "Perubahan lokal terdeteksi: $path"; DIRTY=1 ;;
  esac
done < <(git -C "$APP_DIR" status --porcelain)
(( DIRTY == 0 )) || die "Working tree memiliki perubahan lokal; tidak akan menimpa file."
if pgrep -f "$APP_DIR/termux-auto-clipper/worker.py" >/dev/null 2>&1; then
  log "Auto Clipper sedang aktif; update ditunda."
  exit 0
fi
git -C "$APP_DIR" fetch --quiet --prune origin "$BRANCH" || die "Fetch GitHub gagal."
OLD_SHA="$(git -C "$APP_DIR" rev-parse HEAD)"
NEW_SHA="$(git -C "$APP_DIR" rev-parse "origin/$BRANCH")"
[[ "$OLD_SHA" != "$NEW_SHA" ]] || { log "Sudah terbaru ($OLD_SHA)."; exit 0; }
git -C "$APP_DIR" merge-base --is-ancestor "$OLD_SHA" "$NEW_SHA" || die "Bukan fast-forward; update dibatalkan."
log "Update tersedia: $OLD_SHA -> $NEW_SHA"
printf '%s\n' "$OLD_SHA" > "$STATE_DIR/last-good"
git -C "$APP_DIR" merge --ff-only "$NEW_SHA" || die "Fast-forward gagal."
rollback(){ log "Validasi gagal ($1); rollback ke $OLD_SHA."; git -C "$APP_DIR" reset --hard "$OLD_SHA" || log "ERROR: rollback git gagal."; exit 1; }
if ! git -C "$APP_DIR" diff --quiet "$OLD_SHA" "$NEW_SHA" -- whatsapp-gateway/package.json whatsapp-gateway/package-lock.json; then
  (cd "$APP_DIR/whatsapp-gateway" && npm install --omit=dev --no-package-lock) || rollback "npm install Gateway"
fi
if ! git -C "$APP_DIR" diff --quiet "$OLD_SHA" "$NEW_SHA" -- local-agent/package.json local-agent/package-lock.json; then
  (cd "$APP_DIR/local-agent" && npm install --omit=dev --no-package-lock) || rollback "npm install Local Agent"
fi
if ! git -C "$APP_DIR" diff --quiet "$OLD_SHA" "$NEW_SHA" -- termux-auto-clipper/requirements.txt && [[ -f "$APP_DIR/termux-auto-clipper/requirements.txt" ]]; then
  python -m pip install -r "$APP_DIR/termux-auto-clipper/requirements.txt" || rollback "pip Auto Clipper"
fi
[[ ! -f "$APP_DIR/whatsapp-gateway/index.js" ]] || node --check "$APP_DIR/whatsapp-gateway/index.js" || rollback "syntax Gateway"
[[ ! -f "$APP_DIR/local-agent/src/agent.js" ]] || node --check "$APP_DIR/local-agent/src/agent.js" || rollback "syntax Local Agent"
[[ ! -f "$APP_DIR/termux-auto-clipper/worker.py" ]] || python -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())' "$APP_DIR/termux-auto-clipper/worker.py" || rollback "syntax Auto Clipper"
printf '%s\n' "$NEW_SHA" > "$STATE_DIR/last-good"
log "Source berhasil diperbarui; pemeriksaan sintaks lulus."
# Restart hanya aplikasi yang memang terdaftar sebagai service runit.
if command -v sv >/dev/null 2>&1 && [[ -d "$PREFIX/var/service" ]]; then
  count=0
  for service_dir in "$PREFIX"/var/service/*; do
    [[ -d "$service_dir" ]] || continue
    name="${service_dir##*/}"
    case "$name" in multimedia-ai-updater|termux-services) continue ;; esac
    case "$name" in
      *bot*|*gateway*|*clipper*|*cctv*|*agent*)
        if sv restart "$name" >/dev/null 2>&1; then log "Service direstart: $name"; count=$((count+1)); else log "PERINGATAN: restart gagal: $name"; fi ;;
    esac
  done
  log "Service aplikasi direstart: $count"
fi
