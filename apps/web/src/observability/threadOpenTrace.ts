import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { setThreadOpenProbe } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Context from "effect/Context";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type * as Tracer from "effect/Tracer";

import {
  setHtmlRenderLifecycleListener,
  type HtmlRenderLifecycleEvent,
  type HtmlRenderOutcome,
} from "~/components/chat/htmlRenderDiagnostics";
import * as ClientTracer from "./clientTracer";
import { routeClientTracingTo } from "./clientTracing";

/**
 * Fork: a trace of one thread open, from the click to the last inline HTML page that reports
 * its height. It goes to the server trace as span `web.thread.open`, to the console as
 * `[thread-open]`, and to `window.__t3ThreadOpenLog`. `scripts/trace-thread-open.py` joins
 * it with the server's snapshot spans by thread id and time.
 */

interface FrameRecord {
  readonly attachmentId: string;
  readonly firstMountMs: number;
  mounts: number;
  readyMs?: number;
  outcome?: HtmlRenderOutcome;
  retries: number;
}

export interface ThreadOpenLogEntry {
  readonly at: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly startedAtEpochMs: number;
  readonly totalMs: number;
  readonly endReason: "settled" | "superseded" | "timeout";
  readonly rows: number;
  readonly phases: Readonly<Record<string, number>>;
  readonly frames: ReadonlyArray<{
    readonly attachmentId: string;
    readonly mountMs: number;
    readonly readyMs: number | null;
    readonly mounts: number;
    readonly retries: number;
    readonly outcome: string;
  }>;
}

declare global {
  interface Window {
    __t3ThreadOpenLog?: ThreadOpenLogEntry[];
  }
}

const MAX_LOG_ENTRIES = 50;
const MAX_FRAME_SPANS = 30;
/** Frames that mount this long after the rows settle no longer count as part of the open. */
const FRAME_QUIET_MS = 800;
const OPEN_TIMEOUT_MS = 20_000;
const CLICK_WINDOW_MS = 1_000;
const PROBE_MEMORY_MS = 3_000;

