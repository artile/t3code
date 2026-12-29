/** What a card puts before its name under each answer. */
// oxlint-disable-next-line t3code/no-em-dash-copy -- the exact text that the card pages write
export const ANSWER_SIGNATURE = "— зі сторінки ";
const ANSWERED_PAGE = new RegExp(`^\\s*${ANSWER_SIGNATURE}(\\S(?:.*\\S)?)\\s*$`, "gm");

const NO_CARD = "page|t3-question|t3-suggestion";
const NO_CARD_NAME = new RegExp(`^(?:${NO_CARD})$`, "i");
/**
 * Names that sign an agent's words in a message of the reader but stand for no card, so they close
 * nothing. A program that takes only the reader's own words as a decision needs the line.
 */
export const isNoCardName = (name: string) => NO_CARD_NAME.test(name);

/** The pages a message answers: a card signs each answer with its own name. */
export const answeredPageNames = (text: string) =>
  [...text.matchAll(ANSWERED_PAGE)].map((match) => match[1]!).filter((name) => !isNoCardName(name));

/** Words of an agent that go into a message of the reader. A line of their own could sign it. */
export const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim();

export const signed = (text: string, name: string) =>
  `${text.trimEnd()}\n\n${ANSWER_SIGNATURE}${name}`.trimStart();

const SIGNATURE_LINE = new RegExp(
  `^(?!\\s*${ANSWER_SIGNATURE}(?:${NO_CARD})\\s*$)(?=[^\\p{L}\\p{N}\\n]*зі\\s+сторінки\\s)`,
  "gimu",
);
/**
 * The same text, but with each line that signs, or looks so, as a quote. For messages that hold
 * words of an agent, such as a plan, a suggestion or a quoted review, and answer no page.
 */
export const withoutSignature = (text: string) => text.replace(SIGNATURE_LINE, "> ");

/**
 * The message that carries the answers to an agent's question. The agent wrote the question, and
 * maybe the answer, so nothing in its text is the reader's signature.
 */
export const QUESTION_ANSWER_MESSAGE = "async-answer:";

/**
 * A linked environment's call that waits for the reader's yes (`LinkApprovals.ts` of the server).
 * Only the server draws and closes it: no page, tool or message can.
 */
export const LINK_APPROVAL_CARD = "link-approval--";
export const isLinkApprovalCard = (name: string) =>
  name.toLowerCase().startsWith(LINK_APPROVAL_CARD);

/** Names that only Aplink or the server gives. An agent's page under one would replace a question. */
export const isReservedCardName = (name: string) =>
  isLinkApprovalCard(name) || /^(?:gate--|ask-[0-9a-f]{32}$)/i.test(name);

/** A line that a person or a program with a looser rule could take for a signature. */
const SIGNATURE_LIKE = /зі\s+сторінки[^\p{L}\p{N}]*([\w-]+)/giu;

/** A page and the name of the card it is, if it has one. */
export interface NamedPage {
  readonly id: string;
  readonly name?: string | undefined;
  /** True only for a server-drawn page (`runId === null`), never an agent tool call. */
  readonly serverDrawn?: boolean | undefined;
}

interface KnownCards {
  /** What the server lists as waiting. */
  readonly waiting: ReadonlyArray<NamedPage> | undefined;
  /** The pages in the thread as this client shows it, by what their tool calls say. */
  readonly shown: ReadonlyArray<NamedPage>;
  /** Server-verified closed cards for this thread (previously in `waitingCards` or `runId === null`). */
  readonly closed?: ReadonlyArray<NamedPage> | undefined;
}
interface SendingPage {
  readonly attachmentId?: string | undefined;
  readonly cardName?: string | undefined;
}

/**
 * What a tool call says of a page's name is not enough for a name that only Aplink gives: the page
 * must be the card that the server lists under it, drew directly (`runId === null`), or verified
 * before it closed.
 */
function ownName(
  page: SendingPage,
  { waiting = [], shown, closed = [] }: KnownCards,
): string | undefined {
  const nameIn = (pages: ReadonlyArray<NamedPage>) =>
    pages.find(({ id }) => id === page.attachmentId)?.name;
  const serverDrawnName = shown.find(
    ({ id, serverDrawn }) => id === page.attachmentId && serverDrawn === true,
  )?.name;
  const verified = nameIn(waiting) ?? serverDrawnName ?? nameIn(closed);
  if (verified !== undefined) return verified;
  const said = page.cardName ?? nameIn(shown);
  return said !== undefined && !isReservedCardName(said) ? said : undefined;
}

/**
 * Whether a message that a page wants to send signs for a card that is not this page. The reader's
 * click on any page would else answer any question, also a letter to a client that waits for a yes.
 */
export function signsForOtherCard(text: string, page: SendingPage, cards: KnownCards): boolean {
  const { waiting = [], shown } = cards;
  const own = ownName(page, cards);
  // Pages from before T3 kept their names, and pages that it cannot read, still answer for
  // themselves, but with no name of another card.
  const isOthers = (name: string) =>
    own !== undefined
      ? name !== own
      : isReservedCardName(name) || [...waiting, ...shown].some((other) => other.name === name);
  return (
    answeredPageNames(text).some(isOthers) ||
    [...text.matchAll(SIGNATURE_LIKE)].some(
      ([, name = ""]) => isReservedCardName(name) && name !== own,
    )
  );
}

/**
 * A page's message with exactly one signature, as its last line. Only for a message that does not
 * sign for another card.
 */
export const signedByPage = (text: string, page: SendingPage, cards: KnownCards) =>
  signed(
    text.replace(ANSWERED_PAGE, ""),
    answeredPageNames(text).at(-1) ?? (oneLine(ownName(page, cards) ?? "") || "page"),
  );
