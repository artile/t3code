#!/bin/sh
# `pnpm proto:down`: stop the proto server proto:up started (its own session, by recorded PID).
set -eu
web=$(cd "$(dirname "$0")/.." && pwd)
pidfile="$web/../../.scratch/proto/proto.pid"
if [ ! -f "$pidfile" ]; then
  echo "[proto] not running"
  exit 0
fi
pid=$(cat "$pidfile")
if kill -0 "$pid" 2>/dev/null; then
  # setsid made the server its own process group; stop the whole group.
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid"
  echo "[proto] stopped pid $pid"
else
  echo "[proto] pid $pid was not running"
fi
rm -f "$pidfile"
