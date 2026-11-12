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
