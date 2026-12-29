/**
 * Routes failed thread runs to the configured `front-thread` (Optimus) so it can diagnose and move
 * work forward instead of surfacing synthetic error cards to the operator.
 */
import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { FAILURE_GRACE_MS } from "@t3tools/shared/cardAlerts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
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
import { type FrontThread, isSelfFrontThread, readFrontThreadFromDir } from "./frontThread.ts";

/** Grace window before notifying front-thread so model fallback and limit auto-resume act first. */
export const FRONT_ERROR_GRACE_MS = FAILURE_GRACE_MS;
const TICK = Duration.seconds(15);
const REST = Duration.millis(500);
const RELISTEN = Duration.seconds(5);
const FRONT_TIMEOUT = Duration.seconds(20);
/** Startup scan window so restarts catch fresh failures without flooding old ones. */
const RECENT_FAILURE_WINDOW_MS = 10 * 60_000;
const RETRY_INTERVAL_MS = 2 * 60_000;
const MAX_RETRY_AGE_MS = 30 * 60_000;
const MAX_DELIVERY_ATTEMPTS = 5;
const MAX_NOTIFIED_RUNS = 500;
const MAX_ERROR_CHARS = 1500;
const NOTIFIED_FILE = "front-error-notified.json";

const NotifiedRunsSchema = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeNotifiedRuns = Schema.decodeUnknownOption(NotifiedRunsSchema);
const encodeNotifiedRuns = Schema.encodeUnknownOption(NotifiedRunsSchema);

const millis = (at: DateTime.Utc | null | undefined) =>
  at == null ? null : DateTime.toEpochMillis(at);

const isoOf = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const isLive = (
  thread: Pick<OrchestrationV2ThreadShell, "deletedAt" | "archivedAt"> | null,
): thread is Pick<OrchestrationV2ThreadShell, "deletedAt" | "archivedAt"> =>
  thread !== null && thread.deletedAt === null && thread.archivedAt === null;

const isSettled = (
  thread: Pick<OrchestrationV2ThreadShell, "settledOverride" | "settledAt" | "unsettledAt">,
): boolean => {
  if (thread.settledOverride !== null) return thread.settledOverride === "settled";
  const settled = millis(thread.settledAt);
  const unsettled = millis(thread.unsettledAt);
  return settled !== null && (unsettled === null || settled >= unsettled);
};

const isSnoozed = (thread: Pick<OrchestrationV2ThreadShell, "snoozedUntil">, nowMs: number) =>
  (millis(thread.snoozedUntil) ?? 0) > nowMs;

const speaksToParent = (
  thread: Pick<
    OrchestrationV2ThreadShell,
    "lineage" | "delegatedFrom" | "latestUserAuthoredMessageAt"
  >,
) =>
  (!isListedThreadLineage(thread.lineage) || thread.delegatedFrom != null) &&
  thread.latestUserAuthoredMessageAt == null;

/** True when a failed thread should be routed to `front` instead of left for the user or ignored. */
export function isFailedRunEligible(
  shell: OrchestrationV2ThreadShell,
  front: FrontThread | null,
  nowMs: number,
): shell is OrchestrationV2ThreadShell & { readonly latestRunId: RunId } {
  if (front === null || isSelfFrontThread(front, shell.id)) return false;
  if (!isLive(shell) || isSettled(shell) || isSnoozed(shell, nowMs)) return false;
  if (shell.handoff?.state === "departed" || speaksToParent(shell)) return false;
  if (shell.status !== "failed" || shell.activeRunId !== null || shell.latestRunId === null)
    return false;
  if (shell.limitRecovery?.autoResume === true) return false;
  return true;
}

