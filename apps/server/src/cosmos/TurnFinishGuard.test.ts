import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  NodeId,
  PlanId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  ScheduledTaskId,
  MessageId,
  RunId,
  RunAttemptId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  RUN_STOPPED_BY_USER_REASON,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  makeMessage,
  makeDynamicToolItem,
  makeProviderThread,
  providerThreadUpdatedEvent,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as Guard from "./TurnFinishGuard.ts";

const base = McpToolkitSupport.makeMcpTestBaseLayer({
  name: "turn-guard",
  adapterRegistry: ProviderAdapterRegistry.layerSingle(
    McpToolkitSupport.makeScriptedProviderAdapter({
      instanceId: TEST_PROVIDER_INSTANCE_ID,
      driver: TEST_PROVIDER_DRIVER,
      model: "gpt-5.4",
      cwd: process.cwd(),
      capabilities: CodexProviderCapabilities,
      turns: [],
    }),
  ),
  shareOrchestratorConfig: true,
});
const layer = HtmlRender.layer.pipe(
  Layer.provide(McpProviderSessions.layer),
  Layer.provide(ThreadViewers.layer),
  Layer.provide(PreviewBrowser.layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(base),
);
const threadId = ThreadId.make("guard");
const runId = RunId.make("origin");
const reply = "Ready? <script>never()</script>";
const seed = Effect.fn("test.seed")(function* (
  overrides: Partial<OrchestrationV2Run> = {},
  reader = true,
) {
  const now = yield* DateTime.now;
  const sink = yield* EventSink.EventSinkV2;
  const run = makeRun(threadId, runId, now, {
    activeAttemptId: RunAttemptId.make("attempt"),
    finishToolExposed: true,
    ...overrides,
  });
  yield* sink.write({
    events: [
      threadCreatedEvent("thread", makeThread(threadId, now)),
      runEvent("origin", "run.created", run),
      messageUpdatedEvent(
        "prompt",
        makeMessage(threadId, run.userMessageId, now, {
          runId,
          role: "user",
          ...(reader ? {} : { createdBy: "agent", senderThreadId: ThreadId.make("sender") }),
        }),
      ),
      messageUpdatedEvent(
        "reply",
        makeMessage(threadId, MessageId.make("reply"), now, { runId, text: reply }),
      ),
    ],
  });
  return run;
});
const advance = (mode?: string) =>
  TestClock.adjust(1501).pipe(
    Effect.provide(Guard.layer),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown(mode ? { T3_TURN_FINISH_GUARD_MODE: mode } : {}),
    ),
  );
