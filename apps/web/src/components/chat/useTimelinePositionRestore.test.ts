import { describe, expect, it, vi } from "vite-plus/test";
import {
  measuredEndOffset,
  settleListScroll,
  startTimelinePositionRestore,
} from "./useTimelinePositionRestore";

describe("settleListScroll", () => {
  it("hands off when a streaming reply keeps moving the end", async () => {
    vi.useFakeTimers();
    // The node test environment has no animation frames; fake ones run on the fake clock.
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    // Every correction lands, then the reply grows before the next frame.
    const element = { scrollTop: 0, scrollHeight: 5_000, clientHeight: 800 };
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      scrollToOffset: async ({ offset }: { offset: number }) => {
        element.scrollTop = offset;
        element.scrollHeight += 40;
      },
    };

    let settled = false;
    void settleListScroll(list, measuredEndOffset, () => false).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(settled).toBe(true);
  });

  it("resolves instead of hanging if scrollToOffset rejects", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    const element = { scrollTop: 0, scrollHeight: 2_000, clientHeight: 800 };
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      scrollToOffset: () => Promise.reject(new Error("scroll failed")),
    };

    let settled = false;
    void settleListScroll(list, measuredEndOffset, () => false).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(settled).toBe(true);
  });

  it("calls onPositioned even if the initial scroll promise rejects", async () => {
    let positionedKey: string | null = null;
    const list = {
      getState: () => ({ data: [] }),
      getScrollableNode: () => null,
      scrollToEnd: () => Promise.reject(new Error("scrollToEnd failed")),
      scrollToIndex: () => Promise.reject(new Error("scrollToIndex failed")),
      scrollToOffset: () => Promise.reject(new Error("scrollToOffset failed")),
    } as never;
    const viewport = {
      scrollNode: { scrollTop: 0 },
      navigate: vi.fn(),
      holdProgrammaticScroll: () => () => {},
      subscribe: () => () => {},
    } as never;

    startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey: "env:thread-1",
      listOpenedOn: "env:other",
      rememberedPosition: undefined,
      anchorLastUserMessage: false,
      citationPending: false,
      releaseForFind: false,
      onLeftEnd: () => {},
      onAnchored: () => {},
      onAligned: () => {},
      onPositioned: (key) => {
        positionedKey = key;
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(positionedKey).toBe("env:thread-1");
  });
});
