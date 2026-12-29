import { describe, expect, it } from "vite-plus/test";
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";

import {
  answeredHtmlRenderIds,
  extractCardAnswerBody,
  htmlRenderAnswersRecord,
  isHtmlRenderCardClosed,
  pairHtmlRenderCardAnswers,
  summarizeCardAnswerPreview,
  threadClosedCardIds,
} from "./htmlRenderCards.ts";
import type { ThreadStructure, ThreadStructureVisibleTurnItem } from "./state/shell.ts";

const NOW = DateTime.makeUnsafe("2026-12-29T12:00:00.000Z");
const THREAD = ThreadId.make("thread-1");

function cardRow(
  ordinal: number,
  attachmentId: string,
  title: string,
  card?: { readonly name: string; readonly asks?: "decision" | "urgent" },
): ThreadStructureVisibleTurnItem {
  return {
    sourceThreadId: THREAD,
    sourceItemId: TurnItemId.make(`item-${ordinal}`),
    visibility: "primary",
    item: {
      id: TurnItemId.make(`item-${ordinal}`),
      threadId: THREAD,
      runId: RunId.make("run-1"),
      ordinal,
      type: "dynamic_tool",
      toolName: "html_render",
      status: "completed",
      input: {},
      output: {
        htmlRender: {
          attachmentId,
          title,
          height: 420,
          ...(card === undefined ? {} : { card }),
        },
      },
      createdAt: NOW,
      updatedAt: NOW,
    },
  } as unknown as ThreadStructureVisibleTurnItem;
}

function userMessageRow(
  ordinal: number,
  text: string,
  options?: {
    readonly createdBy?: "user" | "agent" | "system";
    readonly senderThreadId?: ThreadId;
    readonly messageId?: string;
  },
): ThreadStructureVisibleTurnItem {
  return {
    sourceThreadId: THREAD,
    sourceItemId: TurnItemId.make(`item-${ordinal}`),
    visibility: "primary",
    item: {
      id: TurnItemId.make(`item-${ordinal}`),
      threadId: THREAD,
      runId: null,
      ordinal,
      type: "user_message",
      messageId: MessageId.make(options?.messageId ?? `msg-${ordinal}`),
      text,
      createdBy: options?.createdBy ?? "user",
      ...(options?.senderThreadId === undefined ? {} : { senderThreadId: options.senderThreadId }),
      createdAt: NOW,
      updatedAt: NOW,
    },
  } as unknown as ThreadStructureVisibleTurnItem;
}

describe("answeredHtmlRenderIds", () => {
  it("matches signed answers to their specific named card without stamping sibling cards", () => {
    const rows = [
      cardRow(1, "overview-html", "Overview", { name: "reply-1" }),
      cardRow(2, "q-auth-html", "Auth?", { name: "q-auth", asks: "decision" }),
      cardRow(3, "q-db-html", "DB?", { name: "q-db", asks: "decision" }),
      userMessageRow(4, "✓ OAuth\n\n— зі сторінки q-auth"),
    ];
    expect([...answeredHtmlRenderIds(rows)]).toEqual(["q-auth-html"]);
  });

  it("tracks replaced versions of the same card name independently", () => {
    const answeredOldNewPending = [
      cardRow(1, "v1-html", "Old question", { name: "q-mode", asks: "decision" }),
      userMessageRow(2, "✓ Option A\n\n— зі сторінки q-mode"),
      cardRow(3, "v2-html", "New question", { name: "q-mode", asks: "decision" }),
    ];
    expect([...answeredHtmlRenderIds(answeredOldNewPending)]).toEqual(["v1-html"]);

    const replacedThenAnsweredNew = [
      cardRow(1, "v1-html", "Old question", { name: "q-mode", asks: "decision" }),
      cardRow(2, "v2-html", "New question", { name: "q-mode", asks: "decision" }),
      userMessageRow(3, "✓ Option B\n\n— зі сторінки q-mode"),
    ];
    expect([...answeredHtmlRenderIds(replacedThenAnsweredNew)]).toEqual(["v2-html"]);

    const revisedEarlier = [
      cardRow(1, "v1-html", "Old question", { name: "q-mode", asks: "decision" }),
      cardRow(2, "v2-html", "New question", { name: "q-mode", asks: "decision" }),
      userMessageRow(3, "✓ Option A\n\n— зі сторінки q-mode (попередня версія: «Old question»)"),
    ];
    expect([...answeredHtmlRenderIds(revisedEarlier)]).toEqual(["v1-html"]);

    const sameTitleEarlier = [
      cardRow(1, "v1-html", "Same title", { name: "q-same", asks: "decision" }),
      cardRow(2, "v2-html", "Same title", { name: "q-same", asks: "decision" }),
      userMessageRow(3, "✓ Option A\n\n— зі сторінки q-same (попередня версія: «Same title»)"),
    ];
    expect([...answeredHtmlRenderIds(sameTitleEarlier)]).toEqual(["v1-html"]);

    const missingEarlier = [
      cardRow(1, "v2-html", "Title B", { name: "q-miss", asks: "decision" }),
      cardRow(2, "v3-html", "Title C", { name: "q-miss", asks: "decision" }),
      userMessageRow(3, "✓ Option A\n\n— зі сторінки q-miss (попередня версія: «Title A»)"),
    ];
    expect([...answeredHtmlRenderIds(missingEarlier)]).toEqual([]);
  });

  it("supports legacy unnamed OUI cards while leaving plain HTML visuals unstamped", () => {
    const legacyRows = [
      cardRow(1, "legacy-1-html", "Legacy card"),
      userMessageRow(2, "✓ Yes\n\n— зі сторінки reply-4"),
      cardRow(3, "legacy-2-html", "Unnamed card"),
      userMessageRow(4, "✓ Done\n\n— зі сторінки page"),
      cardRow(5, "chart-html", "Revenue chart"),
      userMessageRow(6, "Looks good, ship it"),
    ];
    expect([...answeredHtmlRenderIds(legacyRows)]).toEqual(["legacy-1-html", "legacy-2-html"]);
  });

  it("accepts relayed page answers and ignores agent or async-answer messages", () => {
    const rows = [
      cardRow(1, "relayed-html", "Relayed", { name: "q-relay", asks: "decision" }),
      userMessageRow(2, "✓ Approved\n\n— зі сторінки q-relay", { createdBy: "system" }),
      cardRow(3, "agent-html", "Quoted by agent", { name: "q-agent", asks: "decision" }),
      userMessageRow(4, "✓ Quoted\n\n— зі сторінки q-agent", {
        createdBy: "agent",
        senderThreadId: ThreadId.make("peer-thread"),
      }),
      cardRow(5, "async-html", "Async", { name: "q-async", asks: "decision" }),
      userMessageRow(6, "✓ Auto\n\n— зі сторінки q-async", {
        messageId: "async-answer:123",
      }),
    ];
    expect([...answeredHtmlRenderIds(rows)]).toEqual(["relayed-html"]);
  });
});

