const STATIC_FAVICON_HREF = "/favicon.svg?v=2";
const FAVICON_SIZE = 64;

const AUTOBOT_SHAPES: ReadonlyArray<readonly [string, CanvasFillRule]> = [
  [
    "M20 10.5Q50 0.5 80 10.5L76.5 19.5L50 30.5L23.5 19.5ZM39 14.5Q50 11 61 14.5L50 21.5Z",
    "evenodd",
  ],
  [
    "M6 8L17 8L20.5 21.5L38.5 29L41.5 46.5L22.5 46.5L11.5 37ZM14.5 22L33.5 30L34.3 33.5L15.3 25.5ZM16.3 29.5L35.2 37.5L35.8 41L17.2 33Z",
    "evenodd",
  ],
  [
    "M94 8L83 8L79.5 21.5L61.5 29L58.5 46.5L77.5 46.5L88.5 37ZM85.5 22L66.5 30L65.7 33.5L84.7 25.5ZM83.7 29.5L64.8 37.5L64.2 41L82.8 33Z",
    "evenodd",
  ],
  ["M42 30.5L50 34.5L58 30.5L55.2 46.5L54.6 73L45.4 73L44.8 46.5Z", "nonzero"],
  ["M12 41.5L19 47L20.5 54.5L31 61L31 89.5L14.5 82.5Z", "nonzero"],
  ["M88 41.5L81 47L79.5 54.5L69 61L69 89.5L85.5 82.5Z", "nonzero"],
  [
    "M33.5 60.5L42.5 54L42.5 75.5L57.5 75.5L57.5 54L66.5 60.5L66.5 90.5L60.5 93.2L58 80L42 80L39.5 93.2L33.5 90.5Z",
    "nonzero",
  ],
  ["M43.8 83L56.2 83L58.2 95L41.8 95Z", "nonzero"],
];

export function formatFaviconCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  const whole = Math.floor(count);
  return whole > 99 ? "99+" : String(whole);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Renders the Autobot favicon (+ optional unread count pill) to a 64x64 PNG data URI.
 * Using an inline PNG data URI avoids credential-less favicon fetches hitting Cloudflare Access 302
 * and avoids strict SVG favicon sanitizers (such as Ardia's) that reject `<text>` elements.
 */
export function renderFaviconPngDataUrl(
  count: number,
  options?: {
    readonly light?: boolean;
    readonly doc?: Document;
  },
): string | null {
  const doc = options?.doc ?? globalThis.document;
  if (!doc || typeof Path2D === "undefined") return null;
  const canvas = doc.createElement("canvas");
  canvas.width = FAVICON_SIZE;
  canvas.height = FAVICON_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const label = formatFaviconCount(count);
  const light = options?.light === true;

  ctx.clearRect(0, 0, FAVICON_SIZE, FAVICON_SIZE);
  ctx.save();
  // Map all drawing into the same 0..100 coordinate space as favicon.svg.
  ctx.scale(FAVICON_SIZE / 100, FAVICON_SIZE / 100);

  if (light) {
    ctx.fillStyle = "#09090b";
    drawRoundedRect(ctx, 0, 0, 100, 100, 22);
    ctx.fill();
  }

  ctx.save();
  if (light) {
    ctx.translate(50, 50);
    if (label) {
      ctx.translate(2, 2);
      ctx.scale(0.68, 0.68);
    } else {
      ctx.scale(0.74, 0.74);
    }
    ctx.translate(-50, -50);
  } else if (label) {
    ctx.translate(-4, -4);
    ctx.scale(0.84, 0.84);
  }
  ctx.fillStyle = "#ffffff";
  for (const [d, rule] of AUTOBOT_SHAPES) {
    ctx.fill(new Path2D(d), rule);
  }
  ctx.restore();

  if (label) {
    const width = label.length === 1 ? 52 : label.length === 2 ? 64 : 74;
    const height = 52;
    const x = 98 - width;
    const y = 98 - height;
    const cx = x + width / 2;
    const cy = y + height / 2 + 1;
    const fontSize = label.length === 1 ? 37 : label.length === 2 ? 33 : 27;

    ctx.fillStyle = "#09090b";
    drawRoundedRect(ctx, x - 4, y - 4, width + 8, height + 8, (height + 8) / 2);
    ctx.fill();

    ctx.fillStyle = "#2563eb";
    drawRoundedRect(ctx, x, y, width, height, height / 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, cx, cy);
  }

  ctx.restore();
  try {
    const dataUrl = canvas.toDataURL("image/png");
    return dataUrl.startsWith("data:image/png;base64,") ? dataUrl : null;
  } catch {
    return null;
  }
}

let lastAppliedKey: string | null = null;
let lastCount = 0;
let watchingScheme = false;

const isLightScheme = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-color-scheme: light)").matches;

function applyFavicon(
  count: number,
  light: boolean,
  doc: Document,
  renderer: (
    count: number,
    options?: { readonly light?: boolean; readonly doc?: Document },
  ) => string | null,
): void {
  const label = formatFaviconCount(count);
  const key = `${label || "0"}:${light ? "L" : "D"}`;
  if (lastAppliedKey === key) return;

  const pngUrl = renderer(count, { light, doc });
  const href = pngUrl ?? STATIC_FAVICON_HREF;
  const type = pngUrl ? "image/png" : "image/svg+xml";
  lastAppliedKey = key;

  const links = Array.from(doc.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]'));
  let primary = links[0];
  if (!primary) {
    primary = doc.createElement("link");
    primary.rel = "icon";
    doc.head.appendChild(primary);
  }
  primary.type = type;
  primary.sizes = pngUrl ? `${FAVICON_SIZE}x${FAVICON_SIZE}` : "any";
  primary.href = href;
  // Remove competing static icon links so Chromium/Ardia/Safari always honor the live data-URI PNG.
  for (const link of links) {
    if (link !== primary) link.remove();
  }
}

/** Updates the browser tab favicon to an inline 64x64 PNG with the live unread card count. */
export function syncFavicon(
  count: number,
  doc: Document | undefined = globalThis.document,
  renderer: (
    count: number,
    options?: { readonly light?: boolean; readonly doc?: Document },
  ) => string | null = renderFaviconPngDataUrl,
): void {
  if (!doc?.head) return;
  lastCount = count;
  if (!watchingScheme && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    watchingScheme = true;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    mq.addEventListener?.("change", () => {
      if (globalThis.document?.head) {
        applyFavicon(lastCount, mq.matches, globalThis.document, renderFaviconPngDataUrl);
      }
    });
  }
  applyFavicon(count, isLightScheme(), doc, renderer);
}

export function resetFaviconMemoForTest(): void {
  lastAppliedKey = null;
  lastCount = 0;
  watchingScheme = false;
}
