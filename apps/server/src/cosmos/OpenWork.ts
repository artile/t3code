/**
 * Follows the work that threads send to other threads, here and in linked environments. Everything
 * comes from what happened: messages, tool calls, runs, cards. No agent writes or reads the list.
 */
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { CosmosOpenWorkItem } from "@t3tools/contracts/cosmosConsole";
import {
  isListedThreadLineage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { isQuestion } from "@t3tools/shared/cardAlerts";
import { answeredPageNames } from "@t3tools/shared/cardSignature";
import {
  isOpenWorkTask,
  nextOpenWorkStep,
  openWorkKey,
  openWorkTaskId,
  type OpenWorkChange,
  type OpenWorkFacts,
  type WorkerState,
} from "@t3tools/shared/openWork";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { formatThreadLink, parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import { forkParked } from "../serverActivation.ts";
import { readPromise } from "./openPromise.ts";

/** Time alone makes work late, and a linked environment sends no events here. */
const TICK = Duration.minutes(1);
const REMOTE_LOOK_MS = 2 * 60_000;
const REMOTE_REST = Duration.seconds(10);
const MISSES_LIMIT = 3;
const UNKNOWN_LIMIT_MS = 15 * 60_000;
const REST = Duration.millis(500);
const RELISTEN = Duration.seconds(5);
const HEAR_AGAIN = Duration.minutes(1);
const READ_RETRY = Schedule.spaced(RELISTEN).pipe(Schedule.upTo({ duration: "24 hours" }));
const HEAR_RETRY = Schedule.exponential("200 millis").pipe(Schedule.upTo({ times: 6 }));
/** How far back a start looks for messages that the last server run did not get to. */
const MISSED_MS = 10 * 60_000;
const EXTEND_MS = 3 * 60 * 60_000;
/** The sender's newest tool calls that may name the thread it was woken for. */
const TOUCH_WINDOW = 400;

/** How long ago the other thread may have given the work that a message to it reports on. */
const REPORTS_FOR_MS = 24 * 60 * 60_000;
const CHAIN_LIMIT = 8;

/**
 * In the state folder: the thread that looks after stalled work, as its id or its `t3-thread:` link,
 * which can lead to a linked environment. Read each time, so a new front thread needs no restart.
 */
export const FRONT_THREAD_FILE = "front-thread";
const FRONT_TIMEOUT = Duration.seconds(20);
/** A start does not bring up promises that were broken longer ago. */
const PROMISES_FROM_MS = 3 * 24 * 60 * 60_000;

const SENDING_TOOLS = new Set(["t3_thread_send", "t3_thread_launch"]);
/** Sent somewhere else, the work goes on another way. */
const MOVING_TOOLS = new Set([...SENDING_TOOLS, "create_threads", "delegate_task"]);
const PUTTING_AWAY = new Set(["settle", "archive"]);
const encodeOutput = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const STEERED = /"delivery\\*":\s*\\*"steered/u;
const RUNNING = new Set(["preparing", "queued", "starting", "running", "waiting"]);

const isoOf = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const millis = (at: DateTime.Utc | null | undefined) =>
  at == null ? null : DateTime.toEpochMillis(at);

type DynamicTool = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;
type Job =
  | { readonly type: "message"; readonly threadId: ThreadId; readonly messageId: MessageId }
  | { readonly type: "tool"; readonly item: DynamicTool }
  | { readonly type: "look"; readonly threadId: ThreadId | null };

/** A promise that the thread broke: it is on its own list. */
const isOwnWork = (senderId: ThreadId, item: CosmosOpenWorkItem) =>
  item.threadId === senderId && item.environmentId === undefined;

const isLive = <T extends Pick<OrchestrationV2ThreadShell, "deletedAt" | "archivedAt">>(
  thread: T | null,
): thread is T => thread !== null && thread.deletedAt === null && thread.archivedAt === null;

/** What is still known of a thread that sent work out, also after it was deleted. */
type Sender = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "title"
  | "providerInstanceId"
  | "activeRunId"
  | "status"
  | "settledOverride"
  | "archivedAt"
  | "deletedAt"
>;

/**
 * What the thread that has the work does, from its own row. `waitsElsewhere`: it waits for work of
 * its own that does not lead back to who asks.
 */
export function workerStateOf(
  thread: OrchestrationV2ThreadShell | null,
  askedAt: string,
  waitsElsewhere: boolean,
  nowMs: number,
): WorkerState {
  if (!isLive(thread)) return { type: "stopped", since: 0, completed: false, away: true };
  const activeAt = DateTime.toEpochMillis(thread.updatedAt);
  if (thread.activeRunId !== null || RUNNING.has(thread.status))
    return { type: "working", activeAt };
  if (
    thread.pendingRuntimeRequest !== null ||
    // An older question is about something else.
    (thread.waitingCards ?? []).some((card) => isQuestion(card) && card.createdAt > askedAt)
  )
    return { type: "asks" };
  const tasks = thread.pendingBackgroundTasks ?? [];
  const goesOn =
    waitsElsewhere ||
    backgroundWorkHoldsCompletion(tasks) ||
    tasks.some(isPullRequestWatchTask) ||
    (thread.runningSubagentCount ?? 0) > 0 ||
    (thread.limitRecovery?.autoResume === true && Date.parse(thread.limitRecovery.resetAt) > nowMs);
  return goesOn
    ? { type: "working", activeAt }
    : {
        type: "stopped",
        since: millis(thread.latestRunCompletedAt) ?? activeAt,
        completed: thread.status === "completed",
        ...(thread.settledOverride === "settled" ? { settled: true } : {}),
      };
}

const wakeText = (
  item: CosmosOpenWorkItem,
  link: string,
  reason: "stopped" | "late" | "unreachable",
) => {
  const read = `t3_thread_read threadId ${item.threadId}${item.environmentId === undefined ? "" : ` environmentId ${item.environmentId}`}`;
  switch (reason) {
    case "stopped":
      return `${link}, which you sent work to, stopped and sent you no report. Read it with ${read}. If its last message is the result, use it. If not, move the work on: send what is missing or take another way. Ask the user, on a card, only for a decision or an access you do not have.`;
    case "late":
      return `${link}, which you sent work to, is still at work, but its report is late. Read it with ${read}, and help it on if it is stuck.`;
    case "unreachable":
      return `${link}, which you sent work to, cannot be reached, so its report may be lost. Try ${read}. If its machine stays away, take another way or tell the user on a card.`;
  }
};

const STALLED_BECAUSE = {
  stopped: "it stopped and sent no report",
  late: "its report is late",
  unreachable: "it cannot be reached",
  own: "it said that it would come back with a result, and did not",
} as const;

const frontText = (
  item: CosmosOpenWorkItem,
  links: { readonly worker: string; readonly sender: string | null },
) => {
  const environment =
    item.environmentId === undefined ? "" : ` environmentId ${item.environmentId}`;
  const why = STALLED_BECAUSE[links.sender === null ? "own" : (item.wokenFor ?? "stopped")];
  const from =
    links.sender === null
      ? ""
      : ` ${links.sender} sent it the work, and did nothing about it after T3 told it.`;
  return `Work is stalled in ${links.worker}: ${why}.${from} Find out why and bring it on: read it with t3_thread_read threadId ${item.threadId}${environment}, then send it what is missing with t3_thread_send and reportInMinutes. If its work is done or nobody needs it, settle it with t3_thread_organize. The user gets no card about this. T3 tells you again until you act on that thread.`;
};

const wakeMessageId = (id: string) => `message:open-work:${id}`;

const LedgerRow = Schema.fromJsonString(
  Schema.Struct({ items: Schema.Array(Schema.Struct({ threadId: Schema.String })) }),
);
const decodeLedgerRow = Schema.decodeUnknownOption(LedgerRow);

const warn = (what: string) => (cause: Cause.Cause<unknown>) =>
  Cause.hasInterrupts(cause)
    ? Effect.interrupt
    : Effect.logWarning(`Open work: ${what}; it is tried again`, { cause });

export const makeFollower = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const sql = yield* SqlClient.SqlClient;
  const scope = yield* Effect.scope;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const unknownSince = new Map<string, number>();
  const remoteKey = (senderId: ThreadId, item: CosmosOpenWorkItem) =>
    `${senderId}:${openWorkKey(item)}:${item.lastAskId}`;
  const refused = (item: CosmosOpenWorkItem, cause: unknown) =>
    Effect.logWarning(`Open work: no agent could hear about ${item.threadId}`, { cause }).pipe(
      Effect.as(false),
    );
  type Front = NonNullable<Effect.Success<typeof readFront>>;
  /** Threads with open work, and the threads here that they wait for. */
  const senders = new Map<ThreadId, ReadonlySet<string>>();
  const remote = new Map<
    string,
    {
      readonly at: number;
      readonly state: WorkerState;
      readonly turnStartedAt: number | null | undefined;
      readonly misses: number;
    }
  >();

  // A deleted thread keeps its list until somebody has the work.
  const load = sql<{ readonly thread_id: string; readonly open_work: string }>`
    SELECT thread_id, json_extract(payload_json, '$.openWork') AS open_work
    FROM orchestration_v2_projection_threads
    WHERE payload_json LIKE '%"openWork":{"items":[{%'
  `.pipe(
    Effect.map((rows) => {
      senders.clear();
      for (const row of rows) {
        const ledger = decodeLedgerRow(row.open_work);
        if (Option.isSome(ledger) && ledger.value.items.length > 0)
          senders.set(
            ThreadId.make(row.thread_id),
            new Set(ledger.value.items.map((item) => item.threadId)),
          );
      }
    }),
  );

  /** The thread that looks after stalled work, where one is named. */
  const readFront = fs.readFileString(path.join(stateDir, FRONT_THREAD_FILE)).pipe(
    Effect.map((text) => {
      const written = text.trim();
      if (written === "") return null;
      const link = parseThreadLinkHref(written);
      if (link === null && written.includes("://")) return null;
      const environmentId = link?.environmentId ?? hereId;
      return {
        threadId: link?.threadId ?? ThreadId.make(written),
        ...(environmentId === hereId ? {} : { environmentId }),
      };
    }),
    Effect.orElseSucceed(() => null),
  );

  /** Threads whose list got shorter. A promise only counts, and shows, once the list is empty. */
  const freed = new Set<ThreadId>();

  const record = (threadId: ThreadId, change: OpenWorkChange, id: string) =>
    threads
      .dispatch({
        type: "thread.open-work.record",
        commandId: CommandId.make(`server:open-work:${threadId}:${id}`),
        threadId,
        change,
      })
      .pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (change.type === "closed" || change.type === "unasked") freed.add(threadId);
          }),
        ),
      );

  /** Whether `other` lately wrote to `threadId`: then it gave the work, and hears a report now. */
  const wroteLately = (threadId: ThreadId, other: string, before: string) =>
    sql<{ readonly found: number }>`
      SELECT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND role = 'user' AND created_at < ${before}
          AND created_at > ${isoOf(Date.parse(before) - REPORTS_FOR_MS)}
          AND ${other} IN (
            json_extract(payload_json, '$.senderThreadId'),
            json_extract(payload_json, '$.linkedSender.threadId')
          )
      ) AS found
    `.pipe(Effect.map((rows) => rows[0]?.found === 1));

  /** Whether `other` wrote to `threadId` since then. */
  const wrote = (threadId: ThreadId, other: string, since: string) =>
    sql<{ readonly found: number }>`
      SELECT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND role = 'user' AND created_at > ${since}
          AND ${other} IN (
            json_extract(payload_json, '$.senderThreadId'),
            json_extract(payload_json, '$.linkedSender.threadId')
          )
      ) AS found
    `.pipe(Effect.map((rows) => rows[0]?.found === 1));

  /** Whether the other thread waits for the sender itself. A linked environment's list is not here. */
  const owes = Effect.fn("OpenWork.owes")(function* (
    target: { readonly threadId: string; readonly environmentId?: string },
    senderId: ThreadId,
  ) {
    if (target.environmentId !== undefined) return false;
    const { thread } = yield* threads.getThreadRecords(ThreadId.make(target.threadId), []);
    return (thread.openWork?.items ?? []).some(
      (item) => openWorkKey(item) === openWorkKey({ threadId: senderId }),
    );
  });

  const ask = Effect.fn("OpenWork.ask")(function* (
    senderId: ThreadId,
    target: { readonly threadId: string; readonly environmentId?: string; readonly title: string },
    input: {
      readonly askId: string;
      readonly at: string;
      readonly ownTurn: boolean;
      readonly dueAt?: string;
    },
  ) {
    const sender = yield* threads.getThreadShell(senderId);
    if (!isLive(sender) || !isListedThreadLineage(sender.lineage)) return;
    const { thread } = yield* threads.getThreadRecords(senderId, []);
    const known = thread.openWork?.workers.includes(openWorkKey(target)) === true;
    if (
      input.dueAt === undefined &&
      ((yield* owes(target, senderId)) ||
        (!known && (yield* wroteLately(senderId, target.threadId, input.at))))
    )
      return;
    yield* record(
      senderId,
      { type: "asked", target, ...input },
      `asked:${input.askId}:${input.dueAt ?? ""}`,
    );
    senders.set(senderId, new Set([...(senders.get(senderId) ?? []), target.threadId]));
  });

  const hearMessage = Effect.fn("OpenWork.hearMessage")(function* (
    threadId: ThreadId,
    messageId: MessageId,
  ) {
    const {
      messages: [message],
    } = yield* threads.getThreadRecords(threadId, ["messages"], { messageIds: [messageId] });
    if (message === undefined || !isSend(message)) return;
    const { senderThreadId } = message;
    const target = yield* threads.getThreadShell(threadId);
    // T3 itself brings back the result of a delegated task.
    if (target === null || !isListedThreadLineage(target.lineage)) return;
    const { runs } = yield* threads.getThreadRecords(
      threadId,
      ["runs"],
      message.runId === null ? {} : { runIds: [message.runId] },
    );
    const run = runs.find((candidate) => candidate.id === message.runId);
    yield* ask(
      senderThreadId,
      { threadId, title: target.title },
      {
        askId: message.id,
        at: DateTime.formatIso(message.createdAt),
        ownTurn: run === undefined || run.userMessageId === message.id,
      },
    );
  });

  /** A send to a linked environment shows here only as a tool call. So does what the agent asked for. */
  const hearTool = Effect.fn("OpenWork.hearTool")(function* (item: DynamicTool) {
    const input = Predicate.isObject(item.input) ? item.input : {};
    const output = compactDynamicToolOutput(item.output, item.toolName);
    const threadId = output?.threadId;
    if (threadId === undefined || output?.isError === true || output?.taskId !== undefined) return;
    const environmentId =
      typeof input.environmentId === "string" && input.environmentId !== hereId
        ? input.environmentId
        : undefined;
    const minutes = typeof input.reportInMinutes === "number" ? input.reportInMinutes : undefined;
    const target = { threadId, ...(environmentId === undefined ? {} : { environmentId }) };
    const sentAt = item.startedAt ?? item.updatedAt;
    // From the start of the call: a provider can send a finished call again, with a new time.
    const dueAt =
      minutes === undefined || minutes === 0
        ? {}
        : { dueAt: DateTime.formatIso(DateTime.add(sentAt, { minutes })) };
    const { thread } = yield* threads.getThreadRecords(item.threadId, []);
    const open = thread.openWork?.items.find(
      (candidate) => openWorkKey(candidate) === openWorkKey(target),
    );
    if (minutes === 0) {
      const askId = output?.messageId ?? open?.lastAskId;
      if (environmentId === undefined && open !== undefined && askId === open.lastAskId)
        yield* record(
          item.threadId,
          {
            type: "unasked",
            key: openWorkKey(target),
            askId,
            at: DateTime.formatIso(item.updatedAt),
          },
          `unasked:${item.id}`,
        );
      return;
    }
    if (environmentId === undefined) {
      if (dueAt.dueAt === undefined) return;
      const shell = yield* threads.getThreadShell(ThreadId.make(threadId));
      if (shell === null || !isListedThreadLineage(shell.lineage)) return;
      yield* ask(
        item.threadId,
        { ...target, title: shell.title },
        {
          // Its message was heard before, so this only sets the time.
          askId: open?.lastAskId ?? output?.messageId ?? item.id,
          at: open?.lastAskedAt ?? DateTime.formatIso(sentAt),
          ownTurn: true,
          ...dueAt,
        },
      );
      return;
    }
    const title = /^\[(.*)\]\(/su.exec(output?.link ?? "")?.[1]?.replace(/\\(.)/gu, "$1");
    yield* ask(
      item.threadId,
      { ...target, title: title ?? threadId },
      {
        askId: output?.messageId ?? item.id,
        at: DateTime.formatIso(sentAt),
        ownTurn: !STEERED.test(Option.getOrElse(encodeOutput(item.output), () => "")),
        ...dueAt,
      },
    );
  });

  /** T3 acts in a linked environment as the thread that sent the work. */
  const scopeOf = (sender: Sender, item: CosmosOpenWorkItem) => ({
    environmentId: hereId,
    requestNamespace: `open-work:${sender.id}`,
    thread: {
      threadId: sender.id,
      providerSessionId: `open-work:${item.threadId}`,
      providerInstanceId: sender.providerInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration" as const]),
    issuedAt: 0,
  });

  const lookThere = Effect.fn("OpenWork.lookThere")(function* (
    sender: Sender,
    item: CosmosOpenWorkItem & { readonly environmentId: string },
  ) {
    const askedAt = item.lastAskedAt;
    let turnStartedAt: number | null | undefined;
    const state = yield* forwarding
      .readThread(scopeOf(sender, item), EnvironmentId.make(item.environmentId), {
        threadId: ThreadId.make(item.threadId),
        limit: 1,
        maxCharsPerItem: 1,
        runLimit: 1,
      })
      .pipe(
        Effect.map(({ thread, recentRuns }): WorkerState => {
          const activeAt = Date.parse(thread.updatedAt);
          const run = recentRuns[0];
          if (run !== undefined)
            turnStartedAt = run.startedAt == null ? null : Date.parse(run.startedAt);
          if (thread.archived)
            return { type: "stopped", since: activeAt, completed: false, away: true };
          if (thread.activeRunId !== null) return { type: "working", activeAt };
          if (thread.pendingRequestCount > 0 || (thread.asksUserSince ?? "") > askedAt)
            return { type: "asks" };
          const isNoWork = new Set([
            openWorkTaskId({ threadId: sender.id, environmentId: hereId }),
            // A promise that it broke.
            openWorkTaskId({ threadId: item.threadId }),
          ]);
          const goesOn =
            RUNNING.has(thread.status) ||
            (thread.pendingBackgroundTasks ?? []).some(
              (task) =>
                task.kind === "subagent" ||
                task.awaited === true ||
                isPullRequestWatchTask(task) ||
                (isOpenWorkTask(task) && !isNoWork.has(task.taskId)),
            );
          return goesOn
            ? { type: "working", activeAt }
            : {
                type: "stopped",
                since: Date.parse(run?.completedAt ?? thread.updatedAt),
                completed: thread.status === "completed",
                ...(thread.settled ? { settled: true } : {}),
              };
        }),
        Effect.timeout("10 seconds"),
        Effect.catch((error) =>
          Effect.succeed<WorkerState>(
            error._tag === "OrchestratorMcpFailure" && error.code === "thread_not_found"
              ? { type: "stopped", since: 0, completed: false, away: true }
              : { type: "unreachable" },
          ),
        ),
      );
    const at = yield* Clock.currentTimeMillis;
    const key = remoteKey(sender.id, item);
    const known = remote.get(key);
    // One read that fails is a hiccup of the network.
    const misses = state.type === "unreachable" ? (known?.misses ?? 0) + 1 : 0;
    remote.set(
      key,
      misses > 0 && misses < MISSES_LIMIT
        ? { state: { type: "unknown" }, turnStartedAt: undefined, ...known, at, misses }
        : { state, turnStartedAt, at, misses },
    );
  });

  /**
   * Reads the threads in linked environments that are due for a look, apart from the rest: a
   * machine that is away must hold nobody up. Tells which senders have news to look at.
   */
  const lookAway = Effect.fn("OpenWork.lookAway")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const news = new Set<ThreadId>();
    const reads: Array<Effect.Effect<void>> = [];
    const findReads = Effect.fnUntraced(function* (senderId: ThreadId) {
      const sender = yield* threads.getThreadShell(senderId);
      if (sender === null || sender.deletedAt !== null) return;
      const { thread } = yield* threads.getThreadRecords(senderId, []);
      for (const item of thread.openWork?.items ?? []) {
        const { environmentId } = item;
        if (environmentId === undefined) continue;
        const known = remote.get(remoteKey(senderId, item));
        if (known !== undefined && nowMs - known.at < REMOTE_LOOK_MS) continue;
        news.add(senderId);
        reads.push(
          lookThere(sender, { ...item, environmentId }).pipe(
            Effect.catchCause(warn(`could not look at ${item.threadId}`)),
          ),
        );
      }
    });
    // One that cannot be read must not hide the others.
    for (const senderId of senders.keys())
      yield* findReads(senderId).pipe(Effect.catchCause(warn(`could not read ${senderId}`)));
    yield* Effect.all(reads, { concurrency: 4, discard: true });
    return news;
  });

  /** Whether the thread waits for work that neither leads back to `askerId` nor was given up. */
  const waitsElsewhere = Effect.fn("OpenWork.waitsElsewhere")(function* (
    threadId: ThreadId,
    askerId: ThreadId,
  ) {
    const leadsBack = Effect.fnUntraced(function* (from: ThreadId) {
      const seen = new Set<string>();
      let isBack = false;
      let next: ReadonlyArray<string> = [from];
      for (let step = 0; step < CHAIN_LIMIT && next.length > 0; step += 1) {
        const further: string[] = [];
        for (const id of next) {
          if (id === askerId) {
            isBack = true;
            continue;
          }
          if (seen.has(id)) continue;
          seen.add(id);
          const shell = yield* threads.getThreadShell(ThreadId.make(id));
          // Somebody on the way is at work, so the chain moves.
          if (isLive(shell) && (shell.activeRunId !== null || RUNNING.has(shell.status)))
            return false;
          const { thread } = yield* threads.getThreadRecords(ThreadId.make(id), []);
          for (const item of thread.openWork?.items ?? [])
            if (item.environmentId === undefined) further.push(item.threadId);
        }
        next = further;
      }
      return isBack;
    });
    const { thread } = yield* threads.getThreadRecords(threadId, []);
    for (const item of thread.openWork?.items ?? []) {
      if (item.silentAt !== undefined || isOwnWork(threadId, item)) continue;
      if (item.environmentId !== undefined || !(yield* leadsBack(ThreadId.make(item.threadId))))
        return true;
    }
    return false;
  });

  /** Where the worker is in the newest message's turn. */
  const readTurnStart = (senderId: ThreadId, item: CosmosOpenWorkItem) =>
    item.environmentId !== undefined
      ? Effect.sync(() => remote.get(remoteKey(senderId, item))?.turnStartedAt)
      : sql<{ readonly started_at: string | null; readonly own: number }>`
          SELECT json_extract(run.payload_json, '$.startedAt') AS started_at,
            json_extract(run.payload_json, '$.userMessageId') = message.message_id AS own
          FROM orchestration_v2_projection_messages message
          JOIN orchestration_v2_projection_runs run ON run.run_id = message.run_id
          WHERE message.message_id = ${item.lastAskId}
        `.pipe(
          Effect.map(([run]) =>
            run === undefined || run.own !== 1
              ? undefined
              : run.started_at === null
                ? null
                : Date.parse(run.started_at),
          ),
        );

  /** A thread there that no read reaches at all is out of reach, whatever the reason. */
  const knownRemote = (
    senderId: ThreadId,
    item: CosmosOpenWorkItem,
    nowMs: number,
  ): WorkerState => {
    const key = remoteKey(senderId, item);
    const state: WorkerState = remote.get(key)?.state ?? { type: "unknown" };
    if (state.type !== "unknown") {
      unknownSince.delete(key);
      return state;
    }
    const since = unknownSince.get(key) ?? nowMs;
    unknownSince.set(key, since);
    return nowMs - since > UNKNOWN_LIMIT_MS ? { type: "unreachable" } : state;
  };

  /** What completed turns of the thread did about the worker's thread since it was told. */
  const readActs = Effect.fn("OpenWork.readActs")(function* (
    threadId: ThreadId,
    workerId: string,
    since: {
      readonly toldAt: string;
      readonly endedAt: number;
      /** The turn that heard of this work and of nothing else. */
      readonly ownRunId: string | null;
    },
  ) {
    let movedOn: {
      readonly runId: string;
      readonly sent: boolean;
      readonly startedAt: string;
    } | null = null;
    let read: { readonly runId: string; readonly startedAt: string } | null = null;
    const calls = yield* sql<{
      readonly run_id: string;
      readonly started_at: string;
      readonly updated_at: string;
      readonly tool: string | null;
      readonly action: string | null;
      readonly shows: number;
      readonly names: number;
    }>`
      SELECT item.run_id, item.updated_at,
        coalesce(json_extract(run.payload_json, '$.startedAt'), item.updated_at) AS started_at,
        json_extract(item.payload_json, '$.toolName') AS tool,
        json_extract(item.payload_json, '$.input.action') AS action,
        instr(item.payload_json, '"htmlRender"') > 0 AS shows,
        instr(json_extract(item.payload_json, '$.input'), ${workerId}) > 0 AS names
      FROM (
        SELECT run_id, type, status, updated_at, payload_json
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} ORDER BY ordinal DESC LIMIT ${TOUCH_WINDOW}
      ) item
      JOIN orchestration_v2_projection_runs run ON run.run_id = item.run_id
      WHERE item.type IN ('dynamic_tool', 'command_execution') AND item.status = 'completed'
        AND item.updated_at > ${since.toldAt} AND run.status = 'completed'
      ORDER BY item.updated_at
    `;
    for (const call of calls) {
      const tool = resolveT3McpToolId(call.tool) ?? "";
      const names = call.names === 1;
      const isAfterEnd = Date.parse(call.updated_at) > since.endedAt;
      const putsAway =
        names &&
        (tool === "t3_thread_interrupt" ||
          (tool === "t3_thread_organize" && PUTTING_AWAY.has(call.action ?? "")));
      const sent = names && SENDING_TOOLS.has(tool);
      const showsOrSends = isAfterEnd && (MOVING_TOOLS.has(tool) || call.shows === 1);
      // Without its name, a card or new work is about this only in a turn that heard of nothing else.
      if (putsAway || (showsOrSends && (names || call.run_id === since.ownRunId)))
        movedOn = { runId: call.run_id, sent, startedAt: call.started_at };
      if (names && isAfterEnd) read = { runId: call.run_id, startedAt: call.started_at };
    }
    return { movedOn, read };
  });

  /** The turn that a message of T3 started, or joined. */
  const readWakeRun = (messageId: string | undefined) =>
    messageId === undefined
      ? Effect.undefined
      : sql<{
          readonly run_id: string;
          readonly completed_at: string | null;
          readonly own: number;
          readonly heard: number;
        }>`
          SELECT run.run_id, run.completed_at,
            json_extract(run.payload_json, '$.userMessageId') = message.message_id AS own, (
            SELECT count(*) FROM orchestration_v2_projection_messages other
            WHERE other.run_id = run.run_id AND other.role = 'user'
          ) AS heard
          FROM orchestration_v2_projection_messages message
          JOIN orchestration_v2_projection_runs run ON run.run_id = message.run_id
          WHERE message.message_id = ${messageId}
        `.pipe(Effect.map(([run]) => run));

  /** Since it broke its promise the thread showed a page or gave a new promise, or the reader wrote. */
  const hasSettledOwn = Effect.fn("OpenWork.hasSettledOwn")(function* (
    threadId: ThreadId,
    since: string,
  ) {
    const messages = yield* sql<{ readonly role: string; readonly text: string | null }>`
      SELECT role, json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND created_at > ${since}
        AND json_extract(payload_json, '$.scheduledTaskId') IS NULL
        AND (
          (role = 'user' AND json_extract(payload_json, '$.createdBy') = 'user')
          OR (role = 'assistant' AND json_extract(payload_json, '$.text') LIKE '⏳%')
        )
    `;
    // An answer to a card is about that card.
    if (
      messages.some(({ role, text }) =>
        role === "user"
          ? answeredPageNames(text ?? "").length === 0
          : readPromise(text ?? "") !== null,
      )
    )
      return true;
    const calls = yield* callsSince(threadId, since);
    return calls.some((call) => call.shows === 1) || (yield* hasReported(threadId, calls));
  });

  const callsSince = (threadId: ThreadId, since: string) =>
    sql<{ readonly tool: string | null; readonly target: string | null; readonly shows: number }>`
      SELECT json_extract(payload_json, '$.toolName') AS tool,
        json_extract(payload_json, '$.input.threadId') AS target,
        instr(payload_json, '"htmlRender"') > 0 AS shows
      FROM (
        SELECT type, status, updated_at, payload_json
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} ORDER BY ordinal DESC LIMIT ${TOUCH_WINDOW}
      )
      WHERE type = 'dynamic_tool' AND status = 'completed' AND updated_at > ${since}
    `;

  /** Whether one of the calls wrote to a thread that had written here, so gave the work. */
  const hasReported = Effect.fn("OpenWork.hasReported")(function* (
    threadId: ThreadId,
    calls: Effect.Success<ReturnType<typeof callsSince>>,
  ) {
    const targets = new Set(
      calls.flatMap(({ tool, target }) =>
        target !== null && resolveT3McpToolId(tool) === "t3_thread_send" ? [target] : [],
      ),
    );
    for (const target of targets) if (yield* wrote(threadId, target, "")) return true;
    return false;
  });

  const readFrontFacts = Effect.fn("OpenWork.readFrontFacts")(function* (
    senderId: ThreadId,
    item: CosmosOpenWorkItem,
    worker: WorkerState,
    front: Front | null,
  ) {
    const nothing = { hearing: false, dealt: false };
    const { frontTriedAt, frontWokenBy } = item;
    if (frontTriedAt === undefined || frontWokenBy === undefined || front === null) return nothing;
    // Nothing is left to bring on there, so one word about it is enough.
    const isAway = worker.type === "stopped" && worker.away === true;
    if (front.environmentId !== undefined) {
      // Its tool calls are not here, only what came of them: a message or a new turn there, or the
      // thread put away.
      const hasWritten = yield* wrote(ThreadId.make(item.threadId), front.threadId, frontTriedAt);
      const ranAgain =
        worker.type === "stopped" && worker.completed && worker.since > Date.parse(frontTriedAt);
      const settled = worker.type === "stopped" && worker.settled === true;
      return {
        hearing: false,
        dealt: hasWritten || isAway || settled || (ranAgain && !isOwnWork(senderId, item)),
      };
    }
    const run = yield* readWakeRun(frontWokenBy);
    const hearing = run !== undefined && run.completed_at === null;
    if (isAway) return { hearing, dealt: run !== undefined && !hearing };
    const { movedOn, read } = yield* readActs(front.threadId, item.threadId, {
      toldAt: frontTriedAt,
      endedAt: worker.type === "stopped" ? worker.since : 0,
      ownRunId: run?.own === 1 && run.heard === 1 ? run.run_id : null,
    });
    // As the sender it is held to the sender's rules.
    if (front.threadId === senderId)
      return { hearing, dealt: isOwnWork(senderId, item) && movedOn !== null };
    // To read that a promise was broken does not keep it.
    const dealt =
      movedOn !== null ||
      (read !== null &&
        !isOwnWork(senderId, item) &&
        worker.type === "stopped" &&
        worker.completed);
    if (
      movedOn?.sent === true &&
      !(yield* follows(front.threadId, item)) &&
      // It may have the report already.
      !(yield* wrote(front.threadId, item.threadId, movedOn.startedAt))
    )
      // Now the front thread waits for the report, so the work is on its list before it leaves this one.
      yield* putOnList(front.threadId, item, {
        askId: `front:${frontWokenBy}`,
        at: isoOf(yield* Clock.currentTimeMillis),
      });
    return { hearing, dealt };
  });

  const putOnList = Effect.fn("OpenWork.putOnList")(function* (
    ownerId: ThreadId,
    { threadId, environmentId, title }: CosmosOpenWorkItem,
    ask: { readonly askId: string; readonly at: string; readonly dueAt?: string },
  ) {
    yield* record(
      ownerId,
      {
        type: "asked",
        target: { threadId, title, ...(environmentId === undefined ? {} : { environmentId }) },
        ownTurn: true,
        ...ask,
      },
      `put:${ask.askId}`,
    );
    senders.set(ownerId, new Set([...(senders.get(ownerId) ?? []), threadId]));
  });

  const follows = (threadId: ThreadId, item: CosmosOpenWorkItem) =>
    Effect.map(threads.getThreadRecords(threadId, []), ({ thread }) =>
      (thread.openWork?.items ?? []).some((other) => openWorkKey(other) === openWorkKey(item)),
    );

  const readFacts = Effect.fn("OpenWork.readFacts")(function* (
    sender: Sender,
    item: CosmosOpenWorkItem,
    front: Front | null,
    nowMs: number,
  ) {
    const workerId = ThreadId.make(item.threadId);
    const isOwn = isOwnWork(sender.id, item);
    const shell = item.environmentId === undefined ? yield* threads.getThreadShell(workerId) : null;
    const worker: WorkerState =
      item.environmentId === undefined
        ? workerStateOf(
            shell,
            item.lastAskedAt,
            isLive(shell) && !isOwn && (yield* waitsElsewhere(workerId, sender.id)),
            nowMs,
          )
        : knownRemote(sender.id, item, nowMs);
    const heard = yield* sql<{
      readonly message_id: string;
      readonly created_at: string;
      readonly run_id: string | null;
      readonly notice: number;
    }>`
      SELECT message_id, created_at, run_id,
        json_extract(payload_json, '$.notification.source.launchedThreadId') IS NOT NULL AS notice
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${sender.id} AND role = 'user' AND created_at > ${item.askedAt}
        AND json_extract(payload_json, '$.delegatedCompletion') IS NULL
        AND ${item.threadId} IN (
          json_extract(payload_json, '$.senderThreadId'),
          json_extract(payload_json, '$.linkedSender.threadId'),
          CASE WHEN message_id LIKE 'message:launch-notice:%'
            THEN json_extract(payload_json, '$.notification.source.launchedThreadId') END
        )
      ORDER BY created_at
    `;
    const notices = heard.filter((row) => row.notice === 1);
    const pending = yield* sql<{ readonly found: number }>`
      SELECT EXISTS (
        SELECT 1 FROM launch_notices
        WHERE caller_thread_id = ${sender.id} AND thread_id = ${item.threadId}
      ) AS found
    `;
    let heardWake = false;
    let movedOn: Effect.Success<ReturnType<typeof readActs>>["movedOn"] = null;
    let read: Effect.Success<ReturnType<typeof readActs>>["read"] = null;
    const toldAt = item.wokenAt ?? item.silentAt;
    if (toldAt !== undefined) {
      // What the sender saw before the worker stopped says nothing about how it ended.
      const endedAt = worker.type === "stopped" ? worker.since : 0;
      const wakeRun = yield* readWakeRun(item.wokenBy);
      heardWake = wakeRun !== undefined && wakeRun.completed_at !== null;
      const acts = yield* readActs(sender.id, item.threadId, {
        toldAt,
        endedAt,
        ownRunId: wakeRun?.own === 1 && wakeRun.heard === 1 ? wakeRun.run_id : null,
      });
      movedOn = acts.movedOn;
      read = acts.read;
    }
    return {
      worker,
      reports: heard.filter((row) => row.notice === 0).map((row) => Date.parse(row.created_at)),
      launchNotice: {
        pending: pending[0]?.found === 1,
        deliveredAt: notices.length === 0 ? null : Date.parse(notices.at(-1)!.created_at),
      },
      sender: {
        gone: isOwn || !isLive(sender),
        busy: sender.activeRunId !== null || RUNNING.has(sender.status),
        heardWake,
        movedOn,
        read,
        settledOwn:
          isOwn &&
          (!isLive(sender) ||
            sender.settledOverride === "settled" ||
            (yield* hasSettledOwn(sender.id, item.askedAt))),
      },
      front: yield* readFrontFacts(sender.id, item, worker, front),
      turnStartedAt: yield* readTurnStart(sender.id, item),
      // What a thread says after this is about what comes next, such as a new promise.
      endedAt: {
        own: item.askedAt,
        front: item.silentAt,
        report: heard.findLast((row) => row.notice === 0)?.created_at,
        sender: (movedOn ?? read)?.startedAt,
      },
      reportRunId: heard.findLast((row) => row.notice === 0)?.run_id ?? null,
      noticeId: notices.at(-1)?.message_id ?? null,
    } satisfies OpenWorkFacts & {
      readonly endedAt: Record<"own" | "front" | "report" | "sender", string | undefined>;
      readonly reportRunId: string | null;
      readonly noticeId: string | null;
    };
  });

  const wake = (
    senderId: ThreadId,
    item: CosmosOpenWorkItem,
    reason: "stopped" | "late" | "unreachable",
    id: string,
  ) => {
    const text = wakeText(item, linkTo(item), reason);
    return dispatchWake(
      senderId,
      item,
      id,
      text,
      reason === "late" ? "Report is late" : "No report came",
    );
  };

  const dispatchWake = (
    threadId: ThreadId,
    item: CosmosOpenWorkItem,
    id: string,
    text: string,
    summary: string,
  ) => {
    const target = ThreadId.make(item.threadId);
    return threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:open-work-wake:${id}`),
      threadId,
      messageId: MessageId.make(wakeMessageId(id)),
      text,
      notification: {
        source: { kind: "system", launchedThreadId: target },
        threads: [
          {
            threadId: target,
            ...(item.environmentId === undefined
              ? {}
              : { environmentId: EnvironmentId.make(item.environmentId) }),
          },
        ],
        outcome: "unknown",
        summary,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  };

  const linkTo = (item: CosmosOpenWorkItem) =>
    formatThreadLink(
      {
        environmentId:
          item.environmentId === undefined ? hereId : EnvironmentId.make(item.environmentId),
        threadId: ThreadId.make(item.threadId),
      },
      item.title,
    );

  /** One at a time, and apart from the rest: a machine that is away must hold nobody up. */
  const remoteFront = yield* Semaphore.make(1);

  const tellFrontThere = Effect.fn("OpenWork.tellFrontThere")(function* (
    sender: Sender,
    item: CosmosOpenWorkItem,
    environmentId: EnvironmentId,
    threadId: ThreadId,
    message: string,
    clientRequestId: string,
  ) {
    // A deleted thread can call nobody, so its worker speaks for it.
    const caller =
      sender.deletedAt === null
        ? sender
        : item.environmentId === undefined
          ? yield* threads.getThreadShell(ThreadId.make(item.threadId))
          : null;
    if (caller === null || caller.deletedAt !== null) {
      yield* Effect.logWarning("Open work: no thread is left here to tell the front thread", {
        threadId: item.threadId,
      });
      return false;
    }
    return yield* forwarding
      .call(scopeOf(caller, item), OrchestratorToolkit.tools.t3_thread_send, environmentId, {
        threadId,
        message,
        mode: "queue",
        clientRequestId,
      })
      .pipe(
        Effect.as(true),
        Effect.timeout(FRONT_TIMEOUT),
        Effect.catch((cause) =>
          Effect.logWarning("Open work: the front thread could not be told of stalled work", {
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
  });

  /** Tells the front thread of stalled work, and notes that it was tried or done. */
  const wakeFront = Effect.fn("OpenWork.wakeFront")(function* (
    sender: Sender,
    item: CosmosOpenWorkItem,
    front: Front,
    at: string,
  ) {
    const about = { key: openWorkKey(item), askId: item.lastAskId, at };
    const text = frontText(item, {
      worker: linkTo(item),
      sender: isOwnWork(sender.id, item)
        ? null
        : formatThreadLink({ environmentId: hereId, threadId: sender.id }, sender.title),
    });
    const note = (id: string, told: boolean) =>
      record(
        sender.id,
        { type: "front-tried", ...about, ...(told ? { messageId: wakeMessageId(id) } : {}) },
        `front-${told ? "told" : "tried"}:${item.lastAskId}:${at}`,
      );
    if (front.environmentId === undefined) {
      const id = `front:${sender.id}:${item.lastAskId}:${at}`;
      const shell = yield* threads.getThreadShell(front.threadId);
      const told =
        isLive(shell) &&
        (yield* dispatchWake(front.threadId, item, id, text, "Work is stalled").pipe(
          Effect.as(true),
          Effect.catchTags({
            OrchestratorDispatchError: (cause) => refused(item, cause),
            OrchestratorCommandPreviouslyRejectedError: (cause) => refused(item, cause),
          }),
        ));
      return yield* note(id, told);
    }
    // The same id until it is known to have arrived, so a late answer does not send it twice.
    const id = `front:${sender.id}:${item.lastAskId}:${item.silentAt}:${item.frontWakes ?? 0}`;
    yield* note(id, false);
    yield* remoteFront
      .withPermits(1)(tellFrontThere(sender, item, front.environmentId, front.threadId, text, id))
      .pipe(
        Effect.flatMap((told) => (told ? note(id, true) : Effect.void)),
        Effect.catchCause(warn(`the front thread did not hear of ${item.threadId}`)),
        // The look at this item ends before the other machine answers.
        Effect.forkIn(scope),
      );
  });

  /**
   * Puts the work of a thread that is gone on the list of the front thread here. False: nobody has
   * it yet, and it has to be tried again.
   */
  const handOver = Effect.fn("OpenWork.handOver")(function* (
    sender: Sender,
    item: CosmosOpenWorkItem,
    front: Front | null,
  ) {
    // Nobody is left who wants the thread's own result, or a report of the front thread.
    if (
      isOwnWork(sender.id, item) ||
      (front?.threadId === item.threadId && item.environmentId === undefined)
    )
      return true;
    const nowMs = yield* Clock.currentTimeMillis;
    const facts = yield* readFacts(sender, item, front, nowMs);
    if (nextOpenWorkStep(item, facts, nowMs).type === "close") return true;
    // The report is here, so the work is over as soon as the worker stops.
    const isReported =
      facts.reports.length >= item.asks &&
      Math.max(...facts.reports) > Date.parse(item.lastAskedAt);
    if (isReported && facts.worker.type === "working") return false;
    const shell = front === null ? null : yield* threads.getThreadShell(front.threadId);
    if (front !== null && isLive(shell)) {
      yield* putOnList(front.threadId, item, {
        askId: item.lastAskId,
        at: item.askedAt,
        ...(item.dueAt === undefined ? {} : { dueAt: item.dueAt }),
      });
      return true;
    }
    // Nobody hears of the work yet, so at least its own thread must not stay asleep.
    const worker =
      item.environmentId === undefined
        ? yield* threads.getThreadShell(ThreadId.make(item.threadId))
        : null;
    if (isLive(worker) && worker.snoozedUntil != null)
      yield* threads.dispatch({
        type: "thread.unsnooze",
        commandId: CommandId.make(`server:open-work-release:${item.lastAskId}`),
        threadId: worker.id,
        reason: "user",
      });
    return false;
  });

  const advance = Effect.fn("OpenWork.advance")(function* (
    senderId: ThreadId,
    sender: Sender,
    item: CosmosOpenWorkItem,
    front: Front | null,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const at = isoOf(nowMs);
    const facts = yield* readFacts(sender, item, front, nowMs);
    const step = nextOpenWorkStep(item, facts, nowMs);
    const about = { key: openWorkKey(item), askId: item.lastAskId };
    // Each command is taken once, so the count makes the next wake a new one.
    const wakeId = `${item.lastAskId}:${item.askedAt}:${item.wakes ?? 0}`;
    switch (step.type) {
      case "wait":
        return;
      case "close":
        return yield* record(
          senderId,
          {
            type: "closed",
            ...about,
            at: facts.endedAt[step.by] ?? at,
            ...(step.by === "report" && facts.reportRunId !== null
              ? { runId: facts.reportRunId }
              : step.by === "sender"
                ? { runId: step.runId, ...(step.read ? { isResult: true as const } : {}) }
                : {}),
          },
          // It can be opened again under the same message, and then has to close again.
          `closed:${about.askId}:${at}`,
        );
      case "wake": {
        const id = `${senderId}:${wakeId}`;
        const taken = yield* wake(senderId, item, step.reason, id).pipe(
          Effect.as(true),
          // Asked again, the same command is refused again, so only the front thread is left to tell.
          Effect.catchTags({
            OrchestratorDispatchError: (cause) => refused(item, cause),
            OrchestratorCommandPreviouslyRejectedError: (cause) => refused(item, cause),
          }),
        );
        yield* record(
          senderId,
          { type: "woke", ...about, at, reason: step.reason, messageId: wakeMessageId(id) },
          `woke:${wakeId}`,
        );
        if (!taken) yield* record(senderId, { type: "silent", ...about, at }, `unheard:${wakeId}`);
        return;
      }
      case "woken":
        return yield* record(
          senderId,
          {
            type: "woke",
            ...about,
            at: isoOf(step.at),
            reason: "stopped",
            messageId: facts.noticeId ?? "",
          },
          `noticed:${wakeId}`,
        );
      case "extend":
        return yield* record(
          senderId,
          { type: "extended", ...about, dueAt: isoOf(nowMs + EXTEND_MS) },
          `extended:${wakeId}:${at}`,
        );
      case "stall":
        return yield* record(
          senderId,
          { type: "silent", ...about, at },
          // It can go on and stall again without a wake between.
          `silent:${wakeId}:${at}`,
        );
      case "wake-front": {
        // Without a front thread, its own sender hears of it again.
        const target = front ?? (facts.sender.gone ? null : { threadId: senderId });
        if (target === null) return;
        return yield* wakeFront(sender, item, target, at);
      }
    }
  });

  /** Takes each open item of the sender one step further. */
  const lookAt = Effect.fn("OpenWork.lookAt")(function* (senderId: ThreadId) {
    const { thread } = yield* threads.getThreadRecords(senderId, []);
    const items = thread.openWork?.items ?? [];
    if (items.length === 0) {
      senders.delete(senderId);
      return;
    }
    senders.set(senderId, new Set(items.map((item) => item.threadId)));
    const sender: Sender = (yield* threads.getThreadShell(senderId)) ?? {
      ...thread,
      activeRunId: null,
      status: "idle",
      deletedAt: thread.deletedAt ?? (yield* DateTime.now),
    };
    const front = yield* readFront;
    const isDeleted = sender.deletedAt !== null;
    // A thread that is gone wakes for nothing, so a front thread here takes its work over. One on
    // another machine hears of the work when it is stalled.
    const isHandedOver =
      !isLive(sender) && (front === null ? isDeleted : front.environmentId === undefined);
    const takeOver = Effect.fnUntraced(function* (item: CosmosOpenWorkItem) {
      if (!(yield* handOver(sender, item, front))) return;
      yield* record(
        senderId,
        { type: "closed", key: openWorkKey(item), askId: item.lastAskId, at: item.lastAskedAt },
        `handed-over:${item.lastAskId}:${item.askedAt}`,
      );
    });
    yield* Effect.forEach(
      items,
      (item) =>
        (isHandedOver ? takeOver(item) : advance(senderId, sender, item, front)).pipe(
          Effect.catchCause(warn(`could not follow ${item.threadId}`)),
        ),
      { discard: true, concurrency: 4 },
    );
  });

  /** Threads that said they come back, and until when T3 believes them. */
  const promises = new Map<ThreadId, number>();

  /** An agent's own word that it comes back. Broken, it goes on the list like any stalled work. */
  const hearPromise = Effect.fn("OpenWork.hearPromise")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId);
    const nowMs = yield* Clock.currentTimeMillis;
    const promise = shell?.promise;
    if (
      !isLive(shell) ||
      promise == null ||
      shell.settledOverride === "settled" ||
      !isListedThreadLineage(shell.lineage)
    ) {
      promises.delete(threadId);
      return;
    }
    const wakesAt = millis(shell.snoozedUntil) ?? 0;
    const dueAt = Math.max(Date.parse(promise.dueAt), wakesAt);
    promises.set(threadId, dueAt);
    if (dueAt > nowMs || shell.activeRunId !== null || RUNNING.has(shell.status)) return;
    // Whoever sent it work hears that no report came, and that is the same news.
    for (const [senderId, workers] of senders)
      if (senderId !== threadId && workers.has(threadId)) return;
    const askId = `promise:${promise.createdAt}`;
    const at = isoOf(nowMs);
    const key = openWorkKey({ threadId });
    // It came back to the thread that it works for, and not to the reader.
    const reported = yield* hasReported(threadId, yield* callsSince(threadId, promise.createdAt));
    yield* record(
      threadId,
      { type: "asked", target: { threadId, title: promise.text }, askId, at, ownTurn: true },
      askId,
    );
    yield* record(
      threadId,
      reported ? { type: "closed", key, askId, at } : { type: "silent", key, askId, at },
      `${reported ? "kept" : "silent"}:${askId}`,
    );
    promises.delete(threadId);
    if (!reported) senders.set(threadId, new Set([threadId]));
  });

  /** `null`: every promise that is due. Else those of the threads where something happened. */
  const lookAtPromises = Effect.fn("OpenWork.lookAtPromises")(function* (
    changed: ReadonlySet<ThreadId> | null,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const due =
      changed ?? [...promises].flatMap(([threadId, dueAt]) => (dueAt <= nowMs ? [threadId] : []));
    for (const threadId of due)
      yield* hearPromise(threadId).pipe(Effect.catchCause(warn(`could not read ${threadId}`)));
  });

  const loadPromises = Effect.fn("OpenWork.loadPromises")(function* () {
    const [latest] = yield* sql<{ readonly updated_at: string | null }>`
      SELECT max(updated_at) AS updated_at FROM orchestration_v2_projection_threads
    `;
    if (latest?.updated_at == null) return;
    // From the end of the last server run, however long the machine was off.
    const since = isoOf(Date.parse(latest.updated_at) - PROMISES_FROM_MS);
    const rows = yield* sql<{ readonly thread_id: string }>`
      SELECT thread.thread_id FROM orchestration_v2_projection_threads thread
      WHERE thread.deleted_at IS NULL AND thread.archived_at IS NULL AND thread.updated_at > ${since}
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_messages message
          WHERE message.thread_id = thread.thread_id AND message.created_at > ${since}
            AND message.role = 'assistant'
            AND json_extract(message.payload_json, '$.text') LIKE '⏳%'
        )
    `;
    yield* lookAtPromises(new Set(rows.map((row) => ThreadId.make(row.thread_id))));
  });

  /** `null`: every thread that waits for work. Else those the thread takes part in. */
  const look = Effect.fn("OpenWork.look")(function* (changed: ReadonlySet<ThreadId> | null) {
    for (const [senderId, workers] of senders) {
      const own = changed?.has(senderId) === true;
      if (changed !== null && !own && ![...changed].some((id) => workers.has(id))) continue;
      yield* lookAt(senderId).pipe(Effect.catchCause(warn(`could not read ${senderId}`)));
    }
    const heard = [...freed];
    freed.clear();
    yield* lookAtPromises(new Set(heard));
  });

  /** False: not heard, and it has to be heard again. */
  const hear = (job: Exclude<Job, { readonly type: "look" }>) =>
    (job.type === "message" ? hearMessage(job.threadId, job.messageId) : hearTool(job.item)).pipe(
      Effect.retry(HEAR_RETRY),
      Effect.as(true),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logError("Open work: a sent message is not followed yet", {
              cause,
              job: job.type,
            }).pipe(Effect.as(false)),
      ),
    );

  /**
   * What was sent while nobody listened: around a restart, or after the events broke off. Each
   * message is recorded once, so hearing it again changes nothing.
   */
  const missedJobs = Effect.fn("OpenWork.missedJobs")(function* (since: string | null) {
    const [latest] = yield* sql<{ readonly updated_at: string | null }>`
      SELECT max(updated_at) AS updated_at FROM orchestration_v2_projection_threads
    `;
    if (latest?.updated_at == null) return [];
    const after = since ?? isoOf(Date.parse(latest.updated_at) - MISSED_MS);
    const touched = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND updated_at > ${after}
    `;
    const missed: Array<Exclude<Job, { readonly type: "look" }>> = [];
    for (const { thread_id } of touched) {
      const messages = yield* sql<{ readonly message_id: string }>`
        SELECT message_id FROM orchestration_v2_projection_messages
        WHERE thread_id = ${thread_id} AND created_at > ${after} AND role = 'user'
          AND json_extract(payload_json, '$.senderThreadId') IS NOT NULL
      `;
      const tools = yield* sql<{ readonly turn_item_id: string }>`
        SELECT turn_item_id FROM (
          SELECT turn_item_id, type, status, updated_at, payload_json
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${thread_id} ORDER BY ordinal DESC LIMIT ${TOUCH_WINDOW}
        )
        WHERE type = 'dynamic_tool' AND status = 'completed' AND updated_at > ${after}
          AND (payload_json LIKE '%t3_thread_send%' OR payload_json LIKE '%t3_thread_launch%')
      `;
      if (messages.length === 0 && tools.length === 0) continue;
      missed.push(
        ...messages.map(
          (row) =>
            ({
              type: "message",
              threadId: ThreadId.make(thread_id),
              messageId: MessageId.make(row.message_id),
            }) as const,
        ),
      );
      for (const row of tools) {
        const { turnItems } = yield* threads.getThreadRecords(
          ThreadId.make(thread_id),
          ["turnItems"],
          { turnItemId: TurnItemId.make(row.turn_item_id) },
        );
        for (const item of turnItems) if (isSendingTool(item)) missed.push({ type: "tool", item });
      }
    }
    return missed;
  });

  return { load, loadPromises, look, lookAtPromises, lookAway, hear, missedJobs };
});

