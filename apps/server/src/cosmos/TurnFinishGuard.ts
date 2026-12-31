import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isCompactionCommandMessage,
  isDelegatedAppThread,
  isProviderNativeSubagentThread,
  RUN_STOPPED_BY_USER_REASON,
} from "@t3tools/contracts/orchestrationV2";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import { pageCardId } from "../orchestration-v2/CardProjection.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import { threadPullRequestsOf } from "../sourceControl/threadPullRequests.ts";
import { renderQuestionCard } from "./questionCard.ts";
import { currentTurnFinish, isReadersMessage } from "./waitingCards.ts";

const correction = (reader: boolean) =>
  "Do not redo any work. Call t3_finish_turn now for the previous turn. " +
  (reader
    ? 'Use to: "user" with a card of kind "ask" and options if the user must decide, or kind "result" if you answered or finished. Use to: "none" with the waiting reason if work continues.'
    : 'Use to: "orchestrator" only for an owed report. Otherwise use to: "none" with the appropriate reason. Do not send a report back to a thread that just reported to you.');

const make = Effect.gen(function* () {
  const mode = yield* Config.String("T3_TURN_FINISH_GUARD_MODE").pipe(
    Config.withDefault("tao_only"),
  );
  if (mode !== "tao_only" && mode !== "all" && mode !== "shadow") return;
  const grace = yield* Config.Int("T3_TURN_FINISH_GUARD_GRACE_MS").pipe(
    Effect.orElseSucceed(() => 1500),
  );
  const recoveryAge = yield* Config.Int("T3_TURN_FINISH_GUARD_RECOVERY_MS").pipe(
    Effect.orElseSucceed(() => 60 * 60 * 1000),
  );
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sink = yield* EventSink.EventSinkV2;
  const renderer = yield* HtmlRender.HtmlRender;
  const sql = yield* SqlClient.SqlClient;
  const pending = yield* FiberMap.make<RunId>();

  const enforce = Effect.fn("TurnFinishGuard.enforce")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const run = yield* store.getRun(threadId, runId);
    if (
      !run ||
      (!run.guardOriginRunId && !run.finishToolExposed) ||
      !run.completedAt ||
      run.outputSchema ||
      !["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(run.status)
    )
      return;
    const retry = (run.guardRetryCount ?? 0) > 0;
    if (!retry && (run.status !== "completed" || run.permissionDenied)) return;
    if (retry && (yield* orchestrator.restartContinuationPending(run))) {
      yield* orchestrator.awaitRestartContinuation(run);
    }
    const shell = yield* store.getThreadShell(threadId);
    if (
      !shell ||
      shell.activeRunId !== null ||
      shell.archivedAt ||
      shell.deletedAt ||
      shell.handoff ||
      shell.workflowRun ||
      shell.lineage.workflowStep ||
      shell.lineage.sideChat ||
      isDelegatedAppThread(shell) ||
      isProviderNativeSubagentThread(shell) ||
      shell.settledOverride === "settled" ||
      (shell.interactionMode === "plan" && shell.hasActionableProposedPlan) ||
      shell.limitRecovery ||
      shell.pendingBackgroundTasks?.length ||
      shell.runningSubagentCount ||
      shell.openWorkItems?.length ||
      threadPullRequestsOf(shell).some((link) => link.watch)
    )
      return;
    const origin = run.guardOriginRunId ? yield* store.getRun(threadId, run.guardOriginRunId) : run;
    if (
      !origin ||
      origin.status !== "completed" ||
      origin.outputSchema ||
      !origin.finishToolExposed
    )
      return;
    const {
      thread,
      messages,
      runs,
      turnItems,
      providerTurns,
      runtimeRequests,
      subagents,
      providerThreads,
    } = yield* store.getThreadRecords(
      threadId,
      [
        "messages",
        "runs",
        "turnItems",
        "providerTurns",
        "runtimeRequests",
        "subagents",
        "providerThreads",
      ],
      {
        messageRunIds: retry ? [origin.id, runId] : [origin.id],
        runStatuses: ["queued"],
        latestRunLimit: 1,
        turnItemRunId: runId,
        turnItemTypes: ["run_interrupt_request", "dynamic_tool"],
        providerTurnAttemptIds: run.activeAttemptId ? [run.activeAttemptId] : [],
        runtimeRequestStatuses: ["pending"],
        subagentStatuses: ["pending", "running", "waiting"],
        providerThreadsWithPendingBackgroundTasksOnly: true,
      },
    );
    if (
      currentTurnFinish(origin, messages) ||
      (retry && currentTurnFinish(run, messages)) ||
      thread.openWork?.items.length ||
      runs.length !== 1 ||
      runs[0]?.id !== runId ||
      runtimeRequests.length ||
      subagents.length ||
      providerThreads.some((provider) => provider.pendingBackgroundTasks?.length) ||
      (!retry && providerTurns.some((turn) => turn.promptDropped)) ||
      turnItems.some(
        (item) =>
          item.type === "run_interrupt_request" &&
          item.status !== "cancelled" &&
          !item.stoppedBy &&
          item.message === RUN_STOPPED_BY_USER_REASON,
      )
    )
      return;
    const prompt = messages.find((message) => message.id === origin.userMessageId);
    if (!prompt || isCompactionCommandMessage(prompt) || prompt.idleCompaction) return;
    const reader = messages.some((message) => message.role === "user" && isReadersMessage(message));
    if (
      !reader &&
      turnItems.some((item) => {
        if (
          item.type !== "dynamic_tool" ||
          item.status !== "completed" ||
          resolveT3McpToolId(item.toolName) !== "t3_thread_send"
        )
          return false;
        const sent = compactDynamicToolOutput(item.output, item.toolName);
        return (
          sent?.isError !== true &&
          sent?.threadId !== undefined &&
          messages.some(
            (message) =>
              message.senderThreadId === sent.threadId ||
              message.linkedSender?.threadId === sent.threadId,
          )
        );
      })
    )
      return;
    const scheduled = yield* sql`SELECT 1 FROM scheduled_tasks
      WHERE thread_id = ${threadId} AND enabled = 1 AND next_run_at IS NOT NULL
        ${
          reader
            ? sql`AND json_extract(schedule_json, '$.type') = 'once'
          AND created_at BETWEEN ${DateTime.formatIso(run.startedAt ?? run.requestedAt)}
            AND ${DateTime.formatIso(run.completedAt)}`
            : sql``
        }
      LIMIT 1`;
    if (scheduled.length) return;
    if (mode === "shadow" || (!reader && mode === "tao_only")) {
      yield* Effect.logInfo("turn_finish_guard.shadow", { threadId, runId, mode, reader, retry });
      return;
    }
    if (!retry) {
      yield* orchestrator.dispatch({
        type: "thread.turn-finish.correct",
        threadId,
        originRunId: origin.id,
        commandId: CommandId.make(`server:turn-finish:correct:${origin.id}`),
        text: correction(reader),
      });
      return;
    }
    // A rollback removes the correction's items and cards. Keep the reply with its surviving run.
    const owner = run.status === "rolled_back" ? origin : run;
    if (!reader || !owner.activeAttemptId || !run.guardOriginRunId) return;
    const body =
      messages.findLast(
        (message) =>
          message.runId === origin.id &&
          message.role === "assistant" &&
          !message.streaming &&
          message.text.trim(),
      )?.text ?? "Агент завершив роботу без текстової відповіді.";
    const title = "Відповідь агента";
    const { html } = renderQuestionCard({
      name: "finish-" + origin.id.replace(/[^A-Za-z0-9_-]/g, "-").slice(-80),
      title,
      question: "Агент не надіслав картку.",
      context: body,
      options: [],
      urgent: false,
      noteTone: "warn",
    });
    const page = yield* renderer.publish({
      threadId,
      html,
      title,
      height: 2000,
      localImages: false,
      recordedByCommand: true,
    });
    yield* orchestrator.dispatch({
      type: "thread.turn-finish.record",
      threadId,
      runId: owner.id,
      commandId: CommandId.make(`server:turn-finish:fallback:${origin.id}`),
      pages: [page],
      fallback: { correctionRunId: runId, body },
      turnFinish: {
        source: "fallback",
        recipient: "user",
        attemptId: owner.activeAttemptId,
        recordedAt: DateTime.formatIso(yield* DateTime.now),
        cardIds: [pageCardId(threadId, page.attachmentId)],
      },
    });
  });

  const observe = (threadId: ThreadId, runId: RunId, delay = grace) =>
    (delay > 0 ? Effect.sleep(delay) : Effect.void).pipe(
      Effect.andThen(enforce(threadId, runId)),
      Effect.catch((error) =>
        Effect.logWarning("turn_finish_guard.failed", { threadId, runId, error: error._tag }),
      ),
      FiberMap.run(pending, runId, { onlyIfMissing: true }),
    );

  const listen = Effect.fn("TurnFinishGuard.listen")(function* () {
    // Replay from before the scan so a commit during recovery cannot fall between the two.
    const sequence = yield* sink.latestSequence();
    const since = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { milliseconds: Math.max(0, recoveryAge) }),
    );
    const missed = yield* sql<{ thread_id: ThreadId; run_id: RunId }>`
      SELECT t.thread_id, r.run_id FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_runs r ON r.run_id = (
        SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id ORDER BY ordinal DESC LIMIT 1
      )
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND r.completed_at >= ${since}
        AND (json_extract(r.payload_json, '$.guardOriginRunId') IS NOT NULL
          OR json_extract(r.payload_json, '$.finishToolExposed')=1)
        AND (json_extract(r.payload_json, '$.turnFinish') IS NULL OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_messages m
          WHERE m.run_id=r.run_id AND m.role='user'
            AND m.created_at > json_extract(r.payload_json, '$.turnFinish.recordedAt')
        ))
    `;
    yield* Effect.forkChild(
      Effect.sleep(Math.max(0, grace)).pipe(
        Effect.andThen(
          Effect.forEach(
            missed,
            (row) => observe(row.thread_id, row.run_id, 0).pipe(Effect.flatMap(Fiber.await)),
            { concurrency: 3, discard: true },
          ),
        ),
      ),
    );
    yield* Stream.runForEach(orchestrator.streamReactorEvents("lifecycle", sequence), (event) =>
      (event.type === "run.updated" || event.type === "run.created") &&
      event.payload.completedAt !== null
        ? observe(event.threadId, event.payload.id)
        : Effect.void,
    );
  });
  yield* forkParked(
    listen().pipe(
      Effect.ignore({ log: true }),
      Effect.andThen(Effect.sleep("5 seconds")),
      Effect.forever,
    ),
  );
});
export const layer = Layer.effectDiscard(make);
