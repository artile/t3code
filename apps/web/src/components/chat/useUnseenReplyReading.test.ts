import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { firstUnseenReplyRunId, replyAnchorRowId, replyStartIndices } from "./useReplyReading";
import { unseenReplyReadingRequest } from "./useUnseenReplyReading";

const environmentId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");

const run = (status: "completed" | "interrupted" | "running", completedAt: string | null) => ({
  runId,
  status,
  requestedAt: "2026-12-07T10:00:00.000Z",
  startedAt: "2026-12-07T10:00:01.000Z",
  completedAt,
  assistantMessageId: null,
});

describe("unseenReplyReadingRequest", () => {
  it("opens from the first reply after the last visit", () => {
    expect(
      unseenReplyReadingRequest(
        environmentId,
        threadId,
        {
          latestRun: run("completed", "2026-12-07T10:05:00.000Z"),
          lastVisitedAt: "2026-12-07T10:00:00.000Z",
        },
        undefined,
      ),
    ).toEqual({
      environmentId,
      threadId,
      runId,
      key: `unseen:${runId}:2026-12-07T10:00:00.000Z`,
      unseenSince: "2026-12-07T10:00:00.000Z",
    });
  });

  it("leaves a thread with nothing new to the remembered position", () => {
    expect(
      unseenReplyReadingRequest(
        environmentId,
        threadId,
        {
          latestRun: run("completed", "2026-12-07T10:05:00.000Z"),
          lastVisitedAt: "2026-12-07T10:06:00.000Z",
          updatedAt: "2026-12-07T10:05:00.000Z",
        },
        undefined,
      ),
    ).toBeNull();
  });

  it("counts a run that is still writing or was interrupted after the visit", () => {
    const visited = "2026-12-07T10:00:30.000Z";
    expect(
      unseenReplyReadingRequest(
        environmentId,
        threadId,
        {
          latestRun: run("running", null),
          lastVisitedAt: visited,
          updatedAt: "2026-12-07T10:02:00.000Z",
        },
        undefined,
      )?.unseenSince,
    ).toBe(visited);
    expect(
      unseenReplyReadingRequest(
        environmentId,
        threadId,
        { latestRun: run("interrupted", "2026-12-07T10:05:00.000Z"), lastVisitedAt: visited },
        undefined,
      )?.unseenSince,
    ).toBe(visited);
  });

  it("uses the local watermark only when the server sends none", () => {
    const latestRun = run("completed", "2026-12-07T10:05:00.000Z");
    expect(
      unseenReplyReadingRequest(environmentId, threadId, { latestRun }, "2026-12-07T10:00:00.000Z")
        ?.runId,
    ).toBe(runId);
    expect(
      unseenReplyReadingRequest(environmentId, threadId, { latestRun }, "2026-12-07T10:06:00.000Z"),
    ).toBeNull();
  });

  it("returns nothing for a thread without runs or never visited", () => {
    expect(
      unseenReplyReadingRequest(environmentId, threadId, { latestRun: null }, undefined),
    ).toBeNull();
    expect(
      unseenReplyReadingRequest(
        environmentId,
        threadId,
        { latestRun: run("completed", "2026-12-07T10:05:00.000Z") },
        undefined,
      ),
    ).toBeNull();
  });
});

