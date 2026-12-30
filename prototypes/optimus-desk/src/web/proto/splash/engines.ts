// oxlint-disable effecttsgo/global-timers -- standalone browser proto splash engines
import {
  computePortalTarget,
  computeSplashBaseSize,
  OPTIMUS_MARK_PATHS,
  OPTIMUS_SILHOUETTE_PATH,
  sampleFlyIn,
  sampleSmoothSplash,
  sampleSmoothTimeline,
  SPLASH_BASE_DURATION_MS,
  SPLASH_FLY_IN_DURATION_MS,
  SPLASH_LEGACY_FINAL_SCALE,
  SPLASH_REDUCED_DURATION_MS,
} from "./curve.ts";

export type SplashEngineId = "canvas-2d" | "gpu-bitmap" | "deferred-gate" | "legacy";
export type SplashCycleMode = "full" | "exit-only";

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
    id: "canvas-2d",
    shortLabel: "A · Canvas 2D",
    title: "1:1 X Vector Portal — Zero Fade-Out (Canvas 2D)",
    badge: "1:1 X",
    summary:
      "Суцільний білий герб #FFF без fade-out (opacity = 1 завжди) + прозорі прорізи. Камера плавно залітає у ромб чола до повного вильоту білих стінок за межі екрана. 0 пікселізації, ~3 MB VRAM.",
    defersHydration: false,
  },
  {
    id: "gpu-bitmap",
    shortLabel: "B · GPU Bitmap",
    title: "2-LOD Pre-baked GPU Bitmap + 4 Curtains (WAAPI)",
    badge: "Compositor",
    summary:
      "Той самий 1:1 X портал без fade-out на compositor-потоці WAAPI: 1024² базовий + 1024² forehead-тайл + 4 untextured шторки.",
    defersHydration: false,
  },
  {
    id: "deferred-gate",
    shortLabel: "C · Canvas+Gate",
    title: "1:1 X Vector Portal + Deferred Hydration Gate",
    badge: "Gate",
    summary:
      "Ідентичний чіткий 1:1 X векторний портал без fade-out + пауза важкої гідратації Desk до фінішу splash (0 фризів на холодному старті).",
    defersHydration: true,
  },
  {
    id: "legacy",
    shortLabel: "Old · 04364e08",
    title: "Старий прод (04364e08 з fade-out) для порівняння",
    badge: "Fade-out",
    summary:
      "Попередня версія для A/B: білий герб розчиняється (opacity 1→0 на 81–93%), крила 260vmax, 6 кускових cubic-bezier зі стрибками.",
    defersHydration: false,
  },
];

export interface PlayOptions {
  readonly speed: number;
  readonly reducedMotion: boolean;
  readonly holdMs: number;
  readonly cycleMode: SplashCycleMode;
  readonly onExitStart?: (meta: { readonly maxScale: number }) => void;
  readonly onFinish?: () => void;
}

export interface RenderAtOptions {
  readonly phase: "flyin" | "hold" | "exit";
  readonly progress: number;
}

