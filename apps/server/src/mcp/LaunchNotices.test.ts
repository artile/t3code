import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadDetail,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadWaitResult,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makeDynamicToolItem } from "../../testkit/PersistenceFixtures.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as LaunchNotices from "./LaunchNotices.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";

const callerId = ThreadId.make("thread:caller");
const threadId = ThreadId.make("thread:launched");
const runId = RunId.make("run:launched");

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5" };

const baseLayer = (
  name: string,
  options?: {
    readonly turns?: Array<McpToolkitSupport.ScriptedStartedTurn>;
    readonly runEffectWorker?: boolean;
  },
) =>
  McpToolkitSupport.makeMcpTestBaseLayer({
    name,
    ...(options?.runEffectWorker === undefined ? {} : { runEffectWorker: options.runEffectWorker }),
    adapterRegistry: ProviderAdapterRegistry.layerSingle(
      McpToolkitSupport.makeScriptedProviderAdapter({
        instanceId,
        driver,
        model: modelSelection.model,
        cwd: process.cwd(),
        capabilities: CodexProviderCapabilities,
        turns: options?.turns ?? [],
      }),
    ),
  });

const seedLocalThreads = Effect.fn(function* (projectId: ProjectId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const createdAt = "2026-12-29T10:00:00.000Z";
  yield* (yield* ProjectStore.ProjectStoreV2).apply({
    sequence: 1,
    eventId: EventId.make(`seed:${projectId}`),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: createdAt,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "launch-notices",
      workspaceRoot: process.cwd(),
      defaultModelSelection: modelSelection,
      scripts: [],
      createdAt,
      updatedAt: createdAt,
    },
  });
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${callerId}`),
    threadId: callerId,
    projectId,
    title: "Caller",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId,
    title: "Launched",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "agent",
    creationSource: "mcp",
  });
});

const awaitTurnStarted = Effect.fn(function* (
  turns: ReadonlyArray<McpToolkitSupport.ScriptedStartedTurn>,
  index: number,
  targetThreadId: ThreadId,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const known = new Set(turns.slice(0, index).map((entry) => entry.turn.attemptId));
  yield* threads
    .streamStoredEventsFrom({
      threadId: targetThreadId,
      afterSequence: 0,
      eventType: "provider-turn.updated",
    })
    .pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "provider-turn.updated" &&
          event.payload.status === "running" &&
          event.payload.runAttemptId !== null &&
          !known.has(event.payload.runAttemptId),
      ),
      Stream.runHead,
    );
  return turns[index]!;
});

const finishTurn = Effect.fn(function* (
  started: McpToolkitSupport.ScriptedStartedTurn,
  card?: { readonly name: string; readonly asks?: "decision" | "urgent" },
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { providerTurns } = yield* orchestrator.getThreadProjection(started.turn.threadId);
  const providerTurn = providerTurns.find(
    (entry) => entry.runAttemptId === started.turn.attemptId,
  )!;
  const now = yield* DateTime.now;
  let attachmentId: string | undefined;
  if (card !== undefined) {
    attachmentId = `${card.name}-00000000-0000-4000-8000-000000000001-html`;
    yield* Queue.offer(started.events, {
      type: "turn_item.updated",
      driver,
      turnItem: makeDynamicToolItem(started.turn.threadId, TurnItemId.make(attachmentId), now, {
        runId: started.turn.runId,
        nodeId: started.turn.rootNodeId,
        providerThreadId: providerTurn.providerThreadId,
        providerTurnId: providerTurn.id,
        ordinal: started.turn.runOrdinal * 1_000_000 + 1,
        toolName: "mcp__t3-code__html_render",
        output: {
          htmlRender: {
            attachmentId,
            title: `Card ${card.name}`,
            height: 200,
            card: {
              name: card.name,
              ...(card.asks === undefined ? {} : { asks: card.asks }),
            },
          },
        },
      }),
    });
  }
  yield* Queue.offerAll(started.events, [
    {
      type: "provider_turn.updated",
      driver,
      providerTurn: { ...providerTurn, status: "completed", completedAt: now },
    },
    {
      type: "turn.terminal",
      driver,
      providerThreadId: providerTurn.providerThreadId,
      providerTurnId: providerTurn.id,
      runOrdinal: started.turn.runOrdinal,
      status: "completed",
      failure: null,
      threadDisposition: "reusable",
    },
  ]);
  yield* threads
    .streamStoredEventsFrom({
      threadId: started.turn.threadId,
      afterSequence: 0,
      eventType: "run.updated",
    })
    .pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "run.updated" &&
          event.payload.id === started.turn.runId &&
          event.payload.status === "completed",
      ),
      Stream.runHead,
    );
  return attachmentId;
});

const remoteDetail = (overrides: {
  readonly latestRunId?: RunId | null;
  readonly activeRunId?: RunId | null;
  readonly status?: OrchestratorMcpThreadDetail["status"];
  readonly asksUserSince?: string;
}): OrchestratorMcpThreadReadResult => ({
  thread: {
    threadId,
    projectId: ProjectId.make("project:linked"),
    title: "Remote launched",
    link: `t3-thread://v2/${threadId}`,
    createdBy: "agent",
    creationSource: "mcp",
    status: overrides.status ?? "completed",
    latestRunId: overrides.latestRunId === undefined ? runId : overrides.latestRunId,
    activeRunId: overrides.activeRunId === undefined ? null : overrides.activeRunId,
    providerInstanceId: instanceId,
    model: modelSelection.model,
    runtimeMode: "full-access",
    interactionMode: "default",
    linkedPullRequest: null,
    titleRegeneration: null,
    branch: null,
    worktreePath: null,
    parentThreadId: null,
    relationshipToParent: null,
    runCount: 1,
    itemCount: 0,
    pendingRequestCount: 0,
    ...(overrides.asksUserSince === undefined ? {} : { asksUserSince: overrides.asksUserSince }),
    archived: false,
    settled: false,
    settledAt: null,
    snoozed: false,
    snoozedUntil: null,
    createdAt: "2026-12-29T10:00:00.000Z",
    updatedAt: "2026-12-29T10:01:00.000Z",
  },
  recentRuns: [],
  items: [],
  nextPosition: null,
  hasMore: false,
});

