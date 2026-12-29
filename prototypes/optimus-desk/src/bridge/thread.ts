// Optimus's thread, live, and any thread's rows as the desk's chat shows them.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { restoreHistoryPageBodies } from "@t3tools/shared/orchestrationV2DedupedBodies";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { isReadersMessage } from "../../../../apps/server/src/cosmos/waitingCards.ts";
import type { PreparedConnection } from "../../../../packages/client-runtime/src/connection/model.ts";
import type { RpcSession } from "../../../../packages/client-runtime/src/rpc/session.ts";
import {
  executeAuthenticatedEnvironmentHttpRequest,
  withOrchestrationProtocolHeader,
} from "../../../../packages/client-runtime/src/state/environmentHttpAuth.ts";
import {
  applyThreadStreamItem,
  initialThreadStreamState,
  type ThreadStreamState,
} from "../../../../packages/client-runtime/src/state/threadStream.ts";
import { turnItemIsWithdrawnReply } from "../../../../packages/client-runtime/src/state/turnItemPresentation.ts";
import type { ChatEntry, ChatPage } from "../shared/protocol.ts";

/** The held window only grows; past this many rows a new snapshot takes its place. */
const MAX_HELD_ROWS = 700;

/** Follows a thread while the session lives. A lost piece of text starts it again. */
export const followThread = Effect.fn("bridge.followThread")(function* (
  session: RpcSession,
  threadId: ThreadId,
  onChange: (state: ThreadStreamState) => void,
) {
  for (let retries = 0; ; retries += 1) {
    let state = initialThreadStreamState;
    yield* session.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
      threadId,
      requestCompletionMarker: true,
      acceptBoundedSnapshot: true,
      acceptCompactTurnItems: true,
      acceptCompactIds: true,
      acceptPrunedOffWindowMessages: true,
      acceptDedupedBodies: true,
      acceptTextDeltas: true,
      acceptCompactItemBodies: true,
    }).pipe(
      Stream.chunks,
      Stream.takeWhile((items) => {
        for (const item of items) {
          const next = applyThreadStreamItem(state, item);
          if (item.kind === "text-delta" && next === state && item.sequence > state.sequence)
            return false;
          state = next;
        }
        if (state.projection === null) return true;
        retries = 0;
        onChange(state);
        const idle = !state.projection.runs.some((run) => run.status === "running");
        return !idle || state.projection.visibleTurnItems.length < MAX_HELD_ROWS;
      }),
      Stream.runDrain,
      Effect.exit,
    );
    yield* Effect.sleep(Math.min(250 * 2 ** retries, 15_000));
  }
});

export interface ThreadRows {
  readonly items: OrchestrationV2ThreadProjection["visibleTurnItems"];
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  /** The server's cursor for the rows before these; null at the start of the thread. */
  readonly cursor: string | null;
}

/** One page of older rows. T3's own reader folds finished work away, and the pages with it. */
export const readHistory = Effect.fn("bridge.readHistory")(function* (
  prepared: PreparedConnection,
  threadId: ThreadId,
  cursor: string,
) {
  const endpoint = {
    params: { threadId },
    query: { cursor, dedupeBodies: "1", compactIds: "1", compactItemBodies: "1" },
  };
  const page = yield* executeAuthenticatedEnvironmentHttpRequest({
    prepared,
    signer: Option.none(),
    group: "orchestration",
    method: "GET",
    url: (urls) => urls.threadHistoryPage(endpoint),
    timeoutMs: 30_000,
    request: ({ client, headers }) =>
      client.threadHistoryPage({ ...endpoint, headers: withOrchestrationProtocolHeader(headers) }),
  }).pipe(Effect.map(restoreHistoryPageBodies));
  return {
    items: page.items,
    messages: page.messages ?? [],
    cursor: page.hasMoreHistory ? page.nextCursor : null,
  } satisfies ThreadRows;
});

export interface EntryNames {
  /** The title of a thread that wrote here; undefined while unknown. */
  readonly titleOf: (threadId: string) => string | undefined;
  readonly cardKeyOf: (pageId: string) => string | null;
}

/** The arrow ends a turn whose answer is a card. */
const ownText = (text: string) => text.replace(/(?:^|\n)\s*↑\s*$/, "").trim();

const senderName = (
  message: Pick<
    OrchestrationV2ConversationMessage,
    "linkedSender" | "senderThreadId" | "scheduledTaskId" | "text"
  >,
  names: EntryNames,
) => {
  if (message.linkedSender !== undefined) return message.linkedSender.title;
  if (message.senderThreadId !== undefined)
    return names.titleOf(message.senderThreadId) ?? "Інший тред";
  if (message.scheduledTaskId !== undefined) return "За розкладом";
  return message.text.startsWith("[Голосовий дзвінок") ? "Дзвінок" : "Агент";
};

