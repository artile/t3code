import type {
  CosmosDecisionPrompt,
  CosmosHighSignalNote,
  CosmosWaitingCard,
} from "@t3tools/contracts/cosmosConsole";
import * as DateTime from "effect/DateTime";
import type {
  OrchestrationV2Run,
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  answeredPageNames,
  isLinkApprovalCard,
  isReservedCardName,
  QUESTION_ANSWER_MESSAGE,
} from "@t3tools/shared/cardSignature";
import { isQuestion } from "@t3tools/shared/cardAlerts";
import { extractTicketId } from "@t3tools/shared/cardPriority";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

import type { OuiCard, ParsedOuiInbox } from "./OuiInboxParser.ts";
import { isGateCard } from "./questionCard.ts";

/** What the list of waiting cards needs of a page. */
export interface ShownCard {
  readonly inferredTicketId?: string | undefined;
  readonly card?: OuiCard | undefined;
  readonly pendingDecision?: Pick<CosmosDecisionPrompt, "question"> | undefined;
  readonly pendingNote?: Pick<CosmosHighSignalNote, "kind" | "title"> | undefined;
}
export const shownCardOf = ({ card, pendingDecision, pendingNote }: ParsedOuiInbox): ShownCard => ({
  card,
  inferredTicketId: extractTicketId(
    [
      pendingDecision?.question,
      pendingNote?.title,
      pendingDecision?.trigger,
      pendingNote?.body,
    ].join(" "),
  ),
  pendingDecision: pendingDecision && { question: pendingDecision.question },
  pendingNote: pendingNote && { kind: pendingNote.kind, title: pendingNote.title },
});

/**
 * A question whose page cannot be read now, by what its tool call says: a list without it would tell
 * Aplink that nobody waits. An agent's own call proves no name that only Aplink gives.
 */
export const cardOfToolCall = (
  { card, title }: HtmlRenderReference,
  shownByAgent: boolean,
): ShownCard | null =>
  card?.asks === undefined || (shownByAgent && isReservedCardName(card.name))
    ? null
    : {
        card: {
          name: card.name,
          asks: true,
          keepsQuestions: true,
          urgent: card.asks === "urgent",
          blocker: card.asks === "blocker",
          closes: [],
        },
        pendingDecision: { question: title },
      };

/** A page an agent showed in a thread, with what its document says about the card it is. */
export interface ShownPage {
  readonly attachmentId: string;
  readonly title: string;
  readonly shownAt: string;
  readonly inbox: ShownCard;
}

/**
 * The pages that the reader answered with this message: from a client of T3, or from a page or
 * Telegram through a caller that has no thread. Providers and the server write messages of the user
 * too, with words that an agent can choose, and the reader sends what a guest wrote. ProjectionStore and readerAnswers spell the same in SQL.
 */
export const signedPageNames = (message: OrchestrationV2ConversationMessage) =>
  message.scheduledTaskId === undefined &&
  !message.id.startsWith(QUESTION_ANSWER_MESSAGE) &&
  message.context?.guest === undefined &&
  (message.createdBy === "user"
    ? message.creationSource === "web" || message.creationSource === "mobile"
    : message.creationSource === "mcp" &&
      message.senderThreadId === undefined &&
      message.linkedSender === undefined)
    ? answeredPageNames(message.text)
    : [];

/** Whether the reader wrote a message, in T3 or as an answer to a page. */
export const isReadersMessage = (message: OrchestrationV2ConversationMessage) =>
  (message.scheduledTaskId === undefined && message.createdBy === "user") ||
  signedPageNames(message).length > 0;

export function currentTurnFinish(
  run: OrchestrationV2Run,
  messages: readonly OrchestrationV2ConversationMessage[],
) {
  const finish = run.turnFinish;
  return finish &&
    !messages.some(
      (message) =>
        message.runId === run.id &&
        message.role === "user" &&
        DateTime.formatIso(message.createdAt) > finish.recordedAt &&
        isReadersMessage(message),
    )
    ? finish
    : undefined;
}

/** The items that `steeredAfterFinish` reads. */
export const STEER_ITEM_TYPES = ["dynamic_tool", "user_message", "notification"] as const;

/**
 * Whether the run got more input after its finish, from anyone. The agent then owes another finish,
 * while the first one stands for the reader. A message can be stored before the finish and reach the
 * agent after it, so the order of the items decides, not only the time.
 */
