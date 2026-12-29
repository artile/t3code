import {
  ANSWER_SIGNATURE,
  answeredPageNames,
  QUESTION_ANSWER_MESSAGE,
  type NamedPage,
} from "@t3tools/shared/cardSignature";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";

import type { ThreadStructure, ThreadStructureVisibleTurnItem } from "./state/shell.ts";

const EMPTY_CLOSED_CARD_IDS: ReadonlyArray<string> = Object.freeze([]);

/** Attachment IDs explicitly closed on the thread (`thread.visit` `closeCards`). */
export function threadClosedCardIds(structure: ThreadStructure | null): ReadonlyArray<string> {
  return structure?.thread.closedCards ?? EMPTY_CLOSED_CARD_IDS;
}

/**
 * Whether an `html_render` card should show in its collapsed answered/closed state in chat.
 * Explicit reopen or a failed answer keeps it expanded; a live stack item overrides a stale local
 * close record (for example when another device reopened the card).
 */
export function isHtmlRenderCardClosed(input: {
  readonly answeredInHistory: boolean;
  readonly closedOnServer: boolean;
  readonly answeredOptimistically?: boolean;
  readonly doneOptimistically?: boolean;
  readonly closedLocally?: boolean;
  readonly activeInStack?: boolean;
  readonly failedAnswer?: boolean;
  readonly reopened?: boolean;
}): boolean {
  if (input.failedAnswer || input.reopened) return false;
  if (
    input.answeredInHistory ||
    input.closedOnServer ||
    input.answeredOptimistically ||
    input.doneOptimistically
  ) {
    return true;
  }
  return Boolean(input.closedLocally && !input.activeInStack);
}

/** The pages of a thread's timeline with the names of their cards. */
export const shownCards = (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>): NamedPage[] =>
  rows.flatMap(({ item }) => {
    const page = item.type === "dynamic_tool" ? htmlRenderFromToolItem(item) : undefined;
    return page === undefined
      ? []
      : [
          {
            id: page.attachmentId,
            name: page.card?.name,
            ...(item.runId === null ? { serverDrawn: true } : {}),
          },
        ];
  });

const EARLIER_VERSION_SIGNATURE = /^(.+?)\s+\(попередня версія: «(.+)»\)$/;
const UNNAMED_PAGE_SIGNATURE = new RegExp(`^\\s*${ANSWER_SIGNATURE}page\\s*$`, "im");

/**
 * Attachment IDs of `html_render` cards in a thread's timeline that already have a matching reader
 * answer after them. Plain HTML visuals without a signed card reply stay unanswered.
 */
export function answeredHtmlRenderIds(
  rows: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): ReadonlySet<string> {
  const answered = new Set<string>();
  const cardsByName = new Map<string, Array<{ readonly id: string; readonly title: string }>>();
  let latestUnnamedCardId: string | null = null;

  for (const { item } of rows) {
    if (item.type === "dynamic_tool" && item.status === "completed") {
      const page = htmlRenderFromToolItem(item);
      if (page === undefined) continue;
      const name = page.card?.name;
      if (name !== undefined) {
        const entry = { id: page.attachmentId, title: page.title };
        const existing = cardsByName.get(name);
        if (existing) existing.push(entry);
        else cardsByName.set(name, [entry]);
      } else {
        latestUnnamedCardId = page.attachmentId;
      }
      continue;
    }

    if (item.type !== "user_message") continue;
    if (item.messageId.startsWith(QUESTION_ANSWER_MESSAGE)) continue;
    const names = answeredPageNames(item.text);
    const hasUnnamedSignature = UNNAMED_PAGE_SIGNATURE.test(item.text);
    const relayed =
      item.senderThreadId === undefined &&
      item.linkedSender === undefined &&
      (names.length > 0 || hasUnnamedSignature);
    if (item.createdBy !== "user" && !relayed) continue;

    for (const name of names) {
      const direct = cardsByName.get(name)?.at(-1);
      if (direct !== undefined) {
        answered.add(direct.id);
        continue;
      }
      const earlier = EARLIER_VERSION_SIGNATURE.exec(name);
      if (earlier !== null) {
        const [, baseName = "", earlierTitle = ""] = earlier;
        const candidates = cardsByName.get(baseName);
        if (candidates && candidates.length > 0) {
          const normalizedTitle = earlierTitle.replace(/\s+/g, " ").trim();
          const matched =
            candidates.findLast(
              (candidate) => candidate.title.replace(/\s+/g, " ").trim() === normalizedTitle,
            ) ??
            candidates.at(-2) ??
            candidates.at(-1);
          if (matched !== undefined) answered.add(matched.id);
        }
        continue;
      }
      if (latestUnnamedCardId !== null) {
        answered.add(latestUnnamedCardId);
      }
    }
    if (hasUnnamedSignature && latestUnnamedCardId !== null) {
      answered.add(latestUnnamedCardId);
    }
  }

  return answered;
}
