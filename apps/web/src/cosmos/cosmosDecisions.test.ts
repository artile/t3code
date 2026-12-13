import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { parseDecisionCount, pickDecisionDeckHost } from "./cosmosDecisions";

const ref = (threadId: string) => ({
  environmentId: "env" as EnvironmentId,
  threadId: threadId as ThreadId,
});

describe("parseDecisionCount", () => {
  it("reads a whole open count only", () => {
    expect(parseDecisionCount({ open: 3 })).toBe(3);
    expect(parseDecisionCount({ open: -1 })).toBeNull();
    expect(parseDecisionCount({ open: "3" })).toBeNull();
    expect(parseDecisionCount(null)).toBeNull();
  });
});

describe("pickDecisionDeckHost", () => {
  it("prefers the open thread, else the CosmOS thread used last", () => {
    const cosmosThreads = [
      { ...ref("old"), updatedAt: "2026-01-01T00:00:00Z", archivedAt: null },
      { ...ref("new"), updatedAt: "2026-02-01T00:00:00Z", archivedAt: null },
      { ...ref("gone"), updatedAt: "2026-03-01T00:00:00Z", archivedAt: "2026-03-02T00:00:00Z" },
    ];
    expect(pickDecisionDeckHost({ routeThread: ref("open"), cosmosThreads })).toEqual(ref("open"));
    expect(pickDecisionDeckHost({ routeThread: null, cosmosThreads })).toEqual(ref("new"));
    expect(pickDecisionDeckHost({ routeThread: null, cosmosThreads: [] })).toBeNull();
  });
});
