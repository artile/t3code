import { describe, expect, it } from "vite-plus/test";

import type { ParsedOuiInbox } from "./OuiInboxParser.ts";
import { answeredPageNames, type ShownPage, waitingCards } from "./waitingCards.ts";

const at = (minute: number) => `2026-12-28T10:${String(minute).padStart(2, "0")}:00.000Z`;
const page = (
  name: string,
  minute: number,
  options: { ask?: boolean; urgent?: boolean; run?: string; closes?: string[]; old?: boolean } = {},
): ShownPage => ({
  attachmentId: `${name}@${minute}`,
  title: name,
  runId: options.run ?? "run-1",
  shownAt: at(minute),
  inbox: {
    pendingNote: { kind: "result" },
    card: {
      name,
      asks: options.ask === true,
      keepsQuestions: options.old !== true,
      urgent: options.urgent === true,
      closes: options.closes ?? [],
    },
  } as unknown as ParsedOuiInbox,
});
const answer = (name: string, minute: number) => ({
  text: `✓ Yes\n\n— зі сторінки ${name}`,
  sentAt: at(minute),
});
const plain = (minute: number) => ({ text: "and one more thing", sentAt: at(minute) });
const titles = (pages: ShownPage[], messages: Parameters<typeof waitingCards>[1] = []) =>
  waitingCards(pages.toReversed(), messages).map((card) => card.title);

describe("waitingCards", () => {
  const turn = [
    page("overview", 1),
    page("door", 2, { ask: true, urgent: true }),
    page("bot", 3, { ask: true }),
  ];

  it("keeps each card of one turn, and says which is a question", () => {
    expect(waitingCards(turn.toReversed(), []).map(({ title, kind }) => [title, kind])).toEqual([
      ["overview", "result"],
      ["door", "urgent"],
      ["bot", "decision"],
    ]);
  });

  it("closes only the card that was answered", () => {
    expect(titles(turn, [answer("door", 5)])).toEqual(["overview", "bot"]);
  });

  it("keeps questions through a plain message, but not results", () => {
    expect(titles(turn, [plain(5)])).toEqual(["door", "bot"]);
  });

  it("lets a result go once the reader answers a card of a later turn", () => {
    const later = page("next", 7, { ask: true, run: "run-2" });

    expect(titles([...turn, later], [answer("next", 8)])).toEqual(["door", "bot"]);
  });

  it("replaces a card shown again under its name, also after an answer to the first one", () => {
    const again = page("door", 6, { ask: true, run: "run-2" });

    expect(
      waitingCards([again, ...turn.toReversed()], [answer("door", 5)]).map(({ id }) => id),
    ).toEqual(["overview@1", "bot@3", "door@6"]);
  });

  it("closes the cards a later card names", () => {
    const later = page("done", 7, { run: "run-2", closes: ["bot", "overview"] });

    expect(titles([...turn, later])).toEqual(["door", "done"]);
  });

  it("closes a question of an older page on any message, as before", () => {
    expect(titles([page("old", 1, { ask: true, old: true })], [plain(2)])).toEqual([]);
  });
});

describe("answeredPageNames", () => {
  it("reads each signature that has its own line", () => {
    expect(answeredPageNames("✓ Так\n\n— зі сторінки reply-26")).toEqual(["reply-26"]);
    expect(answeredPageNames("✓ Так\n\n— зі сторінки a\n\n✓ Ні\n\n— зі сторінки b")).toEqual([
      "a",
      "b",
    ]);
    expect(answeredPageNames("ти писав — зі сторінки a")).toEqual([]);
  });
});