describe("firstUnseenReplyRunId", () => {
  const message = (id: string, role: "user" | "assistant", run: string | null, createdAt: string) =>
    ({
      kind: "message",
      id: `message:${id}`,
      message: {
        id: MessageId.make(id),
        role,
        runId: run === null ? null : RunId.make(run),
        createdAt,
      },
    }) as unknown as MessagesTimelineRow;
  const rows = [
    message("u1", "user", null, "2026-12-07T10:00:00.000Z"),
    message("a1", "assistant", "run-a", "2026-12-07T10:01:00.000Z"),
    message("u2", "user", null, "2026-12-07T10:02:00.000Z"),
    message("a2", "assistant", "run-b", "2026-12-07T10:03:00.000Z"),
    message("u3", "user", null, "2026-12-07T10:04:00.000Z"),
    message("a3", "assistant", "run-c", "2026-12-07T10:05:00.000Z"),
  ];

  it("picks the first unseen reply, not the latest", () => {
    expect(firstUnseenReplyRunId(rows, "2026-12-07T10:02:30.000Z")).toBe("run-b");
  });

  it("finds nothing when every reply is older than the visit", () => {
    expect(firstUnseenReplyRunId(rows, "2026-12-07T10:06:00.000Z")).toBeNull();
  });

  it("steps through html-render replies in replyStartIndices and firstUnseenReplyRunId even when ↑ is suppressed", () => {
    const htmlRender = (id: string, run: string, createdAt: string) =>
      ({
        kind: "html-render",
        id,
        runId: RunId.make(run),
        createdAt,
        htmlRender: { attachmentId: id, title: id, height: 400 },
      }) as unknown as MessagesTimelineRow;
    const ouiRows = [
      message("u1", "user", null, "2026-12-07T10:00:00.000Z"),
      htmlRender("hr1", "run-1", "2026-12-07T10:01:00.000Z"),
      message("u2", "user", null, "2026-12-07T10:02:00.000Z"),
      htmlRender("hr2", "run-2", "2026-12-07T10:03:00.000Z"),
      message("u3", "user", null, "2026-12-07T10:04:00.000Z"),
      htmlRender("hr3", "run-3", "2026-12-07T10:05:00.000Z"),
    ];
    expect(replyStartIndices(ouiRows)).toEqual([1, 3, 5]);
    expect(firstUnseenReplyRunId(ouiRows, "2026-12-07T10:02:30.000Z")).toBe("run-2");
    expect(replyAnchorRowId(ouiRows, "hr2")).toBe("hr2");
    expect(replyAnchorRowId(rows, MessageId.make("a2"))).toBe("message:a2");

    // Consecutive html-render runs with absorbed user answers keep distinct replyStartIndices.
    const mergedOuiRows = [
      message("u1", "user", null, "2026-12-07T10:00:00.000Z"),
      {
        ...(htmlRender("hr1", "run-1", "2026-12-07T10:01:00.000Z") as object),
        cardAnswer: { preview: "✓ Так", entries: [{ text: "✓ Так" }] },
      } as unknown as MessagesTimelineRow,
      htmlRender("hr2", "run-2", "2026-12-07T10:03:00.000Z"),
    ];
    expect(replyStartIndices(mergedOuiRows)).toEqual([1, 2]);
    expect(firstUnseenReplyRunId(mergedOuiRows, "2026-12-07T10:02:00.000Z")).toBe("run-2");

    // Multi-card run where card A absorbed the user's reply and card B stayed open: next assistant reply starts at index 3, not card B (index 2).
    const multiCardRunRows = [
      message("u1", "user", null, "2026-12-07T10:00:00.000Z"),
      {
        ...(htmlRender("hr-a", "run-1", "2026-12-07T10:01:00.000Z") as object),
        cardAnswer: { preview: "✓ Так", entries: [{ text: "✓ Так" }] },
      } as unknown as MessagesTimelineRow,
      htmlRender("hr-b", "run-1", "2026-12-07T10:01:10.000Z"),
      message("a2", "assistant", "run-2", "2026-12-07T10:03:00.000Z"),
    ];
    expect(replyStartIndices(multiCardRunRows)).toEqual([1, 3]);

    // Same-run sent-message, proposed-plan, or work (without projectedItem) after an answered card still bounds the next run's reply start.
    const cardThenSentMessageRows = [
      message("u1", "user", null, "2026-12-07T10:00:00.000Z"),
      {
        ...(htmlRender("hr-a", "run-1", "2026-12-07T10:01:00.000Z") as object),
        cardAnswer: { preview: "✓ Так", entries: [{ text: "✓ Так" }] },
      } as unknown as MessagesTimelineRow,
      {
        kind: "sent-message",
        id: "sent-1",
        createdAt: "2026-12-07T10:01:10.000Z",
        runId: RunId.make("run-1"),
        text: "Notified peer",
      } as unknown as MessagesTimelineRow,
      message("a2", "assistant", "run-2", "2026-12-07T10:03:00.000Z"),
    ];
    expect(replyStartIndices(cardThenSentMessageRows)).toEqual([1, 3]);

    const cardThenPlanAndWorkRows = [
      message("u1", "user", null, "2026-12-07T10:00:00.000Z"),
      {
        ...(htmlRender("hr-a", "run-1", "2026-12-07T10:01:00.000Z") as object),
        cardAnswer: { preview: "✓ Так", entries: [{ text: "✓ Так" }] },
      } as unknown as MessagesTimelineRow,
      {
        kind: "proposed-plan",
        id: "plan-1",
        createdAt: "2026-12-07T10:01:05.000Z",
        proposedPlan: {
          id: "plan-1",
          runId: RunId.make("run-1"),
          planMarkdown: "# Plan",
          status: "proposed",
          createdAt: "2026-12-07T10:01:05.000Z",
          updatedAt: "2026-12-07T10:01:05.000Z",
        },
      } as unknown as MessagesTimelineRow,
      {
        kind: "work",
        id: "work-1",
        createdAt: "2026-12-07T10:01:10.000Z",
        isExpandedToolGroup: true,
        groupedEntries: [
          {
            id: "w-1",
            createdAt: "2026-12-07T10:01:10.000Z",
            runId: RunId.make("run-1"),
            label: "Ran check",
            tone: "tool",
          },
        ],
      } as unknown as MessagesTimelineRow,
      message("a2", "assistant", "run-2", "2026-12-07T10:03:00.000Z"),
    ];
    expect(replyStartIndices(cardThenPlanAndWorkRows)).toEqual([1, 4]);
  });
});
