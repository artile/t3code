import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";

import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import type { ReplyReadingRequest } from "./useReplyReading";

type UnseenReplyThread = Pick<EnvironmentThreadShell, "latestRun"> & {
  readonly lastVisitedAt?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
};

const timeMs = (value: string | null | undefined) =>
  value == null ? Number.NaN : Date.parse(value);

/**
 * Fork: the reading request for a thread that moved since the reader last saw it, finished or
 * still running. The timeline opens it at the first reply written after `unseenSince`; with
 * none there, the thread opens where the reader left it.
 */
export function unseenReplyReadingRequest(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  thread: UnseenReplyThread,
  localLastVisitedAt: string | undefined,
): ReplyReadingRequest | null {
  const latestRun = thread.latestRun;
  if (!latestRun) return null;
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  if (!lastVisitedAt) return null;
  const visitedMs = timeMs(lastVisitedAt);
  if (Number.isNaN(visitedMs)) return null;
  const activityMs = Math.max(
    ...[thread.updatedAt, latestRun.completedAt, latestRun.startedAt]
      .map(timeMs)
      .filter((ms) => !Number.isNaN(ms)),
  );
  if (!(activityMs > visitedMs)) return null;
  return {
    environmentId,
    threadId,
    runId: latestRun.runId,
    key: `unseen:${latestRun.runId}:${lastVisitedAt}`,
    unseenSince: lastVisitedAt,
  };
}

/**
 * Fork: decides once, when a thread opens, whether it holds an unseen finished reply.
 * Opening the thread marks it visited right after, so the decision must not follow the
 * live watermark.
 */
export function useUnseenReplyReading(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  threadKey: string,
  thread: UnseenReplyThread | null,
): ReplyReadingRequest | null {
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const [opened, setOpened] = useState<{
    readonly threadKey: string;
    readonly request: ReplyReadingRequest | null;
  } | null>(null);
  if (thread !== null && opened?.threadKey !== threadKey) {
    const request = unseenReplyReadingRequest(environmentId, threadId, thread, localLastVisitedAt);
    setOpened({ threadKey, request });
    return request;
  }
  return opened?.threadKey === threadKey ? opened.request : null;
}
