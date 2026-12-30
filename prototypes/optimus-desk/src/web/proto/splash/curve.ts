/**
 * Frame-by-frame X Android launch & portal splash geometry (audited from native 45fps recording).
 *
 * Key invariants verified against real X frames F34..F80:
 * 1. Phase 1 (fly-in, 460ms): icon rises from bottom dock to exact viewport center and arrives at
 *    scale = 1.000 with zero size jump into the loading hold or Phase 2 pre-dip.
 * 2. Phase 2 (exit, 528ms): C-infinity smooth pre-dip (1.000 -> ~0.76) followed by monotonic
 *    super-exponential zoom-through.
 * 3. ZERO fade-out of the white emblem: markOpacity is strictly 1.0 across the entire animation.
 *    The solid #FFFFFF crest + #000000 outer veil clear the viewport physically as the camera
 *    glides smoothly along the vertical symmetry axis (x = 50) through the transparent forehead
 *    diamond cutout until all four viewport corners lie strictly inside the transparent portal.
 */

export const SPLASH_BASE_DURATION_MS = 528;
export const SPLASH_FLY_IN_DURATION_MS = 460;
export const SPLASH_REDUCED_DURATION_MS = 180;
export const SPLASH_DIP_END_T = 0.515;
export const SPLASH_DIP_SCALE = 0.762;
export const SPLASH_LEGACY_FINAL_SCALE = 46;

/** White Optimus crest spans x in [6, 94] (88u) inside the 0..100 SVG viewBox. */
export const OPTIMUS_CREST_SPAN_RATIO = 0.88;

/** Measured X native Android 12+ splash icon width ratio: 126px / 576px = 21.875% of viewport width. */
export const X_SPLASH_CREST_VW_RATIO = 126 / 576;

/** Optimus silhouette cutout in 0..100 SVG coordinates (matches index.html 1:1). */
export const OPTIMUS_SILHOUETTE_PATH =
  "M6 8H17L18.5 14L20 10.5Q50 0.5 80 10.5L81.5 14L83 8H94L88.5 37L88 41.5L85.5 82.5L69 89.5L66.5 90.5L60.5 93.2L58.2 95H41.8L39.5 93.2L33.5 90.5L31 89.5L14.5 82.5L12 41.5L11.5 37Z";

/** Optimus emblem fill paths in 0..100 SVG coordinates (matches index.html 1:1). */
export const OPTIMUS_MARK_PATHS: ReadonlyArray<{
  readonly d: string;
  readonly evenOdd?: boolean;
}> = [
  {
    d: "M20 10.5Q50 0.5 80 10.5L76.5 19.5L50 30.5L23.5 19.5ZM39 14.5Q50 11 61 14.5L50 21.5Z",
    evenOdd: true,
  },
  {
    d: "M6 8L17 8L20.5 21.5L38.5 29L41.5 46.5L22.5 46.5L11.5 37ZM14.5 22L33.5 30L34.3 33.5L15.3 25.5ZM16.3 29.5L35.2 37.5L35.8 41L17.2 33Z",
    evenOdd: true,
  },
  {
    d: "M94 8L83 8L79.5 21.5L61.5 29L58.5 46.5L77.5 46.5L88.5 37ZM85.5 22L66.5 30L65.7 33.5L84.7 25.5ZM83.7 29.5L64.8 37.5L64.2 41L82.8 33Z",
    evenOdd: true,
  },
  { d: "M42 30.5L50 34.5L58 30.5L55.2 46.5L54.6 73L45.4 73L44.8 46.5Z" },
  { d: "M12 41.5L19 47L20.5 54.5L31 61L31 89.5L14.5 82.5Z" },
  { d: "M88 41.5L81 47L79.5 54.5L69 61L69 89.5L85.5 82.5Z" },
  {
    d: "M33.5 60.5L42.5 54L42.5 75.5L57.5 75.5L57.5 54L66.5 60.5L66.5 90.5L60.5 93.2L58 80L42 80L39.5 93.2L33.5 90.5Z",
  },
  { d: "M43.8 83L56.2 83L58.2 95L41.8 95Z" },
];

