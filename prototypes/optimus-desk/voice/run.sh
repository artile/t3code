#!/bin/sh
# Starts server.ts (or bundled server.js), or agent/check with `run.sh agent`.
# The ElevenLabs key comes from Infisical and stays in the process environment.
# `exec` and OPTIMUS_DESK_PARENT let the server see the end of the process that started it.
set -eu
export OPTIMUS_DESK_PARENT="$PPID"
cd "$(dirname "$0")"
export PATH="$HOME/.bun/bin:$HOME/.local/share/mise/shims:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
case "${1:-server}" in
  server|agent|check) target="${1:-server}" ;;
  *) echo "voice: unknown target: ${1:-}" >&2; exit 2 ;;
esac
. "$HOME/.infisical/personal-agents.env" >/dev/null 2>&1
ELEVENLABS_API_KEY="$(infisical secrets get ELEVENLABS_API_KEY --projectId "$INFISICAL_PROJECT_ID" --env dev --plain --silent)"
export ELEVENLABS_API_KEY
if [ -f "${target}.ts" ]; then
  script="${target}.ts"
elif [ -f "${target}.js" ]; then
  script="${target}.js"
else
  echo "voice: missing ${target}.ts or ${target}.js" >&2
  exit 1
fi
exec bun run "$script"
