import type { CosmosOpenWork, CosmosOpenWorkItem } from "@t3tools/contracts/cosmosConsole";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2InternalCommand,
} from "@t3tools/contracts/orchestrationV2";

export type OpenWorkChange = Extract<
  OrchestrationV2InternalCommand,
  { readonly type: "thread.open-work.record" }
>["change"];

/** A turn often ends just before the report or a next turn, so a stop counts after this rest. */
export const STOPPED_GRACE_MS = 5 * 60_000;
/** Work with no sign of life for this long has hung, or its machine is gone. */
export const QUIET_LIMIT_MS = 3 * 60 * 60_000;
/** A sender that never got to its wake, such as at a usage limit, has this long. */
export const WAKE_LIMIT_MS = 15 * 60_000;
const WORKERS_LIMIT = 60;

export const openWorkKey = (work: {
  readonly threadId: string;
  readonly environmentId?: string | undefined;
}) => `${work.environmentId ?? ""}:${work.threadId}`;

/** The reader's answer that ends silent work. T3 reads it back, so both sides build it here. */
export const dropWorkLabel = (title: string) => `Уже не треба: «${title}»`;

const EMPTY: CosmosOpenWork = { items: [], workers: [] };

/** The ledger after a change, or the same object when the change says nothing new. */
export function applyOpenWork(
  before: CosmosOpenWork | undefined,
  change: OpenWorkChange,
): CosmosOpenWork {
  const ledger = before ?? EMPTY;
  if (change.type === "asked") {
    const { target, askId, at, dueAt } = change;
    const key = openWorkKey(target);
    const open = ledger.items.find((item) => openWorkKey(item) === key);
    if (open?.lastAskId === askId) {
      if (dueAt === undefined || open.dueAt === dueAt) return ledger;
      return { ...ledger, items: ledger.items.map((i) => (i === open ? { ...i, dueAt } : i)) };
    }
    if (open !== undefined && open.lastAskedAt > at) return ledger;
    // A new message takes the matter up again, so an earlier wake is spent.
    const item: CosmosOpenWorkItem = {
      ...target,
      askedAt: open?.askedAt ?? at,
      lastAskedAt: at,
      lastAskId: askId,
      asks: (open?.asks ?? 0) + (change.ownTurn || open === undefined ? 1 : 0),
      ...(dueAt === undefined ? {} : { dueAt }),
    };
    return {
      ...ledger,
      items:
        open === undefined
          ? [...ledger.items, item]
          : ledger.items.map((i) => (i === open ? item : i)),
      workers: [...ledger.workers.filter((worker) => worker !== key), key].slice(-WORKERS_LIMIT),
    };
  }
  const item = ledger.items.find((candidate) => openWorkKey(candidate) === change.key);
  if (item === undefined || item.lastAskId !== change.askId) return ledger;
  if (change.type === "closed") {
    const items = ledger.items.filter((candidate) => candidate !== item);
    return { ...ledger, items, ...(items.length === 0 ? { clearedAt: change.at } : {}) };
  }
  const { wokenAt: _wokenAt, wokenFor: _wokenFor, silentAt: _silentAt, ...asked } = item;
  const next: CosmosOpenWorkItem =
    change.type === "woke"
      ? { ...asked, wokenAt: change.at, wokenFor: change.reason }
      : change.type === "silent"
        ? { ...item, silentAt: change.at }
        : { ...asked, dueAt: change.dueAt };
  return { ...ledger, items: ledger.items.map((i) => (i === item ? next : i)) };
}

/** What T3 sees of the thread that has the work. */
export type WorkerState =
  | { readonly type: "working"; readonly activeAt: number }
  /** It waits for the reader's answer, which the reader already sees. */
  | { readonly type: "asks" }
  | { readonly type: "stopped"; readonly since: number }
  | { readonly type: "unreachable" };

export interface OpenWorkFacts {
  readonly worker: WorkerState;
  /** When its messages to the sender came, since the work was first asked for. */
  readonly reports: ReadonlyArray<number>;
  /** T3 already owes, or gave, the sender a notice of the launch's end. */
  readonly launchNotice: { readonly pending: boolean; readonly deliveredAt: number | null };
  readonly sender: {
    /** A turn runs or waits in the queue. */
    readonly busy: boolean;
    readonly lastTurnEndedAt: number | null;
    /** Its last tool call that named the worker's thread. */
    readonly touchedAt: number | null;
    /** When the reader said there that the work is not needed. */
    readonly droppedAt: number | null;
  };
}

