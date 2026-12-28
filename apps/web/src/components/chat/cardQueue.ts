import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";
import { create } from "zustand";

export interface CardQueueThread {
  readonly ref: ScopedThreadRef;
  /** The thread's last answer is a card that waits for the reader. */
  readonly hasCard: boolean;
}

interface CardQueueState {
  readonly threads: readonly CardQueueThread[];
  readonly open: ((ref: ScopedThreadRef) => void) | null;
}

const EMPTY_THREADS: readonly CardQueueThread[] = [];
const useCardQueueStore = create<CardQueueState>(() => ({ threads: EMPTY_THREADS, open: null }));

/**
 * The page of the thread's last run, which the server names in its inbox summary until the reader
 * answers. A plan or an approval has a summary too, with an id that is no attachment.
 */
export function shellCardId(shell: Pick<EnvironmentThreadShell, "source"> | null): string | null {
  const id = shell?.source.pendingNote?.id ?? shell?.source.pendingDecision?.id;
  return id?.endsWith("-html") ? id : null;
}

/** The sidebar supplies the order: cards follow the threads as the reader sees them. */
export function usePublishCardQueue(
  threads: readonly CardQueueThread[],
  open: (ref: ScopedThreadRef) => void,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shares the sidebar's order with the chat view, which sits in another tree
  useEffect(() => {
    const previous = useCardQueueStore.getState();
    const same =
      previous.open === open &&
      previous.threads.length === threads.length &&
      threads.every(
        (thread, index) =>
          previous.threads[index]!.hasCard === thread.hasCard &&
          scopedThreadKey(previous.threads[index]!.ref) === scopedThreadKey(thread.ref),
      );
    if (!same) useCardQueueStore.setState({ threads, open });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the order with the sidebar that supplied it
  useEffect(() => () => useCardQueueStore.setState({ threads: EMPTY_THREADS, open: null }), []);
}

/** The other cards after (1) or before (-1) `threadKey`, nearest first, round the whole list. */
export function cardsFrom(
  threads: readonly CardQueueThread[],
  threadKey: string | null,
  step: -1 | 1,
): readonly ScopedThreadRef[] {
  const ordered = step === 1 ? threads : threads.toReversed();
  const index = ordered.findIndex(({ ref }) => scopedThreadKey(ref) === threadKey);
  return [...ordered.slice(index + 1), ...ordered.slice(0, Math.max(index, 0))].flatMap(
    ({ ref, hasCard }) => (hasCard ? [ref] : []),
  );
}

/** Fixes the next card now, since a send can move this thread. Null when there is no other card. */
export function planCard(threadKey: string | null, step: -1 | 1): (() => void) | null {
  const { threads, open } = useCardQueueStore.getState();
  const target = cardsFrom(threads, threadKey, step)[0];
  return target && open ? () => open(target) : null;
}

/** This thread's place among the cards, from 1, and how many there are. */
export function useCardPosition(threadKey: string) {
  const threads = useCardQueueStore((state) => state.threads);
  const cards = threads.filter((thread) => thread.hasCard);
  return {
    place: cards.findIndex(({ ref }) => scopedThreadKey(ref) === threadKey) + 1,
    total: cards.length,
  };
}
