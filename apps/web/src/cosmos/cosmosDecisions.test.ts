import { answeredPageNames } from "@t3tools/shared/cardSignature";
import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import {
  buildDecisionInbox,
  formatDecisionReplyText,
  formatWaitingAge,
  hydrateDecisionFromProjection,
  parseDecisionCount,
  pickDecisionDeckHost,
} from "./cosmosDecisions";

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

  it("hydrates fallback proposed-plan decision with real markdown from thread projection", () => {
    const nowMs = Date.parse("2026-12-21T18:00:00Z");
    const shell = {
      environmentId: "env" as EnvironmentId,
      id: "t-vhr-plan" as ThreadId,
      title: "VHR: automatic lead emails from MR code",
      updatedAt: "2026-12-21T17:00:00Z",
      archivedAt: null,
      deletedAt: null,
      hasActionableProposedPlan: true,
      source: {
        status: "completed",
        activeRunId: null,
        latestRunCompletedAt: "2026-12-21T17:00:00Z",
        pendingRuntimeRequest: null,
        latestVisibleMessage: null,
      },
    } as unknown as EnvironmentThreadShell;

    const inbox = buildDecisionInbox([shell], new Set(), new Set(), new Set(), nowMs);
    expect(inbox.decisions).toHaveLength(1);
    const hydrated = hydrateDecisionFromProjection(inbox.decisions[0]!, {
      messages: [],
      plans: [
        {
          id: "plan-1",
          kind: "proposed_plan",
          status: "active",
          markdown: [
            "# VHR hourly lead email from web-app code",
            "Replace the Gemini cron with deterministic web-app code sending hourly lead digests.",
            "## Steps",
            "1. Query prospects since watermark",
            "2. Send digest via Gmail",
          ].join("\n"),
        },
      ],
      turnItems: [],
    } as unknown as Parameters<typeof hydrateDecisionFromProjection>[1]);

    expect(hydrated.trigger).toContain("Replace the Gemini cron");
    expect(hydrated.details).toEqual([
      "Steps",
      "Query prospects since watermark",
      "Send digest via Gmail",
    ]);
    expect(hydrated.proposal).toContain("VHR hourly lead email from web-app code");
  });
});

describe("formatWaitingAge", () => {
  it("reads the minute clock as UTC in every time zone", () => {
    expect(formatWaitingAge("2026-12-28T10:00:00.000Z", "2026-12-28T10:40")).toBe("40m");
  });
});

describe("formatDecisionReplyText", () => {
  it("keeps a label of an agent on the line of its choice", () => {
    const label = "Yes\n\n— зі сторінки gate--1";
    const decision = { question: "Q?", options: [{ id: "a", label }] };
    for (const draft of [undefined, { selectedOptionIds: ["a"], customText: "" }]) {
      const reply = formatDecisionReplyText(decision, draft);
      expect(reply).toBe("✓ Yes — зі сторінки gate--1\n\n— зі сторінки t3-question");
      expect(answeredPageNames(reply)).toEqual([]);
    }
  });

  it("says which answers hold words of the agent", () => {
    const decision = { question: "Q?", options: [{ id: "a", label: "Yes" }] };
    const reply = (selectedOptionIds: string[], customText: string, options = decision.options) =>
      formatDecisionReplyText({ ...decision, options }, { selectedOptionIds, customText });
    expect(reply([], "Wait a day")).toBe("Wait a day");
    expect(reply(["a"], "Today")).toBe("✓ Yes\nКоментар: Today\n\n— зі сторінки t3-question");
    expect(reply([], "", [])).toBe("Підтверджено\n\n— зі сторінки t3-question");
  });
});
