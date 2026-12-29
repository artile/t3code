import {
  ANSWER_SIGNATURE,
  answeredPageNames,
  QUESTION_ANSWER_MESSAGE,
  type NamedPage,
} from "@t3tools/shared/cardSignature";
import type { HtmlRenderCardAnswer, HtmlRenderCardAnswerEntry } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";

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
const SIGNATURE_LINE_GLOBAL = new RegExp(`^[ \\t]*${ANSWER_SIGNATURE}\\S.*$`, "gm");
const REVISED_HEADER_PREFIX = "Зміна рішення щодо закритої картки ";
const REVISED_NEW_MARKER = "\n\nНове рішення:\n";
const REVISED_OLD_MARKERS = ["\n\nПопереднє рішення:", "\n\nПопередній стан:"];
const MAX_PREVIEW_CHARS = 140;

export interface HtmlRenderPairingCard {
  readonly kind: "card";
  readonly id: string;
  readonly attachmentId: string;
  readonly title: string;
  readonly cardName?: string | undefined;
  readonly runId?: string | null | undefined;
}

export interface HtmlRenderPairingUserMessage {
  readonly kind: "user-message";
  readonly id: string;
  readonly messageId: string;
  readonly text: string;
  readonly createdAt: string;
  readonly createdBy?: "user" | "agent" | "system" | undefined;
  readonly senderThreadId?: string | undefined;
  readonly linkedSender?: unknown;
  /** False when the message carries attachments, Scrawl, context records, or special markers. */
  readonly absorbable: boolean;
}

export interface HtmlRenderPairingBarrier {
  readonly kind: "barrier";
  readonly runId?: string | null | undefined;
}

export type HtmlRenderPairingItem =
  | HtmlRenderPairingCard
  | HtmlRenderPairingUserMessage
  | HtmlRenderPairingBarrier;

export interface HtmlRenderCardPairing {
  readonly answersByAttachmentId: ReadonlyMap<string, HtmlRenderCardAnswer>;
  readonly absorbedMessageIds: ReadonlySet<string>;
  readonly absorbedMessageIdsByAttachmentId: ReadonlyMap<string, ReadonlyArray<string>>;
}

export interface PairHtmlRenderCardAnswersOptions {
  /** Card attachment IDs whose answers must stay as standalone user bubbles (e.g. reopened/failed). */
  readonly unmergeableAttachmentIds?: ReadonlySet<string> | undefined;
}

/** Strips `— зі сторінки <name>` footers and unwraps revised-decision boilerplate into clean text. */
export function extractCardAnswerBody(text: string): {
  readonly body: string;
  readonly explicitRevision: boolean;
} {
  const stripped = text.replace(SIGNATURE_LINE_GLOBAL, "").trim();
  if (stripped.startsWith(REVISED_HEADER_PREFIX)) {
    const newStart = stripped.indexOf(REVISED_NEW_MARKER);
    if (newStart !== -1) {
      const afterNew = stripped.slice(newStart + REVISED_NEW_MARKER.length);
      let end = afterNew.length;
      for (const marker of REVISED_OLD_MARKERS) {
        const idx = afterNew.indexOf(marker);
        if (idx !== -1 && idx < end) end = idx;
      }
      const extracted = afterNew.slice(0, end).trim();
      if (extracted.length > 0) return { body: extracted, explicitRevision: true };
    }
  }
  return { body: stripped, explicitRevision: false };
}

/** Condenses a multi-line card answer into one clean preview line for the collapsed `✓ ФАЙНО` row. */
export function summarizeCardAnswerPreview(body: string, revised = false): string {
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
  const joined = lines.join(" · ");
  if (joined.length === 0) return "";
  const text = revised ? `Оновлено: ${joined}` : joined;
  return text.length > MAX_PREVIEW_CHARS
    ? `${text.slice(0, MAX_PREVIEW_CHARS - 1).trimEnd()}…`
    : text;
}

/** Builds a single-entry `HtmlRenderCardAnswer` from optimistic local answer text. */
export function singleCardAnswerFromText(
  text: string | undefined,
  createdAt?: string,
): HtmlRenderCardAnswer | undefined {
  if (!text) return undefined;
  const { body, explicitRevision } = extractCardAnswerBody(text);
  if (body.length === 0) return undefined;
  const preview = summarizeCardAnswerPreview(body, explicitRevision);
  return {
    preview,
    entries: [
      {
        text: body,
        ...(createdAt === undefined ? {} : { createdAt }),
        ...(explicitRevision ? { revised: true } : {}),
      },
    ],
  };
}

