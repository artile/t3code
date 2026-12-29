import type { CosmosOpenWork, CosmosOpenWorkItem } from "@t3tools/contracts/cosmosConsole";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2InternalCommand,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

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
/** Each wake costs a turn. Work that three of them did not bring on goes to the front thread. */
const WAKES_LIMIT = 3;
/** The front thread hears of stalled work again after this long, and later only once a day. */
export const FRONT_REST_MS = 60 * 60_000;
export const FRONT_LONG_REST_MS = 24 * 60 * 60_000;
const KEPT_LIMIT = 60;

export const openWorkKey = (work: {
  readonly threadId: string;
  readonly environmentId?: string | undefined;
}) => `${work.environmentId ?? ""}:${work.threadId}`;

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
      ...(open?.frontTriedAt === undefined ? {} : { frontTriedAt: open.frontTriedAt }),
      ...(open?.frontWakes === undefined ? {} : { frontWakes: open.frontWakes }),
      ...(open?.frontWokenBy === undefined ? {} : { frontWokenBy: open.frontWokenBy }),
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
    case "front-tried":
      return replace(item, {
        ...item,
        frontTriedAt: change.at,
        ...(change.messageId === undefined
          ? {}
          : { frontWakes: (item.frontWakes ?? 0) + 1, frontWokenBy: change.messageId }),
      });
    case "extended": {
      const { silentAt: _silentAt, ...goesOn } = asked;
      return replace(item, { ...goesOn, dueAt: change.dueAt });
    }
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
      /** It is archived or deleted, so nobody can bring it on. */
      readonly away?: boolean;
      /** Somebody put the thread away as done. */
      readonly settled?: boolean;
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
    /** It is archived, or the work is its own, so there is nobody to wake but the front thread. */
    readonly gone: boolean;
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
    /** The thread owed the work itself, and has shown it, or the reader wrote there since. */
    readonly settledOwn: boolean;
  };
  readonly front: {
    /** Its last wake still waits for the end of its turn. */
    readonly hearing: boolean;
    /** It dealt with the work after it was told. */
    readonly dealt: boolean;
  };
}

export type OpenWorkStep =
  | { readonly type: "wait" }
  | { readonly type: "close"; readonly by: "report" | "own" | "front" }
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
  /** Nobody who sent it brings it on. It stays in the list, marked as stalled. */
  | { readonly type: "stall" }
  | { readonly type: "wake-front" };

const WAIT: OpenWorkStep = { type: "wait" };

/**
 * What T3 does next about work that a thread sent out. It leaves the ledger only when a report
 * came, or when its sender or the front thread dealt with it after they were told.
 */
export function nextOpenWorkStep(
  item: CosmosOpenWorkItem,
  { worker, reports, turnStartedAt, launchNotice, sender, front }: OpenWorkFacts,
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
  if (sender.settledOwn) return { type: "close", by: "own" };
  if (item.silentAt !== undefined && front.dealt) return { type: "close", by: "front" };
  if (item.wokenAt !== undefined || item.silentAt !== undefined)
    return stepAfterWake(item, worker, sender, front, nowMs);
  const step = stepBeforeWake(item, worker, launchNotice, answered, nowMs);
  // Three wakes did not end it, so a fourth would not either.
  return step.type === "wake" && (sender.gone || (item.wakes ?? 0) >= WAKES_LIMIT)
    ? { type: "stall" }
    : step;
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
  front: OpenWorkFacts["front"],
  nowMs: number,
): OpenWorkStep {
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
  if (item.silentAt !== undefined) {
    // Its machine stays away, and the sender went on without it.
    if (worker.type === "unreachable" && movedOn !== null)
      return { type: "close", by: "sender", runId: movedOn.runId, read: false };
    if (worker.type === "working" && worker.activeAt > Date.parse(item.silentAt))
      return { type: "extend" };
    return worker.type === "asks" || !isFrontDue(item, front, nowMs)
      ? WAIT
      : { type: "wake-front" };
  }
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
    return { type: "stall" };
  }
  if (worker.type === "asks") return WAIT;
  return sender.heardWake || nowMs >= wokenAt + WAKE_LIMIT_MS ? { type: "stall" } : WAIT;
}

/** It never gives up: work that the front thread leaves alone comes back to it every day. */
function isFrontDue(
  item: CosmosOpenWorkItem,
  front: OpenWorkFacts["front"],
  nowMs: number,
): boolean {
  const retryAt = stalledRetryAt(item);
  return (
    retryAt === null ||
    nowMs >=
      (front.hearing ? Date.parse(item.frontTriedAt!) + FRONT_LONG_REST_MS : Date.parse(retryAt))
  );
}

const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

/** When the front thread hears of the stalled work again. Null: it has not heard of it yet. */
export const stalledRetryAt = (item: CosmosOpenWorkItem) =>
  item.frontTriedAt === undefined
    ? null
    : isoAt(
        Date.parse(item.frontTriedAt) +
          ((item.frontWakes ?? 0) >= WAKES_LIMIT ? FRONT_LONG_REST_MS : FRONT_REST_MS),
      );

/** When T3 next looks into work that goes on. Follows `stepBeforeWake`, from what a client sees. */
export function nextOpenWorkCheckAt(
  item: CosmosOpenWorkItem,
  worker: { readonly stopped: boolean; readonly at: string; readonly activeAt: string } | null,
): string {
  if (item.wokenAt !== undefined) return isoAt(Date.parse(item.wokenAt) + WAKE_LIMIT_MS);
  const askedAt = Date.parse(item.lastAskedAt);
  if (worker?.stopped === true)
    return isoAt(Math.max(Date.parse(worker.at), askedAt) + STOPPED_GRACE_MS);
  return (
    item.dueAt ??
    isoAt(Math.max(worker === null ? 0 : Date.parse(worker.activeAt), askedAt) + QUIET_LIMIT_MS)
  );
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

/** Work that nobody brings on, though T3 told its sender. */
export const isStalledWork = (item: CosmosOpenWorkItem) => item.silentAt !== undefined;

const OPEN_WORK_TASK_ID = "open-work:";
export const isOpenWorkTask = (task: { readonly taskId: string }) =>
  task.taskId.startsWith(OPEN_WORK_TASK_ID);
export const openWorkTaskId = (work: Parameters<typeof openWorkKey>[0]) =>
  `${OPEN_WORK_TASK_ID}${openWorkKey(work)}`;