it.effect(
  "a restart delivers a linked launch's notice after failed reads and an unreachable environment",
  () =>
    Effect.gen(function* () {
      // Its own database: the base layer's service would follow, and drop, a notice it finds.
      const database = yield* Layer.build(
        SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer), Layer.fresh),
      );
      const noticesSql = Context.get(database, SqlClient.SqlClient);
      const threadsSql = yield* SqlClient.SqlClient;
      const pendingReadFailed = yield* Deferred.make<void>();
      const dispatchFailed = yield* Deferred.make<void>();
      /** The service as one server run has it, with what the linked machine answers to a wait. */
      const server = (
        answer: Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>,
      ) =>
        LaunchNotices.layer.pipe(
          Layer.provide(
            Layer.effect(
              PeerForwarding.PeerForwarding,
              Effect.map(PeerForwarding.PeerForwarding, (real) =>
                PeerForwarding.PeerForwarding.of({ ...real, waitForThread: () => answer }),
              ),
            ),
          ),
          // Each hidden table comes back after the first failure it causes.
          Layer.provide(
            Layer.effect(
              ThreadManagement.ThreadManagementService,
              Effect.map(ThreadManagement.ThreadManagementService, (real) =>
                ThreadManagement.ThreadManagementService.of({
                  ...real,
                  dispatch: (command) =>
                    real.dispatch(command).pipe(
                      Effect.tapError(() =>
                        threadsSql`
                          ALTER TABLE hidden_transfers
                          RENAME TO orchestration_v2_projection_context_transfers
                        `.pipe(
                          Effect.andThen(Deferred.succeed(dispatchFailed, undefined)),
                          Effect.orDie,
                        ),
                      ),
                    ),
                }),
              ),
            ),
          ),
          Layer.provide(
            Layer.succeed(
              SqlClient.SqlClient,
              new Proxy(noticesSql, {
                apply: (target, thisArg, args) =>
                  Reflect.apply(target, thisArg, args).pipe(
                    Effect.tapError(() =>
                      noticesSql`ALTER TABLE hidden_notices RENAME TO launch_notices`.pipe(
                        Effect.andThen(Deferred.succeed(pendingReadFailed, undefined)),
                      ),
                    ),
                  ),
              }),
            ),
          ),
          Layer.fresh,
        );
      const eventSink = yield* EventSink.EventSinkV2;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:caller"),
            type: "thread.created",
            threadId: callerId,
            occurredAt: DateTime.makeUnsafe(0),
            payload: idleThreadProjection(liveThreadShell(callerId)).thread,
          },
        ],
      });

      const waiting = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        yield* (yield* LaunchNotices.LaunchNotices).watch({
          callerId,
          environmentId: EnvironmentId.make("env-linked"),
          threadId,
          projectId: ProjectId.make("project:linked"),
          runId,
          link: null,
        });
        yield* Deferred.await(waiting);
      }).pipe(
        Effect.provide(
          server(Deferred.succeed(waiting, undefined).pipe(Effect.andThen(Effect.never))),
        ),
      );

      yield* noticesSql`ALTER TABLE launch_notices RENAME TO hidden_notices`;
      yield* threadsSql`
        ALTER TABLE orchestration_v2_projection_context_transfers RENAME TO hidden_transfers
      `;
      const refused = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        for (const failed of [pendingReadFailed, refused, dispatchFailed]) {
          yield* Deferred.await(failed);
          yield* TestClock.adjust("2 seconds");
        }
        yield* eventSink.stream({ afterSequence: 0 }).pipe(
          Stream.filter(({ event }) => event.type === "run.created" && event.threadId === callerId),
          Stream.runHead,
        );
        const { messages } =
          yield* (yield* ThreadManagement.ThreadManagementService).getThreadRecords(callerId, [
            "messages",
          ]);
        expect(messages.map(({ text }) => text)).toEqual([
          expect.stringContaining("ended: completed"),
        ]);
      }).pipe(
        Effect.provide(
          server(
            Effect.gen(function* () {
              if (yield* Deferred.succeed(refused, undefined))
                return yield* new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: "The linked environment did not answer.",
                });
              return { threadId, runId, status: "completed", timedOut: false } as const;
            }),
          ),
        ),
      );
    }).pipe(Effect.provide(baseLayer("launch-notices"))),
);

