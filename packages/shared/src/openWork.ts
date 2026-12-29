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
/** A turn that goes on for this long after its report still had more to do. */
const REPORT_REST_MS = 60_000;
/** Work with no sign of life for this long has hung, or its machine is gone. */
export const QUIET_LIMIT_MS = 3 * 60 * 60_000;
/** A sender that never got to its wake, such as at a usage limit, has this long. */
export const WAKE_LIMIT_MS = 15 * 60_000;
/** Each wake costs a turn. Work that three of them did not bring on is for the reader. */
const WAKES_LIMIT = 3;
const KEPT_LIMIT = 60;

export const openWorkKey = (work: {
  readonly threadId: string;
  readonly environmentId?: string | undefined;
}) => `${work.environmentId ?? ""}:${work.threadId}`;

/** The reader's answer that ends silent work. T3 reads it back, so both sides build it here. */
export const dropWorkLabel = (title: string) => `Уже не треба: «${title}»`;

const EMPTY: CosmosOpenWork = { items: [], workers: [] };

const latest = (values: ReadonlyArray<string> | undefined, value: string) => [
  ...(values ?? []).filter((other) => other !== value),
  value,
];

/** The ledger after a change, or the same object when the change says nothing new. */
export function applyOpenWork(
  before: CosmosOpenWork | undefined,
  change: OpenWorkChange,
): CosmosOpenWork {
  const ledger = before ?? EMPTY;
  const replace = (item: CosmosOpenWorkItem, next: CosmosOpenWorkItem): CosmosOpenWork => ({
    ...ledger,
    items: ledger.items.map((other) => (other === item ? next : other)),
  });
  if (change.type === "asked") {
    const { target, askId, at, dueAt } = change;
    const key = openWorkKey(target);
    const open = ledger.items.find((item) => openWorkKey(item) === key);
    if (open?.lastAskId === askId)
      return dueAt === undefined || open.dueAt === dueAt
        ? ledger
        : replace(open, { ...open, dueAt });
    if (open !== undefined && open.lastAskedAt > at) return ledger;
    const { before: _before, ...earlier } = open ?? {};
    const stillDue = open?.dueAt !== undefined && open.dueAt > at ? open.dueAt : undefined;
    const due = dueAt ?? stillDue;
    // A new message takes the matter up again. The count of wakes stays: only a report ends it, so
    // "go on" after each stop does not go round for ever.
    const item: CosmosOpenWorkItem = {
      ...target,
      askedAt: open?.askedAt ?? at,
      lastAskedAt: at,
      lastAskId: askId,
      asks: (open?.asks ?? 0) + (change.ownTurn || open === undefined ? 1 : 0),
      ...(open === undefined ? {} : { before: earlier as CosmosOpenWorkItem }),
      ...(open?.wakes === undefined ? {} : { wakes: open.wakes }),
      ...(due === undefined ? {} : { dueAt: due }),
    };
    const workers = latest(ledger.workers, key);
    const items = open === undefined ? [...ledger.items, item] : replace(open, item).items;
    const openKeys = new Set(items.map(openWorkKey));
    return {
      ...ledger,
      items,
      workers: workers.filter(
        (worker, index) => index >= workers.length - KEPT_LIMIT || openKeys.has(worker),
      ),
    };
  }
  const item = ledger.items.find((candidate) => openWorkKey(candidate) === change.key);
  if (item === undefined || item.lastAskId !== change.askId) return ledger;
  if (change.type === "unasked" && item.before !== undefined) return replace(item, item.before);
  if (change.type === "closed" || change.type === "unasked") {
    const items = ledger.items.filter((candidate) => candidate !== item);
    const runId = change.type === "closed" ? change.runId : undefined;
    // The turn that ends the last of the work is where an agent tells how it all came out.
    const isResult =
      runId !== undefined &&
      change.type === "closed" &&
      (change.isResult === true || items.length === 0);
    return {
      ...ledger,
      items,
      ...(isResult ? { resultRuns: latest(ledger.resultRuns, runId).slice(-KEPT_LIMIT) } : {}),
      ...(items.length === 0 ? { clearedAt: change.at } : {}),
    };
  }
  const { wokenAt: _wokenAt, wokenFor: _wokenFor, wokenBy: _wokenBy, ...asked } = item;
  switch (change.type) {
    case "woke":
      return replace(item, {
        ...asked,
        wokenAt: change.at,
        wokenFor: change.reason,
        wokenBy: change.messageId,
        wakes: (item.wakes ?? 0) + 1,
      });
    case "silent":
      return replace(item, { ...item, silentAt: change.at });
    case "extended":
      return replace(item, { ...asked, dueAt: change.dueAt });
  }
}

