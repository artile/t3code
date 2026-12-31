import { describe, expect, it } from "vite-plus/test";

import {
  batchApprovalKeyOf,
  buildApprovalBatches,
  DESK_APPROVAL_SCOPES,
  formatBatchDecisionAnswer,
} from "./batchApprovals.ts";
import type { DeskCard } from "./types.ts";

const card = (key: string, rest: Partial<DeskCard> = {}): DeskCard => ({
  key,
  environmentId: "mac",
  environmentLabel: "macmax",
  threadId: `thread-${key}`,
  threadTitle: `Thread ${key}`,
  label: "coop MR",
  kind: "decision",
  title: `Card ${key}`,
  createdAt: "2026-12-31T10:00:00.000Z",
  pageId: `${key}-html`,
  plain: null,
  ...rest,
});
const on = { enabled: true };
const keysOf = (cards: readonly DeskCard[]) => cards.map(({ key }) => key);

describe("approval batches", () => {
  it("changes nothing while the flag is off", () => {
    const cards = [
      card("a", { name: "outbound~mr~1" }),
      card("b", { name: "outbound~mr~2" }),
      card("c", { batchGroup: "deploys" }),
      card("d", { batchGroup: "deploys" }),
    ];
    const result = buildApprovalBatches(cards, { enabled: false });
    expect(result.batches).toEqual([]);
    expect(result.ungrouped).toBe(cards);
  });

  it("groups two or more approvals of one kind and leaves every other card alone, in order", () => {
    const { batches, ungrouped } = buildApprovalBatches(
      [
        card("ask-1", { name: "price" }),
        card("mr-1", { name: "outbound~mr~1" }),
        card("d-1", { name: "x", batchGroup: "deploys" }),
        card("ask-2", { name: "price-2" }),
        card("vhr-1", { name: "outbound~vhr~1" }),
        card("mr-2", { name: "outbound~mr~2", kind: "blocker" }),
        card("g-1", { name: "gate--mail~1" }),
        card("d-2", { name: "y", batchGroup: "deploys" }),
        card("g-2", { name: "gate--mail~2" }),
      ],
      on,
    );
    expect(batches.map((batch) => [batch.batchKey, keysOf(batch.cards)])).toEqual([
      ["outbound:mac:mr", ["mr-1", "mr-2"]],
      ["explicit:mac:deploys", ["d-1", "d-2"]],
      ["gate:mac:mail", ["g-1", "g-2"]],
    ]);
    expect(keysOf(ungrouped)).toEqual(["ask-1", "ask-2", "vhr-1"]);
  });

  it("separates PolicyGate outbound coops, environments, and rejects outbound-failure cards", () => {
    const { batches, ungrouped } = buildApprovalBatches(
      [
        card("mr-1", { name: "gate--outbound~mr~1" }),
        card("vhr-1", { name: "gate--outbound~vhr~2" }),
        card("mr-2", { name: "gate--outbound~mr~3" }),
        card("mr-other-env", { name: "gate--outbound~mr~4", environmentId: "cosmobox" }),
        card("fail-1", { name: "gate--outbound-failure~mr~5" }),
        card("fail-2", { name: "gate--outbound-failure~mr~6" }),
      ],
      on,
    );
    expect(batches.map((batch) => [batch.batchKey, keysOf(batch.cards)])).toEqual([
      ["outbound:mac:mr", ["mr-1", "mr-2"]],
    ]);
    expect(keysOf(ungrouped)).toEqual(["vhr-1", "mr-other-env", "fail-1", "fail-2"]);
  });

  it.each<[string, Partial<DeskCard>]>([
    ["a single ask", { name: "reply-5" }],
    ["a card without a name", {}],
    ["a gate that names no kind", { name: "gate--a1b2c3" }],
    ["a report of a failed send", { name: "outbound-failure~mr~1" }],
    ["a PolicyGate failed send", { name: "gate--outbound-failure~mr~1" }],
    ["a result", { name: "outbound~mr~1", kind: "result" }],
    ["a fire", { batchGroup: "deploys", kind: "urgent" }],
    ["an empty group", { batchGroup: "  " }],
    // The yes for a link needs the key that only its own page sends.
    ["a link approval", { name: "link-approval--1", batchGroup: "links" }],
  ])("never groups %s", (_, rest) => {
    expect(batchApprovalKeyOf(card("a", rest))).toBeNull();
  });

  it("keeps the cards he did not tick open: they stay a batch, and the last one is single", () => {
    const cards = ["1", "2", "3"].map((id) => card(id, { name: `outbound~mr~${id}` }));
    const without = (answered: readonly string[]) =>
      buildApprovalBatches(
        cards.filter(({ key }) => !answered.includes(key)),
        on,
      );
    expect(keysOf(without(["2"]).batches[0]!.cards)).toEqual(["1", "3"]);
    expect(without(["1", "2"])).toEqual({ batches: [], ungrouped: [cards[2]] });
  });

  it("offers only the scopes that every card of the batch allows", () => {
    const scopesOf = (...allow: ReadonlyArray<readonly string[] | undefined>) =>
      buildApprovalBatches(
        allow.map((allowScopes, at) => card(`${at}`, { batchGroup: "g", allowScopes })),
        on,
      ).batches[0]!.availableScopes;
    expect(scopesOf(undefined, undefined)).toEqual(DESK_APPROVAL_SCOPES);
    expect(scopesOf(["always", "task", "once"], ["task", "project"])).toEqual(["once", "task"]);
    expect(scopesOf(undefined, [])).toEqual(["once"]);
    expect(scopesOf(["forever"], undefined)).toEqual(["once"]);
  });

  it("gives PolicyGate the bare yes it needs even if metadata lists wider scopes", () => {
    const [batch] = buildApprovalBatches(
      [
        card("1", { name: "gate--mail~1", allowScopes: ["always", "project"] }),
        card("2", { name: "gate--mail~2", allowScopes: ["always"] }),
      ],
      on,
    ).batches;
    expect(batch).toMatchObject({ availableScopes: ["once"], approveTakesNote: false });
    expect(formatBatchDecisionAnswer("approve", "once")).toBe("✓ Так");
  });

  it("writes the scope of a wider yes, and never one on a no", () => {
    expect(formatBatchDecisionAnswer("approve", "task")).toBe(
      "✓ Так\nДозвіл: Для цієї задачі (task)",
    );
    expect(formatBatchDecisionAnswer("approve", "project", "  до п'ятниці ")).toBe(
      "✓ Так\nДозвіл: Для цього проєкту (project)\nКоментар: до п'ятниці",
    );
    expect(formatBatchDecisionAnswer("approve", "always", " ")).toBe(
      "✓ Так\nДозвіл: Постійний мандат (always)",
    );
    expect(formatBatchDecisionAnswer("reject", "always", "ще рано")).toBe(
      "✓ Ні\nКоментар: ще рано",
    );
  });
});
