#!/usr/bin/env python3
"""Fork: how the models of this machine's T3 were used, for the weekly check of replacement groups.

Read-only. Prints runs, failures and the last day per model, and where threads went after a
failure. Run it on another machine with: ssh <host> python3 - [days] < scripts/omp-fork-model-usage.py
"""
import collections
import datetime
import json
import os
import sqlite3
import sys

days = int(sys.argv[1]) if len(sys.argv) > 1 else 7
since = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)).isoformat()
path = os.path.expanduser("~/.t3/userdata/statev2.sqlite")
db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
runs = collections.defaultdict(lambda: [0, 0, ""])
moves = collections.Counter()
last = {}
for thread, status, requested, payload in db.execute(
    "SELECT thread_id, status, requested_at, payload_json FROM orchestration_v2_projection_runs"
    " WHERE requested_at >= ? ORDER BY thread_id, ordinal",
    (since,),
):
    run = json.loads(payload)
    selection = run.get("modelSelection") or {}
    model = f"{selection.get('instanceId')}/{selection.get('model')}"
    row = runs[model]
    row[0] += 1
    row[1] += status == "failed"
    row[2] = max(row[2], requested[:10])
    before = last.get(thread)
    if before and before[0] != model and before[1] == "failed":
        automatic = str(run.get("userMessageId", "")).startswith("model-fallback:")
        moves[(before[0], model, "automatic" if automatic else "by hand")] += 1
    last[thread] = (model, status)
print(f"# last {days} days: runs, failed, last day, model")
for model, (count, failed, day) in sorted(runs.items(), key=lambda item: -item[1][0]):
    print(f"{count:6} {failed:4} {day} {model}")
print("# after a failure the thread went")
for (source, target, how), count in moves.most_common(20):
    print(f"{count:4} {source} -> {target} ({how})")
settings = json.load(open(os.path.expanduser("~/.t3/userdata/settings.json")))
print("# groups", json.dumps(settings.get("modelFallbackGroups", [])))
