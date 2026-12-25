import { probeThreadOpen } from "@t3tools/client-runtime/state/threads";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createHtmlRenderTrace } from "~/components/chat/htmlRenderDiagnostics";
import { noteThreadOpenTimelineCommit, startThreadOpenTracing } from "./threadOpenTrace";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- fork test written before this rule; isolates one browser module.
vi.mock("./clientTracing", () => ({
  routeClientTracingTo: () => Promise.resolve(),
}));

describe("thread open trace", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("records each phase of one open and counts frame remounts", async () => {
    // Node has no frame clock; fake timers replace these placeholders with one.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    const log: unknown[] = [];
    vi.stubGlobal("window", { addEventListener: vi.fn(), __t3ThreadOpenLog: log });
    using _debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const listeners = new Map<string, Array<() => void>>();
    const router = {
      subscribe: (event: "onBeforeNavigate" | "onResolved", listener: () => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
        return () => {};
      },
    };
    const fire = (event: string) => listeners.get(event)?.forEach((listener) => listener());
    let openRef: ScopedThreadRef | null = null;
    startThreadOpenTracing(router, () => openRef);

    const ref = {
      environmentId: EnvironmentId.make("environment-local"),
      threadId: ThreadId.make("thread-1"),
    };
    openRef = ref;
    fire("onBeforeNavigate");
    fire("onResolved");
    probeThreadOpen(ref.threadId, "snapshot-request", { resume: false });
    noteThreadOpenTimelineCommit(scopedThreadKey(ref), 0);
    probeThreadOpen(ref.threadId, "snapshot-received");
    noteThreadOpenTimelineCommit(scopedThreadKey(ref), 12);
    await vi.advanceTimersToNextFrame();
    createHtmlRenderTrace("attachment-1", "Page");
    createHtmlRenderTrace("attachment-1", "Page").report("rendered");
    await vi.advanceTimersByTimeAsync(2_000);

    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      threadId: "thread-1",
      endReason: "settled",
      rows: 12,
      frames: [{ attachmentId: "attachment-1", mounts: 2, outcome: "rendered" }],
    });
    expect(Object.keys((log[0] as { phases: object }).phases)).toEqual([
      "navigate",
      "route-resolved",
      "snapshot-request",
      "shell-shown",
      "snapshot-received",
      "rows-first",
      "rows-after-snapshot",
      "rows-settled",
    ]);
  });
  it("settles a warm open that asks for no snapshot", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    const log: unknown[] = [];
    vi.stubGlobal("window", { addEventListener: vi.fn(), __t3ThreadOpenLog: log });
    using _debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const listeners = new Map<string, Array<() => void>>();
    const router = {
      subscribe: (event: "onBeforeNavigate" | "onResolved", listener: () => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
        return () => {};
      },
    };
    const fire = (event: string) => listeners.get(event)?.forEach((listener) => listener());
    const ref = {
      environmentId: EnvironmentId.make("environment-local"),
      threadId: ThreadId.make("thread-warm"),
    };
    startThreadOpenTracing(router, () => ref);
    fire("onBeforeNavigate");
    fire("onResolved");
    noteThreadOpenTimelineCommit(scopedThreadKey(ref), 30);
    await vi.advanceTimersToNextFrame();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ threadId: "thread-warm", endReason: "settled", rows: 30 });
    expect(Object.keys((log[0] as { phases: object }).phases)).toContain("rows-settled");
  });
});