/**
 * Forehead diamond transparent cutout inside OPTIMUS_MARK_PATHS[0]:
 *   M39 14.5 Q50 11 61 14.5 L50 21.5 Z
 * Symmetrical around x = 50. Top arc at x = 50 ± w is yTop(w) = 12.75 + 1.75 * (w/11)^2;
 * bottom V-edges are yBot(w) = 21.5 - 7.0 * (w/11).
 */
const FOREHEAD_HALF_SPAN = 11;
const FOREHEAD_TOP_APEX = 12.75;
const FOREHEAD_TOP_SAG = 1.75;
const FOREHEAD_BOTTOM_APEX = 21.5;
const FOREHEAD_BOTTOM_DROP = 7.0;

/** C-infinity log-scale curve parameters fitted to X native frames F56..F80 (RMSE_log = 0.032). */
const CURVE_DIP_D = 0.5216;
const CURVE_DIP_A = 2.7789;
const CURVE_DIP_Q = 1.3951;
const CURVE_ZOOM_U0 = 0.6069;
const CURVE_ZOOM_W = 0.0799;
const CURVE_ZOOM_P = 1.5093;

export interface PortalTarget {
  readonly focalX: number;
  readonly focalY: number;
  readonly inscribedHalfW: number;
  readonly inscribedHalfH: number;
  readonly clearanceScale: number;
}

export interface SplashSample {
  readonly t: number;
  readonly scale: number;
  readonly focalX: number;
  readonly focalY: number;
  readonly scrimOpacity: number;
  /** Always 1.0 in the X-faithful solid-white portal (zero fade-out). */
  readonly markOpacity: number;
}

export interface FlyInSample {
  readonly p: number;
  /** Current icon center in CSS viewport pixels. */
  readonly cx: number;
  readonly cy: number;
  /** Current icon scale relative to baseSize (ends at exact 1.0000). */
  readonly scale: number;
  /** Expanding black Android launcher app window bounds in viewport pixels. */
  readonly winLeft: number;
  readonly winTop: number;
  readonly winWidth: number;
  readonly winHeight: number;
  readonly winRadius: number;
  /** Home screen wallpaper scale (subtle Android zoom-out 1.00 -> 0.94). */
  readonly homeScale: number;
  /** Home screen wallpaper dim opacity (0 -> 0.45). */
  readonly homeDim: number;
}

export function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function softplus(x: number): number {
  return x > 20 ? x : Math.log(1 + Math.exp(x));
}

function smootherstep01(u: number): number {
  const x = clamp01(u);
  return x * x * x * (x * (6 * x - 15) + 10);
}

/**
 * Calibrated SVG box size matching Android 12+ WebAPK maskable splash (160dp circle × 52.93% crest
 * = 84.7dp) and X's measured 21.88vw crest (85.3px on 390px viewport).
 * Because the white Optimus crest spans 88% of the 0..100 SVG box, baseSize = 24.86vw gives a
 * visible crest of 21.88vw — zero size jump from native Android splash on handoff.
 */
export function computeSplashBaseSize(viewportWidth: number): number {
  const targetBox = (viewportWidth * X_SPLASH_CREST_VW_RATIO) / OPTIMUS_CREST_SPAN_RATIO;
  return Math.max(88, Math.min(108, Number(targetBox.toFixed(2))));
}

/** Evaluates top and bottom boundaries of the transparent forehead diamond at x = 50 ± w. */
export function foreheadDiamondBounds(halfW: number): {
  readonly yTop: number;
  readonly yBot: number;
} {
  const r = Math.min(1, Math.abs(halfW) / FOREHEAD_HALF_SPAN);
  return {
    yTop: FOREHEAD_TOP_APEX + FOREHEAD_TOP_SAG * r * r,
    yBot: FOREHEAD_BOTTOM_APEX - FOREHEAD_BOTTOM_DROP * r,
  };
}

/**
 * Analytically solves the largest viewport-aspect-ratio rectangle inscribed inside the symmetric
 * forehead diamond cutout so all four viewport corners clear the solid white walls simultaneously.
 */
