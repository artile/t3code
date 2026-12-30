/// <reference types="node" />
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  createSplashController,
  SPLASH_CLEANUP_BUFFER_MS,
  SPLASH_ELEMENT_ID,
  SPLASH_EXIT_MS,
  SPLASH_FAILSAFE_MS,
  SPLASH_LOGO_ID,
  SPLASH_MIN_HOLD_MS,
  SPLASH_REDUCED_EXIT_MS,
  type SplashDocumentLike,
} from "./splash.ts";

interface ScheduledTask {
  readonly id: number;
  readonly delay: number;
  readonly run: () => void;
  canceled: boolean;
}

function createHarness(options?: {
  readonly nowMs?: number;
  readonly reducedMotion?: boolean;
  readonly missingSplash?: boolean;
}) {
  let nowMs = options?.nowMs ?? 0;
  let nextTimerId = 1;
  let nextFrameId = 1;
  const timers: ScheduledTask[] = [];
  const frames: Array<{ readonly id: number; readonly run: () => void; canceled: boolean }> = [];
  const listeners = new Set<(event: { animationName?: string }) => void>();

  let removed = false;
  const splash = {
    dataset: {} as Record<string, string | undefined>,
    remove() {
      removed = true;
    },
  };
  const logo = {
    addEventListener(_type: "animationend", listener: (event: { animationName?: string }) => void) {
      listeners.add(listener);
    },
    removeEventListener(
      _type: "animationend",
      listener: (event: { animationName?: string }) => void,
    ) {
      listeners.delete(listener);
    },
  };
  const doc: SplashDocumentLike = {
    documentElement: { dataset: {} },
    getElementById(id: string) {
      if (id === SPLASH_ELEMENT_ID) return options?.missingSplash || removed ? null : splash;
      if (id === SPLASH_LOGO_ID) return options?.missingSplash || removed ? null : logo;
      return null;
    },
  };

  const controller = createSplashController({
    doc,
    now: () => nowMs,
    prefersReducedMotion: () => options?.reducedMotion === true,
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

  const flushFrames = () => {
    while (frames.length > 0) {
      const next = frames.shift();
      if (next && !next.canceled) next.run();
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
    isRemoved: () => removed,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    flushFrames,
    activeTimers,
    runTimerByDelay,
    emitAnimationEnd,
  };
}

NodeTest.describe("optimus-desk Twitter/X splash controller", () => {
  NodeTest.it(
    "holds for minHoldMs, exits after two painted frames, and removes overlay on scale animationend",
    () => {
      const h = createHarness({ nowMs: 40 });
      h.controller.arm();
      NodeAssert.equal(h.controller.phase(), "armed");
      NodeAssert.equal(h.doc.documentElement.dataset.splash, "armed");
      NodeAssert.deepEqual(
        h.activeTimers().map((t) => t.delay),
        [SPLASH_FAILSAFE_MS],
      );

      h.controller.ready();
      h.controller.ready(); // idempotent
      h.flushFrames();
      NodeAssert.equal(h.controller.phase(), "armed");
      NodeAssert.equal(h.splash.dataset.state, undefined);

      // Remaining hold time: 220 - 40 = 180ms.
      h.runTimerByDelay(SPLASH_MIN_HOLD_MS - 40);
      NodeAssert.equal(h.controller.phase(), "exiting");
      NodeAssert.equal(h.splash.dataset.state, "exiting");
      NodeAssert.equal(h.doc.documentElement.dataset.splash, "exiting");
      NodeAssert.equal(h.isRemoved(), false);

      // Ignore unrelated animation names (e.g., fade or bubbled animations).
      h.emitAnimationEnd("optimus-splash-logo-fade");
      NodeAssert.equal(h.controller.phase(), "exiting");
      NodeAssert.equal(h.isRemoved(), false);

      h.emitAnimationEnd("optimus-splash-logo-scale");
      NodeAssert.equal(h.controller.phase(), "done");
      NodeAssert.equal(h.isRemoved(), true);
      NodeAssert.equal(h.doc.documentElement.dataset.splash, "done");
      NodeAssert.equal(h.listeners.size, 0);
      NodeAssert.equal(h.activeTimers().length, 0);
    },
  );

  NodeTest.it(
    "exits immediately after two painted frames once navigation already passed minHoldMs",
    () => {
      const h = createHarness({ nowMs: 360 });
      h.controller.arm();
      h.controller.ready();
      h.flushFrames();

      NodeAssert.equal(h.controller.phase(), "exiting");
      NodeAssert.equal(h.splash.dataset.state, "exiting");
    },
  );

  NodeTest.it("triggers exit on failsafe timeout even if ready() never arrives", () => {
    const h = createHarness({ nowMs: 10 });
    h.controller.arm();
    h.runTimerByDelay(SPLASH_FAILSAFE_MS);

    NodeAssert.equal(h.controller.phase(), "exiting");
    NodeAssert.equal(h.splash.dataset.state, "exiting");

    // If animationend never fires (e.g., background tab), cleanup fallback still removes overlay.
    h.runTimerByDelay(SPLASH_EXIT_MS + SPLASH_CLEANUP_BUFFER_MS);
    NodeAssert.equal(h.controller.phase(), "done");
    NodeAssert.equal(h.isRemoved(), true);
    NodeAssert.equal(h.doc.documentElement.dataset.splash, "done");
  });

  NodeTest.it(
    "skips minHoldMs and uses short reduced-motion exit when prefers-reduced-motion is active",
    () => {
      const h = createHarness({ nowMs: 10, reducedMotion: true });
      h.controller.arm();
      h.controller.ready();
      h.flushFrames();

      NodeAssert.equal(h.controller.phase(), "exiting");
      NodeAssert.deepEqual(
        h.activeTimers().map((t) => t.delay),
        [SPLASH_REDUCED_EXIT_MS + SPLASH_CLEANUP_BUFFER_MS],
      );

      h.emitAnimationEnd("optimus-splash-fade-exit");
      NodeAssert.equal(h.controller.phase(), "done");
      NodeAssert.equal(h.isRemoved(), true);
    },
  );

  NodeTest.it(
    "dismissNow removes the overlay immediately and cleans up safely when missing",
    () => {
      const h = createHarness({ nowMs: 15 });
      h.controller.arm();
      h.controller.dismissNow();
      NodeAssert.equal(h.controller.phase(), "done");
      NodeAssert.equal(h.isRemoved(), true);
      NodeAssert.equal(h.activeTimers().length, 0);

      const empty = createHarness({ missingSplash: true });
      empty.controller.arm();
      NodeAssert.equal(empty.controller.phase(), "done");
      NodeAssert.equal(empty.doc.documentElement.dataset.splash, "done");
    },
  );

  NodeTest.it(
    "index.html keeps splash markup, 510ms X-matched timings, reduced-motion, and PAGE_CSP compliance in sync",
    () => {
      const html = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "index.html"), "utf8");
      NodeAssert.equal(SPLASH_EXIT_MS, 510);
      NodeAssert.match(html, new RegExp(`id="${SPLASH_ELEMENT_ID}"`));
      NodeAssert.match(html, new RegExp(`id="${SPLASH_LOGO_ID}"`));
      NodeAssert.match(html, /class="optimus-splash-scrim"/);
      NodeAssert.match(html, /class="optimus-splash-mask"/);
      NodeAssert.match(html, /class="optimus-splash-mark"/);
      NodeAssert.match(html, new RegExp(`optimus-splash-logo-scale\\s+${SPLASH_EXIT_MS}ms`));
      NodeAssert.match(html, new RegExp(`optimus-splash-scrim-fade\\s+${SPLASH_EXIT_MS}ms`));
      NodeAssert.match(html, new RegExp(`optimus-splash-logo-fade\\s+${SPLASH_EXIT_MS}ms`));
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
});
