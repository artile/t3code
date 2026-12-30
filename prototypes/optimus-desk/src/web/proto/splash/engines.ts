// oxlint-disable effecttsgo/global-timers -- standalone browser proto splash engines
import {
  computeClearanceScale,
  computeSplashBaseSize,
  OPTIMUS_MARK_PATHS,
  OPTIMUS_SILHOUETTE_PATH,
  sampleSmoothSplash,
  sampleSmoothTimeline,
  SPLASH_BASE_DURATION_MS,
  SPLASH_LEGACY_FINAL_SCALE,
  SPLASH_REDUCED_DURATION_MS,
} from "./curve.ts";

export type SplashEngineId = "gpu-bitmap" | "canvas-2d" | "deferred-gate" | "legacy";

export interface SplashEngineInfo {
  readonly id: SplashEngineId;
  readonly shortLabel: string;
  readonly title: string;
  readonly badge: string;
  readonly summary: string;
  readonly defersHydration: boolean;
}

export const SPLASH_ENGINES: readonly SplashEngineInfo[] = [
  {
    id: "gpu-bitmap",
    shortLabel: "A · GPU Bitmap",
    title: "Pre-baked GPU Bitmap + 4 Solid Curtains",
    badge: "Compositor",
    summary:
      "Один 512×512 бітмап вирізу + 4 untextured SolidColor шторки на WAAPI compositor-потоці. 0 SVG перерастеризацій, ~2 MB GPU.",
    defersHydration: false,
  },
  {
    id: "canvas-2d",
    shortLabel: "B · Canvas 2D",
    title: "Single Canvas 2D Vector Portal (rAF)",
    badge: "Vector 2D",
    summary:
      "Один full-viewport <canvas> з pre-compiled Path2D (destination-out). Ідеально чіткий вектор на будь-якому масштабі, 0 DOM reflow.",
    defersHydration: false,
  },
  {
    id: "deferred-gate",
    shortLabel: "C · Gate + SVG",
    title: "Compact Compositor + Deferred Hydration Gate",
    badge: "App Gate",
    summary:
      "Компактний SVG (72vmax, ~20×, C∞ WAAPI) + затримка важкої гідратації Desk до завершення splash, щоб main thread був чистий.",
    defersHydration: true,
  },
  {
    id: "legacy",
    shortLabel: "Old · 04364e08",
    title: "Поточний прод (04364e08) для порівняння",
    badge: "Legacy",
    summary:
      "Точна копія поточного index.html: крила 260vmax, scale(46), динамічний will-change, 6 кускових cubic-bezier зі стрибками швидкості.",
    defersHydration: false,
  },
];

export interface PlayOptions {
  readonly speed: number;
  readonly reducedMotion: boolean;
  readonly holdMs: number;
  readonly onExitStart?: (meta: { readonly maxScale: number }) => void;
  readonly onFinish?: () => void;
}

