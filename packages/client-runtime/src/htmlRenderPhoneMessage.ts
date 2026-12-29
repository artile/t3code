import { signsForOtherCard } from "@t3tools/shared/cardSignature";
import { HTML_RENDER_THREAD_MESSAGE_ERRORS } from "@t3tools/shared/htmlRender";

/**
 * Long enough to type or dictate a comment and send it with Return, which touches only the keyboard.
 * The host takes one message per touch.
 */
const READER_TOUCH_MS = 2 * 60_000;

/**
 * Why a phone does not take a message from a page, if it does not. A page can post at any time and
 * in any name, and a WebView tells nothing of the reader's act, so the host watches the touches.
 */
export function refusePhonePageMessage(input: {
  readonly text: string;
  readonly page: Parameters<typeof signsForOtherCard>[1];
  readonly cards: Parameters<typeof signsForOtherCard>[2];
  /** When the reader last touched this page, until a message went out for that touch. */
  readonly touchedAt: number | null;
  readonly now: number;
}): string | undefined {
  const { text, page, cards, touchedAt, now } = input;
  if (touchedAt === null || now - touchedAt > READER_TOUCH_MS)
    return HTML_RENDER_THREAD_MESSAGE_ERRORS.noReaderAction;
  return signsForOtherCard(text, page, cards)
    ? HTML_RENDER_THREAD_MESSAGE_ERRORS.otherCard
    : undefined;
}
