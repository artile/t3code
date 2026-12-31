import { EventId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CosmosWaitingCard } from "@t3tools/contracts/cosmosConsole";
import {
  OrchestrationV2CardUpserted,
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2TurnFinish,
  type OrchestrationV2CardStateChanged,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RunTurnFinished,
} from "@t3tools/contracts/orchestrationV2";
import { isLinkApprovalCard, isReservedCardName } from "@t3tools/shared/cardSignature";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { ParsedOuiInbox } from "../cosmos/OuiInboxParser.ts";
import {
  CARDS_STAY_SINCE,
  isReadersMessage,
  cardOfToolCall,
  shownCardOf,
  signedPageNames,
  waitingCardOf,
} from "../cosmos/waitingCards.ts";

type Card = OrchestrationV2CardUpserted;
type Change = OrchestrationV2CardStateChanged;
const cardJson = Schema.fromJsonString(OrchestrationV2CardUpserted);
const encodeCard = Schema.encodeSync(cardJson);
const decodeCard = Schema.decodeUnknownSync(cardJson);
const encodeFinish = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2TurnFinish));
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);
const decodeTool = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ toolName: Schema.NullOr(Schema.String), output: Schema.Unknown }),
  ),
);
const encodeNames = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeNames = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));

interface CardRow {
  readonly thread_id: ThreadId;
  readonly payload_json: string;
  readonly status: Change["status"];
  readonly superseded_by: string | null;
  readonly answer_text: string | null;
  readonly answered_message_id: string | null;
  readonly revision: number;
  readonly hub_synced_revision: number;
  readonly hub_card_id: string | null;
  readonly hub_status: string | null;
  readonly hub_updated_at: number | null;
  readonly updated_at: string;
  readonly closed_at: string | null;
}

const fromRow = (row: CardRow) => ({
  ...decodeCard(row.payload_json),
  threadId: row.thread_id,
  status: row.status,
  supersededBy: row.superseded_by,
  answerText: row.answer_text,
  answeredMessageId: row.answered_message_id,
  revision: row.revision,
  hubSyncedRevision: row.hub_synced_revision,
  hubCardId: row.hub_card_id,
  hubStatus: row.hub_status,
  hubUpdatedAt: row.hub_updated_at,
  updatedAt: row.updated_at,
  closedAt: row.closed_at,
});

export type ProjectedCard = ReturnType<typeof fromRow>;

export const pageCardId = (threadId: ThreadId, attachmentId: string) =>
  `html_render:${threadId}:${attachmentId}`;

