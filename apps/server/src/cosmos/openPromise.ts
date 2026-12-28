import type { CosmosOpenWork, CosmosPromise } from "@t3tools/contracts/cosmosConsole";
import * as DateTime from "effect/DateTime";

import { answeredPageNames } from "@t3tools/shared/cardSignature";

import type { ReaderMessage } from "./waitingCards.ts";

/** An idle thread has this long to come back with a card. */
const IDLE_GRACE = { minutes: 15 };
/** Work that T3 follows wakes its thread at the end, but may also hang. */
const FOLLOWED_GRACE = { hours: 3 };

/** An agent ends a turn with this line while its work goes on: "⏳ до 21:30 · Рахую витрати". */
const PROMISE = /^⏳\s+(?:до\s+(\d{1,2}):(\d{2})\s*(?:[·.,:-]\s*)?)?(\S.*)$/u;

export const readPromise = (text: string) =>
  PROMISE.exec(text.trimStart().split("\n", 1)[0]!.trimEnd());

export interface ClosingMessage {
  readonly runId: string | null;
  readonly text: string;
  readonly sentAt: string;
}

/** The next time after the line when the agent's clock shows what it named. */
function namedTime(hour: number, minute: number, sentAt: DateTime.Zoned) {
  if (hour > 23 || minute > 59) return null;
  const due = DateTime.setParts(sentAt, { hour, minute, second: 0, millisecond: 0 });
  return DateTime.isGreaterThan(due, sentAt) ? due : DateTime.add(due, { days: 1 });
}

/**
 * What a thread still owes the reader. A run's last message can promise a result; the promise holds
 * until a page comes after it or the reader writes in the chat. An answer to a card is about that
 * card and leaves the promise open, and so does a later run that ends with neither.
 */
export function openPromise(input: {
  /** The last message of each recent run, newest first. */
  readonly closingMessages: readonly ClosingMessage[];
  readonly lastPageAt: string | null;
  readonly readerMessages: readonly ReaderMessage[];
  /** T3 wakes the thread when its work ends. */
  readonly followed: boolean;
  /** What T3 itself knows of the work says more than the line. */
  readonly openWork?: CosmosOpenWork | undefined;
  /** Of the clock that the agent reads. */
  readonly zone: DateTime.TimeZone;
}): CosmosPromise | null {
  if ((input.openWork?.items.length ?? 0) > 0) return null;
  for (const { text, sentAt } of input.closingMessages) {
    if (input.lastPageAt !== null && input.lastPageAt >= sentAt) return null;
    if ((input.openWork?.clearedAt ?? "") >= sentAt) return null;
    const match = readPromise(text);
    if (match === null) continue;
    const released = input.readerMessages.some(
      (message) => message.sentAt > sentAt && answeredPageNames(message.text).length === 0,
    );
    if (released) return null;
    const at = DateTime.setZone(DateTime.makeUnsafe(sentAt), input.zone);
    const named = match[1] === undefined ? null : namedTime(Number(match[1]), Number(match[2]), at);
    const due = named ?? DateTime.add(at, input.followed ? FOLLOWED_GRACE : IDLE_GRACE);
    return { text: match[3]!.slice(0, 300), createdAt: sentAt, dueAt: DateTime.formatIso(due) };
  }
  return null;
}
