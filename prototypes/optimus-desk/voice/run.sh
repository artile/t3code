#!/bin/sh
# Starts server.py, or agent.py with `run.sh agent`. The ElevenLabs key comes from Infisical and stays in the process environment.
# `exec` and OPTIMUS_DESK_PARENT let the server see the end of the process that started it.
set -eu
export OPTIMUS_DESK_PARENT="$PPID"
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
. "$HOME/.infisical/personal-agents.env" >/dev/null 2>&1
ELEVENLABS_API_KEY="$(infisical secrets get ELEVENLABS_API_KEY --projectId "$INFISICAL_PROJECT_ID" --env dev --plain --silent)"
export ELEVENLABS_API_KEY
exec /opt/homebrew/bin/python3 -B -u "${1:-server}.py"
