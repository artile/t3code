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
import type { CosmosPromise } from "@t3tools/contracts/cosmosConsole";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import {
  FAILURE_GRACE_MS,
  hasGoneSilent,
  isQuestion,
  type RingingCard,
} from "@t3tools/shared/cardAlerts";
import { answeredPageNames, QUESTION_ANSWER_MESSAGE } from "@t3tools/shared/cardSignature";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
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
} from "./cosmosDecisions";
import { dropWorkLabel, openWorkKey, silentWork } from "@t3tools/shared/openWork";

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
  /** Idle, but the agent promised to come back. */
  readonly later: readonly WorkingThread[];
  /** Plain-text answers to the reader's own messages, which made no card and so no sound. */
  readonly answers: readonly WorkingThread[];
}

const KIND_RANK = { urgent: 0, decision: 1, alert: 2, result: 3, current: 4 } as const;
const NONE: ReadonlySet<string> = new Set();
const OPEN_WORK_NAMES = 3;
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
    const openWork = (thread.source?.openWorkItems ?? []).filter(
      (item) => item.silentAt === undefined,
    );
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
    } else if (openWork.length > 0) {
      const names = openWork.slice(0, OPEN_WORK_NAMES).map((item) => item.title);
      const more = openWork.length - names.length;
      later.push({
        ...row,
        text: `Чекає: ${names.join(", ")}${more > 0 ? ` і ще ${more}` : ""}`,
        since: openWork[0]!.askedAt,
      });
    } else if (promise !== null && !isOverdue(thread, promise, nowMs)) {
      later.push({ ...row, text: promise.text, since: promise.createdAt });
    }
  }
  return { working: [...running, ...waiting], later };
}

const isOverdue = (thread: EnvironmentThreadShell, promise: CosmosPromise, nowMs: number) =>
  hasGoneSilent(
    {
      promise,
      working: isThreadActivelyRunning(thread),
    },
    nowMs,
  );

const SILENT_BECAUSE = {
  stopped: "зупинився без звіту",
  late: "не прислав звіт вчасно",
  unreachable: "не відповідає: немає зв'язку з його машиною",
} as const;

/** Work that nobody answered for. T3 told the agent that sent it, and the agent did nothing. */
function silentWorkAlerts(thread: EnvironmentThreadShell): StackItem[] {
  if (thread.archivedAt != null || thread.deletedAt != null) return [];
  return silentWork(thread.source?.openWorkItems).map((item) =>
    plainAlert(thread, {
      id: `silent:${openWorkKey(item)}:${item.silentAt}`,
      createdAt: item.silentAt!,
      title: "Агент замовк",
      summary: `Агент замовк: ${item.title}`,
      body: `«${item.title}» ${SILENT_BECAUSE[item.wokenFor ?? "stopped"]}. T3 розбудив «${thread.title}», який дав цю роботу, але той нічого не зробив.`,
      nextActions: [
        {
          id: "resume",
          label: `Розберися з «${item.title}»: доведи до кінця і покажи результат`,
          recommended: true,
        },
        { id: "drop", label: dropWorkLabel(item.title) },
      ],
    }),
  );
}

/** Agents that did not come back when they said: only the reader can notice. */
function readSilent(threads: ReadonlyArray<EnvironmentThreadShell>, nowMs: number): StackItem[] {
  const silent: StackItem[] = [];
  for (const thread of threads) {
    silent.push(...silentWorkAlerts(thread));
    const promise = thread.source?.promise;
    if (!promise || thread.archivedAt != null || thread.deletedAt != null) continue;
    if (isThreadSettled(thread) || isThreadSnoozed(thread, nowMs)) continue;
    if (!isOverdue(thread, promise, nowMs)) continue;
    silent.push(
      plainAlert(thread, {
        id: `silent:${promise.createdAt}`,
        // It is news from the moment it fell due.
        createdAt: promise.dueAt,
        title: "Агент замовк",
        summary: `Агент замовк: ${promise.text}`,
        body: `Він обіцяв повернутися: «${promise.text.replace(/\.$/, "")}». Час минув, картки немає, агент не працює.`,
        nextActions: [
          {
            id: "resume",
            label: "Перевір роботу, доведи до кінця і покажи результат",
            recommended: true,
          },
          { id: "drop", label: "Уже не треба: зупини роботу і закрий тред" },
        ],
      }),
    );
  }
  return silent;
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

/** A result the reader saw leaves the stack, unless they put it aside to come back to it. */
const hasLeft = (
  item: Pick<StackItem, "key" | "kind" | "cardId">,
  asideKeys: ReadonlySet<string>,
  leftKeys: ReadonlySet<string>,
) =>
  item.cardId !== null &&
  (item.kind === "result" || item.kind === "current") &&
  leftKeys.has(item.key) &&
  !asideKeys.has(item.key);

export interface ClosedCards {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The newest of the cards: closing them is a visit to the thread up to there. */
  readonly visitedAt: string;
  readonly cardIds: readonly string[];
}

/**
 * The cards that the reader is through with on this device, but that their server still lists. It
 * has to hear of them, so that the reader's other devices drop them too.
 */
export function findUnreportedCards(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  asideKeys: ReadonlySet<string>,
  doneKeys: ReadonlySet<string>,
  leftKeys: ReadonlySet<string>,
): ClosedCards[] {
  return threads.flatMap(({ environmentId, id: threadId, source }) => {
    const closed = (source?.waitingCards ?? []).filter((card) => {
      const key = cardKey(environmentId, threadId, card.id);
      return (
        doneKeys.has(key) || hasLeft({ key, kind: card.kind, cardId: card.id }, asideKeys, leftKeys)
      );
    });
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
  /** Seen, and no more in front: a result needs nothing else from the reader. */
  leftKeys: ReadonlySet<string> = NONE,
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
  items.push(...readSilent(threads, nowMs).filter((item) => !answeredKeys.has(item.key)));
  const open = items.filter((item) => !hasLeft(item, asideKeys, leftKeys));
  return {
    waiting: groupByThread(open.filter((item) => !asideKeys.has(item.key))),
    aside: groupByThread(open.filter((item) => asideKeys.has(item.key))),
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
        since: thread.latestRun?.completedAt ?? thread.updatedAt,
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

/**
 * The cards seen here, without the one in front: that one stays until the reader moves on. A card
 * with an answer on the way is not through yet, for the server can refuse the answer.
 */
export const leftStackKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const seen = get(seenStackKeysAtom);
  const front = get(decisionOverlayOpenAtom) ? get(shownStackKeyAtom) : null;
  const unconfirmed = get(unconfirmedCardKeysAtom);
  const failed = get(failedAnswersAtom);
  return new Set(
    [...seen].filter((key) => key !== front && !unconfirmed.has(key) && !failed.has(key)),
  );
}).pipe(Atom.withLabel("web-card-stack-left"));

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
    get(leftStackKeysAtom),
  ),
).pipe(Atom.withLabel("web-card-stack"));

export const unreportedCardsAtom = Atom.make((get) =>
  findUnreportedCards(
    get(environmentThreadShells.threadShellsAtom),
    new Set([...get(ackedNoteIdsAtom), ...get(dismissedDecisionKeysAtom)]),
    get(doneCardKeysAtom),
    get(leftStackKeysAtom),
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

/** A result that leaves the stack once the reader saw it in the chat. */
export const isUnseenResult = (
  { waiting }: Pick<CardStack, "waiting">,
  threadRef: ScopedThreadRef,
  cardId: string,
) => {
  const key = cardKey(threadRef.environmentId, threadRef.threadId, cardId);
  return waiting.some((item) => item.key === key && item.kind === "result");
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