/**
 * Pairs signed reader answers with their `html_render` cards and identifies direct, text-only
 * replies that can visually merge into the card's `✓ ФАЙНО` structure without losing chronological
 * context or media attachments.
 */
export function pairHtmlRenderCardAnswers(
  items: ReadonlyArray<HtmlRenderPairingItem>,
  options?: PairHtmlRenderCardAnswersOptions,
): HtmlRenderCardPairing {
  const unmergeable = options?.unmergeableAttachmentIds;
  const cardsByName = new Map<
    string,
    Array<{ readonly card: HtmlRenderPairingCard; readonly index: number }>
  >();
  let latestUnnamed: { readonly card: HtmlRenderPairingCard; readonly index: number } | null = null;
  const entriesByAttachment = new Map<string, Array<HtmlRenderCardAnswerEntry>>();
  const absorbedMessageIds = new Set<string>();
  const absorbedMessageIdsByAttachmentId = new Map<string, Array<string>>();
  const absorbedRunByIndex = new Map<number, string | null>();

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (item.kind === "card") {
      const record = { card: item, index };
      if (item.cardName !== undefined) {
        const list = cardsByName.get(item.cardName);
        if (list) list.push(record);
        else cardsByName.set(item.cardName, [record]);
      } else {
        latestUnnamed = record;
      }
      continue;
    }

    if (item.kind !== "user-message") continue;
    if (item.messageId.startsWith(QUESTION_ANSWER_MESSAGE)) continue;
    const names = answeredPageNames(item.text);
    const hasUnnamedSignature = UNNAMED_PAGE_SIGNATURE.test(item.text);
    const relayed =
      item.senderThreadId === undefined &&
      item.linkedSender === undefined &&
      (names.length > 0 || hasUnnamedSignature);
    if (item.createdBy !== "user" && !relayed) continue;
    if (names.length === 0 && !hasUnnamedSignature) continue;

    const matched: Array<{ readonly card: HtmlRenderPairingCard; readonly index: number }> = [];
    const seenAttachments = new Set<string>();
    let unmatchedSignatures = 0;
    const addMatch = (
      target: { readonly card: HtmlRenderPairingCard; readonly index: number } | undefined | null,
    ) => {
      if (!target) {
        unmatchedSignatures += 1;
        return;
      }
      if (seenAttachments.has(target.card.attachmentId)) return;
      seenAttachments.add(target.card.attachmentId);
      matched.push(target);
    };

    for (const name of names) {
      const direct = cardsByName.get(name)?.at(-1);
      if (direct !== undefined) {
        addMatch(direct);
        continue;
      }
      const earlier = EARLIER_VERSION_SIGNATURE.exec(name);
      if (earlier !== null) {
        const [, baseName = "", earlierTitle = ""] = earlier;
        const candidates = cardsByName.get(baseName);
        // Never bind an explicit earlier-version signature to the latest replacement card.
        const earlierCandidates = candidates ? candidates.slice(0, -1) : [];
        if (earlierCandidates.length > 0) {
          const normalizedTitle = earlierTitle.replace(/\s+/g, " ").trim();
          const target =
            earlierCandidates.findLast(
              (candidate) => candidate.card.title.replace(/\s+/g, " ").trim() === normalizedTitle,
            ) ?? earlierCandidates.at(-1);
          addMatch(target);
        } else {
          unmatchedSignatures += 1;
        }
        continue;
      }
      // Do not bind an unknown card name to an unrelated unnamed visual.
      unmatchedSignatures += 1;
    }
    if (hasUnnamedSignature) addMatch(latestUnnamed);

    // Only single-card messages with no unmatched signatures may pass text into a card iframe.
    if (matched.length !== 1 || unmatchedSignatures > 0) continue;

    const { body, explicitRevision } = extractCardAnswerBody(item.text);
    if (body.length === 0) continue;

    const target = matched[0]!;
    const existing = entriesByAttachment.get(target.card.attachmentId) ?? [];
    const revised = explicitRevision || existing.length > 0;
    existing.push({
      text: body,
      createdAt: item.createdAt,
      ...(revised ? { revised: true } : {}),
    });
    entriesByAttachment.set(target.card.attachmentId, existing);

    if (!item.absorbable || unmergeable?.has(target.card.attachmentId)) continue;
    const targetRunId = target.card.runId ?? null;
    let blocked = false;
    for (let cursor = target.index + 1; cursor < index; cursor += 1) {
      const between = items[cursor]!;
      if (between.kind === "card") {
        if (targetRunId === null || (between.runId ?? null) !== targetRunId) {
          blocked = true;
          break;
        }
        continue;
      }
      if (between.kind === "barrier") {
        if (targetRunId === null || (between.runId ?? null) !== targetRunId) {
          blocked = true;
          break;
        }
        continue;
      }
      if (!absorbedMessageIds.has(between.id)) {
        blocked = true;
        break;
      }
      const absorbedRun = absorbedRunByIndex.get(cursor) ?? null;
      if (targetRunId === null || absorbedRun !== targetRunId) {
        blocked = true;
        break;
      }
    }
    if (!blocked) {
      absorbedMessageIds.add(item.id);
      absorbedRunByIndex.set(index, targetRunId);
      const absorbedForCard = absorbedMessageIdsByAttachmentId.get(target.card.attachmentId);
      if (absorbedForCard) absorbedForCard.push(item.id);
      else absorbedMessageIdsByAttachmentId.set(target.card.attachmentId, [item.id]);
    }
  }

  const answersByAttachmentId = new Map<string, HtmlRenderCardAnswer>();
  for (const [attachmentId, entries] of entriesByAttachment) {
    const latest = entries.at(-1);
    if (!latest) continue;
    answersByAttachmentId.set(attachmentId, {
      preview: summarizeCardAnswerPreview(latest.text, latest.revised === true),
      entries,
    });
  }

  return { answersByAttachmentId, absorbedMessageIds, absorbedMessageIdsByAttachmentId };
}

