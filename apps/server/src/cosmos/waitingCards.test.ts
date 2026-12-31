import { describe, expect, it } from "vite-plus/test";

import type { ParsedOuiInbox } from "./OuiInboxParser.ts";
import { type ShownPage, signedPageNames, waitingCards } from "./waitingCards.ts";

const at = (minute: number) => `2026-12-29T10:${String(minute).padStart(2, "0")}:00.000Z`;
const page = (
  name: string,
  minute: number,
  options: { ask?: boolean; urgent?: boolean; closes?: string[] } = {},
): ShownPage => ({
  attachmentId: `${name}@${minute}`,
  title: name,
  shownAt: at(minute),
  inbox: {
    pendingNote: { kind: "result" },
    card: {
      name,
      asks: options.ask === true,
      keepsQuestions: true,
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
const titles = (
  pages: ShownPage[],
  messages: Parameters<typeof waitingCards>[1] = [],
  closed: string[] = [],
) => waitingCards(pages.toReversed(), messages, new Set(closed)).map((card) => card.title);

describe("waitingCards", () => {
  const turn = [
    page("overview", 1),
    page("door", 2, { ask: true, urgent: true }),
    page("bot", 3, { ask: true }),
  ];

  it("keeps each card of one turn, and says which is a question", () => {
    expect(
      waitingCards(turn.toReversed(), [], new Set()).map(({ title, kind }) => [title, kind]),
    ).toEqual([
      ["overview", "result"],
      ["door", "urgent"],
      ["bot", "decision"],
    ]);
  });

  it("closes only the card that was answered", () => {
    expect(titles(turn, [answer("door", 5)])).toEqual(["overview", "bot"]);
  });

  it("keeps every card through a plain message and an answer to a later card", () => {
    const later = page("next", 7, { ask: true });

    expect(titles([...turn, later], [plain(5), answer("next", 8)])).toEqual([
      "overview",
      "door",
      "bot",
    ]);
  });

  it("drops a closed page, but not a later one of the same name", () => {
    expect(titles(turn, [], ["overview@1"])).toEqual(["door", "bot"]);
    expect(titles([...turn, page("overview", 6)], [], ["overview@1"])).toEqual([
      "door",
      "bot",
      "overview",
    ]);
  });

  it("does not bring back results of the time when any message took them away", () => {
    const old = { ...page("old", 1), shownAt: "2026-12-28T10:00:00.000Z" };

    expect(titles([old], [plain(5)])).toEqual([]);
    expect(titles([old])).toEqual(["old"]);
  });

  it("replaces a card shown again under its name, also after an answer to the first one", () => {
    const again = page("door", 6, { ask: true });

    expect(
      waitingCards([again, ...turn.toReversed()], [answer("door", 5)], new Set()).map(
        ({ id }) => id,
      ),
    ).toEqual(["overview@1", "bot@3", "door@6"]);
  });

  it("closes the cards a later card names", () => {
    const later = page("done", 7, { closes: ["bot", "overview"] });

    expect(titles([...turn, later])).toEqual(["door", "done"]);
  });

  it("does not let a page close a message that PolicyGate holds", () => {
    const gate = page("gate--a1", 1, { ask: true });

    expect(titles([gate, page("done", 7, { closes: ["gate--a1"] })])).toEqual(["gate--a1", "done"]);
  });

  it("passes the batch fields on, and names them on no other card", () => {
    const plainCard = page("a", 1, { ask: true });
    const batched = page("b", 2, { ask: true });
    const inbox = {
      ...batched.inbox,
      card: { ...batched.inbox.card!, batchGroup: "deploys", allowScopes: ["once"] },
    };
    const [first, second] = waitingCards([{ ...batched, inbox }, plainCard], [], new Set());
    expect(Object.keys(first!)).toEqual(["id", "name", "kind", "title", "createdAt"]);
    expect(second).toMatchObject({ batchGroup: "deploys", allowScopes: ["once"] });
  });
});

describe("signedPageNames", () => {
  const message = (overrides: object) =>
    signedPageNames({
      id: "message",
      text: "✓ Yes\n\n— зі сторінки door",
      createdBy: "user",
      creationSource: "web",
      ...overrides,
    } as unknown as Parameters<typeof signedPageNames>[0]);

  it("reads the signature only of what the reader sent", () => {
    const relayed = { createdBy: "agent", creationSource: "mcp" };
    for (const own of [{}, { creationSource: "mobile" }, relayed])
      expect(message(own)).toEqual(["door"]);
    for (const other of [
      { id: "async-answer:request" },
      { ...relayed, id: "async-answer:request" },
      { creationSource: "server" },
      { creationSource: "provider" },
      { scheduledTaskId: "task" },
      { context: { version: 1, records: [], guest: { guestMessageId: "g", name: "G", text: "" } } },
      { ...relayed, senderThreadId: "thread" },
      { ...relayed, linkedSender: { environmentId: "e", threadId: "t", title: "T" } },
      { createdBy: "agent", creationSource: "server" },
    ])
      expect(message(other), JSON.stringify(other)).toEqual([]);
  });
});
