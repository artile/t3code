import { describe, expect, it } from "vite-plus/test";

import { hasGoneSilent, type HeardCards, newCards, type RingingCard } from "./cardAlerts.ts";

const at = (minute: number) => `2026-12-28T10:${String(minute).padStart(2, "0")}:00.000Z`;
const card = (
  name: string,
  minute: number,
  kind: RingingCard["kind"] = "result",
  title = name,
): RingingCard => ({ id: `${name}@${minute}`, name, kind, title, createdAt: at(minute) });
const start: HeardCards = { keys: new Set(), through: at(0) };
/** Which cards ring at each look, by title. */
const rings = (...looks: ReadonlyArray<ReadonlyArray<RingingCard>>) => {
  let heard = start;
  return looks.map((cards) => {
    const look = newCards(cards, heard);
    heard = look.heard;
    return look.fresh.map(({ title }) => title);
  });
};

describe("newCards", () => {
  it("rings once per card", () => {
    const first = card("a", 1);
    const second = card("b", 2, "decision", "Which?");

    expect(rings([first], [first], [first, second], [second])).toEqual([["a"], [], ["Which?"], []]);
  });

  it("stays silent for a card shown again under its name", () => {
    expect(rings([card("a", 1)], [card("a", 2, "result", "a, corrected")])).toEqual([["a"], []]);
    expect(
      rings([card("q", 1, "decision", "Which?")], [card("q", 2, "decision", "Which?")]),
    ).toEqual([["Which?"], []]);
  });

  it("rings for a new question under an old name, and for a name used again after its card left", () => {
    expect(
      rings([card("q", 1, "decision", "Which?")], [card("q", 2, "decision", "When?")]),
    ).toEqual([["Which?"], ["When?"]]);
    expect(rings([card("reply-1", 1)], [], [card("reply-1", 9)])).toEqual([
      ["reply-1"],
      [],
      ["reply-1"],
    ]);
  });

  it("stays silent for cards from before, and for ones an unsettled thread brings back", () => {
    const old = { ...card("old", 0), createdAt: "2026-12-28T09:00:00.000Z" };

    expect(rings([old], [old, card("a", 1)], [], [old, card("a", 1)])).toEqual([[], ["a"], [], []]);
  });
});

describe("hasGoneSilent", () => {
  const promise = { text: "x", createdAt: at(0), dueAt: at(15) };
  const late = Date.parse(at(16));

  it.each([
    ["its time passed", { promise, working: false }, late, true],
    ["its time has not come", { promise, working: false }, Date.parse(at(14)), false],
    ["it works", { promise, working: true }, late, false],
    ["its card waits", { promise, working: false, waitingCards: [card("a", 1)] }, late, false],
    ["it promised nothing", { promise: null, working: false }, late, false],
  ])("when %s", (_name, thread, now, expected) => {
    expect(hasGoneSilent(thread, now)).toBe(expected);
  });
});
