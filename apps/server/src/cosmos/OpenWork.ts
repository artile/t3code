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
import {
  dropWorkLabel,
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
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import { forkParked } from "../serverActivation.ts";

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

const isLive = (thread: OrchestrationV2ThreadShell | null): thread is OrchestrationV2ThreadShell =>
  thread !== null && thread.deletedAt === null && thread.archivedAt === null;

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
  if (!isLive(thread)) return { type: "stopped", since: 0, completed: false };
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

const wakeMessageId = (id: string) => `message:open-work:${id}`;

const LedgerRow = Schema.fromJsonString(
  Schema.Struct({ items: Schema.Array(Schema.Struct({ threadId: Schema.String })) }),
);
const decodeLedgerRow = Schema.decodeUnknownOption(LedgerRow);

export const makeFollower = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const sql = yield* SqlClient.SqlClient;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const warn = (what: string) => (cause: Cause.Cause<unknown>) =>
    Cause.hasInterrupts(cause)
      ? Effect.interrupt
      : Effect.logWarning(`Open work: ${what}; it is tried again`, { cause });
  const unknownSince = new Map<string, number>();
  const remoteKey = (senderId: ThreadId, item: CosmosOpenWorkItem) =>
    `${senderId}:${openWorkKey(item)}:${item.lastAskId}`;
  const refused = (item: CosmosOpenWorkItem, cause: unknown) =>
    Effect.logWarning(`Open work: no agent could hear about ${item.threadId}`, { cause }).pipe(
      Effect.as(false),
    );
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

  const load = sql<{ readonly thread_id: string; readonly open_work: string }>`
    SELECT thread_id, json_extract(payload_json, '$.openWork') AS open_work
    FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL AND payload_json LIKE '%"openWork":{"items":[{%'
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

  const record = (threadId: ThreadId, change: OpenWorkChange, id: string) =>
    threads.dispatch({
      type: "thread.open-work.record",
      commandId: CommandId.make(`server:open-work:${threadId}:${id}`),
      threadId,
      change,
    });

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

  const lookThere = Effect.fn("OpenWork.lookThere")(function* (
    sender: OrchestrationV2ThreadShell,
    item: CosmosOpenWorkItem & { readonly environmentId: string },
  ) {
    const askedAt = item.lastAskedAt;
    let turnStartedAt: number | null | undefined;
    const state = yield* forwarding
      .readThread(
        {
          environmentId: hereId,
          requestNamespace: `open-work:${sender.id}`,
          thread: {
            threadId: sender.id,
            providerSessionId: `open-work:${item.threadId}`,
            providerInstanceId: sender.providerInstanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        },
        EnvironmentId.make(item.environmentId),
        { threadId: ThreadId.make(item.threadId), limit: 1, maxCharsPerItem: 1, runLimit: 1 },
      )
      .pipe(
        Effect.map(({ thread, recentRuns }): WorkerState => {
          const activeAt = Date.parse(thread.updatedAt);
          const run = recentRuns[0];
          if (run !== undefined)
            turnStartedAt = run.startedAt == null ? null : Date.parse(run.startedAt);
          if (thread.archived) return { type: "stopped", since: activeAt, completed: false };
          if (thread.activeRunId !== null) return { type: "working", activeAt };
          if (thread.pendingRequestCount > 0 || (thread.asksUserSince ?? "") > askedAt)
            return { type: "asks" };
          const waitsForSender = openWorkTaskId({ threadId: sender.id, environmentId: hereId });
          const goesOn =
            RUNNING.has(thread.status) ||
            (thread.pendingBackgroundTasks ?? []).some(
              (task) =>
                task.kind === "subagent" ||
                task.awaited === true ||
                isPullRequestWatchTask(task) ||
                (isOpenWorkTask(task) && task.taskId !== waitsForSender),
            );
          return goesOn
            ? { type: "working", activeAt }
            : {
                type: "stopped",
                since: Date.parse(run?.completedAt ?? thread.updatedAt),
                completed: thread.status === "completed",
              };
        }),
        Effect.timeout("10 seconds"),
        Effect.catch((error) =>
          Effect.succeed<WorkerState>(
            error._tag === "OrchestratorMcpFailure" && error.code === "thread_not_found"
              ? { type: "stopped", since: 0, completed: false }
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
      if (!isLive(sender)) return;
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
      if (item.silentAt !== undefined) continue;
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

  const readFacts = Effect.fn("OpenWork.readFacts")(function* (
    sender: OrchestrationV2ThreadShell,
    item: CosmosOpenWorkItem,
    nowMs: number,
  ) {
    const workerId = ThreadId.make(item.threadId);
    const shell = item.environmentId === undefined ? yield* threads.getThreadShell(workerId) : null;
    const worker: WorkerState =
      item.environmentId === undefined
        ? workerStateOf(
            shell,
            item.lastAskedAt,
            isLive(shell) && (yield* waitsElsewhere(workerId, sender.id)),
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
    let movedOn: OpenWorkFacts["sender"]["movedOn"] = null;
    let read: OpenWorkFacts["sender"]["read"] = null;
    let droppedAt: number | null = null;
    const toldAt = item.wokenAt ?? item.silentAt;
    if (toldAt !== undefined) {
      // What the sender saw before the worker stopped says nothing about how it ended.
      const endedAt = worker.type === "stopped" ? worker.since : 0;
      const [wakeRun] = yield* sql<{
        readonly run_id: string;
        readonly completed_at: string | null;
        readonly own: number;
        readonly wakes: number;
      }>`
        SELECT run.run_id, run.completed_at,
          json_extract(run.payload_json, '$.userMessageId') = message.message_id AS own, (
          SELECT count(*) FROM orchestration_v2_projection_messages other
          WHERE other.run_id = run.run_id AND (
            other.message_id LIKE 'message:open-work:%'
            OR other.message_id LIKE 'message:launch-notice:%'
          )
        ) AS wakes
        FROM orchestration_v2_projection_messages message
        JOIN orchestration_v2_projection_runs run ON run.run_id = message.run_id
        WHERE message.message_id = ${item.wokenBy ?? ""}
      `;
      heardWake = wakeRun !== undefined && wakeRun.completed_at !== null;
      const calls = yield* sql<{
        readonly run_id: string;
        readonly updated_at: string;
        readonly tool: string | null;
        readonly action: string | null;
        readonly shows: number;
        readonly names: number;
      }>`
        SELECT item.run_id, item.updated_at,
          json_extract(item.payload_json, '$.toolName') AS tool,
          json_extract(item.payload_json, '$.input.action') AS action,
          instr(item.payload_json, '"htmlRender"') > 0 AS shows,
          instr(json_extract(item.payload_json, '$.input'), ${item.threadId}) > 0 AS names
        FROM (
          SELECT run_id, type, status, updated_at, payload_json
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${sender.id} ORDER BY ordinal DESC LIMIT ${TOUCH_WINDOW}
        ) item
        JOIN orchestration_v2_projection_runs run ON run.run_id = item.run_id
        WHERE item.type IN ('dynamic_tool', 'command_execution') AND item.status = 'completed'
          AND item.updated_at > ${toldAt} AND run.status = 'completed'
        ORDER BY item.updated_at
      `;
      for (const call of calls) {
        const tool = resolveT3McpToolId(call.tool) ?? "";
        const names = call.names === 1;
        const isAfterEnd = Date.parse(call.updated_at) > endedAt;
        // Without its name, a card or new work is about this only in the turn that this wake began.
        const isOwnTurn =
          wakeRun?.own === 1 && wakeRun.wakes === 1 && call.run_id === wakeRun.run_id;
        const putsAway =
          names &&
          (tool === "t3_thread_interrupt" ||
            (tool === "t3_thread_organize" && PUTTING_AWAY.has(call.action ?? "")));
        const showsOrSends = MOVING_TOOLS.has(tool) || (call.shows === 1 && isAfterEnd);
        if (putsAway || (showsOrSends && (names || isOwnTurn))) movedOn = { runId: call.run_id };
        if (names && isAfterEnd) read = { runId: call.run_id };
      }
    }
    if (item.silentAt !== undefined) {
      const dropped = yield* sql<{ readonly created_at: string }>`
        SELECT created_at FROM orchestration_v2_projection_messages
        WHERE thread_id = ${sender.id} AND role = 'user' AND created_at > ${item.silentAt}
          AND json_extract(payload_json, '$.createdBy') = 'user'
          AND instr(json_extract(payload_json, '$.text'), ${dropWorkLabel(item.title)}) > 0
        ORDER BY created_at DESC LIMIT 1
      `;
      droppedAt = dropped[0] === undefined ? null : Date.parse(dropped[0].created_at);
    }
    return {
      worker,
      reports: heard.filter((row) => row.notice === 0).map((row) => Date.parse(row.created_at)),
      launchNotice: {
        pending: pending[0]?.found === 1,
        deliveredAt: notices.length === 0 ? null : Date.parse(notices.at(-1)!.created_at),
      },
      sender: {
        busy: sender.activeRunId !== null || RUNNING.has(sender.status),
        heardWake,
        movedOn,
        read,
        droppedAt,
      },
      turnStartedAt: yield* readTurnStart(sender.id, item),
      reportRunId: heard.findLast((row) => row.notice === 0)?.run_id ?? null,
      noticeId: notices.at(-1)?.message_id ?? null,
    } satisfies OpenWorkFacts & {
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
    const target = ThreadId.make(item.threadId);
    const environmentId =
      item.environmentId === undefined ? hereId : EnvironmentId.make(item.environmentId);
    return threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:open-work-wake:${id}`),
      threadId: senderId,
      messageId: MessageId.make(wakeMessageId(id)),
      text: wakeText(
        item,
        formatThreadLink({ environmentId, threadId: target }, item.title),
        reason,
      ),
      notification: {
        source: { kind: "system", launchedThreadId: target },
        threads: [
          {
            threadId: target,
            ...(item.environmentId === undefined ? {} : { environmentId }),
          },
        ],
        outcome: "unknown",
        summary: reason === "late" ? "Report is late" : "No report came",
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  };

  /**
   * Nobody is left to hear of the work, so its own thread must not stay asleep. An archived sender
   * keeps the item, and takes it up again when it comes back.
   */
  const release = Effect.fn("OpenWork.release")(function* (
    senderId: ThreadId,
    item: CosmosOpenWorkItem,
  ) {
    if (item.environmentId === undefined) {
      const worker = yield* threads.getThreadShell(ThreadId.make(item.threadId));
      if (isLive(worker) && worker.snoozedUntil != null)
        yield* threads.dispatch({
          type: "thread.unsnooze",
          commandId: CommandId.make(`server:open-work-release:${item.lastAskId}`),
          threadId: worker.id,
          reason: "user",
        });
    }
  });

  const advance = Effect.fn("OpenWork.advance")(function* (
    senderId: ThreadId,
    sender: OrchestrationV2ThreadShell | null,
    item: CosmosOpenWorkItem,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const at = isoOf(nowMs);
    if (!isLive(sender)) return yield* release(senderId, item);
    const facts = yield* readFacts(sender, item, nowMs);
    const step = nextOpenWorkStep(item, facts, nowMs);
    const about = { key: openWorkKey(item), askId: item.lastAskId };
    // Each command is taken once, so the count makes the next wake a new one.
    const wakeId = `${item.lastAskId}:${item.wakes ?? 0}`;
    switch (step.type) {
      case "wait":
        return;
      case "close":
        return yield* record(
          senderId,
          {
            type: "closed",
            ...about,
            at,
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
          // Asked again, the same command is refused again, so only the reader is left to tell.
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
          `extended:${wakeId}`,
        );
      case "tell-reader":
        return yield* record(senderId, { type: "silent", ...about, at }, `silent:${wakeId}`);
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
    const sender = yield* threads.getThreadShell(senderId);
    yield* Effect.forEach(
      items,
      (item) =>
        advance(senderId, sender, item).pipe(
          Effect.catchCause(warn(`could not follow ${item.threadId}`)),
        ),
      { discard: true, concurrency: 4 },
    );
  });

  /** `null`: every thread that waits for work. Else those the thread takes part in. */
  const look = Effect.fn("OpenWork.look")(function* (changed: ReadonlySet<ThreadId> | null) {
    for (const [senderId, workers] of senders) {
      const own = changed?.has(senderId) === true;
      if (changed !== null && !own && ![...changed].some((id) => workers.has(id))) continue;
      yield* lookAt(senderId).pipe(Effect.catchCause(warn(`could not read ${senderId}`)));
    }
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

  return { load, look, lookAway, hear, missedJobs };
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