const isSend = (
  message: OrchestrationV2ConversationMessage,
): message is OrchestrationV2ConversationMessage & { readonly senderThreadId: ThreadId } =>
  message.senderThreadId !== undefined &&
  message.senderThreadId !== message.threadId &&
  message.notification === undefined &&
  message.delegatedCompletion === undefined;

const isSendingTool = (item: OrchestrationV2TurnItem): item is DynamicTool =>
  item.type === "dynamic_tool" &&
  item.status === "completed" &&
  SENDING_TOOLS.has(resolveT3McpToolId(item.toolName) ?? "");

/** What an event can change here. */
export function openWorkJobs(event: OrchestrationV2DomainEvent): ReadonlyArray<Job> {
  const look = { type: "look", threadId: event.threadId } as const;
  switch (event.type) {
    // Reactors get no message events, but each message to a thread is an item of it too.
    case "turn-item.updated": {
      const item = event.payload;
      if (item.type === "notification") return [look];
      if (item.type === "user_message")
        return item.senderThreadId === undefined
          ? [look]
          : [{ type: "message", threadId: item.threadId, messageId: item.messageId }, look];
      return isSendingTool(item) ? [{ type: "tool", item }, look] : [];
    }
    case "run.updated":
      return event.payload.completedAt === null ? [] : [look];
    case "thread.archived":
    case "thread.deleted":
    case "runtime-request.updated":
      return [look];
    default:
      return [];
  }
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const follower = yield* makeFollower;
  const jobs = yield* Queue.unbounded<Job>();
  let heardAt: string | null = null;
  const catchUp = Effect.suspend(() => follower.missedJobs(heardAt)).pipe(
    Effect.flatMap((missed) => Queue.offerAll(jobs, [...missed, { type: "look", threadId: null }])),
    Effect.tapError((cause) => Effect.logWarning("Open work could not be read", { cause })),
    Effect.retry(READ_RETRY),
  );
  yield* forkParked(
    Effect.gen(function* () {
      yield* follower.load.pipe(
        Effect.tapError((cause) => Effect.logWarning("Open work could not be read", { cause })),
        Effect.retry(READ_RETRY),
      );
      let lookedAt = 0;
      let hasPromises = false;
      while (true) {
        const first = yield* Queue.take(jobs).pipe(Effect.timeoutOption(TICK));
        if (Option.isSome(first)) yield* Effect.sleep(REST);
        const batch = [...Option.toArray(first), ...(yield* Queue.clear(jobs))];
        const changed = new Set<ThreadId>();
        let all = false;
        for (const job of batch) {
          if (job.type !== "look") {
            if (!(yield* follower.hear(job)))
              yield* Effect.sleep(HEAR_AGAIN).pipe(
                Effect.andThen(Queue.offer(jobs, job)),
                Effect.forkChild,
              );
          } else if (job.threadId === null) all = true;
          else changed.add(job.threadId);
        }
        const nowMs = yield* Clock.currentTimeMillis;
        // A busy server never lets the queue rest, and time still has to pass here.
        const isDue = all || Math.abs(nowMs - lookedAt) >= Duration.toMillis(TICK);
        if (isDue) lookedAt = nowMs;
        yield* follower.lookAtPromises(changed);
        if (isDue && !hasPromises)
          hasPromises = yield* follower.loadPromises().pipe(
            Effect.as(true),
            Effect.catchCause((cause) =>
              warn("promises could not be read")(cause).pipe(Effect.as(false)),
            ),
          );
        else if (isDue) yield* follower.lookAtPromises(null);
        yield* follower.look(isDue ? null : changed);
      }
    }),
  );
  yield* forkParked(
    Effect.sleep(REMOTE_REST).pipe(
      Effect.andThen(follower.lookAway()),
      Effect.flatMap((news) =>
        Queue.offerAll(
          jobs,
          [...news].map((threadId) => ({ type: "look", threadId }) as const),
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Open work: could not look at linked environments", { cause }),
      ),
      Effect.forever,
    ),
  );
  yield* forkParked(
    Effect.gen(function* () {
      // Listens first and reads after a rest, so nothing falls between the two.
      yield* Effect.forkChild(Effect.sleep(REST).pipe(Effect.andThen(catchUp)));
      yield* Stream.runForEach(threads.streamReactorEvents("withTurnItems"), (event) => {
        heardAt = DateTime.formatIso(DateTime.subtract(event.occurredAt, { minutes: 1 }));
        return Queue.offerAll(jobs, openWorkJobs(event));
      });
    }).pipe(
      Effect.exit,
      Effect.tap((ended) => Effect.logWarning("Open work lost the thread events", { ended })),
      Effect.andThen(Effect.sleep(RELISTEN)),
      Effect.forever,
    ),
  );
});

export const layer = Layer.effectDiscard(make);