const EMPTY_ANSWERS_RECORD: Readonly<Record<string, HtmlRenderCardAnswer>> = Object.freeze({});

/**
 * Reader answers paired to `html_render` attachment IDs from a thread's visible timeline items.
 * Returns a plain record so `sameData` in `quietVisibleTurnItemsValueAtom` compares structurally.
 */
export function htmlRenderAnswersRecord(
  rows: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): Readonly<Record<string, HtmlRenderCardAnswer>> {
  const items: HtmlRenderPairingItem[] = [];
  for (const { item } of rows) {
    if (item.type === "dynamic_tool" && item.status === "completed") {
      const page = htmlRenderFromToolItem(item);
      if (page === undefined) continue;
      items.push({
        kind: "card",
        id: item.id,
        attachmentId: page.attachmentId,
        title: page.title,
        ...(page.card?.name === undefined ? {} : { cardName: page.card.name }),
        runId: item.runId,
      });
      continue;
    }
    if (item.type === "user_message") {
      items.push({
        kind: "user-message",
        id: item.id,
        messageId: item.messageId,
        text: item.text,
        createdAt: DateTime.formatIso(item.updatedAt),
        createdBy: item.createdBy,
        ...(item.senderThreadId === undefined ? {} : { senderThreadId: item.senderThreadId }),
        ...(item.linkedSender === undefined ? {} : { linkedSender: item.linkedSender }),
        absorbable: false,
      });
    }
  }
  const paired = pairHtmlRenderCardAnswers(items).answersByAttachmentId;
  if (paired.size === 0) return EMPTY_ANSWERS_RECORD;
  const out: Record<string, HtmlRenderCardAnswer> = {};
  for (const [id, answer] of paired) out[id] = answer;
  return out;
}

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
        const earlierCandidates = candidates ? candidates.slice(0, -1) : [];
        if (earlierCandidates.length > 0) {
          const normalizedTitle = earlierTitle.replace(/\s+/g, " ").trim();
          const matched =
            earlierCandidates.findLast(
              (candidate) => candidate.title.replace(/\s+/g, " ").trim() === normalizedTitle,
            ) ?? earlierCandidates.at(-1);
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
