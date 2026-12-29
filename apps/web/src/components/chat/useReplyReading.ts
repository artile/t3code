import { createContext, useEffect, useLayoutEffect, useState, type RefObject } from "react";
import type { LegendListRef } from "@legendapp/list/react";
import { MessageId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { TimelineViewport } from "./timelineViewport";
import { settleListScroll } from "./useTimelinePositionRestore";
import type { TimelineEntry } from "../../session-logic";

export interface ReplyReadingRequest extends ScopedThreadRef {
  readonly runId: RunId;
  readonly key: string;
  /**
   * Fork: the reader's last visit. The reading opens the first reply written after it, so
   * several unseen replies are read from the first; `runId` is then only the newest run.
   */
  readonly unseenSince?: string;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    notifiedReply?: ReplyReadingRequest;
  }
}

const Marker = Schema.Struct({ messageId: MessageId, lastUserId: Schema.NullOr(MessageId) });
const StoredReading = Schema.Struct({
  handled: Schema.NullOr(Schema.String),
  marker: Schema.NullOr(Marker),
  anchor: Schema.NullOr(Schema.String),
  anchorLastUserId: Schema.optional(Schema.NullOr(MessageId)),
});
const decodeReading = Schema.decodeUnknownOption(Schema.fromJsonString(StoredReading));
const storageKey = (identity: string) => `t3:reply-reading:${identity}`;
function readReading(identity: string) {
  try {
    const stored = Option.getOrElse(
      decodeReading(sessionStorage.getItem(storageKey(identity))),
      () => ({
        handled: null,
        marker: null,
        anchor: null,
        anchorLastUserId: null,
      }),
    );
    return {
      handled: stored.handled,
      marker: stored.marker,
      anchor: stored.anchor,
      anchorLastUserId: stored.anchorLastUserId ?? stored.marker?.lastUserId ?? null,
    };
  } catch {
    return { handled: null, marker: null, anchor: null, anchorLastUserId: null };
  }
}

export const ReplyReadingMarkerContext = createContext<MessageId | null>(null);

type ReplyRow = Extract<MessagesTimelineRow, { kind: "message" | "html-render" | "mcp-app" }>;

function isReplyRow(row: MessagesTimelineRow): row is ReplyRow {
  return (
    (row.kind === "message" && row.message.role === "assistant") ||
    row.kind === "html-render" ||
    row.kind === "mcp-app"
  );
}

function replyRowRunId(row: ReplyRow): RunId | null {
  return row.kind === "message" ? (row.message.runId ?? null) : (row.runId ?? null);
}

function workEntriesRunId(
  entries: ReadonlyArray<{
    readonly runId?: RunId | null;
    readonly projectedItem?: { readonly item: { readonly runId?: RunId | null } };
  }>,
): RunId | null {
  for (const entry of entries) {
    const runId = entry.runId ?? entry.projectedItem?.item.runId ?? null;
    if (runId !== null) return runId;
  }
  return null;
}

function timelineRowRunId(row: MessagesTimelineRow): RunId | null {
  switch (row.kind) {
    case "message":
    case "assistant-meta":
      return row.message.runId ?? null;
    case "html-render":
    case "mcp-app":
    case "sent-message":
    case "home-widget":
    case "work-toggle":
    case "viewed-images":
      return row.runId ?? null;
    case "turn-fold":
    case "attempt-fold":
      return row.runId;
    case "proposed-plan":
      return row.proposedPlan.runId ?? null;
    case "working":
      return row.foldRunId ?? null;
    case "event":
      return row.projectedItem.item.runId ?? null;
    case "work":
      return workEntriesRunId(row.groupedEntries);
    case "work-live":
      return (
        row.entry.runId ??
        row.entry.projectedItem?.item.runId ??
        workEntriesRunId(row.groupedEntries)
      );
    default:
      return null;
  }
}

function finalReplyRow(rows: ReadonlyArray<MessagesTimelineRow>, runId: RunId) {
  return rows.findLast((row) => isReplyRow(row) && replyRowRunId(row) === runId);
}

/**
 * The top of the final answer: the final assistant message or rendered page
 * (html_render, MCP apps) plus any rendered pages right above it. Falls back
 * to the first row of the run.
 */
