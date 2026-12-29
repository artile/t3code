import { describe, expect, it } from "vite-plus/test";
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";

import {
  answeredHtmlRenderIds,
  isHtmlRenderCardClosed,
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
