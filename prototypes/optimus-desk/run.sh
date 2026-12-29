#!/bin/sh
# What launchd runs, from an installed release. The ElevenLabs key is not here: voice/run.sh gets it.
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
exec /opt/homebrew/bin/node server.mjs