export function formatFrontErrorMessage(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly runId: RunId;
  readonly error: string | null;
  readonly errorClass: OrchestrationV2ThreadShell["lastErrorClass"];
  readonly remote: boolean;
}): string {
  const link = formatThreadLink(
    { environmentId: input.environmentId, threadId: input.threadId },
    input.title,
  );
  const envArg = input.remote ? ` environmentId ${input.environmentId}` : "";
  const trimmed = input.error?.trim() ?? "";
  const reason =
    trimmed.length > MAX_ERROR_CHARS
      ? `${trimmed.slice(0, MAX_ERROR_CHARS - 1).trimEnd()}…`
      : trimmed;
  const detail = reason.length > 0 ? ` Error: ${reason}` : "";
  const kind =
    input.errorClass === "usage_limit" ? "stopped on a usage limit" : "stopped with an error";
  return (
    `Thread ${link} (threadId: ${input.threadId}, environmentId: ${input.environmentId}, runId: ${input.runId}) ${kind}.${detail} ` +
    `The user gets no error card for this. Diagnose and move the work forward: read it with t3_thread_read threadId ${input.threadId}${envArg}, ` +
    `then continue or retry with t3_thread_send (or take another path, or settle it with t3_thread_organize if no longer needed). ` +
    `Ask the user on a card only if you cannot resolve it yourself or need their decision or access.`
  );
}

/** Extracts the thread id of a newly failed run event. */
export function frontErrorThreadId(event: OrchestrationV2DomainEvent): ThreadId | null {
  return event.type === "run.updated" &&
    event.payload.status === "failed" &&
    event.payload.completedAt !== null
    ? event.threadId
    : null;
}

interface PendingFailure {
  readonly runId: RunId;
  readonly failedAtMs: number;
  readonly nextAttemptAtMs: number;
  readonly attempts: number;
}

