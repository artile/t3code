#!/bin/sh
# Build the fork web client for the :5733 preview without downtime:
# build into dist-fork-next, swap it in, restart only the preview service (not the desktop app).
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WEB="$ROOT/apps/web"
cd "$WEB"
rm -rf dist-fork-next
T3CODE_SINGLE_ORIGIN_DEV=1 T3CODE_PORT=3773 T3CODE_BUILT_DEV=1 T3CODE_WEB_SOURCEMAP=false \
  "$ROOT/node_modules/.bin/vp" build --outDir dist-fork-next --logLevel warn
rm -rf dist-fork-old
[ -d dist-fork ] && mv dist-fork dist-fork-old
mv dist-fork-next dist-fork
launchctl kickstart -k "gui/$(id -u)/com.artile.t3code-web-dev"
rm -rf dist-fork-old
echo "web build swapped in: $(date +%T)"
