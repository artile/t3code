import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type HeardCards, isQuestion, newCards } from "@t3tools/shared/cardAlerts";

import { isThreadActivelyRunning } from "../cosmos/cosmosDecisions";
import { ringingCardOf, type StackItem } from "../cosmos/cardStack";

/** Cards that come close together ring once: the wait after the last one, and its limit. */
export const CARD_ALERT_SETTLE_MS = 2_500;
export const CARD_ALERT_LIMIT_MS = 12_000;
/** The wait while the agent of a new card still works, since it writes its cards one by one. */
export const WORKING_CARD_SETTLE_MS = 45_000;
export const WORKING_CARD_LIMIT_MS = 120_000;

/**
 * Finds the cards that joined Highlight mode and rings once for those that came close together.
 * `ring` gets the keys and decides again, since a card can be read or answered in the meantime.
 */
export function createCardAlertGate(ring: (keys: ReadonlyArray<string>) => void) {
  const environments = new Map<
    EnvironmentId,
    { readonly since: string; readonly heard: Map<string, HeardCards> }
  >();
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstAt = 0;
  let lastAt = 0;
  const fire = () => {
    timer = undefined;
    const keys = [...pending];
    pending.clear();
    ring(keys);
  };
  return {
    /** Looks at one environment whose threads are up to date; a stale one must wait. */
    look(environmentId: EnvironmentId, items: ReadonlyArray<StackItem>, nowMs: number): void {
      let known = environments.get(environmentId);
      const first = known === undefined;
      if (known === undefined) {
        known = { since: new Date(nowMs).toISOString(), heard: new Map() };
        environments.set(environmentId, known);
      }
      const byThread = Map.groupBy(
        items.filter((item) => item.environmentId === environmentId),
        (item) => item.threadId as string,
      );
      let news = false;
      for (const threadId of new Set([...known.heard.keys(), ...byThread.keys()])) {
        const cards = (byThread.get(threadId as StackItem["threadId"]) ?? []).map(ringingCardOf);
        const before = known.heard.get(threadId) ?? { keys: new Set(), through: known.since };
        const { fresh, heard } = newCards(cards, before);
        known.heard.set(threadId, heard);
        if (first) continue;
        for (const { id } of fresh) {
          pending.add(id);
          news = true;
        }
      }
      if (pending.size === 0) return;
      if (timer === undefined) firstAt = nowMs;
      if (news) lastAt = nowMs;
      const settle = items
        .filter((item) => pending.has(item.key))
        .map(
          (item) =>
            item.graceMs ??
            (isThreadActivelyRunning(item.thread) ? WORKING_CARD_SETTLE_MS : CARD_ALERT_SETTLE_MS),
        )
        .reduce((longest, wait) => Math.max(longest, wait), CARD_ALERT_SETTLE_MS);
      const limit = settle > CARD_ALERT_SETTLE_MS ? WORKING_CARD_LIMIT_MS : CARD_ALERT_LIMIT_MS;
      const due = Math.min(lastAt + settle, firstAt + limit);
      clearTimeout(timer);
      timer = setTimeout(fire, Math.max(0, due - nowMs));
    },
    /** Forgets environments that the reader removed. */
    retain(environmentIds: ReadonlySet<EnvironmentId>): void {
      for (const id of environments.keys()) if (!environmentIds.has(id)) environments.delete(id);
    },
    clear(): void {
      clearTimeout(timer);
      timer = undefined;
      pending.clear();
      environments.clear();
    },
  };
}

/** What the reader looks at now. */
export interface ReaderView {
  /** The app is in front and has the focus. */
  readonly looking: boolean;
  readonly highlightOpen: boolean;
  /** The card that Highlight mode shows; none while the reader writes to Optimus. */
  readonly shownKey: string | null;
  readonly openThread: { readonly environmentId?: string; readonly threadId?: string };
}

/** An open Highlight mode covers the thread behind it, so only its shown card counts then. */
export function isCardOnScreen(item: StackItem, view: ReaderView): boolean {
  if (!view.looking) return false;
  if (view.highlightOpen) return view.shownKey === item.key;
  return (
    view.openThread.threadId === item.threadId &&
    view.openThread.environmentId === item.environmentId
  );
}

/** 1 нова картка, 3 нові картки, 5 нових карток. */
export function newCardsTitle(count: number): string {
  const teen = count % 100 > 10 && count % 100 < 15;
  const last = count % 10;
  if (!teen && last === 1) return `${count} нова картка`;
  return !teen && last > 1 && last < 5 ? `${count} нові картки` : `${count} нових карток`;
}

/** One alert for the cards that ring together, in the order of Highlight mode. */
export function cardAlertOf(items: ReadonlyArray<StackItem>) {
  const lead = items[0];
  if (lead === undefined) return null;
  const single = items.length === 1;
  return {
    keys: items.map((item) => item.key),
    kind: lead.kind,
    asks: items.some((item) => isQuestion(ringingCardOf(item)) || item.kind === "alert"),
    title: single ? lead.label : newCardsTitle(items.length),
    body: items
      .slice(0, 3)
      .map((item) => (single ? item.summary : `${item.label}: ${item.summary}`))
      .join("\n"),
  };
}
