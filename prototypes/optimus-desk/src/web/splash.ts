// oxlint-disable effecttsgo/global-timers -- plain browser page without Effect runtime
import {
  computePortalTarget,
  computeSplashBaseSize,
  OPTIMUS_MARK_PATHS,
  OPTIMUS_SILHOUETTE_PATH,
  sampleSmoothSplash,
  SPLASH_BASE_DURATION_MS,
  SPLASH_REDUCED_DURATION_MS,
} from "./proto/splash/curve.ts";

export const SPLASH_ELEMENT_ID = "optimus-splash";
export const SPLASH_LOGO_ID = "optimus-splash-logo";
export const SPLASH_CANVAS_CLASS = "optimus-splash-canvas";
export const SPLASH_MIN_HOLD_MS = 0;
export const SPLASH_CONTENT_WAIT_MS = 650;
export const SPLASH_FAILSAFE_MS = 1600;
export const SPLASH_EXIT_MS = SPLASH_BASE_DURATION_MS;
export const SPLASH_REDUCED_EXIT_MS = SPLASH_REDUCED_DURATION_MS;
export const SPLASH_CLEANUP_BUFFER_MS = 120;

const REDUCED_EXIT_ANIMATION_NAME = "optimus-splash-fade-exit";
const MIN_FIRST_FRAME_STEP_MS = 8;
const MAX_FIRST_FRAME_STEP_MS = 16;

export type SplashPhase = "idle" | "armed" | "exiting" | "done";

export interface SplashRectLike {
  readonly top?: number;
  readonly left?: number;
  readonly width: number;
  readonly height: number;
}

export interface SplashElementLike {
  readonly dataset: Record<string, string | undefined>;
  appendChild?(node: unknown): unknown;
  getBoundingClientRect?(): SplashRectLike;
  addEventListener?(
    type: "animationend",
    listener: (event: { animationName?: string }) => void,
  ): void;
  removeEventListener?(
    type: "animationend",
    listener: (event: { animationName?: string }) => void,
  ): void;
  remove(): void;
}

export interface SplashDocumentLike {
  readonly documentElement: { readonly dataset: Record<string, string | undefined> };
  getElementById(id: string): unknown;
  createElement?(tagName: string): unknown;
}

export interface SplashPortalRenderer {
  draw(t: number): void;
  destroy(): void;
}

export interface SplashControllerOptions {
  readonly doc?: SplashDocumentLike;
  readonly now?: () => number;
  readonly prefersReducedMotion?: () => boolean;
  readonly setTimeout?: (
    callback: () => void,
    ms: number,
  ) => ReturnType<typeof globalThis.setTimeout>;
  readonly clearTimeout?: (handle: ReturnType<typeof globalThis.setTimeout>) => void;
  readonly requestAnimationFrame?: (callback: (timestamp: number) => void) => number;
  readonly cancelAnimationFrame?: (handle: number) => void;
  readonly createPortalRenderer?: (
    splash: SplashElementLike,
    doc: SplashDocumentLike,
  ) => SplashPortalRenderer | null;
  readonly minHoldMs?: number;
  readonly contentWaitMs?: number;
  readonly anchorFirstFrame?: boolean;
  readonly failsafeMs?: number;
  readonly exitMs?: number;
  readonly reducedExitMs?: number;
  readonly cleanupBufferMs?: number;
}

export interface SplashController {
  readonly phase: () => SplashPhase;
  readonly isDone: () => boolean;
  subscribe(listener: () => void): () => void;
  arm(): void;
  ready(): void;
  /** Registers an active front content frame loading behind the splash; returns a release fn. */
  holdForContent(): () => void;
  dismissNow(): void;
}

let cachedPortalPath2D: Path2D | null = null;
let cachedMarkPaths2D: ReadonlyArray<{ readonly path: Path2D; readonly evenOdd: boolean }> | null =
  null;

