/* oxlint-disable t3code/no-untranslated-copy -- Fork: OUI cards are authored in Ukrainian */
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import { useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { create } from "zustand";

import { toastManager } from "../ui/toast";
import { planCard } from "./cardQueue";

/** Asks the open chat view about its card; it claims with preventDefault. */
export const CARD_FOCUS_EVENT = "t3-fork:card-focus";
export type CardFocusEventDetail =
  /** Shows this thread's card. `orNext`: without one, goes to the next card in the list. */
  | { readonly type: "enter"; readonly orNext?: boolean }
  | { readonly type: "leave" }
  /** Text the reader typed that this card could not take; it goes to the composer. */
  | { readonly type: "leave-with-text"; readonly text: string }
  | { readonly type: "step"; readonly step: -1 | 1 };

export function requestCardFocus(detail: CardFocusEventDetail): boolean {
  return !window.dispatchEvent(new CustomEvent(CARD_FOCUS_EVENT, { cancelable: true, detail }));
}

const CARD_MODE_KEY = "t3:oui-card-mode";
function readCardMode() {
  try {
    return window.localStorage.getItem(CARD_MODE_KEY) !== "off";
  } catch {
    return true;
  }
}

interface CardFocusState {
  /** Threads open with their card in front. Escape turns it off until the reader enters again. */
  readonly mode: boolean;
  /** The attachment in front of the chat. Its timeline row holds the space without a frame. */
  readonly attachmentId: string | null;
}
export const useCardFocusStore = create<CardFocusState>(() => ({
  mode: readCardMode(),
  attachmentId: null,
}));

export function setCardMode(mode: boolean) {
  useCardFocusStore.setState({ mode });
  try {
    window.localStorage.setItem(CARD_MODE_KEY, mode ? "on" : "off");
  } catch {}
}

/** Goes to the planned card, or says that there is none. */
export function showCard(goToCard: (() => void) | null) {
  if (goToCard) goToCard();
  else toastManager.add({ type: "info", title: "Карток більше немає", timeout: 2_500 });
}

/**
 * The last answer when it is a page with one closing message, and that message's item. Rows carry
 * no assistant text, so the caller must check that the message is only `↑` (isCardSentinel).
 */
export function selectLastCardReply(rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) {
  let sentinelItemId: string | null = null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { item } = rows[index]!;
    if (item.type === "user_message") return null;
    if (item.type === "assistant_message") {
      if (sentinelItemId !== null) return null;
      sentinelItemId = item.id;
    }
    if (item.type !== "dynamic_tool" || item.status !== "completed") continue;
    const card = htmlRenderFromToolItem(item);
    if (card !== undefined) return sentinelItemId === null ? null : { card, sentinelItemId };
  }
  return null;
}

export const isCardSentinel = (text: string | null | undefined) => text?.trim() === "↑";

/** Fork: card mode shows a thread's last card in a popup over its chat, from card to card. */
export function useCardFocus(input: {
  readonly threadKey: string;
  readonly card: HtmlRenderReference | null;
  readonly hasDraft: boolean;
  readonly onLeave: (text: string | undefined) => void;
}) {
  const { threadKey, card, hasDraft } = input;
  const mode = useCardFocusStore((state) => state.mode);
  const cardId = card?.attachmentId ?? null;
  // A draft that was there first keeps the chat in front for this card, also once it is sent.
  const [seen, setSeen] = useState<{ cardId: string | null; held: boolean }>({
    cardId: null,
    held: false,
  });
  const held = seen.cardId === cardId ? seen.held : hasDraft;
  if (seen.cardId !== cardId) setSeen({ cardId, held });
  const openCard = mode && !held ? card : null;
  const openCardId = openCard?.attachmentId ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the card's timeline row, deep in the virtual list, to give up its frame
  useLayoutEffect(() => {
    if (openCardId === null) return;
    useCardFocusStore.setState({ attachmentId: openCardId });
    return () => useCardFocusStore.setState({ attachmentId: null });
  }, [openCardId]);

  // The composer is inert until the popup is gone, and an inert editor takes no focus.
  const leave = () => {
    flushSync(() => setCardMode(false));
    input.onLeave(undefined);
  };
  const onRequest = (event: Event) => {
    if (event.defaultPrevented) return;
    const detail = (event as CustomEvent<CardFocusEventDetail>).detail;
    if (detail.type === "enter" && cardId === null && detail.orNext !== true) return;
    event.preventDefault();
    switch (detail.type) {
      case "enter":
        setCardMode(true);
        if (cardId === null) showCard(planCard(threadKey, 1));
        else setSeen({ cardId, held: false });
        return;
      case "leave":
        leave();
        return;
      case "leave-with-text":
        flushSync(() => setSeen({ cardId, held: true }));
        input.onLeave(detail.text);
        return;
      case "step":
        showCard(planCard(threadKey, detail.step));
    }
  };
  return { openCard, mode, held, leave, onRequest };
}