export interface SplashEngineInstance {
  readonly id: SplashEngineId;
  play(options: PlayOptions): void;
  renderAt?(options: RenderAtOptions): void;
  cancel(): void;
  destroy(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

// LOD1 covers SVG [-10, 110] = 120u (full crest + outer #000 margin, crisp up to 14x)
const LOD1_SIZE = 1024;
const LOD1_PAD = 10;
const LOD1_SPAN = 100 + LOD1_PAD * 2; // 120u

// LOD2 covers SVG centered on forehead diamond (50, 16.6): span 44u => x in [28, 72], y in [-5.4, 38.6]
const LOD2_SIZE = 1024;
const LOD2_CX = 50;
const LOD2_CY = 16.6;
const LOD2_SPAN = 44;

let cachedPortalPath2D: Path2D | null = null;
let cachedMarkPaths2D: ReadonlyArray<{ readonly path: Path2D; readonly evenOdd: boolean }> | null =
  null;
let cachedLodBitmaps: {
  readonly lod1: HTMLCanvasElement;
  readonly lod2: HTMLCanvasElement;
} | null = null;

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

/**
 * Pre-bakes one composite sprite (outer #000 veil + punched silhouette + 100% solid #FFF crest).
 * Transparent pixels inside the sprite correspond ONLY to the interior gaps of the Optimus crest.
 */
function bakeCompositeSprite(
  pixelSize: number,
  svgOriginX: number,
  svgOriginY: number,
  svgSpan: number,
): HTMLCanvasElement {
  const { portal, marks } = getPath2DCache();
  const unitPx = pixelSize / svgSpan;
  const canvas = document.createElement("canvas");
  canvas.width = pixelSize;
  canvas.height = pixelSize;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  // 1. Solid #000 outer veil
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, pixelSize, pixelSize);

  // 2. Punch out silhouette so interior gaps are transparent
  ctx.save();
  ctx.scale(unitPx, unitPx);
  ctx.translate(-svgOriginX, -svgOriginY);
  ctx.globalCompositeOperation = "destination-out";
  ctx.fill(portal);

  // 3. Draw 100% solid #FFFFFF Optimus emblem on top (never fades out)
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#ffffff";
  for (const item of marks) {
    ctx.fill(item.path, item.evenOdd ? "evenodd" : "nonzero");
  }
  ctx.restore();

  return canvas;
}

function getPrebakedLodBitmaps() {
  if (!cachedLodBitmaps) {
    cachedLodBitmaps = {
      lod1: bakeCompositeSprite(LOD1_SIZE, -LOD1_PAD, -LOD1_PAD, LOD1_SPAN),
      lod2: bakeCompositeSprite(
        LOD2_SIZE,
        LOD2_CX - LOD2_SPAN * 0.5,
        LOD2_CY - LOD2_SPAN * 0.5,
        LOD2_SPAN,
      ),
    };
  }
  return cachedLodBitmaps;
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

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  if (radius <= 0.5) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Draws a crisp simulated Android home screen behind the launching app window in "Full Cycle" mode
 * (modeled directly on Tao's home screen in the X launch recording: dark botanical tone, widget,
 * icon grid, bottom dock with T3 / X / Optimus / Telegram, and Google search pill).
 */
function drawAndroidHomeMockup(
  ctx: CanvasRenderingContext2D,
  vw: number,
  vh: number,
  homeScale: number,
  homeDim: number,
) {
  ctx.save();
  ctx.fillStyle = "#080b07";
  ctx.fillRect(0, 0, vw, vh);

  ctx.translate(vw * 0.5, vh * 0.5);
  ctx.scale(homeScale, homeScale);
  ctx.translate(-vw * 0.5, -vh * 0.5);

  // Subtle dark botanical radial wallpaper matching Tao's Pixel screen
  const bgGrad = ctx.createRadialGradient(
    vw * 0.52,
    vh * 0.44,
    vw * 0.08,
    vw * 0.5,
    vh * 0.5,
    vh * 0.65,
  );
  bgGrad.addColorStop(0, "#3b4728");
  bgGrad.addColorStop(0.55, "#192013");
  bgGrad.addColorStop(1, "#070907");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, vw, vh);

  // Date header
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.font = `600 ${Math.round(vw * 0.044)}px system-ui, -apple-system, sans-serif`;
  ctx.fillText("Wed, Dec 30", vw * 0.07, vh * 0.11);
  ctx.fillStyle = "rgba(255,255,255,0.68)";
  ctx.font = `500 ${Math.round(vw * 0.032)}px system-ui, -apple-system, sans-serif`;
  ctx.fillText("3°C", vw * 0.11, vh * 0.145);

  // Health / Steps card widget
  const cardX = vw * 0.055;
  const cardY = vh * 0.18;
  const cardW = vw * 0.89;
  const cardH = vh * 0.21;
  ctx.fillStyle = "rgba(20, 22, 18, 0.9)";
  drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, 20);
  ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cardX + cardW * 0.24, cardY + cardH * 0.56, cardH * 0.28, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "rgba(18, 92, 84, 0.85)";
  drawRoundedRectPath(
    ctx,
    cardX + cardW * 0.51,
    cardY + cardH * 0.22,
    cardW * 0.43,
    cardH * 0.3,
    12,
  );
  ctx.fill();

  ctx.fillStyle = "rgba(38, 42, 38, 0.85)";
  drawRoundedRectPath(
    ctx,
    cardX + cardW * 0.51,
    cardY + cardH * 0.58,
    cardW * 0.43,
    cardH * 0.3,
    12,
  );
  ctx.fill();

