/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card stack is intentionally authored in Ukrainian */
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  type EnvironmentThreadShell,
  resolveThreadWorkingStartedAt,
} from "@t3tools/client-runtime/state/models";
import {
  isThreadWorking,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CosmosPromise } from "@t3tools/contracts/cosmosConsole";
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
  doneCardKeysAtom,
  isThreadActivelyRunning,
  isThreadSettled,
  isThreadSnoozed,
  type LiveDecisionItem,
  type LiveHighSignalNote,
  markDecisionDispatched,
  roleBadgeFor,
} from "./cosmosDecisions";

interface StackItemBase {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly thread: EnvironmentThreadShell;
}
export type StackItem = StackItemBase &
  (
    | {
        /** The page the agent showed. */
        readonly cardId: string;
        /** `current`: the open thread's last page, which the server does not count as waiting. */
        readonly kind: "urgent" | "decision" | "alert" | "result" | "current";
      }
    /** A plan or a permission, which has no page. */
    | { readonly cardId: null; readonly kind: "decision"; readonly decision: LiveDecisionItem }
    | {
        readonly cardId: null;
        readonly kind: "alert" | "result";
        readonly note: LiveHighSignalNote;
      }
  );

export interface CardStack {
  readonly waiting: readonly StackItem[];
  readonly aside: readonly StackItem[];
  /** At work, as T3's sidebar counts it. */
  readonly working: readonly WorkingThread[];
  /** Idle, but the agent promised to come back. */
  readonly later: readonly WorkingThread[];
}

const KIND_RANK = { urgent: 0, decision: 1, alert: 2, result: 3, current: 4 } as const;
const NONE: ReadonlySet<string> = new Set();
const isPage = (id: string) => id.endsWith("-html");
const cardKey = (environmentId: EnvironmentId, threadId: ThreadId, cardId: string) =>
  `${environmentId}:${threadId}:${cardId}`;

export const sameThread = (
  a: Pick<StackItem, "environmentId" | "threadId">,
  b: Pick<StackItem, "environmentId" | "threadId">,
) => a.threadId === b.threadId && a.environmentId === b.environmentId;

/**
 * Whether closing this card also settles its thread: only the thread's last card does, and not while
 * the agent works. T3 refuses to settle a working thread, and its next cards are still to come.
 */
export const settlesThread = (
  item: StackItem,
  { waiting, aside }: Pick<CardStack, "waiting" | "aside">,
) =>
  !isThreadActivelyRunning(item.thread) &&
  ![...waiting, ...aside].some((other) => other.key !== item.key && sameThread(other, item));

/**
 * Whether putting this card aside also snoozes its thread, until the reader brings the card back:
 * only the thread's last waiting page does, and not while the agent works, since its next card
 * would come to a snoozed thread.
 */
export const snoozesThread = (item: StackItem, { waiting }: Pick<CardStack, "waiting">) =>
  item.cardId !== null &&
  !isThreadActivelyRunning(item.thread) &&
  !waiting.some((other) => other.key !== item.key && sameThread(other, item));

const byNeed = (a: StackItem, b: StackItem) =>
  KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.createdAt.localeCompare(b.createdAt);

/** Keeps a thread's cards together. Its most urgent card decides the thread's place. */
function groupByThread(items: readonly StackItem[]): StackItem[] {
  const groups = Map.groupBy([...items].sort(byNeed), (item) =>
    cardKey(item.environmentId, item.threadId, ""),
  );
  return [...groups.values()].flat();
}

export interface WorkingThread {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  /** What the agent said it works on, or what it waits for. */
  readonly text: string | null;
  readonly since: string;
  /** The agent runs now. Else it waits: for its own work in the background, or to come back. */
  readonly running: boolean;
}

