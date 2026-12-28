import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import type { StackItem } from "../cosmos/cardStack";
import {
  CARD_ALERT_LIMIT_MS,
  CARD_ALERT_SETTLE_MS,
  cardAlertOf,
  createCardAlertGate,
  isCardOnScreen,
  newCardsTitle,
  WORKING_CARD_SETTLE_MS,
} from "./CardAlertCoordinator.logic";

const START = Date.parse("2026-12-28T12:00:00.000Z");
const LOCAL = EnvironmentId.make("local");
const VPS = EnvironmentId.make("vps");
const card = (threadId: string, over: Partial<StackItem> = {}): StackItem =>
  ({
    key: `local:${threadId}:page`,
    cardId: "page-html",
    environmentId: LOCAL,
    threadId,
    label: `Thread ${threadId}`,
    summary: `Card ${threadId}`,
    createdAt: "2026-12-28T12:05:00.000Z",
    kind: "result",
    name: "page",
    thread: {},
    ...over,
  }) as StackItem;

function setup(before: ReadonlyArray<StackItem> = []) {
  const stack = new DisposableStack();
  vi.useFakeTimers();
  stack.defer(() => void vi.useRealTimers());
  const rung: Array<ReadonlyArray<string>> = [];
  const gate = createCardAlertGate((keys) => rung.push(keys));
  stack.defer(() => gate.clear());
  let at = START;
  gate.look(LOCAL, before, at);
  const pass = (ms: number) => {
    at += ms;
    vi.advanceTimersByTime(ms);
  };
  return {
    rung,
    gate,
    pass,
    look: (...items: StackItem[]) => gate.look(LOCAL, items, at),
    settle: () => pass(CARD_ALERT_SETTLE_MS),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

describe("the gate", () => {
  it("rings once for a new card, however often the list comes again", () => {
    using alerts = setup();
    alerts.look(card("a"));
    alerts.look(card("a"));
    alerts.settle();
    alerts.look(card("a"));
    alerts.settle();

    expect(alerts.rung).toEqual([["local:a:page"]]);
  });

  it("is silent for the cards that wait when the app starts, and for old ones that come back", () => {
    using alerts = setup([card("old")]);
    alerts.look(card("old"));
    alerts.look(card("old"), card("back", { createdAt: "2026-12-28T09:00:00.000Z" }));
    alerts.settle();

    expect(alerts.rung).toEqual([]);
  });

  it("is silent for a question shown again, and rings for a new one under that name", () => {
    using alerts = setup();
    const ask = (key: string, summary: string, minute: number) =>
      card("a", {
        key,
        summary,
        kind: "decision",
        createdAt: `2026-12-28T12:0${minute}:00.000Z`,
      } as Partial<StackItem>);
    alerts.look(ask("k1", "Merge?", 1));
    alerts.settle();
    alerts.look(ask("k2", "Merge?", 2));
    alerts.settle();
    alerts.look(ask("k3", "Deploy?", 3));
    alerts.settle();

    expect(alerts.rung).toEqual([["k1"], ["k3"]]);
  });

  it("rings once for cards that come close together, and never later than the limit", () => {
    using alerts = setup();
    alerts.look(card("a"));
    alerts.pass(1_000);
    alerts.look(card("a"), card("b"));
    alerts.settle();
    expect(alerts.rung).toEqual([["local:a:page", "local:b:page"]]);

    const more: StackItem[] = [];
    for (let at = 0; at <= CARD_ALERT_LIMIT_MS; at += 2_000) {
      more.push(card(`m${at}`));
      alerts.look(card("a"), card("b"), ...more);
      alerts.pass(2_000);
    }
    expect(alerts.rung).toHaveLength(2);
  });

  it("waits for the cards that a working agent still writes, and rings when its turn ends", () => {
    using alerts = setup();
    const working = { thread: { source: { status: "running" } } } as unknown as Partial<StackItem>;
    const second = (over: Partial<StackItem>) =>
      card("a", { key: "second", name: "second", createdAt: "2026-12-28T12:06:00.000Z", ...over });
    alerts.look(card("a", working));
    alerts.pass(15_000);
    alerts.look(card("a", working), second(working));
    alerts.pass(10_000);
    expect(alerts.rung).toEqual([]);

    alerts.look(card("a"), second({}));
    alerts.pass(0);
    expect(alerts.rung).toEqual([["local:a:page", "second"]]);

    // A card shown long before the end of the turn does not wait for it.
    alerts.look(card("b", working));
    alerts.pass(WORKING_CARD_SETTLE_MS);
    expect(alerts.rung).toHaveLength(2);
  });

  it("gives T3 time to start a failed run again", () => {
    using alerts = setup();
    const failed = card("a", { kind: "alert", graceMs: 30_000 } as Partial<StackItem>);
    alerts.look(failed);
    alerts.pass(29_000);
    expect(alerts.rung).toEqual([]);
    alerts.pass(1_000);
    expect(alerts.rung).toHaveLength(1);
  });

  it("rings for what came while the machine was away, and not for another machine", () => {
    using alerts = setup([card("a")]);
    alerts.pass(3_600_000);
    // The first look at a new machine only learns what waits there.
    alerts.gate.look(VPS, [card("a"), card("v", { key: "v", environmentId: VPS })], START);
    alerts.settle();
    expect(alerts.rung).toEqual([]);

    alerts.look(card("a"), card("b"));
    alerts.settle();
    expect(alerts.rung).toEqual([["local:b:page"]]);
  });
});

describe("a card on the screen", () => {
  const view = { looking: true, highlightOpen: false, shownKey: null, openThread: {} };
  const openThread = { environmentId: "local", threadId: "a" };

  it("is the one Highlight mode shows, or one of the open thread", () => {
    expect(isCardOnScreen(card("a"), { ...view, openThread })).toBe(true);
    expect(isCardOnScreen(card("b"), { ...view, openThread })).toBe(false);
    const highlight = { ...view, highlightOpen: true, shownKey: "local:b:page", openThread };
    expect(isCardOnScreen(card("b"), highlight)).toBe(true);
    // The stack covers the thread behind it.
    expect(isCardOnScreen(card("a"), highlight)).toBe(false);
  });

  it("is none while the reader is in another app", () => {
    expect(isCardOnScreen(card("a"), { ...view, looking: false, openThread })).toBe(false);
  });
});

describe("the alert", () => {
  it("names its card, or counts several", () => {
    expect(cardAlertOf([])).toBeNull();
    expect(cardAlertOf([card("a")])).toMatchObject({
      title: "Thread a",
      body: "Card a",
      asks: false,
    });
    expect(
      cardAlertOf([card("a", { kind: "decision" } as Partial<StackItem>), card("b"), card("c")]),
    ).toMatchObject({ title: "3 нові картки", asks: true });
  });

  it.each(["decision", "urgent", "alert"] as const)("asks the reader for %s", (kind) => {
    expect(cardAlertOf([card("a", { kind } as Partial<StackItem>)])?.asks).toBe(true);
  });

  it.each([
    [1, "1 нова картка"],
    [3, "3 нові картки"],
    [5, "5 нових карток"],
    [12, "12 нових карток"],
    [21, "21 нова картка"],
  ])("counts %i in words", (count, title) => expect(newCardsTitle(count)).toBe(title));
});
