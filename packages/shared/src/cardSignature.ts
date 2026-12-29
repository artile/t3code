/** What a card puts before its name under each answer. */
// oxlint-disable-next-line t3code/no-em-dash-copy -- the exact text that the card pages write
export const ANSWER_SIGNATURE = "— зі сторінки ";
const ANSWERED_PAGE = new RegExp(`^\\s*${ANSWER_SIGNATURE}(\\S(?:.*\\S)?)\\s*$`, "gm");

/** The pages a message answers: a card signs each answer with its own name. */
export const answeredPageNames = (text: string) =>
  [...text.matchAll(ANSWERED_PAGE)].map((match) => match[1]!);

/**
 * The message that carries the answers to an agent's question. The agent wrote the question, and
 * maybe the answer, so nothing in its text is the reader's signature.
 */
export const QUESTION_ANSWER_MESSAGE = "async-answer:";

/** Names that only Aplink gives. A page of an agent under one would replace the real question. */
export const isReservedCardName = (name: string) => /^(?:gate--|ask-[0-9a-f]{32}$)/i.test(name);

/** A line that a person or a program with a looser rule could take for a signature. */
const SIGNATURE_LIKE = /зі\s+сторінки[^\p{L}\p{N}]*([\w-]+)/giu;

/**
 * Whether a message that a page wants to send signs for a card that is not this page. The reader's
 * click on any page would else answer any question, also a letter to a client that waits for a yes.
 * What a tool call says of the page's name is not enough for a name that only Aplink gives: the
 * page must be the card that the server lists under it.
 */
export function signsForOtherCard(
  text: string,
  page: { readonly attachmentId?: string | undefined; readonly cardName?: string | undefined },
  waitingCards:
    | ReadonlyArray<{ readonly id: string; readonly name?: string | undefined }>
    | undefined,
): boolean {
  const listed = waitingCards?.find(({ id }) => id === page.attachmentId)?.name;
  const own =
    listed ??
    (page.cardName !== undefined && !isReservedCardName(page.cardName) ? page.cardName : undefined);
  return (
    answeredPageNames(text).some((name) => name !== own) ||
    [...text.matchAll(SIGNATURE_LIKE)].some(
      ([, name = ""]) => isReservedCardName(name) && name !== own,
    )
  );
}
