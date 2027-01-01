import { expect, it } from "vite-plus/test";
import {
  type CardPriorityKind,
  type CardTier,
  cardBucketOf,
  compareClosedAtDesc,
  sortCardsCanonical,
  sortClosedCardsDesc,
  selectNextCard,
  extractTicketId,
} from "./cardPriority.ts";

const card = (
  key: string,
  kind: CardPriorityKind,
  tier: CardTier = "internal",
  threadId = key,
) => ({
  key,
  kind,
  tier,
  threadId,
  environmentId: "one",
  createdAt: key,
});

it("orders every bucket, including overrides, then groups only siblings within a bucket", () => {
  const cards = [
    card("a", "result", "client", "shared"),
    card("b", "alert", "client", "shared"),
    card("c", "decision", "client"),
    card("d", "blocker", "client", "shared"),
    card("e", "urgent", "personal"),
    card("f", "urgent", "client"),
    card("g", "current"),
    card("h", "decision", "personal"),
    card("i", "decision"),
    { ...card("j", "alert", "personal"), tierOverride: "product" as const },
    card("k", "blocker", "client"),
    { ...card("l", "alert", "client", "shared"), environmentId: "two" },
    card("0", "result"),
  ];
  const sorted = sortCardsCanonical(cards.toReversed());
  expect(sorted.map(cardBucketOf)).toEqual([0, 0, 1, 1, 1, 1, 1, 2, 3, 4, 5, 5, 6]);
  expect(sorted.map((item) => item.key).join("")).toBe("fedbkcljiha0g");
});

it("breaks FIFO ties by key independent of input order", () => {
  const first = { ...card("z", "alert"), createdAt: 1 };
  const later = { ...card("a", "alert"), createdAt: 2 };
  const last = { ...card("b", "alert"), createdAt: 2 };
  expect(sortCardsCanonical([last, later, first])).toEqual([first, later, last]);
});

it("returns to the first unresolved card even if seen, after the last sibling in this bucket", () => {
  const top = { ...card("a", "urgent"), seen: true };
  const left = card("b", "blocker");
  const sibling = card("d", "alert", "internal", "b");
  const rest = [
    top,
    { ...sibling, key: "c", environmentId: "other" },
    card("e", "result", "internal", "b"),
  ];
  expect(selectNextCard([top, left, sibling], left)).toBe(sibling);
  expect(selectNextCard(rest, left)).toBe(top);
  expect(selectNextCard([left], left)).toBeUndefined();
});

it("reads the first whole ticket id from a title or summary", () => {
  expect(extractTicketId("XMR-1 MR-3b [CTT-42] COSM-906")).toBe("CTT-42");
  expect(extractTicketId("OTHER-1")).toBeUndefined();
});

it("sorts closed cards strictly descending by closedAt across threads and timezone offsets", () => {
  const items = [
    { key: "mr-old", threadId: "mr", closedAt: "2027-01-01T15:42:00.000Z" },
    { key: "mal-mid", threadId: "mal", closedAt: "2027-01-01T22:40:00.000Z" },
    { key: "mr-new", threadId: "mr", closedAt: "2027-01-02T00:43:00+02:00" },
    { key: "opt-recent", threadId: "opt", closedAt: "2027-01-01T22:41:00.000Z" },
    { key: "invalid", threadId: "x", closedAt: "not-a-date" },
  ];
  expect(sortClosedCardsDesc(items).map((item) => item.key)).toEqual([
    "mr-new",
    "opt-recent",
    "mal-mid",
    "mr-old",
    "invalid",
  ]);
  expect(
    compareClosedAtDesc(
      { closedAt: "2027-01-01T22:41:00.000Z" },
      { closedAt: "2027-01-02T00:41:00+02:00" },
    ),
  ).toBe(0);
});