it.live(
  "holds notifyOnCompletion while an --ask card waits for the user, then delivers after the follow-up turn ends",
  () => {
    const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project:card-wait");
      const waitingOnQuestion = yield* Deferred.make<void>();
      const waitingOnTurn2 = yield* Deferred.make<void>();
      let run1Id: RunId | undefined;

      const noticesLayer = LaunchNotices.layer.pipe(
        Layer.provide(
          Layer.effect(
            ThreadManagement.ThreadManagementService,
            Effect.map(ThreadManagement.ThreadManagementService, (real) =>
              ThreadManagement.ThreadManagementService.of({
                ...real,
                waitForThread: (input) =>
                  (run1Id !== undefined && input.runId !== undefined && input.runId !== run1Id
                    ? Deferred.succeed(waitingOnTurn2, undefined)
                    : Effect.void
                  ).pipe(Effect.andThen(real.waitForThread(input))),
                streamStoredEventsFrom: (input) => {
                  const stream = real.streamStoredEventsFrom(input);
                  return input?.threadId === threadId && input.eventType === "run.created"
                    ? Stream.fromEffect(Deferred.succeed(waitingOnQuestion, undefined)).pipe(
                        Stream.flatMap(() => stream),
                      )
                    : stream;
                },
              }),
            ),
          ),
        ),
        Layer.fresh,
      );

      yield* seedLocalThreads(projectId);
      const threads = yield* ThreadManagement.ThreadManagementService;
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("start-launched-1"),
        threadId,
        messageId: MessageId.make("message:launched-1"),
        text: "Fix and ask Tao before merge",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      const turn1 = yield* awaitTurnStarted(turns, 0, threadId);
      run1Id = turn1.turn.runId;

      yield* Effect.gen(function* () {
        yield* (yield* LaunchNotices.LaunchNotices).watch({
          callerId,
          environmentId: null,
          threadId,
          projectId,
          runId: run1Id,
          link: null,
        });

        // Turn 1 shows an --ask decision card and completes.
        yield* finishTurn(turn1, { name: "confirm-merge", asks: "decision" });

        // LaunchNotices enters the question-wait stream without waking the caller.
        yield* Deferred.await(waitingOnQuestion);
        expect((yield* threads.getThreadRecords(callerId, ["messages"])).messages).toEqual([]);
        expect(yield* sql<{ readonly run_id: string }>`SELECT run_id FROM launch_notices`).toEqual([
          { run_id: run1Id },
        ]);

        // User answers the card, starting Turn 2.
        yield* threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("answer-card-1"),
          threadId,
          messageId: MessageId.make("message:answer-card-1"),
          text: "✓ Yes\n\n— зі сторінки confirm-merge",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const turn2 = yield* awaitTurnStarted(turns, 1, threadId);

        // LaunchNotices advances to Turn 2 and still does not wake the caller while Turn 2 runs.
        yield* Deferred.await(waitingOnTurn2);
        expect((yield* threads.getThreadRecords(callerId, ["messages"])).messages).toEqual([]);
        expect(yield* sql<{ readonly run_id: string }>`SELECT run_id FROM launch_notices`).toEqual([
          { run_id: turn2.turn.runId },
        ]);

        // Turn 2 finishes cleanly (with a non-ask result card) -> caller is woken once.
        yield* finishTurn(turn2, { name: "merge-done" });

        yield* threads
          .streamStoredEventsFrom({
            threadId: callerId,
            afterSequence: 0,
            eventType: "run.created",
          })
          .pipe(Stream.runHead);
        const { messages } = yield* threads.getThreadRecords(callerId, ["messages"]);
        expect(messages.map(({ text }) => text)).toEqual([
          expect.stringContaining("ended: completed"),
        ]);
      }).pipe(Effect.provide(noticesLayer));
    }).pipe(
      Effect.provide(baseLayer("launch-notices-open-card", { turns, runEffectWorker: true })),
    );
  },
);