export interface SplashEngineInstance {
  readonly id: SplashEngineId;
  play(options: PlayOptions): void;
  cancel(): void;
  destroy(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const BITMAP_SIZE = 512;
const BITMAP_PAD = 10; // SVG units around 0..100 => covers [-10, 110] = 120u total
const BITMAP_SPAN = 100 + BITMAP_PAD * 2;
const BITMAP_CSS_RATIO = BITMAP_SPAN / 100; // 1.20x of splashBaseSize
const CURTAIN_INNER_RATIO = 0.5; // 50u from center: outside 45u silhouette, 10u inside 60u black rim

let cachedMaskBitmap: HTMLCanvasElement | null = null;
let cachedMarkBitmap: HTMLCanvasElement | null = null;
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

function getPrebakedBitmaps(): {
  readonly mask: HTMLCanvasElement;
  readonly mark: HTMLCanvasElement;
} {
  if (cachedMaskBitmap && cachedMarkBitmap) {
    return { mask: cachedMaskBitmap, mark: cachedMarkBitmap };
  }
  const { portal, marks } = getPath2DCache();
  const unitPx = BITMAP_SIZE / BITMAP_SPAN;

  const mask = document.createElement("canvas");
  mask.width = BITMAP_SIZE;
  mask.height = BITMAP_SIZE;
  const mctx = mask.getContext("2d");
  if (mctx) {
    mctx.fillStyle = "#000000";
    mctx.fillRect(0, 0, BITMAP_SIZE, BITMAP_SIZE);
    mctx.save();
    mctx.scale(unitPx, unitPx);
    mctx.translate(BITMAP_PAD, BITMAP_PAD);
    mctx.globalCompositeOperation = "destination-out";
    mctx.fill(portal);
    mctx.restore();
  }

  const mark = document.createElement("canvas");
  mark.width = BITMAP_SIZE;
  mark.height = BITMAP_SIZE;
  const kctx = mark.getContext("2d");
  if (kctx) {
    kctx.save();
    kctx.scale(unitPx, unitPx);
    kctx.translate(BITMAP_PAD, BITMAP_PAD);
    kctx.fillStyle = "#ffffff";
    for (const item of marks) {
      kctx.fill(item.path, item.evenOdd ? "evenodd" : "nonzero");
    }
    kctx.restore();
  }

  cachedMaskBitmap = mask;
  cachedMarkBitmap = mark;
  return { mask, mark };
}

function copyCanvasTo(source: HTMLCanvasElement, target: HTMLCanvasElement) {
  target.width = source.width;
  target.height = source.height;
  const ctx = target.getContext("2d");
  if (ctx) ctx.drawImage(source, 0, 0);
}

function makeOptimusSvg(kind: "mask" | "mark", className: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  if (kind === "mask") {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("fill-rule", "evenodd");
    path.setAttribute("fill", "#000000");
    path.setAttribute("d", `M-2 -2H102V102H-2Z${OPTIMUS_SILHOUETTE_PATH}`);
    svg.appendChild(path);
  } else {
    svg.setAttribute("fill", "currentColor");
    for (const item of OPTIMUS_MARK_PATHS) {
      const path = document.createElementNS(SVG_NS, "path");
      if (item.evenOdd) path.setAttribute("fill-rule", "evenodd");
      path.setAttribute("d", item.d);
      svg.appendChild(path);
    }
  }
  return svg;
}

function scheduleAfterTwoFrames(fn: () => void): () => void {
  let id1: number | null = null;
  let id2: number | null = null;
  let canceled = false;
  id1 = requestAnimationFrame(() => {
    id1 = null;
    if (canceled) return;
    id2 = requestAnimationFrame(() => {
      id2 = null;
      if (!canceled) fn();
    });
  });
  return () => {
    canceled = true;
    if (id1 !== null) cancelAnimationFrame(id1);
    if (id2 !== null) cancelAnimationFrame(id2);
  };
}

/** Variant A: Pre-baked 512x512 GPU bitmap + 4 zero-texture solid-color curtains via WAAPI. */
function createGpuBitmapEngine(host: HTMLElement): SplashEngineInstance {
  const overlay = document.createElement("div");
  overlay.className = "sp-overlay sp-gpu-bitmap";
  overlay.hidden = true;

  const scrim = document.createElement("div");
  scrim.className = "sp-scrim";

  const topCurtain = document.createElement("div");
  topCurtain.className = "sp-curtain sp-curtain-t";
  const bottomCurtain = document.createElement("div");
  bottomCurtain.className = "sp-curtain sp-curtain-b";
  const leftCurtain = document.createElement("div");
  leftCurtain.className = "sp-curtain sp-curtain-l";
  const rightCurtain = document.createElement("div");
  rightCurtain.className = "sp-curtain sp-curtain-r";

  const bitmaps = getPrebakedBitmaps();
  const maskCanvas = document.createElement("canvas");
  maskCanvas.className = "sp-bitmap-layer sp-bitmap-mask";
  copyCanvasTo(bitmaps.mask, maskCanvas);

  const markCanvas = document.createElement("canvas");
  markCanvas.className = "sp-bitmap-layer sp-bitmap-mark";
  copyCanvasTo(bitmaps.mark, markCanvas);

  overlay.append(
    scrim,
    topCurtain,
    bottomCurtain,
    leftCurtain,
    rightCurtain,
    maskCanvas,
    markCanvas,
  );
  host.appendChild(overlay);

  let animations: Animation[] = [];
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelFrames: (() => void) | null = null;

  const cancel = () => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (cancelFrames) {
      cancelFrames();
      cancelFrames = null;
    }
    for (const anim of animations) anim.cancel();
    animations = [];
    overlay.hidden = true;
  };

  const applyIdlePose = (baseSize: number) => {
    const cssSize = `${(baseSize * BITMAP_CSS_RATIO).toFixed(2)}px`;
    maskCanvas.style.width = cssSize;
    maskCanvas.style.height = cssSize;
    markCanvas.style.width = cssSize;
    markCanvas.style.height = cssSize;
    maskCanvas.style.transform = "scale(1) translateZ(0)";
    markCanvas.style.transform = "scale(1) translateZ(0)";
    markCanvas.style.opacity = "1";
    scrim.style.opacity = "1";
    overlay.style.opacity = "1";
    const initialOffset = baseSize * CURTAIN_INNER_RATIO;
    topCurtain.style.transform = `translate3d(0, ${(-initialOffset).toFixed(2)}px, 0)`;
    bottomCurtain.style.transform = `translate3d(0, ${initialOffset.toFixed(2)}px, 0)`;
    leftCurtain.style.transform = `translate3d(${(-initialOffset).toFixed(2)}px, 0, 0)`;
    rightCurtain.style.transform = `translate3d(${initialOffset.toFixed(2)}px, 0, 0)`;
  };

  const play = (options: PlayOptions) => {
    cancel();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const baseSize = computeSplashBaseSize(vw);
    const maxScale = computeClearanceScale(vw, vh, baseSize);
    applyIdlePose(baseSize);
    overlay.hidden = false;

    const launch = () => {
      options.onExitStart?.({ maxScale: options.reducedMotion ? 1 : maxScale });
      const speed = Math.max(0.1, options.speed);

      if (options.reducedMotion) {
        const dur = Math.round(SPLASH_REDUCED_DURATION_MS / speed);
        const fade = overlay.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: dur,
          easing: "ease-out",
          fill: "forwards",
        });
        animations = [fade];
        fade.onfinish = () => {
          cancel();
          options.onFinish?.();
        };
        return;
      }

      const duration = Math.round(SPLASH_BASE_DURATION_MS / speed);
      const samples = sampleSmoothTimeline(maxScale, 48);
      const maxCurtainShift = Math.max(vw, vh) * 0.72;

      const scaleFrames: Keyframe[] = [];
      const markFrames: Keyframe[] = [];
      const scrimFrames: Keyframe[] = [];
      const topFrames: Keyframe[] = [];
      const bottomFrames: Keyframe[] = [];
      const leftFrames: Keyframe[] = [];
      const rightFrames: Keyframe[] = [];

      for (const s of samples) {
        const tf = `scale(${s.scale.toFixed(4)}) translateZ(0)`;
        const shift = Math.min(maxCurtainShift, baseSize * CURTAIN_INNER_RATIO * s.scale);
        const shiftStr = shift.toFixed(2);
        scaleFrames.push({ offset: s.t, transform: tf });
        markFrames.push({ offset: s.t, transform: tf, opacity: Number(s.markOpacity.toFixed(4)) });
        scrimFrames.push({ offset: s.t, opacity: Number(s.scrimOpacity.toFixed(4)) });
        topFrames.push({ offset: s.t, transform: `translate3d(0, -${shiftStr}px, 0)` });
        bottomFrames.push({ offset: s.t, transform: `translate3d(0, ${shiftStr}px, 0)` });
        leftFrames.push({ offset: s.t, transform: `translate3d(-${shiftStr}px, 0, 0)` });
        rightFrames.push({ offset: s.t, transform: `translate3d(${shiftStr}px, 0, 0)` });
      }

      const timing: KeyframeAnimationOptions = { duration, easing: "linear", fill: "forwards" };
      const group = [
        maskCanvas.animate(scaleFrames, timing),
        markCanvas.animate(markFrames, timing),
        scrim.animate(scrimFrames, timing),
        topCurtain.animate(topFrames, timing),
        bottomCurtain.animate(bottomFrames, timing),
        leftCurtain.animate(leftFrames, timing),
        rightCurtain.animate(rightFrames, timing),
      ];
      // Lock all 7 compositor animations to the exact same timeline startTime for sub-pixel sync.
      const syncStart = document.timeline.currentTime;
      if (syncStart !== null) {
        for (const anim of group) anim.startTime = syncStart;
      }
      animations = group;
      group[0]!.onfinish = () => {
        cancel();
        options.onFinish?.();
      };
    };

