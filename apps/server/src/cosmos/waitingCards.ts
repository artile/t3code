import type { CosmosWaitingCard } from "@t3tools/contracts/cosmosConsole";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";

import type { ParsedOuiInbox } from "./OuiInboxParser.ts";

/** A page an agent showed in a thread, with what its document says about the card it is. */
export interface ShownPage {
  readonly attachmentId: string;
  readonly title: string;
  readonly runId: string | null;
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
      message.text.includes(ANSWER_SIGNATURE)));

export interface ReaderMessage {
  readonly text: string;
  readonly sentAt: string;
}

/** What a card puts before its name under each answer. */
// oxlint-disable-next-line t3code/no-em-dash-copy -- the exact text that the card pages write
export const ANSWER_SIGNATURE = "— зі сторінки ";
const ANSWERED_PAGE = new RegExp(`^\\s*${ANSWER_SIGNATURE}(\\S+)\\s*$`, "gm");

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

/**
 * A thread's cards that still wait for the reader, oldest first. An answer closes its own card. A
 * page shown again under the same name replaces the earlier one, and a later card can close others
 * by name. A question then stays through every other message; a result leaves with the reader's next
 * message, unless that answers another card of the same turn.
 */
export function waitingCards(
  pagesNewestFirst: readonly ShownPage[],
  messages: readonly ReaderMessage[],
): CosmosWaitingCard[] {
  const nameOf = (page: ShownPage) => page.inbox.card?.name ?? page.attachmentId;
  const gone = new Set<string>();
  const waiting: CosmosWaitingCard[] = [];
  for (const page of pagesNewestFirst) {
    const name = nameOf(page);
    if (gone.has(name)) continue;
    gone.add(name);
    for (const closed of page.inbox.card?.closes ?? []) gone.add(closed);

    const kind = cardKind(page.inbox);
    const stays =
      page.inbox.card?.keepsQuestions === true && (kind === "decision" || kind === "urgent");
    const turnNames = new Set(
      pagesNewestFirst.filter((other) => other.runId === page.runId).map(nameOf),
    );
    const answered = messages.some(({ text, sentAt }) => {
      if (sentAt <= page.shownAt) return false;
      const targets = answeredPageNames(text);
      if (targets.includes(name)) return true;
      if (stays) return false;
      return targets.length === 0 || targets.some((target) => !turnNames.has(target));
    });
    if (!answered)
      waiting.push({
        id: page.attachmentId,
        ...(page.inbox.card?.name == null ? {} : { name: page.inbox.card.name }),
        kind,
        title: page.inbox.pendingDecision?.question ?? page.inbox.pendingNote?.title ?? page.title,
        createdAt: page.shownAt,
      });
  }
  return waiting.toReversed();
}
