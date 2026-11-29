import * as Effect from "effect/Effect";

import * as ClientTracer from "~/observability/clientTracer";

/**
 * Fork: a trace of one inline HTML page, from mount to its first height report. An outcome
 * goes to the server trace as span `HtmlRenderFrame.outcome`, to the console as
 * `[html-render]`, and to `window.__t3HtmlRenderLog`.
 */

export type HtmlRenderPhase =
  | "waiting-connection"
  | "waiting-url"
  | "url-failed"
  | "waiting-load"
  | "waiting-height"
  | "rendered";

export type HtmlRenderOutcome =
  | "rendered"
  | "rendered-slow"
  | "rendered-after-retry"
  | "stuck"
  | "url-failed"
  | "unmounted-early";

export interface HtmlRenderLogEntry {
  readonly at: string;
  readonly attachmentId: string;
  readonly title: string;
  readonly outcome: HtmlRenderOutcome;
  readonly phase: HtmlRenderPhase;
  readonly elapsedMs: number;
  readonly retries: number;
  readonly visible: boolean;
  readonly online: boolean;
  readonly steps: ReadonlyArray<readonly [ms: number, step: string]>;
  readonly detail: Readonly<Record<string, string | number | boolean>>;
}

/** A page that has no height report after this time counts as stuck. */
export const HTML_RENDER_STUCK_MS = 8_000;
/** A page slower than this still renders, but the trace keeps it. */
const HTML_RENDER_SLOW_MS = 2_500;
const MAX_LOG_ENTRIES = 100;
const MAX_STEPS = 40;

declare global {
  interface Window {
    __t3HtmlRenderLog?: HtmlRenderLogEntry[];
  }
}

function pushLog(entry: HtmlRenderLogEntry) {
  if (typeof window === "undefined") return;
  const log = (window.__t3HtmlRenderLog ??= []);
  log.push(entry);
  if (log.length > MAX_LOG_ENTRIES) log.splice(0, log.length - MAX_LOG_ENTRIES);
}

function exportSpan(entry: HtmlRenderLogEntry) {
  const attributes: Record<string, unknown> = {
    "html_render.attachment_id": entry.attachmentId,
    "html_render.title": entry.title,
    "html_render.outcome": entry.outcome,
    "html_render.phase": entry.phase,
    "html_render.elapsed_ms": entry.elapsedMs,
    "html_render.retries": entry.retries,
    "html_render.visible": entry.visible,
    "html_render.online": entry.online,
    "html_render.steps": entry.steps.map(([ms, step]) => `${ms}ms ${step}`).join(" | "),
  };
  for (const [key, value] of Object.entries(entry.detail)) {
    attributes[`html_render.${key}`] = value;
  }
  try {
    Effect.runFork(
      Effect.void.pipe(
        Effect.withSpan("HtmlRenderFrame.outcome", { attributes }),
        Effect.provide(ClientTracer.layer),
      ),
    );
  } catch {
    /* Tracing must never break the page. */
  }
}

/** Fork: every mount and final outcome, fast renders included, for the thread-open trace. */
export type HtmlRenderLifecycleEvent =
  | { readonly kind: "mount"; readonly attachmentId: string }
  | {
      readonly kind: "outcome";
      readonly attachmentId: string;
      readonly outcome: HtmlRenderOutcome;
      readonly elapsedMs: number;
      readonly retries: number;
    };

let lifecycleListener: ((event: HtmlRenderLifecycleEvent) => void) | null = null;

export function setHtmlRenderLifecycleListener(
  next: ((event: HtmlRenderLifecycleEvent) => void) | null,
): void {
  lifecycleListener = next;
}

function notifyLifecycle(event: HtmlRenderLifecycleEvent) {
  try {
    lifecycleListener?.(event);
  } catch {
    /* Tracing must never break the page. */
  }
}

export interface HtmlRenderTrace {
  /** Adds a step to the timeline. Repeated steps with the same name keep the first time. */
  readonly step: (step: string) => void;
  readonly setPhase: (phase: HtmlRenderPhase) => void;
  readonly phase: () => HtmlRenderPhase;
  readonly setDetail: (key: string, value: string | number | boolean) => void;
  readonly countRetry: () => void;
  readonly elapsedMs: () => number;
  /** Records an outcome. A trace reports `stuck` and `url-failed` once, and its final outcome once. */
  readonly report: (outcome: HtmlRenderOutcome) => void;
  readonly done: () => boolean;
}

export function createHtmlRenderTrace(attachmentId: string, title: string): HtmlRenderTrace {
  const startedAt = performance.now();
  const steps: Array<readonly [number, string]> = [];
  const seen = new Set<string>();
  const detail: Record<string, string | number | boolean> = {};
  const reported = new Set<HtmlRenderOutcome>();
  let phase: HtmlRenderPhase = "waiting-url";
  let retries = 0;
  let finished = false;
  const elapsedMs = () => Math.round(performance.now() - startedAt);
  notifyLifecycle({ kind: "mount", attachmentId });
  return {
    step: (step) => {
      if (seen.has(step) || steps.length >= MAX_STEPS) return;
      seen.add(step);
      steps.push([elapsedMs(), step]);
    },
    setPhase: (next) => {
      if (phase === next) return;
      phase = next;
      if (steps.length < MAX_STEPS) steps.push([elapsedMs(), `phase:${next}`]);
    },
    phase: () => phase,
    setDetail: (key, value) => {
      detail[key] = value;
    },
    countRetry: () => {
      retries += 1;
      seen.clear();
    },
    elapsedMs,
    done: () => finished,
    report: (outcome) => {
      if (finished || reported.has(outcome)) return;
      reported.add(outcome);
      const final = outcome !== "stuck" && outcome !== "url-failed";
      if (final) finished = true;
      const elapsed = elapsedMs();
      if (final)
        notifyLifecycle({ kind: "outcome", attachmentId, outcome, elapsedMs: elapsed, retries });
      // A fast, clean render is the common case; keep it out of the trace.
      if (outcome === "rendered" && elapsed < HTML_RENDER_SLOW_MS && retries === 0) return;
      const entry: HtmlRenderLogEntry = {
        at: new Date().toISOString(),
        attachmentId,
        title,
        outcome:
          outcome === "rendered" && retries > 0
            ? "rendered-after-retry"
            : outcome === "rendered" && elapsed >= HTML_RENDER_SLOW_MS
              ? "rendered-slow"
              : outcome,
        phase,
        elapsedMs: elapsed,
        retries,
        visible: typeof document === "undefined" || document.visibilityState === "visible",
        online: typeof navigator === "undefined" || navigator.onLine,
        steps: [...steps],
        detail: { ...detail },
      };
      pushLog(entry);
      exportSpan(entry);
      const log = entry.outcome.startsWith("rendered") ? console.info : console.warn;
      log(
        `[html-render] ${entry.outcome} at ${entry.phase} after ${entry.elapsedMs}ms: ${title}`,
        entry,
      );
    },
  };
}

/**
 * Reads the HTTP status of a page URL, to tell an expired or missing asset from a page
 * whose script failed. The frame itself cannot report a failed load.
 */
export async function probeHtmlRenderUrl(src: string): Promise<string> {
  try {
    const url = new URL(src, window.location.href);
    url.hash = "";
    const response = await fetch(url.href, { method: "GET", cache: "no-store" });
    const type = response.headers.get("content-type") ?? "";
    return `${response.status} ${type.split(";", 1)[0]}`.trim();
  } catch (cause) {
    return `fetch-error ${cause instanceof Error ? cause.name : "unknown"}`;
  }
}
