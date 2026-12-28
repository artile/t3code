import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as ModelFallbackWorker from "./ModelFallbackWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const selection = (id: string, model: string) => ({
  instanceId: ProviderInstanceId.make(id),
  model,
});
const CLAUDE = selection("claudeAgent", "claude-test");
const CODEX = selection("codex", "gpt-test");
const threadId = ThreadId.make("thread:model-fallback");

const snapshot = (choice: typeof CLAUDE, name: string) =>
  ({
    instanceId: choice.instanceId,
    driver: ProviderDriverKind.make(choice.instanceId),
    enabled: true,
    installed: true,
    status: "ready",
    version: null,
    auth: { status: "authenticated" },
    checkedAt: "2026-12-28T15:00:00.000Z",
    models: [{ slug: choice.model, name, isCustom: false, capabilities: null }],
  }) as unknown as ServerProvider;

const LIMIT = {
  class: "usage_limit",
  message: "Claude usage limit reached.",
  code: null,
  retryable: null,
} as const;
const OUTAGE = {
  class: "transport_error",
  message: "stream disconnected before completion",
  code: "responseStreamDisconnected",
  retryable: true,
} as const;

/** A thread on Claude, grouped with Codex, with the first turn running. */
const scenario = <A, E>(
  name: string,
  test: (context: {
    /** Ends the running turn with this failure and lets the server react. */
    readonly fail: (failure: OrchestrationV2ProviderFailure) => Effect.Effect<void>;
    readonly sweep: Effect.Effect<void>;
    /** The model of each turn a provider got, oldest first. */
    readonly started: Effect.Effect<ReadonlyArray<string>>;
    /** What the last started turn was asked. */
    readonly lastPrompt: Effect.Effect<string>;
    readonly notices: Effect.Effect<ReadonlyArray<string>>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace(name);
    const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
    const adapterFor = (choice: typeof CLAUDE): ProviderAdapter.ProviderAdapter["Service"] => {
      const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
        instanceId: choice.instanceId,
        driver: ProviderDriverKind.make(choice.instanceId),
        model: choice.model,
        cwd,
        capabilities: ClaudeProviderCapabilities,
        turns,
      });
      return {
        ...adapter,
        openSession: (input) =>
          adapter.openSession(input).pipe(
            Effect.map((session) => ({
              ...session,
              // Each provider has its own native conversation of this thread.
              ensureThread: (request) =>
                session.ensureThread(request).pipe(
                  Effect.map((thread) => ({
                    ...thread,
                    id: ProviderThreadId.make(`${thread.id}:${choice.instanceId}`),
                  })),
                ),
            })),
          ),
      };
    };
    const sweeps = new Map<string, Effect.Effect<void>>();
    const providers = [snapshot(CLAUDE, "Opus"), snapshot(CODEX, "Sol")];
    const base = McpToolkitSupport.makeMcpTestBaseLayer({
      prefix: `t3-${name}-`,
      name,
      adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
        adapterFor(CLAUDE),
        adapterFor(CODEX),
      ]),
      settings: {
        modelFallbackGroups: [
          {
            members: [
              { instanceId: CLAUDE.instanceId, line: "claude-test" },
              { instanceId: CODEX.instanceId, line: "gpt-test" },
            ],
          },
        ],
      },
      providerRegistry: ProviderRegistryMock.layer(providers),
    });
    const layerTest = ModelFallbackWorker.layer.pipe(
      Layer.provide(
        Layer.succeed(Scheduler.Scheduler, {
          register: <E2, R>(key: string, work: Effect.Effect<void, E2, R>) =>
            Effect.gen(function* () {
              const context = yield* Effect.context<R>();
              sweeps.set(key, work.pipe(Effect.provideContext(context), Effect.orDie));
            }),
        }),
      ),
      Layer.provideMerge(base),
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const settle = Effect.gen(function* () {
        yield* worker.drain();
        yield* Effect.yieldNow;
      });
      const until = <E3>(type: string, status: string, act: Effect.Effect<unknown, E3>) =>
        Effect.gen(function* () {
          const after = yield* eventSink.latestSequence();
          yield* act;
          yield* orchestrator.streamDomainEventsFrom(after).pipe(
            Stream.filter(
              (event) =>
                event.type === type &&
                (event.payload as { readonly status?: string }).status === status,
            ),
            Stream.take(1),
            Stream.runDrain,
          );
        });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:model-fallback"),
        title: "Fallback",
        modelSelection: CLAUDE,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
      });
      yield* until(
        "provider-turn.updated",
        "running",
        orchestrator
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start"),
            threadId,
            messageId: MessageId.make("message:start"),
            text: "Build it",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.andThen(worker.drain())),
      );
      yield* test({
        fail: (failure) =>
          until(
            "run.updated",
            "failed",
            Effect.gen(function* () {
              const { turn, events } = turns.at(-1)!;
              const driver = ProviderDriverKind.make(turn.modelSelection.instanceId);
              const providerTurn = yield* orchestrator.getThreadProjection(threadId).pipe(
                Effect.map(({ providerTurns }) =>
                  providerTurns.find(
                    (entry) => entry.runAttemptId === turn.attemptId && entry.status === "running",
                  ),
                ),
                Effect.tap(() => Effect.yieldNow),
                Effect.repeat({ until: (entry) => entry !== undefined }),
                Effect.map((entry) => entry!),
              );
              yield* Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  ...providerTurn,
                  status: "failed",
                  completedAt: yield* DateTime.now,
                },
              });
              yield* Queue.offer(events, {
                type: "turn.terminal",
                driver,
                providerThreadId: providerTurn.providerThreadId,
                providerTurnId: providerTurn.id,
                runOrdinal: turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure,
                threadDisposition: "reusable",
              });
            }),
          ).pipe(Effect.andThen(settle), Effect.orDie),
        sweep: Effect.suspend(() => sweeps.get("model-fallback")!).pipe(
          Effect.andThen(settle),
          Effect.orDie,
        ),
        started: Effect.sync(() => turns.map(({ turn }) => turn.modelSelection.model)),
        lastPrompt: Effect.sync(() => turns.at(-1)!.turn.message.text),
        notices: orchestrator.getThreadProjection(threadId).pipe(
          Effect.map(({ messages }) =>
            messages.flatMap((message) =>
              message.role === "user" && message.notification ? [message.notification.summary] : [],
            ),
          ),
          Effect.orDie,
        ),
      });
    }).pipe(Effect.provide(layerTest));
  });

