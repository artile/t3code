export const SPLASH_BASE_DURATION_MS = 510;
export const SPLASH_REDUCED_DURATION_MS = 180;
export const SPLASH_DIP_END_T = 0.51;
export const SPLASH_DIP_SCALE = 0.76;
export const SPLASH_ZOOM_EXPONENT = 1.85;
export const SPLASH_MIN_CLEARANCE_SCALE = 18;
export const SPLASH_MAX_CLEARANCE_SCALE = 26;
export const SPLASH_LEGACY_FINAL_SCALE = 46;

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

export interface SplashSample {
  readonly t: number;
  readonly scale: number;
  readonly scrimOpacity: number;
  readonly markOpacity: number;
}

export function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** Matches CSS clamp(86px, 25vw, 108px) from production index.html. */
export function computeSplashBaseSize(viewportWidth: number): number {
  return Math.max(86, Math.min(108, viewportWidth * 0.25));
}

/**
 * Computes a safe final scale that fully clears the viewport corners with margin,
 * avoiding 46x GPU scale blowup on phones (390x844 clears at ~11x; 1440x900 clears at ~18.5x).
 */
export function computeClearanceScale(
  viewportWidth: number,
  viewportHeight: number,
  splashBaseSize = computeSplashBaseSize(viewportWidth),
): number {
  // Inner safe inscribed rectangle of the Optimus silhouette: half-w = 34u, half-h = 32.5u.
  const halfW = viewportWidth * 0.5;
  const halfH = viewportHeight * 0.5;
  const neededX = halfW / (0.34 * splashBaseSize);
  const neededY = halfH / (0.325 * splashBaseSize);
  const needed = Math.max(neededX, neededY) * 1.32;
  return Math.max(
    SPLASH_MIN_CLEARANCE_SCALE,
    Math.min(SPLASH_MAX_CLEARANCE_SCALE, Math.ceil(needed)),
  );
}

/**
 * C1-continuous, monotonic-acceleration X-reference portal curve:
 * - [0, 0.51]: smooth cosine pre-dip 1.00 -> 0.76 (zero slope at t=0 and t=0.51)
 * - [0.51, 1]: smooth exponential portal zoom 0.76 -> finalScale (zero slope at t=0.51, no kinks)
 */
export function sampleSmoothScale(t: number, finalScale: number): number {
  const x = clamp01(t);
  if (x <= SPLASH_DIP_END_T) {
    const u = x / SPLASH_DIP_END_T;
    const ease = 0.5 * (1 - Math.cos(Math.PI * u));
    return 1 - (1 - SPLASH_DIP_SCALE) * ease;
  }
  const u = (x - SPLASH_DIP_END_T) / (1 - SPLASH_DIP_END_T);
  const k = Math.log(finalScale / SPLASH_DIP_SCALE);
  return SPLASH_DIP_SCALE * Math.exp(k * Math.pow(u, SPLASH_ZOOM_EXPONENT));
}

export function sampleScrimOpacity(t: number): number {
  const x = clamp01(t);
  if (x <= 0.62) return 1;
  if (x >= 0.96) return 0;
  const u = (x - 0.62) / (0.96 - 0.62);
  return 1 - u;
}

export function sampleMarkOpacity(t: number): number {
  const x = clamp01(t);
  if (x <= 0.81) return 1;
  if (x >= 0.925) return 0;
  const u = (x - 0.81) / (0.925 - 0.81);
  return 1 - u * u;
}

export function sampleSmoothSplash(t: number, finalScale: number): SplashSample {
  const x = clamp01(t);
  return {
    t: x,
    scale: sampleSmoothScale(x, finalScale),
    scrimOpacity: sampleScrimOpacity(x),
    markOpacity: sampleMarkOpacity(x),
  };
}

/**
 * Generates dense linear samples for compositor-thread WAAPI animations so there are zero
 * piecewise cubic-bezier velocity discontinuities.
 */
export function sampleSmoothTimeline(finalScale: number, steps = 48): readonly SplashSample[] {
  const count = Math.max(8, Math.round(steps));
  const out: SplashSample[] = [];
  for (let i = 0; i <= count; i++) {
    out.push(sampleSmoothSplash(i / count, finalScale));
  }
  return out;
}
