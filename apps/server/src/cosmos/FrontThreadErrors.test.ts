import { assert, it } from "@effect/vitest";
import { CommandId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  makeRun,
  makeThread,
  makeTurnItem,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as FrontThreadErrors from "./FrontThreadErrors.ts";
import { FRONT_THREAD_FILE } from "./frontThread.ts";

type DispatchWake = Extract<OrchestrationV2ServerCommand, { readonly type: "message.dispatch" }>;

const setUp = Effect.fn(function* (
  name: string,
  remoteCall: (params: unknown) => Effect.Effect<unknown, OrchestratorMcpFailure> = () =>
    Effect.die("No remote front-thread expected"),
  dispatchOverride?: (
    command: DispatchWake,
  ) => Effect.Effect<{ readonly sequence: number; readonly storedEvents: readonly [] }, unknown>,
) {
  const { write } = yield* EventSink.EventSinkV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const worker = ThreadId.make(`${name}:worker`);
  const front = ThreadId.make(`${name}:front`);
  const child = ThreadId.make(`${name}:child`);
  const wakes: DispatchWake[] = [];

  const start = FrontThreadErrors.makeRouter.pipe(
    Effect.provideService(ThreadManagement.ThreadManagementService, {
      ...threads,
      dispatch: (command) =>
        command.type === "message.dispatch"
          ? dispatchOverride !== undefined
            ? (dispatchOverride(command) as Effect.Effect<never>)
            : Effect.sync(() => {
                wakes.push(command);
                return { sequence: 0, storedEvents: [] };
              })
          : threads.dispatch(command),
    }),
    Effect.provideService(PeerForwarding.PeerForwarding, {
      ...forwarding,
      call: (_scope, _tool, _environmentId, params) => remoteCall(params) as Effect.Effect<never>,
    }),
    Effect.tap((router) => router.load()),
  );

  const now = yield* DateTime.now;
  yield* write({
    events: [
      threadCreatedEvent(`${worker}:created`, makeThread(worker, now, { title: "coop SALES" })),
      threadCreatedEvent(`${front}:created`, makeThread(front, now, { title: "Optimus" })),
      threadCreatedEvent(
        `${child}:created`,
        makeThread(child, now, {
          title: "Subagent",
          lineage: {
            rootThreadId: worker,
            parentThreadId: worker,
            relationshipToParent: "subagent",
          },
        }),
      ),
    ],
  });

  let ordinal = 0;
  const failThread = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runSuffix: string,
    errorMessage = "Claude Code could not find this conversation to resume.",
    failureClass: "provider_error" | "usage_limit" = "provider_error",
  ) {
    ordinal += 1;
    yield* TestClock.adjust("1 second");
    const at = yield* DateTime.now;
    const runId = RunId.make(`${name}:run:${runSuffix}`);
    yield* write({
      events: [
        runEvent(
          `${runId}:failed`,
          "run.created",
          makeRun(threadId, runId, at, {
            ordinal,
            status: "failed",
            completedAt: at,
          }),
        ),
        turnItemUpdatedEvent(
          `${runId}:error`,
          makeTurnItem(threadId, TurnItemId.make(`${runId}:error`), at, {
            type: "error",
            runId,
            ordinal,
            status: "failed",
            failure: {
              class: failureClass,
              message: errorMessage,
              code: null,
              retryable: null,
            },
          }),
        ),
      ],
    });
    return runId;
  });

  const nameFront = Effect.fnUntraced(function* (written: string = front) {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(stateDir, FRONT_THREAD_FILE);
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* fs.writeFileString(file, `${written}\n`);
    yield* Effect.addFinalizer(() => fs.remove(file).pipe(Effect.ignore));
  });

  return { hereId, worker, front, child, wakes, start, failThread, nameFront, threads, write };
});