export function computePortalTarget(
  viewportWidth: number,
  viewportHeight: number,
  splashBaseSize = computeSplashBaseSize(viewportWidth),
): PortalTarget {
  const vw = Math.max(1, viewportWidth);
  const vh = Math.max(1, viewportHeight);
  const aspect = vw / vh;
  const availAtZero = FOREHEAD_BOTTOM_APEX - FOREHEAD_TOP_APEX; // 8.75u

  // Solve 2w / (8.75 - (7/11)w - (1.75/121)w^2) = aspect
  const a = (FOREHEAD_TOP_SAG / (FOREHEAD_HALF_SPAN * FOREHEAD_HALF_SPAN)) * aspect;
  const b = 2 + (FOREHEAD_BOTTOM_DROP / FOREHEAD_HALF_SPAN) * aspect;
  const c = availAtZero * aspect;
  const halfW = (-b + Math.sqrt(b * b + 4 * a * c)) / (2 * a);

  const { yTop, yBot } = foreheadDiamondBounds(halfW);
  const halfH = (yBot - yTop) * 0.5;
  const focalY = (yTop + yBot) * 0.5;

  const exactScaleX = (vw * 0.5) / ((halfW / 100) * splashBaseSize);
  const exactScaleY = (vh * 0.5) / ((halfH / 100) * splashBaseSize);
  // 12% margin guarantees zero antialiased white edge pixels remain inside the viewport at t = 1.
  const clearanceScale = Math.ceil(Math.max(exactScaleX, exactScaleY) * 1.12);

  return {
    focalX: 50,
    focalY,
    inscribedHalfW: halfW,
    inscribedHalfH: halfH,
    clearanceScale,
  };
}

export function computeClearanceScale(
  viewportWidth: number,
  viewportHeight: number,
  splashBaseSize = computeSplashBaseSize(viewportWidth),
): number {
  return computePortalTarget(viewportWidth, viewportHeight, splashBaseSize).clearanceScale;
}

const SP0 = Math.pow(softplus(-CURVE_ZOOM_U0 / CURVE_ZOOM_W), CURVE_ZOOM_P);
const SP1_SPAN = Math.pow(softplus((1 - CURVE_ZOOM_U0) / CURVE_ZOOM_W), CURVE_ZOOM_P) - SP0;
const DIP1 = -CURVE_DIP_D * (1 - Math.exp(-CURVE_DIP_A));

/**
 * Single analytic C-infinity curve fitted to native X frames F56..F80:
 * - Starts at exact 1.0000 with zero initial slope (q > 1)
 * - Smoothly pulls back to ~0.75..0.76 around t ≈ 0.50 (pre-dip)
 * - Reverses smoothly with zero velocity discontinuity into monotonic super-exponential zoom
 * - Hits exact finalScale at t = 1.0
 */
export function sampleSmoothScale(t: number, finalScale: number): number {
  const u = clamp01(t);
  if (u === 0) return 1;
  const zGain = (Math.log(Math.max(1.01, finalScale)) - DIP1) / SP1_SPAN;
  const dip = -CURVE_DIP_D * (1 - Math.exp(-CURVE_DIP_A * Math.pow(u, CURVE_DIP_Q)));
  const zoom = zGain * (Math.pow(softplus((u - CURVE_ZOOM_U0) / CURVE_ZOOM_W), CURVE_ZOOM_P) - SP0);
  return Math.exp(dip + zoom);
}

/**
 * Smooth C2 focal-point glide along x = 50:
 * - Locked dead-center at y = 50 across the entire pre-dip (t <= 0.48)
 * - Glides smoothly into the forehead diamond center (targetFocalY) as zoom ramps up (0.48..0.86)
 */
export function sampleFocalY(t: number, targetFocalY: number): number {
  const u = clamp01(t);
  if (u <= 0.48) return 50;
  if (u >= 0.86) return targetFocalY;
  const ease = smootherstep01((u - 0.48) / (0.86 - 0.48));
  return 50 + (targetFocalY - 50) * ease;
}

/**
 * Inner portal scrim opacity fitted to X's measured slitCenterRGB reveal (F69..F80: 0% -> 100%).
 * Keeps the interior gaps pure #000000 during the pre-dip, then smoothly reveals the UI inside
 * the transparent cutouts as the crest zooms forward.
 */
export function sampleScrimOpacity(t: number): number {
  const x = clamp01(t);
  if (x <= 0.54) return 1;
  if (x >= 0.99) return 0;
  const u = (x - 0.54) / (0.99 - 0.54);
  return Math.max(0, 1 - Math.pow(u, 1.45));
}