describe("threadClosedCardIds", () => {
  it("returns server closedCards or a stable empty array when absent", () => {
    expect(threadClosedCardIds(null)).toEqual([]);
    const withoutClosed = { thread: {} } as unknown as ThreadStructure;
    expect(threadClosedCardIds(withoutClosed)).toBe(threadClosedCardIds(null));
    const withClosed = {
      thread: { closedCards: ["done-1-html", "done-2-html"] },
    } as unknown as ThreadStructure;
    expect(threadClosedCardIds(withClosed)).toEqual(["done-1-html", "done-2-html"]);
  });
});

describe("isHtmlRenderCardClosed", () => {
  it("collapses cards answered in history, closed on server, or marked done/closed locally", () => {
    expect(isHtmlRenderCardClosed({ answeredInHistory: false, closedOnServer: false })).toBe(false);
    expect(isHtmlRenderCardClosed({ answeredInHistory: true, closedOnServer: false })).toBe(true);
    expect(isHtmlRenderCardClosed({ answeredInHistory: false, closedOnServer: true })).toBe(true);
    expect(
      isHtmlRenderCardClosed({
        answeredInHistory: false,
        closedOnServer: false,
        answeredOptimistically: true,
      }),
    ).toBe(true);
    expect(
      isHtmlRenderCardClosed({
        answeredInHistory: false,
        closedOnServer: false,
        doneOptimistically: true,
      }),
    ).toBe(true);
    expect(
      isHtmlRenderCardClosed({
        answeredInHistory: false,
        closedOnServer: false,
        closedLocally: true,
        activeInStack: false,
      }),
    ).toBe(true);
  });

  it("keeps cards expanded when reopened, when an answer failed, or when reopened remotely into the active stack", () => {
    expect(
      isHtmlRenderCardClosed({
        answeredInHistory: true,
        closedOnServer: true,
        doneOptimistically: true,
        closedLocally: true,
        reopened: true,
      }),
    ).toBe(false);
    expect(
      isHtmlRenderCardClosed({
        answeredInHistory: true,
        closedOnServer: true,
        answeredOptimistically: true,
        closedLocally: true,
        failedAnswer: true,
      }),
    ).toBe(false);
    expect(
      isHtmlRenderCardClosed({
        answeredInHistory: false,
        closedOnServer: false,
        closedLocally: true,
        activeInStack: true,
      }),
    ).toBe(false);
  });
});

