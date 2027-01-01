/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card stack is intentionally authored in Ukrainian */
import {
  confirmCardEdits,
  editCard,
  splitCardQueue,
  readCardEdits,
  withCardEdits,
  type CardEdit,
  type CardEdits,
} from "@t3tools/client-runtime/card-edits";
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
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import {
  CARD_KIND_RANK,
  CARD_TIER_RANK,
  cardBucketOf,
  compareClosedAtDesc,
  sortCardsCanonical,
  sortClosedCardsDesc,
  type CardTier,
  type CardPriorityKind,
} from "@t3tools/shared/cardPriority";
import { FAILURE_GRACE_MS, isQuestion, type RingingCard } from "@t3tools/shared/cardAlerts";
import { isFrontThreadPinOrderKey } from "@t3tools/shared/pinOrderKey";
import {
  ANSWER_SIGNATURE,
  answeredPageNames,
  type NamedPage,
  QUESTION_ANSWER_MESSAGE,
} from "@t3tools/shared/cardSignature";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { isMacPlatform } from "@t3tools/shared/keybindings";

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
  unmarkCardDone,
  unmarkDecisionDispatched,
  roleBadgeFor,
} from "./cosmosDecisions";
import { isStalledWork, openWorkKey } from "@t3tools/shared/openWork";
import { describeWait, type WorkTiming } from "./workWaits";

interface CardMetadata {
  /** CRD number in Cosmohub. cardId on StackItem is the local HTML attachment. */
  readonly hubCardId?: string | undefined;
  readonly tier?: CardTier | undefined;
  readonly tierOverride?: CardTier | undefined;
  readonly ticketId?: string | undefined;
  readonly seenAt?: number | undefined;
  readonly status?: "open" | "aside" | undefined;
}