    cancelFrames = scheduleAfterTwoFrames(() => {
      cancelFrames = null;
      if (options.holdMs > 0) {
        holdTimer = setTimeout(() => {
          holdTimer = null;
          launch();
        }, options.holdMs);
      } else {
        launch();
      }
    });
  };

  return {
    id: "gpu-bitmap",
    play,
    cancel,
    destroy: () => {
      cancel();
      overlay.remove();
    },
  };
}

/** Variant B: Single full-viewport Canvas 2D vector portal driven by rAF + pre-compiled Path2D. */
function createCanvas2DEngine(host: HTMLElement): SplashEngineInstance {
  const canvas = document.createElement("canvas");
  canvas.className = "sp-overlay sp-canvas-2d";
  canvas.hidden = true;
  host.appendChild(canvas);

  const { portal, marks } = getPath2DCache();
  let rafId: number | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelFrames: (() => void) | null = null;
  let vw = 0;
  let vh = 0;
  let dpr = 1;

  const resize = () => {
    vw = window.innerWidth;
    vh = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(vw * dpr));
    const targetH = Math.max(1, Math.round(vh * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
  };

  const drawFrame = (
    scale: number,
    scrimAlpha: number,
    markAlpha: number,
    baseSize: number,
    overallAlpha = 1,
  ) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh);
    if (overallAlpha <= 0.001) return;

    const cx = vw * 0.5;
    const cy = vh * 0.5;
    const unit = (baseSize * scale) / 100;

    // 1. Solid black outer veil
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = overallAlpha;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, vw, vh);

    // 2. Vector silhouette portal cutout
    if (scrimAlpha < 0.999) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(unit, unit);
      ctx.translate(-50, -50);
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = 1;
      ctx.fill(portal);
      ctx.restore();

      // 3. Inner scrim reveal: darkens only the cleared portal while outer #000 stays #000
      if (scrimAlpha > 0.002) {
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = scrimAlpha * overallAlpha;
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, vw, vh);
      }
    }

    // 4. White Optimus emblem
    if (markAlpha > 0.002) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(unit, unit);
      ctx.translate(-50, -50);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = markAlpha * overallAlpha;
      ctx.fillStyle = "#ffffff";
      for (const item of marks) {
        ctx.fill(item.path, item.evenOdd ? "evenodd" : "nonzero");
      }
      ctx.restore();
    }
  };

  const cancel = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (cancelFrames) {
      cancelFrames();
      cancelFrames = null;
    }
    canvas.hidden = true;
  };

  const play = (options: PlayOptions) => {
    cancel();
    resize();
    const baseSize = computeSplashBaseSize(vw);
    const maxScale = computeClearanceScale(vw, vh, baseSize);
    canvas.hidden = false;
    drawFrame(1, 1, 1, baseSize, 1);

    const launch = () => {
      options.onExitStart?.({ maxScale: options.reducedMotion ? 1 : maxScale });
      const speed = Math.max(0.1, options.speed);
      const duration = Math.round(
        (options.reducedMotion ? SPLASH_REDUCED_DURATION_MS : SPLASH_BASE_DURATION_MS) / speed,
      );
      const startedAt = performance.now();

      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - startedAt) / duration));
        if (options.reducedMotion) {
          const easeOut = 1 - Math.pow(1 - t, 2);
          drawFrame(1, 1, 1, baseSize, 1 - easeOut);
        } else {
          const sample = sampleSmoothSplash(t, maxScale);
          drawFrame(sample.scale, sample.scrimOpacity, sample.markOpacity, baseSize, 1);
        }
        if (t >= 1) {
          rafId = null;
          canvas.hidden = true;
          options.onFinish?.();
          return;
        }
        rafId = requestAnimationFrame(step);
      };

      rafId = requestAnimationFrame(step);
    };

    cancelFrames = scheduleAfterTwoFrames(() => {
      cancelFrames = null;
      if (options.holdMs > 0) {
        holdTimer = setTimeout(() => {
          holdTimer = null;
          launch();
        }, options.holdMs);
      } else {
        launch();
      }
    });
  };

  return {
    id: "canvas-2d",
    play,
    cancel,
    destroy: () => {
      cancel();
      canvas.remove();
    },
  };
}

