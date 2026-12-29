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
import {
  resolveThreadListStatus,
  resolveThreadRequest,
} from "@t3tools/client-runtime/state/thread-status";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { FAILURE_GRACE_MS, isQuestion, type RingingCard } from "@t3tools/shared/cardAlerts";
import { answeredPageNames, QUESTION_ANSWER_MESSAGE } from "@t3tools/shared/cardSignature";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../rpc/atomRegistry";
import type { CardAnswer } from "./cardAnswers";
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
  roleBadgeFor,
  unmarkCardDone,
} from "./cosmosDecisions";
import { isStalledWork, openWorkKey } from "@t3tools/shared/openWork";
import { describeWait, type WorkTiming } from "./workWaits";

interface StackItemBase {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly thread: EnvironmentThreadShell;
  /** The agent's name for the card: one shown again under it takes the place of the old one. */
  readonly name?: string | undefined;
  /** How long T3 may still set it right by itself; it rings after that. */
  readonly graceMs?: number;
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
  /** Idle, and something is still to come. Work that got stuck comes first. */
  readonly later: readonly WorkingThread[];
  /** Plain-text answers to the reader's own messages, which made no card and so no sound. */
  readonly answers: readonly WorkingThread[];
}

const KIND_RANK = { urgent: 0, decision: 1, alert: 2, result: 3, current: 4 } as const;
const NONE: ReadonlySet<string> = new Set();
const isPage = (id: string) => id.endsWith("-html");
export const cardKey = (environmentId: EnvironmentId, threadId: ThreadId, cardId: string) =>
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
  readonly timing: WorkTiming;
  /** The agent runs now. Else it waits: for its own work in the background, or to come back. */
  readonly running: boolean;
}

/** A card that no page stands for: T3 itself tells the reader what happened. */
function plainAlert(
  thread: EnvironmentThreadShell,
  alert: Pick<LiveHighSignalNote, "title" | "body" | "nextActions" | "createdAt"> & {
    readonly id: string;
    readonly summary?: string;
    readonly graceMs?: number;
  },
): StackItem {
  const { id, summary = alert.title, graceMs, ...said } = alert;
  const base = {
    key: cardKey(thread.environmentId, thread.id, id),
    environmentId: thread.environmentId,
    threadId: thread.id,
    createdAt: alert.createdAt,
    thread,
  };
  const label = roleBadgeFor(thread);
  return {
    ...base,
    ...(graceMs === undefined ? {} : { graceMs }),
    label,
    cardId: null,
    kind: "alert",
    summary,
    note: {
      ...base,
      ...said,
      noteId: id,
      threadTitle: thread.title,
      roleLabel: label,
      kind: "alert",
      details: [],
      statusLines: [],
      facts: [],
      files: [],
    },
  };
}

const BLOCKED_LIMIT_MS = 14 * 24 * 60 * 60 * 1000;

/** What stops a thread until the reader acts and has no card of its own. */
function blockedAlert(thread: EnvironmentThreadShell): StackItem | null {
  const run = thread.latestRun;
  const request = resolveThreadRequest(thread);
  if (request !== null) {
    // The agent's own question or permission is a decision card (buildDecisionInbox).
    if (request !== "action" && thread.source?.pendingRuntimeRequest != null) return null;
    const task = (thread.pendingBackgroundTasks ?? []).find(
      ({ needsUserAction }) => needsUserAction,
    );
    const title = {
      action: "Потрібна твоя дія",
      approval: "Субагент просить дозвіл",
      input: "Субагент має запитання",
      request: "Гість просить дозвіл",
    }[request];
    return plainAlert(thread, {
      id: `${request}:${task?.taskId ?? run?.runId ?? ""}`,
      createdAt: task?.needsUserActionAt ?? run?.startedAt ?? thread.updatedAt,
      title,
      summary: task?.description ? `${title}: ${task.description}` : title,
      body: `${task?.description ? `${task.description}\n` : ""}Відкрий тред (⌘I), щоб відповісти. Без цього робота стоїть.`,
      nextActions: [],
    });
  }
  const status = resolveThreadListStatus(thread);
  const failed =
    status === "failed" || status === "limited" || (status === "ready" && run?.status === "failed");
  // T3 goes on by itself when the usage limit resets.
  if (!failed || thread.source?.limitRecovery?.autoResume === true) return null;
  const title = status === "limited" ? "Ліміт вичерпано" : "Робота зупинилася через помилку";
  const reason = thread.runtime?.lastError?.trim();
  return plainAlert(thread, {
    id: `failed:${run?.runId ?? ""}`,
    graceMs: FAILURE_GRACE_MS,
    createdAt: run?.completedAt ?? thread.updatedAt,
    title,
    body: `${reason ? `${reason}\n` : ""}Сам агент далі не піде.`,
    nextActions: [
      { id: "resume", label: "Продовжуй з місця, де зупинився", recommended: true },
      { id: "drop", label: "Уже не треба: закрий тред" },
    ],
  });
}

