#!/bin/sh
# Launch the fork T3 server from its immutable dist-live snapshot.
# Resolving the symlink via readlink -f pins the running Node process to its snapshot
# directory (visible in `ps`), so rebuilding apps/server/dist/ never deletes lazy-loaded
# ESM chunks (like ClaudeAdapter-*.mjs) out from under the running server.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PATH="/opt/homebrew/bin:$PATH"
NODE="${T3_NODE:-/opt/homebrew/bin/node}"
[ -x "$NODE" ] || NODE=$(command -v node)
LIVE="$ROOT/apps/server/dist-live/bin.mjs"
if [ ! -f "$LIVE" ]; then
  sh "$ROOT/scripts/omp-fork-app.sh" stage-server >/dev/null
fi
REAL_ENTRY=$(readlink -f "$LIVE")
exec "$NODE" "$REAL_ENTRY" "$@"