/** Variant C: Compact pre-promoted SVG compositor (72vmax wings, safe clearance scale, C∞ WAAPI) + hydration gate. */
function createDeferredGateEngine(host: HTMLElement): SplashEngineInstance {
  const overlay = document.createElement("div");
  overlay.className = "sp-overlay sp-compact-svg";
  overlay.hidden = true;

  const scrim = document.createElement("div");
  scrim.className = "sp-scrim";

  const stage = document.createElement("div");
  stage.className = "sp-compact-stage";

  for (const dir of ["t", "b", "l", "r"] as const) {
    const wing = document.createElement("div");
    wing.className = `sp-compact-wing sp-compact-wing-${dir}`;
    stage.appendChild(wing);
  }
  const maskSvg = makeOptimusSvg("mask", "sp-svg-layer");
  const markSvg = makeOptimusSvg("mark", "sp-svg-layer sp-svg-mark");
  stage.append(maskSvg, markSvg);

  overlay.append(scrim, stage);
  host.appendChild(overlay);

  let animations: Animation[] = [];
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelFrames: (() => void) | null = null;

  const cancel = () => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (cancelFrames) {
      cancelFrames();
      cancelFrames = null;
    }
    for (const anim of animations) anim.cancel();
    animations = [];
    overlay.hidden = true;
  };

  const play = (options: PlayOptions) => {
    cancel();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const baseSize = computeSplashBaseSize(vw);
    const maxScale = computeClearanceScale(vw, vh, baseSize);

    // 2x natural stage starts at scale(0.5) so zoomed SVG edges stay crisp at moderate scale.
    stage.style.width = `${(baseSize * 2).toFixed(2)}px`;
    stage.style.height = `${(baseSize * 2).toFixed(2)}px`;
    stage.style.transform = "scale(0.5) translateZ(0)";
    scrim.style.opacity = "1";
    markSvg.style.opacity = "1";
    overlay.style.opacity = "1";
    overlay.hidden = false;

    const launch = () => {
      options.onExitStart?.({ maxScale: options.reducedMotion ? 1 : maxScale });
      const speed = Math.max(0.1, options.speed);

      if (options.reducedMotion) {
        const dur = Math.round(SPLASH_REDUCED_DURATION_MS / speed);
        const fade = overlay.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: dur,
          easing: "ease-out",
          fill: "forwards",
        });
        animations = [fade];
        fade.onfinish = () => {
          cancel();
          options.onFinish?.();
        };
        return;
      }

      const duration = Math.round(SPLASH_BASE_DURATION_MS / speed);
      const samples = sampleSmoothTimeline(maxScale, 48);
      const stageFrames: Keyframe[] = [];
      const markFrames: Keyframe[] = [];
      const scrimFrames: Keyframe[] = [];

      for (const s of samples) {
        stageFrames.push({
          offset: s.t,
          transform: `scale(${(s.scale * 0.5).toFixed(4)}) translateZ(0)`,
        });
        markFrames.push({ offset: s.t, opacity: Number(s.markOpacity.toFixed(4)) });
        scrimFrames.push({ offset: s.t, opacity: Number(s.scrimOpacity.toFixed(4)) });
      }

      const timing: KeyframeAnimationOptions = { duration, easing: "linear", fill: "forwards" };
      const group = [
        stage.animate(stageFrames, timing),
        markSvg.animate(markFrames, timing),
        scrim.animate(scrimFrames, timing),
      ];
      const syncStart = document.timeline.currentTime;
      if (syncStart !== null) {
        for (const anim of group) anim.startTime = syncStart;
      }
      animations = group;
      group[0]!.onfinish = () => {
        cancel();
        options.onFinish?.();
      };
    };

    cancelFrames = scheduleAfterTwoFrames(() => {
      cancelFrames = null;
      if (options.holdMs > 0) {
        holdTimer = setTimeout(() => {
          holdTimer = null;
          launch();
        }, options.holdMs);
      } else {
        launch();
      }
    });
  };

  return {
    id: "deferred-gate",
    play,
    cancel,
    destroy: () => {
      cancel();
      overlay.remove();
    },
  };
}

