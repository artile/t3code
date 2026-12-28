import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadShells } from "../state/threads";
import {
  ackedNoteIdsAtom,
  acknowledgeNote,
  bringBackKey,
  buildDecisionInbox,
  decisionOverlayOpenAtom,
  dismissDecision,
  dismissedDecisionKeysAtom,
  dispatchedDecisionKeysAtom,
  type LiveDecisionItem,
  type LiveHighSignalNote,
  markDecisionDispatched,
} from "./cosmosDecisions";

interface StackItemBase {
  readonly key: string;
  /** The page the agent showed. Null for a plan or a permission, which has no page. */
  readonly cardId: string | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly thread: EnvironmentThreadShell;
}
export type StackItem = StackItemBase &
  (
    | { readonly kind: "decision"; readonly decision: LiveDecisionItem }
    | { readonly kind: "alert" | "result"; readonly note: LiveHighSignalNote }
    /** The open thread's last page, which the server does not count as waiting. */
    | { readonly kind: "current"; readonly cardId: string }
  );

export interface CardStack {
  readonly waiting: readonly StackItem[];
  readonly aside: readonly StackItem[];
}

const KIND_RANK = { decision: 0, alert: 1, result: 2, current: 3 } as const;
const NONE: ReadonlySet<string> = new Set();
const pageId = (id: string) => (id.endsWith("-html") ? id : null);

/** Every thread's last unanswered card: questions, then alerts, then results, oldest first. */
export function buildCardStack(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  asideKeys: ReadonlySet<string>,
  answeredKeys: ReadonlySet<string>,
  nowMs?: number,
): CardStack {
  const inbox = buildDecisionInbox(threads, NONE, answeredKeys, NONE, nowMs);
  const items: StackItem[] = [
    ...inbox.decisions.map((decision) => ({
      key: decision.key,
      cardId: pageId(decision.decisionId),
      environmentId: decision.environmentId,
      threadId: decision.threadId,
      label: decision.roleLabel,
      summary: decision.question,
      createdAt: decision.createdAt,
      thread: decision.thread,
      kind: "decision" as const,
      decision,
    })),
    ...inbox.notes.map((note) => ({
      key: note.key,
      cardId: pageId(note.noteId),
      environmentId: note.environmentId,
      threadId: note.threadId,
      label: note.roleLabel,
      summary: note.title,
      createdAt: note.createdAt,
      thread: note.thread,
      kind: note.kind,
      note,
    })),
  ].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.createdAt.localeCompare(b.createdAt));
  return {
    waiting: items.filter((item) => !asideKeys.has(item.key)),
    aside: items.filter((item) => asideKeys.has(item.key)),
  };
}

/**
 * The last page a thread showed, and whether the reader wrote after it. The server lists only the
 * page of the last run, so a message from another agent takes a card off its list unanswered.
 */
export function selectThreadCard(rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) {
  let answered = false;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { item } = rows[index]!;
    if (item.type === "user_message" && item.createdBy === "user") answered = true;
    if (item.type !== "dynamic_tool" || item.status !== "completed") continue;
    const card = htmlRenderFromToolItem(item);
    if (card === undefined) continue;
    return {
      cardId: card.attachmentId,
      title: card.title,
      createdAt: DateTime.formatIso(item.updatedAt),
      answered,
    };
  }
  return null;
}

export function currentCardItem(
  thread: EnvironmentThreadShell,
  card: NonNullable<ReturnType<typeof selectThreadCard>>,
): StackItem {
  return {
    key: `${thread.environmentId}:${thread.id}:${card.cardId}`,
    cardId: card.cardId,
    environmentId: thread.environmentId,
    threadId: thread.id,
    label: thread.title,
    summary: card.title,
    createdAt: card.createdAt,
    thread,
    kind: "current",
  };
}

/**
 * The stack with the open thread's last card in it, first, when the server does not list it. A card
 * the reader answered in the chat, or whose thread is settled, has no place here: a second answer
 * from here would reach the agent twice.
 */
export function withCurrentCard(
  listed: CardStack,
  current: StackItem | null,
  answered: boolean,
  asideKeys: ReadonlySet<string>,
): CardStack {
  if (current === null) return listed;
  const others = (items: readonly StackItem[]) => items.filter((item) => item.key !== current.key);
  if (answered) return { waiting: others(listed.waiting), aside: others(listed.aside) };
  if ([...listed.waiting, ...listed.aside].some((item) => item.key === current.key)) return listed;
  return asideKeys.has(current.key)
    ? { waiting: listed.waiting, aside: [current, ...listed.aside] }
    : { waiting: [current, ...listed.waiting], aside: listed.aside };
}

/**
 * The card that comes up when `left` leaves the stack: the first unseen one, else the nearest after
 * it, else the nearest before it. `order` is the stack as it was with `left` in it.
 */