/** A command line says nothing to the reader; a description that the agent wrote does. */
const isCommandLine = (text: string) => /&&|\$\(|;\s|\|\s/.test(text);

function waitText(thread: EnvironmentThreadShell): string {
  const tasks = thread.source?.pendingBackgroundTasks ?? [];
  const task = tasks.find(({ kind }) => kind === "subagent") ?? tasks[0];
  if (task === undefined) return "Чекає на інший тред";
  const about = task.description;
  if (!about || isCommandLine(about)) return "Чекає на команду у фоні";
  return `Чекає: ${about}`;
}

/**
 * `working`: what T3's sidebar counts as Working, plus a snoozed thread whose agent runs. `later`:
 * T3 follows nothing there, only the agent's promise says that a result will come. A subagent and
 * a delegated thread stay with their parent, as in the sidebar.
 */
function readWork(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  delegatedUnderParent: ReadonlySet<string>,
  nowMs: number,
): Pick<CardStack, "working" | "later"> {
  const running: WorkingThread[] = [];
  const waiting: WorkingThread[] = [];
  const later: WorkingThread[] = [];
  const listed = filterVisibleThreadListThreads(threads, { delegatedUnderParent });
  for (const thread of sortWorkingThreadsBySend(listed)) {
    if (thread.deletedAt != null) continue;
    const promise = thread.source?.promise ?? null;
    const status = resolveThreadListStatus(thread);
    const label = roleBadgeFor(thread);
    const row = {
      key: cardKey(thread.environmentId, thread.id, "work"),
      environmentId: thread.environmentId,
      threadId: thread.id,
      label,
      running: status === "working" || status === "preparing",
    };
    if (row.running) {
      running.push({
        ...row,
        text: promise?.text ?? (label === thread.title ? null : thread.title),
        since: resolveThreadWorkingStartedAt(thread) ?? thread.updatedAt,
      });
      continue;
    }
    if (isThreadSettled(thread) || isThreadSnoozed(thread, nowMs)) continue;
    if (isThreadWorking(thread)) {
      waiting.push({
        ...row,
        text:
          status === "waiting" ? (promise?.text ?? waitText(thread)) : "Немає зв'язку з машиною",
        since: promise?.createdAt ?? thread.updatedAt,
      });
    } else if (promise !== null && !isOverdue(thread, promise, nowMs)) {
      later.push({ ...row, text: promise.text, since: promise.createdAt });
    }
  }
  return { working: [...running, ...waiting], later };
}

/** The time of a promise has passed in an idle thread with no card. */
const isOverdue = (thread: EnvironmentThreadShell, promise: CosmosPromise, nowMs: number) =>
  Date.parse(promise.dueAt) <= nowMs &&
  !isThreadActivelyRunning(thread) &&
  (thread.source?.waitingCards ?? []).length === 0;

/** Agents that did not come back when they said: only the reader can notice. */
function readSilent(threads: ReadonlyArray<EnvironmentThreadShell>, nowMs: number): StackItem[] {
  const silent: StackItem[] = [];
  for (const thread of threads) {
    const promise = thread.source?.promise;
    if (!promise || thread.archivedAt != null || thread.deletedAt != null) continue;
    if (isThreadSettled(thread) || isThreadSnoozed(thread, nowMs)) continue;
    if (!isOverdue(thread, promise, nowMs)) continue;
    const base = {
      environmentId: thread.environmentId,
      threadId: thread.id,
      label: roleBadgeFor(thread),
      createdAt: promise.createdAt,
    };
    const key = cardKey(thread.environmentId, thread.id, `silent:${promise.createdAt}`);
    const title = "Агент замовк";
    silent.push({
      ...base,
      key,
      cardId: null,
      kind: "alert",
      summary: `${title}: ${promise.text}`,
      thread,
      note: {
        ...base,
        key,
        noteId: `silent:${promise.createdAt}`,
        threadTitle: thread.title,
        roleLabel: base.label,
        kind: "alert",
        title,
        body: `Він обіцяв повернутися: «${promise.text.replace(/\.$/, "")}». Час минув, картки немає, агент не працює.`,
        details: [],
        statusLines: [],
        facts: [],
        files: [],
        nextActions: [
          {
            id: "resume",
            label: "Перевір роботу, доведи до кінця і покажи результат",
            recommended: true,
          },
          { id: "drop", label: "Уже не треба: зупини роботу і закрий тред" },
        ],
        thread,
      },
    });
  }
  return silent;
}

/** Every card that waits, by thread: urgent questions, questions, alerts, results, oldest first. */
export function buildCardStack(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  asideKeys: ReadonlySet<string>,
  answeredKeys: ReadonlySet<string>,
  nowMs: number = Date.now(),
  delegatedUnderParent: ReadonlySet<string> = NONE,
): CardStack {
  const inbox = buildDecisionInbox(threads, NONE, answeredKeys, NONE, nowMs);
  // A server that lists a thread's cards one by one tells of its pages only there.
  const listsCards = (thread: EnvironmentThreadShell) => thread.source?.waitingCards !== undefined;
  const items: StackItem[] = [];
  for (const decision of inbox.decisions) {
    const base = {
      key: decision.key,
      environmentId: decision.environmentId,
      threadId: decision.threadId,
      label: decision.roleLabel,
      summary: decision.question,
      createdAt: decision.createdAt,
      thread: decision.thread,
      kind: "decision" as const,
    };
    if (!isPage(decision.decisionId)) items.push({ ...base, cardId: null, decision });
    else if (!listsCards(decision.thread)) items.push({ ...base, cardId: decision.decisionId });
  }
  for (const note of inbox.notes) {
    const base = {
      key: note.key,
      environmentId: note.environmentId,
      threadId: note.threadId,
      label: note.roleLabel,
      summary: note.title,
      createdAt: note.createdAt,
      thread: note.thread,
      kind: note.kind,
    };
    if (!isPage(note.noteId)) items.push({ ...base, cardId: null, note });
    else if (!listsCards(note.thread)) items.push({ ...base, cardId: note.noteId });
  }
  for (const thread of threads) {
    if (thread.archivedAt != null || thread.deletedAt != null) continue;
    if (isThreadSettled(thread)) continue;
    const cards = thread.source?.waitingCards ?? [];
    const keyOf = (id: string) => cardKey(thread.environmentId, thread.id, id);
    // A thread that sleeps with a card put aside keeps it in that list, and shows its new ones.
    if (isThreadSnoozed(thread, nowMs) && !cards.some((card) => asideKeys.has(keyOf(card.id))))
      continue;
    for (const card of cards) {
      const key = keyOf(card.id);
      if (answeredKeys.has(key)) continue;
      items.push({
        key,
        cardId: card.id,
        environmentId: thread.environmentId,
        threadId: thread.id,
        label: roleBadgeFor(thread),
        summary: card.title,
        createdAt: card.createdAt,
        thread,
        kind: card.kind,
      });
    }
  }
  items.push(...readSilent(threads, nowMs).filter((item) => !answeredKeys.has(item.key)));
  return {
    waiting: groupByThread(items.filter((item) => !asideKeys.has(item.key))),
    aside: groupByThread(items.filter((item) => asideKeys.has(item.key))),
    ...readWork(threads, delegatedUnderParent, nowMs),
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
    if (item.type === "user_message") {
      // A page that cannot reach T3 answers through cosmohub: no user, and no thread that sent it.
      const relayed = item.senderThreadId === undefined && /^\s*— зі сторінки \S/m.test(item.text);
      if (item.createdBy === "user" || relayed) answered = true;
    }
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
    key: cardKey(thread.environmentId, thread.id, card.cardId),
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
 * The stack with the open thread's last card in it, first, when the server lists none of that
 * thread. A card the reader answered in the chat, or whose thread is settled, has no place here: a
 * second answer from here would reach the agent twice. A server that lists cards one by one knows
 * best what is answered: a question stays when the reader wrote about something else.
 */
export function withCurrentCard(
  listed: CardStack,
  current: StackItem | null,
  answered: boolean,
  asideKeys: ReadonlySet<string>,
): CardStack {
  if (current === null) return listed;
  const all = [...listed.waiting, ...listed.aside];
  if (current.thread.source?.waitingCards !== undefined) {
    if (answered || all.some((item) => sameThread(item, current))) return listed;
  }
  const others = (items: readonly StackItem[]) => items.filter((item) => item.key !== current.key);
  if (answered) return { ...listed, waiting: others(listed.waiting), aside: others(listed.aside) };
  if (all.some((item) => item.key === current.key)) return listed;
  return asideKeys.has(current.key)
    ? { ...listed, aside: [current, ...listed.aside] }
    : { ...listed, waiting: [current, ...listed.waiting] };
}

/**
 * The card that comes up when `left` leaves the stack: the nearest one of the same thread, else the
 * first unseen one, else the nearest. Nearest is the first after it, else the last before it.
 * `order` is the stack as it was with `left` in it.
 */
export function successorOf(
  waiting: readonly StackItem[],
  order: readonly string[],
  left: string | null,
  seen: ReadonlySet<string>,
): StackItem | null {
  const rest = waiting.filter((item) => item.key !== left);
  const at = left === null ? -1 : order.indexOf(left);
  const nearest = at < 0 ? [] : [...order.slice(at + 1), ...order.slice(0, at).toReversed()];
  const nearestOf = (items: readonly StackItem[]) => {
    for (const key of nearest) {
      const next = items.find((item) => item.key === key);
      if (next) return next;
    }
    return items[0];
  };
  const siblings = rest.filter((item) =>
    left?.startsWith(cardKey(item.environmentId, item.threadId, "")),
  );
  return nearestOf(siblings) ?? rest.find((item) => !seen.has(item.key)) ?? nearestOf(rest) ?? null;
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

/** Promises fall due with time alone. */
const nowMinuteAtom = Atom.make((get): number => {
  const read = () => Date.parse(`${minuteTick.getSnapshot()}Z`);
  get.addFinalizer(minuteTick.subscribe(() => get.setSelf(read())));
  return read();
});

export const cardStackAtom = Atom.make((get): CardStack =>
  buildCardStack(
    get(environmentThreadShells.threadShellsAtom),
    new Set([...get(ackedNoteIdsAtom), ...get(dismissedDecisionKeysAtom)]),
    new Set([...get(dispatchedDecisionKeysAtom), ...get(doneCardKeysAtom)]),
    get(nowMinuteAtom),
    get(environmentThreadShells.delegatedUnderParentAtom),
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

/** The message to Optimus is in front; the card that was there comes back after it. */
export const composingAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-stack-composing"),
);

export function toggleComposing() {
  setCardMode(true);
  const composing = appAtomRegistry.get(composingAtom);
  appAtomRegistry.set(composingAtom, !composing);
  appAtomRegistry.set(decisionOverlayOpenAtom, true);
}

export function openCardStack(key: string | null = null) {
  setCardMode(true);
  appAtomRegistry.set(composingAtom, false);
  showStackKey(key, "open");
  appAtomRegistry.set(decisionOverlayOpenAtom, true);
}

export function closeCardStack() {
  setCardMode(false);
  appAtomRegistry.set(composingAtom, false);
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

/** Takes a card off the stack at once when the reader answers it in the chat. */
export function markCardAnswered(threadRef: ScopedThreadRef, cardId: string) {
  markDecisionDispatched(cardKey(threadRef.environmentId, threadRef.threadId, cardId));
}

/** Whether a page of the chat still waits for the reader. */
export function cardStateIn(
  { waiting, aside }: Pick<CardStack, "waiting" | "aside">,
  threadRef: ScopedThreadRef,
  cardId: string,
): "waiting" | "aside" | "closed" {
  const key = cardKey(threadRef.environmentId, threadRef.threadId, cardId);
  const has = (items: readonly StackItem[]) => items.some((item) => item.key === key);
  return has(waiting) ? "waiting" : has(aside) ? "aside" : "closed";
}

export function openCardStackAt(threadRef: ScopedThreadRef, cardId: string) {
  openCardStack(cardKey(threadRef.environmentId, threadRef.threadId, cardId));
}

/** Optimus's own thread: the one named after him in the project that is. */
export function findOptimusThread(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  projects: ReadonlyArray<{ readonly id: string; readonly title: string }>,
): EnvironmentThreadShell | null {
  const projectIds = new Set(
    projects.filter(({ title }) => title === "Optimus").map((project) => project.id),
  );
  return (
    threads.find(
      (thread) =>
        thread.title === "Optimus" &&
        projectIds.has(thread.projectId) &&
        thread.archivedAt == null &&
        thread.deletedAt == null,
    ) ?? null
  );
}

/** Folds a card away without an answer, or brings a folded one back. */
export function toggleStackItemAside(item: StackItem, isAside: boolean) {
  if (isAside) bringBackKey(item.key);
  else if (item.kind === "decision" || item.kind === "urgent") dismissDecision(item.key);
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
  /** Marks the card done; see settlesThread. */
  | { readonly type: "done" }
  /** `text`: typed words the page could not take; they go to the thread's composer. */
  | { readonly type: "open-thread"; readonly text?: string };
/** The settle keys of T3, Mod+W and Shift+Mod+S: over a card they mean only that card. */
export const isCardDoneKey = (
  key: Pick<KeyboardEvent, "code" | "metaKey" | "altKey" | "shiftKey">,
) => key.metaKey && !key.altKey && key.code === (key.shiftKey ? "KeyS" : "KeyW");
/** Mod+` or Mod+~ over a card: write to Optimus. ISO keyboards report the key by its other name. */
export const isComposeKey = (key: Pick<KeyboardEvent, "code" | "metaKey" | "altKey" | "ctrlKey">) =>
  key.metaKey &&
  !key.altKey &&
  !key.ctrlKey &&
  (key.code === "Backquote" || key.code === "IntlBackslash");
export const askCardStack = (detail: CardStackRequest) =>
  window.dispatchEvent(new CustomEvent(CARD_STACK_EVENT, { detail }));
/** Another page is in front, or the stack closed. */
export const CARD_SHOWN_EVENT = "t3-fork:card-shown";
