/// <reference types="node" />
// oxlint-disable effecttsgo/node-builtin-import -- standalone node:test suite outside Effect runtime
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  computeSplashBaseSize,
  OPTIMUS_CREST_SPAN_RATIO,
  OPTIMUS_MARK_PATHS,
  sampleMarkOpacity,
  SPLASH_BASE_DURATION_MS,
  X_SPLASH_CREST_VW_RATIO,
} from "./proto/splash/curve.ts";
import {
  createSplashController,
  SPLASH_CLEANUP_BUFFER_MS,
  SPLASH_CONTENT_WAIT_MS,
  SPLASH_ELEMENT_ID,
  SPLASH_EXIT_MS,
  SPLASH_FAILSAFE_MS,
  SPLASH_LOGO_ID,
  SPLASH_MIN_HOLD_MS,
  SPLASH_REDUCED_EXIT_MS,
  type SplashDocumentLike,
  type SplashElementLike,
  type SplashPortalRenderer,
} from "./splash.ts";

interface ScheduledTask {
  readonly id: number;
  readonly delay: number;
  readonly run: () => void;
  canceled: boolean;
}

function createHarness(options?: {
  readonly nowMs?: number;
  readonly minHoldMs?: number;
  readonly reducedMotion?: boolean;
  readonly missingSplash?: boolean;
  readonly canvasUnavailable?: boolean;
}) {
  let nowMs = options?.nowMs ?? 0;
  let nextTimerId = 1;
  let nextFrameId = 1;
  const timers: ScheduledTask[] = [];
  const frames: Array<{
    readonly id: number;
    readonly run: (timestamp: number) => void;
    canceled: boolean;
  }> = [];
  const listeners = new Set<(event: { animationName?: string }) => void>();
  const drawnProgress: number[] = [];
  let rendererCreated = 0;
  let rendererDestroyed = 0;
  let removed = false;

  const splash: SplashElementLike = {
    dataset: {} as Record<string, string | undefined>,
    addEventListener(_type: "animationend", listener: (event: { animationName?: string }) => void) {
      listeners.add(listener);
    },
    removeEventListener(
      _type: "animationend",
      listener: (event: { animationName?: string }) => void,
    ) {
      listeners.delete(listener);
    },
    remove() {
      removed = true;
    },
  };
  const doc: SplashDocumentLike = {
    documentElement: { dataset: {} },
    getElementById(id: string) {
      if (id === SPLASH_ELEMENT_ID) return options?.missingSplash || removed ? null : splash;
      return null;
    },
  };

  const controller = createSplashController({
    doc,
    now: () => nowMs,
    ...(options?.minHoldMs === undefined ? {} : { minHoldMs: options.minHoldMs }),
    prefersReducedMotion: () => options?.reducedMotion === true,
    createPortalRenderer: (): SplashPortalRenderer | null => {
      if (options?.canvasUnavailable) return null;
      rendererCreated += 1;
      return {
        draw(t: number) {
          drawnProgress.push(t);
        },
        destroy() {
          rendererDestroyed += 1;
        },
      };
    },
    setTimeout: (run, delay) => {
      const task: ScheduledTask = { id: nextTimerId++, delay, run, canceled: false };
      timers.push(task);
      return task.id as unknown as ReturnType<typeof globalThis.setTimeout>;
    },
    clearTimeout: (handle) => {
      const task = timers.find((entry) => entry.id === (handle as unknown as number));
      if (task) task.canceled = true;
    },
    requestAnimationFrame: (run) => {
      const frame = { id: nextFrameId++, run, canceled: false };
      frames.push(frame);
      return frame.id;
    },
    cancelAnimationFrame: (handle) => {
      const frame = frames.find((entry) => entry.id === handle);
      if (frame) frame.canceled = true;
    },
  });

  const flushNextFrame = () => {
    while (frames.length > 0) {
      const next = frames.shift();
      if (next && !next.canceled) {
        next.run(nowMs);
        return true;
      }
    }
    return false;
  };
  const flushFrames = () => {
    while (flushNextFrame()) {
      // drain queued frames
    }
  };
  const activeTimers = () => timers.filter((entry) => !entry.canceled);
  const runTimerByDelay = (delay: number) => {
    const task = timers.find((entry) => !entry.canceled && entry.delay === delay);
    if (!task) throw new Error(`expected active timer with delay ${delay}`);
    task.canceled = true;
    task.run();
  };
  const emitAnimationEnd = (animationName: string) => {
    for (const listener of Array.from(listeners)) listener({ animationName });
  };

  return {
    controller,
    doc,
    splash,
    listeners,
    drawnProgress,
    rendererCreated: () => rendererCreated,
    rendererDestroyed: () => rendererDestroyed,
    isRemoved: () => removed,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    flushNextFrame,
    flushFrames,
    activeTimers,
    runTimerByDelay,
    emitAnimationEnd,
  };
}

