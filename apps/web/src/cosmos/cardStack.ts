import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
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
  );

export interface CardStack {
  readonly waiting: readonly StackItem[];
  readonly aside: readonly StackItem[];
}

const KIND_RANK = { decision: 0, alert: 1, result: 2 } as const;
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

/** One card on or back, round the ends. */
export function stepCardStack(step: -1 | 1) {
  const { waiting } = appAtomRegistry.get(cardStackAtom);
  if (waiting.length === 0) return;
  const shown = appAtomRegistry.get(shownStackKeyAtom);
  const index = waiting.findIndex((item) => item.key === shown);
  const next =
    index === -1 ? waiting[0] : waiting[(index + step + waiting.length) % waiting.length];
  showStackKey(next!.key, step === 1 ? "next" : "previous");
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
  | { readonly type: "aside" }
  /** `text`: typed words the page could not take; they go to the thread's composer. */
  | { readonly type: "open-thread"; readonly text?: string };
export const askCardStack = (detail: CardStackRequest) =>
  window.dispatchEvent(new CustomEvent(CARD_STACK_EVENT, { detail }));
/** Another page is in front, or the stack closed. */
export const CARD_SHOWN_EVENT = "t3-fork:card-shown";