const read = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  return yield* store.getThreadRecords(threadId, ["runs", "messages", "turnItems"]);
});
it.effect(
  "recovers an unfinished run once and keeps the retry count through a restart continuation",
  () =>
    Effect.gen(function* () {
      yield* seed();
      yield* advance();
      const { runs, messages } = yield* read;
      expect(runs).toHaveLength(2);
      const retry = runs[1]!;
      expect(retry).toMatchObject({ guardOriginRunId: runId, guardRetryCount: 1 });
      expect(messages.find((m) => m.id === retry.userMessageId)).toMatchObject({
        notification: { sourceRunId: runId },
        text: expect.stringContaining("t3_finish_turn"),
      });
      yield* advance();
      expect((yield* read).runs).toHaveLength(2);
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          runEvent("cut", "run.updated", {
            ...retry,
            startedAt: now,
            completedAt: now,
            status: "cancelled",
            finishToolExposed: true,
          }),
        ],
      });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        threadId,
        commandId: CommandId.make("continuation"),
        messageId: MessageId.make("continuation"),
        createdBy: "agent",
        creationSource: "server",
        text: "Continue",
        attachments: [],
        restartContinuationOfRunId: retry.id,
        dispatchMode: { type: "start_immediately" },
      });
      expect((yield* read).runs.at(-1)).toMatchObject({
        guardOriginRunId: runId,
        guardRetryCount: 1,
        restartContinuationOfRunId: retry.id,
      });
      yield* advance();
      expect((yield* read).runs).toHaveLength(3);
    }).pipe(Effect.provide(layer)),
);
it.effect("recovers a correction that failed before the provider exposed the tool", () =>
  Effect.gen(function* () {
    yield* seed();
    yield* advance();
    const retry = (yield* read).runs[1]!;
    const sink = yield* EventSink.EventSinkV2;
    yield* sink.write({
      events: [
        runEvent("failed", "run.updated", {
          ...retry,
          status: "failed",
          completedAt: yield* DateTime.now,
        }),
      ],
    });
    yield* Effect.gen(function* () {
      yield* TestClock.adjust(1501);
      yield* sink
        .stream({ threadId, afterSequence: 0, eventType: "run.turn-finished" })
        .pipe(Stream.runHead);
    }).pipe(Effect.provide(Guard.layer));
    yield* advance();
    const store = yield* ProjectionStore.ProjectionStoreV2;
    expect(yield* store.listOpenUserCardsForThread(threadId)).toMatchObject([
      { runId: retry.id, summary: reply },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("recovery skips old runs and handles at most three corrections concurrently", () =>
  Effect.gen(function* () {
    yield* seed();
    yield* TestClock.adjust("61 minutes");
    const now = yield* DateTime.now;
    const sink = yield* EventSink.EventSinkV2;
    for (const id of ["one", "two", "three", "four"]) {
      const thread = ThreadId.make(id);
      const run = makeRun(thread, RunId.make(id), now, {
        finishToolExposed: true,
        activeAttemptId: RunAttemptId.make(id),
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("thread-" + id, makeThread(thread, now)),
          runEvent("run-" + id, "run.created", run),
          messageUpdatedEvent(
            "message-" + id,
            makeMessage(thread, run.userMessageId, now, { role: "user", runId: run.id }),
          ),
        ],
      });
    }
    const service = yield* Orchestrator.OrchestratorV2;
    const release = yield* Deferred.make<void>();
    const corrections: ThreadId[] = [];
    const fourth = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      yield* TestClock.adjust(1501);
      expect(corrections).toHaveLength(3);
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(fourth);
      expect(corrections.toSorted()).toEqual(["four", "one", "three", "two"]);
    }).pipe(
      Effect.provide(Guard.layer),
      Effect.provideService(Orchestrator.OrchestratorV2, {
        ...service,
        dispatch: (command) => {
          if (command.type !== "thread.turn-finish.correct") return service.dispatch(command);
          corrections.push(command.threadId);
          return (
            corrections.length === 4 ? Deferred.succeed(fourth, undefined) : Deferred.await(release)
          ).pipe(Effect.andThen(service.dispatch(command)));
        },
      }),
    );
  }).pipe(Effect.provide(layer)),
);

it.effect.each(["stop", "failed", "completed", "interrupted", "cancelled", "rolled_back"] as const)(
  "correction ends with %s",
  (end) =>
    Effect.gen(function* () {
      yield* seed();
      yield* advance();
      const retry = (yield* read).runs[1]!;
      const sink = yield* EventSink.EventSinkV2;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      yield* Effect.gen(function* () {
        yield* TestClock.adjust(1);
        if (end === "stop") {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* sink.write({
            events: [
              runEvent("running", "run.updated", {
                ...retry,
                status: "running",
                startedAt: now,
                finishToolExposed: true,
              }),
            ],
          });
          yield* orchestrator.dispatch({
            type: "thread.stop",
            threadId,
            commandId: CommandId.make("user-stop"),
          });
          expect((yield* read).turnItems).toContainEqual(
            expect.objectContaining({
              type: "run_interrupt_request",
              runId: retry.id,
              message: RUN_STOPPED_BY_USER_REASON,
            }),
          );
        }
        yield* sink.write({
          events: [
            runEvent("end", "run.updated", {
              ...retry,
              startedAt: now,
              completedAt: now,
              status: end === "stop" ? "interrupted" : end,
              finishToolExposed: true,
            }),
          ],
        });
        yield* TestClock.adjust(1499);
        expect(yield* store.listOpenUserCardsForThread(threadId)).toHaveLength(0);
        yield* TestClock.adjust(2);
        if (end !== "stop")
          yield* sink
            .stream({ threadId, afterSequence: 0, eventType: "run.turn-finished" })
            .pipe(Stream.runHead);
      }).pipe(Effect.provide(Guard.layer));
      yield* advance();
      const cards = yield* store.listOpenUserCardsForThread(threadId);
      expect(cards).toHaveLength(end === "stop" ? 0 : 1);
      const { runs, turnItems } = yield* read;
      expect(runs).toHaveLength(2);
      if (end === "stop") return;
      const owner = end === "rolled_back" ? runs[0]! : retry;
      expect(runs.find((r) => r.id === owner.id)?.turnFinish).toMatchObject({
        source: "fallback",
        cardIds: [cards[0]?.cardId],
      });
      expect(cards[0]).toMatchObject({
        runId: owner.id,
        kind: "result",
        tone: "warn",
        summary: reply,
      });
      expect(turnItems).toContainEqual(
        expect.objectContaining({ runId: owner.id, toolName: "mcp__t3-code__html_render" }),
      );
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const html = yield* fs.readFileString(
        `${config.attachmentsDir}/${cards[0]!.attachmentId}.html`,
      );
      expect(html).toContain("Ready? &lt;script&gt;never()");
    }).pipe(Effect.provide(layer)),
);
it.effect(
  "keeps non-reader runs quiet by default and never publishes their failed correction",
  () =>
    Effect.gen(function* () {
      yield* seed({}, false);
      yield* advance();
      expect((yield* read).runs).toHaveLength(1);
      yield* advance("all");
      const retry = (yield* read).runs[1]!;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          runEvent("end", "run.updated", {
            ...retry,
            startedAt: now,
            completedAt: now,
            status: "failed",
            finishToolExposed: true,
          }),
        ],
      });
      yield* advance("all");
      expect((yield* read).runs).toHaveLength(2);
      const store = yield* ProjectionStore.ProjectionStoreV2;
      expect(yield* store.listOpenUserCardsForThread(threadId)).toHaveLength(0);
    }).pipe(Effect.provide(layer)),
);

