import { CommandId, ThreadId, type RunId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  isProviderNativeSubagentThread,
  type OrchestrationV2CardUpserted,
  type OrchestrationV2TurnFinish,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { openWorkKey } from "@t3tools/shared/openWork";
import { stableStringify } from "@t3tools/shared/relaySigning";
import {
  backgroundWorkHoldsCompletion,
  hasPendingBackgroundSubagent,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FiberMap from "effect/FiberMap";
import * as SqlClient from "effect/sql/SqlClient";
import { forkParked } from "../serverActivation.ts";
import * as Predicate from "effect/Predicate";
import * as OpenWork from "../cosmos/OpenWork.ts";
import { waitingQuestionCards } from "../cosmos/highlightQuestions.ts";
import { currentTurnFinish, finishInputs, isReadersMessage } from "../cosmos/waitingCards.ts";
import { pageCardId } from "../orchestration-v2/CardProjection.ts";
import { pullRequestWatchWillWake } from "../orchestration-v2/pullRequestWatch.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import { threadPullRequestsOf } from "../sourceControl/threadPullRequests.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import { publishCards } from "./finishCards.ts";
import { dispatchFailure, readCaller, unavailable } from "./threadAccess.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import type { FinishInput } from "./toolkits/finish/tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
type Report = Extract<FinishInput, { to: "orchestrator" }>;
type Routing = {
  targetThreadId?: ThreadId | undefined;
  delivered: boolean;
  reason?: string | undefined;
  reportKey?: string;
};
const hash = Effect.fn("FinishTurn.hash")(function* (parts: ReadonlyArray<unknown>) {
  const digest = yield* Digest.Digest;
  return yield* digest
    .digestHex(Digest.sha256, new TextEncoder().encode(stableStringify(parts)))
    .pipe(Effect.mapError(unavailable));
});
const route = Effect.fn("FinishTurn.route")(function* (
  input: Report,
  runId: RunId,
  readOnly: boolean,
  originRunId: RunId = runId,
  previous: {
    readonly at: string | undefined;
    readonly reportKeys: ReadonlyArray<string>;
    readonly open: ReturnType<typeof finishInputs>["open"];
  },
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const {
    thread: { threadId },
  } = yield* McpInvocationContext.requireThreadScope(scope, "t3_finish_turn");
  const runIds = originRunId === runId ? [runId] : [originRunId, runId];
  const { messages, turnItems } = yield* threads
    .getThreadRecords(threadId, ["messages", "turnItems"], {
      messageRunIds: runIds,
      messageRoles: ["user"],
      turnItemRunIds: runIds,
      turnItemTypes: ["dynamic_tool"],
      turnItemStatuses: ["completed"],
    })
    .pipe(Effect.mapError(unavailable));
  const environmentId = PeerForwarding.remoteTarget(scope, input.environmentId);
  if (environmentId && !input.targetThreadId)
    return yield* invalid("Pass targetThreadId with environmentId.");
  const targetThreadId =
    input.targetThreadId ??
    messages.findLast((message) => message.senderThreadId !== undefined)?.senderThreadId;
  if (!targetThreadId) return { delivered: false, reason: "no_owed_recipient" };
  if (targetThreadId === threadId && !environmentId)
    return yield* invalid("A report needs a different thread.");
  const target = { threadId: targetThreadId, ...(environmentId ? { environmentId } : {}) };
  const sent =
    scope.thread?.finishAttempt?.sentTo.has(openWorkKey(target)) ||
    turnItems.some((item) => {
      if (item.type !== "dynamic_tool" || resolveT3McpToolId(item.toolName) !== "t3_thread_send")
        return false;
      // What it sent before its last finish answers an earlier message.
      if (previous.at && item.startedAt && DateTime.formatIso(item.startedAt) <= previous.at)
        return false;
      const output = compactDynamicToolOutput(item.output, item.toolName);
      const sentEnvironment = Predicate.hasProperty(item.input, "environmentId")
        ? item.input.environmentId
        : undefined;
      return (
        output?.threadId === targetThreadId &&
        output.isError !== true &&
        (sentEnvironment === scope.environmentId ? undefined : sentEnvironment) === environmentId
      );
    });
  if (sent) return { targetThreadId, delivered: false, reason: "already_sent" };
  const debt = yield* OpenWork.owes(target, threadId).pipe(Effect.mapError(unavailable));
  const repliesToReport =
    !environmentId &&
    messages.some(
      (message) => message.senderThreadId === targetThreadId && message.id.endsWith(":no-report"),
    );
  if (!debt && (!input.targetThreadId || repliesToReport))
    return { delivered: false, reason: "no_owed_recipient" };
  const reportKey = yield* hash([
    runId,
    environmentId ?? null,
    targetThreadId,
    input.status ?? "done",
    input.report,
  ]);
  const repeats = previous.reportKeys.includes(reportKey);
  // Another environment keeps its own debts, so there its last open message is the new request.
  const ask =
    debt?.lastAskId ??
    (environmentId
      ? previous.open.findLast(
          ({ linkedSender }) =>
            linkedSender?.environmentId === environmentId &&
            linkedSender.threadId === targetThreadId,
        )?.id
      : undefined);
  // A call repeated because its answer got lost. For a new request, the same words answer it.
  if (repeats && !ask) return { targetThreadId, delivered: false, reason: "already_sent" };
  if (readOnly) return yield* denied("Read-only turns cannot send to another thread.");
  const request = {
    threadId: targetThreadId,
    message: input.report,
    reportInMinutes: 0,
    clientRequestId: `finish-${repeats ? yield* hash([reportKey, ask]) : reportKey}`,
  };
  const service = yield* OrchestratorMcpService.OrchestratorMcpService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  if (environmentId && scope.linkedEnvironments === false)
    return yield* PeerForwarding.linkedEnvironmentsOff;
  const result = environmentId
    ? yield* forwarding.call(scope, OrchestratorToolkit.tools.t3_thread_send, environmentId, {
        ...request,
        environmentId,
      })
    : yield* McpToolAccess.withThreadWrite(targetThreadId, service.sendToThread(scope, request));
  if (debt)
    yield* threads
      .dispatch({
        type: "thread.open-work.record",
        threadId: targetThreadId,
        commandId: CommandId.make(`finish:closed:${result.messageId}`),
        change: {
          type: "closed",
          key: openWorkKey(debt),
          askId: debt.lastAskId,
          at: DateTime.formatIso(yield* DateTime.now),
          runId: result.runId,
        },
      })
      .pipe(Effect.mapError(dispatchFailure));
  return { targetThreadId, delivered: true, reportKey };
});

interface Settlement {
  readonly thread_id: ThreadId;
  readonly project_id: ProjectId;
  readonly run_id: RunId;
  readonly requested_at: string;
  readonly requested_sequence: number;
}
/** A parent reads its child's reports once, when the run ends, so a later one follows the first. */
const reportSummary = (report: string, earlier: string | undefined) =>
  earlier === undefined || earlier === report || earlier.endsWith(`\n\n${report}`)
    ? (earlier ?? report)
    : `${earlier}\n\n${report}`;
const record = Effect.fn("FinishTurn.finish")(function* (
  input: FinishInput,
  schedule: (row: Settlement) => Effect.Effect<void>,
  unschedule: (threadId: ThreadId) => Effect.Effect<void>,
) {
  const { caller, threads, scope, limits } = yield* readCaller();
  const { thread: credential } = yield* McpInvocationContext.requireThreadScope(
    scope,
    "t3_finish_turn",
  );
  if (
    !caller ||
    caller.providerInstanceId !== credential.providerInstanceId ||
    caller.archivedAt !== null ||
    isProviderNativeSubagentThread(caller) ||
    hasPendingBackgroundSubagent(caller.pendingBackgroundTasks, credential.providerInstanceId)
  )
    return yield* denied("A background agent cannot finish its parent's turn.");
  const threadId = caller.id;
  const { thread, runs, subagents, providerThreads } = yield* threads
    .getThreadRecords(threadId, ["runs", "subagents", "providerThreads"], {
      providerThreadsWithPendingBackgroundTasksOnly: true,
      ...(caller.activeRunId ? { runIds: [caller.activeRunId] } : { latestStartedRunOnly: true }),
      subagentStatuses: ["pending", "running", "waiting"],
    })
    .pipe(Effect.mapError(unavailable));
  const run = runs[0];
  const bound = credential.finishAttempt;
  if (
    (credential.subagent === true && !isDelegatedAppThread(thread)) ||
    providerThreads.some(
      (provider) =>
        provider.providerInstanceId === credential.providerInstanceId &&
        provider.pendingBackgroundTasks?.some((task) => task.kind === "subagent"),
    ) ||
    subagents.some(
      (child) =>
        child.origin === "provider_native" &&
        child.providerInstanceId === credential.providerInstanceId,
    )
  )
    return yield* denied("A shared native agent credential cannot finish the parent turn.");
  if (
    !run?.activeAttemptId ||
    run.providerInstanceId !== credential.providerInstanceId ||
    bound?.runId !== run.id ||
    bound.attemptId !== run.activeAttemptId ||
    (caller.activeRunId === null && run.status !== "completed") ||
    !["running", "waiting", "completed"].includes(run.status)
  )
    return yield* invalid("No current attempt owes a finish.");
  const runId = run.id;
  const { messages } = yield* threads
    .getThreadRecords(threadId, ["messages"], {
      messageRunIds: run.guardOriginRunId ? [run.guardOriginRunId, runId] : [runId],
      messageRoles: ["user"],
    })
    .pipe(Effect.mapError(unavailable));
  const finish = currentTurnFinish(run, messages);
  const inputs = finishInputs(run, messages);
  const explicit = finish?.source === "finish_turn" && finish.attemptId === run.activeAttemptId;
  if (finish && (caller.activeRunId === null || (explicit && !inputs.open.length)))
    return yield* invalid("This attempt already finished.");
  const settle = input.settle === true || (input.to === "none" && input.reason === "settled");
  // What the last finish told someone still holds: only other agents wrote since.
  const told = explicit && finish.recipient !== "none" ? finish : undefined;
  const shown = told?.recipient === "user" ? told : undefined;
  if (settle && (input.to === "user" || shown))
    return yield* invalid("Settling would hide your card.");
  const readOnly =
    bound.readOnly ||
    limits.runtimeMode === "approval-required" ||
    limits.interactionMode === "plan";
  if (settle && readOnly) return yield* denied("Read-only turns cannot settle.");
  if (settle && waitingQuestionCards(caller).length)
    return yield* invalid("A question still waits for the reader.");
  const children = subagents.length > 0 || (caller.runningSubagentCount ?? 0) > 0;
  const reader = messages.some(isReadersMessage);
  if (input.to === "none") {
    if (input.reason === "no_change" && reader && (!shown || inputs.open.some(isReadersMessage)))
      return yield* invalid("A reader message needs an answer.");
    if (
      input.reason === "waiting_external" &&
      !children &&
      !thread.openWork?.items.length &&
      !providerThreads.some((provider) =>
        backgroundWorkHoldsCompletion(provider.pendingBackgroundTasks ?? []),
      ) &&
      !backgroundWorkHoldsCompletion(caller.pendingBackgroundTasks ?? []) &&
      !threadPullRequestsOf(thread).some((link) => link.watch && pullRequestWatchWillWake(link))
    ) {
      const tasks = yield* ScheduledTasks.ScheduledTaskService;
      if (
        !(yield* tasks.list().pipe(Effect.mapError(unavailable))).tasks.some(
          (task) => task.threadId === threadId && task.enabled && task.nextRunAt !== null,
        )
      )
        return yield* invalid(
          "Schedule a wake first with schedule_task and bindToCurrentThread: true.",
        );
    }
  }
  const pages =
    input.to === "user"
      ? yield* publishCards(
          input,
          threadId,
          runId,
          !readOnly && limits.runtimeMode === "full-access" && bound.localFiles,
          children && !reader,
          run.turnFinish ? inputs.answered : 0,
        )
      : [];
  const routing: Routing | undefined =
    input.to === "orchestrator"
      ? isDelegatedAppThread(thread)
        ? {
            delivered: true,
            targetThreadId: thread.lineage.parentThreadId ?? thread.delegatedFrom?.threadId,
          }
        : yield* route(input, runId, readOnly, run.guardOriginRunId, {
            at: explicit ? (finish.repeatedAt ?? finish.recordedAt) : undefined,
            reportKeys: run.turnFinish?.reportKeys ?? [],
            open: inputs.open,
          })
      : undefined;
  const now = yield* DateTime.now;
  const recordedAt = DateTime.formatIso(now);
  const answeredMessageIds = inputs.answeredAt(now);
  const reportKeys = [
    ...new Set([
      ...(run.turnFinish?.reportKeys ?? []),
      ...(routing?.reportKey ? [routing.reportKey] : []),
    ]),
  ];
  const attemptId = run.activeAttemptId;
  const id = `finish:${threadId}:${runId}:${attemptId}:${SecureRandom.uuidV4Unsafe()}`;
  // A quiet record would hide the card from the reader, or a child's report from its parent. That
  // parent reads a report from the record alone, so a child's report replaces its card.
  const kept =
    input.to === "none"
      ? told
      : input.to === "orchestrator" && !isDelegatedAppThread(thread)
        ? shown
        : undefined;
  const handoff: OrchestrationV2CardUpserted | undefined =
    input.to === "orchestrator" && !kept
      ? {
          cardId: id,
          sourceKey: id,
          recipient: "orchestrator",
          kind: "handoff",
          pageName: id,
          title: input.status ?? "done",
          summary: input.report,
          ticketId: input.ticket,
          createdAt: recordedAt,
        }
      : undefined;
  const cardIds = handoff ? [id] : pages.map((page) => pageCardId(threadId, page.attachmentId));
  const settleAfterSequence = settle
    ? yield* threads.getThreadEventSequence(threadId).pipe(Effect.mapError(unavailable))
    : undefined;
  // The parent reads a child's report from the record, so a later card carries it.
  const reported =
    isDelegatedAppThread(thread) && told?.reportSummary !== undefined
      ? {
          targetThreadId: told.targetThreadId,
          reportSummary: told.reportSummary,
          environmentId: told.environmentId,
          reportStatus: told.reportStatus,
          data: told.data,
        }
      : { reportSummary: undefined, data: undefined };
  const turnFinish: OrchestrationV2TurnFinish = kept
    ? { ...kept, answeredMessageIds, reportKeys, repeatedAt: recordedAt, settleAfterSequence }
    : {
        ...reported,
        source: "finish_turn",
        answeredMessageIds,
        reportKeys,
        recipient: input.to,
        recordedAt,
        attemptId,
        cardIds,
        ...(input.to === "none" ? { reason: input.reason, note: input.note } : {}),
        ...(input.to === "orchestrator"
          ? {
              targetThreadId: routing?.targetThreadId,
              reportSummary: reportSummary(input.report, reported.reportSummary),
              environmentId: isDelegatedAppThread(thread)
                ? thread.delegatedFrom?.environmentId
                : input.environmentId,
              reportStatus: input.status ?? "done",
              data: input.data === undefined ? reported.data : input.data,
            }
          : {}),
        settleAfterSequence,
      };
  yield* threads
    .dispatch({
      type: "thread.turn-finish.record",
      threadId,
      commandId: CommandId.make(id),
      runId,
      turnFinish,
      pages,
      handoff,
    })
    .pipe(Effect.mapError(dispatchFailure));
  bound.sentTo.clear();
  // The turn went on after it asked to settle.
  if (run.turnFinish?.settleAfterSequence !== undefined && !settle) yield* unschedule(threadId);
  if (turnFinish.settleAfterSequence !== undefined)
    yield* schedule({
      thread_id: threadId,
      project_id: caller.projectId,
      run_id: runId,
      requested_at: recordedAt,
      requested_sequence: turnFinish.settleAfterSequence,
    });
  return {
    runId,
    recipient: input.to,
    cardIds,
    ...(routing ? { delivered: routing.delivered, reason: routing.reason } : {}),
  };
});

type CallServices =
  | McpInvocationContext.McpInvocationContext
  | ThreadManagement.ThreadManagementService;
export class FinishTurn extends Context.Service<
  FinishTurn,
  {
    readonly record: (
      input: FinishInput,
    ) => Effect.Effect<
      Effect.Success<ReturnType<typeof record>>,
      OrchestratorMcpFailure,
      CallServices
    >;
  }
>()("t3/mcp/FinishTurn") {}
export const layer = Layer.effect(
  FinishTurn,
  Effect.gen(function* () {
    const locks = yield* KeyedLock.make<ThreadId>();
    const sql = yield* SqlClient.SqlClient;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const pending = yield* FiberMap.make<ThreadId>();
    const schedule = Effect.fn("FinishTurn.settle")(function* (row: Settlement) {
      yield* threads
        .closeAfterRun({
          action: "settle",
          projectId: row.project_id,
          threadId: row.thread_id,
          runId: row.run_id,
          requestedAt: DateTime.makeUnsafe(row.requested_at),
          requestedSequence: row.requested_sequence,
        })
        .pipe(
          Effect.andThen(
            sql`DELETE FROM orchestration_v2_turn_finish_settles WHERE thread_id=${row.thread_id} AND run_id=${row.run_id}`,
          ),
          Effect.ignore({ log: true }),
          FiberMap.run(pending, row.thread_id),
        );
    });
    const unschedule = Effect.fn("FinishTurn.unsettle")(function* (threadId: ThreadId) {
      yield* sql`DELETE FROM orchestration_v2_turn_finish_settles WHERE thread_id=${threadId}`;
      yield* FiberMap.remove(pending, threadId);
    }, Effect.orDie);
    yield* forkParked(
      Effect.gen(function* () {
        const rows =
          yield* sql<Settlement>`SELECT s.*,t.project_id FROM orchestration_v2_turn_finish_settles s JOIN orchestration_v2_projection_threads t USING(thread_id) WHERE t.deleted_at IS NULL AND t.archived_at IS NULL`;
        for (const row of rows) yield* schedule(row);
      }).pipe(Effect.ignore({ log: true })),
    );

    const services =
      yield* Effect.context<Exclude<Effect.Services<ReturnType<typeof record>>, CallServices>>();
    return FinishTurn.of({
      record: Effect.fn("FinishTurn.record")((input) =>
        Effect.flatMap(McpInvocationContext.McpInvocationContext, (scope) =>
          scope.thread
            ? locks.withLock(
                scope.thread.threadId,
                record(input, schedule, unschedule).pipe(Effect.provide(services)),
              )
            : Effect.fail(denied("A thread credential is required.")),
        ),
      ),
    });
  }),
);