export type OpenWorkStep =
  | { readonly type: "wait"; readonly until?: number }
  | { readonly type: "close" }
  | { readonly type: "wake"; readonly reason: "stopped" | "late" | "unreachable" }
  /** The launch notice was the wake. */
  | { readonly type: "woken"; readonly at: number }
  | { readonly type: "extend" }
  | { readonly type: "tell-reader" };

/**
 * What T3 does next about work that a thread sent out. It leaves the ledger only when a report
 * came, or when its sender or the reader dealt with it after they were told.
 */
export function nextOpenWorkStep(
  item: CosmosOpenWorkItem,
  { worker, reports, launchNotice, sender }: OpenWorkFacts,
  nowMs: number,
): OpenWorkStep {
  const askedAt = Date.parse(item.lastAskedAt);
  const reported = reports.some((at) => at > askedAt);
  const answered = reported && reports.length >= item.asks;
  if (answered && worker.type !== "working") return { type: "close" };

  if (item.wokenAt !== undefined) {
    const wokenAt = Date.parse(item.wokenAt);
    const isOver = item.wokenFor === "stopped" && worker.type !== "working";
    if (sender.touchedAt !== null && sender.touchedAt > wokenAt)
      return isOver ? { type: "close" } : { type: "extend" };
    if (item.silentAt !== undefined) {
      return sender.droppedAt !== null && sender.droppedAt > Date.parse(item.silentAt)
        ? { type: "close" }
        : { type: "wait" };
    }
    // It went on without the sender, as when the reader wrote to it.
    if (item.wokenFor === "stopped" && worker.type === "working") return { type: "extend" };
    const giveUpAt = wokenAt + WAKE_LIMIT_MS;
    if (sender.busy) return { type: "wait" };
    const cameToIt = sender.lastTurnEndedAt !== null && sender.lastTurnEndedAt > wokenAt;
    return cameToIt || nowMs >= giveUpAt
      ? { type: "tell-reader" }
      : { type: "wait", until: giveUpAt };
  }

  switch (worker.type) {
    case "asks":
      return { type: "wait" };
    case "working": {
      const due = item.dueAt === undefined ? Infinity : Date.parse(item.dueAt);
      const lateAt = Math.min(due, Math.max(worker.activeAt, askedAt) + QUIET_LIMIT_MS);
      return nowMs >= lateAt ? { type: "wake", reason: "late" } : { type: "wait", until: lateAt };
    }
    case "unreachable": {
      const due = item.dueAt === undefined ? askedAt + QUIET_LIMIT_MS : Date.parse(item.dueAt);
      return nowMs >= due ? { type: "wake", reason: "unreachable" } : { type: "wait", until: due };
    }
    case "stopped": {
      if (launchNotice.pending) return { type: "wait" };
      if (launchNotice.deliveredAt !== null && launchNotice.deliveredAt > askedAt)
        return { type: "woken", at: launchNotice.deliveredAt };
      const restedAt = Math.max(worker.since, askedAt) + STOPPED_GRACE_MS;
      return nowMs >= restedAt
        ? { type: "wake", reason: "stopped" }
        : { type: "wait", until: restedAt };
    }
  }
}

/**
 * A message that brings news of work this thread sent out. The turn it starts is the agent's own
 * business: what the reader must know comes as a card.
 */
export const isWorkReport = (
  message: Pick<
    OrchestrationV2ConversationMessage,
    "createdBy" | "senderThreadId" | "linkedSender" | "notification"
  >,
  workers: ReadonlySet<string>,
) =>
  message.createdBy !== "user" &&
  ((message.notification?.source.kind === "system" &&
    message.notification.source.launchedThreadId !== undefined) ||
    (message.linkedSender !== undefined
      ? workers.has(openWorkKey(message.linkedSender))
      : message.senderThreadId !== undefined &&
        workers.has(openWorkKey({ threadId: message.senderThreadId }))));

/**
 * Whether a turn that a report started stays out of the reader's sight. An agent that asks in plain
 * words is heard, though it should ask on a card.
 */
export const isQuietReportText = (lastWords: string) => !lastWords.includes("?");

const OPEN_WORK_TASK_ID = "open-work:";
export const isOpenWorkTask = (task: { readonly taskId: string }) =>
  task.taskId.startsWith(OPEN_WORK_TASK_ID);
export const openWorkTaskId = (work: Parameters<typeof openWorkKey>[0]) =>
  `${OPEN_WORK_TASK_ID}${openWorkKey(work)}`;
