import {
  ANSWER_SIGNATURE,
  answeredPageNames,
  QUESTION_ANSWER_MESSAGE,
} from "@t3tools/shared/cardSignature";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

/** Questions of a thread that an answer is looked up in, newest first. */
const PAGE_WINDOW = 200;
/** How Aplink begins the answer that the reader gave in Telegram. */
const TELEGRAM_ANSWER = "[@TaoCosmosBot";

const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeToolItem = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ toolName: Schema.NullOr(Schema.String), output: Schema.Unknown }),
  ),
);

export interface ReaderAnswers {
  /** Questions that the reader answered in T3, by their id, with the time of the first answer. */
  readonly answered: ReadonlyMap<string, string>;
  /** When the reader last wrote or answered here with their own hand. */
  readonly activeAt: string | null;
}

/**
 * What the reader did by hand in these threads since a time. Visits are no sign of the reader: a
 * window that stays open records one each time its thread moves, and so does an agent that closes
 * a card.
 */
export const readReaderAnswers = Effect.fn("readerAnswers.read")(function* (
  /** Null reads every thread. */
  threadIds: ReadonlyArray<string> | null,
  since: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const threads =
    threadIds === null
      ? sql`SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL`
      : sql`SELECT value AS thread_id FROM json_each(${encodeIds(threadIds)})`;
  const field = (path: string) => sql`json_extract(message.payload_json, ${path})`;
  const messages = yield* sql<{
    readonly thread_id: string;
    readonly message_id: string;
    readonly text: string | null;
    readonly created_at: string;
  }>`
    SELECT message.thread_id, message.message_id, message.created_at,
      CASE WHEN ${field("$.context.guest")} IS NULL THEN ${field("$.text")} END AS text
    FROM (${threads}) AS wanted
    CROSS JOIN orchestration_v2_projection_messages message
      INDEXED BY orchestration_v2_projection_messages_latest_user_idx
      ON message.thread_id = wanted.thread_id
      AND message.role = 'user' AND message.updated_at > ${since}
    WHERE message.created_at > ${since} AND json_valid(message.payload_json)
      AND ${field("$.scheduledTaskId")} IS NULL AND ${field("$.idleCompaction")} IS NULL
      AND (
        (${field("$.createdBy")} = 'user' AND ${field("$.creationSource")} IN ('web', 'mobile'))
        -- A page that cannot reach T3 answers through cosmohub, which has no thread.
        OR (
          ${field("$.creationSource")} = 'mcp' AND ${field("$.senderThreadId")} IS NULL
          AND message.message_id NOT LIKE ${`${QUESTION_ANSWER_MESSAGE}%`}
          AND ${field("$.linkedSender")} IS NULL
          AND ${field("$.text")} LIKE ${`%${ANSWER_SIGNATURE}%`}
          AND ${field("$.text")} NOT LIKE ${`${TELEGRAM_ANSWER}%`}
        )
      )
    ORDER BY message.created_at
  `;
  // Only a person can decide a permission; an agent may answer the other requests.
  const decisions = yield* sql<{
    readonly thread_id: string;
    readonly runtime_request_id: string;
    readonly resolved_at: string;
  }>`
    SELECT request.thread_id, request.runtime_request_id, request.resolved_at
    FROM (${threads}) AS wanted
    CROSS JOIN orchestration_v2_projection_runtime_requests request
      ON request.thread_id = wanted.thread_id AND request.status = 'resolved'
    WHERE request.resolved_at > ${since} AND request.kind <> 'user_input'
      AND json_extract(request.payload_json, '$.decision') IS NOT NULL
  `;
  const found = new Map<string, { answered: Map<string, string>; activeAt: string }>();
  const note = (threadId: string, at: string, id?: string) => {
    const entry = found.get(threadId) ?? { answered: new Map<string, string>(), activeAt: at };
    if (at > entry.activeAt) entry.activeAt = at;
    if (id !== undefined && !entry.answered.has(id)) entry.answered.set(id, at);
    found.set(threadId, entry);
  };
  const signed: Array<{ threadId: string; name: string; at: string }> = [];
  for (const { thread_id: threadId, message_id: messageId, text, created_at: at } of messages) {
    // The agent wrote the question that such a message repeats, so nothing in it is a signature.
    if (messageId.startsWith(QUESTION_ANSWER_MESSAGE)) {
      note(threadId, at, `req:${messageId.slice(QUESTION_ANSWER_MESSAGE.length)}`);
      continue;
    }
    note(threadId, at);
    for (const name of answeredPageNames(text ?? "")) signed.push({ threadId, name, at });
  }
  for (const row of decisions)
    note(row.thread_id, row.resolved_at, `req:${row.runtime_request_id}`);
  if (signed.length === 0) return found as ReadonlyMap<string, ReaderAnswers>;

  const pageRows = yield* sql<{
    readonly thread_id: string;
    readonly payload_json: string;
    readonly updated_at: string;
  }>`
    SELECT item.thread_id, item.payload_json, item.updated_at
    FROM json_each(${encodeIds([...new Set(signed.map(({ threadId }) => threadId))])}) AS wanted
    CROSS JOIN json_each((
      SELECT json_group_array(recent.item_row) FROM (
        SELECT page.rowid AS item_row
        FROM orchestration_v2_projection_turn_items page
          INDEXED BY orchestration_v2_projection_turn_items_window_ordinal_idx
        WHERE page.thread_id = wanted.value AND page.inline_work_output >= 0
          AND page.inline_work_output = 1
          AND page.type = 'dynamic_tool' AND page.status = 'completed'
          AND page.payload_json LIKE '%htmlRender%' AND page.payload_json LIKE '%"asks%'
        ORDER BY page.ordinal DESC
        LIMIT ${PAGE_WINDOW}
      ) recent
    )) AS shown
    CROSS JOIN orchestration_v2_projection_turn_items item ON item.rowid = shown.value
    WHERE item.payload_json LIKE '%htmlRender%'
    ORDER BY item.ordinal DESC
  `;
  const pages = pageRows.flatMap((row) => {
    const item = decodeToolItem(row.payload_json);
    const page = item._tag === "Some" ? htmlRenderFromToolItem(item.value) : undefined;
    // A result can be answered too, but it was no question.
    return page?.card?.asks === undefined
      ? []
      : [
          {
            threadId: row.thread_id,
            name: page.card.name,
            id: page.attachmentId,
            at: row.updated_at,
          },
        ];
  });
  for (const answer of signed) {
    const page = pages.find(
      ({ threadId, name, at }) =>
        threadId === answer.threadId && name === answer.name && at < answer.at,
    );
    if (page !== undefined) note(answer.threadId, answer.at, page.id);
  }
  return found as ReadonlyMap<string, ReaderAnswers>;
}, NodeSqliteClient.readOnly);