it.layer(McpToolkitSupport.makeMcpTestBaseLayer({ name: "front-thread-errors" }))(
  "front-thread error routing",
  (it) => {
    it.effect(
      "routes a failed thread to a local front-thread after grace, marks its shell, and dedupes by runId across restarts",
      () =>
        Effect.gen(function* () {
          const { hereId, worker, front, wakes, start, failThread, nameFront, threads } =
            yield* setUp("local");
          yield* nameFront();

          const runId = yield* failThread(worker, "err-1");
          const workerShell = yield* threads.getThreadShell(worker);
          assert.strictEqual(workerShell?.errorRoutedToFront, true);

          const router = yield* start;
          yield* router.observe(worker);

          // Inside the 30s grace window, nothing is dispatched yet.
          yield* TestClock.adjust("15 seconds");
          yield* router.sweep();
          assert.lengthOf(wakes, 0);

          // Once the grace window elapses, front-thread receives the error notice.
          yield* TestClock.adjust("20 seconds");
          yield* router.sweep();
          assert.lengthOf(wakes, 1);
          assert.strictEqual(wakes[0]!.threadId, front);
          assert.include(wakes[0]!.text, worker);
          assert.include(wakes[0]!.text, hereId);
          assert.include(wakes[0]!.text, "coop SALES");
          assert.include(wakes[0]!.text, "Claude Code could not find this conversation to resume.");
          assert.include(wakes[0]!.text, runId);

          // Re-observing and restarting must not re-notify for the same failed runId.
          yield* router.observe(worker);
          yield* TestClock.adjust("1 minute");
          yield* router.sweep();
          assert.lengthOf(wakes, 1);

          const restarted = yield* start;
          yield* restarted.scanRecentFailures();
          yield* TestClock.adjust("1 minute");
          yield* restarted.sweep();
          assert.lengthOf(wakes, 1);

          // A brand new failed runId on the same thread IS notified.
          const run2 = yield* failThread(worker, "err-2", "Second failure");
          yield* restarted.observe(worker);
          yield* TestClock.adjust("35 seconds");
          yield* restarted.sweep();
          assert.lengthOf(wakes, 2);
          assert.include(wakes[1]!.text, run2);
          assert.include(wakes[1]!.text, "Second failure");
        }),
    );

    it.effect(
      "routes a failed thread to a remote front-thread link with retries on transient failure",
      () =>
        Effect.gen(function* () {
          const calls: Array<Record<string, unknown>> = [];
          let shouldFail = true;
          const { hereId, worker, start, failThread, nameFront, threads } = yield* setUp(
            "remote",
            (params) => {
              if (shouldFail) {
                shouldFail = false;
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: "Peer temporarily unreachable",
                  }),
                );
              }
              calls.push(params as Record<string, unknown>);
              return Effect.succeed({ ok: true });
            },
          );
          yield* nameFront("t3-thread://v2/env-mac/optimus-front");

          const runId = yield* failThread(worker, "remote-1", "Session vanished");
          const shell = yield* threads.getThreadShell(worker);
          assert.strictEqual(shell?.errorRoutedToFront, true);

          const router = yield* start;
          yield* router.observe(worker);
          yield* TestClock.adjust("35 seconds");
          yield* router.sweep();
          assert.lengthOf(calls, 0);

          // After retry backoff, the message lands on the remote front-thread and is deduped.
          yield* TestClock.adjust("2 minutes");
          yield* router.sweep();
          assert.lengthOf(calls, 1);
          assert.strictEqual(calls[0]!.threadId, "optimus-front");
          assert.strictEqual(calls[0]!.clientRequestId, `front-error:${hereId}:${worker}:${runId}`);
          assert.include(String(calls[0]!.message), `environmentId ${hereId}`);
          assert.include(String(calls[0]!.message), "Session vanished");

          yield* TestClock.adjust("5 minutes");
          yield* router.observe(worker);
          yield* router.sweep();
          assert.lengthOf(calls, 1);
        }),
    );

    it.effect(
      "does not route when front-thread itself fails, when unconfigured, or when local front-thread is archived",
      () =>
        Effect.gen(function* () {
          const { worker, wakes, start, failThread, threads } = yield* setUp("fallback");

          // 1. No front-thread configured -> shell keeps error card for user, nothing dispatched or marked fallback.
          yield* failThread(worker, "no-front");
          assert.isUndefined((yield* threads.getThreadShell(worker))?.errorRoutedToFront);
          const router = yield* start;
          yield* router.observe(worker);
          yield* TestClock.adjust("35 seconds");
          yield* router.sweep();
          assert.lengthOf(wakes, 0);
          const { thread: unconfiguredRecord } = yield* threads.getThreadRecords(worker, []);
          assert.isUndefined(unconfiguredRecord.frontErrorFallbackRunId);

          // 2. Front-thread configured, and front-thread itself fails -> NOT self-routed.
          const self = yield* setUp("fallback-self");
          yield* self.nameFront();
          yield* self.failThread(self.front, "front-self");
          assert.isUndefined((yield* self.threads.getThreadShell(self.front))?.errorRoutedToFront);
          const selfRouter = yield* self.start;
          yield* selfRouter.observe(self.front);
          yield* TestClock.adjust("35 seconds");
          yield* selfRouter.sweep();
          assert.lengthOf(self.wakes, 0);

          // 3. Local front-thread archived -> worker falls back to showing card to user and is not dispatched.
          yield* self.failThread(self.worker, "archived-front-worker");
          assert.strictEqual(
            (yield* self.threads.getThreadShell(self.worker))?.errorRoutedToFront,
            true,
          );
          yield* self.threads.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("fallback:archive-front"),
            threadId: self.front,
          });
          assert.isUndefined((yield* self.threads.getThreadShell(self.worker))?.errorRoutedToFront);
          yield* selfRouter.observe(self.worker);
          yield* TestClock.adjust("35 seconds");
          yield* selfRouter.sweep();
          assert.lengthOf(self.wakes, 0);
        }),
    );

    it.effect("skips subagents and threads that recover during the grace window", () =>
      Effect.gen(function* () {
        const { worker, child, wakes, start, failThread, nameFront, write } = yield* setUp("skip");
        yield* nameFront();

        yield* failThread(child, "child-err");
        yield* failThread(worker, "recovered-err");

        const router = yield* start;
        yield* router.observe(child);
        yield* router.observe(worker);

        // Worker starts a new run before the 30s grace period expires.
        yield* TestClock.adjust("10 seconds");
        const now = yield* DateTime.now;
        const retryRunId = RunId.make("skip:run:retry");
        yield* write({
          events: [
            runEvent(
              `${retryRunId}:started`,
              "run.created",
              makeRun(worker, retryRunId, now, { ordinal: 99, status: "running" }),
            ),
          ],
        });

        yield* TestClock.adjust("30 seconds");
        yield* router.sweep();
        assert.lengthOf(wakes, 0);
      }),
    );

    it.effect(
      "falls back to user error cards when delivery exhausts retries, when front-thread is archived, or when an old un-notified error ages out",
      () =>
        Effect.gen(function* () {
          // 1. Exhausting remote delivery retries records frontErrorFallbackRunId so errorRoutedToFront drops.
          const exhausted = yield* setUp("exhaust", () =>
            Effect.fail(
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Peer permanently unreachable",
              }),
            ),
          );
          yield* exhausted.nameFront("t3-thread://v2/env-mac/optimus-front");
          const failedRunId = yield* exhausted.failThread(exhausted.worker, "exhaust-1");
          assert.strictEqual(
            (yield* exhausted.threads.getThreadShell(exhausted.worker))?.errorRoutedToFront,
            true,
          );
          const exhaustRouter = yield* exhausted.start;
          yield* exhaustRouter.observe(exhausted.worker);
          yield* TestClock.adjust("35 seconds");
          for (let attempt = 0; attempt < 5; attempt += 1) {
            yield* exhaustRouter.sweep();
            yield* TestClock.adjust("2 minutes");
          }
          const afterExhaust = yield* exhausted.threads.getThreadShell(exhausted.worker);
          assert.isUndefined(afterExhaust?.errorRoutedToFront);
          const { thread: afterExhaustRecord } = yield* exhausted.threads.getThreadRecords(
            exhausted.worker,
            [],
          );
          assert.strictEqual(afterExhaustRecord.frontErrorFallbackRunId, failedRunId);

          // After restart, observe/scanRecentFailures must NOT re-queue a fallen-back runId.
          let renotified = 0;
          const afterRestartRouter = yield* FrontThreadErrors.makeRouter.pipe(
            Effect.provideService(PeerForwarding.PeerForwarding, {
              ...(yield* PeerForwarding.PeerForwarding),
              call: (_scope, _tool, _env, params) =>
                Effect.sync(() => {
                  if (JSON.stringify(params).includes(exhausted.worker)) renotified += 1;
                }) as Effect.Effect<never>,
            }),
            Effect.tap((r) => r.load()),
          );
          yield* afterRestartRouter.observe(exhausted.worker);
          yield* afterRestartRouter.scanRecentFailures();
          yield* TestClock.adjust("1 minute");
          yield* afterRestartRouter.sweep();
          assert.strictEqual(renotified, 0);

          // 1b. Removing front-thread file during the 30s grace window emits fallbackToUser so clients refresh.
          const removedFront = yield* setUp("removed-front");
          const { stateDir } = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const frontFile = path.join(stateDir, FRONT_THREAD_FILE);
          yield* fs.makeDirectory(stateDir, { recursive: true });
          yield* fs.writeFileString(frontFile, `${removedFront.front}\n`);
          const removedRunId = yield* removedFront.failThread(removedFront.worker, "rm-1");
          const removedRouter = yield* removedFront.start;
          yield* removedRouter.observe(removedFront.worker);
          yield* fs.remove(frontFile).pipe(Effect.ignore);
          // Re-observing after front-thread removal must preserve the pending entry until sweep falls back.
          yield* removedRouter.observe(removedFront.worker);
          yield* TestClock.adjust("35 seconds");
          yield* removedRouter.sweep();
          const { thread: removedRecord } = yield* removedFront.threads.getThreadRecords(
            removedFront.worker,
            [],
          );
          assert.strictEqual(removedRecord.frontErrorFallbackRunId, removedRunId);

          // 2. Archiving a local front-thread triggers handleFrontUnavailable and emits fallback for pending threads.
          const gone = yield* setUp("gone-front");
          yield* gone.nameFront();
          const pendingRunId = yield* gone.failThread(gone.worker, "gone-1");
          const goneRouter = yield* gone.start;
          yield* goneRouter.observe(gone.worker);
          yield* gone.threads.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("gone-front:archive"),
            threadId: gone.front,
          });
          yield* goneRouter.handleFrontUnavailable(gone.front);
          const { thread: goneRecord } = yield* gone.threads.getThreadRecords(gone.worker, []);
          assert.strictEqual(goneRecord.frontErrorFallbackRunId, pendingRunId);
          assert.isUndefined((yield* gone.threads.getThreadShell(gone.worker))?.errorRoutedToFront);

          // 3. An old un-notified failure (>2h) is NOT suppressed, whereas an old notified failure stays suppressed.
          const aged = yield* setUp("aged");
          yield* aged.nameFront();
          yield* aged.failThread(aged.worker, "aged-unnotified");
          assert.strictEqual(
            (yield* aged.threads.getThreadShell(aged.worker))?.errorRoutedToFront,
            true,
          );
          yield* TestClock.adjust("3 hours");
          assert.isUndefined((yield* aged.threads.getThreadShell(aged.worker))?.errorRoutedToFront);

          yield* aged.failThread(aged.worker, "aged-notified");
          const agedRouter = yield* aged.start;
          yield* agedRouter.observe(aged.worker);
          yield* TestClock.adjust("35 seconds");
          yield* agedRouter.sweep();
          assert.lengthOf(aged.wakes, 1);
          yield* TestClock.adjust("3 hours");
          assert.strictEqual(
            (yield* aged.threads.getThreadShell(aged.worker))?.errorRoutedToFront,
            true,
          );
        }),
    );

    it.effect(
      "isolates unexpected dispatch errors per entry so one failing thread does not block the queue",
      () =>
        Effect.gen(function* () {
          const delivered: string[] = [];
          let failedOnce = false;
          const isolated = yield* setUp("iso", undefined, (command) => {
            if (!failedOnce && command.text.includes("iso:worker")) {
              failedOnce = true;
              return Effect.fail({ _tag: "ThreadManagementProviderInstanceDisabledError" });
            }
            delivered.push(command.text);
            return Effect.succeed({ sequence: 0, storedEvents: [] });
          });
          yield* isolated.nameFront();
          const second = ThreadId.make("iso:worker-2");
          yield* isolated.write({
            events: [
              threadCreatedEvent(
                `${second}:created`,
                makeThread(second, yield* DateTime.now, { title: "coop MR" }),
              ),
            ],
          });
          yield* isolated.failThread(isolated.worker, "iso-1", "First error");
          yield* isolated.failThread(second, "iso-2", "Second error");

          const router = yield* isolated.start;
          yield* router.observe(isolated.worker);
          yield* router.observe(second);
          yield* TestClock.adjust("35 seconds");
          yield* router.sweep();

          // Second thread is delivered in the very same sweep despite the unexpected error on the first.
          assert.lengthOf(delivered, 1);
          assert.include(delivered[0]!, second);

          // First thread succeeds on retry.
          yield* TestClock.adjust("2 minutes");
          yield* router.sweep();
          assert.lengthOf(delivered, 2);
          assert.include(delivered[1]!, isolated.worker);
        }),
    );
  },
);