export function makeCardProjection(
  sql: SqlClient.SqlClient,
  readInbox: (input: {
    attachmentId: string;
    title: string;
    createdAt: string;
  }) => Effect.Effect<ParsedOuiInbox | null>,
) {
  const readPage = Effect.fn("ProjectionStore.readPage")(function* (
    threadId: ThreadId,
    runId: RunId | null,
    page: HtmlRenderReference,
    createdAt: string,
  ): Effect.fn.Return<Card | undefined> {
    const { attachmentId, title } = page;
    const parsed = yield* readInbox({ attachmentId, title, createdAt });
    const inbox = parsed ? shownCardOf(parsed) : cardOfToolCall(page, runId !== null);
    if (!inbox || (runId !== null && isReservedCardName(inbox.card?.name ?? ""))) return;
    const shown = waitingCardOf({ attachmentId, title, shownAt: createdAt, inbox });
    const sourceKey = pageCardId(threadId, attachmentId);
    return {
      cardId: sourceKey,
      sourceKey,
      runId: runId ?? undefined,
      recipient: "user",
      pageName: shown.name || attachmentId,
      attachmentId,
      kind: shown.kind,
      urgent: inbox.card?.urgent,
      blocker: inbox.card?.blocker,
      ticketId: shown.ticketId,
      title: shown.title,
      summary: parsed?.pendingNote?.body ?? parsed?.pendingDecision?.trigger,
      asks: inbox.card?.asks ? shown.title : undefined,
      closes: inbox.card?.closes,
      batchGroup: shown.batchGroup,
      allowScopes: shown.allowScopes,
      pendingDecision: parsed?.pendingDecision,
      pendingNote: parsed?.pendingNote,
      createdAt,
    };
  });

  const withCardEvents = Effect.fn("ProjectionStore.withCardEvents")(function* (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) {
    const result: OrchestrationV2DomainEvent[] = [];
    for (const event of events) {
      result.push(event);
      if (
        event.type !== "turn-item.updated" ||
        event.payload.type !== "dynamic_tool" ||
        event.payload.status !== "completed"
      )
        continue;
      const page = htmlRenderFromToolItem(event.payload);
      if (!page) continue;
      // An explicit finish owns the card event, including when the log replays one event at a time.
      if (
        event.payload.attemptId !== undefined &&
        event.payload.id === pageCardId(event.threadId, page.attachmentId)
      )
        continue;
      const { threadId, occurredAt } = event;
      const { runId } = event.payload;
      const recordedAt = DateTime.formatIso(event.payload.completedAt ?? event.payload.updatedAt);
      const card = yield* readPage(threadId, runId, page, recordedAt);
      if (!card) continue;
      result.push({
        type: "card.upserted",
        id: EventId.make(`${event.id}:card`),
        threadId,
        runId: card.runId,
        occurredAt,
        payload: card,
      });
      if (runId !== null)
        result.push({
          type: "run.turn-finished",
          id: EventId.make(`${event.id}:finish`),
          threadId,
          runId,
          occurredAt,
          payload: {
            runId,
            turnFinish: {
              source: "html_render",
              recipient: "user",
              recordedAt,
              cardIds: [card.cardId],
            },
          },
        });
    }
    return result;
  });

  const finish = (threadId: ThreadId, { runId, turnFinish }: OrchestrationV2RunTurnFinished) => {
    const legacy = turnFinish.source === "html_render";
    const value = legacy
      ? sql`json_set(json(${encodeFinish(turnFinish)}), '$.cardIds', json((
      SELECT json_group_array(DISTINCT value) FROM (
        SELECT value FROM json_each(orchestration_v2_projection_runs.payload_json, '$.turnFinish.cardIds')
        UNION ALL SELECT value FROM json_each(${encodeNames(turnFinish.cardIds)})
      )
    )))`
      : sql`json(${encodeFinish(turnFinish)})`;
    return sql`
      UPDATE orchestration_v2_projection_runs
      SET payload_json = json_set(payload_json, '$.turnFinish', ${value})
      WHERE thread_id = ${threadId} AND run_id = ${runId} AND status <> 'rolled_back'
        ${legacy ? sql`AND coalesce(json_extract(payload_json, '$.turnFinish.source'), 'html_render') = 'html_render'` : sql``}
    `;
  };

  const upsert = (threadId: ThreadId, card: Card, at: string) => {
    const closes = card.closes?.filter((name) => !isReservedCardName(name)) ?? [];
    return [
      sql`
      INSERT INTO orchestration_v2_projection_cards (
        card_id, source_key, thread_id, run_id, attempt_id, recipient, page_name, attachment_id,
        kind, tone, urgent, blocker, ticket_id, title, summary, asks, payload_json, status, created_at, updated_at
      )
      SELECT ${card.cardId}, ${card.sourceKey}, ${threadId}, ${card.runId ?? null}, ${card.attemptId ?? null},
        ${card.recipient}, ${card.pageName}, ${card.attachmentId ?? null}, ${card.kind}, ${card.tone ?? null},
        ${card.urgent ? 1 : 0}, ${card.blocker ? 1 : 0}, ${card.ticketId ?? null},
        ${card.title}, ${card.summary ?? null}, ${card.asks ?? null}, ${encodeCard(card)}, 'open', ${card.createdAt}, ${at}
      FROM orchestration_v2_projection_threads t
      WHERE t.thread_id = ${threadId} AND t.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
          WHERE run_id = ${card.runId ?? null} AND status = 'rolled_back')
      ON CONFLICT(card_id) DO UPDATE SET
        run_id = excluded.run_id, attempt_id = excluded.attempt_id, recipient = excluded.recipient,
        page_name = excluded.page_name, attachment_id = excluded.attachment_id, created_at = excluded.created_at,
        kind = excluded.kind, tone = excluded.tone, urgent = excluded.urgent, blocker = excluded.blocker,
        ticket_id = excluded.ticket_id, title = excluded.title, summary = excluded.summary, asks = excluded.asks,
        payload_json = excluded.payload_json, updated_at = excluded.updated_at, revision = revision + 1
      WHERE thread_id = excluded.thread_id AND source_key = excluded.source_key
        AND payload_json <> excluded.payload_json AND status = 'open'
    `,
      // changes() ties these transitions to a successful upsert. An identical tool replay
      // must not close a page that the reader has since reopened.
      sql`
        UPDATE orchestration_v2_projection_cards
        SET status = CASE WHEN page_name = ${card.pageName} THEN 'superseded' ELSE 'closed' END,
          superseded_by = CASE WHEN page_name = ${card.pageName} THEN ${card.cardId} END,
          revision = revision + 1, updated_at = ${at}, closed_at = ${at}
        WHERE changes() > 0 AND thread_id = ${threadId} AND status = 'open'
          AND recipient = ${card.recipient} AND card_id <> ${card.cardId}
          AND (page_name = ${card.pageName}
            ${closes.length === 0 ? sql`` : sql`OR page_name IN (SELECT value FROM json_each(${encodeNames(closes)}))`})
      `,
    ];
  };

  const change = (threadId: ThreadId, card: Change, at: string) => sql`
    UPDATE orchestration_v2_projection_cards SET status = ${card.status},
      answer_text = ${card.answerText ?? null}, answered_message_id = ${card.answeredMessageId ?? null},
      superseded_by = ${card.supersededBy ?? null}, updated_at = ${at},
      ${
        card.hubRevision === undefined
          ? sql``
          : sql`hub_synced_revision = revision + 1,
        hub_status = ${card.status}, hub_updated_at = coalesce(${card.hubUpdatedAt ?? null},hub_updated_at),`
      }
      closed_at = ${card.status === "open" ? null : at}, revision = revision + 1
    WHERE thread_id = ${threadId} AND card_id = ${card.cardId}
      ${card.hubRevision === undefined ? sql`` : sql`AND revision = ${card.hubRevision} AND hub_synced_revision = revision`}
      ${card.status === "answered" && card.answeredMessageId !== undefined ? sql`AND status = 'open' AND created_at <= ${at}` : sql``}
  `;

  const visit = (
    threadId: ThreadId,
    ids: readonly string[],
    status: "open" | "closed",
    at: string,
  ) =>
    ids.length === 0
      ? []
      : [
          sql`
      UPDATE orchestration_v2_projection_cards SET status = ${status}, updated_at = ${at},
        closed_at = ${status === "open" ? null : at}, revision = revision + 1
      WHERE thread_id = ${threadId} AND recipient = 'user' AND status = ${status === "open" ? "closed" : "open"}
        AND coalesce(attachment_id, card_id) IN (SELECT value FROM json_each(${encodeNames(ids)}))
        ${
          status === "closed"
            ? sql``
            : sql`AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_cards AS newer
          WHERE newer.thread_id = ${threadId} AND newer.status = 'open'
            AND newer.page_name = orchestration_v2_projection_cards.page_name
        )`
        }
    `,
        ];

  const answer = (message: OrchestrationV2ConversationMessage) => {
    if (message.role !== "user" || message.streaming) return [];
    const names = signedPageNames(message).filter((name) => !isLinkApprovalCard(name));
    const at = DateTime.formatIso(message.createdAt);
    return names.length === 0
      ? []
      : [
          sql`
      UPDATE orchestration_v2_projection_cards SET status = 'answered', answer_text = ${message.text},
        answered_message_id = ${message.id}, updated_at = ${at}, closed_at = ${at}, revision = revision + 1
      WHERE thread_id = ${message.threadId} AND recipient = 'user' AND status = 'open'
        AND created_at <= ${at} AND page_name IN (SELECT value FROM json_each(${encodeNames(names)}))
    `,
        ];
  };

  const backfillCardsIfNeeded = Effect.fn("ProjectionStore.backfillCardsIfNeeded")(function* () {
    const done =
      yield* sql`SELECT 1 FROM orchestration_v2_projection_metadata WHERE projection_name = 'cards'`;
    if (done.length) return;
    const threads = yield* sql<{ thread_id: ThreadId; closed: string | null }>`
      SELECT DISTINCT t.thread_id, CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.closedCards') END AS closed
      FROM orchestration_v2_projection_turn_items i
      JOIN orchestration_v2_projection_threads t ON t.thread_id = i.thread_id
      WHERE i.type = 'dynamic_tool' AND i.status = 'completed' AND t.deleted_at IS NULL
        AND i.payload_json LIKE '%htmlRender%'
    `;
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const { thread_id: threadId, closed } of threads) {
      const pages = yield* sql<{ run_id: RunId | null; payload_json: string; updated_at: string }>`
        SELECT run_id, payload_json, updated_at FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND type = 'dynamic_tool' AND status = 'completed'
          AND payload_json LIKE '%htmlRender%' ORDER BY updated_at, ordinal
      `;
      const messages = yield* sql<{ payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND role = 'user' AND created_at >= ${pages[0]?.updated_at ?? now}
        ORDER BY created_at, message_id
      `;
      const readers = messages.flatMap((row) => {
        const message = Option.getOrUndefined(decodeMessage(row.payload_json));
        return message && isReadersMessage(message) ? [message] : [];
      });
      const lastReader = readers.at(-1);
      const lastReaderAt = lastReader ? DateTime.formatIso(lastReader.createdAt) : "";
      const writes = [];
      let index = 0;
      for (const row of pages) {
        const tool = Option.getOrUndefined(decodeTool(row.payload_json));
        const page = tool && htmlRenderFromToolItem(tool);
        if (!page) continue;
        const card = yield* readPage(threadId, row.run_id, page, row.updated_at);
        if (!card) continue;
        // Apply each answer to the version that existed then. Equal timestamps include the page.
        while (
          index < readers.length &&
          DateTime.formatIso(readers[index]!.createdAt) < card.createdAt
        )
          writes.push(...answer(readers[index++]!));
        writes.push(...upsert(threadId, card, row.updated_at));
        if (row.run_id !== null) {
          writes.push(
            finish(threadId, {
              runId: row.run_id,
              turnFinish: {
                source: "html_render",
                recipient: "user",
                cardIds: [card.cardId],
                recordedAt: card.createdAt,
              },
            }),
          );
        }
        if (
          card.createdAt < CARDS_STAY_SINCE &&
          !isLinkApprovalCard(card.pageName) &&
          !card.asks &&
          lastReaderAt > card.createdAt
        ) {
          writes.push(...visit(threadId, [page.attachmentId], "closed", now));
        }
      }
      if (!writes.length) continue;
      for (; index < readers.length; index++) writes.push(...answer(readers[index]!));
      writes.push(
        ...visit(
          threadId,
          Option.getOrElse(decodeNames(closed), () => []),
          "closed",
          now,
        ),
      );
      yield* sql.withTransaction(sql.batch(writes));
    }
    yield* sql`INSERT OR IGNORE INTO orchestration_v2_projection_metadata
      (projection_name, schema_version, last_sequence, updated_at) VALUES ('cards', 1, 0, ${now})`;
  });

  const listOpenUserCardsForThread = Effect.fn("ProjectionStore.listOpenUserCardsForThread")(
    function* (threadId: ThreadId) {
      return (yield* sql<CardRow>`SELECT * FROM orchestration_v2_projection_cards
      WHERE thread_id = ${threadId} AND status = 'open' AND recipient = 'user' ORDER BY created_at, rowid`).map(
        fromRow,
      );
    },
  );
  const listUnsyncedCardsForHub = Effect.fn("ProjectionStore.listUnsyncedCardsForHub")(function* (
    limit = 100,
  ) {
    return (yield* sql<CardRow>`SELECT * FROM orchestration_v2_projection_cards
      WHERE recipient = 'user' AND kind <> 'handoff' AND hub_synced_revision < revision
      ORDER BY created_at ASC, rowid LIMIT ${limit}`).map(fromRow);
  });
  const markCardHubSynced = Effect.fn("ProjectionStore.markCardHubSynced")(function* (
    cardId: string,
    revision: number,
    remote?: { id: string; status: string; updatedAt?: number | undefined },
  ) {
    yield* sql`UPDATE orchestration_v2_projection_cards SET
      hub_card_id = coalesce(${remote?.id ?? null}, hub_card_id),
      hub_status = coalesce(${remote?.status ?? null}, hub_status),
      hub_updated_at = coalesce(${remote?.updatedAt ?? null}, hub_updated_at),
      hub_synced_revision = ${revision}
      WHERE card_id = ${cardId} AND hub_synced_revision < ${revision} AND revision >= ${revision}`;
  });
  const getCardById = Effect.fn("ProjectionStore.getCardById")(function* (id: string) {
    const [row] =
      yield* sql<CardRow>`SELECT * FROM orchestration_v2_projection_cards WHERE card_id = ${id}`;
    return row && fromRow(row);
  });

  const shellCard = Effect.fn("ProjectionStore.shellCard")(function* (payload: string) {
    const card = decodeCard(payload);
    const id = card.attachmentId ?? card.cardId;
    const recovered =
      card.attachmentId && card.asks && !card.pendingDecision && !card.pendingNote
        ? yield* readInbox({
            attachmentId: card.attachmentId,
            title: card.title,
            createdAt: card.createdAt,
          })
        : null;
    const kind = card.kind === "handoff" ? "result" : card.kind;
    const title = recovered?.pendingDecision?.question ?? card.title;
    const waiting: CosmosWaitingCard = {
      id,
      kind,
      title,
      createdAt: card.createdAt,
      ...(card.pageName === id ? {} : { name: card.pageName }),
      ...(card.ticketId ? { ticketId: card.ticketId } : {}),
      ...(card.batchGroup ? { batchGroup: card.batchGroup } : {}),
      ...(card.allowScopes ? { allowScopes: card.allowScopes } : {}),
    };
    const pendingDecision =
      recovered?.pendingDecision ??
      card.pendingDecision ??
      (card.asks || kind === "decision"
        ? {
            id,
            question: card.asks ?? title,
            trigger: card.summary ?? "",
            options: [],
            createdAt: card.createdAt,
          }
        : undefined);
    const pendingNote =
      card.pendingNote ??
      (pendingDecision
        ? undefined
        : {
            id,
            kind: kind === "alert" ? ("alert" as const) : ("result" as const),
            title,
            body: card.summary ?? "",
            createdAt: card.createdAt,
          });
    return { waiting, pendingDecision, pendingNote };
  });

  return {
    readPage,
    withCardEvents,
    upsert,
    change,
    visit,
    answer,
    finish,
    backfillCardsIfNeeded,
    listOpenUserCardsForThread,
    listUnsyncedCardsForHub,
    markCardHubSynced,
    getCardById,
    shellCard,
  };
}