function getPath2DCache() {
  if (!cachedPortalPath2D) {
    cachedPortalPath2D = new Path2D(OPTIMUS_SILHOUETTE_PATH);
  }
  if (!cachedMarkPaths2D) {
    cachedMarkPaths2D = OPTIMUS_MARK_PATHS.map((entry) => ({
      path: new Path2D(entry.d),
      evenOdd: entry.evenOdd === true,
    }));
  }
  return { portal: cachedPortalPath2D, marks: cachedMarkPaths2D };
}

function createCanvasPortalRenderer(
  splash: SplashElementLike,
  doc: SplashDocumentLike,
): SplashPortalRenderer | null {
  if (
    typeof Path2D === "undefined" ||
    typeof doc.createElement !== "function" ||
    typeof splash.appendChild !== "function"
  ) {
    return null;
  }
  const canvas = doc.createElement("canvas") as HTMLCanvasElement | null;
  if (!canvas || typeof canvas.getContext !== "function") return null;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  canvas.className = SPLASH_CANVAS_CLASS;
  canvas.setAttribute?.("aria-hidden", "true");
  splash.appendChild(canvas);

  const { portal, marks } = getPath2DCache();

  interface CachedMetrics {
    readonly vw: number;
    readonly vh: number;
    readonly dpr: number;
    readonly baseSize: number;
    readonly offsetY: number;
    readonly target: ReturnType<typeof computePortalTarget>;
  }

  let dirty = true;
  let metrics: CachedMetrics | null = null;

  const measure = (): CachedMetrics => {
    const rect = splash.getBoundingClientRect?.();
    const fallbackW = typeof window !== "undefined" ? window.innerWidth : 390;
    const fallbackH = typeof window !== "undefined" ? window.innerHeight : 844;
    const vw = Math.max(1, rect && rect.width > 0 ? rect.width : fallbackW);
    const vh = Math.max(1, rect && rect.height > 0 ? rect.height : fallbackH);
    const dpr = Math.min((typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1, 2);
    const targetW = Math.max(1, Math.round(vw * dpr));
    const targetH = Math.max(1, Math.round(vh * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    let baseSize = metrics ? metrics.baseSize : computeSplashBaseSize(vw);
    let offsetY = metrics ? metrics.offsetY : 0;
    const logo = doc.getElementById(SPLASH_LOGO_ID) as SplashElementLike | null;
    const logoRect = logo?.getBoundingClientRect?.();
    if (logoRect && logoRect.width > 0) {
      baseSize = logoRect.width;
      if (
        rect &&
        rect.height > 0 &&
        typeof logoRect.top === "number" &&
        typeof rect.top === "number"
      ) {
        offsetY = logoRect.top + logoRect.height * 0.5 - (rect.top + rect.height * 0.5);
      }
    }
    const target = computePortalTarget(vw, vh, baseSize);
    dirty = false;
    return { vw, vh, dpr, baseSize, offsetY, target };
  };

  const onResize = () => {
    dirty = true;
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", onResize, { passive: true });
  }

  // Measure once immediately so backing store allocation happens during arm(), never mid-exit.
  metrics = measure();

  const draw = (t: number) => {
    if (dirty || metrics === null) {
      metrics = measure();
    }
    const { vw, vh, dpr, baseSize, offsetY, target } = metrics;
    const sample = sampleSmoothSplash(t, target.clearanceScale, target.focalY);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = vw * 0.5;
    // Glide vertical WebAPK offset smoothly to 0 alongside focalY so all 4 corners clear evenly.
    const focalSpan = target.focalY - 50;
    const glide = focalSpan !== 0 ? (sample.focalY - 50) / focalSpan : 0;
    const cy = vh * 0.5 + offsetY * (1 - glide);
    const unit = (baseSize * sample.scale) / 100;

    // Only clear when cutout transparency is active; during pre-dip opaque #000000 overwrites all.
    if (sample.scrimOpacity < 0.999) {
      ctx.clearRect(0, 0, vw, vh);
    }

    // 1. Solid #000000 outer veil (never fades out).
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, vw, vh);

    // 2. Vector silhouette portal cutout — interior gaps become transparent windows onto the app.
    if (sample.scrimOpacity < 0.999) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(unit, unit);
      ctx.translate(-sample.focalX, -sample.focalY);
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = 1;
      ctx.fill(portal);
      ctx.restore();

      // 3. Inner scrim reveal: darkens only the transparent cutouts (outer #000 stays #000).
      if (sample.scrimOpacity > 0.002) {
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = sample.scrimOpacity;
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, vw, vh);
      }
    }

    // 4. 100% solid #FFFFFF Optimus emblem — zero fade-out (sample.markOpacity === 1).
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(unit, unit);
    ctx.translate(-sample.focalX, -sample.focalY);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = sample.markOpacity;
    ctx.fillStyle = "#ffffff";
    for (const item of marks) {
      ctx.fill(item.path, item.evenOdd ? "evenodd" : "nonzero");
    }
    ctx.restore();
  };

  return {
    draw,
    destroy: () => {
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("resize", onResize);
      }
      canvas.remove?.();
    },
  };
}

