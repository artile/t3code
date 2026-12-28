import { RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../session-logic";
import type { MessagesTimelineRow } from "../components/chat/MessagesTimeline.logic";
import { foldQuietTurns, quietGroupLabel, withQuietGroups } from "./quietTurns";

const at = (second: number) => `2026-12-29T01:00:${String(second).padStart(2, "0")}.000Z`;
let clock = 0;
const message = (id: string, run: string, role: string, fields: object = {}) =>
  ({
    id,
    kind: "message",
    createdAt: at((clock += 1)),
    message: { id, role, runId: run, text: "Noted.", streaming: false, ...fields },
  }) as unknown as TimelineEntry;
const turn = (run: string, prompt: object, answer: object = {}, extra: TimelineEntry[] = []) => [
  message(`${run}:ask`, run, "user", prompt),
  ...extra,
  message(`${run}:say`, run, "assistant", answer),
];
const report = { createdBy: "agent", senderThreadId: "coop" };
const typed = { createdBy: "user" };
const card = { id: "card", kind: "html-render", runId: "r", createdAt: at(1) } as never;
const fold = (entries: TimelineEntry[], over: object = {}) =>
  foldQuietTurns(entries, {
    openWork: { items: [], workers: [":coop"] },
    openRunId: null,
    expandedRunIds: new Set(),
    citedMessageId: null,
    ...over,
  });
const ids = (entries: ReadonlyArray<TimelineEntry>) => entries.map((entry) => entry.id);

describe("foldQuietTurns", () => {
  it("folds the turns that reports started, and leaves the reader's own", () => {
    const entries = [
      ...turn("a", typed),
      ...turn("b", report),
      ...turn("c", report),
      ...turn("d", typed),
      ...turn("e", report),
    ];
    const { entries: shown, groups } = fold(entries);

    expect(ids(shown)).toEqual(["a:ask", "a:say", "d:ask", "d:say"]);
    expect(groups.map(({ count }) => count)).toEqual([2, 1]);
    const rows = withQuietGroups(shown as unknown as MessagesTimelineRow[], groups);
    expect(rows.map(({ id }) => id)).toEqual([
      "a:ask",
      "a:say",
      "turn-fold:quiet:b",
      "d:ask",
      "d:say",
      "turn-fold:quiet:e",
    ]);
    expect(
      ids(fold(entries, { expandedRunIds: new Set([RunId.make("quiet:b")]) }).entries),
    ).toEqual(["a:ask", "a:say", "b:ask", "b:say", "c:ask", "c:say", "d:ask", "d:say"]);
  });

  it.each([
    ["asks something", turn("r", report, { text: "Merge it?" })],
    ["shows a card", turn("r", report, {}, [card])],
    ["has a message of the reader", turn("r", report, {}, [message("steer", "r", "user", typed)])],
    ["came from the thread that gave the work", turn("r", { ...report, senderThreadId: "boss" })],
    ["still writes", turn("r", report, { streaming: true })],
    ["said nothing yet", turn("r", report).slice(0, 1)],
  ])("keeps a turn that %s", (_name, entries) => {
    expect(fold(entries).groups).toEqual([]);
  });

  it("keeps the turn that is not over", () => {
    expect(fold(turn("r", report), { openRunId: RunId.make("r") }).groups).toEqual([]);
  });
});

it("counts background turns in Ukrainian", () => {
  expect([1, 3, 12, 21].map(quietGroupLabel)).toEqual([
    "1 фоновий хід",
    "3 фонові ходи",
    "12 фонових ходів",
    "21 фоновий хід",
  ]);
});
