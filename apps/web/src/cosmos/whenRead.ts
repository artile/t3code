const TICK_MS = 1_000;

/**
 * Calls `onRead` once the reader had the page before them for a second: the window has focus, which
 * a frame inside it can hold, and the page is in view. It asks on a timer, because a window tells
 * nothing when it comes back with the focus inside a frame.
 */
export function whenRead(inView: () => boolean, onRead: () => void): () => void {
  const isReading = () => document.visibilityState === "visible" && document.hasFocus() && inView();
  let wasReading = isReading();
  const timer = setInterval(() => {
    const reading = isReading();
    if (reading && wasReading) {
      clearInterval(timer);
      onRead();
    }
    wasReading = reading;
  }, TICK_MS);
  return () => clearInterval(timer);
}

const ENOUGH = 0.6;

/** Most of the element is on screen, or it fills most of the screen, and nothing covers it. */
export function isMostlyInView(element: HTMLElement): boolean {
  const { top, bottom, left, width, height } = element.getBoundingClientRect();
  const from = Math.max(top, 0);
  const to = Math.min(bottom, window.innerHeight);
  if (height === 0 || to - from < ENOUGH * Math.min(height, window.innerHeight)) return false;
  const front = document.elementFromPoint(left + width / 2, (from + to) / 2);
  return front !== null && element.contains(front);
}