function replyStartRow(rows: ReadonlyArray<MessagesTimelineRow>, runId: RunId) {
  const end = rows.findLastIndex((row) => isReplyRow(row) && replyRowRunId(row) === runId);
  if (end < 0) return undefined;
  let start = end;
  while (
    start > 0 &&
    (rows[start - 1]!.kind === "html-render" || rows[start - 1]!.kind === "mcp-app") &&
    replyRowRunId(rows[start - 1] as ReplyRow) === runId
  )
    start -= 1;
  if (start < end || rows[start]!.kind === "html-render" || rows[start]!.kind === "mcp-app") {
    return rows[start];
  }
  const boundary = rows.findLastIndex((row, index) => {
    if (index >= end) return false;
    if (row.kind === "message" && row.message.role === "user") return true;
    if (row.kind === "html-render" && row.cardAnswer !== undefined) return true;
    const rowRun = timelineRowRunId(row);
    return rowRun !== null && rowRun !== runId;
  });
  return boundary >= 0 ? rows[boundary + 1] : undefined;
}

/**
 * Fork: indices of the rows where each agent reply starts (one per run, plus replies
 * without a run — including html-render / mcp-app pages), in timeline order. Cmd+Up/Down
 * steps between them.
 */
export function replyStartIndices(rows: ReadonlyArray<MessagesTimelineRow>): number[] {
  const starts = new Set<number>();
  const seenRuns = new Set<RunId>();
  rows.forEach((row, index) => {
    if (!isReplyRow(row)) return;
    const runId = replyRowRunId(row);
    if (!runId) {
      starts.add(index);
      return;
    }
    if (seenRuns.has(runId)) return;
    seenRuns.add(runId);
    const start = replyStartRow(rows, runId);
    const startIndex = start ? rows.indexOf(start) : -1;
    starts.add(startIndex >= 0 ? startIndex : index);
  });
  return [...starts].toSorted((a, b) => a - b);
}

/** Fork: the run of the first assistant reply written after `since`, in timeline order. */
export function firstUnseenReplyRunId(
  rows: ReadonlyArray<MessagesTimelineRow>,
  since: string,
): RunId | null {
  const sinceMs = Date.parse(since);
  if (Number.isNaN(sinceMs)) return null;
  for (const row of rows) {
    if (!isReplyRow(row)) continue;
    const runId = replyRowRunId(row);
    if (!runId) continue;
    const createdAt = row.kind === "message" ? row.message.createdAt : row.createdAt;
    if (Date.parse(createdAt) > sinceMs) return runId;
  }
  return null;
}

/** Fork: the row the reply anchor pins to the top: the same row the reading scroll targets. */
export function replyAnchorRowId(
  rows: ReadonlyArray<MessagesTimelineRow>,
  anchorId: string | null,
): string | null {
  if (anchorId === null) return null;
  const match = rows.find(
    (row) => row.id === anchorId || (row.kind === "message" && row.message.id === anchorId),
  );
  if (!match) return null;
  const runId = isReplyRow(match) ? replyRowRunId(match) : null;
  return (runId ? replyStartRow(rows, runId)?.id : undefined) ?? match.id;
}

/**
 * Fork: the anchored end space can go without moving the viewport only when real content
 * reaches the viewport's bottom: the last row is below it or not rendered at all.
 */
function endSpaceCanDrop(
  list: Pick<LegendListRef, "getState">,
  node: Pick<HTMLElement, "getBoundingClientRect">,
): boolean {
  const state = list.getState();
  const lastIndex = state.data.length - 1;
  if (lastIndex < 0) return true;
  const last = state.elementAtIndex(lastIndex);
  if (!last) return true;
  return last.getBoundingClientRect().bottom >= node.getBoundingClientRect().bottom - 1;
}

const MAX_MISSING_INDEX_FRAMES = 5;