export const makeRouter = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );

  const notifiedPath = path.join(stateDir, NOTIFIED_FILE);
  const notified = new Set<string>();
  const pending = new Map<ThreadId, PendingFailure>();
  const remoteFront = yield* Semaphore.make(1);

  const readFront = () => readFrontThreadFromDir({ fs, path, stateDir, hereId });

  const load = Effect.fn("FrontThreadErrors.load")(function* () {
    const raw = yield* fs.readFileString(notifiedPath).pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return;
    const decoded = decodeNotifiedRuns(raw);
    if (Option.isNone(decoded)) return;
    notified.clear();
    for (const runId of decoded.value.slice(-MAX_NOTIFIED_RUNS)) {
      notified.add(runId);
    }
  });

  const persistNotified = Effect.fn("FrontThreadErrors.persistNotified")(function* () {
    const trimmed = [...notified].slice(-MAX_NOTIFIED_RUNS);
    if (trimmed.length !== notified.size) {
      notified.clear();
      for (const runId of trimmed) notified.add(runId);
    }
    const encoded = encodeNotifiedRuns(trimmed);
    if (Option.isNone(encoded)) return;
    yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(Effect.ignore);
    yield* fs
      .writeFileString(notifiedPath, encoded.value)
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Front thread errors: could not save notified runs", { cause }),
        ),
      );
  });

  const markNotified = Effect.fn("FrontThreadErrors.markNotified")(function* (runId: RunId) {
    if (notified.has(runId)) return;
    notified.add(runId);
    yield* persistNotified();
  });

  const scopeOf = (
    shell: Pick<OrchestrationV2ThreadShell, "id" | "providerInstanceId">,
    runId: RunId,
  ) => ({
    environmentId: hereId,
    requestNamespace: `front-error:${shell.id}`,
    thread: {
      threadId: shell.id,
      providerSessionId: `front-error:${runId}`,
      providerInstanceId: shell.providerInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration" as const]),
    issuedAt: 0,
  });

  const deliver = Effect.fn("FrontThreadErrors.deliver")(function* (
    shell: OrchestrationV2ThreadShell & { readonly latestRunId: RunId },
    front: FrontThread,
  ) {
    const runId = shell.latestRunId;
    const text = formatFrontErrorMessage({
      environmentId: hereId,
      threadId: shell.id,
      title: shell.title,
      runId,
      error: shell.lastError ?? null,
      errorClass: shell.lastErrorClass ?? null,
      remote: front.environmentId !== undefined,
    });
    if (front.environmentId === undefined) {
      const frontShell = yield* threads.getThreadShell(front.threadId);
      if (!isLive(frontShell)) {
        yield* Effect.logWarning("Front thread errors: local front thread is not live", {
          frontThreadId: front.threadId,
          failedThreadId: shell.id,
        });
        return "drop" as const;
      }
      return yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`server:front-error:${shell.id}:${runId}`),
          threadId: front.threadId,
          messageId: MessageId.make(`message:front-error:${runId}`),
          text,
          notification: {
            source: { kind: "system", launchedThreadId: shell.id },
            sourceRunId: runId,
            threads: [{ threadId: shell.id }],
            outcome: "failed",
            summary:
              shell.lastErrorClass === "usage_limit"
                ? "Thread hit usage limit"
                : "Thread stopped with error",
          },
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.as("delivered" as const),
          Effect.catchTags({
            OrchestratorCommandPreviouslyRejectedError: (cause) =>
              Effect.logWarning("Front thread errors: front notification was previously rejected", {
                failedThreadId: shell.id,
                runId,
                cause,
              }).pipe(Effect.as("drop" as const)),
            OrchestratorDispatchError: (cause) =>
              Effect.logWarning("Front thread errors: failed to notify local front thread", {
                failedThreadId: shell.id,
                runId,
                cause,
              }).pipe(Effect.as("retry" as const)),
          }),
        );
    }

    const clientRequestId = `front-error:${hereId}:${shell.id}:${runId}`;
    return yield* remoteFront
      .withPermits(1)(
        forwarding.call(
          scopeOf(shell, runId),
          OrchestratorToolkit.tools.t3_thread_send,
          front.environmentId,
          {
            threadId: front.threadId,
            message: text,
            mode: "queue",
            clientRequestId,
          },
        ),
      )
      .pipe(
        Effect.as("delivered" as const),
        Effect.timeout(FRONT_TIMEOUT),
        Effect.catch((cause) =>
          Effect.logWarning("Front thread errors: failed to notify remote front thread", {
            failedThreadId: shell.id,
            frontEnvironmentId: front.environmentId,
            runId,
            cause,
          }).pipe(Effect.as("retry" as const)),
        ),
      );
  });

  const observe = Effect.fn("FrontThreadErrors.observe")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId);
    if (
      shell === null ||
      shell.status !== "failed" ||
      shell.latestRunId === null ||
      shell.activeRunId !== null
    ) {
      pending.delete(threadId);
      return;
    }
    const runId = shell.latestRunId;
    if (notified.has(runId)) {
      pending.delete(threadId);
      return;
    }
    if (pending.get(threadId)?.runId === runId) return;
    const nowMs = yield* Clock.currentTimeMillis;
    const failedAtMs = millis(shell.latestRunCompletedAt) ?? millis(shell.updatedAt) ?? nowMs;
    pending.set(threadId, {
      runId,
      failedAtMs,
      nextAttemptAtMs: failedAtMs + FRONT_ERROR_GRACE_MS,
      attempts: 0,
    });
  });

  const scanRecentFailures = Effect.fn("FrontThreadErrors.scanRecentFailures")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const since = isoOf(nowMs - RECENT_FAILURE_WINDOW_MS);
    const rows = yield* sql<{ readonly thread_id: string }>`
      SELECT DISTINCT t.thread_id
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_runs r ON r.thread_id = t.thread_id
      WHERE t.deleted_at IS NULL
        AND t.archived_at IS NULL
        AND r.status = 'failed'
        AND r.completed_at IS NOT NULL
        AND r.completed_at > ${since}
    `;
    for (const row of rows) {
      yield* observe(ThreadId.make(row.thread_id)).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Front thread errors: could not inspect failed thread", {
                threadId: row.thread_id,
                cause,
              }),
        ),
      );
    }
  });

  const sweep = Effect.fn("FrontThreadErrors.sweep")(function* () {
    if (pending.size === 0) return;
    const nowMs = yield* Clock.currentTimeMillis;
    const front = yield* readFront();
    if (front === null) {
      for (const [threadId, entry] of pending) {
        if (nowMs - entry.failedAtMs > MAX_RETRY_AGE_MS) pending.delete(threadId);
      }
      return;
    }
    for (const [threadId, entry] of pending) {
      if (nowMs < entry.nextAttemptAtMs) continue;
      if (notified.has(entry.runId)) {
        pending.delete(threadId);
        continue;
      }
      const shell = yield* threads.getThreadShell(threadId);
      if (
        shell === null ||
        shell.latestRunId !== entry.runId ||
        !isFailedRunEligible(shell, front, nowMs)
      ) {
        pending.delete(threadId);
        continue;
      }
      const outcome = yield* deliver(shell, front);
      if (outcome === "delivered") {
        yield* markNotified(entry.runId);
        pending.delete(threadId);
      } else if (outcome === "drop") {
        pending.delete(threadId);
      } else {
        const attempts = entry.attempts + 1;
        if (attempts >= MAX_DELIVERY_ATTEMPTS || nowMs - entry.failedAtMs > MAX_RETRY_AGE_MS) {
          pending.delete(threadId);
        } else {
          pending.set(threadId, {
            ...entry,
            attempts,
            nextAttemptAtMs: nowMs + RETRY_INTERVAL_MS,
          });
        }
      }
    }
  });

  return { load, observe, scanRecentFailures, sweep };
});

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const router = yield* makeRouter;
  const jobs = yield* Queue.unbounded<ThreadId | "scan">();

  yield* forkParked(
    Effect.gen(function* () {
      yield* router
        .load()
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("Front thread errors: could not load notified runs", { cause }),
          ),
        );
      while (true) {
        const first = yield* Queue.take(jobs).pipe(Effect.timeoutOption(TICK));
        if (Option.isSome(first)) yield* Effect.sleep(REST);
        const batch = [...Option.toArray(first), ...(yield* Queue.clear(jobs))];
        let shouldScan = false;
        const observed = new Set<ThreadId>();
        for (const item of batch) {
          if (item === "scan") shouldScan = true;
          else observed.add(item);
        }
        if (shouldScan) {
          yield* router
            .scanRecentFailures()
            .pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                  ? Effect.interrupt
                  : Effect.logWarning("Front thread errors: startup scan failed", { cause }),
              ),
            );
        }
        for (const threadId of observed) {
          yield* router
            .observe(threadId)
            .pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                  ? Effect.interrupt
                  : Effect.logWarning("Front thread errors: observe failed", { threadId, cause }),
              ),
            );
        }
        yield* router
          .sweep()
          .pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logWarning("Front thread errors: sweep failed", { cause }),
            ),
          );
      }
    }),
  );

  yield* forkParked(
    Effect.gen(function* () {
      yield* Effect.forkChild(Effect.sleep(REST).pipe(Effect.andThen(Queue.offer(jobs, "scan"))));
      yield* Stream.runForEach(threads.streamReactorEvents("lifecycle"), (event) => {
        const threadId = frontErrorThreadId(event);
        return threadId === null ? Effect.void : Queue.offer(jobs, threadId).pipe(Effect.asVoid);
      });
    }).pipe(
      Effect.exit,
      Effect.tap((ended) =>
        Effect.logWarning("Front thread errors lost the thread events", { ended }),
      ),
      Effect.andThen(Effect.sleep(RELISTEN)),
      Effect.forever,
    ),
  );
});

export const layer = Layer.effectDiscard(make);