describe("model fallback", () => {
  it.effect("a used-up limit moves the thread to the next model at once", () =>
    scenario("fallback-limit", ({ fail, sweep, started, notices }) =>
      Effect.gen(function* () {
        const resetAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 3 }));
        yield* fail({ ...LIMIT, resetAt });
        yield* sweep;
        assert.deepEqual(yield* started, ["claude-test", "gpt-test"]);
        assert.deepEqual(yield* notices, ["Opus → Sol: ліміт, скидання через 3 год"]);

        // The group is used up, so the thread stops instead of going round.
        yield* fail(LIMIT);
        yield* sweep;
        yield* TestClock.adjust("1 minute");
        yield* sweep;
        assert.deepEqual(yield* started, ["claude-test", "gpt-test"]);
      }),
    ),
  );

  it.effect("an outage gets one more try before the thread moves", () =>
    scenario("fallback-outage", ({ fail, sweep, started, notices, lastPrompt }) =>
      Effect.gen(function* () {
        yield* fail(OUTAGE);
        yield* sweep;
        assert.deepEqual(yield* started, ["claude-test"]);
        yield* TestClock.adjust("15 seconds");
        yield* sweep;
        assert.deepEqual(yield* started, ["claude-test", "claude-test"]);
        assert.match(yield* lastPrompt, /^Continue where you left off/);
        yield* fail(OUTAGE);
        yield* sweep;
        assert.deepEqual(yield* started, ["claude-test", "claude-test", "gpt-test"]);
        assert.deepEqual(yield* notices, [
          "Opus: збій провайдера, пробую ще раз",
          "Opus → Sol: збій провайдера",
        ]);
      }),
    ),
  );

  it.effect("leaves a bad request alone", () =>
    scenario("fallback-invalid", ({ fail, sweep, started }) =>
      Effect.gen(function* () {
        yield* fail({ ...OUTAGE, class: "validation_error" });
        yield* sweep;
        yield* TestClock.adjust("1 minute");
        yield* sweep;
        assert.deepEqual(yield* started, ["claude-test"]);
      }),
    ),
  );
});