/** Whether the reader's own message started the last run, and its answer is still unread. */
function answeredInText(thread: EnvironmentThreadShell): boolean {
  const { source, latestRun, lastVisitedAt } = thread;
  if (latestRun?.status !== "completed" || latestRun.completedAt == null) return false;
  if (source.latestRunQuiet === true || isThreadActivelyRunning(thread)) return false;
  const wroteAt = source.latestUserAuthoredMessageAt?.epochMilliseconds;
  const askedAt = source.latestRunRequestedAt?.epochMilliseconds;
  if (wroteAt === undefined || askedAt === undefined) return false;
  // The run is asked for a moment after the message lands.
  if (wroteAt < askedAt - 5_000 && source.latestRunBackgroundWake !== true) return false;
  return lastVisitedAt == null || Date.parse(latestRun.completedAt) > Date.parse(lastVisitedAt);
}

/**
 * `working`: what T3's sidebar counts as Working, plus a snoozed thread whose agent runs. `later`:
 * idle threads that wait for a report, or whose agent said that it comes back. Broken promises and
 * stalled work stay here and never make a card: T3 wakes the agents that can bring them on. A
 * subagent and a delegated thread stay with their parent, as in the sidebar.
 */
function readWork(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  delegatedUnderParent: ReadonlySet<string>,
  nowMs: number,
): Pick<CardStack, "working" | "later"> {
  const running: WorkingThread[] = [];
  const waiting: WorkingThread[] = [];
  const later: WorkingThread[] = [];
  const stalled: WorkingThread[] = [];
  const byKey = new Map(
    threads.map((thread) => [
      openWorkKey({ threadId: thread.id, environmentId: thread.environmentId }),
      thread,
    ]),
  );
  const listed = filterVisibleThreadListThreads(threads, { delegatedUnderParent });
  for (const thread of sortWorkingThreadsBySend(listed)) {
    if (thread.deletedAt != null) continue;
    const promise = thread.source?.promise ?? null;
    const isStalled = (thread.source?.openWorkItems ?? []).some(isStalledWork);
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
        timing: {
          type: "running",
          since: resolveThreadWorkingStartedAt(thread) ?? thread.updatedAt,
        },
      });
      continue;
    }
    if (!isStalled && (isThreadSettled(thread) || isThreadSnoozed(thread, nowMs))) continue;
    const wait = describeWait(thread, (item) =>
      byKey.get(
        openWorkKey({ ...item, environmentId: item.environmentId ?? thread.environmentId }),
      ),
    );
    if (isStalled && wait !== null) stalled.push({ ...row, ...wait });
    else if (isThreadWorking(thread)) {
      waiting.push({
        ...row,
        ...(wait !== null && status === "waiting"
          ? wait
          : {
              text: status === "waiting" ? "Чекає на інший тред" : "Немає зв'язку з машиною",
              timing: {
                type: "waiting",
                since: thread.latestRun?.completedAt ?? thread.updatedAt,
              },
            }),
      });
    } else if (
      wait !== null &&
      ((thread.source?.openWorkItems ?? []).length > 0 || promise !== null)
    )
      later.push({ ...row, ...wait });
  }
  return { working: [...running, ...waiting], later: [...stalled, ...later] };
}

/** A subagent's thread speaks to its parent, not to the reader, until the reader writes there. */
const speaksToParent = (thread: EnvironmentThreadShell, underParent: ReadonlySet<string>) =>
  thread.lineage !== undefined &&
  isShownUnderParent(
    { environmentId: thread.environmentId, threadId: thread.id },
    thread.lineage,
    underParent,
  ) &&
  thread.source?.latestUserAuthoredMessageAt == null;

export interface ClosedCards {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The newest of the cards: closing them is a visit to the thread up to there. */
  readonly visitedAt: string;
  readonly cardIds: readonly string[];
}

/**
 * The cards that the reader explicitly dismissed on this device, but that their server still lists.
 * It has to hear of them, so that the reader's other devices drop them too.
 */
