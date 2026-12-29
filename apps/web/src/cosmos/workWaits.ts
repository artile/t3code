import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { CosmosOpenWorkItem } from "@t3tools/contracts/cosmosConsole";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  isOpenWorkTask,
  isStalledWork,
  nextOpenWorkCheckAt,
  stalledRetryAt,
} from "@t3tools/shared/openWork";
import { isQuestion } from "@t3tools/shared/cardAlerts";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import { isThreadActivelyRunning } from "./cosmosDecisions";

/** What the time of a thread at work means. A bare number would not say if it is past or to come. */
export type WorkTiming =
  | { readonly type: "running" | "waiting" | "answered"; readonly since: string }
  /** The agent said that it is back by then. */
  | { readonly type: "back"; readonly at: string }
  /** T3 looks at the work then, if nothing came. */
  | { readonly type: "check"; readonly at: string }
  | { readonly type: "schedule"; readonly at: string }
  /** The work waits for an answer of the reader, and T3 for nothing else. */
  | { readonly type: "reader" }
  /** Nobody brings it on. T3 asks the front agent again at that time, if one was asked. */
  | { readonly type: "stalled"; readonly retryAt: string | null };

const NAMES_LIMIT = 3;

/** A time later today by the clock, and with its date on another day. */
export const clockOf = (iso: string, nowMs: number) => {
  const at = new Date(iso);
  const isToday = at.toDateString() === new Date(nowMs).toDateString();
  return new Intl.DateTimeFormat("uk", {
    ...(isToday ? {} : { day: "numeric", month: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
};

const lengthOf = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "менше хвилини";
  if (minutes < 60) return `${minutes} хв`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} год` : `${Math.floor(hours / 24)} дн`;
};

export function timingText(timing: WorkTiming, nowMs: number): string {
  switch (timing.type) {
    case "running":
      return `працює ${lengthOf(nowMs - Date.parse(timing.since))}`;
    case "waiting":
      return `чекає ${lengthOf(nowMs - Date.parse(timing.since))}`;
    case "answered":
      return `${lengthOf(nowMs - Date.parse(timing.since))} тому`;
    case "back":
      return Date.parse(timing.at) <= nowMs ? "спізнюється" : `до ${clockOf(timing.at, nowMs)}`;
    case "check":
      return Date.parse(timing.at) <= nowMs
        ? "T3 перевіряє"
        : `перевірка о ${clockOf(timing.at, nowMs)}`;
    case "reader":
      return "чекає на тебе";
    case "schedule":
      return `за розкладом о ${clockOf(timing.at, nowMs)}`;
    case "stalled":
      return timing.retryAt === null || Date.parse(timing.retryAt) <= nowMs
        ? "застрягло"
        : `застрягло, T3 нагадає о ${clockOf(timing.retryAt, nowMs)}`;
  }
}

/** Whether the thread has a question or a permission open that only the reader can answer. */
export const asksReader = (thread: EnvironmentThreadShell) =>
  thread.hasPendingUserInput ||
  thread.hasPendingApprovals ||
  (thread.source.waitingCards ?? []).some(isQuestion);

/** When T3 next does something about work in another thread, as far as this client sees it. */
export function openWorkTiming(
  item: CosmosOpenWorkItem,
  worker: EnvironmentThreadShell | null | undefined,
): WorkTiming {
  if (isStalledWork(item)) return { type: "stalled", retryAt: stalledRetryAt(item) };
  if (worker != null && item.dueAt === undefined && asksReader(worker)) return { type: "reader" };
  const at = nextOpenWorkCheckAt(
    item,
    worker == null
      ? null
      : {
          stopped: !isThreadActivelyRunning(worker) && worker.pendingBackgroundTasks.length === 0,
          at: worker.latestRun?.completedAt ?? worker.updatedAt,
          activeAt: worker.updatedAt,
        },
  );
  return { type: "check", at };
}

const namesOf = (items: ReadonlyArray<CosmosOpenWorkItem>) => {
  const more = items.length - NAMES_LIMIT;
  const names = items.slice(0, NAMES_LIMIT).map((item) => item.title);
  return `${names.join(", ")}${more > 0 ? ` і ще ${more}` : ""}`;
};

/** A command line says nothing to the reader; a description that the agent wrote does. */
const isCommandLine = (text: string) => /&&|\$\(|;\s|\|\s/.test(text);

type Task = NonNullable<EnvironmentThreadShell["source"]["pendingBackgroundTasks"]>[number];

const taskText = (task: Task) => {
  const kind = isPullRequestWatchTask(task)
    ? "PR"
    : task.kind === "subagent"
      ? "Субагент"
      : task.kind === "command"
        ? "Команда у фоні"
        : "Робота у фоні";
  const about = task.description;
  return about && !isCommandLine(about) ? `${kind}: ${about}` : kind;
};

const soonest = (timings: ReadonlyArray<WorkTiming>): WorkTiming => {
  const checks = timings.filter((timing) => timing.type === "check");
  return checks.length === 0
    ? { type: "reader" }
    : checks.reduce((first, other) =>
        Date.parse(other.at) < Date.parse(first.at) ? other : first,
      );
};

/**
 * What an idle thread waits for, from what T3 follows, and when that ends or is looked at. The
 * agent's own line only fills in what T3 does not see.
 */
export function describeWait(
  thread: EnvironmentThreadShell,
  workerOf: (item: CosmosOpenWorkItem) => EnvironmentThreadShell | undefined,
): { readonly text: string; readonly timing: WorkTiming } | null {
  const items = thread.source?.openWorkItems ?? [];
  const stalled = items.filter(isStalledWork);
  const goesOn = items.filter((item) => !isStalledWork(item));
  const tasks = (thread.source?.pendingBackgroundTasks ?? []).filter(
    (task) => !isOpenWorkTask(task),
  );
  // Subagents first: they are most often what the reader asked for.
  const ordered = [
    ...tasks.filter((task) => task.kind === "subagent"),
    ...tasks.filter((task) => task.kind !== "subagent"),
  ];
  const parts = [
    ...(stalled.length > 0 ? [`Застрягло: ${namesOf(stalled)}`] : []),
    ...(goesOn.length > 0 ? [`Чекає звіту: ${namesOf(goesOn)}`] : []),
    ...(ordered[0] === undefined
      ? []
      : [`${taskText(ordered[0])}${ordered.length > 1 ? ` і ще ${ordered.length - 1}` : ""}`]),
  ];
  const promise = thread.source?.promise ?? null;
  if (parts.length === 0 && promise === null) return null;
  const since = thread.latestRun?.completedAt ?? thread.updatedAt;
  const timing: WorkTiming =
    stalled[0] !== undefined
      ? openWorkTiming(stalled[0], null)
      : goesOn.length > 0
        ? soonest(goesOn.map((item) => openWorkTiming(item, workerOf(item))))
        : promise !== null
          ? { type: "back", at: promise.dueAt }
          : { type: "waiting", since };
  return { text: parts.length === 0 ? promise!.text : parts.join(" · "), timing };
}

/** The thread's time, or that of its own schedule where it runs before. */
export function withSchedule(
  thread: { readonly threadId: string; readonly timing: WorkTiming },
  tasks: ReadonlyArray<
    Pick<ScheduledTask, "threadId" | "enabled" | "nextRunAt" | "blockedByPolicy">
  >,
): WorkTiming {
  const { timing } = thread;
  // Only a time to come can be moved up by a schedule.
  if (timing.type !== "back" && timing.type !== "check") return timing;
  const runs = tasks.flatMap((task) =>
    task.threadId === thread.threadId &&
    task.enabled &&
    task.nextRunAt !== null &&
    task.blockedByPolicy === undefined
      ? [task.nextRunAt]
      : [],
  );
  if (runs.length === 0) return timing;
  const at = runs.reduce((first, other) => (Date.parse(other) < Date.parse(first) ? other : first));
  return Date.parse(at) < Date.parse(timing.at) ? { type: "schedule", at } : timing;
}