export function readEntries(
  rows: ThreadRows,
  names: EntryNames,
  queued: ThreadRows["messages"] = [],
): ChatEntry[] {
  const messages = new Map(rows.messages.map((message) => [message.id, message]));
  const entries: ChatEntry[] = [];
  const push = (entry: Pick<ChatEntry, "id" | "at" | "from" | "text"> & Partial<ChatEntry>) => {
    if (entry.text !== "" || (entry.pages?.length ?? 0) > 0)
      entries.push({ pages: [], streaming: false, ...entry });
  };
  const pushMessage = (
    id: string,
    at: DateTime.Utc,
    message: Pick<
      OrchestrationV2ConversationMessage,
      | "createdBy"
      | "creationSource"
      | "linkedSender"
      | "senderThreadId"
      | "scheduledTaskId"
      | "text"
      | "attachments"
    >,
  ) => {
    const byTao = isReadersMessage(message as OrchestrationV2ConversationMessage);
    const files = message.attachments.length;
    push({
      id,
      at: DateTime.formatIso(at),
      from: byTao ? "tao" : "agent",
      ...(byTao ? {} : { name: senderName(message, names) }),
      text: [message.text.trim(), ...(files > 0 ? [`_Вкладень: ${files}_`] : [])]
        .filter(Boolean)
        .join("\n\n"),
    });
  };
  for (const { item } of rows.items) {
    const at = DateTime.formatIso(item.startedAt ?? item.updatedAt);
    if (item.type === "user_message") {
      if (messages.get(item.messageId)?.notification === undefined)
        pushMessage(item.id, item.startedAt ?? item.updatedAt, item);
    } else if (item.type === "assistant_message") {
      if (turnItemIsWithdrawnReply(item)) continue;
      const text = ownText(item.text);
      push({ id: item.id, at, from: "optimus", text, streaming: item.streaming });
    } else if (item.type === "proposed_plan") {
      push({ id: item.id, at, from: "optimus", text: item.markdown, streaming: item.streaming });
    } else if (item.type === "dynamic_tool" && item.status === "completed") {
      const page = htmlRenderFromToolItem(item);
      if (page !== undefined) {
        const shownPage: ChatPage = {
          pageId: page.attachmentId,
          title: page.title,
          cardKey: names.cardKeyOf(page.attachmentId),
        };
        const last = entries.at(-1);
        // Cards of one turn stand together.
        if (last?.from === "optimus" && last.text === "")
          entries[entries.length - 1] = { ...last, pages: [...last.pages, shownPage] };
        else push({ id: item.id, at, from: "optimus", text: "", pages: [shownPage] });
      }
      push({ id: item.id, at, from: "optimus", text: sentMessageFromToolItem(item)?.trim() ?? "" });
    }
  }
  for (const message of queued) pushMessage(message.id, message.createdAt, message);
  return entries;
}

/** Messages that wait for the running turn to end: T3 shows them over its composer. */
export function queuedMessages(
  projection: OrchestrationV2ThreadProjection,
): ThreadRows["messages"] {
  const queued = new Set(
    projection.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
  );
  if (queued.size === 0) return [];
  const shown = new Set(
    projection.visibleTurnItems.flatMap(({ item }) =>
      item.type === "user_message" ? [item.messageId] : [],
    ),
  );
  return projection.messages.filter(({ id }) => queued.has(id) && !shown.has(id));
}

const TOOL_WORDS: Readonly<Record<string, string>> = {
  html_render: "Готує картку",
  send_to_user: "Пише тобі",
  t3_thread_send: "Пише іншому треду",
  t3_thread_read: "Читає інший тред",
  t3_thread_wait: "Чекає на інший тред",
  t3_thread_launch: "Запускає новий тред",
  create_threads: "Запускає нові треди",
  delegate_task: "Дає завдання субагенту",
  schedule_task: "Планує завдання",
};

export const isWorking = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.some((run) => ["preparing", "starting", "running"].includes(run.status));

/** What the agent does now, in one short line. */
export function activityOf(projection: OrchestrationV2ThreadProjection): string | null {
  const run = projection.runs.findLast(({ status }) =>
    ["preparing", "starting", "running"].includes(status),
  );
  if (run === undefined) return null;
  const item = projection.visibleTurnItems.findLast(
    (row) => row.item.runId === run.id && row.item.type !== "user_message",
  )?.item;
  if (item === undefined) return "Береться до роботи";
  switch (item.type) {
    case "assistant_message":
      return item.streaming ? "Пише відповідь" : "Працює";
    case "reasoning":
      return "Думає";
    case "command_execution":
      return "Виконує команду";
    case "file_change":
      return "Змінює файли";
    case "file_search":
    case "web_search":
      return "Шукає";
    case "subagent":
      return "Чекає на субагента";
    case "dynamic_tool":
      return TOOL_WORDS[item.toolName?.split(/[.:]|__/).at(-1) ?? ""] ?? "Працює з інструментом";
    default:
      return "Працює";
  }
}
