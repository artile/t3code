import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { useLayoutEffect, useState } from "react";
import { create } from "zustand";

import type { TimelineEntry } from "../../session-logic";
import { isSuppressedEmbeddedReplyText } from "./MessagesTimeline.logic";

/** Asks the open chat view to show (`open`) or leave its card; it claims with preventDefault. */
export const CARD_FOCUS_EVENT = "t3-fork:card-focus";
export interface CardFocusEventDetail {
  readonly open: boolean;
  /** Text the reader typed that the card could not take; it goes to the composer. */
  readonly text?: string;
}

export function requestCardFocus(detail: CardFocusEventDetail): boolean {
  return !window.dispatchEvent(new CustomEvent(CARD_FOCUS_EVENT, { cancelable: true, detail }));
}

/** The attachment shown in front of the chat. Its timeline row holds the space without a frame. */
export const useCardFocusStore = create<{ readonly attachmentId: string | null }>(() => ({
  attachmentId: null,
}));

/** The page that is the thread's whole last answer: an html_render followed only by `↑`. */
export function latestCardReply(entries: readonly TimelineEntry[]): HtmlRenderReference | null {
  let sentinel = false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "html-render") return sentinel ? entry.htmlRender : null;
    if (entry.kind !== "message") continue;
    if (entry.message.role !== "assistant" || !isSuppressedEmbeddedReplyText(entry.message.text))
      return null;
    if (entry.message.text.trim() === "↑") sentinel = true;
  }
  return null;
}

/**
 * Fork: a thread whose last answer is a card opens with that card in front of the chat. Escape
 * returns to the chat; Up in the empty composer, or the next visit, brings the card back.
 */
export function useCardFocus(input: {
  readonly threadKey: string;
  readonly card: HtmlRenderReference | null;
  readonly hasDraft: boolean;
  readonly onLeave: (text: string | undefined) => void;
}) {
  const { threadKey, card, hasDraft } = input;
  const cardId = card?.attachmentId ?? null;
  const [visit, setVisit] = useState<{ threadKey: string; leftCardId: string | null }>({
    threadKey,
    leftCardId: null,
  });
  let leftCardId = visit.threadKey === threadKey ? visit.leftCardId : null;
  // An unsent draft keeps the chat in front, also after the draft is sent or cleared.
  if (cardId !== null && hasDraft) leftCardId = cardId;
  if (visit.threadKey !== threadKey || visit.leftCardId !== leftCardId)
    setVisit({ threadKey, leftCardId });
  const openCard = cardId !== null && cardId !== leftCardId ? card : null;
  const openCardId = openCard?.attachmentId ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the card's timeline row, deep in the virtual list, to give up its frame
  useLayoutEffect(() => {
    if (openCardId === null) return;
    useCardFocusStore.setState({ attachmentId: openCardId });
    return () => useCardFocusStore.setState({ attachmentId: null });
  }, [openCardId]);

  const leave = (text?: string) => {
    setVisit({ threadKey, leftCardId: cardId });
    input.onLeave(text);
  };
  const onRequest = (event: Event) => {
    if (event.defaultPrevented || cardId === null) return;
    const { open, text } = (event as CustomEvent<CardFocusEventDetail>).detail;
    if (open === (openCardId !== null)) return;
    if (open && hasDraft) return;
    event.preventDefault();
    if (open) setVisit({ threadKey, leftCardId: null });
    else leave(text);
  };
  return { openCard, leave, onRequest };
}
