#!/usr/bin/env python3
"""Fork: print a waterfall for each thread open.

Reads the server trace (server.trace.ndjson and its rotated copies) and
event-loop-stalls.ndjson. For each client span `web.thread.open` it prints the
client phases, the server spans of the thread's snapshot subscription, the
slowest SQLite spans in that server trace, and the stalls that overlap the open.

The server starts each RPC as a new root trace, so the client and server spans
do not share a trace id. The script joins them by thread id and time.

When the trace holds no client spans (an app from before the fork tracer), it
prints the server side of each thread subscription only.

Usage:
  scripts/trace-thread-open.py [--last N] [--thread ID] [--logs-dir DIR]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime
from urllib.parse import unquote

SUBSCRIBE_SPAN = "ws.orchestrationV2.subscribeThread"
THREAD_ATTRIBUTE = "orchestration_v2.thread_id"
CLIENT_SPAN = "web.thread.open"
# A subscription can start a little before the client span: the route resolves after the click.
JOIN_SLACK_NS = 2_000_000_000
SERVER_ONLY_WINDOW_NS = 3_000_000_000
TOP_SQL = 5
BAR_WIDTH = 40


def trace_files(logs_dir: str) -> list[str]:
    base = os.path.join(logs_dir, "server.trace.ndjson")
    files = [base] + [f"{base}.{index}" for index in range(1, 11)]
    return [path for path in files if os.path.exists(path)]


def read_records(files: list[str], needles: tuple[str, ...]):
    for path in files:
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if not any(needle in line for needle in needles):
                    continue
                try:
                    yield json.loads(line)
                except json.JSONDecodeError:
                    continue


def start_ns(record: dict) -> int:
    return int(record["startTimeUnixNano"])


def end_ns(record: dict) -> int:
    return int(record.get("endTimeUnixNano") or start_ns(record) + record["durationMs"] * 1e6)


def read_stalls(logs_dir: str) -> list[tuple[int, int, dict]]:
    path = os.path.join(logs_dir, "event-loop-stalls.ndjson")
    if not os.path.exists(path):
        return []
    stalls = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            try:
                stall = json.loads(line)
                at = datetime.fromisoformat(stall["time"].replace("Z", "+00:00"))
            except (json.JSONDecodeError, KeyError, ValueError):
                continue
            end = int(at.timestamp() * 1e9)
            # The monitor logs a stall when its sample ends; the stall ran before it.
            stalls.append((end - int(stall.get("delayMaxMs", 0) * 1e6), end, stall))
    return stalls


def clock(ns: int) -> str:
    return datetime.fromtimestamp(ns / 1e9).strftime("%H:%M:%S.%f")[:-3]


def bar(start: int, end: int, origin: int, total: int) -> str:
    if total <= 0:
        return ""
    left = max(0, min(BAR_WIDTH, round((start - origin) / total * BAR_WIDTH)))
    right = max(left + 1, min(BAR_WIDTH, round((end - origin) / total * BAR_WIDTH)))
    return " " * left + "█" * (right - left) + " " * (BAR_WIDTH - right)


def row(label: str, start: int, end: int, origin: int, total: int, note: str = "") -> str:
    offset = (start - origin) / 1e6
    duration = (end - start) / 1e6
    return f"  {offset:>8.1f}ms {duration:>8.1f}ms |{bar(start, end, origin, total)}| {label} {note}".rstrip()


def same_thread(left: object, right: object) -> bool:
    return isinstance(left, str) and isinstance(right, str) and unquote(left) == unquote(right)


def server_subscriptions(files: list[str]) -> list[dict]:
    return [
        record
        for record in read_records(files, (f'"name":"{SUBSCRIBE_SPAN}"',))
        if record.get("name") == SUBSCRIBE_SPAN
    ]


def server_trace(files: list[str], trace_ids: set[str]) -> dict[str, list[dict]]:
    by_trace: dict[str, list[dict]] = {trace_id: [] for trace_id in trace_ids}
    if not trace_ids:
        return by_trace
    needles = tuple(f'"traceId":"{trace_id}"' for trace_id in trace_ids)
    for record in read_records(files, needles):
        if record.get("traceId") in by_trace:
            by_trace[record["traceId"]].append(record)
    return by_trace


def print_server(spans: list[dict], origin: int, total: int, window: tuple[int, int]) -> None:
    window_spans = [span for span in spans if window[0] <= start_ns(span) <= window[1]]
    by_id = {span["spanId"]: span for span in window_spans}

    def depth(span: dict) -> int:
        level, parent = 0, span.get("parentSpanId")
        while parent in by_id and level < 12:
            level, parent = level + 1, by_id[parent].get("parentSpanId")
        return level

    is_sql = lambda span: span["attributes"].get("db.system.name") == "sqlite" or span[
        "name"
    ].startswith(("sql", "sqlite"))
    for span in sorted(window_spans, key=start_ns):
        if is_sql(span):
            continue
        label = "  " * depth(span) + span["name"]
        print(row(label, start_ns(span), end_ns(span), origin, total))
    sql = sorted((span for span in window_spans if is_sql(span)), key=lambda s: -s["durationMs"])
    if sql:
        print(f"  top sqlite spans ({len(sql)} in window):")
        for span in sql[:TOP_SQL]:
            attributes = span["attributes"]
            detail = " ".join(
                f"{key.split('.')[-1]}={attributes[key]}"
                for key in ("db.connection", "db.lock_wait_ms", "db.client.connection.wait_time_ms")
                if key in attributes
            )
            statement = str(attributes.get("db.query.text") or attributes.get("db.statement") or "")
            note = (detail + " " + " ".join(statement.split())[:80]).strip()
            print(row(span["name"], start_ns(span), end_ns(span), origin, total, note))


def print_stalls(stalls, window: tuple[int, int], origin: int, total: int) -> None:
    overlapping = [stall for stall in stalls if stall[0] <= window[1] and stall[1] >= window[0]]
    if not overlapping:
        print("  event-loop stalls: none")
        return
    print("  event-loop stalls:")
    for start, end, stall in overlapping:
        note = f"util={stall.get('utilization')} rss={stall.get('rssMb')}MB"
        print(row("stall", start, end, origin, total, note))


def print_client_open(open_span: dict, children: list[dict], subscriptions, files, stalls) -> None:
    attributes = open_span["attributes"]
    thread_id = attributes.get("thread_open.thread_id", "?")
    origin, finish = start_ns(open_span), end_ns(open_span)
    matches = [
        span
        for span in subscriptions
        if same_thread(span["attributes"].get(THREAD_ATTRIBUTE), thread_id)
        and origin - JOIN_SLACK_NS <= start_ns(span) <= finish
    ]
    window_start = min([origin] + [start_ns(span) for span in matches])
    window_end = max([finish] + [end_ns(span) for span in matches])
    total = window_end - window_start
    print(
        f"\n== {clock(origin)} thread {thread_id}  {open_span['durationMs']:.0f}ms "
        f"({attributes.get('thread_open.end_reason')}), rows={attributes.get('thread_open.row_count')} "
        f"html frames={attributes.get('thread_open.html_frame_count')} "
        f"mounts={attributes.get('thread_open.html_frame_mounts')} "
        f"remounts={attributes.get('thread_open.html_frame_remounts')}"
    )
    print("  client phases:")
    print(row(CLIENT_SPAN, origin, finish, window_start, total))
    for event in sorted(open_span.get("events", []), key=lambda e: int(e["timeUnixNano"])):
        at = int(event["timeUnixNano"])
        print(row(f"· {event['name']}", at, at, window_start, total))
    for child in sorted(children, key=start_ns):
        note = ""
        if child["name"].endswith("html_frame"):
            child_attributes = child["attributes"]
            note = (
                f"{child_attributes.get('html_render.attachment_id')} "
                f"{child_attributes.get('html_render.outcome')} "
                f"mounts={child_attributes.get('html_render.mounts')} "
                f"retries={child_attributes.get('html_render.retries')}"
            )
        print(row(child["name"].removeprefix("web.thread.open."), start_ns(child), end_ns(child), window_start, total, note))
    if not matches:
        print("  server: no subscribeThread span for this thread in the window")
    else:
        print("  server:")
        traces = server_trace(files, {span["traceId"] for span in matches})
        for span in matches:
            print_server(traces[span["traceId"]], window_start, total, (window_start, window_end))
    print_stalls(stalls, (window_start, window_end), window_start, total)


def print_server_only(subscription: dict, files, stalls) -> None:
    thread_id = subscription["attributes"].get(THREAD_ATTRIBUTE, "?")
    origin = start_ns(subscription)
    window = (origin, max(end_ns(subscription), origin + SERVER_ONLY_WINDOW_NS))
    spans = server_trace(files, {subscription["traceId"]})[subscription["traceId"]]
    in_window = [end_ns(span) for span in spans if origin <= start_ns(span) <= window[1]]
    finish = min(max([end_ns(subscription)] + in_window), window[1])
    total = max(finish - origin, 1)
    print(f"\n== {clock(origin)} thread {thread_id}  server only, {subscription['durationMs']:.0f}ms")
    print_server(spans, origin, total, (origin, window[1]))
    print_stalls(stalls, (origin, finish), origin, total)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--last", type=int, default=5, help="show the last N opens (default 5)")
    parser.add_argument("--thread", help="only opens of this thread id")
    parser.add_argument(
        "--logs-dir",
        default=os.path.expanduser("~/.t3/userdata/logs"),
        help="directory with server.trace.ndjson (default ~/.t3/userdata/logs)",
    )
    args = parser.parse_args()

    files = trace_files(args.logs_dir)
    if not files:
        print(f"no server.trace.ndjson in {args.logs_dir}", file=sys.stderr)
        return 1
    stalls = read_stalls(args.logs_dir)
    client = [
        record
        for record in read_records(files, (f'"name":"{CLIENT_SPAN}',))
        if record.get("type") == "otlp-span" and record.get("name", "").startswith(CLIENT_SPAN)
    ]
    opens = [record for record in client if record["name"] == CLIENT_SPAN]
    if args.thread:
        opens = [o for o in opens if same_thread(o["attributes"].get("thread_open.thread_id"), args.thread)]
    opens = sorted(opens, key=start_ns)[-args.last :]
    subscriptions = server_subscriptions(files)

    if opens:
        children_by_parent: dict[str, list[dict]] = {}
        for record in client:
            if record["name"] != CLIENT_SPAN and record.get("parentSpanId"):
                children_by_parent.setdefault(record["parentSpanId"], []).append(record)
        for open_span in opens:
            print_client_open(
                open_span, children_by_parent.get(open_span["spanId"], []), subscriptions, files, stalls
            )
        return 0

    print("no web.thread.open spans; showing server subscriptions only")
    if args.thread:
        subscriptions = [
            s for s in subscriptions if same_thread(s["attributes"].get(THREAD_ATTRIBUTE), args.thread)
        ]
    for subscription in sorted(subscriptions, key=start_ns)[-args.last :]:
        print_server_only(subscription, files, stalls)
    return 0


if __name__ == "__main__":
    sys.exit(main())
