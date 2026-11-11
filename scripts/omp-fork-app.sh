#!/bin/sh
# Install the fork desktop app and run it on the main T3 data (~/.t3).
#   omp-fork-app.sh install   copy release-fork app to /Applications/T3 Code Fork.app (auto-update off)
#   omp-fork-app.sh switch    stop the fork-main server and the official app, open the fork app
#   omp-fork-app.sh back      quit the fork app, open the official app
#   switch and back first copy settings to ~/.t3/settings-backups (last 10 kept)
# Only one T3 server may own ~/.t3 at a time.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC="$ROOT/release-fork/mac-arm64/T3 Code (Nightly).app"
DEST="/Applications/T3 Code Fork.app"
OFFICIAL="T3 Code (Nightly)"
DOMAIN="gui/$(id -u)"

port_busy() { lsof -iTCP:3773 -sTCP:LISTEN -P >/dev/null 2>&1; }
wait_free() { i=0; while port_busy && [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done; }
# Copy settings and keybindings before a switch: a new version may rewrite them. Keep the last 10 copies.
backup_settings() {
  U="$HOME/.t3/userdata"; B="$HOME/.t3/settings-backups/$(date +%Y%m%d-%H%M%S)-$1"
  mkdir -p "$B"
  for f in settings.json keybindings.json client-settings.json desktop-settings.json; do
    [ -f "$U/$f" ] && cp -p "$U/$f" "$B/"
  done
  ls -1d "$HOME/.t3/settings-backups"/*/ 2>/dev/null | sort -r | tail -n +11 | while read -r d; do rm -rf "$d"; done
  echo "Settings copied to $B"
}

case "${1:-}" in
install)
  [ -d "$SRC" ] || { echo "No build at $SRC" >&2; exit 1; }
  pgrep -f "$DEST/Contents/MacOS" >/dev/null && { echo "Quit the fork app first." >&2; exit 1; }
  rm -rf "$DEST"
  ditto "$SRC" "$DEST"
  /usr/libexec/PlistBuddy -c "Delete :LSEnvironment" "$DEST/Contents/Info.plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :LSEnvironment dict" \
    -c "Add :LSEnvironment:T3CODE_DISABLE_AUTO_UPDATE string 1" "$DEST/Contents/Info.plist"
  codesign --force --deep --sign - "$DEST" 2>/dev/null
  xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST"
  echo "Installed: $DEST"
  ;;
switch)
  backup_settings switch
  launchctl bootout "$DOMAIN/com.artile.t3code-fork-main" 2>/dev/null || true
  # The desktop app refuses ~/.t3 while another service is set up for it.
  OLD="$HOME/Library/LaunchAgents/com.artile.t3code-fork-main.plist"
  [ -f "$OLD" ] && mv "$OLD" "$OLD.disabled" || true
  pkill -f "$DEST/Contents/MacOS" 2>/dev/null || true
  osascript -e "tell application \"$OFFICIAL\" to quit" >/dev/null 2>&1 || true
  wait_free
  open "$DEST"
  ;;
back)
  backup_settings back
  osascript -e "tell application id \"$(defaults read "$DEST/Contents/Info" CFBundleIdentifier)\" to quit" >/dev/null 2>&1 || true
  pkill -f "$DEST/Contents/MacOS" 2>/dev/null || true
  wait_free
  open -a "/Applications/$OFFICIAL.app"
  ;;
*) echo "Use install, switch or back." >&2; exit 2 ;;
esac
