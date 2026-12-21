import { describe, expect, it } from "vite-plus/test";

import {
  NOTCH_HUD_HEIGHT,
  NOTCH_HUD_WIDTH,
  notchHudBounds,
  notchHudInnerMarkup,
} from "./DesktopNotchHud.ts";

describe("DesktopNotchHud", () => {
  it("centers the notch pill along the top edge of the primary display", () => {
    expect(notchHudBounds({ x: 0, y: 0, width: 1728, height: 1117 })).toEqual({
      x: Math.round((1728 - NOTCH_HUD_WIDTH) / 2),
      y: 0,
      width: NOTCH_HUD_WIDTH,
      height: NOTCH_HUD_HEIGHT,
    });
  });

  it("renders minimal fork | note counts and returns empty markup when 0 / 0", () => {
    expect(notchHudInnerMarkup({ decisions: 0, notes: 0 })).toBe("");
    const both = notchHudInnerMarkup({ decisions: 3, notes: 2 });
    expect(both).toContain("<span>3</span>");
    expect(both).toContain("<span>2</span>");
    expect(both).toContain('class="sep"');

    const decisionsOnly = notchHudInnerMarkup({ decisions: 2, notes: 0 });
    expect(decisionsOnly).toContain("<span>2</span>");
    expect(decisionsOnly).not.toContain('class="sep"');

    const notesOnly = notchHudInnerMarkup({ decisions: 0, notes: 4 });
    expect(notesOnly).toContain("<span>4</span>");
    expect(notesOnly).not.toContain('class="sep"');
  });
});
