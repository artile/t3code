#!/bin/sh
# `pnpm proto:up`: start proto detached in its own session, so an agent turn ending never kills it.
# PID and log live in <repo>/.scratch/proto/. Stop with `pnpm proto:down`.
set -eu
web=$(cd "$(dirname "$0")/.." && pwd)
dir="$web/../../.scratch/proto"
mkdir -p "$dir"
pidfile="$dir/proto.pid"
log="$dir/proto.log"
if [ -f "$pidfile" ] && kill -0 "$(cat "$pidfile")" 2>/dev/null; then
  echo "[proto] already running (pid $(cat "$pidfile")); log $log"
  grep -m1 '\[proto\] ready' "$log" || true
  exit 0
fi
cd "$web"
setsid nohup node proto/serve.ts >"$log" 2>&1 </dev/null &
echo $! >"$pidfile"
i=0
while [ $i -lt 120 ]; do
  if grep -q '\[proto\] ready' "$log"; then
    grep '\[proto\]' "$log"
    echo "[proto] pid $(cat "$pidfile"); log $log"
    exit 0
  fi
  if ! kill -0 "$(cat "$pidfile")" 2>/dev/null; then
    cat "$log"
    echo "[proto] failed to start"
    rm -f "$pidfile"
    exit 1
  fi
  sleep 0.5
  i=$((i + 1))
done
echo "[proto] not ready after 60s; log $log"
exit 1
