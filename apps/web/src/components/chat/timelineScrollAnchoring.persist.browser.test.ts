import { describe, expect, it } from "vite-plus/test";

import {
  forgetTimelinePositionsInMemory,
  readTimelinePosition,
  rememberTimelinePosition,
} from "./timelineScrollAnchoring";

describe("remembered timeline positions", () => {
  it("survive an app restart through localStorage", () => {
    localStorage.removeItem("t3:timeline-positions");
    rememberTimelinePosition(
      "env:thread",
      { rowId: "message:m1", offsetWithinRow: -12, scrollOffset: 640, atEnd: false },
      false,
    );
    // Closing the window writes the pending positions at once.
    window.dispatchEvent(new Event("pagehide"));
    forgetTimelinePositionsInMemory();
    expect(readTimelinePosition("env:thread")).toEqual({
      rowId: "message:m1",
      offsetWithinRow: -12,
      scrollOffset: 640,
      atEnd: false,
    });
    localStorage.removeItem("t3:timeline-positions");
  });
});