export function findUnreportedCards(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  _asideKeys: ReadonlySet<string>,
  doneKeys: ReadonlySet<string>,
): ClosedCards[] {
  return threads.flatMap(({ environmentId, id: threadId, source }) => {
    const closed = (source?.waitingCards ?? []).filter((card) =>
      doneKeys.has(cardKey(environmentId, threadId, card.id)),
    );
    const newest = closed.at(-1);
    if (newest === undefined) return [];
    return [
      {
        environmentId,
        threadId,
        visitedAt: newest.createdAt,
        cardIds: closed.map((card) => card.id),
      },
    ];
  });
}

/** Every card that waits, by thread: urgent questions, questions, alerts, results, oldest first. */
export function buildCardStack(
  allThreads: ReadonlyArray<EnvironmentThreadShell>,
  asideKeys: ReadonlySet<string>,
  answeredKeys: ReadonlySet<string>,
  nowMs: number = Date.now(),
  delegatedUnderParent: ReadonlySet<string> = NONE,
): CardStack {
  const threads = allThreads.filter((thread) => !speaksToParent(thread, delegatedUnderParent));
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
        name: card.name,
      });
    }
  }
  const quietThreads: EnvironmentThreadShell[] = [];
  for (const thread of threads) {
    if (thread.archivedAt != null || thread.deletedAt != null) continue;
    if (isThreadSettled(thread) || isThreadSnoozed(thread, nowMs)) continue;
    const blocked = blockedAlert(thread);
    if (blocked === null) quietThreads.push(thread);
    else if (
      nowMs - Date.parse(blocked.createdAt) < BLOCKED_LIMIT_MS &&
      !answeredKeys.has(blocked.key)
    )
      items.push(blocked);
  }
  return {
    waiting: groupByThread(items.filter((item) => !asideKeys.has(item.key))),
    aside: groupByThread(items.filter((item) => asideKeys.has(item.key))),
    ...readWork(threads, delegatedUnderParent, nowMs),
    answers: quietThreads
      .filter(
        (thread) =>
          answeredInText(thread) &&
          thread.source.promise == null &&
          !items.some((item) =>
            sameThread(item, { environmentId: thread.environmentId, threadId: thread.id }),
          ),
      )
      .map((thread) => ({
        key: cardKey(thread.environmentId, thread.id, "answer"),
        environmentId: thread.environmentId,
        threadId: thread.id,
        label: roleBadgeFor(thread),
        text: thread.source.latestVisibleMessage?.text.trim() ?? "",
        running: false,
        timing: {
          type: "answered" as const,
          since: thread.latestRun?.completedAt ?? thread.updatedAt,
        },
      }))
      // The arrow ends a turn whose card the reader has closed since.
      .filter(({ text }) => text !== "" && text !== "↑"),
  };
}

