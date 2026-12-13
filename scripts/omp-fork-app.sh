#!/bin/sh
# Install the fork desktop app and run it on the main T3 data (~/.t3).
#   omp-fork-app.sh install   copy release-fork app to /Applications/Tao Code.app (auto-update off)
#   omp-fork-app.sh switch    stop the fork-main server and the official app, open the fork app
#   omp-fork-app.sh back      quit the fork app, open the official app
#   omp-fork-app.sh server    run the fork server alone under launchd (com.artile.t3code-server),
#                             turn off the app's own server, open the fork app as a client
#   omp-fork-app.sh update    client mode: quit the fork app, install the new build, open it;
#                             the server and its agents keep running
#   switch, back and server first copy settings to ~/.t3/settings-backups (last 10 kept)
# Only one T3 server may own ~/.t3 at a time.
# install signs with $SIGN_IDENTITY: the first "Apple Development" certificate when the keychain
# has one (its TeamID keeps "Always Allow" valid across rebuilds), else "Tinycast Self-Signed"
# (keychain asks once per build), else ad-hoc.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC="$ROOT/release-fork/mac-arm64/T3 Code (Nightly).app"
DEST="/Applications/Tao Code.app"
# The fork's earlier install paths; update removes them.
OLD_DESTS="/Applications/T3 Code Fork.app:/Applications/Teo Code.app"
OFFICIAL="T3 Code (Nightly)"
FORK_BUNDLE_ID="com.artile.t3code.fork"
FORK_NAME="Tao Code"
# Electron finds its helpers as "<CFBundleName> Helper*.app"; the build names them after this.
BUILD_NAME="T3 Code (Nightly)"
DOMAIN="gui/$(id -u)"
# An Apple Development certificate carries a TeamID, so keychain grants survive rebuilds.
APPLE_DEV_IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' | head -n 1)
SIGN_IDENTITY="${SIGN_IDENTITY:-${APPLE_DEV_IDENTITY:-Tinycast Self-Signed}}"
SERVER_LABEL="com.artile.t3code-server"
SERVER_PLIST="$HOME/Library/LaunchAgents/$SERVER_LABEL.plist"
DESKTOP_SETTINGS="$HOME/.t3/userdata/desktop-settings.json"
# launchd jobs start with a bare PATH: add Homebrew for gh, and fall back to its node when the
# version manager's shim cannot run.
PATH="/opt/homebrew/bin:$PATH"
NODE=$(command -v node 2>/dev/null || true)
{ [ -n "$NODE" ] && "$NODE" --version >/dev/null 2>&1; } || NODE=/opt/homebrew/bin/node

