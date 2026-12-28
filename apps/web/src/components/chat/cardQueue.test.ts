import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { cardsFrom, shellCardId } from "./cardQueue";

const ref = (id: string) => scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(id));
const key = (id: string) => scopedThreadKey(ref(id));
const threads = [
  { ref: ref("a"), hasCard: true },
  { ref: ref("b"), hasCard: false },
  { ref: ref("c"), hasCard: true },
  { ref: ref("d"), hasCard: true },
];
const ids = (threadKey: string | null, step: -1 | 1) =>
  cardsFrom(threads, threadKey, step).map((entry) => entry.threadId);

describe("cardsFrom", () => {
  it.each([
    ["after a card, past threads without one", key("a"), 1, ["c", "d"]],
    ["round the end of the list", key("c"), 1, ["d", "a"]],
    ["before a card", key("c"), -1, ["a", "d"]],
    ["after a thread without a card", key("b"), 1, ["c", "d", "a"]],
    ["from the top for a thread outside the list", key("x"), 1, ["a", "c", "d"]],
  ] as const)("goes %s", (_name, from, step, expected) => {
    expect(ids(from, step)).toEqual(expected);
  });

  it("finds none when this is the only card", () => {
    expect(cardsFrom([{ ref: ref("a"), hasCard: true }], key("a"), 1)).toEqual([]);
  });
});

describe("shellCardId", () => {
  const shell = (source: object) => ({ source }) as unknown as EnvironmentThreadShell;

  it("reads the page of a result or a question, not a plan or an approval", () => {
    expect(shellCardId(shell({ pendingNote: { id: "t-1-html" } }))).toBe("t-1-html");
    expect(shellCardId(shell({ pendingDecision: { id: "t-2-html" } }))).toBe("t-2-html");
    expect(shellCardId(shell({ pendingDecision: { id: "plan:run" } }))).toBeNull();
    expect(shellCardId(shell({}))).toBeNull();
  });
});
