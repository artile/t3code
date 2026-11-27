import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createHtmlRenderTrace } from "./htmlRenderDiagnostics";

describe("createHtmlRenderTrace", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps a fast clean render out of the log", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const trace = createHtmlRenderTrace("a1", "Page");
    trace.report("rendered");
    expect(trace.done()).toBe(true);
    expect(info).not.toHaveBeenCalled();
  });

  it("logs a stuck page once with its phase and steps, then its later render", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const trace = createHtmlRenderTrace("a2", "Page");
    trace.step("url");
    trace.setPhase("waiting-load");
    trace.step("frame-load");
    trace.setPhase("waiting-height");
    trace.report("stuck");
    trace.report("stuck");
    expect(warn).toHaveBeenCalledTimes(1);
    const entry = warn.mock.calls[0]?.[1] as
      | { phase: string; steps: [number, string][] }
      | undefined;
    expect(entry?.phase).toBe("waiting-height");
    expect(entry?.steps.map(([, step]) => step)).toEqual([
      "url",
      "phase:waiting-load",
      "frame-load",
      "phase:waiting-height",
    ]);
    expect(trace.done()).toBe(false);

    trace.countRetry();
    trace.report("rendered");
    expect(info).toHaveBeenCalledTimes(1);
    const rendered = info.mock.calls[0]?.[1] as { outcome: string } | undefined;
    expect(rendered?.outcome).toBe("rendered-after-retry");
  });
});
