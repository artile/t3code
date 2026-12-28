import type { CosmosWaitingCard } from "@t3tools/contracts/cosmosConsole";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";

import type { ParsedOuiInbox } from "./OuiInboxParser.ts";
import { isGateCard } from "./questionCard.ts";

/** A page an agent showed in a thread, with what its document says about the card it is. */
export interface ShownPage {
  readonly attachmentId: string;
  readonly title: string;
  readonly shownAt: string;
  readonly inbox: ParsedOuiInbox;
}

/**
 * Whether the reader wrote a message: in T3, or on a page that cannot reach T3 and answers through
 * cosmohub, which has no thread. ProjectionStore spells the same test in SQL.
 */
export const isReadersMessage = (message: OrchestrationV2ConversationMessage) =>
  message.scheduledTaskId === undefined &&
  (message.createdBy === "user" ||
    (message.creationSource === "mcp" &&
      message.senderThreadId === undefined &&
      message.linkedSender === undefined &&
      message.text.includes(ANSWER_SIGNATURE)));

export interface ReaderMessage {
  readonly text: string;
  readonly sentAt: string;
}

/** What a card puts before its name under each answer. */
// oxlint-disable-next-line t3code/no-em-dash-copy -- the exact text that the card pages write
export const ANSWER_SIGNATURE = "— зі сторінки ";
const ANSWERED_PAGE = new RegExp(`^\\s*${ANSWER_SIGNATURE}(\\S(?:.*\\S)?)\\s*$`, "gm");

/** The pages a message answers: a card signs each answer with its own name. */
export const answeredPageNames = (text: string) =>
  [...text.matchAll(ANSWERED_PAGE)].map((match) => match[1]!);

export const cardKind = ({ card, pendingNote }: ParsedOuiInbox) =>
  card?.urgent === true
    ? ("urgent" as const)
    : card?.asks === true
      ? ("decision" as const)
      : pendingNote?.kind === "alert"
        ? ("alert" as const)
        : ("result" as const);

/** What the card asks or tells, as the lists of T3 show it. */
export const cardTitle = ({ pendingDecision, pendingNote }: ParsedOuiInbox, pageTitle: string) =>
  pendingDecision?.question ?? pendingNote?.title ?? pageTitle;

/**
 * Earlier pages keep the rule they were shown under: any message of the reader took a result away.
 * Without this line, every result that ever left so would come back at once.
 */
const CARDS_STAY_SINCE = "2026-12-28T19:53:57.000Z";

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
  const gone = new Set<string>();
  const waiting: CosmosWaitingCard[] = [];
  for (const page of pagesNewestFirst) {
    const name = page.inbox.card?.name ?? page.attachmentId;
    if (gone.has(name)) continue;
    gone.add(name);
    for (const closed of page.inbox.card?.closes ?? []) if (!isGateCard(closed)) gone.add(closed);
    if (closedIds.has(page.attachmentId)) continue;

    const kind = cardKind(page.inbox);
    const stays =
      page.shownAt >= CARDS_STAY_SINCE ||
      (page.inbox.card?.keepsQuestions === true && (kind === "decision" || kind === "urgent"));
    const answered = messages.some(
      ({ text, sentAt }) =>
        sentAt > page.shownAt && (!stays || answeredPageNames(text).includes(name)),
    );
    if (!answered)
      waiting.push({
        id: page.attachmentId,
        ...(page.inbox.card?.name == null ? {} : { name: page.inbox.card.name }),
        kind,
        title: cardTitle(page.inbox, page.title),
        createdAt: page.shownAt,
      });
  }
  return waiting.toReversed();
}
