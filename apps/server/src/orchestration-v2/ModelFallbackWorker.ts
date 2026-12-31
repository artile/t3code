/** Fork: when a turn fails, tries its model again or goes on with the next one of its group. */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { unsentManualContinuationSource } from "@t3tools/shared/orchestrationV2ManualContinuation";
import { routineSpan } from "@t3tools/shared/observability";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  fallbackCommandId,
  fallbackMessageId,
  MAX_FAILURE_AGE_MS,
  modelFallbackStep,
  modelFallbackSummary,
} from "./modelFallback.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const CONTINUE_PROMPT =
  "Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";

/** Cooperators run as their own Unix user; another provider could run outside that sandbox. */
const isCooperatorWork = (instanceId: string, cwd: string | null) =>
  /coop/i.test(instanceId) || (cwd !== null && /^\/srv\/coops(?:\/|$)/.test(cwd));

const mayNeedFallback = (event: OrchestrationV2DomainEvent) =>
  event.type === "run.updated" && event.payload.status === "failed";

const decodeSelection = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));

const makeSweep = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
      mayNeedFallback(event) ? due.invalidate : Effect.void,
    ),
  );

  /** Models that worked in threads people started, newest first. */
  const recentPicks = sql<{ readonly selection: string }>`
    SELECT json_extract(r.payload_json, '$.modelSelection') AS selection
    FROM orchestration_v2_projection_runs r
    JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
    WHERE r.status = 'completed'
      AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
    ORDER BY r.requested_at DESC LIMIT 3000
  `.pipe(
    Effect.map((rows) => rows.flatMap((row) => Option.toArray(decodeSelection(row.selection)))),
  );

  /** Returns when to look at the thread again, or null when there is nothing left to do. */
  const sweepThread = Effect.fn("ModelFallbackWorker.sweepThread")(function* (
    threadId: ThreadId,
    nowMs: number,
  ) {
    const settings = yield* settingsService.getSettings;
    const projection = yield* projections.getThreadRecords(
      threadId,
      ["runs", "turnItems", "attempts", "providerTurns", "runtimeRequests"],
      { turnItemTypes: ["error"] },
    );
    const { thread, runs, turnItems } = projection;
    const failed = latestExecutedRun(runs);
    if (
      failed?.status !== "failed" ||
      failed.guardOriginRunId !== undefined ||
      failed.completedAt === null ||
      nowMs - DateTime.toEpochMillis(failed.completedAt) > MAX_FAILURE_AGE_MS ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.settledOverride === "settled" ||
      // The parent agent gets the failure of a delegated task and decides itself.
      thread.lineage.relationshipToParent === "subagent" ||
      projection.runtimeRequests.some((request) => request.status === "pending") ||
      runs.some((run) => ["preparing", "starting", "running", "waiting"].includes(run.status))
    )
      return null;
    const project = yield* projects.get(thread.projectId);
    const cwd =
      thread.worktreePath ?? (Option.isSome(project) ? project.value.workspaceRoot : null);
    if (isCooperatorWork(failed.providerInstanceId, cwd)) return null;

    const snapshots = yield* providers.getProviders;
    const failure = latestRootProviderFailure(failed, turnItems);
    // The error can land just after the run that it ended.
    const settledAtMs = DateTime.toEpochMillis(failed.completedAt) + 15_000;
    if (failure === null && nowMs < settledAtMs) return settledAtMs;
    const step = modelFallbackStep({
      failed,
      runs,
      failure,
      groups: settings.modelFallbackGroups,
      providers: snapshots,
      recent: yield* recentPicks,
      isInstanceEnabled: (instanceId) =>
        resolveProjectProviderInstanceEnabled(settings, thread.projectId, instanceId),
      nowMs,
    });
    if (step.type === "none" || failure === null) return null;
    if (step.type === "retry" && step.dueAtMs > nowMs) return step.dueAtMs;

    const summary = modelFallbackSummary({
      from: failed.modelSelection,
      to: step.type === "switch" ? step.to : null,
      failure,
      providers: snapshots,
      nowMs,
    });
    // Resuming hands the conversation to the other model, or sends again a message the provider
    // never got. A model that did get it only needs a prompt to go on, which every provider takes.
    const resumes =
      step.type === "switch" ||
      unsentManualContinuationSource({ manualContinuationOfRunId: failed.id }, projection) !==
        undefined;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: fallbackCommandId(failed.id, step.type),
      messageId: fallbackMessageId(failed.id),
      threadId,
      text: CONTINUE_PROMPT,
      attachments: [],
      modelSelection: step.type === "switch" ? step.to : failed.modelSelection,
      automaticFallback: { summary },
      ...(resumes ? { manualContinuationOfRunId: failed.id } : {}),
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    });
    yield* Effect.logInfo("orchestration-v2.model-fallback", {
      threadId,
      step: step.type,
      summary,
    });
    // The failure held the messages queued behind it.
    if (runs.some((run) => run.status === "queued" && run.queueHeld === true)) {
      yield* threads.dispatch({
        type: "queue.resume",
        commandId: fallbackCommandId(failed.id, "queue"),
        threadId,
      });
    }
    return null;
  });

  return Effect.fn("ModelFallbackWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const { modelFallbackGroups } = yield* settingsService.getSettings;
    if (modelFallbackGroups.length === 0) {
      yield* due.record(readVersion, Infinity, nowMs);
      return;
    }
    const since = DateTime.formatIso(DateTime.makeUnsafe(nowMs - MAX_FAILURE_AGE_MS));
    const rows = yield* sql<{ readonly thread_id: string }>`
      SELECT DISTINCT thread_id FROM orchestration_v2_projection_runs
      WHERE status = 'failed' AND completed_at >= ${since}
    `;
    let wakeAt = Infinity;
    for (const row of rows) {
      const next = yield* sweepThread(ThreadId.make(row.thread_id), nowMs).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.model-fallback.failed", {
            threadId: row.thread_id,
            cause,
          }).pipe(Effect.as(null)),
        ),
      );
      if (next !== null) wakeAt = Math.min(wakeAt, next);
    }
    yield* due.record(readVersion, wakeAt, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("model-fallback", sweep());
  }),
);