NodeTest.describe("optimus-desk v2 Canvas 2D splash controller", () => {
  NodeTest.it(
    "exits immediately with minHoldMs=0, paints t=0 synchronously, drives 160ms Canvas 2D exit, and flips isDone at t=1",
    () => {
      const h = createHarness({ nowMs: 40 });
      const notifications: boolean[] = [];
      const unsubscribe = h.controller.subscribe(() => {
        notifications.push(h.controller.isDone());
      });

      NodeAssert.equal(SPLASH_MIN_HOLD_MS, 0);
      NodeAssert.equal(SPLASH_EXIT_MS, 160);
      NodeAssert.equal(h.controller.isDone(), false);
      h.controller.arm();
      NodeAssert.equal(h.controller.phase(), "armed");
      NodeAssert.equal(h.controller.isDone(), false);
      NodeAssert.equal(h.doc.documentElement.dataset.splash, "armed");
      NodeAssert.deepEqual(
        h.activeTimers().map((t) => t.delay),
        [SPLASH_FAILSAFE_MS],
      );
      // Canvas renderer is pre-warmed during arm() so startExit() does not stall allocating it.
      NodeAssert.equal(h.rendererCreated(), 1);
      NodeAssert.deepEqual(h.drawnProgress, [0]);

      h.controller.ready();
      h.controller.ready(); // idempotent
      h.flushNextFrame();
      NodeAssert.equal(h.controller.phase(), "armed");
      h.flushNextFrame();

      // Zero artificial hold: transitions straight into the 160ms Canvas 2D portal exit.
      NodeAssert.equal(h.controller.phase(), "exiting");
      NodeAssert.equal(h.controller.isDone(), false);
      NodeAssert.equal(h.splash.dataset.canvas, "on");
      NodeAssert.equal(h.splash.dataset.state, "exiting");
      NodeAssert.equal(h.doc.documentElement.dataset.splash, "exiting");
      NodeAssert.equal(h.rendererCreated(), 1);
      NodeAssert.deepEqual(h.drawnProgress, [0]);
      NodeAssert.equal(h.isRemoved(), false);

      // Mid-exit frame at +80ms (t = 0.5).
      h.setNow(40 + SPLASH_EXIT_MS / 2);
      NodeAssert.equal(h.flushNextFrame(), true);
      NodeAssert.equal(h.controller.phase(), "exiting");
      NodeAssert.equal(h.drawnProgress.at(-1), 0.5);
      NodeAssert.equal(h.isRemoved(), false);

      // Completion frame at +160ms (t = 1).
      h.setNow(40 + SPLASH_EXIT_MS);
      NodeAssert.equal(h.flushNextFrame(), true);
      NodeAssert.equal(h.drawnProgress.at(-1), 1);
      NodeAssert.equal(h.controller.phase(), "done");
      NodeAssert.equal(h.controller.isDone(), true);
      NodeAssert.equal(h.isRemoved(), true);
      NodeAssert.equal(h.rendererDestroyed(), 1);
      NodeAssert.equal(h.doc.documentElement.dataset.splash, "done");
      NodeAssert.equal(h.activeTimers().length, 0);
      NodeAssert.deepEqual(notifications, [false, false, true]);
      unsubscribe();
    },
  );

  NodeTest.it("honors an explicit minHoldMs override before starting the portal exit", () => {
    const h = createHarness({ nowMs: 40, minHoldMs: 220 });
    h.controller.arm();
    h.controller.ready();
    h.flushNextFrame();
    h.flushNextFrame();

    NodeAssert.equal(h.controller.phase(), "armed");
    NodeAssert.equal(h.splash.dataset.state, undefined);

    // Remaining hold time: 220 - 40 = 180ms.
    h.setNow(220);
    h.runTimerByDelay(180);
    NodeAssert.equal(h.controller.phase(), "exiting");
    NodeAssert.equal(h.splash.dataset.canvas, "on");
    NodeAssert.equal(h.splash.dataset.state, "exiting");
    NodeAssert.deepEqual(h.drawnProgress, [0]);
  });

  NodeTest.it("triggers exit on failsafe timeout and cleans up even if rAF suspends", () => {
    const h = createHarness({ nowMs: 10 });
    h.controller.arm();
    h.runTimerByDelay(SPLASH_FAILSAFE_MS);

    NodeAssert.equal(h.controller.phase(), "exiting");
    NodeAssert.equal(h.splash.dataset.canvas, "on");
    NodeAssert.equal(h.splash.dataset.state, "exiting");

    // If rAF never fires (e.g., background tab), cleanup fallback still removes overlay.
    h.runTimerByDelay(SPLASH_EXIT_MS + SPLASH_CLEANUP_BUFFER_MS);
    NodeAssert.equal(h.controller.phase(), "done");
    NodeAssert.equal(h.controller.isDone(), true);
    NodeAssert.equal(h.isRemoved(), true);
    NodeAssert.equal(h.rendererDestroyed(), 1);
    NodeAssert.equal(h.doc.documentElement.dataset.splash, "done");
  });

  NodeTest.it(
    "skips minHoldMs and canvas portal in prefers-reduced-motion mode, finishing on fade animationend",
    () => {
      const h = createHarness({ nowMs: 10, minHoldMs: 220, reducedMotion: true });
      h.controller.arm();
      h.controller.ready();
      h.flushFrames();

      NodeAssert.equal(h.controller.phase(), "exiting");
      NodeAssert.equal(h.rendererCreated(), 0);
      NodeAssert.equal(h.splash.dataset.canvas, undefined);
      NodeAssert.equal(h.splash.dataset.motion, "reduced");
      NodeAssert.deepEqual(
        h.activeTimers().map((t) => t.delay),
        [SPLASH_REDUCED_EXIT_MS + SPLASH_CLEANUP_BUFFER_MS],
      );

      h.emitAnimationEnd("unrelated-animation");
      NodeAssert.equal(h.controller.phase(), "exiting");

      h.emitAnimationEnd("optimus-splash-fade-exit");
      NodeAssert.equal(h.controller.phase(), "done");
      NodeAssert.equal(h.controller.isDone(), true);
      NodeAssert.equal(h.isRemoved(), true);
      NodeAssert.equal(h.listeners.size, 0);
    },
  );

  NodeTest.it("falls back to fade exit cleanly when Canvas 2D renderer is unavailable", () => {
    const h = createHarness({ nowMs: 300, canvasUnavailable: true });
    h.controller.arm();
    h.controller.ready();
    h.flushFrames();

    NodeAssert.equal(h.controller.phase(), "exiting");
    NodeAssert.equal(h.splash.dataset.canvas, undefined);
    NodeAssert.equal(h.splash.dataset.motion, "reduced");
    h.emitAnimationEnd("optimus-splash-fade-exit");
    NodeAssert.equal(h.controller.phase(), "done");
    NodeAssert.equal(h.isRemoved(), true);
  });

  NodeTest.it(
    "dismissNow removes the overlay immediately and isDone is true when splash element is missing",
    () => {
      const h = createHarness({ nowMs: 300 });
      h.controller.arm();
      h.controller.ready();
      h.flushNextFrame();
      h.flushNextFrame();
      NodeAssert.equal(h.controller.phase(), "exiting");

      h.controller.dismissNow();
      NodeAssert.equal(h.controller.phase(), "done");
      NodeAssert.equal(h.controller.isDone(), true);
      NodeAssert.equal(h.isRemoved(), true);
      NodeAssert.equal(h.rendererDestroyed(), 1);
      NodeAssert.equal(h.activeTimers().length, 0);

      const empty = createHarness({ missingSplash: true });
      NodeAssert.equal(empty.controller.isDone(), true);
      empty.controller.arm();
      NodeAssert.equal(empty.controller.phase(), "done");
      NodeAssert.equal(empty.doc.documentElement.dataset.splash, "done");
    },
  );

  NodeTest.it(
    "index.html matches v2 curve geometry (0px handoff, zero fade-out, 160ms, PAGE_CSP compliance)",
    () => {
      const html = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "index.html"), "utf8");
      NodeAssert.equal(SPLASH_MIN_HOLD_MS, 0);
      NodeAssert.equal(SPLASH_EXIT_MS, SPLASH_BASE_DURATION_MS);
      NodeAssert.equal(SPLASH_EXIT_MS, 160);
      NodeAssert.equal(sampleMarkOpacity(0.5), 1);
      NodeAssert.equal(sampleMarkOpacity(1), 1);

      NodeAssert.match(html, new RegExp(`id="${SPLASH_ELEMENT_ID}"`));
      NodeAssert.match(html, new RegExp(`id="${SPLASH_LOGO_ID}"`));
      NodeAssert.match(html, /class="optimus-splash-mark"/);
      // Exact 21.875vw crest calibration matching computeSplashBaseSize(vw).
      NodeAssert.match(
        html,
        /--splash-size:\s*clamp\(88px,\s*calc\(100vw \* 126 \/ 576 \/ 0\.88\),\s*108px\)/,
      );
      const cssBoxAt390 = Math.max(
        88,
        Math.min(108, (390 * X_SPLASH_CREST_VW_RATIO) / OPTIMUS_CREST_SPAN_RATIO),
      );
      NodeAssert.ok(Math.abs(cssBoxAt390 - computeSplashBaseSize(390)) < 0.01);

      // Every mark path in index.html must match OPTIMUS_MARK_PATHS 1:1 for zero handoff jump.
      for (const item of OPTIMUS_MARK_PATHS) {
        NodeAssert.ok(html.includes(`d="${item.d}"`), `missing mark path ${item.d}`);
      }

      // Standalone Android WebAPK calibration aligns HTML SVG to WebAPK maskable splash (0px handoff).
      NodeAssert.match(
        html,
        /@media\s*\(display-mode:\s*standalone\)\s*and\s*\(pointer:\s*coarse\)/,
      );
      NodeAssert.match(html, /--splash-size:\s*162px/);
      NodeAssert.match(html, /--splash-offset-y:\s*-10\.5px/);

      // Old 04364e08 piecewise/fade-out CSS animations must be gone.
      NodeAssert.doesNotMatch(html, /optimus-splash-logo-scale/);
      NodeAssert.doesNotMatch(html, /optimus-splash-logo-fade/);
      NodeAssert.doesNotMatch(html, /optimus-splash-scrim-fade/);
      NodeAssert.match(html, new RegExp(`optimus-splash-fade-exit\\s+${SPLASH_REDUCED_EXIT_MS}ms`));

      // PAGE_CSP forbids inline scripts: every <script> tag must load via src.
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
      NodeAssert.ok(scripts.length >= 2);
      for (const [, attrs, body] of scripts) {
        NodeAssert.match(attrs ?? "", /\bsrc="/);
        NodeAssert.equal((body ?? "").trim(), "");
      }
    },
  );

  NodeTest.it(
    "holds exit until front card content finishes loading, or caps wait at SPLASH_CONTENT_WAIT_MS",
    () => {
      const h = createHarness({ nowMs: 300 });
      h.controller.arm();
      const release = h.controller.holdForContent();
      h.controller.ready();
      h.flushNextFrame();
      h.flushNextFrame();

      // Still armed while front card iframe is loading behind the static splash.
      NodeAssert.equal(h.controller.phase(), "armed");
      NodeAssert.ok(h.activeTimers().some((t) => t.delay === SPLASH_CONTENT_WAIT_MS));

      // Releasing content composites one frame then starts the 160ms exit immediately.
      release();
      NodeAssert.equal(h.controller.phase(), "armed");
      h.flushNextFrame();
      NodeAssert.equal(h.controller.phase(), "exiting");

      // Separate run: if content never reports ready, SPLASH_CONTENT_WAIT_MS starts exit anyway.
      const stalled = createHarness({ nowMs: 300 });
      stalled.controller.arm();
      stalled.controller.holdForContent();
      stalled.controller.ready();
      stalled.flushNextFrame();
      stalled.flushNextFrame();
      NodeAssert.equal(stalled.controller.phase(), "armed");
      stalled.runTimerByDelay(SPLASH_CONTENT_WAIT_MS);
      NodeAssert.equal(stalled.controller.phase(), "exiting");
    },
  );

  NodeTest.it(
    "anchors real rAF timestamps so earlier vsync or startup stall never duplicates t=0 or jumps",
    () => {
      const runCase = (firstFrameTs: number) => {
        const drawn: number[] = [];
        const frames: Array<(ts: number) => void> = [];
        const splash: SplashElementLike = { dataset: {}, remove() {} };
        const doc: SplashDocumentLike = {
          documentElement: { dataset: {} },
          getElementById: (id) => (id === SPLASH_ELEMENT_ID ? splash : null),
        };
        const controller = createSplashController({
          doc,
          now: () => 1000,
          anchorFirstFrame: true,
          prefersReducedMotion: () => false,
          createPortalRenderer: () => ({
            draw: (t) => drawn.push(t),
            destroy: () => {},
          }),
          setTimeout: () => 1 as unknown as ReturnType<typeof globalThis.setTimeout>,
          clearTimeout: () => {},
          requestAnimationFrame: (fn) => {
            frames.push(fn);
            return frames.length;
          },
          cancelAnimationFrame: () => {},
          minHoldMs: 0,
        });

        controller.arm();
        NodeAssert.deepEqual(drawn, [0]);
        controller.ready();
        frames.shift()?.(980);
        frames.shift()?.(991);
        NodeAssert.equal(controller.phase(), "exiting");

        frames.shift()?.(firstFrameTs);
        return drawn;
      };

      // Case 1: vsync timestamp slightly earlier than exitTriggeredAt -> never repeats t=0.
      const earlyVsync = runCase(995);
      NodeAssert.equal(earlyVsync.length, 2);
      NodeAssert.ok(
        Math.abs(earlyVsync[1]! - 8 / SPLASH_EXIT_MS) < 1e-6,
        `expected 8ms step on early vsync, got ${earlyVsync[1]! * SPLASH_EXIT_MS}ms`,
      );

      // Case 2: 65ms startup stall before first rAF -> clamped to <= 16ms, never teleports +65ms.
      const stalledStart = runCase(1065);
      NodeAssert.equal(stalledStart.length, 2);
      NodeAssert.ok(
        Math.abs(stalledStart[1]! - 16 / SPLASH_EXIT_MS) < 1e-6,
        `expected 16ms clamp on startup stall, got ${stalledStart[1]! * SPLASH_EXIT_MS}ms`,
      );
    },
  );
});