/** What the shared rule for sounds needs to know of a card. */
export const ringingCardOf = (item: StackItem): RingingCard & { readonly item: StackItem } => ({
  id: item.key,
  ...(item.name === undefined ? {} : { name: item.name }),
  kind: item.kind === "current" ? "result" : item.kind,
  title: item.summary,
  createdAt: item.createdAt,
  item,
});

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
      const relayed =
        item.senderThreadId === undefined &&
        item.linkedSender === undefined &&
        !item.messageId.startsWith(QUESTION_ANSWER_MESSAGE) &&
        answeredPageNames(item.text).length > 0;
      if (item.createdBy === "user" || relayed) answered = true;
    }
    if (item.type !== "dynamic_tool" || item.status !== "completed") continue;
    const card = htmlRenderFromToolItem(item);
    if (card === undefined) continue;
    return {
      cardId: card.attachmentId,
      title: card.title,
      ...(card.card === undefined ? {} : { name: card.card.name }),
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
    ...(card.name === undefined ? {} : { name: card.name }),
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

/** The stack with a card that left it but that the reader is still on, next to its thread's others. */
export function withHeldCard<Stack extends Pick<CardStack, "waiting" | "aside">>(
  stack: Stack,
  held: StackItem,
): Stack {
  const { waiting, aside } = stack;
  if ([...waiting, ...aside].some((item) => item.key === held.key)) return stack;
  const at = Math.max(
    0,
    waiting.findIndex((item) => sameThread(item, held)),
  );
  return { ...stack, waiting: waiting.toSpliced(at, 0, held) };
}

/**
 * The page that took the place of a held card under its name, and whether it asks the same: then
 * one answer is for both.
 */
export function newerVersionOf(held: StackItem, waiting: readonly StackItem[]) {
  const item = waiting.find(
    (other) =>
      held.name !== undefined &&
      other.name === held.name &&
      other.key !== held.key &&
      sameThread(other, held),
  );
  if (item === undefined) return null;
  const asksTheSame =
    isQuestion(ringingCardOf(item)) &&
    isQuestion(ringingCardOf(held)) &&
    item.summary === held.summary;
  return { item, asksTheSame };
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
const DISMISSED_KEY = "t3:oui-cards-dismissed";
const REOPENED_KEY = "t3:oui-cards-reopened";
const SEEN_LIMIT = 300;
const DISMISSED_LIMIT = 40;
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

/** A page card dismissed from Highlight, kept so the reader can inspect or bring it back. */
export interface DismissedCardRecord {
  readonly key: string;
  readonly cardId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly summary: string;
  readonly kind: "urgent" | "decision" | "alert" | "result" | "current";
  readonly name?: string | undefined;
  readonly createdAt: string;
  readonly dismissedAt: string;
}

const VALID_KINDS = new Set(["urgent", "decision", "alert", "result", "current"]);

function readCardRecords(storageKey: string): readonly DismissedCardRecord[] {
  const raw = readStored(storageKey);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is DismissedCardRecord =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).key === "string" &&
        typeof (entry as Record<string, unknown>).cardId === "string" &&
        typeof (entry as Record<string, unknown>).environmentId === "string" &&
        typeof (entry as Record<string, unknown>).threadId === "string" &&
        typeof (entry as Record<string, unknown>).label === "string" &&
        typeof (entry as Record<string, unknown>).summary === "string" &&
        VALID_KINDS.has(String((entry as Record<string, unknown>).kind)) &&
        typeof (entry as Record<string, unknown>).createdAt === "string" &&
        typeof (entry as Record<string, unknown>).dismissedAt === "string",
    );
  } catch {
    return [];
  }
}

function storeCardRecords(storageKey: string, records: readonly DismissedCardRecord[]) {
  store(storageKey, JSON.stringify(records.slice(0, DISMISSED_LIMIT)));
}

function recordFromItem(item: StackItem, dismissedAt: string): DismissedCardRecord | null {
  if (item.cardId === null) return null;
  return {
    key: item.key,
    cardId: item.cardId,
    environmentId: item.environmentId,
    threadId: item.threadId,
    label: item.label,
    summary: item.summary,
    kind: item.kind,
    ...(item.name === undefined ? {} : { name: item.name }),
    createdAt: item.createdAt,
    dismissedAt,
  };
}

function itemFromRecord(
  record: DismissedCardRecord,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): StackItem | null {
  const thread = threads.find(
    (candidate) =>
      candidate.id === record.threadId &&
      candidate.environmentId === record.environmentId &&
      candidate.deletedAt == null,
  );
  if (thread === undefined) return null;
  return {
    key: record.key,
    cardId: record.cardId,
    environmentId: record.environmentId,
    threadId: record.threadId,
    label: roleBadgeFor(thread),
    summary: record.summary,
    ...(record.name === undefined ? {} : { name: record.name }),
    createdAt: record.createdAt,
    thread,
    kind: record.kind,
  };
}

/** Recently dismissed page cards (newest first), persisted across reloads. */
export const recentDismissedRecordsAtom = Atom.make<readonly DismissedCardRecord[]>(
  readCardRecords(DISMISSED_KEY),
).pipe(Atom.keepAlive, Atom.withLabel("web-card-stack-recent-dismissed"));

/** Recently dismissed non-page cards (permissions, plans, plain alerts) for this session. */
export const sessionDismissedPlainAtom = Atom.make<readonly StackItem[]>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-stack-recent-dismissed-plain"),
);

/** Dismissed cards the reader reopened, kept locally until the server lists them again. */
export const reopenedCardRecordsAtom = Atom.make<readonly DismissedCardRecord[]>(
  readCardRecords(REOPENED_KEY),
).pipe(Atom.keepAlive, Atom.withLabel("web-card-stack-reopened"));