describe("pairHtmlRenderCardAnswers", () => {
  it("extracts clean answer text and unwraps revised-decision boilerplate", () => {
    expect(extractCardAnswerBody("✓ Злити в omp-nightly\n\n— зі сторінки merge-card")).toEqual({
      body: "✓ Злити в omp-nightly",
      explicitRevision: false,
    });
    const revised = [
      "Зміна рішення щодо закритої картки «Мердж» (merge-card). Це повідомлення замінює попереднє рішення.",
      "Нове рішення:\n✓ Лишити у гілці",
      "Попереднє рішення:\n✓ Злити в omp-nightly",
      "Перевір, що вже виконано.",
      "— зі сторінки merge-card",
    ].join("\n\n");
    expect(extractCardAnswerBody(revised)).toEqual({
      body: "✓ Лишити у гілці",
      explicitRevision: true,
    });
    expect(summarizeCardAnswerPreview("✓ Варіант А\nКоментар: ок", false)).toBe(
      "✓ Варіант А · Коментар: ок",
    );
    expect(summarizeCardAnswerPreview("✓ Варіант Б", true)).toBe("Оновлено: ✓ Варіант Б");
  });

  it("absorbs direct text-only card replies and back-to-back multi-card replies", () => {
    const paired = pairHtmlRenderCardAnswers([
      {
        kind: "card",
        id: "c1",
        attachmentId: "att-1",
        title: "Card 1",
        cardName: "q-1",
        runId: "run-1",
      },
      {
        kind: "card",
        id: "c2",
        attachmentId: "att-2",
        title: "Card 2",
        cardName: "q-2",
        runId: "run-1",
      },
      {
        kind: "user-message",
        id: "m1",
        messageId: "msg-1",
        text: "✓ Так\n\n— зі сторінки q-1",
        createdAt: "2026-12-29T12:01:00.000Z",
        createdBy: "user",
        absorbable: true,
      },
      {
        kind: "user-message",
        id: "m2",
        messageId: "msg-2",
        text: "✓ Ні\n\n— зі сторінки q-2",
        createdAt: "2026-12-29T12:02:00.000Z",
        createdBy: "user",
        absorbable: true,
      },
    ]);
    expect([...paired.absorbedMessageIds]).toEqual(["m1", "m2"]);
    expect(paired.answersByAttachmentId.get("att-1")).toEqual({
      preview: "✓ Так",
      entries: [{ text: "✓ Так", createdAt: "2026-12-29T12:01:00.000Z" }],
    });
    expect(paired.answersByAttachmentId.get("att-2")).toEqual({
      preview: "✓ Ні",
      entries: [{ text: "✓ Ні", createdAt: "2026-12-29T12:02:00.000Z" }],
    });
  });

  it("keeps standalone bubbles for attachments, delayed replies after another turn, revisions, and multi-card messages while still attaching answers to cards", () => {
    const paired = pairHtmlRenderCardAnswers([
      {
        kind: "card",
        id: "c1",
        attachmentId: "att-1",
        title: "Card 1",
        cardName: "q-1",
        runId: "run-1",
      },
      {
        kind: "card",
        id: "c2",
        attachmentId: "att-2",
        title: "Card 2",
        cardName: "q-2",
        runId: "run-1",
      },
      {
        kind: "user-message",
        id: "m-photo",
        messageId: "msg-photo",
        text: "✓ З фото\n\n— зі сторінки q-1",
        createdAt: "2026-12-29T12:01:00.000Z",
        createdBy: "user",
        absorbable: false,
      },
      { kind: "barrier", runId: "run-2" },
      {
        kind: "user-message",
        id: "m-delayed",
        messageId: "msg-delayed",
        text: "✓ Пізня відповідь\n\n— зі сторінки q-2",
        createdAt: "2026-12-29T12:05:00.000Z",
        createdBy: "user",
        absorbable: true,
      },
      {
        kind: "user-message",
        id: "m-revision",
        messageId: "msg-rev",
        text: "Зміна рішення щодо закритої картки «Card 1» (q-1).\n\nНове рішення:\n✓ Передумав\n\nПопереднє рішення:\n✓ З фото\n\n— зі сторінки q-1",
        createdAt: "2026-12-29T12:06:00.000Z",
        createdBy: "user",
        absorbable: true,
      },
    ]);
    expect([...paired.absorbedMessageIds]).toEqual([]);
    expect(paired.answersByAttachmentId.get("att-2")?.preview).toBe("✓ Пізня відповідь");
    expect(paired.answersByAttachmentId.get("att-1")).toEqual({
      preview: "Оновлено: ✓ Передумав",
      entries: [
        { text: "✓ З фото", createdAt: "2026-12-29T12:01:00.000Z" },
        { text: "✓ Передумав", createdAt: "2026-12-29T12:06:00.000Z", revised: true },
      ],
    });
  });

  it("does not bind unknown card names to unnamed visuals, binds same-title earlier versions to v1, and never leaks multi-signature replies across iframes", () => {
    const paired = pairHtmlRenderCardAnswers([
      {
        kind: "card",
        id: "chart",
        attachmentId: "chart-html",
        title: "Revenue chart",
        runId: "r0",
      },
      {
        kind: "user-message",
        id: "m-unknown",
        messageId: "msg-unknown",
        text: "✓ Unknown\n\n— зі сторінки missing-card",
        createdAt: "2026-12-29T12:00:30.000Z",
        createdBy: "user",
        absorbable: true,
      },
      {
        kind: "card",
        id: "v1",
        attachmentId: "v1-html",
        title: "Same title",
        cardName: "q-same",
        runId: "r1",
      },
      {
        kind: "card",
        id: "v2",
        attachmentId: "v2-html",
        title: "Same title",
        cardName: "q-same",
        runId: "r1",
      },
      {
        kind: "user-message",
        id: "m-earlier",
        messageId: "msg-earlier",
        text: "✓ Old choice\n\n— зі сторінки q-same (попередня версія: «Same title»)",
        createdAt: "2026-12-29T12:01:00.000Z",
        createdBy: "user",
        absorbable: true,
      },
      {
        kind: "card",
        id: "c-a",
        attachmentId: "a-html",
        title: "Card A",
        cardName: "card-a",
        runId: "r2",
      },
      {
        kind: "card",
        id: "c-b",
        attachmentId: "b-html",
        title: "Card B",
        cardName: "card-b",
        runId: "r2",
      },
      {
        kind: "user-message",
        id: "m-both",
        messageId: "msg-both",
        text: "Secret A and B\n\n— зі сторінки card-a\n— зі сторінки card-b",
        createdAt: "2026-12-29T12:02:00.000Z",
        createdBy: "user",
        absorbable: true,
      },
    ]);
    expect(paired.answersByAttachmentId.has("chart-html")).toBe(false);
    expect(paired.absorbedMessageIds.has("m-unknown")).toBe(false);
    expect(paired.answersByAttachmentId.get("v1-html")?.preview).toBe("✓ Old choice");
    expect(paired.answersByAttachmentId.has("v2-html")).toBe(false);
    expect(paired.answersByAttachmentId.has("a-html")).toBe(false);
    expect(paired.answersByAttachmentId.has("b-html")).toBe(false);
    expect(paired.absorbedMessageIds.has("m-both")).toBe(false);

    // Missing earlier version title must not fall back to an unrelated older version (v2).
    const missingEarlierPaired = pairHtmlRenderCardAnswers([
      {
        kind: "card",
        id: "v2",
        attachmentId: "v2-html",
        title: "Title B",
        cardName: "q-miss",
        runId: "r1",
      },
      {
        kind: "card",
        id: "v3",
        attachmentId: "v3-html",
        title: "Title C",
        cardName: "q-miss",
        runId: "r1",
      },
      {
        kind: "user-message",
        id: "m-miss",
        messageId: "msg-miss",
        text: "✓ Missing v1\n\n— зі сторінки q-miss (попередня версія: «Title A»)",
        createdAt: "2026-12-29T12:03:00.000Z",
        createdBy: "user",
        absorbable: true,
      },
    ]);
    expect(missingEarlierPaired.answersByAttachmentId.size).toBe(0);
    expect(missingEarlierPaired.absorbedMessageIds.size).toBe(0);
  });

  it("respects unmergeableAttachmentIds so reopened or failed cards keep standalone user bubbles", () => {
    const paired = pairHtmlRenderCardAnswers(
      [
        {
          kind: "card",
          id: "c1",
          attachmentId: "att-1",
          title: "Card 1",
          cardName: "q-1",
          runId: "run-1",
        },
        {
          kind: "user-message",
          id: "m1",
          messageId: "msg-1",
          text: "✓ Так\n\n— зі сторінки q-1",
          createdAt: "2026-12-29T12:01:00.000Z",
          createdBy: "user",
          absorbable: true,
        },
      ],
      { unmergeableAttachmentIds: new Set(["att-1"]) },
    );
    expect([...paired.absorbedMessageIds]).toEqual([]);
    expect(paired.absorbedMessageIdsByAttachmentId.size).toBe(0);
    expect(paired.answersByAttachmentId.get("att-1")?.preview).toBe("✓ Так");
  });

  it("exposes plain-record answers from visible turn items via htmlRenderAnswersRecord", () => {
    const rows = [
      cardRow(1, "q-auth-html", "Auth?", { name: "q-auth", asks: "decision" }),
      userMessageRow(2, "✓ OAuth\n\n— зі сторінки q-auth"),
    ];
    expect(htmlRenderAnswersRecord(rows)).toEqual({
      "q-auth-html": {
        preview: "✓ OAuth",
        entries: [{ text: "✓ OAuth", createdAt: "2026-12-29T12:00:00.000Z" }],
      },
    });
  });
});