export function useReplyReading({
  identity,
  request,
  rows,
  entries,
  listRef,
  viewport,
  listReady,
}: {
  identity: string;
  request: ReplyReadingRequest | null;
  rows: ReadonlyArray<MessagesTimelineRow>;
  entries: ReadonlyArray<TimelineEntry>;
  listRef: RefObject<LegendListRef | null>;
  viewport: TimelineViewport | null;
  listReady: boolean;
}) {
  const [visit, setVisit] = useState(() => ({ identity, ...readReading(identity) }));
  if (visit.identity !== identity) setVisit({ identity, ...readReading(identity) });
  const lastUser = entries.findLast(
    (entry) => entry.kind === "message" && entry.message.role === "user",
  );
  const lastUserId = lastUser?.kind === "message" ? lastUser.message.id : null;
  const storedVisit = visit.identity === identity ? visit : readReading(identity);
  const marker = storedVisit.marker;
  const activeAnchor = storedVisit.anchor;
  const activeLastUserId = marker ? marker.lastUserId : storedVisit.anchorLastUserId;
  const readingExpired =
    (marker !== null || activeAnchor !== null) &&
    lastUserId !== null &&
    activeLastUserId !== lastUserId;
  // Fork: a new message ends the reading, so its end space goes with the marker.
  if (readingExpired && visit.identity === identity)
    setVisit({ ...visit, marker: null, anchor: null, anchorLastUserId: null });
  const pending = request !== null && visit.handled !== request.key;
  const readingRunId = request
    ? request.unseenSince === undefined
      ? request.runId
      : firstUnseenReplyRunId(rows, request.unseenSince)
    : null;
  const target = readingRunId ? finalReplyRow(rows, readingRunId) : undefined;
  // Fork: open the reply at its start, not at its last message, so the reader reads top-down.
  const targetId = readingRunId ? (replyStartRow(rows, readingRunId)?.id ?? target?.id) : undefined;
  const targetMessageId = target?.kind === "message" ? target.message.id : null;
  const targetAnchorId = targetMessageId ?? targetId ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the notification reading marker across a browser reload
  useEffect(() => {
    if (visit.identity !== identity) return;
    try {
      sessionStorage.setItem(
        storageKey(identity),
        JSON.stringify({
          handled: visit.handled,
          marker: visit.marker,
          anchor: visit.anchor,
          anchorLastUserId: visit.anchorLastUserId,
        }),
      );
    } catch {
      /* Storage can be disabled by the browser. */
    }
  }, [identity, visit]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- positions the virtual list on the notified final reply before revealing it
  useLayoutEffect(() => {
    const list = listRef.current;
    const view = viewport;
    if (!pending || !request || !listReady || !targetId || !list || !view) return;
    view.navigate({ releasesFollow: true });
    const release = view.holdProgrammaticScroll();
    let stopped = false;
    let retryFrame: number | null = null;
    const finish = (keepAnchor = true) => {
      if (stopped) return;
      stopped = true;
      if (retryFrame !== null) {
        cancelAnimationFrame(retryFrame);
        retryFrame = null;
      }
      release();
      unsubscribe();
      setVisit({
        identity,
        handled: request.key,
        marker: targetMessageId ? { messageId: targetMessageId, lastUserId } : null,
        anchor: keepAnchor ? targetAnchorId : null,
        anchorLastUserId: keepAnchor ? lastUserId : null,
      });
    };
    const unsubscribe = view.subscribe(() => {
      finish(false);
      void list.scrollToOffset({ offset: view.scrollNode.scrollTop, animated: false });
    });
    const attemptScroll = (missingFrames: number) => {
      if (stopped || listRef.current !== list) return;
      const index = list.getState().indexByKey(targetId);
      if (index === undefined) {
        if (missingFrames < MAX_MISSING_INDEX_FRAMES) {
          retryFrame = requestAnimationFrame(() => {
            retryFrame = null;
            attemptScroll(missingFrames + 1);
          });
          return;
        }
        finish(false);
        return;
      }
      void list
        .scrollToIndex({ index, animated: false, viewPosition: 0, viewOffset: 24 })
        .then(async () => {
          if (stopped || listRef.current !== list) return;
          await settleListScroll(
            list,
            (node) => {
              const state = list.getState();
              const current = state.indexByKey(targetId);
              const element = current === undefined ? undefined : state.elementAtIndex(current);
              return element
                ? Math.max(
                    0,
                    node.scrollTop +
                      element.getBoundingClientRect().top -
                      node.getBoundingClientRect().top -
                      24,
                  )
                : undefined;
            },
            () => stopped || listRef.current !== list,
          );
          finish();
        })
        .catch(() => {
          finish(false);
        });
    };
    attemptScroll(0);
    return () => {
      stopped = true;
      if (retryFrame !== null) {
        cancelAnimationFrame(retryFrame);
        retryFrame = null;
      }
      release();
      unsubscribe();
    };
  }, [
    identity,
    request,
    pending,
    targetId,
    targetMessageId,
    targetAnchorId,
    lastUserId,
    listReady,
    listRef,
    viewport,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases notification end space when the reader explicitly moves the viewport
  useEffect(() => {
    if (!visit.anchor || !listReady || !viewport) return;
    return viewport.subscribe((navigation) => {
      if (navigation.source === "pointer") return;
      // Fork: under a short reply the viewport sits in the end space; dropping it there
      // clamps the scroll and jumps to the end. Keep it until the last row fills the viewport.
      const list = listRef.current;
      const node = viewport.scrollNode;
      if (list && node && !endSpaceCanDrop(list, node)) return;
      setVisit((current) =>
        current.anchor ? { ...current, anchor: null, anchorLastUserId: null } : current,
      );
    });
  }, [visit.anchor, listReady, listRef, viewport]);

  return {
    anchorId: pending ? targetAnchorId : readingExpired ? null : activeAnchor,
    // Fork: with rows shown and no unseen reply among them, the remembered position opens it.
    positioning: pending && targetId !== undefined,
    targetId: pending ? targetId : undefined,
    markerId: readingExpired ? null : (marker?.messageId ?? null),
  };
}