interface StackItemBase extends CardMetadata {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly thread: EnvironmentThreadShell;
  /** The agent's name for the card: one shown again under it takes the place of the old one. */
  readonly name?: string | undefined;
  /** Exact card name verified by the server for `(cardId, name)` via `waitingCards` or `runId === null`. */
  readonly serverVerifiedName?: string | undefined;
  /** How long T3 may still set it right by itself; it rings after that. */
  readonly graceMs?: number;
}
export type StackItem = StackItemBase &
  (
    | {
        /** The page the agent showed. */
        readonly cardId: string;
        /** `current`: the open thread's last page, which the server does not count as waiting. */
        readonly kind: CardPriorityKind;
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

const NONE: ReadonlySet<string> = new Set();
const isPage = (id: string) => id.endsWith("-html");
export const cardKey = (environmentId: EnvironmentId, threadId: ThreadId, cardId: string) =>
  `${environmentId}:${threadId}:${cardId}`;

export const sameThread = (
  a: Pick<StackItem, "environmentId" | "threadId">,
  b: Pick<StackItem, "environmentId" | "threadId">,
) => a.threadId === b.threadId && a.environmentId === b.environmentId;

export type StackGroupScope = "waiting" | "aside";

export const threadGroupKey = (item: Pick<StackItem, "environmentId" | "threadId">) =>
  `${item.environmentId}:${item.threadId}`;
export const stackGroupKey = (item: StackItem) => `${cardBucketOf(item)}:${threadGroupKey(item)}`;

export const collapsedGroupId = (scope: StackGroupScope, groupKey: string) =>
  `${scope}:${groupKey}`;

export interface StackGroup<T> {
  readonly groupKey: string;
  readonly items: readonly T[];
}

/** Groups items by key while preserving the order of each group's first appearance. */
export function groupStackItems<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): StackGroup<T>[] {
  const groups = Map.groupBy(items, keyOf);
  return [...groups.entries()].map(([groupKey, grouped]) => ({ groupKey, items: grouped }));
}

/** Only multi-card groups have a collapsible header; a single card always stays visible. */
export function isStackGroupCollapsed(
  scope: StackGroupScope,
  group: Pick<StackGroup<unknown>, "groupKey" | "items">,
  collapsed: ReadonlySet<string>,
): boolean {
  return group.items.length > 1 && collapsed.has(collapsedGroupId(scope, group.groupKey));
}

export function visibleGroupItems<T>(
  groups: readonly StackGroup<T>[],
  scope: StackGroupScope,
  collapsed: ReadonlySet<string>,
): T[] {
  return groups.flatMap((group) =>
    isStackGroupCollapsed(scope, group, collapsed) ? [] : group.items,
  );
}

/**
 * Whether closing this card also settles its thread: only the thread's last card does, and not while
 * the agent works. T3 refuses to settle a working thread, and its next cards are still to come.
 */
export const settlesThread = (
  item: StackItem,
  { waiting, aside }: Pick<CardStack, "waiting" | "aside">,
) =>
  !isThreadActivelyRunning(item.thread) &&
  !isFrontThreadPinOrderKey(item.thread.pinOrderKey) &&
  ![...waiting, ...aside].some((other) => other.key !== item.key && sameThread(other, item));

/**
 * Whether putting this card aside also snoozes its thread, until the reader brings the card back:
 * only the thread's last waiting page does, and not while the agent works, since its next card
 * would come to a snoozed thread.
 */
export const snoozesThread = (item: StackItem, { waiting }: Pick<CardStack, "waiting">) =>
  item.cardId !== null &&
  !isThreadActivelyRunning(item.thread) &&
  !isFrontThreadPinOrderKey(item.thread.pinOrderKey) &&
  !waiting.some((other) => other.key !== item.key && sameThread(other, item));

export interface WorkingThread {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId?: ProjectId | undefined;
  readonly label: string;
  readonly threadTitle?: string | undefined;
  readonly model?: string | undefined;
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
  // T3 goes on by itself when the usage limit resets, or routes the failure to front-thread.
  if (
    !failed ||
    thread.source?.limitRecovery?.autoResume === true ||
    thread.source?.errorRoutedToFront === true
  )
    return null;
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
      projectId: thread.projectId,
      label,
      threadTitle: thread.title,
      ...(thread.modelSelection?.model === undefined ? {} : { model: thread.modelSelection.model }),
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

/** Group sibling cards only after separating the waiting and aside queues. */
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
    if (
      isThreadSnoozed(thread, nowMs) &&
      !cards.some((card) => card.status === "aside" || asideKeys.has(keyOf(card.id)))
    )
      continue;
    for (const card of cards) {
      const key = keyOf(card.id);
      if (answeredKeys.has(key)) continue;
      items.push({
        key,
        cardId: card.id,
        hubCardId: card.cardId,
        tier: card.tier,
        tierOverride: card.tierOverride,
        ticketId: card.ticketId,
        seenAt: card.seenAt,
        status: card.status,
        environmentId: thread.environmentId,
        threadId: thread.id,
        label: roleBadgeFor(thread),
        summary: card.title,
        createdAt: card.createdAt,
        thread,
        kind: card.kind,
        name: card.name,
        ...(card.name === undefined ? {} : { serverVerifiedName: card.name }),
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
    ...splitCardQueue(items, asideKeys),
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
        projectId: thread.projectId,
        label: roleBadgeFor(thread),
        threadTitle: thread.title,
        ...(thread.modelSelection?.model === undefined
          ? {}
          : { model: thread.modelSelection.model }),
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
 * The stack with the open thread's last card in it, first, when an older server does not list
 * waiting cards one by one. A server that sends `waitingCards` (even `[]`) is authoritative: never
 * re-inject a card it already dropped as answered or closed on another device.
 */
export function withCurrentCard(
  listed: CardStack,
  current: StackItem | null,
  answered: boolean,
  asideKeys: ReadonlySet<string>,
): CardStack {
  if (current === null) return listed;
  if (current.thread.source?.waitingCards !== undefined) return listed;
  const all = [...listed.waiting, ...listed.aside];
  const others = (items: readonly StackItem[]) => items.filter((item) => item.key !== current.key);
  if (answered) return { ...listed, waiting: others(listed.waiting), aside: others(listed.aside) };
  if (all.some((item) => item.key === current.key)) return listed;
  return asideKeys.has(current.key)
    ? { ...listed, aside: [current, ...listed.aside] }
    : { ...listed, waiting: [current, ...listed.waiting] };
}

/**
 * Keeps the front card in view after it leaves the server's stack only while the reader has unsent
 * local picks, text, or images in it on this device. A card closed elsewhere with no local input
 * drops immediately so it never hangs in the queue.
 */
export function shouldHoldFrontCard(input: {
  readonly front: StackItem | null;
  readonly shownKey: string | null;
  readonly answeredKeys: ReadonlySet<string>;
  readonly doneKeys: ReadonlySet<string>;
  readonly hasLocalInput: boolean;
}): boolean {
  const { front, shownKey, answeredKeys, doneKeys, hasLocalInput } = input;
  return (
    front !== null &&
    front.key === shownKey &&
    !answeredKeys.has(front.key) &&
    !doneKeys.has(front.key) &&
    hasLocalInput
  );
}

export interface RemotelyClosedCard {
  readonly item: StackItem;
  readonly reason: ClosedCardReason;
  readonly closedAt: string;
}

function isoOf(value: DateTime.Utc | string | null | undefined): string | null {
  if (value == null) return null;
  return typeof value === "string" ? value : DateTime.formatIso(value);
}

/**
 * Page cards that left the active stack because the server answered, dismissed, or settled them
 * elsewhere (for example from Optimus Desk PWA), excluding local actions, snoozed/archived/deleted
 * threads, cards the server still lists, and cards replaced by a newer version under the same name.
 */
export function findRemotelyClosedCards(input: {
  readonly previousItems: ReadonlyMap<string, StackItem>;
  readonly currentItems: readonly StackItem[];
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly answeredKeys: ReadonlySet<string>;
  readonly doneKeys: ReadonlySet<string>;
  readonly recordedKeys: ReadonlySet<string>;
  readonly nowIso: string;
}): RemotelyClosedCard[] {
  const currentKeys = new Set(input.currentItems.map((item) => item.key));
  const threadsByGroup = new Map(
    input.threads.map((thread) => [
      threadGroupKey({ environmentId: thread.environmentId, threadId: thread.id }),
      thread,
    ]),
  );
  const closed: RemotelyClosedCard[] = [];
  for (const [key, prev] of input.previousItems) {
    if (prev.cardId === null) continue;
    if (currentKeys.has(key)) continue;
    if (input.answeredKeys.has(key) || input.doneKeys.has(key) || input.recordedKeys.has(key)) {
      continue;
    }
    const nextThread = threadsByGroup.get(threadGroupKey(prev));
    if (nextThread === undefined || nextThread.deletedAt != null || nextThread.archivedAt != null) {
      continue;
    }
    if (nextThread.source?.waitingCards?.some((card) => card.id === prev.cardId)) continue;
    if (newerVersionOf(prev, input.currentItems) !== null) continue;

    const prevAuthored = isoOf(
      prev.thread.source?.latestUserAuthoredMessageAt !== undefined
        ? prev.thread.source.latestUserAuthoredMessageAt
        : prev.thread.source?.latestUserMessageAt,
    );
    const nextAuthored = isoOf(
      nextThread.source?.latestUserAuthoredMessageAt !== undefined
        ? nextThread.source.latestUserAuthoredMessageAt
        : nextThread.source?.latestUserMessageAt,
    );
    const answeredRemotely =
      nextAuthored !== null && nextAuthored > prev.createdAt && nextAuthored !== prevAuthored;
    closed.push({
      item: { ...prev, thread: nextThread },
      reason: answeredRemotely ? "answered" : "dismissed",
      closedAt: answeredRemotely ? nextAuthored : input.nowIso,
    });
  }
  return closed;
}

/**
 * Drops local optimistic answer/done keys once the server's authoritative `waitingCards` confirms
 * those page cards are no longer waiting. Keeps reopened cards from staying hidden on the device
 * that originally closed them.
 */
export function pruneConfirmedLocalKeys(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  unconfirmedKeys: ReadonlySet<string> = NONE,
): void {
  const byGroup = new Map(
    threads.map((thread) => [
      threadGroupKey({ environmentId: thread.environmentId, threadId: thread.id }),
      thread,
    ]),
  );
  const confirmedGone = (key: string): boolean => {
    if (unconfirmedKeys.has(key)) return false;
    const lastColon = key.lastIndexOf(":");
    if (lastColon <= 0) return false;
    const cardId = key.slice(lastColon + 1);
    if (!isPage(cardId)) return false;
    const thread = byGroup.get(key.slice(0, lastColon));
    if (thread === undefined || thread.source?.waitingCards === undefined) return false;
    return !thread.source.waitingCards.some((card) => card.id === cardId);
  };
  for (const key of appAtomRegistry.get(doneCardKeysAtom)) {
    if (confirmedGone(key)) unmarkCardDone(key);
  }
  for (const key of appAtomRegistry.get(dispatchedDecisionKeysAtom)) {
    if (confirmedGone(key)) unmarkDecisionDispatched(key);
  }
}

/** The stack with a card that left it but that the reader is still on, next to its thread's others. */
export function withHeldCard<Stack extends Pick<CardStack, "waiting" | "aside">>(
  stack: Stack,
  held: StackItem,
): Stack {
  const { waiting, aside } = stack;
  if ([...waiting, ...aside].some((item) => item.key === held.key)) return stack;
  return { ...stack, waiting: sortCardsCanonical([...waiting, held]) };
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

const SIGNATURE_LINE = /^[ \t]*— зі сторінки (\S+)[ \t]*$/m;
const SIGNATURE_LINES_GLOBAL = /^[ \t]*— зі сторінки \S+[ \t]*$/gm;

/** Extracts the exact `— зі сторінки <name>` / `— зі сторінки <name>--<code>` footer line. */
export function extractCardSignature(text: string): {
  readonly signature: string | undefined;
  readonly name: string | undefined;
  readonly body: string;
} {
  const match = SIGNATURE_LINE.exec(text);
  const name = match?.[1];
  const signature = name === undefined ? undefined : `${ANSWER_SIGNATURE}${name}`;
  const body = text.replace(SIGNATURE_LINES_GLOBAL, "").trim();
  return { signature, name, body };
}

/**
 * Formats a superseding message when the reader changes a decision on a closed card. Preserves the
 * exact `— зі сторінки <name>` / `<name>--<code>` footer line unaltered for PolicyGate.
 */
export function formatRevisedDecisionMessage(input: {
  readonly cardTitle: string;
  readonly cardName?: string | undefined;
  readonly previousReason: ClosedCardReason;
  readonly previousAnswer?: string | undefined;
  readonly previousSignature?: string | undefined;
  readonly newAnswerText: string;
}): string {
  const next = extractCardSignature(input.newAnswerText);
  const prev = input.previousAnswer ? extractCardSignature(input.previousAnswer) : null;
  const footer =
    next.signature ??
    input.previousSignature ??
    prev?.signature ??
    (input.cardName ? `${ANSWER_SIGNATURE}${input.cardName}` : undefined);
  const nameLabel = next.name ?? prev?.name ?? input.cardName;
  const header = nameLabel
    ? `Зміна рішення щодо закритої картки «${input.cardTitle}» (${nameLabel}). Це повідомлення замінює попереднє рішення.`
    : `Зміна рішення щодо закритої картки «${input.cardTitle}». Це повідомлення замінює попереднє рішення.`;
  const oldLine =
    prev && prev.body.length > 0
      ? `Попереднє рішення:\n${prev.body}`
      : input.previousReason === "dismissed"
        ? "Попередній стан: картку було закрито без відповіді."
        : "Попереднє рішення: (не зафіксовано)";
  const newLine = `Нове рішення:\n${next.body || input.newAnswerText.trim()}`;
  const honestyNote =
    "Перевір, що вже виконано, а що ще можна скасувати або змінити, і чесно напиши, що змінено, а що вже неможливо відкотити.";
  const parts = [header, newLine, oldLine, honestyNote];
  if (footer !== undefined) parts.push(footer);
  return parts.join("\n\n");
}

/**
 * Closed (answered or explicitly dismissed) cards found in a loaded thread's visible timeline,
 * newest first. Used to surface prior decisions across local and linked environments.
 */
export function selectClosedThreadCards(
  rows: ReadonlyArray<ThreadStructureVisibleTurnItem>,
  thread: EnvironmentThreadShell,
  closedCardIds: ReadonlyArray<string> | undefined,
): ClosedCardRecord[] {
  const closedSet = new Set(closedCardIds ?? []);
  const readerMessages: Array<{
    readonly index: number;
    readonly text: string;
    readonly sentAt: string;
    readonly signedName: string | undefined;
  }> = [];
  for (let index = 0; index < rows.length; index += 1) {
    const { item } = rows[index]!;
    if (item.type !== "user_message") continue;
    const relayed = item.senderThreadId === undefined && /^\s*— зі сторінки \S/m.test(item.text);
    if (item.createdBy !== "user" && !relayed) continue;
    const { name } = extractCardSignature(item.text);
    readerMessages.push({
      index,
      text: item.text,
      sentAt: DateTime.formatIso(item.updatedAt),
      signedName: name,
    });
  }
  const seenKeys = new Set<string>();
  const records: ClosedCardRecord[] = [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { item } = rows[index]!;
    if (item.type !== "dynamic_tool" || item.status !== "completed") continue;
    const card = htmlRenderFromToolItem(item);
    if (card === undefined) continue;
    const key = cardKey(thread.environmentId, thread.id, card.attachmentId);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const cardName = card.card?.name;
    const matchingAnswer = readerMessages.findLast(
      (message) =>
        message.index > index && (cardName !== undefined ? message.signedName === cardName : true),
    );
    const createdAt = DateTime.formatIso(item.updatedAt);
    const kind = card.card?.asks ?? "result";
    if (matchingAnswer !== undefined) {
      const { signature, body } = extractCardSignature(matchingAnswer.text);
      records.push({
        key,
        cardId: card.attachmentId,
        environmentId: thread.environmentId,
        threadId: thread.id,
        label: roleBadgeFor(thread),
        summary: card.title,
        kind,
        ...(cardName === undefined ? {} : { name: cardName }),
        createdAt,
        closedAt: matchingAnswer.sentAt,
        reason: "answered",
        answerText: body || matchingAnswer.text.trim(),
        ...(signature === undefined ? {} : { signature }),
        ...(item.runId === null && cardName !== undefined ? { serverVerified: true } : {}),
      });
    } else if (closedSet.has(card.attachmentId)) {
      records.push({
        key,
        cardId: card.attachmentId,
        environmentId: thread.environmentId,
        threadId: thread.id,
        label: roleBadgeFor(thread),
        summary: card.title,
        kind,
        ...(cardName === undefined ? {} : { name: cardName }),
        createdAt,
        closedAt: createdAt,
        reason: "dismissed",
        ...(item.runId === null && cardName !== undefined ? { serverVerified: true } : {}),
      });
    }
  }
  return records;
}

const CARD_MODE_KEY = "t3:oui-card-mode";
const SEEN_KEY = "t3:oui-cards-seen";
const CLOSED_KEY = "t3:oui-cards-closed";
const CLOSED_OVERFLOW_KEY = "t3:oui-cards-closed-overflow";
const LEGACY_DISMISSED_KEY = "t3:oui-cards-dismissed";
const REOPENED_KEY = "t3:oui-cards-reopened";
const COLLAPSED_GROUPS_KEY = "t3:oui-collapsed-groups";
const SEEN_LIMIT = 300;
const CLOSED_LIMIT = 80;
const COLLAPSED_GROUPS_LIMIT = 200;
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
function readStoredNonNegativeInt(key: string): number {
  const raw = readStored(key);
  if (raw === null) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

export type ClosedCardReason = "answered" | "dismissed";

/** A page card closed from Highlight or chat, kept so the reader can inspect, revise, or reopen it. */
export interface ClosedCardRecord extends CardMetadata {
  readonly key: string;
  readonly cardId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly summary: string;
  readonly kind: CardPriorityKind;
  readonly name?: string | undefined;
  readonly createdAt: string;
  readonly closedAt: string;
  readonly reason: ClosedCardReason;
  readonly answerText?: string | undefined;
  readonly signature?: string | undefined;
  /** True when the server confirmed `(cardId, name)` via `waitingCards` or `runId === null`. */
  readonly serverVerified?: boolean | undefined;
}

/** A resolved closed card shown in Highlight's «Закриті» tab. */
export interface ClosedStackItem {
  readonly item: StackItem;
  readonly closedAt: string;
  readonly reason: ClosedCardReason;
  readonly answerText?: string | undefined;
  readonly signature?: string | undefined;
  /** True when the server confirmed `(cardId, name)` via `waitingCards` or `runId === null`. */
  readonly serverVerified?: boolean | undefined;
}

const isTier = (value: unknown): value is CardTier =>
  typeof value === "string" && Object.hasOwn(CARD_TIER_RANK, value);

function cardMetadata(item: CardMetadata): CardMetadata {
  return {
    hubCardId: item.hubCardId,
    ticketId: item.ticketId,
    tier: item.tier,
    tierOverride: item.tierOverride,
    seenAt: item.seenAt,
  };
}

const VALID_KINDS = new Set(Object.keys(CARD_KIND_RANK));

function parseCardRecords(raw: string | null): ClosedCardRecord[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ClosedCardRecord[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const rec = entry as Record<string, unknown>;
      const closedAt =
        typeof rec.closedAt === "string"
          ? rec.closedAt
          : typeof rec.dismissedAt === "string"
            ? rec.dismissedAt
            : null;
      if (
        typeof rec.key !== "string" ||
        typeof rec.cardId !== "string" ||
        typeof rec.environmentId !== "string" ||
        typeof rec.threadId !== "string" ||
        typeof rec.label !== "string" ||
        typeof rec.summary !== "string" ||
        !VALID_KINDS.has(String(rec.kind)) ||
        typeof rec.createdAt !== "string" ||
        closedAt === null
      )
        continue;
      const reason: ClosedCardReason = rec.reason === "answered" ? "answered" : "dismissed";
      out.push({
        key: rec.key,
        cardId: rec.cardId,
        hubCardId: typeof rec.hubCardId === "string" ? rec.hubCardId : undefined,
        ticketId: typeof rec.ticketId === "string" ? rec.ticketId : undefined,
        tier: isTier(rec.tier) ? rec.tier : undefined,
        tierOverride: isTier(rec.tierOverride) ? rec.tierOverride : undefined,
        seenAt: typeof rec.seenAt === "number" ? rec.seenAt : undefined,
        environmentId: rec.environmentId as EnvironmentId,
        threadId: rec.threadId as ThreadId,
        label: rec.label,
        summary: rec.summary,
        kind: rec.kind as ClosedCardRecord["kind"],
        ...(typeof rec.name === "string" ? { name: rec.name } : {}),
        createdAt: rec.createdAt,
        closedAt,
        reason,
        ...(typeof rec.answerText === "string" ? { answerText: rec.answerText } : {}),
        ...(typeof rec.signature === "string" ? { signature: rec.signature } : {}),
        ...(rec.serverVerified === true ? { serverVerified: true } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function readInitialClosedRecords(): readonly ClosedCardRecord[] {
  const current = parseCardRecords(readStored(CLOSED_KEY));
  const legacy = parseCardRecords(readStored(LEGACY_DISMISSED_KEY));
  if (legacy.length === 0) return sortClosedCardsDesc(current).slice(0, CLOSED_LIMIT);
  const seenKeys = new Set(current.map((entry) => entry.key));
  return sortClosedCardsDesc([
    ...current,
    ...legacy.filter((entry) => !seenKeys.has(entry.key)),
  ]).slice(0, CLOSED_LIMIT);
}

function storeCardRecords(storageKey: string, records: readonly ClosedCardRecord[]) {
  store(storageKey, JSON.stringify(records.slice(0, CLOSED_LIMIT)));
}

function recordFromItem(
  item: StackItem,
  info: {
    readonly reason: ClosedCardReason;
    readonly closedAt: string;
    readonly answerText?: string | undefined;
    readonly signature?: string | undefined;
    readonly serverVerified?: boolean | undefined;
  },
): ClosedCardRecord | null {
  if (item.cardId === null) return null;
  const extracted =
    info.answerText !== undefined ? extractCardSignature(info.answerText) : undefined;
  const name = item.name ?? extracted?.name;
  const signature =
    info.signature ?? extracted?.signature ?? (name ? `${ANSWER_SIGNATURE}${name}` : undefined);
  const answerText = extracted ? extracted.body || info.answerText?.trim() : info.answerText;
  const serverVerified =
    name !== undefined &&
    (info.serverVerified === true ||
      item.serverVerifiedName === name ||
      item.thread.source?.waitingCards?.some(
        (card) => card.id === item.cardId && card.name === name,
      ) === true);
  return {
    key: item.key,
    cardId: item.cardId,
    ...cardMetadata(item),
    environmentId: item.environmentId,
    threadId: item.threadId,
    label: item.label,
    summary: item.summary,
    kind: item.kind,
    ...(name === undefined ? {} : { name }),
    createdAt: item.createdAt,
    closedAt: info.closedAt,
    reason: info.reason,
    ...(answerText === undefined || answerText === "" ? {} : { answerText }),
    ...(signature === undefined ? {} : { signature }),
    ...(serverVerified ? { serverVerified: true } : {}),
  };
}

function itemFromRecord(
  record: ClosedCardRecord,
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
    ...cardMetadata(record),
    environmentId: record.environmentId,
    threadId: record.threadId,
    label: roleBadgeFor(thread),
    summary: record.summary,
    ...(record.name === undefined ? {} : { name: record.name }),
    ...(record.serverVerified === true && record.name !== undefined
      ? { serverVerifiedName: record.name }
      : {}),
    createdAt: record.createdAt,
    thread,
    kind: record.kind,
  };
}

/** Recently answered and dismissed page cards (newest first), persisted across reloads. */
export const recentClosedRecordsAtom = Atom.make<readonly ClosedCardRecord[]>(
  readInitialClosedRecords(),
).pipe(Atom.keepAlive, Atom.withLabel("web-card-stack-recent-closed"));

/** Count of closed page cards evicted beyond CLOSED_LIMIT (fallback when server count is absent). */
export const closedOverflowCountAtom = Atom.make<number>(
  readStoredNonNegativeInt(CLOSED_OVERFLOW_KEY),
).pipe(Atom.keepAlive, Atom.withLabel("web-card-stack-closed-overflow"));

function addClosedOverflow(evicted: number) {
  if (evicted <= 0) return;
  appAtomRegistry.update(closedOverflowCountAtom, (current) => {
    const next = current + evicted;
    store(CLOSED_OVERFLOW_KEY, String(next));
    return next;
  });
}

/** Recently closed non-page cards (permissions, plans, plain alerts) for this session. */
export const sessionClosedPlainAtom = Atom.make<readonly ClosedStackItem[]>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-stack-recent-closed-plain"),
);

/** Closed cards the reader reopened, kept locally until the server lists them again. */
export const reopenedCardRecordsAtom = Atom.make<readonly ClosedCardRecord[]>(
  parseCardRecords(readStored(REOPENED_KEY)),
).pipe(Atom.keepAlive, Atom.withLabel("web-card-stack-reopened"));

/** Resolves recently closed records (across local and linked environments) to live items. */
export function buildClosedStackItems(
  records: readonly ClosedCardRecord[],
  plainItems: readonly ClosedStackItem[],
  threads: ReadonlyArray<EnvironmentThreadShell>,
  activeKeys: ReadonlySet<string>,
): ClosedStackItem[] {
  const byKey = new Map<string, ClosedStackItem>();
  for (const record of records) {
    if (activeKeys.has(record.key)) continue;
    const existing = byKey.get(record.key);
    if (existing !== undefined) {
      const recordHasAnswer = record.answerText !== undefined;
      const existingHasAnswer = existing.answerText !== undefined;
      if (existingHasAnswer && !recordHasAnswer && existing.reason === record.reason) continue;
      if (
        !(recordHasAnswer && !existingHasAnswer && record.reason === existing.reason) &&
        compareClosedAtDesc(existing, record) <= 0
      )
        continue;
    }
    const item = itemFromRecord(record, threads);
    if (item === null) continue;
    byKey.set(record.key, {
      item,
      closedAt: record.closedAt,
      reason: record.reason,
      ...(record.answerText === undefined ? {} : { answerText: record.answerText }),
      ...(record.signature === undefined ? {} : { signature: record.signature }),
    });
  }
  for (const plain of plainItems) {
    if (activeKeys.has(plain.item.key)) continue;
    const existing = byKey.get(plain.item.key);
    if (existing !== undefined && compareClosedAtDesc(existing, plain) <= 0) continue;
    const thread = threads.find(
      (candidate) =>
        candidate.id === plain.item.threadId &&
        candidate.environmentId === plain.item.environmentId &&
        candidate.deletedAt == null,
    );
    if (thread === undefined) continue;
    byKey.set(plain.item.key, { ...plain, item: { ...plain.item, thread } });
  }
  return sortClosedCardsDesc([...byKey.values()]);
}

/**
 * Total closed cards count for the «Закриті» badge. Prefers the server's authoritative count
 * adjusted for unconfirmed local closes/reopens so the badge never caps at CLOSED_LIMIT and
 * updates immediately without double-counting when the server confirms.
 */
export function computeClosedCardsCount(input: {
  readonly serverClosedCardCount: number | null;
  readonly closedItems: readonly ClosedStackItem[];
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly answeredKeys: ReadonlySet<string>;
  readonly doneKeys: ReadonlySet<string>;
  readonly reopenedRecords: readonly ClosedCardRecord[];
  readonly activeKeys: ReadonlySet<string>;
  readonly sessionClosedPlain: readonly ClosedStackItem[];
  readonly localOverflowCount: number;
}): number {
  if (input.serverClosedCardCount === null) {
    return input.closedItems.length + Math.max(0, input.localOverflowCount);
  }
  const serverOpenPageKeys = new Set<string>();
  const liveThreads = new Set<string>();
  for (const thread of input.threads) {
    if (thread.deletedAt != null) continue;
    liveThreads.add(threadGroupKey({ environmentId: thread.environmentId, threadId: thread.id }));
    for (const card of thread.source?.waitingCards ?? []) {
      serverOpenPageKeys.add(cardKey(thread.environmentId, thread.id, card.id));
    }
  }
  const optimisticClosedKeys = new Set<string>();
  for (const key of input.doneKeys) {
    if (serverOpenPageKeys.has(key)) optimisticClosedKeys.add(key);
  }
  for (const key of input.answeredKeys) {
    if (serverOpenPageKeys.has(key)) optimisticClosedKeys.add(key);
  }
  const optimisticReopenedKeys = new Set<string>();
  for (const record of input.reopenedRecords) {
    if (
      !serverOpenPageKeys.has(record.key) &&
      !input.doneKeys.has(record.key) &&
      !input.answeredKeys.has(record.key) &&
      liveThreads.has(threadGroupKey(record))
    ) {
      optimisticReopenedKeys.add(record.key);
    }
  }
  const plainKeys = new Set<string>();
  for (const plain of input.sessionClosedPlain) {
    if (!input.activeKeys.has(plain.item.key) && liveThreads.has(threadGroupKey(plain.item))) {
      plainKeys.add(plain.item.key);
    }
  }
  const serverAdjusted =
    Math.max(
      0,
      input.serverClosedCardCount + optimisticClosedKeys.size - optimisticReopenedKeys.size,
    ) + plainKeys.size;
  return Math.max(input.closedItems.length, serverAdjusted);
}

/** Merges locally reopened cards back into the stack until the server includes them again. */
export function withReopenedCards(
  stack: CardStack,
  records: readonly ClosedCardRecord[],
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
    waiting: sortCardsCanonical([...stack.waiting, ...extraWaiting]),
    aside: sortCardsCanonical([...stack.aside, ...extraAside]),
  };
}

export function recordClosedCard(
  item: StackItem,
  info: {
    readonly reason: ClosedCardReason;
    readonly closedAt?: string | undefined;
    readonly answerText?: string | undefined;
    readonly signature?: string | undefined;
    readonly serverVerified?: boolean | undefined;
  },
) {
  const closedAt = info.closedAt ?? new Date().toISOString();
  forgetReopenedCard(item.key);
  const record = recordFromItem(item, {
    reason: info.reason,
    closedAt,
    answerText: info.answerText,
    signature: info.signature,
    serverVerified: info.serverVerified,
  });
  if (record !== null) {
    appAtomRegistry.update(recentClosedRecordsAtom, (current) => {
      const deduped = sortClosedCardsDesc([
        record,
        ...current.filter((entry) => entry.key !== record.key),
      ]);
      const evicted = Math.max(0, deduped.length - CLOSED_LIMIT);
      if (evicted > 0) addClosedOverflow(evicted);
      const next = deduped.slice(0, CLOSED_LIMIT);
      storeCardRecords(CLOSED_KEY, next);
      return next;
    });
    return;
  }
  const extracted =
    info.answerText !== undefined ? extractCardSignature(info.answerText) : undefined;
  const plainEntry: ClosedStackItem = {
    item,
    closedAt,
    reason: info.reason,
    ...(extracted
      ? {
          ...(extracted.body ? { answerText: extracted.body } : {}),
          ...(extracted.signature ? { signature: extracted.signature } : {}),
        }
      : info.answerText
        ? { answerText: info.answerText }
        : {}),
  };
  appAtomRegistry.update(sessionClosedPlainAtom, (current) =>
    sortClosedCardsDesc([
      plainEntry,
      ...current.filter((entry) => entry.item.key !== item.key),
    ]).slice(0, CLOSED_LIMIT),
  );
}

/** Records a card answered directly from the chat timeline so it appears in Highlight's «Закриті». */
export function recordInlineAnsweredCard(
  input: Pick<
    ClosedCardRecord,
    "key" | "cardId" | "environmentId" | "threadId" | "label" | "summary"
  > & {
    readonly answerText: string;
    readonly closedAt?: string | undefined;
    readonly serverVerified?: boolean | undefined;
  },
) {
  const closedAt = input.closedAt ?? new Date().toISOString();
  const { signature, name, body } = extractCardSignature(input.answerText);
  const stack = appAtomRegistry.get(cardStackAtom);
  const item = [...stack.waiting, ...stack.aside].find((candidate) => candidate.key === input.key);
  const record: ClosedCardRecord = {
    ...cardMetadata(item ?? {}),
    key: input.key,
    cardId: input.cardId,
    environmentId: input.environmentId,
    threadId: input.threadId,
    label: input.label,
    summary: input.summary,
    kind: item?.kind ?? "decision",
    ...(name === undefined ? {} : { name }),
    createdAt: item?.createdAt ?? closedAt,
    closedAt,
    reason: "answered",
    ...(body ? { answerText: body } : {}),
    ...(signature === undefined ? {} : { signature }),
    ...(input.serverVerified === true ? { serverVerified: true } : {}),
  };
  forgetReopenedCard(input.key);
  appAtomRegistry.update(recentClosedRecordsAtom, (current) => {
    const deduped = sortClosedCardsDesc([
      record,
      ...current.filter((entry) => entry.key !== record.key),
    ]);
    const evicted = Math.max(0, deduped.length - CLOSED_LIMIT);
    if (evicted > 0) addClosedOverflow(evicted);
    const next = deduped.slice(0, CLOSED_LIMIT);
    storeCardRecords(CLOSED_KEY, next);
    return next;
  });
}

/** Server-verified closed cards for a thread, so a closed PolicyGate card may revise its own answer. */
export function verifiedClosedCardsForThread(
  threadRef: Pick<StackItem, "environmentId" | "threadId">,
): NamedPage[] {
  return appAtomRegistry
    .get(recentClosedRecordsAtom)
    .filter(
      (record) =>
        record.serverVerified === true &&
        record.name !== undefined &&
        record.environmentId === threadRef.environmentId &&
        record.threadId === threadRef.threadId,
    )
    .map((record) => ({ id: record.cardId, name: record.name }));
}

export function forgetReopenedCard(key: string) {
  appAtomRegistry.update(reopenedCardRecordsAtom, (current) => {
    if (!current.some((entry) => entry.key === key)) return current;
    const next = current.filter((entry) => entry.key !== key);
    storeCardRecords(REOPENED_KEY, next);
    return next;
  });
}

export function reopenClosedCard(item: StackItem) {
  const edits = appAtomRegistry.get(cardEditsAtom);
  if (edits.get(item.key)?.status) saveCardEdit(item.key, { status: "open" });
  unmarkCardDone(item.key);
  unmarkDecisionDispatched(item.key);
  appAtomRegistry.update(recentClosedRecordsAtom, (current) => {
    if (!current.some((entry) => entry.key === item.key)) return current;
    const next = current.filter((entry) => entry.key !== item.key);
    storeCardRecords(CLOSED_KEY, next);
    return next;
  });
  appAtomRegistry.update(sessionClosedPlainAtom, (current) =>
    current.filter((entry) => entry.item.key !== item.key),
  );
  const record = recordFromItem(item, {
    reason: "dismissed",
    closedAt: new Date().toISOString(),
  });
  if (record !== null) {
    appAtomRegistry.update(reopenedCardRecordsAtom, (current) => {
      const next = [record, ...current.filter((entry) => entry.key !== record.key)].slice(
        0,
        CLOSED_LIMIT,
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
export const collapsedStackGroupsAtom = Atom.make<ReadonlySet<string>>(
  new Set((readStored(COLLAPSED_GROUPS_KEY) ?? "").split("\n").filter(Boolean)),
).pipe(Atom.keepAlive, Atom.withLabel("web-card-stack-collapsed-groups"));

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

const EDITS_KEY = "t3:oui-card-edits";
export const cardEditsAtom = Atom.make(readCardEdits(readStored(EDITS_KEY))).pipe(Atom.keepAlive);
function saveEdits(edits: CardEdits) {
  appAtomRegistry.set(cardEditsAtom, edits);
  store(EDITS_KEY, JSON.stringify([...edits]));
}
export function saveCardEdit(key: string, edit: CardEdit) {
  saveEdits(editCard(appAtomRegistry.get(cardEditsAtom), key, edit));
}
export function confirmStackEdits(stack: CardStack) {
  const edits = appAtomRegistry.get(cardEditsAtom);
  if (!edits.size) return;
  const next = confirmCardEdits(
    edits,
    [...stack.waiting, ...stack.aside].filter((item) => item.hubCardId),
  );
  if (next !== edits) saveEdits(next);
}

export const listedCardStackAtom = Atom.make((get): CardStack => {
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
}).pipe(Atom.withLabel("web-card-stack-listed"));

export const cardStackAtom = Atom.make((get): CardStack => {
  const listed = get(listedCardStackAtom);
  const edits = get(cardEditsAtom);
  if (!edits.size) return listed;
  const items = [...listed.waiting, ...listed.aside].map((item) => withCardEdits(item, edits));
  const aside = new Set(listed.aside.map((item) => item.key));
  return { ...listed, ...splitCardQueue(items, aside) };
}).pipe(Atom.withLabel("web-card-stack"));

export const recentClosedCardsAtom = Atom.make((get): readonly ClosedStackItem[] => {
  const stack = get(cardStackAtom);
  const activeKeys = new Set([...stack.waiting, ...stack.aside].map((item) => item.key));
  return buildClosedStackItems(
    get(recentClosedRecordsAtom),
    get(sessionClosedPlainAtom),
    get(environmentThreadShells.threadShellsAtom),
    activeKeys,
  );
}).pipe(Atom.withLabel("web-card-stack-closed-items"));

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

export function toggleCollapsedStackGroup(groupId: string): ReadonlySet<string> {
  let result: ReadonlySet<string> = NONE;
  appAtomRegistry.update(collapsedStackGroupsAtom, (current) => {
    const next = new Set(current);
    if (next.has(groupId)) next.delete(groupId);
    else {
      const kept = [...next].slice(1 - COLLAPSED_GROUPS_LIMIT);
      next.clear();
      for (const id of kept) next.add(id);
      next.add(groupId);
    }
    store(COLLAPSED_GROUPS_KEY, [...next].join("\n"));
    result = next;
    return next;
  });
  return result;
}

export function expandCollapsedStackGroup(groupId: string) {
  appAtomRegistry.update(collapsedStackGroupsAtom, (current) => {
    if (!current.has(groupId)) return current;
    const next = new Set(current);
    next.delete(groupId);
    store(COLLAPSED_GROUPS_KEY, [...next].join("\n"));
    return next;
  });
}

export function expandCollapsedStackScope(scope: StackGroupScope) {
  const prefix = `${scope}:`;
  appAtomRegistry.update(collapsedStackGroupsAtom, (current) => {
    let changed = false;
    const next = new Set<string>();
    for (const id of current) {
      if (id.startsWith(prefix)) changed = true;
      else next.add(id);
    }
    if (!changed) return current;
    store(COLLAPSED_GROUPS_KEY, [...next].join("\n"));
    return next;
  });
}

/** A result that has not yet been marked seen (clears the unread dot once viewed). */
export const isUnseenResult = (
  { waiting }: Pick<CardStack, "waiting">,
  threadRef: ScopedThreadRef,
  cardId: string,
  seen: ReadonlySet<string> = NONE,
) => {
  const key = cardKey(threadRef.environmentId, threadRef.threadId, cardId);
  return (
    !seen.has(key) &&
    waiting.some((item) => item.key === key && item.kind === "result" && item.seenAt === undefined)
  );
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

const isOptimusProjectTitle = (title: string): boolean =>
  title === "Optimus" || title.endsWith("· Optimus");

/** Optimus's own thread: the server-pinned front-thread first, else his live thread in his project. */
export function findOptimusThread(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  projects: ReadonlyArray<{ readonly id: string; readonly title: string }>,
): EnvironmentThreadShell | null {
  const live = threads.filter((thread) => thread.archivedAt == null && thread.deletedAt == null);
  const pinnedFront = live.find((thread) => isFrontThreadPinOrderKey(thread.pinOrderKey));
  if (pinnedFront !== undefined) return pinnedFront;
  const projectIds = new Set(
    projects.filter(({ title }) => isOptimusProjectTitle(title)).map((project) => project.id),
  );
  return (
    live.find((thread) => thread.title === "Optimus" && projectIds.has(thread.projectId)) ?? null
  );
}

/** Folds a card away without an answer, or brings a folded one back. */
export function toggleStackItemAside(item: StackItem, isAside: boolean) {
  if (isAside) bringBackKey(item.key);
  else if (isQuestion(ringingCardOf(item))) dismissDecision(item.key);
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