export function steeredAfterFinish(
  run: OrchestrationV2Run,
  messages: readonly OrchestrationV2ConversationMessage[],
  turnItems: readonly OrchestrationV2TurnItem[],
) {
  const finish = run.turnFinish;
  if (!finish) return false;
  if (
    messages.some(
      (message) =>
        message.runId === run.id &&
        message.role === "user" &&
        DateTime.formatIso(message.createdAt) > finish.recordedAt,
    )
  )
    return true;
  const items = turnItems.filter((item) => item.runId === run.id);
  const finishedAt = Math.max(
    ...items.flatMap((item) =>
      item.type === "dynamic_tool" &&
      resolveT3McpToolId(item.toolName) === "t3_finish_turn" &&
      item.startedAt !== null &&
      DateTime.formatIso(item.startedAt) <= finish.recordedAt
        ? [item.ordinal]
        : [],
    ),
  );
  return (
    Number.isFinite(finishedAt) &&
    items.some(
      (item) =>
        (item.type === "user_message" || item.type === "notification") && item.ordinal > finishedAt,
    )
  );
}

export interface ReaderMessage {
  /** Empty for a message that cannot sign for a page. */
  readonly text: string;
  readonly sentAt: string;
}

export const cardKind = ({ card, pendingNote }: ShownCard) =>
  card?.urgent === true
    ? ("urgent" as const)
    : card?.blocker === true
      ? ("blocker" as const)
      : card?.asks === true
        ? ("decision" as const)
        : pendingNote?.kind === "alert"
          ? ("alert" as const)
          : ("result" as const);

/** When the reader last answered each page, by its name. */
export function lastAnswers(messages: readonly ReaderMessage[]): ReadonlyMap<string, string> {
  const answers = new Map<string, string>();
  for (const { text, sentAt } of messages)
    for (const name of answeredPageNames(text))
      if (sentAt > (answers.get(name) ?? "")) answers.set(name, sentAt);
  return answers;
}

/** What the card asks or tells, as the lists of T3 show it. */
export const cardTitle = ({ pendingDecision, pendingNote }: ShownCard, pageTitle: string) =>
  pendingDecision?.question ?? pendingNote?.title ?? pageTitle;

/**
 * Earlier pages keep the rule they were shown under: any message of the reader took a result away.
 * Without this line, every result that ever left so would come back at once.
 */
export const CARDS_STAY_SINCE = "2026-12-28T19:53:57.000Z";

/**
 * A thread's cards that still wait for the reader, oldest first. An answer closes its own card, a
 * page shown again under the same name replaces the earlier one, and a later card can close others
 * by name. `closedIds` left without an answer: seen, marked done, or closed by the agent. A message
 * about something else closes nothing.
 */
export function waitingCards(
  pagesNewestFirst: readonly ShownPage[],
  messages: readonly ReaderMessage[],
  closedIds: ReadonlySet<string>,
): CosmosWaitingCard[] {
  const answers = lastAnswers(messages);
  const lastMessageAt = messages.reduce((last, { sentAt }) => (sentAt > last ? sentAt : last), "");
  const gone = new Set<string>();
  const waiting: CosmosWaitingCard[] = [];
  for (const page of pagesNewestFirst) {
    const name = page.inbox.card?.name ?? page.attachmentId;
    if (gone.has(name)) continue;
    gone.add(name);
    for (const closed of page.inbox.card?.closes ?? [])
      if (!isGateCard(closed) && !isLinkApprovalCard(closed)) gone.add(closed);
    if (closedIds.has(page.attachmentId)) continue;

    const kind = cardKind(page.inbox);
    const stays =
      page.shownAt >= CARDS_STAY_SINCE ||
      (page.inbox.card?.keepsQuestions === true && isQuestion({ kind }));
    // The server closes an approval itself, once it took the answer: an agent can sign a message too.
    const answered =
      !isLinkApprovalCard(name) &&
      (stays ? (answers.get(name) ?? "") : lastMessageAt) > page.shownAt;
    if (answered) continue;
    waiting.push(waitingCardOf(page));
  }
  return waiting.toReversed();
}

export function waitingCardOf(page: ShownPage): CosmosWaitingCard {
  const kind = cardKind(page.inbox);
  const title = cardTitle(page.inbox, page.title);
  const ticketId =
    page.inbox.card?.ticketId ??
    extractTicketId(title) ??
    page.inbox.inferredTicketId ??
    extractTicketId(page.title);
  const { batchGroup, allowScopes } = page.inbox.card ?? {};
  return {
    id: page.attachmentId,
    ...(page.inbox.card?.name == null ? {} : { name: page.inbox.card.name }),
    kind,
    title,
    ...(ticketId ? { ticketId } : {}),
    ...(batchGroup === undefined ? {} : { batchGroup }),
    ...(allowScopes === undefined ? {} : { allowScopes }),
    createdAt: page.shownAt,
  };
}
