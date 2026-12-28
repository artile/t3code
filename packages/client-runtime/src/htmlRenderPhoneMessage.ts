import type { CosmosWaitingCard } from "@t3tools/contracts/cosmosConsole";
import { signsForOtherCard } from "@t3tools/shared/cardSignature";
import { HTML_RENDER_THREAD_MESSAGE_ERRORS } from "@t3tools/shared/htmlRender";

/** As long as a browser counts a click as the reader's act. */
const READER_TOUCH_MS = 5_000;

/**
 * Why a phone does not take a message from a page, if it does not. A page can post at any time and
 * in any name, and a WebView tells nothing of the reader's act, so the host watches the touches.
 */
export function refusePhonePageMessage(input: {
  readonly text: string;
  readonly page: Parameters<typeof signsForOtherCard>[1];
  readonly waitingCards: ReadonlyArray<CosmosWaitingCard> | undefined;
  /** When the reader last touched this page, until a message went out for that touch. */
  readonly touchedAt: number | null;
  readonly now: number;
}): string | undefined {
  const { text, page, waitingCards, touchedAt, now } = input;
  if (touchedAt === null || now - touchedAt > READER_TOUCH_MS)
    return HTML_RENDER_THREAD_MESSAGE_ERRORS.noReaderAction;
  return signsForOtherCard(text, page, waitingCards)
    ? HTML_RENDER_THREAD_MESSAGE_ERRORS.otherCard
    : undefined;
}
