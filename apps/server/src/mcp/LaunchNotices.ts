import {
  CommandId,
  MessageId,
  type EnvironmentId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpThreadDetail } from "@t3tools/contracts/orchestratorMcp";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { waitingQuestionCards } from "../cosmos/highlightQuestions.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { runOutcome } from "../orchestration-v2/RestartBackgroundNote.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";

const NOTICE_WAIT = Duration.hours(24);
/** A notice that expired while the server was down still gets one look at its run. */
const MIN_WAIT = Duration.minutes(1);
const REMOTE_WAIT_MS = 45_000;
const REMOTE_CARD_POLL = Duration.seconds(5);
const retryBackoff = Schedule.exponential(Duration.seconds(2)).pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(5))),
  ),
  Schedule.upTo({ duration: NOTICE_WAIT }),
);

export interface LaunchNotice {
  readonly callerId: ThreadId;
  /** The linked environment the thread runs in; null when it runs here. */
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly runId: RunId;
  readonly link: string | null;
}

interface StoredNotice extends LaunchNotice {
  readonly noticeKey: string;
  readonly expiresAt: string;
}

/**
 * For `notifyOnCompletion`: sends one message to the caller once the launch's work ends without
 * leaving an open question card waiting on the user. Pending notices are stored, so a restart
 * waits for them again. A failed read or write is retried until the notice expires; a refusal
 * drops it.
 */
export class LaunchNotices extends Context.Service<
  LaunchNotices,
  {
    /** Returns once the notice is stored. Asking again for the same run sends no second message. */
    readonly watch: (notice: LaunchNotice) => Effect.Effect<void>;
  }
>()("t3/mcp/LaunchNotices") {}

const noticeKey = (notice: LaunchNotice) =>
  `${notice.environmentId ?? "here"}:${notice.threadId}:${notice.runId}`;

const isSettled = ({ settledOverride, settledAt, unsettledAt }: OrchestrationV2ThreadShell) => {
  if (settledOverride !== null) return settledOverride === "settled";
  return (
    settledAt != null &&
    (unsettledAt == null ||
      DateTime.toEpochMillis(settledAt) >= DateTime.toEpochMillis(unsettledAt))
  );
};

const hasOpenQuestionCard = (shell: OrchestrationV2ThreadShell | null) =>
  shell !== null &&
  shell.archivedAt === null &&
  shell.deletedAt === null &&
  !isSettled(shell) &&
  waitingQuestionCards(shell).length > 0;

const remoteHasOpenQuestionCard = (thread: OrchestratorMcpThreadDetail) =>
  !thread.archived && !thread.settled && thread.asksUserSince !== undefined;