port_busy() { lsof -iTCP:3773 -sTCP:LISTEN -P >/dev/null 2>&1; }
wait_free() { i=0; while port_busy && [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done; }
# Turn the desktop app's own server on or off (desktop-settings.json, shared with the official app).
set_local_environment() {
  /usr/bin/python3 - "$DESKTOP_SETTINGS" "$1" <<'PY'
import json, sys, os
path, enabled = sys.argv[1], sys.argv[2] == "on"
data = json.load(open(path)) if os.path.exists(path) else {}
if enabled:
    data.pop("localEnvironmentEnabled", None)
else:
    data["localEnvironmentEnabled"] = False
json.dump(data, open(path, "w"))
PY
}
quit_apps() {
  osascript -e "tell application id \"$FORK_BUNDLE_ID\" to quit" >/dev/null 2>&1 || true
  i=0; while pgrep -f "$DEST/Contents/MacOS" >/dev/null && [ $i -lt 30 ]; do sleep 1; i=$((i + 1)); done
  pkill -f "$DEST/Contents/MacOS" 2>/dev/null || true
  echo "$OLD_DESTS" | tr ':' '\n' | while read -r old; do pkill -f "$old/Contents/MacOS" 2>/dev/null || true; done
}
# macOS shows CFBundleName in the menu bar, and Electron looks for "<CFBundleName> Helper.app".
# Rename the four helpers (bundle, executable, Info.plist) to the fork name so both agree.
rename_helpers() {
  FW="$DEST/Contents/Frameworks"
  for kind in "" " (GPU)" " (Plugin)" " (Renderer)"; do
    old="$FW/$BUILD_NAME Helper$kind.app"; new="$FW/$FORK_NAME Helper$kind.app"
    [ -d "$old" ] || continue
    mv "$old/Contents/MacOS/$BUILD_NAME Helper$kind" "$old/Contents/MacOS/$FORK_NAME Helper$kind"
    plutil -replace CFBundleExecutable -string "$FORK_NAME Helper$kind" "$old/Contents/Info.plist"
    plutil -replace CFBundleName -string "$FORK_NAME Helper$kind" "$old/Contents/Info.plist"
    plutil -remove CFBundleDisplayName "$old/Contents/Info.plist" 2>/dev/null || true
    mv "$old" "$new"
  done
}
write_server_plist() {
  mkdir -p "$ROOT/.t3/service-server"
  cat > "$SERVER_PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$SERVER_LABEL</string>
<key>ProgramArguments</key><array>
<string>/opt/homebrew/bin/node</string><string>$ROOT/apps/server/dist/bin.mjs</string><string>serve</string>
<string>--base-dir</string><string>$HOME/.t3</string>
<string>--port</string><string>3773</string>
<string>--host</string><string>0.0.0.0</string>
<string>--no-browser</string>
</array>
<key>WorkingDirectory</key><string>$ROOT</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>$PATH</string><key>HOME</key><string>$HOME</string><key>LANG</key><string>en_US.UTF-8</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>$ROOT/.t3/service-server/stdout.log</string>
<key>StandardErrorPath</key><string>$ROOT/.t3/service-server/stderr.log</string>
</dict></plist>
PL
}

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
  # SSH routes download t3 of the app's version from upstream releases; refuse any other version.
  BUILD_VERSION=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$SRC/Contents/Info.plist")
  "$NODE" "$ROOT/scripts/fork-desktop-version.ts" check "$BUILD_VERSION" >/dev/null || exit 1
  pgrep -f "$DEST/Contents/MacOS" >/dev/null && { echo "Quit the fork app first." >&2; exit 1; }
  rm -rf "$DEST"
  ditto "$SRC" "$DEST"
  /usr/libexec/PlistBuddy -c "Delete :LSEnvironment" "$DEST/Contents/Info.plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :LSEnvironment dict" \
    -c "Add :LSEnvironment:T3CODE_DISABLE_AUTO_UPDATE string 1" "$DEST/Contents/Info.plist"
  plutil -replace LSEnvironment.T3CODE_DISPLAY_NAME -string "$FORK_NAME" "$DEST/Contents/Info.plist"
  # Own bundle id and name: with the official id, macOS may open or quit the official app instead.
  plutil -replace CFBundleIdentifier -string "$FORK_BUNDLE_ID" "$DEST/Contents/Info.plist"
  rename_helpers
  plutil -replace CFBundleName -string "$FORK_NAME" "$DEST/Contents/Info.plist"
  plutil -replace CFBundleDisplayName -string "$FORK_NAME" "$DEST/Contents/Info.plist"
  if security find-identity -v -p codesigning | grep -q "\"$SIGN_IDENTITY\""; then
    codesign --force --deep --sign "$SIGN_IDENTITY" "$DEST"
  else
    echo "No signing identity \"$SIGN_IDENTITY\"; ad-hoc signature (keychain may ask again)." >&2
    codesign --force --deep --sign - "$DEST" 2>/dev/null
  fi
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
server)
  backup_settings server
  [ -f "$ROOT/apps/server/dist/bin.mjs" ] || { echo "Build the server first (apps/server: vp pack)." >&2; exit 1; }
  quit_apps
  osascript -e "tell application \"$OFFICIAL\" to quit" >/dev/null 2>&1 || true
  wait_free
  set_local_environment off
  write_server_plist
  launchctl bootout "$DOMAIN/$SERVER_LABEL" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$SERVER_PLIST"
  i=0; until port_busy || [ $i -ge 90 ]; do sleep 1; i=$((i + 1)); done
  port_busy && echo "Server is up on :3773" || echo "Server did not start; see $ROOT/.t3/service-server/stderr.log" >&2
  open "$DEST"
  ;;
update)
  [ -d "$SRC" ] || { echo "No build at $SRC" >&2; exit 1; }
  # Check before quitting the app, so a refused build leaves the running app alone.
  BUILD_VERSION=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$SRC/Contents/Info.plist")
  "$NODE" "$ROOT/scripts/fork-desktop-version.ts" check "$BUILD_VERSION" >/dev/null || exit 1
  quit_apps
  # The official app shares the fork's user data and single-instance lock; it must not run.
  osascript -e "tell application id \"com.t3tools.t3code\" to quit" >/dev/null 2>&1 || true
  pkill -f "/Applications/$OFFICIAL.app/Contents/MacOS" 2>/dev/null || true
  echo "$OLD_DESTS" | tr ':' '\n' | while read -r old; do rm -rf "$old"; done
  sh "$0" install
  open "$DEST"
  ;;
back)
  backup_settings back
  launchctl bootout "$DOMAIN/$SERVER_LABEL" 2>/dev/null || true
  set_local_environment on
  osascript -e "tell application id \"$(defaults read "$DEST/Contents/Info" CFBundleIdentifier)\" to quit" >/dev/null 2>&1 || true
  pkill -f "$DEST/Contents/MacOS" 2>/dev/null || true
  wait_free
  open -a "/Applications/$OFFICIAL.app"
  ;;
*) echo "Use install, switch, server, update or back." >&2; exit 2 ;;
esac