export function createSplashController(options: SplashControllerOptions = {}): SplashController {
  const doc = options.doc ?? (typeof document !== "undefined" ? document : undefined);
  const customNow = options.now !== undefined;
  const now = options.now ?? (() => (typeof performance !== "undefined" ? performance.now() : 0));
  const prefersReducedMotion =
    options.prefersReducedMotion ??
    (() =>
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  const scheduleTimer = options.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const cancelTimer = options.clearTimeout ?? ((handle) => globalThis.clearTimeout(handle));
  const scheduleFrame =
    options.requestAnimationFrame ??
    ((fn) =>
      typeof globalThis.requestAnimationFrame === "function"
        ? globalThis.requestAnimationFrame(fn)
        : (globalThis.setTimeout(() => fn(now()), 16) as unknown as number));
  const cancelFrame =
    options.cancelAnimationFrame ??
    ((handle) => {
      if (typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(handle);
      } else {
        globalThis.clearTimeout(handle as unknown as ReturnType<typeof globalThis.setTimeout>);
      }
    });
  const makePortalRenderer = options.createPortalRenderer ?? createCanvasPortalRenderer;

  const minHoldMs = options.minHoldMs ?? SPLASH_MIN_HOLD_MS;
  const contentWaitMs = options.contentWaitMs ?? SPLASH_CONTENT_WAIT_MS;
  const anchorFirstFrame = options.anchorFirstFrame ?? !customNow;
  const failsafeMs = options.failsafeMs ?? SPLASH_FAILSAFE_MS;
  const exitMs = options.exitMs ?? SPLASH_EXIT_MS;
  const reducedExitMs = options.reducedExitMs ?? SPLASH_REDUCED_EXIT_MS;
  const cleanupBufferMs = options.cleanupBufferMs ?? SPLASH_CLEANUP_BUFFER_MS;

  let phase: SplashPhase = "idle";
  let readyQueued = false;
  let readyCommitted = false;
  let pendingContentCount = 0;
  let contentWaitExpired = false;
  let failsafeHandle: ReturnType<typeof globalThis.setTimeout> | null = null;
  let holdHandle: ReturnType<typeof globalThis.setTimeout> | null = null;
  let contentWaitHandle: ReturnType<typeof globalThis.setTimeout> | null = null;
  let cleanupHandle: ReturnType<typeof globalThis.setTimeout> | null = null;
  let frameHandle1: number | null = null;
  let frameHandle2: number | null = null;
  let exitFrameHandle: number | null = null;
  let activeRenderer: SplashPortalRenderer | null = null;
  let rendererPrePainted = false;
  let activeFadeTarget: SplashElementLike | null = null;
  let activeAnimationEnd: ((event: { animationName?: string }) => void) | null = null;
  const listeners = new Set<() => void>();

  const getSplash = (): SplashElementLike | null =>
    (doc?.getElementById(SPLASH_ELEMENT_ID) as SplashElementLike | null) ?? null;

  const notify = () => {
    for (const listener of Array.from(listeners)) listener();
  };

  const setPhase = (next: SplashPhase) => {
    if (phase === next) return;
    phase = next;
    notify();
  };

  const clearTimersAndFrames = () => {
    if (failsafeHandle !== null) {
      cancelTimer(failsafeHandle);
      failsafeHandle = null;
    }
    if (holdHandle !== null) {
      cancelTimer(holdHandle);
      holdHandle = null;
    }
    if (contentWaitHandle !== null) {
      cancelTimer(contentWaitHandle);
      contentWaitHandle = null;
    }
    if (cleanupHandle !== null) {
      cancelTimer(cleanupHandle);
      cleanupHandle = null;
    }
    if (frameHandle1 !== null) {
      cancelFrame(frameHandle1);
      frameHandle1 = null;
    }
    if (frameHandle2 !== null) {
      cancelFrame(frameHandle2);
      frameHandle2 = null;
    }
    if (exitFrameHandle !== null) {
      cancelFrame(exitFrameHandle);
      exitFrameHandle = null;
    }
    if (activeFadeTarget !== null && activeAnimationEnd !== null) {
      activeFadeTarget.removeEventListener?.("animationend", activeAnimationEnd);
      activeFadeTarget = null;
      activeAnimationEnd = null;
    }
  };

  const destroyRenderer = () => {
    if (activeRenderer !== null) {
      activeRenderer.destroy();
      activeRenderer = null;
    }
    rendererPrePainted = false;
  };

  const clearPending = () => {
    clearTimersAndFrames();
    destroyRenderer();
  };

  const finish = () => {
    if (phase === "done") return;
    clearPending();
    getSplash()?.remove();
    if (doc) doc.documentElement.dataset.splash = "done";
    setPhase("done");
  };

  const startFadeExit = (splash: SplashElementLike) => {
    destroyRenderer();
    splash.dataset.motion = "reduced";
    splash.dataset.state = "exiting";
    if (doc) doc.documentElement.dataset.splash = "exiting";
    setPhase("exiting");

    if (typeof splash.addEventListener === "function") {
      const onAnimationEnd = (event: { animationName?: string }) => {
        if (!event.animationName || event.animationName === REDUCED_EXIT_ANIMATION_NAME) finish();
      };
      activeFadeTarget = splash;
      activeAnimationEnd = onAnimationEnd;
      splash.addEventListener("animationend", onAnimationEnd);
    }

    cleanupHandle = scheduleTimer(finish, reducedExitMs + cleanupBufferMs);
  };

  const startExit = () => {
    if (phase === "exiting" || phase === "done") return;
    clearTimersAndFrames();
    const splash = getSplash();
    if (!splash || !doc) {
      finish();
      return;
    }

    const reduced = prefersReducedMotion();
    if (reduced) {
      startFadeExit(splash);
      return;
    }

    let renderer = activeRenderer;
    if (!renderer) {
      renderer = makePortalRenderer(splash, doc);
      rendererPrePainted = false;
    }
    if (!renderer) {
      startFadeExit(splash);
      return;
    }

    activeRenderer = renderer;
    // Reuse pre-warmed t=0 frame when painted in arm(), or paint synchronously as fallback.
    if (!rendererPrePainted) {
      renderer.draw(0);
      rendererPrePainted = true;
    }
    splash.dataset.canvas = "on";
    splash.dataset.state = "exiting";
    doc.documentElement.dataset.splash = "exiting";
    setPhase("exiting");

    const exitTriggeredAt = now();
    let startedAt: number | null = anchorFirstFrame ? null : exitTriggeredAt;
    const duration = Math.max(1, exitMs);
    cleanupHandle = scheduleTimer(finish, duration + cleanupBufferMs);

    const stepExit = (frameTime: number) => {
      exitFrameHandle = null;
      if (phase !== "exiting" || activeRenderer !== renderer) return;
      const currentNow =
        (anchorFirstFrame || !customNow) && typeof frameTime === "number" ? frameTime : now();
      if (startedAt === null) {
        const initialStep = Math.min(
          MAX_FIRST_FRAME_STEP_MS,
          Math.max(MIN_FIRST_FRAME_STEP_MS, currentNow - exitTriggeredAt),
        );
        startedAt = currentNow - initialStep;
      }
      const t = Math.min(1, Math.max(0, (currentNow - startedAt) / duration));
      renderer.draw(t);
      if (t >= 1) {
        finish();
        return;
      }
      exitFrameHandle = scheduleFrame(stepExit);
    };

    exitFrameHandle = scheduleFrame(stepExit);
  };

  const maybeStartExitAfterHold = () => {
    if (phase !== "armed" || !readyCommitted) return;
    if (prefersReducedMotion()) {
      startExit();
      return;
    }
    if (pendingContentCount > 0 && !contentWaitExpired) {
      if (contentWaitHandle === null) {
        contentWaitHandle = scheduleTimer(() => {
          contentWaitHandle = null;
          contentWaitExpired = true;
          maybeStartExitAfterHold();
        }, contentWaitMs);
      }
      return;
    }
    if (contentWaitHandle !== null) {
      cancelTimer(contentWaitHandle);
      contentWaitHandle = null;
    }
    const holdRemaining = minHoldMs <= 0 ? 0 : Math.max(0, minHoldMs - now());
    if (holdRemaining <= 0) {
      startExit();
    } else if (holdHandle === null) {
      holdHandle = scheduleTimer(() => {
        holdHandle = null;
        startExit();
      }, holdRemaining);
    }
  };

  const arm = () => {
    if (phase !== "idle") return;
    const splash = getSplash();
    if (!splash || !doc) {
      finish();
      return;
    }
    if (typeof Path2D !== "undefined") getPath2DCache();
    // Pre-allocate the Canvas 2D backing store and upload t=0 while the static splash holds,
    // eliminating the 54ms first-frame stall when startExit() begins.
    if (!prefersReducedMotion() && activeRenderer === null) {
      const renderer = makePortalRenderer(splash, doc);
      if (renderer) {
        renderer.draw(0);
        activeRenderer = renderer;
        rendererPrePainted = true;
      }
    }
    doc.documentElement.dataset.splash = "armed";
    setPhase("armed");
    failsafeHandle = scheduleTimer(startExit, failsafeMs);
  };

  const ready = () => {
    if (phase === "exiting" || phase === "done" || readyQueued) return;
    if (phase === "idle") arm();
    if (phase !== "armed") return;
    readyQueued = true;

    // Wait two frames so the rendered app commits beneath the splash before revealing it.
    frameHandle1 = scheduleFrame(() => {
      frameHandle1 = null;
      frameHandle2 = scheduleFrame(() => {
        frameHandle2 = null;
        if (phase !== "armed") return;
        readyCommitted = true;
        maybeStartExitAfterHold();
      });
    });
  };

  const holdForContent = () => {
    if (phase === "exiting" || phase === "done") return () => {};
    pendingContentCount += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      pendingContentCount = Math.max(0, pendingContentCount - 1);
      if (pendingContentCount === 0 && readyCommitted && phase === "armed") {
        // Give the freshly painted content frame one rAF to composite before revealing it.
        if (frameHandle1 === null) {
          frameHandle1 = scheduleFrame(() => {
            frameHandle1 = null;
            maybeStartExitAfterHold();
          });
        }
      }
    };
  };

  const isDone = () => phase === "done" || (phase === "idle" && getSplash() === null);

  return {
    phase: () => phase,
    isDone,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    arm,
    ready,
    holdForContent,
    dismissNow: finish,
  };
}

let singleton: SplashController | null = null;
const controller = () => (singleton ??= createSplashController());

export const armSplash = () => controller().arm();
export const signalSplashReady = () => controller().ready();
export const holdSplashForContent = () => controller().holdForContent();
export const dismissSplashNow = () => controller().dismissNow();
export const isSplashDone = () => controller().isDone();
export const subscribeSplash = (listener: () => void) => controller().subscribe(listener);