/** What T3 sees of the thread that has the work. */
export type WorkerState =
  | { readonly type: "working"; readonly activeAt: number }
  /** It waits for the reader's answer about this work, which the reader already sees. */
  | { readonly type: "asks" }
  | {
      readonly type: "stopped";
      readonly since: number;
      /** Its last turn ended by itself, so its last message can be the result. */
      readonly completed: boolean;
    }
  | { readonly type: "unreachable" }
  /** Not read yet. */
  | { readonly type: "unknown" };

export interface OpenWorkFacts {
  readonly worker: WorkerState;
  /** When its messages to the sender came, since the work was first asked for. */
  readonly reports: ReadonlyArray<number>;
  /** When the turn of the newest message began. Null: it still waits. Undefined: T3 cannot see it. */
  readonly turnStartedAt: number | null | undefined;
  /** T3 already owes, or gave, the sender a notice of the launch's end. */
  readonly launchNotice: { readonly pending: boolean; readonly deliveredAt: number | null };
  readonly sender: {
    /** A turn runs or waits in the queue. */
    readonly busy: boolean;
    /** The turn that heard the wake is over. */
    readonly heardWake: boolean;
    /**
     * The turn that brought the work on: it sent work, showed a card, or put the worker's thread
     * away. Only turns that ended well count, from the one that heard the wake.
     */
    readonly movedOn: { readonly runId: string } | null;
    /** The turn that looked at the worker's thread, under the same rule. */
    readonly read: { readonly runId: string } | null;
    /** When the reader said there that the work is not needed. */
    readonly droppedAt: number | null;
  };
}

export type OpenWorkStep =
  | { readonly type: "wait" }
  /** The report came, or the reader dropped it. */
  | { readonly type: "close"; readonly by: "report" | "reader" }
  /** The sender dealt with it in this turn. It `read` the result, so the reader sees the turn. */
  | {
      readonly type: "close";
      readonly by: "sender";
      readonly runId: string;
      readonly read: boolean;
    }
  | { readonly type: "wake"; readonly reason: "stopped" | "late" | "unreachable" }
  /** The launch notice was the wake. */
  | { readonly type: "woken"; readonly at: number }
  | { readonly type: "extend" }
  | { readonly type: "tell-reader" };

const WAIT: OpenWorkStep = { type: "wait" };

/**
 * What T3 does next about work that a thread sent out. It leaves the ledger only when a report
 * came, or when its sender or the reader dealt with it after they were told.
 */
export function nextOpenWorkStep(
  item: CosmosOpenWorkItem,
  { worker, reports, turnStartedAt, launchNotice, sender }: OpenWorkFacts,
  nowMs: number,
): OpenWorkStep {
  const askedAt = Date.parse(item.lastAskedAt);
  const answersFrom = Math.max(askedAt, turnStartedAt ?? 0);
  const lastReport = Math.max(...reports, 0);
  const answered =
    turnStartedAt !== null && reports.length >= item.asks && lastReport > answersFrom;
  // After "I started" the work goes on, and its end is still to be told.
  const wentOn =
    worker.type === "stopped" &&
    worker.since > lastReport + (worker.completed ? REPORT_REST_MS : 0);
  if (answered && !wentOn && worker.type === "stopped") return { type: "close", by: "report" };
  if (item.wokenAt !== undefined || item.silentAt !== undefined)
    return stepAfterWake(item, worker, sender, nowMs);
  const step = stepBeforeWake(item, worker, launchNotice, answered, nowMs);
  // Three wakes did not end it, so a fourth would not either.
  return step.type === "wake" && (item.wakes ?? 0) >= WAKES_LIMIT ? { type: "tell-reader" } : step;
}

