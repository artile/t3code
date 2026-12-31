import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { highlightQuestions, waitingQuestionCards } from "./highlightQuestions.ts";

const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const at = (time: string) => DateTime.makeUnsafe(`2026-12-28T${time}:00.000Z`);
const card = (id: string, kind: "urgent" | "decision" | "alert" | "result", name?: string) => ({
  id: `${id}-html`,
  ...(name === undefined ? {} : { name }),
  kind,
  title: `${id}?`,
  createdAt: "2026-12-28T10:00:00.000Z",
});
const request = { id: "r1", kind: "user_input", createdAt: at("10:00"), blocking: true };

const shell = (overrides: object) =>
  ({
    id: "thread",
    title: "Thread",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread" },
    status: "completed",
    activeRunId: null,
    latestRunId: "run",
    latestRunCompletedAt: at("10:05"),
    latestUserAuthoredMessageAt: at("09:00"),
    latestVisibleMessage: null,
    pendingRuntimeRequest: null,
    hasActionableProposedPlan: false,
    updatedAt: at("10:05"),
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    ...overrides,
  }) as unknown as OrchestrationV2ThreadShell;

const waitingCards = [card("a", "decision", "price"), card("b", "urgent")];
const subagent = { parentThreadId: "p", relationshipToParent: "subagent", rootThreadId: "p" };

// The rule of the web: `buildCardStack` in apps/web/src/cosmos/cardStack.ts.
it.each([
  [
    "questions only",
    { waitingCards: [...waitingCards, card("c", "alert"), card("d", "result")] },
    ["a-html", "b-html"],
  ],
  [
    "a running thread too",
    { waitingCards, activeRunId: "run", status: "running" },
    ["a-html", "b-html"],
  ],
  ["not archived", { waitingCards, archivedAt: at("11:00") }, []],
  ["not deleted", { waitingCards, deletedAt: at("11:00") }, []],
  ["not settled", { waitingCards, settledOverride: "settled" }, []],
  ["not settled by itself", { waitingCards, settledAt: at("11:00") }, []],
  [
    "unsettled since",
    { waitingCards, settledAt: at("10:00"), unsettledAt: at("11:00") },
    ["a-html", "b-html"],
  ],
  ["not snoozed", { waitingCards, snoozedUntil: at("13:00") }, []],
  ["a snooze that ended", { waitingCards, snoozedUntil: at("11:00") }, ["a-html", "b-html"]],
  ["no subagent", { waitingCards, lineage: subagent, latestUserAuthoredMessageAt: null }, []],
  [
    "a subagent that the reader wrote to",
    { waitingCards, lineage: subagent },
    ["a-html", "b-html"],
  ],
  [
    "none of a thread that moved to another machine",
    {
      waitingCards,
      pendingRuntimeRequest: request,
      handoff: { state: "departed", handoffId: "h", environmentId: "e", label: "L", threadId: "t" },
    },
    [],
  ],
  [
    "one that did not get there",
    { waitingCards, handoff: { state: "failed", handoffId: "h", environmentId: "e", label: "L" } },
    ["a-html", "b-html"],
  ],
  ["a request", { pendingRuntimeRequest: request, status: "running" }, ["req:r1"]],
  [
    "a request the reader wrote after",
    { pendingRuntimeRequest: request, latestUserAuthoredMessageAt: at("11:00") },
    [],
  ],
  ["a plan", { hasActionableProposedPlan: true }, ["plan:run"]],
  ["no plan of a running thread", { hasActionableProposedPlan: true, activeRunId: "run" }, []],
  [
    "no plan after a quiet finish_turn",
    { hasActionableProposedPlan: true, latestRunQuiet: true },
    [],
  ],
  [
    "no duplicate plan when latest run already showed a user result card",
    {
      hasActionableProposedPlan: true,
      latestRunStartedAt: at("09:55"),
      waitingCards: [card("done", "result")],
    },
    [],
  ],
  [
    "the page before the request behind it",
    {
      waitingCards: [card("a", "decision")],
      pendingDecision: { id: "a-html", createdAt: "2026-12-28T10:00:00.000Z" },
      pendingRuntimeRequest: request,
    },
    ["a-html"],
  ],
])("lists %s", (_name, overrides, ids) => {
  expect(highlightQuestions(shell(overrides), NOW).map(({ id }) => id)).toEqual(ids);
});

it("never wraps a userOnly secret_request in a confirm prompt or leaks prior-run text", () => {
  const questions = highlightQuestions(
    shell({
      status: "running",
      activeRunId: "run-655",
      latestRunStartedAt: at("10:04"),
      latestVisibleMessage: {
        id: "m-654",
        role: "assistant",
        text: "Я запустив окремого воркера на SEO-фікси.",
        updatedAt: at("10:02"),
      },
      pendingRuntimeRequest: {
        id: "turn-item:secret-request:coop:booking-json",
        kind: "user_input",
        createdAt: at("10:05"),
        blocking: true,
        userOnly: true,
      },
    }),
    NOW,
  );
  expect(questions).toHaveLength(1);
  expect(questions[0]).toMatchObject({
    question: "Ввести секрет у треді",
    prompt: { trigger: "", options: [] },
  });
});

it("signs a card with its name, else its id", () => {
  expect(highlightQuestions(shell({ waitingCards }), NOW)).toMatchObject([
    { name: "price", urgent: false },
    { name: "b-html", urgent: true },
  ]);
});

it("holds a thread open for a question to the reader, also while it is snoozed", () => {
  const holds = (overrides: object) => waitingQuestionCards(shell(overrides)).map(({ id }) => id);
  expect(holds({ waitingCards: [...waitingCards, card("c", "result")] })).toEqual([
    "a-html",
    "b-html",
  ]);
  expect(holds({ waitingCards, snoozedUntil: at("13:00") })).toEqual(["a-html", "b-html"]);
  expect(holds({ waitingCards: [card("c", "alert"), card("d", "result")] })).toEqual([]);
  // Its parent answers, not the reader.
  expect(holds({ waitingCards, lineage: subagent, latestUserAuthoredMessageAt: null })).toEqual([]);
  expect(holds({})).toEqual([]);
});