/** Resolves recently dismissed records to live items, skipping cards that are already open again. */
export function buildDismissedStackItems(
  records: readonly DismissedCardRecord[],
  plainItems: readonly StackItem[],
  threads: ReadonlyArray<EnvironmentThreadShell>,
  activeKeys: ReadonlySet<string>,
): StackItem[] {
  const seenKeys = new Set<string>();
  const resolved: StackItem[] = [];
  for (const record of records) {
    if (activeKeys.has(record.key) || seenKeys.has(record.key)) continue;
    const item = itemFromRecord(record, threads);
    if (item === null) continue;
    seenKeys.add(item.key);
    resolved.push(item);
  }
  for (const plain of plainItems) {
    if (activeKeys.has(plain.key) || seenKeys.has(plain.key)) continue;
    const thread = threads.find(
      (candidate) =>
        candidate.id === plain.threadId &&
        candidate.environmentId === plain.environmentId &&
        candidate.deletedAt == null,
    );
    if (thread === undefined) continue;
    seenKeys.add(plain.key);
    resolved.push({ ...plain, thread });
  }
  return resolved;
}

/** Merges locally reopened cards back into the stack until the server includes them again. */
export function withReopenedCards(
  stack: CardStack,
  records: readonly DismissedCardRecord[],
  threads: ReadonlyArray<EnvironmentThreadShell>,
  asideKeys: ReadonlySet<string>,
  answeredKeys: ReadonlySet<string>,
): CardStack {
  if (records.length === 0) return stack;
  const existing = new Set([...stack.waiting, ...stack.aside].map((item) => item.key));
  const extraWaiting: StackItem[] = [];
  const extraAside: StackItem[] = [];
  for (const record of records) {
    if (existing.has(record.key) || answeredKeys.has(record.key)) continue;
    const item = itemFromRecord(record, threads);
    if (item === null || item.thread.archivedAt != null) continue;
    existing.add(item.key);
    if (asideKeys.has(item.key)) extraAside.push(item);
    else extraWaiting.push(item);
  }
  if (extraWaiting.length === 0 && extraAside.length === 0) return stack;
  return {
    ...stack,
    waiting: groupByThread([...stack.waiting, ...extraWaiting]),
    aside: groupByThread([...stack.aside, ...extraAside]),
  };
}

export function recordDismissedCard(item: StackItem, dismissedAt = new Date().toISOString()) {
  forgetReopenedCard(item.key);
  const record = recordFromItem(item, dismissedAt);
  if (record !== null) {
    appAtomRegistry.update(recentDismissedRecordsAtom, (current) => {
      const next = [record, ...current.filter((entry) => entry.key !== record.key)].slice(
        0,
        DISMISSED_LIMIT,
      );
      storeCardRecords(DISMISSED_KEY, next);
      return next;
    });
    return;
  }
  appAtomRegistry.update(sessionDismissedPlainAtom, (current) =>
    [item, ...current.filter((entry) => entry.key !== item.key)].slice(0, DISMISSED_LIMIT),
  );
}

export function forgetReopenedCard(key: string) {
  appAtomRegistry.update(reopenedCardRecordsAtom, (current) => {
    if (!current.some((entry) => entry.key === key)) return current;
    const next = current.filter((entry) => entry.key !== key);
    storeCardRecords(REOPENED_KEY, next);
    return next;
  });
}

export function reopenDismissedCard(item: StackItem) {
  unmarkCardDone(item.key);
  appAtomRegistry.update(recentDismissedRecordsAtom, (current) => {
    if (!current.some((entry) => entry.key === item.key)) return current;
    const next = current.filter((entry) => entry.key !== item.key);
    storeCardRecords(DISMISSED_KEY, next);
    return next;
  });
  appAtomRegistry.update(sessionDismissedPlainAtom, (current) =>
    current.filter((entry) => entry.key !== item.key),
  );
  const record = recordFromItem(item, new Date().toISOString());
  if (record !== null) {
    appAtomRegistry.update(reopenedCardRecordsAtom, (current) => {
      const next = [record, ...current.filter((entry) => entry.key !== record.key)].slice(
        0,
        DISMISSED_LIMIT,
      );
      storeCardRecords(REOPENED_KEY, next);
      return next;
    });
  }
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

/** Answers that did not arrive, by the key of their card, which waits again. */
export const failedAnswersAtom = Atom.make<ReadonlyMap<string, CardAnswer>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-answers-failed"),
);
/** The keys of cards whose answer the server has not confirmed. */
export const unconfirmedCardKeysAtom = Atom.make<ReadonlySet<string>>(NONE).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-answers-unconfirmed"),
);

/** Promises fall due with time alone. */
const nowMinuteAtom = Atom.make((get): number => {
  const read = () => Date.parse(`${minuteTick.getSnapshot()}Z`);
  get.addFinalizer(minuteTick.subscribe(() => get.setSelf(read())));
  return read();
});