function stepBeforeWake(
  item: CosmosOpenWorkItem,
  worker: WorkerState,
  launchNotice: OpenWorkFacts["launchNotice"],
  answered: boolean,
  nowMs: number,
): OpenWorkStep {
  const askedAt = Date.parse(item.lastAskedAt);

  // A report that came keeps the time that the sender set; a look at late work sets a new one.
  const dueAt =
    item.dueAt === undefined || (answered && item.wakes === undefined)
      ? null
      : Date.parse(item.dueAt);
  switch (worker.type) {
    case "unknown":
      return WAIT;
    case "asks":
      return dueAt !== null && nowMs >= dueAt ? { type: "wake", reason: "late" } : WAIT;
    case "working":
      return nowMs >= (dueAt ?? Math.max(worker.activeAt, askedAt) + QUIET_LIMIT_MS)
        ? { type: "wake", reason: "late" }
        : WAIT;
    case "unreachable":
      return nowMs >= (dueAt ?? askedAt + QUIET_LIMIT_MS)
        ? { type: "wake", reason: "unreachable" }
        : WAIT;
    case "stopped": {
      if (launchNotice.pending) return WAIT;
      const { deliveredAt } = launchNotice;
      // A notice of an earlier turn says nothing about the newest message.
      if (deliveredAt !== null && deliveredAt > askedAt && deliveredAt >= worker.since)
        return { type: "woken", at: deliveredAt };
      return nowMs >= Math.max(worker.since, askedAt) + STOPPED_GRACE_MS
        ? { type: "wake", reason: "stopped" }
        : WAIT;
    }
  }
}

function stepAfterWake(
  item: CosmosOpenWorkItem,
  worker: WorkerState,
  sender: OpenWorkFacts["sender"],
  nowMs: number,
): OpenWorkStep {
  const isSilent = item.silentAt !== undefined;
  if (isSilent && sender.droppedAt !== null && sender.droppedAt > Date.parse(item.silentAt!))
    return { type: "close", by: "reader" };
  // The turn may still fail, and then nothing that it did counts.
  if (sender.busy || worker.type === "unknown") return WAIT;
  const { movedOn, read } = sender;
  if (worker.type === "stopped") {
    if (movedOn !== null)
      return {
        type: "close",
        by: "sender",
        runId: movedOn.runId,
        read: read?.runId === movedOn.runId,
      };
    if (read !== null && worker.completed)
      return { type: "close", by: "sender", runId: read.runId, read: true };
  }
  if (isSilent) return WAIT;
  const wokenAt = Date.parse(item.wokenAt ?? item.lastAskedAt);
  const goesOn = worker.type === "working" || worker.type === "asks";
  // It was seen to, or went on by itself: it gets more time, but not for ever.
  if (
    worker.type !== "stopped" &&
    (movedOn !== null || read !== null || (item.wokenFor === "stopped" && goesOn))
  ) {
    if ((item.wakes ?? 0) < WAKES_LIMIT) return { type: "extend" };
    if (worker.type === "asks") return WAIT;
    if (worker.type === "working" && nowMs < Math.max(worker.activeAt, wokenAt) + QUIET_LIMIT_MS)
      return WAIT;
    return { type: "tell-reader" };
  }
  if (worker.type === "asks") return WAIT;
  return sender.heardWake || nowMs >= wokenAt + WAKE_LIMIT_MS ? { type: "tell-reader" } : WAIT;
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
 * Whether a turn that a report started stays out of the reader's sight. The turn that ends the work
 * is where its result is told, and an agent that asks in plain words is heard.
 */
export const isQuietReportTurn = (
  runId: string,
  lastWords: string,
  openWork: CosmosOpenWork | undefined,
) => !lastWords.includes("?") && openWork?.resultRuns?.includes(runId) !== true;

/** Work the thread sent out that nobody answered, and that its agent did nothing about. Newest last. */
export const silentWork = (items: ReadonlyArray<CosmosOpenWorkItem> = []) =>
  // The filter's own array, so the sort changes nothing of the thread.
  items
    .filter((item) => item.silentAt !== undefined)
    .sort((a, b) => a.silentAt!.localeCompare(b.silentAt!));

const OPEN_WORK_TASK_ID = "open-work:";
export const isOpenWorkTask = (task: { readonly taskId: string }) =>
  task.taskId.startsWith(OPEN_WORK_TASK_ID);
export const openWorkTaskId = (work: Parameters<typeof openWorkKey>[0]) =>
  `${OPEN_WORK_TASK_ID}${openWorkKey(work)}`;