const remainingMs = (expiresAt: string) =>
  DateTime.now.pipe(
    Effect.map((now) =>
      Math.max(
        0,
        DateTime.toEpochMillis(DateTime.makeUnsafe(expiresAt)) - DateTime.toEpochMillis(now),
      ),
    ),
  );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  // Waits end with this service, before the services they read, so a shutdown keeps their rows.
  const waits = yield* Scope.Scope;

  const readCaller = (callerId: ThreadId) =>
    threads
      .getThreadShell(callerId)
      .pipe(
        Effect.map((caller) =>
          caller === null || caller.deletedAt !== null || caller.archivedAt !== null
            ? undefined
            : caller,
        ),
      );

  const persistTrackedRun = (key: string, runId: RunId) =>
    sql`
      UPDATE launch_notices
      SET run_id = ${runId}
      WHERE notice_key = ${key}
    `.pipe(Effect.ignoreCause({ log: true }));

  /**
   * Waits for an open question card on a local thread to be answered (starting a new run) or
   * closed/dismissed without a new run.
   */
  const awaitLocalQuestion = Effect.fn("LaunchNotices.awaitLocalQuestion")(function* (
    threadId: ThreadId,
    baseOrdinal: number,
    expiresAt: string,
  ) {
    const afterSequence = yield* threads.getThreadEventSequence(threadId);
    const { runs: initialRuns } = yield* threads.getThreadRecords(threadId, ["runs"], {
      latestRunLimit: 20,
    });
    const activeNext = initialRuns
      .filter(
        (run) => run.ordinal > baseOrdinal && !ThreadManagement.isTerminalRunStatus(run.status),
      )
      .toSorted((a, b) => a.ordinal - b.ordinal)
      .at(0);
    if (activeNext !== undefined) return { type: "next_run" as const, runId: activeNext.id };

    const initialShell = yield* threads.getThreadShell(threadId);
    if (initialShell === null || initialShell.deletedAt !== null)
      return { type: "dropped" as const };
    if (
      initialShell.latestRunId !== null &&
      !initialRuns.some((run) => run.id === initialShell.latestRunId)
    ) {
      return { type: "next_run" as const, runId: initialShell.latestRunId };
    }
    if (!hasOpenQuestionCard(initialShell)) return { type: "resolved" as const };

    const afterOrdinal = initialRuns.reduce((max, run) => Math.max(max, run.ordinal), baseOrdinal);
    const waitMs = yield* remainingMs(expiresAt);
    if (waitMs <= 0) return { type: "expired" as const };

    // Runs per matching event and is already covered by the awaitLocalQuestion span.
    const check = Effect.fnUntraced(function* () {
      const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
        latestRunLimit: 20,
      });
      const nextRun = runs
        .filter((run) => run.ordinal > afterOrdinal)
        .toSorted((a, b) => a.ordinal - b.ordinal)
        .at(0);
      if (nextRun !== undefined) return { type: "next_run" as const, runId: nextRun.id };
      const shell = yield* threads.getThreadShell(threadId);
      if (shell === null || shell.deletedAt !== null) return { type: "dropped" as const };
      if (!hasOpenQuestionCard(shell)) return { type: "resolved" as const };
      return { type: "waiting" as const };
    });

    const watchedEvents = [
      "run.created",
      "run.updated",
      "card.upserted",
      "card.state-changed",
      "thread.visit-recorded",
      "thread.archived",
      "thread.deleted",
      "thread.settled",
      "turn-item.updated",
    ] as const;

    const waited = yield* Stream.mergeAll(
      watchedEvents.map((eventType) =>
        threads.streamStoredEventsFrom({ threadId, afterSequence, eventType }),
      ),
      { concurrency: "unbounded" },
    ).pipe(
      Stream.filter(({ event }) => {
        if (event.type === "thread.visit-recorded") return event.payload.closedCards !== undefined;
        if (event.type === "turn-item.updated")
          return (
            event.payload.type === "dynamic_tool" &&
            event.payload.status === "completed" &&
            htmlRenderFromToolItem(event.payload) !== undefined
          );
        return true;
      }),
      Stream.mapEffect(() => check()),
      Stream.filter((state) => state.type !== "waiting"),
      Stream.runHead,
      Effect.timeoutOption(Duration.millis(waitMs)),
    );
    return Option.getOrElse(Option.flatten(waited), () => ({ type: "expired" as const }));
  });

  const awaitLocalEnd = Effect.fn("LaunchNotices.awaitLocalEnd")(function* (
    notice: StoredNotice,
    getRunId: () => RunId,
    advanceRun: (runId: RunId) => Effect.Effect<void>,
  ) {
    let heldForQuestion = false;
    while (true) {
      const remaining = yield* remainingMs(notice.expiresAt);
      if (heldForQuestion && remaining <= 0) return undefined;
      const timeoutMs = heldForQuestion
        ? remaining
        : Math.max(Duration.toMillis(MIN_WAIT), remaining);
      const result = yield* threads.waitForThread({
        threadId: notice.threadId,
        runId: getRunId(),
        untilDelegatedWorkSettled: true,
        projectId: notice.projectId,
        timeoutMs,
      });
      const run = result.timedOut ? undefined : (result.resultRun ?? result.run);
      if (run == null) return undefined;
      const status = runOutcome(run);
      if (status !== "completed") return status;

      if (!heldForQuestion) {
        const shell = yield* threads.getThreadShell(notice.threadId);
        if (!hasOpenQuestionCard(shell)) return "completed";
      }

      const baseOrdinal = Math.max(result.run?.ordinal ?? 0, result.resultRun?.ordinal ?? 0);
      const next = yield* awaitLocalQuestion(notice.threadId, baseOrdinal, notice.expiresAt);
      switch (next.type) {
        case "next_run":
          heldForQuestion = true;
          yield* advanceRun(next.runId);
          continue;
        case "resolved":
          return "completed";
        case "dropped":
        case "expired":
          return undefined;
      }
    }
  });

  const awaitRemoteEnd = Effect.fn("LaunchNotices.awaitRemoteEnd")(function* (
    notice: StoredNotice,
    getRunId: () => RunId,
    advanceRun: (runId: RunId) => Effect.Effect<void>,
  ) {
    const environmentId = notice.environmentId;
    if (environmentId === null) return undefined;
    let heldForQuestion = false;
    while (true) {
      const caller = yield* readCaller(notice.callerId);
      if (caller === undefined) return undefined;
      const remaining = yield* remainingMs(notice.expiresAt);
      if (heldForQuestion && remaining <= 0) return undefined;
      const waitDuration = heldForQuestion
        ? Duration.millis(remaining)
        : Duration.max(MIN_WAIT, Duration.millis(remaining));
      const scope = {
        environmentId: hereId,
        requestNamespace: `launch-notice:${notice.callerId}`,
        thread: {
          threadId: notice.callerId,
          providerSessionId: `launch-notice:${notice.threadId}`,
          providerInstanceId: caller.providerInstanceId,
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      };
      const currentRunId = getRunId();
      const result = yield* forwarding
        .waitForThread(scope, environmentId, {
          threadId: notice.threadId,
          runId: currentRunId,
          untilDelegatedWorkSettled: true,
          timeoutMs: REMOTE_WAIT_MS,
        })
        .pipe(
          Effect.repeat({
            while: (waited) => waited.timedOut,
            schedule: Schedule.spaced("1 second"),
          }),
          // Every other code is a refusal no retry changes. This one is also how a machine that is
          // restarting or out of reach reads.
          Effect.retry({
            schedule: retryBackoff,
            while: (error) => error.code === "orchestration_error",
          }),
          Effect.timeoutOption(waitDuration),
        );
      if (Option.isNone(result)) return undefined;
      const waited = result.value;
      const status = waited.resultRun?.status ?? waited.status;
      if (status !== "completed") return status;

      const finishedRunId = waited.resultRun?.runId ?? currentRunId;
      const readRemote = () =>
        forwarding.readThread(scope, environmentId, {
          threadId: notice.threadId,
          limit: 1,
          maxCharsPerItem: 1,
          runLimit: 1,
        });
      const detail = yield* readRemote().pipe(Effect.orElseSucceed(() => undefined));
      if (detail === undefined) return "completed";
      const activeRun = detail.thread.activeRunId;
      if (activeRun !== null && activeRun !== finishedRunId) {
        heldForQuestion = true;
        yield* advanceRun(activeRun);
        continue;
      }
      if (!remoteHasOpenQuestionCard(detail.thread)) return "completed";

      heldForQuestion = true;
      const baselineRunId = detail.thread.latestRunId ?? finishedRunId;
      const pollRemaining = yield* remainingMs(notice.expiresAt);
      if (pollRemaining <= 0) return undefined;
      const polled = yield* Effect.sleep(REMOTE_CARD_POLL).pipe(
        Effect.andThen(readRemote()),
        Effect.retry({
          schedule: retryBackoff,
          while: (error) => error.code === "orchestration_error",
        }),
        Effect.orElseSucceed(() => undefined),
        Effect.map((current) => {
          if (current === undefined) return { type: "resolved" as const };
          const nextRun =
            current.thread.activeRunId !== null && current.thread.activeRunId !== baselineRunId
              ? current.thread.activeRunId
              : current.thread.latestRunId !== null && current.thread.latestRunId !== baselineRunId
                ? current.thread.latestRunId
                : undefined;
          if (nextRun !== undefined) return { type: "next_run" as const, runId: nextRun };
          if (!remoteHasOpenQuestionCard(current.thread)) return { type: "resolved" as const };
          return { type: "waiting" as const };
        }),
        Effect.repeat({
          while: (state) => state.type === "waiting",
        }),
        Effect.timeoutOption(Duration.millis(pollRemaining)),
      );
      if (Option.isNone(polled)) return undefined;
      if (polled.value.type === "next_run") {
        yield* advanceRun(polled.value.runId);
        continue;
      }
      return "completed";
    }
  });

  /** How the launch ended, or undefined when it outlasted the wait. */
  const awaitEnd = Effect.fn("LaunchNotices.awaitEnd")(function* (
    notice: StoredNotice,
    getRunId: () => RunId,
    advanceRun: (runId: RunId) => Effect.Effect<void>,
  ) {
    return notice.environmentId === null
      ? yield* awaitLocalEnd(notice, getRunId, advanceRun)
      : yield* awaitRemoteEnd(notice, getRunId, advanceRun);
  });

  const deliver = Effect.fn("LaunchNotices.deliver")(function* (
    notice: StoredNotice,
    getRunId: () => RunId,
    advanceRun: (runId: RunId) => Effect.Effect<void>,
  ) {
    const status = yield* awaitEnd(notice, getRunId, advanceRun);
    if (status === undefined || (yield* readCaller(notice.callerId)) === undefined) return;
    const { environmentId, threadId } = notice;
    // Stable ids make a second delivery of the same notice a replay.
    const key = notice.noticeKey;
    const where = environmentId === null ? "" : ` environmentId ${environmentId}`;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:launch-notice:${key}`),
      threadId: notice.callerId,
      messageId: MessageId.make(`message:launch-notice:${key}`),
      text: `The thread you launched, ${notice.link ?? threadId}, ended: ${status}. Read it with t3_thread_read threadId ${threadId}${where}.`,
      notification: {
        source: { kind: "system", launchedThreadId: threadId },
        threads: [{ threadId, ...(environmentId === null ? {} : { environmentId }) }],
        outcome:
          status === "completed" || status === "failed"
            ? status
            : status === "cancelled" || status === "interrupted"
              ? "cancelled"
              : "unknown",
        summary: `Launched thread ${status}`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  });

  const follow = (notice: StoredNotice) => {
    // Kept across transient retries so advancing past a question card never re-evaluates the earlier run.
    let trackedRunId = notice.runId;
    const getRunId = () => trackedRunId;
    const advanceRun = (runId: RunId) =>
      Effect.sync(() => {
        trackedRunId = runId;
      }).pipe(Effect.andThen(persistTrackedRun(notice.noticeKey, runId)));
    return deliver(notice, getRunId, advanceRun).pipe(
      Effect.retry({
        schedule: retryBackoff,
        // A recorded rejection comes back as OrchestratorCommandPreviouslyRejectedError and ends this.
        while: (error) =>
          error._tag === "ThreadManagementProjectionLoadError" ||
          error._tag === "OrchestratorProjectionError" ||
          error._tag === "OrchestratorDispatchError"
            ? Effect.map(DateTime.now, DateTime.isLessThan(DateTime.makeUnsafe(notice.expiresAt)))
            : false,
      }),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("A launch notice was dropped", {
              threadId: notice.threadId,
              cause,
            }),
      ),
      Effect.andThen(sql`DELETE FROM launch_notices WHERE notice_key = ${notice.noticeKey}`),
      Effect.ignoreCause({ log: true }),
      withoutParentSpan,
      Effect.forkIn(waits),
      Effect.asVoid,
    );
  };

  const watch: LaunchNotices["Service"]["watch"] = Effect.fn("LaunchNotices.watch")(
    function* (notice) {
      const key = noticeKey(notice);
      const expiresAt = DateTime.formatIso(DateTime.addDuration(yield* DateTime.now, NOTICE_WAIT));
      yield* sql`
        INSERT INTO launch_notices (
          notice_key, caller_thread_id, environment_id, thread_id, project_id, run_id, link,
          expires_at
        ) VALUES (
          ${key}, ${notice.callerId}, ${notice.environmentId}, ${notice.threadId},
          ${notice.projectId}, ${notice.runId}, ${notice.link}, ${expiresAt}
        )
        ON CONFLICT (notice_key) DO NOTHING
      `.pipe(
        // The launch already happened, so it is not failed for this; only a restart loses the notice.
        Effect.ignoreCause({ log: true }),
      );
      yield* follow({ ...notice, noticeKey: key, expiresAt });
    },
  );

  yield* forkParked(
    sql<StoredNotice>`
      SELECT notice_key AS "noticeKey", caller_thread_id AS "callerId",
        environment_id AS "environmentId", thread_id AS "threadId", project_id AS "projectId",
        run_id AS "runId", link, expires_at AS "expiresAt"
      FROM launch_notices
    `.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Reading the pending launch notices failed; retrying", { cause }),
      ),
      Effect.retry(retryBackoff),
      Effect.flatMap((pending) => Effect.forEach(pending, follow, { discard: true })),
      Effect.ignoreCause({ log: true }),
    ),
  );

  return LaunchNotices.of({ watch });
});

export const layer = Layer.effect(LaunchNotices, make);
