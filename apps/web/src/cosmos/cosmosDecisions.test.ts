import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { buildDecisionInbox, parseDecisionCount, pickDecisionDeckHost } from "./cosmosDecisions";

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

describe("buildDecisionInbox", () => {
  it("reads cosmos decisions and notes from thread.source without crashing on null runtime requests", () => {
    const shell = {
      environmentId: "env" as EnvironmentId,
      id: "t-vhr" as ThreadId,
      title: "Pilot pricing",
      updatedAt: "2026-12-20T00:00:00Z",
      archivedAt: null,
      deletedAt: null,
      hasActionableProposedPlan: false,
      source: {
        status: "waiting",
        pendingRuntimeRequest: null,
        latestVisibleMessage: null,
        cosmos: {
          role: "coop@vhr",
          organization: "myremotely",
          project: "vhr",
          runs: [],
          decision: {
            id: "d1",
            channel: "Gmail",
            trigger: "Sarah asked for 2 seats",
            question: "Approve $490/mo?",
            options: [{ id: "yes", label: "Approve", recommended: true }],
            createdAt: "2026-12-19T23:40:00Z",
          },
          note: {
            id: "n1",
            kind: "alert" as const,
            title: "Quota low",
            body: "<10% remaining",
            createdAt: "2026-12-19T23:50:00Z",
          },
        },
      },
    } as unknown as EnvironmentThreadShell;

    const inbox = buildDecisionInbox([shell], new Set(), new Set());
    expect(inbox.decisions).toHaveLength(1);
    expect(inbox.decisions[0]?.roleLabel).toBe("coop vhr");
    expect(inbox.notes).toHaveLength(1);
    expect(inbox.notes[0]?.kind).toBe("alert");
  });

  it("drops settled, answered-in-thread, stale (>14d) fallback, and dismissed decisions", () => {
    const nowMs = Date.parse("2026-12-21T18:00:00Z");
    const base = {
      environmentId: "env" as EnvironmentId,
      updatedAt: "2026-12-21T17:00:00Z",
      archivedAt: null,
      deletedAt: null,
      hasActionableProposedPlan: false,
    };
    const answered = {
      ...base,
      id: "t-answered" as ThreadId,
      title: "Already answered",
      source: {
        status: "idle",
        pendingRuntimeRequest: null,
        latestUserAuthoredMessageAt: "2026-12-21T17:30:00Z",
        pendingDecision: {
          id: "d-ans",
          trigger: "Need answer",
          question: "Ship?",
          options: [{ id: "yes", label: "Yes", recommended: true }],
          createdAt: "2026-12-21T17:00:00Z",
        },
      },
    } as unknown as EnvironmentThreadShell;

    const settled = {
      ...base,
      id: "t-settled" as ThreadId,
      title: "Settled thread",
      hasActionableProposedPlan: true,
      source: {
        status: "idle",
        settledAt: "2026-12-21T17:10:00Z",
        pendingRuntimeRequest: null,
      },
    } as unknown as EnvironmentThreadShell;

    const stale = {
      ...base,
      id: "t-stale" as ThreadId,
      title: "CFCI-4 old request",
      source: {
        status: "waiting",
        pendingRuntimeRequest: {
          id: "req-old",
          kind: "user_input",
          createdAt: "2026-10-25T10:00:00Z",
        },
      },
    } as unknown as EnvironmentThreadShell;

    const dismissed = {
      ...base,
      id: "t-dismissed" as ThreadId,
      title: "Dismissed",
      source: {
        status: "idle",
        pendingRuntimeRequest: null,
        pendingDecision: {
          id: "d-dis",
          trigger: "Old ask",
          question: "Do it?",
          options: [{ id: "yes", label: "Yes", recommended: true }],
          createdAt: "2026-12-21T17:00:00Z",
        },
      },
    } as unknown as EnvironmentThreadShell;

    const inbox = buildDecisionInbox(
      [answered, settled, stale, dismissed],
      new Set(),
      new Set(),
      new Set(["env:t-dismissed:d-dis"]),
      nowMs,
    );
    expect(inbox.decisions).toHaveLength(0);
    expect(inbox.notes).toHaveLength(0);
  });
});
