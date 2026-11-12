import { useEffect } from "react";

import { canPinchZoom, pinchZoom } from "../lib/pinchZoom";

/** Fork: trackpad pinch anywhere in the app window zooms the whole app. */
export function PinchZoomControl() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window wheel listener for trackpad pinch zoom
  useEffect(() => {
    if (!canPinchZoom()) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      pinchZoom(event.deltaY);
    };
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => window.removeEventListener("wheel", onWheel, { capture: true });
  }, []);
  return null;
}
