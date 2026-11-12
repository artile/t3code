#!/bin/sh
# Publish the fork frontend to the live server and the :5733 preview without restarting the server.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WEB="$ROOT/apps/web"
cd "$WEB"
rm -rf dist-fork-next
T3CODE_SINGLE_ORIGIN_DEV=1 T3CODE_PORT=3773 T3CODE_BUILT_DEV=1 T3CODE_WEB_SOURCEMAP=false \
  "$ROOT/node_modules/.bin/vp" build --outDir dist-fork-next --logLevel warn

# Keep old hashed assets for open clients; publish index.html only after its assets are present.
/usr/bin/python3 - "$WEB/dist-fork-next" "$WEB/dist" "$WEB/dist-fork" "$ROOT/apps/server/dist/client" <<'PY'
from pathlib import Path
import os
import shutil
import sys

source = Path(sys.argv[1])
assert (source / "index.html").is_file()
files = [file for file in source.rglob("*") if file.is_file()]
for target_name in sys.argv[2:]:
    target = Path(target_name)
    target.mkdir(parents=True, exist_ok=True)
    previous = target / "index.html"
    if previous.exists():
        shutil.copy2(previous, target / "index.previous.html")
    for file in sorted(files, key=lambda file: file.name == "index.html"):
        destination = target / file.relative_to(source)
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_name(destination.name + ".next")
        shutil.copy2(file, temporary)
        os.replace(temporary, destination)
    print(f"Frontend published: {target}")
PY
rm -rf dist-fork-next
launchctl kickstart -k "gui/$(id -u)/com.artile.t3code-web-dev"
echo "web build published: $(date +%T)"
