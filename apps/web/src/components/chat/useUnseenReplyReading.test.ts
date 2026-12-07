import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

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
  it("opens a reply that finished after the last visit at its start", () => {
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
    ).toEqual({ environmentId, threadId, runId, key: `unseen:${runId}` });
  });

  it("leaves a seen reply to the remembered position", () => {
    expect(
      unseenReplyReadingRequest(
        environmentId,
        threadId,
        {
          latestRun: run("completed", "2026-12-07T10:05:00.000Z"),
          lastVisitedAt: "2026-12-07T10:06:00.000Z",
        },
        undefined,
      ),
    ).toBeNull();
  });

  it("ignores a run that is still going or was interrupted", () => {
    const thread = (latestRun: ReturnType<typeof run>) => ({
      latestRun,
      lastVisitedAt: "2026-12-07T10:00:00.000Z",
    });
    expect(
      unseenReplyReadingRequest(environmentId, threadId, thread(run("running", null)), undefined),
    ).toBeNull();
    expect(
      unseenReplyReadingRequest(
        environmentId,
        threadId,
        thread(run("interrupted", "2026-12-07T10:05:00.000Z")),
        undefined,
      ),
    ).toBeNull();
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

  it("returns nothing for a thread without runs", () => {
    expect(
      unseenReplyReadingRequest(environmentId, threadId, { latestRun: null }, undefined),
    ).toBeNull();
  });
});