/**
 * White emblem opacity: ALWAYS 1.0 (100% solid #FFFFFF, zero fade-out), matching X frames F56..F79
 * where max white RGB stays 255,255,255 on every frame until the white walls physically leave
 * the viewport.
 */
export function sampleMarkOpacity(_t: number): number {
  return 1;
}

export function sampleSmoothSplash(
  t: number,
  finalScale: number,
  targetFocalY = 16.59,
): SplashSample {
  const x = clamp01(t);
  return {
    t: x,
    scale: sampleSmoothScale(x, finalScale),
    focalX: 50,
    focalY: sampleFocalY(x, targetFocalY),
    scrimOpacity: sampleScrimOpacity(x),
    markOpacity: 1,
  };
}

/**
 * Phase 1 Android launcher fly-in (modeled on X video F34..F56):
 * Icon launches from bottom dock slot, rounded #000 app window expands to fill the screen, and
 * the white crest rises smoothly to exact viewport center at scale = 1.0000 (0.0px handoff jump).
 */
export function sampleFlyIn(
  p: number,
  viewportWidth: number,
  viewportHeight: number,
  splashBaseSize = computeSplashBaseSize(viewportWidth),
): FlyInSample {
  const u = clamp01(p);
  const startCx = viewportWidth * 0.585;
  const startCy = viewportHeight * 0.834;
  const endCx = viewportWidth * 0.5;
  const endCy = viewportHeight * 0.5;

  // Dock circle ~12.85% of viewport width (measured 74px / 576px on Tao's phone).
  const dockCircle = Math.max(48, Math.min(64, viewportWidth * 0.1285));
  // Dock crest ~0.50x of final splash crest (measured 48px dock -> ~96px splash).
  const startScale = (dockCircle * 0.72) / (splashBaseSize * OPTIMUS_CREST_SPAN_RATIO);

  // Fast ease-out window expansion (covers viewport by p ~ 0.55, matching F35..F39).
  const winEase = 1 - Math.pow(1 - u, 4.4);
  // Smooth ease-out icon travel (reaches exact center with gentle deceleration, matching F40..F52).
  const posEase = 1 - Math.pow(1 - u, 3.3);
  const scaleEase = 1 - Math.pow(1 - u, 3.8);

  const cx = startCx + (endCx - startCx) * posEase;
  const cy = startCy + (endCy - startCy) * posEase;
  const scale = startScale + (1 - startScale) * scaleEase;

  const winWidth = dockCircle + (viewportWidth - dockCircle) * winEase;
  const winHeight = dockCircle + (viewportHeight - dockCircle) * winEase;
  const winCx = startCx + (endCx - startCx) * winEase;
  const winCy = startCy + (endCy - startCy) * winEase;
  const winLeft = Math.max(0, Math.min(viewportWidth - winWidth, winCx - winWidth * 0.5));
  const winTop = Math.max(0, Math.min(viewportHeight - winHeight, winCy - winHeight * 0.5));
  const winRadius = u >= 0.92 ? 0 : dockCircle * 0.5 * Math.pow(1 - winEase, 0.85);

  const homeScale = 1 - 0.06 * winEase;
  const homeDim = 0.45 * winEase;

  return {
    p: u,
    cx: u >= 1 ? endCx : cx,
    cy: u >= 1 ? endCy : cy,
    scale: u >= 1 ? 1 : scale,
    winLeft: u >= 1 ? 0 : winLeft,
    winTop: u >= 1 ? 0 : winTop,
    winWidth: u >= 1 ? viewportWidth : winWidth,
    winHeight: u >= 1 ? viewportHeight : winHeight,
    winRadius,
    homeScale,
    homeDim,
  };
}

/**
 * Generates dense linear samples for compositor-thread WAAPI animations so there are zero
 * piecewise cubic-bezier velocity discontinuities.
 */
export function sampleSmoothTimeline(
  finalScale: number,
  steps = 64,
  targetFocalY = 16.59,
): readonly SplashSample[] {
  const count = Math.max(8, Math.round(steps));
  const out: SplashSample[] = [];
  for (let i = 0; i <= count; i++) {
    out.push(sampleSmoothSplash(i / count, finalScale, targetFocalY));
  }
  return out;
}