interface ThreadOpen {
  readonly ref: ScopedThreadRef;
  readonly key: string;
  readonly startMs: number;
  readonly phases: Map<string, number>;
  readonly phaseDetail: Record<string, string | number | boolean>;
  readonly frames: Map<string, FrameRecord>;
  rows: number;
  snapshotDone: boolean;
  lastActivityMs: number;
  settleFrame: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

let current: ThreadOpen | null = null;
let lastPointerDownMs: number | null = null;
let lastNavigateMs: number | null = null;
const recentProbes: Array<{
  readonly threadId: string;
  readonly phase: string;
  readonly atMs: number;
  readonly detail?: Readonly<Record<string, string | number | boolean>>;
}> = [];

const now = () => performance.now();
const toEpochNanos = (perfMs: number) =>
  BigInt(Math.round((performance.timeOrigin + perfMs) * 1_000)) * 1_000n;

function mark(open: ThreadOpen, phase: string, atMs = now()) {
  if (!open.phases.has(phase)) open.phases.set(phase, atMs);
}

const snapshotRequested = (open: ThreadOpen) =>
  open.phases.has("snapshot-request") || open.phases.has("snapshot-http-request");

function recordProbe(
  open: ThreadOpen,
  phase: string,
  atMs: number,
  detail?: Readonly<Record<string, string | number | boolean>>,
) {
  mark(open, phase, atMs);
  for (const [key, value] of Object.entries(detail ?? {})) {
    open.phaseDetail[`${phase}.${key}`] = value;
  }
  if (phase === "snapshot-received" || phase === "synchronized") open.snapshotDone = true;
  open.lastActivityMs = atMs;
}

function beginThreadOpen(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  if (current?.key === key) return;
  if (current !== null) finish(current, "superseded");
  const resolvedMs = now();
  const navigateMs = lastNavigateMs ?? resolvedMs;
  const clickMs =
    lastPointerDownMs !== null &&
    lastPointerDownMs <= navigateMs &&
    navigateMs - lastPointerDownMs <= CLICK_WINDOW_MS
      ? lastPointerDownMs
      : null;
  const startMs = clickMs ?? navigateMs;
  const open: ThreadOpen = {
    ref,
    key,
    startMs,
    phases: new Map(),
    phaseDetail: {},
    frames: new Map(),
    rows: 0,
    snapshotDone: false,
    lastActivityMs: resolvedMs,
    settleFrame: null,
    timer: null,
  };
  if (clickMs !== null) mark(open, "click", clickMs);
  mark(open, "navigate", navigateMs);
  mark(open, "route-resolved", resolvedMs);
  for (const probe of recentProbes) {
    if (probe.threadId === ref.threadId && probe.atMs >= startMs) {
      recordProbe(open, probe.phase, probe.atMs, probe.detail);
    }
  }
  current = open;
  void routeClientTracingTo(ref.environmentId);
  scheduleCheck(open);
}

function scheduleCheck(open: ThreadOpen) {
  if (open.timer !== null) clearTimeout(open.timer);
  open.timer = setTimeout(() => {
    open.timer = null;
    if (current !== open) return;
    const at = now();
    if (at - open.startMs >= OPEN_TIMEOUT_MS) return finish(open, "timeout");
    const settled = open.phases.get("rows-settled");
    const snapshotPending = snapshotRequested(open) && !open.snapshotDone;
    const framesReady = [...open.frames.values()].every((frame) => frame.readyMs !== undefined);
    if (
      settled !== undefined &&
      !snapshotPending &&
      framesReady &&
      at - open.lastActivityMs >= FRAME_QUIET_MS
    ) {
      return finish(open, "settled");
    }
    scheduleCheck(open);
  }, 250);
}

/** Every timeline commit reports the thread it shows and how many rows it has. */
export function noteThreadOpenTimelineCommit(threadKey: string, rows: number): void {
  const open = current;
  if (open === null || open.key !== threadKey) return;
  const at = now();
  open.rows = rows;
  if (!open.phases.has("shell-shown")) {
    mark(open, "shell-shown", at);
    open.phaseDetail["shell-shown.rows"] = rows;
    open.phaseDetail["shell-shown.before_snapshot"] = !open.snapshotDone;
  }
  if (rows === 0) return;
  mark(open, "rows-first", at);
  if (open.settleFrame !== null || open.phases.has("rows-settled")) return;
  // Fork: a warm open keeps its live subscription and asks for no snapshot; its cached rows are final.
  const warm = !open.snapshotDone && !snapshotRequested(open);
  if (!open.snapshotDone && !warm) return;
  if (warm) open.phaseDetail["rows-settled.warm"] = true;
  else {
    mark(open, "rows-after-snapshot", at);
    open.phaseDetail["rows-after-snapshot.rows"] = rows;
  }
  open.lastActivityMs = at;
  // LegendList lays rows out from layout effects; the next frame sees them settled.
  open.settleFrame = requestAnimationFrame(() => {
    open.settleFrame = null;
    if (current !== open) return;
    const settledAt = now();
    mark(open, "rows-settled", settledAt);
    open.lastActivityMs = settledAt;
  });
}

function onProbe(
  threadId: string,
  phase: string,
  detail?: Readonly<Record<string, string | number | boolean>>,
) {
  const atMs = now();
  recentProbes.push({ threadId, phase, atMs, ...(detail ? { detail } : {}) });
  while (recentProbes.length > 0 && atMs - recentProbes[0]!.atMs > PROBE_MEMORY_MS) {
    recentProbes.shift();
  }
  const open = current;
  if (open === null || open.ref.threadId !== threadId) return;
  recordProbe(open, phase, atMs, detail);
}

function onHtmlRender(event: HtmlRenderLifecycleEvent) {
  const open = current;
  if (open === null) return;
  const at = now();
  const frame = open.frames.get(event.attachmentId);
  if (event.kind === "mount") {
    if (frame) frame.mounts += 1;
    else {
      // A page that first mounts long after the rows settled was scrolled to, not opened with.
      const settled = open.phases.get("rows-settled");
      if (
        settled !== undefined &&
        at - settled > FRAME_QUIET_MS &&
        at - open.lastActivityMs > FRAME_QUIET_MS
      ) {
        return;
      }
      open.frames.set(event.attachmentId, {
        attachmentId: event.attachmentId,
        firstMountMs: at,
        mounts: 1,
        retries: 0,
      });
    }
    open.lastActivityMs = at;
    return;
  }
  if (!frame || frame.readyMs !== undefined) return;
  frame.readyMs = at;
  frame.outcome = event.outcome;
  frame.retries = event.retries;
  open.lastActivityMs = at;
}

function finish(open: ThreadOpen, endReason: ThreadOpenLogEntry["endReason"]) {
  if (open.timer !== null) clearTimeout(open.timer);
  if (open.settleFrame !== null) cancelAnimationFrame(open.settleFrame);
  if (current === open) current = null;
  const endMs = now();
  const rel = (ms: number) => Math.round(ms - open.startMs);
  const phases = Object.fromEntries(
    [...open.phases.entries()].sort((a, b) => a[1] - b[1]).map(([name, ms]) => [name, rel(ms)]),
  );
  const frames = [...open.frames.values()];
  const entry: ThreadOpenLogEntry = {
    at: new Date().toISOString(),
    environmentId: open.ref.environmentId,
    threadId: open.ref.threadId,
    startedAtEpochMs: Math.round(performance.timeOrigin + open.startMs),
    totalMs: rel(endMs),
    endReason,
    rows: open.rows,
    phases,
    frames: frames.map((frame) => ({
      attachmentId: frame.attachmentId,
      mountMs: rel(frame.firstMountMs),
      readyMs: frame.readyMs === undefined ? null : rel(frame.readyMs),
      mounts: frame.mounts,
      retries: frame.retries,
      outcome: frame.outcome ?? "pending",
    })),
  };
  pushLog(entry);
  console.debug(
    `[thread-open] ${entry.threadId} ${endReason} after ${entry.totalMs}ms, ${entry.rows} rows, ${frames.length} html frames`,
    entry,
  );
  // The exporter may still be configuring for this environment; spans keep their own times.
  void routeClientTracingTo(open.ref.environmentId).finally(() => exportSpans(open, entry, endMs));
}

function pushLog(entry: ThreadOpenLogEntry) {
  if (typeof window === "undefined") return;
  const log = (window.__t3ThreadOpenLog ??= []);
  log.push(entry);
  if (log.length > MAX_LOG_ENTRIES) log.splice(0, log.length - MAX_LOG_ENTRIES);
}

function startSpan(name: string, startMs: number, parent: Tracer.Span | null): Tracer.Span {
  return ClientTracer.tracer.span({
    name,
    parent: parent === null ? Option.none() : Option.some(parent),
    annotations: Context.empty(),
    links: [],
    startTime: toEpochNanos(startMs),
    kind: "internal",
    root: parent === null,
    sampled: true,
  });
}

function exportSpans(open: ThreadOpen, entry: ThreadOpenLogEntry, endMs: number) {
  try {
    const root = startSpan("web.thread.open", open.startMs, null);
    const frames = [...open.frames.values()];
    const attributes: Record<string, string | number | boolean> = {
      "thread_open.thread_id": entry.threadId,
      "thread_open.environment_id": entry.environmentId,
      "thread_open.end_reason": entry.endReason,
      "thread_open.row_count": entry.rows,
      "thread_open.html_frame_count": frames.length,
      "thread_open.html_frame_mounts": frames.reduce((sum, frame) => sum + frame.mounts, 0),
      "thread_open.html_frame_remounts": frames.reduce((sum, frame) => sum + frame.mounts - 1, 0),
      "thread_open.html_frames_ready": frames.filter((frame) => frame.readyMs !== undefined).length,
      "thread_open.started_at_epoch_ms": entry.startedAtEpochMs,
    };
    for (const [phase, ms] of Object.entries(entry.phases)) {
      attributes[`thread_open.phase.${phase}_ms`] = ms;
    }
    for (const [key, value] of Object.entries(open.phaseDetail)) {
      attributes[`thread_open.${key}`] = value;
    }
    for (const [key, value] of Object.entries(attributes)) root.attribute(key, value);
    for (const [phase, ms] of open.phases) root.event(phase, toEpochNanos(ms));

    const snapshotStart =
      open.phases.get("snapshot-http-request") ?? open.phases.get("snapshot-request");
    const snapshotEnd = open.phases.get("snapshot-received") ?? open.phases.get("synchronized");
    if (snapshotStart !== undefined && snapshotEnd !== undefined && snapshotEnd >= snapshotStart) {
      const span = startSpan("web.thread.open.snapshot", snapshotStart, root);
      span.attribute("thread_open.thread_id", entry.threadId);
      span.end(toEpochNanos(snapshotEnd), Exit.void);
    }
    for (const frame of frames.slice(0, MAX_FRAME_SPANS)) {
      const span = startSpan("web.thread.open.html_frame", frame.firstMountMs, root);
      span.attribute("html_render.attachment_id", frame.attachmentId);
      span.attribute("html_render.mounts", frame.mounts);
      span.attribute("html_render.retries", frame.retries);
      span.attribute("html_render.outcome", frame.outcome ?? "pending");
      span.end(toEpochNanos(frame.readyMs ?? endMs), Exit.void);
    }
    root.end(toEpochNanos(endMs), Exit.void);
  } catch {
    /* Tracing must never break the page. */
  }
}

interface ThreadOpenRouter {
  readonly subscribe: (
    event: "onBeforeNavigate" | "onResolved",
    listener: () => void,
  ) => () => void;
}

/** Starts the thread-open trace for the life of the page. */
export function startThreadOpenTracing(
  router: ThreadOpenRouter,
  readOpenThreadRef: () => ScopedThreadRef | null,
): void {
  window.addEventListener(
    "pointerdown",
    () => {
      lastPointerDownMs = now();
    },
    { capture: true, passive: true },
  );
  setThreadOpenProbe(onProbe);
  setHtmlRenderLifecycleListener(onHtmlRender);
  router.subscribe("onBeforeNavigate", () => {
    lastNavigateMs = now();
  });
  const onResolved = () => {
    const ref = readOpenThreadRef();
    if (ref !== null) beginThreadOpen(ref);
    lastNavigateMs = null;
  };
  router.subscribe("onResolved", onResolved);
  onResolved();
}
