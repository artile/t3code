import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  hasDecisionOptions,
  isOutboundDecisionCard,
  isOutboundDecisionsEnabled,
  loadOutboundDecisionsEnabled,
  mapAnswerToDecisionOutcome,
  resolveDecisionCardId,
} from "./outboundDecision.ts";

describe("outbound decision flags", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("stays off without an explicit opt-in, including missing or broken Worker routes", async () => {
    expect(isOutboundDecisionsEnabled()).toBe(false);
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(isOutboundDecisionsEnabled()).toBe(false);
    for (const response of [
      new Response("", { status: 404 }),
      new Response("<html>"),
      Response.json({ outboundDecisions: "1" }),
    ]) {
      vi.stubGlobal("fetch", async () => response);
      expect(await loadOutboundDecisionsEnabled()).toBe(false);
    }
  });

  it("supports separate window, meta, storage and server opt-ins", async () => {
    vi.stubGlobal("window", { __DESK_FLAGS__: { outboundDecisions: true } });
    expect(isOutboundDecisionsEnabled()).toBe(true);
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {
      querySelector: (selector: string) =>
        selector === 'meta[name="desk-outbound-decisions"]'
          ? { getAttribute: (name: string) => (name === "content" ? "1" : null) }
          : null,
    });
    expect(isOutboundDecisionsEnabled()).toBe(true);
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === "desk:flag:outboundDecisions" ? "1" : null),
    });
    expect(isOutboundDecisionsEnabled()).toBe(true);
    vi.stubGlobal("localStorage", undefined);
    vi.stubGlobal("fetch", async (path: string) =>
      Response.json({ outboundDecisions: path === "/api/features" }),
    );
    expect(await loadOutboundDecisionsEnabled()).toBe(true);
  });
});

describe("outbound decision payload", () => {
  const card = { name: "gate--outbound~7", cardId: "hub-123" };
  const requestId = "request-42";
  it("resolves a page name or hub id, never a partial match or a regular card", () => {
    expect(resolveDecisionCardId(card)).toBe("outbound~7");
    expect(resolveDecisionCardId({ cardId: "gate--outbound-failure~9" })).toBe(
      "outbound-failure~9",
    );
    expect(isOutboundDecisionCard({ name: "outbound-failure~9" })).toBe(true);
    expect(isOutboundDecisionCard({ name: "other", cardId: "outbound~9" })).toBe(true);
    for (const other of [
      {},
      { name: "pre-outbound~7" },
      { cardId: "gate--review" },
      { name: "outbound~" },
    ]) {
      expect(isOutboundDecisionCard(other)).toBe(false);
      expect(mapAnswerToDecisionOutcome(other, "Approve")).toBeUndefined();
    }
  });

  it("maps explicit buttons to the decision contract and preserves the request id", () => {
    expect(mapAnswerToDecisionOutcome(card, "Схвалити", undefined, requestId)).toEqual({
      decisionCardId: "outbound~7",
      outcome: "approve",
      requestId,
    });
    expect(mapAnswerToDecisionOutcome(card, "Reject")).toEqual({
      decisionCardId: "outbound~7",
      outcome: "reject",
      requestId: expect.any(String),
    });
  });

  it("keeps the option id and refuses ambiguous or unrelated answers", () => {
    const pick = (...options: string[]) => ({ answer: { options, text: "" } });
    expect(mapAnswerToDecisionOutcome(card, "✓ Відхилити", pick("decline"), requestId)).toEqual({
      decisionCardId: "outbound~7",
      outcome: "reject",
      optionId: "decline",
      requestId,
    });
    expect(mapAnswerToDecisionOutcome(card, "✓ Approve", pick("option-7"), requestId)).toEqual({
      decisionCardId: "outbound~7",
      outcome: "approve",
      optionId: "option-7",
      requestId,
    });
    expect(mapAnswerToDecisionOutcome(card, "do not approve")).toBeUndefined();
    expect(mapAnswerToDecisionOutcome(card, "Reject", pick("approve"))).toBeUndefined();
    expect(mapAnswerToDecisionOutcome(card, "", pick("approve", "reject"))).toBeUndefined();
    expect(mapAnswerToDecisionOutcome(card, "", pick("other"))).toBeUndefined();
  });

  it("uses plain choices only when both outcomes are available", () => {
    const options = [
      { id: "a", label: "Схвалити" },
      { id: "b", label: "Відхилити" },
    ];
    const question = {
      id: "answer",
      text: "Дозволити?",
      multiple: false,
      freeText: false,
      options,
    };
    const plain = { body: "", questions: [question] };
    expect(hasDecisionOptions({ plain })).toBe(true);
    expect(
      hasDecisionOptions({ plain: { body: "", questions: [{ ...question, options: [] }] } }),
    ).toBe(false);
    const picks = { answer: { options: ["b"], text: "" } };
    expect(mapAnswerToDecisionOutcome({ ...card, plain }, "", picks, requestId)).toEqual({
      decisionCardId: "outbound~7",
      outcome: "reject",
      optionId: "b",
      requestId,
    });
  });
});
