const STATIC_FAVICON_HREF = "/favicon.svg?v=2";

const AUTOBOT_PATHS =
  '<path fill-rule="evenodd" d="M20 10.5Q50 0.5 80 10.5L76.5 19.5L50 30.5L23.5 19.5ZM39 14.5Q50 11 61 14.5L50 21.5Z"/>' +
  '<path fill-rule="evenodd" d="M6 8L17 8L20.5 21.5L38.5 29L41.5 46.5L22.5 46.5L11.5 37ZM14.5 22L33.5 30L34.3 33.5L15.3 25.5ZM16.3 29.5L35.2 37.5L35.8 41L17.2 33Z"/>' +
  '<path fill-rule="evenodd" d="M94 8L83 8L79.5 21.5L61.5 29L58.5 46.5L77.5 46.5L88.5 37ZM85.5 22L66.5 30L65.7 33.5L84.7 25.5ZM83.7 29.5L64.8 37.5L64.2 41L82.8 33Z"/>' +
  '<path d="M42 30.5L50 34.5L58 30.5L55.2 46.5L54.6 73L45.4 73L44.8 46.5Z"/>' +
  '<path d="M12 41.5L19 47L20.5 54.5L31 61L31 89.5L14.5 82.5Z"/>' +
  '<path d="M88 41.5L81 47L79.5 54.5L69 61L69 89.5L85.5 82.5Z"/>' +
  '<path d="M33.5 60.5L42.5 54L42.5 75.5L57.5 75.5L57.5 54L66.5 60.5L66.5 90.5L60.5 93.2L58 80L42 80L39.5 93.2L33.5 90.5Z"/>' +
  '<path d="M43.8 83L56.2 83L58.2 95L41.8 95Z"/>';

export function formatFaviconCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  const whole = Math.floor(count);
  return whole > 99 ? "99+" : String(whole);
}

/** Builds a theme-aware SVG favicon with the white Autobot logo and an optional unread count pill. */
export function buildFaviconSvg(count: number): string {
  const label = formatFaviconCount(count);
  const logoTransform = label ? "translate(-4 -4) scale(0.84)" : "";
  const lightLogoTransform = label ? "translate(2px, 2px) scale(0.68)" : "scale(0.74)";

  let badge = "";
  if (label) {
    const width = label.length === 1 ? 52 : label.length === 2 ? 64 : 74;
    const height = 52;
    const x = 98 - width;
    const y = 98 - height;
    const cx = x + width / 2;
    const cy = y + height / 2 + (label.length === 3 ? 10 : 12);
    const fontSize = label.length === 1 ? 37 : label.length === 2 ? 33 : 27;
    badge =
      `<rect class="badge-cut" x="${x - 4}" y="${y - 4}" width="${width + 8}" height="${height + 8}" rx="${(height + 8) / 2}"/>` +
      `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${height / 2}" fill="#2563eb"/>` +
      `<text x="${cx}" y="${cy}" text-anchor="middle" fill="#ffffff" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif" font-size="${fontSize}" font-weight="700">${label}</text>`;
  }

  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
    "<style>" +
    ".bg{fill:none}.logo{fill:#ffffff}.badge-cut{fill:#09090b}" +
    `@media(prefers-color-scheme:light){.bg{fill:#09090b}.logo{transform-origin:50px 50px;transform:${lightLogoTransform}}}` +
    "</style>" +
    '<rect class="bg" width="100" height="100" rx="22"/>' +
    `<g class="logo"${logoTransform ? ` transform="${logoTransform}"` : ""}>${AUTOBOT_PATHS}</g>` +
    badge +
    "</svg>"
  );
}

let lastApplied: string | null = null;

/** Updates the browser tab favicon to show the live unread card count (resets to static SVG at 0). */
export function syncFavicon(count: number, doc: Document | undefined = globalThis.document): void {
  if (!doc?.head) return;
  const label = formatFaviconCount(count);
  const key = label || "0";
  if (lastApplied === key) return;
  lastApplied = key;

  const href = label
    ? `data:image/svg+xml,${encodeURIComponent(buildFaviconSvg(count))}`
    : STATIC_FAVICON_HREF;
  const links = Array.from(doc.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]'));
  let primary = links.find((link) => link.type === "image/svg+xml") ?? links[0];
  if (!primary) {
    primary = doc.createElement("link");
    primary.rel = "icon";
    doc.head.appendChild(primary);
  }
  primary.type = "image/svg+xml";
  primary.sizes = "any";
  primary.href = href;
  // Remove competing static PNG icon links so Chromium/Safari always honor the dynamic SVG badge.
  for (const link of links) {
    if (link !== primary) link.remove();
  }
}

export function resetFaviconMemoForTest(): void {
  lastApplied = null;
}