/** Legacy 04364e08 reproduction: exact 260vmax wings, scale(23)=46x, dynamic will-change, 6 cubic-bezier stops. */
function createLegacyEngine(host: HTMLElement): SplashEngineInstance {
  const overlay = document.createElement("div");
  overlay.className = "sp-overlay sp-legacy";
  overlay.hidden = true;

  const scrim = document.createElement("div");
  scrim.className = "sp-legacy-scrim";

  const stage = document.createElement("div");
  stage.className = "sp-legacy-stage";

  for (const dir of ["t", "b", "l", "r"] as const) {
    const wing = document.createElement("div");
    wing.className = `sp-legacy-wing sp-legacy-wing-${dir}`;
    stage.appendChild(wing);
  }
  const maskSvg = makeOptimusSvg("mask", "sp-svg-layer");
  const markSvg = makeOptimusSvg("mark", "sp-svg-layer sp-legacy-mark");
  stage.append(maskSvg, markSvg);

  overlay.append(scrim, stage);
  host.appendChild(overlay);

  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let cleanupTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelFrames: (() => void) | null = null;
  let activeEndHandler: ((event: AnimationEvent) => void) | null = null;

  const cancel = () => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (cleanupTimer !== null) {
      clearTimeout(cleanupTimer);
      cleanupTimer = null;
    }
    if (cancelFrames) {
      cancelFrames();
      cancelFrames = null;
    }
    if (activeEndHandler) {
      stage.removeEventListener("animationend", activeEndHandler);
      activeEndHandler = null;
    }
    delete overlay.dataset.state;
    delete overlay.dataset.reduced;
    overlay.hidden = true;
  };

  const play = (options: PlayOptions) => {
    cancel();
    const speed = Math.max(0.1, options.speed);
    const dur = Math.round(
      (options.reducedMotion ? SPLASH_REDUCED_DURATION_MS : SPLASH_BASE_DURATION_MS) / speed,
    );
    overlay.style.setProperty("--legacy-dur", `${dur}ms`);
    if (options.reducedMotion) overlay.dataset.reduced = "1";
    overlay.hidden = false;

    const launch = () => {
      options.onExitStart?.({ maxScale: options.reducedMotion ? 1 : SPLASH_LEGACY_FINAL_SCALE });
      overlay.dataset.state = "exiting";

      const finish = () => {
        cancel();
        options.onFinish?.();
      };
      activeEndHandler = (event: AnimationEvent) => {
        if (
          event.animationName === "sp-legacy-logo-scale" ||
          event.animationName === "sp-legacy-fade-exit"
        ) {
          finish();
        }
      };
      stage.addEventListener("animationend", activeEndHandler);
      cleanupTimer = setTimeout(finish, dur + 140);
    };

    cancelFrames = scheduleAfterTwoFrames(() => {
      cancelFrames = null;
      if (options.holdMs > 0) {
        holdTimer = setTimeout(() => {
          holdTimer = null;
          launch();
        }, options.holdMs);
      } else {
        launch();
      }
    });
  };

  return {
    id: "legacy",
    play,
    cancel,
    destroy: () => {
      cancel();
      overlay.remove();
    },
  };
}

export function createSplashEngine(id: SplashEngineId, host: HTMLElement): SplashEngineInstance {
  switch (id) {
    case "gpu-bitmap":
      return createGpuBitmapEngine(host);
    case "canvas-2d":
      return createCanvas2DEngine(host);
    case "deferred-gate":
      return createDeferredGateEngine(host);
    case "legacy":
      return createLegacyEngine(host);
  }
}