  // App icon grid (2 rows of 4 circles)
  const iconR = Math.max(22, Math.min(30, vw * 0.064));
  const cols = [0.16, 0.386, 0.614, 0.84];
  const rows = [
    { y: 0.48, colors: ["#2b2d2b", "#1e2022", "#222624", "#121216"] },
    { y: 0.69, colors: ["#181a1c", "#f4f4f5", "#e4e4e7", "#22a558"] },
  ];
  for (const row of rows) {
    for (let i = 0; i < cols.length; i++) {
      ctx.fillStyle = row.colors[i]!;
      ctx.beginPath();
      ctx.arc(vw * cols[i]!, vh * row.y, iconR, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Bottom dock icons (T3, X, [Optimus slot launched], Telegram)
  const dockY = vh * 0.834;
  const dockItems = [
    { x: 0.16, bg: "#09090b", label: "T3", fg: "#ffffff" },
    { x: 0.38, bg: "#09090b", label: "X", fg: "#ffffff" },
    { x: 0.84, bg: "#29a9eb", label: "✈", fg: "#ffffff" },
  ];
  for (const item of dockItems) {
    ctx.fillStyle = item.bg;
    ctx.beginPath();
    ctx.arc(vw * item.x, dockY, iconR, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = item.fg;
    ctx.font = `700 ${Math.round(iconR * 0.72)}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(item.label, vw * item.x, dockY + 1);
  }
  ctx.textAlign = "start";
  ctx.textBaseline = "alphabetic";

  // Bottom Google search pill
  const pillW = vw * 0.86;
  const pillH = Math.max(36, vh * 0.05);
  ctx.fillStyle = "rgba(38, 40, 32, 0.88)";
  drawRoundedRectPath(ctx, (vw - pillW) * 0.5, vh * 0.905, pillW, pillH, pillH * 0.5);
  ctx.fill();

  // Dim overlay as app launches
  if (homeDim > 0.002) {
    ctx.fillStyle = `rgba(0, 0, 0, ${homeDim.toFixed(3)})`;
    ctx.fillRect(0, 0, vw, vh);
  }
  ctx.restore();
}

/**
 * Shared 1:1 X Vector Canvas 2D Engine (used by both Variant A and Variant C with hydration gate).
 * Renders Phase 1 (Android dock fly-in) -> Hold (0px jump) -> Phase 2 (100% solid #FFFFFF emblem
 * with transparent cutouts + forehead-diamond focal glide, zero fade-out).
 */
function createCanvas2DEngine(
  host: HTMLElement,
  id: "canvas-2d" | "deferred-gate",
): SplashEngineInstance {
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

  const drawMarks = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    unit: number,
    focalX: number,
    focalY: number,
    alpha = 1,
  ) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(unit, unit);
    ctx.translate(-focalX, -focalY);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = alpha;
    ctx.fillStyle = "#ffffff";
    for (const item of marks) {
      ctx.fill(item.path, item.evenOdd ? "evenodd" : "nonzero");
    }
    ctx.restore();
  };

  const drawFlyInFrame = (p: number, baseSize: number) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh);

    const sample = sampleFlyIn(p, vw, vh, baseSize);

    // 1. Android home screen mockup beneath expanding black app window
    if (sample.p < 0.98) {
      drawAndroidHomeMockup(ctx, vw, vh, sample.homeScale, sample.homeDim);
    }

    // 2. Expanding #000000 rounded Android app launch window
    ctx.save();
    ctx.fillStyle = "#000000";
    drawRoundedRectPath(
      ctx,
      sample.winLeft,
      sample.winTop,
      sample.winWidth,
      sample.winHeight,
      sample.winRadius,
    );
    ctx.fill();
    ctx.clip();

    // 3. Solid #FFFFFF Optimus emblem gliding from bottom dock to exact center (scale -> 1.0000)
    const unit = (baseSize * sample.scale) / 100;
    drawMarks(ctx, sample.cx, sample.cy, unit, 50, 50, 1);
    ctx.restore();
  };

  const drawPortalFrame = (
    scale: number,
    focalX: number,
    focalY: number,
    scrimAlpha: number,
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

    // 1. Solid #000000 outer veil (never fades out!)
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = overallAlpha;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, vw, vh);

    // 2. Vector silhouette portal cutout — interior gaps become transparent windows onto the app
    if (scrimAlpha < 0.999) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(unit, unit);
      ctx.translate(-focalX, -focalY);
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = 1;
      ctx.fill(portal);
      ctx.restore();

      // 3. Inner scrim reveal: darkens only the transparent cutouts (outer #000 stays #000)
      if (scrimAlpha > 0.002) {
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = scrimAlpha * overallAlpha;
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, vw, vh);
      }
    }

    // 4. 100% solid #FFFFFF Optimus emblem — ZERO fade-out (overallAlpha only for reduced-motion)
    drawMarks(ctx, cx, cy, unit, focalX, focalY, overallAlpha);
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

  const renderAt = (options: RenderAtOptions) => {
    cancel();
    resize();
    const baseSize = computeSplashBaseSize(vw);
    const target = computePortalTarget(vw, vh, baseSize);
    canvas.hidden = false;

    if (options.phase === "flyin") {
      drawFlyInFrame(options.progress, baseSize);
      return;
    }
    if (options.phase === "hold") {
      drawPortalFrame(1, 50, 50, 1, baseSize, 1);
      return;
    }
    const sample = sampleSmoothSplash(options.progress, target.clearanceScale, target.focalY);
    drawPortalFrame(sample.scale, sample.focalX, sample.focalY, sample.scrimOpacity, baseSize, 1);
  };

  const play = (options: PlayOptions) => {
    cancel();
    resize();
    const baseSize = computeSplashBaseSize(vw);
    const target = computePortalTarget(vw, vh, baseSize);
    const speed = Math.max(0.1, options.speed);
    canvas.hidden = false;

    const launchExit = () => {
      options.onExitStart?.({ maxScale: options.reducedMotion ? 1 : target.clearanceScale });
      const duration = Math.round(
        (options.reducedMotion ? SPLASH_REDUCED_DURATION_MS : SPLASH_BASE_DURATION_MS) / speed,
      );
      const startedAt = performance.now();

      const stepExit = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - startedAt) / duration));
        if (options.reducedMotion) {
          const easeOut = 1 - Math.pow(1 - t, 2);
          drawPortalFrame(1, 50, 50, 1, baseSize, 1 - easeOut);
        } else {
          const sample = sampleSmoothSplash(t, target.clearanceScale, target.focalY);
          drawPortalFrame(
            sample.scale,
            sample.focalX,
            sample.focalY,
            sample.scrimOpacity,
            baseSize,
            1,
          );
        }
        if (t >= 1) {
          rafId = null;
          canvas.hidden = true;
          options.onFinish?.();
          return;
        }
        rafId = requestAnimationFrame(stepExit);
      };

      rafId = requestAnimationFrame(stepExit);
    };

    const startHoldThenExit = () => {
      // Exact idle resting pose (scale = 1.0000, centered at 50,50) — zero size jump!
      drawPortalFrame(1, 50, 50, 1, baseSize, 1);
      if (options.holdMs > 0) {
        holdTimer = setTimeout(() => {
          holdTimer = null;
          launchExit();
        }, options.holdMs);
      } else {
        launchExit();
      }
    };

    if (options.cycleMode === "full" && !options.reducedMotion) {
      drawFlyInFrame(0, baseSize);
      cancelFrames = scheduleAfterTwoFrames(() => {
        cancelFrames = null;
        const flyDur = Math.round(SPLASH_FLY_IN_DURATION_MS / speed);
        const flyStart = performance.now();

        const stepFlyIn = (now: number) => {
          const p = Math.min(1, Math.max(0, (now - flyStart) / flyDur));
          drawFlyInFrame(p, baseSize);
          if (p >= 1) {
            rafId = null;
            startHoldThenExit();
            return;
          }
          rafId = requestAnimationFrame(stepFlyIn);
        };

        rafId = requestAnimationFrame(stepFlyIn);
      });
    } else {
      drawPortalFrame(1, 50, 50, 1, baseSize, 1);
      cancelFrames = scheduleAfterTwoFrames(() => {
        cancelFrames = null;
        startHoldThenExit();
      });
    }
  };

  return {
    id,
    play,
    renderAt,
    cancel,
    destroy: () => {
      cancel();
      canvas.remove();
    },
  };
}

/**
 * Variant B: 2-LOD Pre-baked GPU Bitmap (512x512 base + 1024x1024 forehead tile) + 4 untextured
 * solid-color curtains running 100% on the compositor thread via WAAPI (zero fade-out!).
 */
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

  const lods = getPrebakedLodBitmaps();
  const lod1Canvas = document.createElement("canvas");
  lod1Canvas.className = "sp-bitmap-layer sp-bitmap-lod1";
  copyCanvasTo(lods.lod1, lod1Canvas);

  const lod2Canvas = document.createElement("canvas");
  lod2Canvas.className = "sp-bitmap-layer sp-bitmap-lod2";
  copyCanvasTo(lods.lod2, lod2Canvas);

  overlay.append(
    scrim,
    topCurtain,
    bottomCurtain,
    leftCurtain,
    rightCurtain,
    lod1Canvas,
    lod2Canvas,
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

  /**
   * Computes exact compositor transforms for LOD1 (centered at SVG 50,50, span 120u),
   * LOD2 (centered at SVG 50,16.6, span 44u), and the 4 outer #000 curtains so there is never
   * a 1px seam at any scale from 0.76x to 150x.
   */
  const poseForSample = (
    scale: number,
    focalY: number,
    baseSize: number,
    vw: number,
    vh: number,
  ) => {
    const unit = (baseSize * scale) / 100;
    // Switch to LOD2 only once LOD2's 44u span fully covers the entire viewport (no clipped brows!)
    const lod2HalfPx = LOD2_SPAN * 0.48 * unit;
    const lod2Dy = (LOD2_CY - focalY) * unit;
    const useLod2 = lod2HalfPx >= vw * 0.52 && lod2HalfPx - Math.abs(lod2Dy) >= vh * 0.52;

    // Offset of sprite center relative to viewport center (where focal point (50, focalY) sits)
    const lod1Dy = (50 - focalY) * unit;

    // Curtain inner edges sit slightly inside the active sprite's solid black border (safe overlap)
    const activeSpan = useLod2 ? LOD2_SPAN : LOD1_SPAN;
    const activeDy = useLod2 ? lod2Dy : lod1Dy;
    const safeHalf = activeSpan * 0.45 * unit;
    const maxShift = Math.max(vw, vh) * 0.75;

    const topShift = Math.min(maxShift, Math.max(0, safeHalf - activeDy));
    const botShift = Math.min(maxShift, Math.max(0, safeHalf + activeDy));
    const sideShift = Math.min(maxShift, safeHalf);

    return {
      useLod2,
      lod1Tf: `translate3d(0, ${lod1Dy.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`,
      lod2Tf: `translate3d(0, ${lod2Dy.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`,
      topTf: `translate3d(0, ${(-topShift).toFixed(2)}px, 0)`,
      botTf: `translate3d(0, ${botShift.toFixed(2)}px, 0)`,
      leftTf: `translate3d(${(-sideShift).toFixed(2)}px, 0, 0)`,
      rightTf: `translate3d(${sideShift.toFixed(2)}px, 0, 0)`,
    };
  };

  const applyIdlePose = (baseSize: number, vw: number, vh: number) => {
    const lod1Css = `${((baseSize * LOD1_SPAN) / 100).toFixed(2)}px`;
    const lod2Css = `${((baseSize * LOD2_SPAN) / 100).toFixed(2)}px`;
    lod1Canvas.style.width = lod1Css;
    lod1Canvas.style.height = lod1Css;
    lod2Canvas.style.width = lod2Css;
    lod2Canvas.style.height = lod2Css;

    const pose = poseForSample(1, 50, baseSize, vw, vh);
    lod1Canvas.style.transform = pose.lod1Tf;
    lod1Canvas.style.opacity = "1";
    lod2Canvas.style.transform = pose.lod2Tf;
    lod2Canvas.style.opacity = "0";
    scrim.style.opacity = "1";
    overlay.style.opacity = "1";
    topCurtain.style.transform = pose.topTf;
    bottomCurtain.style.transform = pose.botTf;
    leftCurtain.style.transform = pose.leftTf;
    rightCurtain.style.transform = pose.rightTf;
  };

  const renderAt = (options: RenderAtOptions) => {
    cancel();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const baseSize = computeSplashBaseSize(vw);
    const target = computePortalTarget(vw, vh, baseSize);
    applyIdlePose(baseSize, vw, vh);
    overlay.hidden = false;

    if (options.phase === "flyin") {
      const f = sampleFlyIn(options.progress, vw, vh, baseSize);
      const dx = f.cx - vw * 0.5;
      const dy = f.cy - vh * 0.5;
      lod1Canvas.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${f.scale.toFixed(4)})`;
      lod1Canvas.style.opacity = "1";
      lod2Canvas.style.opacity = "0";
      scrim.style.opacity = "1";
      return;
    }
    if (options.phase === "hold") return;

    const s = sampleSmoothSplash(options.progress, target.clearanceScale, target.focalY);
    const pose = poseForSample(s.scale, s.focalY, baseSize, vw, vh);
    lod1Canvas.style.transform = pose.lod1Tf;
    lod1Canvas.style.opacity = pose.useLod2 ? "0" : "1";
    lod2Canvas.style.transform = pose.lod2Tf;
    lod2Canvas.style.opacity = pose.useLod2 ? "1" : "0";
    scrim.style.opacity = s.scrimOpacity.toFixed(4);
    topCurtain.style.transform = pose.topTf;
    bottomCurtain.style.transform = pose.botTf;
    leftCurtain.style.transform = pose.leftTf;
    rightCurtain.style.transform = pose.rightTf;
  };

  const play = (options: PlayOptions) => {
    cancel();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const baseSize = computeSplashBaseSize(vw);
    const target = computePortalTarget(vw, vh, baseSize);
    const speed = Math.max(0.1, options.speed);
    applyIdlePose(baseSize, vw, vh);
    overlay.hidden = false;

    const launchExit = () => {
      options.onExitStart?.({ maxScale: options.reducedMotion ? 1 : target.clearanceScale });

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
      const samples = sampleSmoothTimeline(target.clearanceScale, 64, target.focalY);

      const lod1Frames: Keyframe[] = [];
      const lod2Frames: Keyframe[] = [];
      const scrimFrames: Keyframe[] = [];
      const topFrames: Keyframe[] = [];
      const bottomFrames: Keyframe[] = [];
      const leftFrames: Keyframe[] = [];
      const rightFrames: Keyframe[] = [];

      for (const s of samples) {
        const pose = poseForSample(s.scale, s.focalY, baseSize, vw, vh);
        lod1Frames.push({ offset: s.t, transform: pose.lod1Tf, opacity: pose.useLod2 ? 0 : 1 });
        lod2Frames.push({ offset: s.t, transform: pose.lod2Tf, opacity: pose.useLod2 ? 1 : 0 });
        scrimFrames.push({ offset: s.t, opacity: Number(s.scrimOpacity.toFixed(4)) });
        topFrames.push({ offset: s.t, transform: pose.topTf });
        bottomFrames.push({ offset: s.t, transform: pose.botTf });
        leftFrames.push({ offset: s.t, transform: pose.leftTf });
        rightFrames.push({ offset: s.t, transform: pose.rightTf });
      }

      const timing: KeyframeAnimationOptions = { duration, easing: "linear", fill: "forwards" };
      const group = [
        lod1Canvas.animate(lod1Frames, timing),
        lod2Canvas.animate(lod2Frames, timing),
        scrim.animate(scrimFrames, timing),
        topCurtain.animate(topFrames, timing),
        bottomCurtain.animate(bottomFrames, timing),
        leftCurtain.animate(leftFrames, timing),
        rightCurtain.animate(rightFrames, timing),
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

    const startHoldThenExit = () => {
      for (const anim of animations) anim.cancel();
      animations = [];
      applyIdlePose(baseSize, vw, vh);
      if (options.holdMs > 0) {
        holdTimer = setTimeout(() => {
          holdTimer = null;
          launchExit();
        }, options.holdMs);
      } else {
        launchExit();
      }
    };

    cancelFrames = scheduleAfterTwoFrames(() => {
      cancelFrames = null;
      if (options.cycleMode === "full" && !options.reducedMotion) {
        const flyDur = Math.round(SPLASH_FLY_IN_DURATION_MS / speed);
        const flyFrames: Keyframe[] = [];
        for (let i = 0; i <= 24; i++) {
          const f = sampleFlyIn(i / 24, vw, vh, baseSize);
          const dx = f.cx - vw * 0.5;
          const dy = f.cy - vh * 0.5;
          flyFrames.push({
            offset: i / 24,
            transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${f.scale.toFixed(4)})`,
          });
        }
        const flyAnim = lod1Canvas.animate(flyFrames, {
          duration: flyDur,
          easing: "linear",
          fill: "forwards",
        });
        animations = [flyAnim];
        flyAnim.onfinish = startHoldThenExit;
      } else {
        startHoldThenExit();
      }
    });
  };

  return {
    id: "gpu-bitmap",
    play,
    renderAt,
    cancel,
    destroy: () => {
      cancel();
      overlay.remove();
    },
  };
}

/** Legacy 04364e08 reproduction: exact 260vmax wings, scale(23)=46x, fade-out markOpacity 1->0. */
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
    const dur = Math.round((options.reducedMotion ? SPLASH_REDUCED_DURATION_MS : 510) / speed);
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
    case "canvas-2d":
      return createCanvas2DEngine(host, "canvas-2d");
    case "gpu-bitmap":
      return createGpuBitmapEngine(host);
    case "deferred-gate":
      return createCanvas2DEngine(host, "deferred-gate");
    case "legacy":
      return createLegacyEngine(host);
  }
}