export function successorOf(
  waiting: readonly StackItem[],
  order: readonly string[],
  left: string | null,
  seen: ReadonlySet<string>,
): StackItem | null {
  const rest = waiting.filter((item) => item.key !== left);
  const unseen = rest.find((item) => !seen.has(item.key));
  if (unseen) return unseen;
  const at = left === null ? -1 : order.indexOf(left);
  if (at >= 0) {
    for (const key of [...order.slice(at + 1), ...order.slice(0, at).toReversed()]) {
      const next = rest.find((item) => item.key === key);
      if (next) return next;
    }
  }
  return rest[0] ?? null;
}

const CARD_MODE_KEY = "t3:oui-card-mode";
const SEEN_KEY = "t3:oui-cards-seen";
const SEEN_LIMIT = 300;
function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {}
}

/** While on, a thread with a waiting card opens the stack on it. Leaving the stack turns it off. */
export const cardModeAtom = Atom.make(readStored(CARD_MODE_KEY) !== "off").pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-mode"),
);
export const shownStackKeyAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-stack-shown"),
);
/** The page the stack shows. Its timeline row holds the space without a frame. */
export const shownStackCardIdAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-stack-shown-card"),
);
export const seenStackKeysAtom = Atom.make<ReadonlySet<string>>(
  new Set((readStored(SEEN_KEY) ?? "").split("\n").filter(Boolean)),
).pipe(Atom.keepAlive, Atom.withLabel("web-card-stack-seen"));

export const cardStackAtom = Atom.make((get): CardStack =>
  buildCardStack(
    get(environmentThreadShells.threadShellsAtom),
    new Set([...get(ackedNoteIdsAtom), ...get(dismissedDecisionKeysAtom)]),
    get(dispatchedDecisionKeysAtom),
  ),
).pipe(Atom.withLabel("web-card-stack"));

function setCardMode(on: boolean) {
  appAtomRegistry.set(cardModeAtom, on);
  store(CARD_MODE_KEY, on ? "on" : "off");
}

/** How the shown card came up, for its motion. */
export type StackMove = "open" | "next" | "previous" | "advance";
let lastMove: StackMove = "open";
export const readStackMove = () => lastMove;

export function showStackKey(key: string | null, move: StackMove) {
  lastMove = move;
  appAtomRegistry.set(shownStackKeyAtom, key);
}

export function openCardStack(key: string | null = null) {
  setCardMode(true);
  showStackKey(key, "open");
  appAtomRegistry.set(decisionOverlayOpenAtom, true);
}

export function closeCardStack() {
  setCardMode(false);
  appAtomRegistry.set(decisionOverlayOpenAtom, false);
}

export function toggleCardStack() {
  if (appAtomRegistry.get(decisionOverlayOpenAtom)) closeCardStack();
  else openCardStack();
}

export function markStackKeySeen(key: string) {
  appAtomRegistry.update(seenStackKeysAtom, (current) => {
    if (current.has(key)) return current;
    const next = new Set([...[...current].slice(1 - SEEN_LIMIT), key]);
    store(SEEN_KEY, [...next].join("\n"));
    return next;
  });
}

/** Takes a thread's card off the stack at once when the reader answers it in the chat. */
export function markThreadCardAnswered(threadRef: ScopedThreadRef) {
  const { waiting, aside } = appAtomRegistry.get(cardStackAtom);
  for (const item of [...waiting, ...aside])
    if (
      item.cardId !== null &&
      item.threadId === threadRef.threadId &&
      item.environmentId === threadRef.environmentId
    )
      markDecisionDispatched(item.key);
}

/** Folds a card away without an answer, or brings a folded one back. */
export function toggleStackItemAside(item: StackItem, isAside: boolean) {
  if (isAside) bringBackKey(item.key);
  else if (item.kind === "decision") dismissDecision(item.key);
  else acknowledgeNote(item.key);
}

/** The card keys (OuiNavControl) ask the open stack. */
export const CARD_STACK_EVENT = "t3-fork:card-stack";
export type CardStackRequest =
  | { readonly type: "close" }
  | { readonly type: "step"; readonly step: -1 | 1 }
  /** `index`: the place in the list, from 0. */
  | { readonly type: "jump"; readonly index: number }
  | { readonly type: "aside" }
  /** Settles the card's thread. */
  | { readonly type: "done" }
  /** `text`: typed words the page could not take; they go to the thread's composer. */
  | { readonly type: "open-thread"; readonly text?: string };
export const askCardStack = (detail: CardStackRequest) =>
  window.dispatchEvent(new CustomEvent(CARD_STACK_EVENT, { detail }));
/** Another page is in front, or the stack closed. */
export const CARD_SHOWN_EVENT = "t3-fork:card-shown";