it.effect("rechecks the finish after grace and does not enforce shadow or off", () =>
  Effect.gen(function* () {
    const run = yield* seed();
    yield* advance("off");
    yield* advance("shadow");
    expect((yield* read).runs).toHaveLength(1);
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* Effect.gen(function* () {
      yield* TestClock.adjust(1499);
      yield* orchestrator.dispatch({
        type: "run.turn.finish",
        threadId,
        runId,
        commandId: CommandId.make("late-finish"),
        turnFinish: {
          recipient: "none",
          source: "settle",
          cardIds: [],
          attemptId: run.activeAttemptId!,
          recordedAt: DateTime.formatIso(yield* DateTime.now),
        },
      });
      yield* TestClock.adjust(2);
    }).pipe(Effect.provide(Guard.layer));
    expect((yield* read).runs).toHaveLength(1);
  }).pipe(Effect.provide(layer)),
);

it.effect("excludes ineligible runs, pending work and an explicit report even in all mode", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const now = yield* DateTime.now;
    const parent = ThreadId.make("parent");
    const cases = [
      "unexposed",
      "schema",
      "denied",
      "dropped",
      "failed",
      "interrupted",
      "cancelled",
      "compact",
      "workflow",
      "side",
      "child",
      "native",
      "limit",
      "queue",
      "open-work",
      "watch",
      "active-child",
      "handoff",
      "sent",
      "approval",
      "input",
      "plan",
      "background",
      "bound",
      "once",
      "eligible",
    ] as const;
    for (const name of cases) {
      const id = ThreadId.make(name);
      const rid = RunId.make(name);
      const at = DateTime.formatIso(now);
      const thread = makeThread(id, now, {
        ...(name === "handoff"
          ? {
              handoff: {
                state: "pending",
                environmentId: EnvironmentId.make("other"),
                handoffId: name,
                label: "Other",
              },
            }
          : {}),
        ...(name === "watch"
          ? {
              pullRequests: [
                {
                  host: "github.com",
                  repository: "org/repo",
                  number: 1,
                  url: "https://github.com/org/repo/pull/1",
                  source: "agent",
                  linkedAt: at,
                  snapshot: null,
                  stack: null,
                  watch: {
                    startedAt: at,
                    headSha: null,
                    failedChecks: [],
                    passed: false,
                    passedChecks: [],
                    remarksThrough: at,
                    remarkIds: [],
                    conflicting: false,
                    wakes: 0,
                    checksPending: true,
                  },
                },
              ],
            }
          : {}),
        ...(name === "plan" ? { interactionMode: "plan" } : {}),
        ...(name === "native" ? { creationSource: "provider" } : {}),
        ...(name === "limit"
          ? { limitRecovery: { runId: rid, autoResume: true, resetAt: "2099-01-01T00:00:00.000Z" } }
          : {}),
        lineage: {
          parentThreadId: parent,
          rootThreadId: parent,
          relationshipToParent: name === "native" || name === "child" ? "subagent" : "fork",
          sideChat: name === "side",
          workflowStep: name === "workflow",
        },
      });
      const run = makeRun(id, rid, now, {
        activeAttemptId: RunAttemptId.make(name),
        finishToolExposed: name !== "unexposed",
        ...(name === "schema" ? { outputSchema: { type: "object" } } : {}),
        ...(name === "denied" ? { permissionDenied: true } : {}),
        status:
          name === "interrupted" || name === "failed" || name === "cancelled" ? name : "completed",
        completedAt: now,
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("thread-" + name, thread),
          runEvent("run-" + name, "run.created", run),
          messageUpdatedEvent(
            "input-" + name,
            makeMessage(id, run.userMessageId, now, {
              role: "user",
              runId: rid,
              ...(name === "compact" ? { text: "/compact" } : {}),
              ...(name === "sent"
                ? { senderThreadId: parent, createdBy: "agent", creationSource: "mcp" }
                : {}),
            }),
          ),
        ],
      });
      const baseEvent = {
        id: EventId.make("extra-" + name),
        threadId: id,
        runId: rid,
        occurredAt: now,
      };
      if (name === "queue")
        yield* store.apply(
          runEvent(
            "queued",
            "run.created",
            makeRun(id, RunId.make("next"), now, { ordinal: 2, status: "queued", queueHeld: true }),
          ),
        );
      if (name === "plan")
        yield* store.apply({
          ...baseEvent,
          type: "plan.updated",
          payload: {
            id: PlanId.make(name),
            threadId: id,
            runId: rid,
            nodeId: NodeId.make(name),
            kind: "proposed_plan",
            status: "active",
            markdown: "# Plan",
          },
        });
      if (name === "sent")
        yield* store.apply(
          turnItemUpdatedEvent(
            "sent",
            makeDynamicToolItem(id, TurnItemId.make("sent"), now, {
              runId: rid,
              toolName: "mcp__t3-code__t3_thread_send",
              input: { threadId: parent },
              output: { threadId: parent },
            }),
          ),
        );
      if (name === "open-work")
        yield* orchestrator.dispatch({
          type: "thread.open-work.record",
          commandId: CommandId.make(name),
          threadId: id,
          change: {
            type: "asked",
            target: { threadId: parent, title: "Work" },
            at: DateTime.formatIso(now),
            askId: name,
            ownTurn: true,
          },
        });
      if (name === "input" || name === "approval")
        yield* store.apply({
          ...baseEvent,
          type: "runtime-request.updated",
          payload: {
            id: RuntimeRequestId.make(name),
            kind: name === "input" ? "user_input" : "command",
            nodeId: NodeId.make(name),
            providerTurnId: null,
            nativeRequestRef: null,
            responseCapability: { type: "message" },
            createdAt: now,
            resolvedAt: null,
            status: "pending",
          },
        });
      if (name === "active-child")
        yield* store.apply({
          ...baseEvent,
          type: "subagent.updated",
          payload: {
            id: NodeId.make(name),
            threadId: id,
            runId: rid,
            parentNodeId: NodeId.make("root"),
            origin: "app_owned",
            createdBy: "agent",
            driver: TEST_PROVIDER_DRIVER,
            providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
            providerThreadId: null,
            childThreadId: ThreadId.make("task"),
            nativeTaskRef: null,
            prompt: "Work",
            title: null,
            model: null,
            status: "running",
            result: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
          },
        });
      if (name === "background")
        yield* store.apply(
          providerThreadUpdatedEvent(
            name,
            makeProviderThread(id, ProviderThreadId.make(name), now, {
              pendingBackgroundTasks: [{ taskId: "task", kind: "command", awaited: true }],
            }),
          ),
        );
      if (name === "dropped")
        yield* store.apply({
          ...baseEvent,
          type: "provider-turn.updated",
          payload: {
            id: ProviderTurnId.make(name),
            providerThreadId: ProviderThreadId.make(name),
            nodeId: NodeId.make(name),
            runAttemptId: run.activeAttemptId,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: now,
            completedAt: now,
            promptDropped: true,
          },
        });
      if (name === "bound" || name === "once") {
        const tasks = yield* ScheduledTasks.ScheduledTaskService;
        yield* tasks.upsert({
          id: ScheduledTaskId.make(name),
          title: "Check",
          prompt: "Check progress",
          enabled: true,
          schedule:
            name === "once"
              ? { type: "once", runAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })) }
              : { type: "interval", everyMs: 60_000 },
          projectId: thread.projectId,
          threadId: id,
          workspaceStrategy: { type: "root" },
          modelSelection: thread.modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
        });
      }
    }
    yield* advance("all");
    const corrected = [];
    for (const name of cases) {
      const { runs } = yield* store.getThreadRecords(ThreadId.make(name), ["runs"]);
      if (runs.some((run) => run.guardRetryCount)) corrected.push(name);
    }
    expect(corrected).toEqual(["bound", "eligible"]);
  }).pipe(Effect.provide(layer)),
);