export const cardStackAtom = Atom.make((get): CardStack => {
  const threads = get(environmentThreadShells.threadShellsAtom);
  const asideKeys = new Set([...get(ackedNoteIdsAtom), ...get(dismissedDecisionKeysAtom)]);
  const answeredKeys = new Set([...get(dispatchedDecisionKeysAtom), ...get(doneCardKeysAtom)]);
  const listed = buildCardStack(
    threads,
    asideKeys,
    answeredKeys,
    get(nowMinuteAtom),
    get(environmentThreadShells.delegatedUnderParentAtom),
  );
  return withReopenedCards(listed, get(reopenedCardRecordsAtom), threads, asideKeys, answeredKeys);
}).pipe(Atom.withLabel("web-card-stack"));

export const recentDismissedCardsAtom = Atom.make((get): readonly StackItem[] => {
  const stack = get(cardStackAtom);
  const activeKeys = new Set([...stack.waiting, ...stack.aside].map((item) => item.key));
  return buildDismissedStackItems(
    get(recentDismissedRecordsAtom),
    get(sessionDismissedPlainAtom),
    get(environmentThreadShells.threadShellsAtom),
    activeKeys,
  );
}).pipe(Atom.withLabel("web-card-stack-dismissed-items"));

export const unreportedCardsAtom = Atom.make((get) =>
  findUnreportedCards(
    get(environmentThreadShells.threadShellsAtom),
    new Set([...get(ackedNoteIdsAtom), ...get(dismissedDecisionKeysAtom)]),
    get(doneCardKeysAtom),
  ),
).pipe(Atom.withLabel("web-card-stack-unreported"));

function setCardMode(on: boolean) {
  appAtomRegistry.set(cardModeAtom, on);
  store(CARD_MODE_KEY, on ? "on" : "off");
}

/** How the shown card came up, for its motion. */
export type StackMove = "open" | "next" | "previous" | "advance";
let lastMove: StackMove = "open";
export const readStackMove = () => lastMove;
let advancedAt = -Infinity;
/** A second Enter so soon was for the card before: the next one comes up faster than a double press. */
export const hasJustAdvanced = () => performance.now() - advancedAt < 400;

export function showStackKey(key: string | null, move: StackMove) {
  lastMove = move;
  if (move === "advance") advancedAt = performance.now();
  appAtomRegistry.set(shownStackKeyAtom, key);
}

/** The message to Optimus is in front; the card that was there comes back after it. */
export const composingAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-stack-composing"),
);

export const OPTIMUS_KEY = "optimus";
/** The text in his field. Its images are under OPTIMUS_KEY. */
export const optimusTextAtom = Atom.make("").pipe(
  Atom.keepAlive,
  Atom.withLabel("web-optimus-text"),
);
/** Messages to Optimus that did not arrive. The first is back in the field once that is empty. */
export const failedMessagesAtom = Atom.make<{
  readonly inField: CardAnswer | null;
  readonly next: readonly CardAnswer[];
}>({ inField: null, next: [] }).pipe(Atom.keepAlive, Atom.withLabel("web-optimus-failed"));

export function openOptimus() {
  setCardMode(true);
  appAtomRegistry.set(composingAtom, true);
  appAtomRegistry.set(decisionOverlayOpenAtom, true);
}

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

/** A page of the chat was in view. */
export function markCardSeen(threadRef: ScopedThreadRef, cardId: string) {
  markStackKeySeen(cardKey(threadRef.environmentId, threadRef.threadId, cardId));
}

/** A result that has not yet been marked seen (clears the unread dot once viewed). */
export const isUnseenResult = (
  { waiting }: Pick<CardStack, "waiting">,
  threadRef: ScopedThreadRef,
  cardId: string,
  seen: ReadonlySet<string> = NONE,
) => {
  const key = cardKey(threadRef.environmentId, threadRef.threadId, cardId);
  return !seen.has(key) && waiting.some((item) => item.key === key && item.kind === "result");
};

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
/** Mod+1 to Mod+9 over a card: jump to that card in the stack, never a sidebar thread. */
export const cardJumpIndex = (
  key: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform),
): number | null => {
  const mod = mac ? key.metaKey && !key.ctrlKey : key.ctrlKey && !key.metaKey;
  if (!mod || key.shiftKey || key.altKey) return null;
  const place = /^Digit([1-9])$/.exec(key.code)?.[1];
  return place === undefined ? null : Number(place) - 1;
};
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