it.live(
  "delivers notifyOnCompletion when the user closes an open --ask card without replying",
  () => {
    const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
    return Effect.gen(function* () {
      const projectId = ProjectId.make("project:card-close");
      const waitingOnQuestion = yield* Deferred.make<void>();

      const noticesLayer = LaunchNotices.layer.pipe(
        Layer.provide(
          Layer.effect(
            ThreadManagement.ThreadManagementService,
            Effect.map(ThreadManagement.ThreadManagementService, (real) =>
              ThreadManagement.ThreadManagementService.of({
                ...real,
                streamStoredEventsFrom: (input) => {
                  const stream = real.streamStoredEventsFrom(input);
                  return input?.threadId === threadId && input.eventType === "thread.visit-recorded"
                    ? Stream.fromEffect(Deferred.succeed(waitingOnQuestion, undefined)).pipe(
                        Stream.flatMap(() => stream),
                      )
                    : stream;
                },
              }),
            ),
          ),
        ),
        Layer.fresh,
      );

      yield* seedLocalThreads(projectId);
      const threads = yield* ThreadManagement.ThreadManagementService;
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("start-launched-close"),
        threadId,
        messageId: MessageId.make("message:launched-close"),
        text: "Ask urgent question",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      const turn1 = yield* awaitTurnStarted(turns, 0, threadId);

      yield* Effect.gen(function* () {
        yield* (yield* LaunchNotices.LaunchNotices).watch({
          callerId,
          environmentId: null,
          threadId,
          projectId,
          runId: turn1.turn.runId,
          link: null,
        });

        const attachmentId = yield* finishTurn(turn1, { name: "dismiss-me", asks: "urgent" });
        yield* Deferred.await(waitingOnQuestion);
        expect((yield* threads.getThreadRecords(callerId, ["messages"])).messages).toEqual([]);

        yield* threads.dispatch({
          type: "thread.visit",
          commandId: CommandId.make("close-urgent-card"),
          threadId,
          visitedAt: DateTime.formatIso(yield* DateTime.now),
          closeCards: [attachmentId!],
        });

        yield* threads
          .streamStoredEventsFrom({
            threadId: callerId,
            afterSequence: 0,
            eventType: "run.created",
          })
          .pipe(Stream.runHead);
        const { messages } = yield* threads.getThreadRecords(callerId, ["messages"]);
        expect(messages.map(({ text }) => text)).toEqual([
          expect.stringContaining("ended: completed"),
        ]);
      }).pipe(Effect.provide(noticesLayer));
    }).pipe(
      Effect.provide(baseLayer("launch-notices-close-card", { turns, runEffectWorker: true })),
    );
  },
);

