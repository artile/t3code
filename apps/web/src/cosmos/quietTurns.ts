import { isQuietReportTurn, isWorkReport } from "@t3tools/shared/openWork";
import type { CosmosOpenWork } from "@t3tools/contracts/cosmosConsole";
import { RunId } from "@t3tools/contracts/baseSchemas";

import type { TimelineEntry } from "../session-logic";
import type { MessagesTimelineRow } from "../components/chat/MessagesTimeline.logic";

/** Turns in a row that brought the reader nothing: an agent heard a report and dealt with it. */
export interface QuietGroup {
  /** Its key among the open folds. */
  readonly runId: RunId;
  readonly startedAt: string;
  readonly count: number;
  readonly expanded: boolean;
}

interface Turn {
  readonly runId: RunId;
  readonly entries: TimelineEntry[];
}

const startsTurn = (entry: TimelineEntry) =>
  entry.kind === "message"
    ? entry.message.role === "user" &&
      entry.message.inputIntent !== "steer" &&
      entry.message.inputIntent !== "promoted_queued_to_steer"
    : entry.kind === "work" && entry.entry.itemType === "notification";

const runIdOf = (entry: TimelineEntry) =>
  entry.kind === "message"
    ? entry.message.runId
    : entry.kind === "work"
      ? (entry.entry.runId ?? null)
      : null;

const hasReport = (entry: TimelineEntry, workers: ReadonlySet<string>) => {
  if (entry.kind === "message") {
    const { createdBy = "user", senderThreadId, linkedSender } = entry.message;
    return isWorkReport(
      {
        createdBy,
        ...(senderThreadId === undefined ? {} : { senderThreadId }),
        ...(linkedSender === undefined ? {} : { linkedSender }),
      },
      workers,
    );
  }
  const item = entry.kind === "work" ? entry.entry.projectedItem?.item : undefined;
  return (
    item?.type === "notification" &&
    isWorkReport({ createdBy: "agent", notification: item }, workers)
  );
};

/** What the reader has to see for itself, whoever started the turn. */
const isForReader = (entry: TimelineEntry) => {
  switch (entry.kind) {
    case "message":
      return (
        (entry.message.role === "user" && (entry.message.createdBy ?? "user") === "user") ||
        (entry.message.role === "assistant" && (entry.message.attachments?.length ?? 0) > 0)
      );
    case "work": {
      const item = entry.entry.projectedItem?.item;
      return (
        item?.type === "error" ||
        item?.type === "approval_request" ||
        entry.entry.questionAnswer !== undefined ||
        entry.entry.itemType === "system_notice"
      );
    }
    case "event":
      return entry.projectedItem.item.type !== "subagent";
    default:
      return true;
  }
};

const isQuiet = (
  { runId, entries }: Turn,
  workers: ReadonlySet<string>,
  openWork: CosmosOpenWork,
) => {
  const [prompt] = entries;
  if (prompt === undefined || !hasReport(prompt, workers) || entries.some(isForReader))
    return false;
  const last = entries.findLast(
    (entry) => entry.kind === "message" && entry.message.role === "assistant",
  );
  return (
    last?.kind === "message" &&
    !last.message.streaming &&
    isQuietReportTurn(runId, last.message.text, openWork)
  );
};

/**
 * Takes the quiet turns out of the timeline, except in the groups the reader opened. A turn that
 * is not over, that failed, or that shows a card, a question or a picture stays.
 */
export function foldQuietTurns(
  entries: ReadonlyArray<TimelineEntry>,
  input: {
    readonly openWork: CosmosOpenWork | undefined;
    /** The latest turn, while it runs or when it did not complete. */
    readonly openRunId: RunId | null;
    readonly expandedRunIds: ReadonlySet<RunId>;
    readonly citedMessageId: string | null;
  },
): { readonly entries: ReadonlyArray<TimelineEntry>; readonly groups: ReadonlyArray<QuietGroup> } {
  const { openWork } = input;
  if (openWork === undefined) return { entries, groups: [] };
  const workers = new Set(openWork.workers);
  const turns: Array<Turn | TimelineEntry> = [];
  for (const entry of entries) {
    const last = turns.at(-1);
    const current = last !== undefined && "entries" in last ? last : null;
    const runId = startsTurn(entry) ? runIdOf(entry) : (current?.runId ?? null);
    if (runId === null) turns.push(entry);
    else if (current?.runId === runId) current.entries.push(entry);
    else turns.push({ runId, entries: [entry] });
  }

  const shown: TimelineEntry[] = [];
  const groups: QuietGroup[] = [];
  let run: Turn[] = [];
  const endGroup = () => {
    const [first] = run;
    if (first === undefined) return;
    const runId = RunId.make(`quiet:${first.runId}`);
    const expanded =
      input.expandedRunIds.has(runId) ||
      run.some((turn) => turn.entries.some((entry) => entry.id === input.citedMessageId));
    if (expanded) for (const turn of run) shown.push(...turn.entries);
    groups.push({
      runId,
      startedAt: first.entries[0]!.createdAt,
      count: run.length,
      expanded,
    });
    run = [];
  };
  for (const turn of turns) {
    if ("entries" in turn && turn.runId !== input.openRunId && isQuiet(turn, workers, openWork)) {
      run.push(turn);
      continue;
    }
    endGroup();
    if ("entries" in turn) shown.push(...turn.entries);
    else shown.push(turn);
  }
  endGroup();
  return groups.length === 0 ? { entries, groups } : { entries: shown, groups };
}

/** «1 фоновий хід», «3 фонові ходи», «12 фонових ходів». */
export function quietGroupLabel(count: number) {
  const form = new Intl.PluralRules("uk").select(count);
  const words = { one: "фоновий хід", few: "фонові ходи" } as Record<string, string>;
  return `${count} ${words[form] ?? "фонових ходів"}`;
}

/** Puts one line for each group where its turns were. */
export function withQuietGroups(
  rows: MessagesTimelineRow[],
  groups: ReadonlyArray<QuietGroup>,
): MessagesTimelineRow[] {
  if (groups.length === 0) return rows;
  const all: MessagesTimelineRow[] = [];
  let next = 0;
  const push = ({ runId, startedAt, count, expanded }: QuietGroup) =>
    all.push({
      kind: "turn-fold",
      id: `turn-fold:${runId}`,
      createdAt: startedAt,
      runId,
      label: quietGroupLabel(count),
      expanded,
    });
  for (const row of rows) {
    while (
      next < groups.length &&
      row.createdAt !== null &&
      groups[next]!.startedAt <= row.createdAt
    )
      push(groups[next++]!);
    all.push(row);
  }
  while (next < groups.length) push(groups[next++]!);
  return all;
}
