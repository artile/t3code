import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";

import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import type { ReplyReadingRequest } from "./useReplyReading";

type UnseenReplyThread = Pick<EnvironmentThreadShell, "latestRun"> & {
  readonly lastVisitedAt?: string | null | undefined;
};

/**
 * Fork: the reading request for a finished reply the reader has not seen yet. The key is
 * per run, so the reply opens at its start once; later visits keep the remembered place.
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
  if (!hasUnseenCompletion({ latestRun, lastVisitedAt })) return null;
  return { environmentId, threadId, runId: latestRun.runId, key: `unseen:${latestRun.runId}` };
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
