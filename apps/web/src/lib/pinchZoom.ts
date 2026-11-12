const PINCH_ZOOMED_ATTRIBUTE = "data-pinch-zoomed";

/** Marks the document while the page is pinch-zoomed; index.css then lets scrolling pan the zoomed view. */
export function syncDocumentPinchZoomAttribute(): () => void {
  const viewport = typeof window === "undefined" ? null : window.visualViewport;
  if (!viewport) return () => {};

  const root = document.documentElement;
  const update = () => {
    const zoomed = viewport.scale > 1;
    if (root.hasAttribute(PINCH_ZOOMED_ATTRIBUTE) !== zoomed) {
      root.toggleAttribute(PINCH_ZOOMED_ATTRIBUTE, zoomed);
    }
  };

  update();
  viewport.addEventListener("resize", update);
  return () => viewport.removeEventListener("resize", update);
}

/**
 * Fork: a trackpad pinch zooms the whole app, like View > Zoom In / Out. Chromium reports a
 * pinch as wheel events with ctrlKey; small deltas add up until one zoom step is due.
 */
const STEP_DELTA = 60;
const IDLE_RESET_MS = 300;

let accumulated = 0;
let lastAt = 0;

export function canPinchZoom(): boolean {
  return typeof window !== "undefined" && window.desktopBridge?.zoomMainWindow !== undefined;
}

export function pinchZoom(deltaY: number) {
  const zoom = window.desktopBridge?.zoomMainWindow;
  if (!zoom) return;
  const now = performance.now();
  if (now - lastAt > IDLE_RESET_MS) accumulated = 0;
  lastAt = now;
  accumulated += deltaY;
  while (Math.abs(accumulated) >= STEP_DELTA) {
    // Pinching out (fingers apart) gives a negative deltaY: zoom in.
    void zoom(accumulated < 0 ? "in" : "out");
    accumulated -= Math.sign(accumulated) * STEP_DELTA;
  }
}