it.live(
  "delivers notifyOnCompletion immediately when a launched thread ends with only a non-ask card",
  () => {
    const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
    return Effect.gen(function* () {
      const projectId = ProjectId.make("project:result-card");
      yield* seedLocalThreads(projectId);
      const threads = yield* ThreadManagement.ThreadManagementService;
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("start-launched-result"),
        threadId,
        messageId: MessageId.make("message:launched-result"),
        text: "Report summary",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      const turn1 = yield* awaitTurnStarted(turns, 0, threadId);

      yield* Effect.gen(function* () {
        yield* (yield* LaunchNotices.LaunchNotices).watch({
          callerId,
          environmentId: null,
          threadId,
          projectId,
          runId: turn1.turn.runId,
          link: null,
        });
        yield* finishTurn(turn1, { name: "summary-only" });

        yield* threads
          .streamStoredEventsFrom({
            threadId: callerId,
            afterSequence: 0,
            eventType: "run.created",
          })
          .pipe(Stream.runHead);
        const { messages } = yield* threads.getThreadRecords(callerId, ["messages"]);
        expect(messages.map(({ text }) => text)).toEqual([
          expect.stringContaining("ended: completed"),
        ]);
      }).pipe(Effect.provide(LaunchNotices.layer.pipe(Layer.fresh)));
    }).pipe(
      Effect.provide(baseLayer("launch-notices-result-card", { turns, runEffectWorker: true })),
    );
  },
);

it.effect(
  "holds a linked launch notice while remote asksUserSince is set, then delivers after the follow-up run ends",
  () =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const run2 = RunId.make("run:remote-2");
      let readCalls = 0;
      const askedOnce = yield* Deferred.make<void>();
      const waitedRun2 = yield* Deferred.make<void>();

      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:caller:remote"),
            type: "thread.created",
            threadId: callerId,
            occurredAt: DateTime.makeUnsafe(0),
            payload: idleThreadProjection(liveThreadShell(callerId)).thread,
          },
        ],
      });

      const noticesLayer = LaunchNotices.layer.pipe(
        Layer.provide(
          Layer.effect(
            PeerForwarding.PeerForwarding,
            Effect.map(PeerForwarding.PeerForwarding, (real) =>
              PeerForwarding.PeerForwarding.of({
                ...real,
                waitForThread: (_scope, _envId, input) =>
                  Effect.gen(function* () {
                    if (input.runId === run2) {
                      yield* Deferred.succeed(waitedRun2, undefined);
                      return {
                        threadId,
                        runId: run2,
                        status: "completed",
                        timedOut: false,
                      } as const;
                    }
                    return { threadId, runId, status: "completed", timedOut: false } as const;
                  }),
                readThread: () =>
                  Effect.gen(function* () {
                    readCalls += 1;
                    if (readCalls === 1) {
                      yield* Deferred.succeed(askedOnce, undefined);
                      return remoteDetail({
                        latestRunId: runId,
                        asksUserSince: "2026-12-29T10:02:00.000Z",
                      });
                    }
                    if (readCalls === 2) {
                      return remoteDetail({
                        latestRunId: run2,
                        activeRunId: run2,
                        status: "running",
                      });
                    }
                    return remoteDetail({
                      latestRunId: run2,
                      activeRunId: null,
                      status: "completed",
                    });
                  }),
              }),
            ),
          ),
        ),
        Layer.fresh,
      );

      yield* Effect.gen(function* () {
        yield* (yield* LaunchNotices.LaunchNotices).watch({
          callerId,
          environmentId: EnvironmentId.make("env-linked"),
          threadId,
          projectId: ProjectId.make("project:linked"),
          runId,
          link: null,
        });

        yield* Deferred.await(askedOnce);
        const threads = yield* ThreadManagement.ThreadManagementService;
        expect((yield* threads.getThreadRecords(callerId, ["messages"])).messages).toEqual([]);

        yield* TestClock.adjust("5 seconds");
        yield* Deferred.await(waitedRun2);
        yield* threads
          .streamStoredEventsFrom({
            threadId: callerId,
            afterSequence: 0,
            eventType: "run.created",
          })
          .pipe(Stream.runHead);
        const { messages } = yield* threads.getThreadRecords(callerId, ["messages"]);
        expect(messages.map(({ text }) => text)).toEqual([
          expect.stringContaining("ended: completed"),
        ]);
      }).pipe(Effect.provide(noticesLayer));
    }).pipe(Effect.provide(baseLayer("launch-notices-remote-open-card"))),
);
