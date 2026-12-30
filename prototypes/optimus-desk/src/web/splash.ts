// oxlint-disable effecttsgo/global-timers -- plain browser page without Effect runtime

export const SPLASH_ELEMENT_ID = "optimus-splash";
export const SPLASH_LOGO_ID = "optimus-splash-logo";
export const SPLASH_MIN_HOLD_MS = 220;
export const SPLASH_FAILSAFE_MS = 1600;
export const SPLASH_EXIT_MS = 480;
export const SPLASH_REDUCED_EXIT_MS = 180;
export const SPLASH_CLEANUP_BUFFER_MS = 120;

const EXIT_ANIMATION_NAMES = new Set(["optimus-splash-logo-scale", "optimus-splash-fade-exit"]);

type SplashPhase = "idle" | "armed" | "exiting" | "done";

interface SplashElementLike {
  readonly dataset: Record<string, string | undefined>;
  remove(): void;
}

interface SplashLogoLike {
  addEventListener(
    type: "animationend",
    listener: (event: { animationName?: string }) => void,
  ): void;
  removeEventListener(
    type: "animationend",
    listener: (event: { animationName?: string }) => void,
  ): void;
}

export interface SplashDocumentLike {
  readonly documentElement: { readonly dataset: Record<string, string | undefined> };
  getElementById(id: string): unknown;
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
  readonly requestAnimationFrame?: (callback: () => void) => number;
  readonly cancelAnimationFrame?: (handle: number) => void;
  readonly minHoldMs?: number;
  readonly failsafeMs?: number;
  readonly exitMs?: number;
  readonly reducedExitMs?: number;
  readonly cleanupBufferMs?: number;
}

export interface SplashController {
  readonly phase: () => SplashPhase;
  arm(): void;
  ready(): void;
  dismissNow(): void;
}

export function createSplashController(options: SplashControllerOptions = {}): SplashController {
  const doc = options.doc ?? (typeof document !== "undefined" ? document : undefined);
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
        : (globalThis.setTimeout(fn, 16) as unknown as number));
  const cancelFrame =
    options.cancelAnimationFrame ??
    ((handle) => {
      if (typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(handle);
      } else {
        globalThis.clearTimeout(handle as unknown as ReturnType<typeof globalThis.setTimeout>);
      }
    });

  const minHoldMs = options.minHoldMs ?? SPLASH_MIN_HOLD_MS;
  const failsafeMs = options.failsafeMs ?? SPLASH_FAILSAFE_MS;
  const exitMs = options.exitMs ?? SPLASH_EXIT_MS;
  const reducedExitMs = options.reducedExitMs ?? SPLASH_REDUCED_EXIT_MS;
  const cleanupBufferMs = options.cleanupBufferMs ?? SPLASH_CLEANUP_BUFFER_MS;

  let phase: SplashPhase = "idle";
  let readyQueued = false;
  let failsafeHandle: ReturnType<typeof globalThis.setTimeout> | null = null;
  let holdHandle: ReturnType<typeof globalThis.setTimeout> | null = null;
  let cleanupHandle: ReturnType<typeof globalThis.setTimeout> | null = null;
  let frameHandle1: number | null = null;
  let frameHandle2: number | null = null;
  let activeLogo: SplashLogoLike | null = null;
  let activeAnimationEnd: ((event: { animationName?: string }) => void) | null = null;

  const getSplash = (): SplashElementLike | null =>
    (doc?.getElementById(SPLASH_ELEMENT_ID) as SplashElementLike | null) ?? null;

  const getLogo = (): SplashLogoLike | null =>
    (doc?.getElementById(SPLASH_LOGO_ID) as SplashLogoLike | null) ?? null;

  const clearPending = () => {
    if (failsafeHandle !== null) {
      cancelTimer(failsafeHandle);
      failsafeHandle = null;
    }
    if (holdHandle !== null) {
      cancelTimer(holdHandle);
      holdHandle = null;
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
    if (activeLogo !== null && activeAnimationEnd !== null) {
      activeLogo.removeEventListener("animationend", activeAnimationEnd);
      activeLogo = null;
      activeAnimationEnd = null;
    }
  };

  const finish = () => {
    if (phase === "done") return;
    phase = "done";
    clearPending();
    getSplash()?.remove();
    if (doc) doc.documentElement.dataset.splash = "done";
  };

  const startExit = () => {
    if (phase === "exiting" || phase === "done") return;
    clearPending();
    const splash = getSplash();
    if (!splash) {
      finish();
      return;
    }
    phase = "exiting";
    splash.dataset.state = "exiting";
    if (doc) doc.documentElement.dataset.splash = "exiting";

    const logo = getLogo();
    if (logo) {
      const onAnimationEnd = (event: { animationName?: string }) => {
        if (!event.animationName || EXIT_ANIMATION_NAMES.has(event.animationName)) finish();
      };
      activeLogo = logo;
      activeAnimationEnd = onAnimationEnd;
      logo.addEventListener("animationend", onAnimationEnd);
    }

    const duration = prefersReducedMotion() ? reducedExitMs : exitMs;
    cleanupHandle = scheduleTimer(finish, duration + cleanupBufferMs);
  };

  const arm = () => {
    if (phase !== "idle") return;
    if (!getSplash()) {
      finish();
      return;
    }
    phase = "armed";
    if (doc) doc.documentElement.dataset.splash = "armed";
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
        const holdRemaining = prefersReducedMotion() ? 0 : Math.max(0, minHoldMs - now());
        if (holdRemaining <= 0) {
          startExit();
        } else {
          holdHandle = scheduleTimer(startExit, holdRemaining);
        }
      });
    });
  };

  return {
    phase: () => phase,
    arm,
    ready,
    dismissNow: finish,
  };
}

let singleton: SplashController | null = null;
const controller = () => (singleton ??= createSplashController());

export const armSplash = () => controller().arm();
export const signalSplashReady = () => controller().ready();
export const dismissSplashNow = () => controller().dismissNow();
