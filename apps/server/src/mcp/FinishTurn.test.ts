import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  RunId,
  RunAttemptId,
  ThreadId,
  TurnItemId,
  ProviderThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as FileSystem from "effect/FileSystem";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerConfig from "../config.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as DateTime from "effect/DateTime";
import * as Stream from "effect/Stream";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as SqlClient from "effect/sql/SqlClient";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  makeThread,
  makeRun,
  makeMessage,
  messageUpdatedEvent,
  makeDynamicToolItem,
  makeProviderThread,
  runEvent,
  threadCreatedEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
} from "../../testkit/PersistenceFixtures.ts";
import * as Guard from "../cosmos/TurnFinishGuard.ts";
import * as TestClock from "effect/testing/TestClock";
import * as OpenWork from "../cosmos/OpenWork.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as FinishTurn from "./FinishTurn.ts";
import { FinishToolkit } from "./toolkits/finish/tools.ts";
import * as FinishHandlers from "./toolkits/finish/handlers.ts";

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "finish-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "finish-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});
const invoke = (
  threadId: ThreadId,
  args: Record<string, unknown>,
  attemptId = RunAttemptId.make("attempt-" + threadId),
  runId = RunId.make("run-" + threadId),
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server.callTool({ name: "t3_finish_turn", arguments: args }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        thread: {
          threadId,
          providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
          providerSessionId: threadId,
          finishTool: { listed: true },
          finishAttempt: {
            attemptId,
            runId,
            readOnly: false,
            localFiles: true,
            sentTo: new Set<string>(),
          },
        },
        environmentId: EnvironmentId.make("env-local"),
        requestNamespace: threadId,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 1,
        client: undefined,
      }),
      Effect.provideService(McpSchema.McpServerClient, client),
    );
    const part = result.content[0];
    if (part?.type !== "text") return yield* Effect.die("Expected text.");
    return JSON.parse(part.text) as Record<string, unknown>;
  });
const calls: Array<ProcessRunner.ProcessRunInput> = [];
const unavailable = Layer.succeed(ProcessRunner.ProcessRunner, {
  run: (input) => {
    calls.push(input);
    return Effect.fail(
      new ProcessRunner.ProcessSpawnError({
        command: input.command,
        argumentCount: input.args.length,
        cause: "missing",
      }),
    );
  },
});
const base = McpToolkitSupport.makeMcpTestBaseLayer({
  name: "finish",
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
const makeLayer = (runner: typeof unavailable | typeof ProcessRunner.layer) =>
  McpHttpServer.toolkitRegistration(FinishToolkit, FinishHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(FinishTurn.layer),
    Layer.provideMerge(HtmlRender.layer),
    Layer.provide(runner),
    Layer.provideMerge(OrchestratorMcpService.layer),
    Layer.provide(McpProviderSessions.layer),
    Layer.provide(ThreadViewers.layer),
    Layer.provide(PreviewBrowser.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provideMerge(base),
  );

const seed = Effect.fn("test.seed")(function* (
  id: string,
  options: { readOnly?: boolean; sender?: ThreadId; parent?: ThreadId; idle?: boolean } = {},
) {
  const now = yield* DateTime.now;
  const threadId = ThreadId.make(id);
  const thread = makeThread(threadId, now, {
    runtimeMode: options.readOnly ? "approval-required" : "full-access",
    ...(options.parent
      ? {
          lineage: {
            relationshipToParent: "subagent",
            parentThreadId: options.parent,
            rootThreadId: options.parent,
          },
        }
      : {}),
  });
  const runId = RunId.make("run-" + id);
  const attemptId = RunAttemptId.make("attempt-" + id);
  const run = makeRun(threadId, runId, now, { activeAttemptId: attemptId, status: "running" });
  const sink = yield* EventSink.EventSinkV2;
  yield* sink.write({ events: [threadCreatedEvent("thread-" + id, thread)] });
  if (!options.idle)
    yield* sink.write({
      events: [
        runEvent("start-" + id, "run.created", run),
        {
          type: "message.updated",
          id: EventId.make("input-" + id),
          threadId,
          runId,
          occurredAt: now,
          payload: makeMessage(threadId, run.userMessageId, now, {
            role: "user",
            runId,
            ...(options.sender
              ? { senderThreadId: options.sender, creationSource: "mcp", createdBy: "agent" }
              : {}),
          }),
        },
      ],
    });
  return { threadId, runId, attemptId, now, run };
});

const ouiBinary = process.env.OUI_BIN ?? "/root/TAO/Tools/claude-skills/tools/oui/blood/oui";
it.live("publishes six cards through the installed oui compiler when available", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    if (!(yield* fs.exists(ouiBinary))) return;
    const { threadId } = yield* seed("oui");
    const cards = Array.from({ length: 6 }, (_, i) => ({
      title: "Question " + i,
      kind: "ask",
      ask: "Choose " + i,
      options: [{ label: "Continue" }],
    }));
    expect(yield* invoke(threadId, { to: "user", cards })).toMatchObject({ recipient: "user" });
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const rows = yield* store.listOpenUserCardsForThread(threadId);
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row.kind).toBe("decision");
      expect(
        yield* fs.readFileString(`${config.attachmentsDir}/${row.attachmentId}.html`),
      ).toContain('data-oui-static="1"');
    }
  }).pipe(
    Effect.provide(makeLayer(ProcessRunner.layer)),
    Effect.provideService(HostProcess.Environment, { ...process.env, OUI_BIN: ouiBinary }),
  ),
);

it.layer(makeLayer(unavailable))("t3_finish_turn", (it) => {
  it.effect.each([true, false])("reader steering supersedes a finish, second finish %s", (again) =>
    Effect.gen(function* () {
      const { threadId, runId, run } = yield* seed("steer-" + again);
      const sink = yield* EventSink.EventSinkV2;
      const input = { to: "user", card: { kind: "result", title: "First" } };
      const first = yield* invoke(threadId, input);
      expect(first.recipient).toBe("user");
      yield* TestClock.adjust(1);
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          messageUpdatedEvent(
            "steer-" + threadId,
            makeMessage(threadId, MessageId.make("steer-" + threadId), now, {
              runId,
              role: "user",
            }),
          ),
        ],
      });
      if (again) {
        const second = yield* invoke(threadId, {
          to: "user",
          card: { kind: "result", title: "Second" },
        });
        expect(second.recipient).toBe("user");
        expect(second.cardIds).not.toEqual(first.cardIds);
        expect(yield* invoke(threadId, input)).toMatchObject({ code: "invalid_request" });
      }
      yield* sink.write({
        events: [
          runEvent("end-" + threadId, "run.updated", {
            ...run,
            status: "completed",
            completedAt: now,
            finishToolExposed: true,
          }),
        ],
      });
      yield* TestClock.adjust(1501).pipe(Effect.provide(Guard.layer));
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const { runs } = yield* store.getThreadRecords(threadId, ["runs"]);
      expect(runs.some((row) => row.guardOriginRunId === runId)).toBe(!again);
    }),
  );
  // A message can be stored while the agent writes its finish, and reach it only after.
  it.effect.each(["after", "just before"] as const)(
    "an agent's message stored %s a finish allows one more, and a quiet one keeps the card",
    (stored) =>
      Effect.gen(function* () {
        const { threadId, runId } = yield* seed("agent-steer-" + stored.replace(" ", "-"));
        const sink = yield* EventSink.EventSinkV2;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const recorded = Effect.map(
          store.getThreadRecords(threadId, ["runs"]),
          ({ runs }) => runs.find((row) => row.id === runId)?.turnFinish,
        );
        const steer = Effect.fn("test.agentSteer")(function* (name: string) {
          yield* sink.write({
            events: [
              messageUpdatedEvent(
                name + threadId,
                makeMessage(threadId, MessageId.make(name + threadId), yield* DateTime.now, {
                  runId,
                  role: "user",
                  createdBy: "agent",
                  creationSource: "mcp",
                }),
              ),
            ],
          });
          yield* TestClock.adjust(1);
        });
        const card = (title: string) => ({ to: "user", card: { kind: "result", title } });
        const quiet = { to: "none", reason: "no_change" };
        const refused = { code: "invalid_request", message: "This attempt already finished." };
        yield* TestClock.adjust("2 minutes");
        if (stored === "just before") yield* steer("one-");
        const first = yield* invoke(threadId, card("First"));
        if (stored === "after") {
          expect(yield* invoke(threadId, card("Again"))).toMatchObject(refused);
          yield* TestClock.adjust(1);
          yield* steer("one-");
        }
        expect(yield* invoke(threadId, { to: "none", reason: "settled" })).toMatchObject({
          message: "Settling would hide your card.",
        });
        expect(yield* invoke(threadId, quiet)).toMatchObject({ recipient: "none" });
        expect(yield* recorded).toMatchObject({ recipient: "user", cardIds: first.cardIds });
        expect(yield* invoke(threadId, card("Again"))).toMatchObject(refused);
        yield* steer("two-");
        const second = yield* invoke(threadId, card("Second"));
        expect(second).toMatchObject({ recipient: "user" });
        // Neither card has a name, and the later one leaves the first open.
        expect(yield* store.listOpenUserCardsForThread(threadId)).toHaveLength(2);
        expect(yield* recorded).toMatchObject({ cardIds: second.cardIds });
        expect(yield* invoke(threadId, quiet)).toMatchObject(refused);
      }),
  );
  it.effect("a child's report outlives a quiet finish", () =>
    Effect.gen(function* () {
      const parent = yield* seed("steer-parent");
      const { threadId, runId } = yield* seed("steer-child", {
        parent: parent.threadId,
        sender: parent.threadId,
      });
      const sink = yield* EventSink.EventSinkV2;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* TestClock.adjust("2 minutes");
      const report = { to: "orchestrator", report: "The answer" };
      expect(yield* invoke(threadId, report)).toMatchObject({ delivered: true });
      yield* TestClock.adjust(1);
      yield* sink.write({
        events: [
          messageUpdatedEvent(
            "more-" + threadId,
            makeMessage(threadId, MessageId.make("more-" + threadId), yield* DateTime.now, {
              runId,
              role: "user",
              createdBy: "agent",
              creationSource: "mcp",
            }),
          ),
        ],
      });
      expect(yield* invoke(threadId, { to: "none", reason: "no_change" })).toMatchObject({
        recipient: "none",
      });
      const { runs } = yield* store.getThreadRecords(threadId, ["runs"]);
      expect(runs[0]?.turnFinish).toMatchObject({
        recipient: "orchestrator",
        reportSummary: "The answer",
      });
      expect(yield* invoke(threadId, report)).toMatchObject({ code: "invalid_request" });
      yield* TestClock.adjust(1);
      yield* sink.write({
        events: [
          messageUpdatedEvent(
            "last-" + threadId,
            makeMessage(threadId, MessageId.make("last-" + threadId), yield* DateTime.now, {
              runId,
              role: "user",
              createdBy: "agent",
              creationSource: "mcp",
            }),
          ),
        ],
      });
      yield* invoke(threadId, { to: "user", card: { kind: "result", title: "Card" } });
      const later = yield* store.getThreadRecords(threadId, ["runs"]);
      expect(later.runs[0]?.turnFinish).toMatchObject({
        recipient: "user",
        reportSummary: "The answer",
      });
      yield* TestClock.adjust(1);
      yield* sink.write({
        events: [
          messageUpdatedEvent(
            "ask-" + threadId,
            makeMessage(threadId, MessageId.make("ask-" + threadId), yield* DateTime.now, {
              runId,
              role: "user",
              createdBy: "agent",
              creationSource: "mcp",
            }),
          ),
        ],
      });
      yield* invoke(threadId, { to: "orchestrator", report: "One more" });
      const both = yield* store.getThreadRecords(threadId, ["runs"]);
      expect(both.runs[0]?.turnFinish?.reportSummary).toBe("The answer\n\nOne more");
    }),
  );
  it.effect("a repeated report goes out once, and another asker still gets the same words", () =>
    Effect.gen(function* () {
      const [first, second] = [ThreadId.make("asker-one"), ThreadId.make("asker-two")];
      yield* seed(first, { idle: true });
      yield* seed(second, { idle: true });
      const { threadId, runId } = yield* seed("steer-report", { sender: first });
      const sink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const ask = Effect.fn("test.ask")(function* (askId: string, sender: ThreadId) {
        yield* TestClock.adjust(1);
        const now = yield* DateTime.now;
        yield* threads.dispatch({
          type: "thread.open-work.record",
          commandId: CommandId.make(askId),
          threadId: sender,
          change: {
            type: "asked",
            target: { threadId, title: "worker" },
            at: DateTime.formatIso(now),
            askId,
            ownTurn: true,
          },
        });
        yield* sink.write({
          events: [
            messageUpdatedEvent(
              askId,
              makeMessage(threadId, MessageId.make(askId), now, {
                runId,
                role: "user",
                createdBy: "agent",
                creationSource: "mcp",
                senderThreadId: sender,
              }),
            ),
          ],
        });
        yield* TestClock.adjust(1);
      });
      const reports = (id: ThreadId) =>
        Effect.map(threads.getThreadRecords(id, ["messages"]), ({ messages }) => messages.length);
      const done = { to: "orchestrator", report: "Done" };
      yield* invoke(threadId, { to: "user", card: { kind: "result", title: "Card" } });
      yield* ask("ask-1", first);
      yield* ask("ask-2", first);
      expect(yield* invoke(threadId, done)).toMatchObject({ delivered: true });
      const repeated = yield* invoke(threadId, { ...done, targetThreadId: first });
      expect(repeated).toMatchObject({ delivered: false, reason: "already_sent" });
      expect(yield* reports(first)).toBe(1);
      yield* ask("ask-3", second);
      expect(yield* invoke(threadId, done)).toMatchObject({ delivered: true });
      expect(yield* reports(second)).toBe(1);
      yield* ask("ask-4", second);
      expect(yield* invoke(threadId, done)).toMatchObject({ delivered: true });
      expect(yield* reports(second)).toBe(2);
      const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
      expect(runs[0]?.turnFinish?.recipient).toBe("user");
    }),
  );
  it.effect(
    "a reader's message the agent just read does not let a quiet finish hide the card",
    () =>
      Effect.gen(function* () {
        const { threadId, runId } = yield* seed("steer-reader");
        const sink = yield* EventSink.EventSinkV2;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const write = Effect.fn("test.write")(function* (id: string, createdBy: "user" | "agent") {
          yield* sink.write({
            events: [
              messageUpdatedEvent(
                id,
                makeMessage(threadId, MessageId.make(id), yield* DateTime.now, {
                  runId,
                  role: "user",
                  createdBy,
                  creationSource: createdBy === "user" ? "web" : "mcp",
                }),
              ),
            ],
          });
        });
        yield* TestClock.adjust("2 minutes");
        yield* write("reader-more", "user");
        yield* TestClock.adjust("30 seconds");
        yield* invoke(threadId, { to: "user", card: { kind: "result", title: "Card" } });
        yield* TestClock.adjust(1);
        yield* write("agent-more", "agent");
        expect(yield* invoke(threadId, { to: "none", reason: "settled" })).toMatchObject({
          message: "Settling would hide your card.",
        });
        expect(yield* invoke(threadId, { to: "none", reason: "no_change" })).toMatchObject({
          message: "A reader message needs an answer.",
        });
        yield* invoke(threadId, { to: "none", reason: "waiting_children" });
        const { runs } = yield* store.getThreadRecords(threadId, ["runs"]);
        expect(runs[0]?.turnFinish?.recipient).toBe("user");
      }),
  );
  it.effect("a finish after an agent's message withdraws the settle before it", () =>
    Effect.gen(function* () {
      const { threadId, runId } = yield* seed("steer-settle", { sender: ThreadId.make("asker") });
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const settles = sql`SELECT 1 FROM orchestration_v2_turn_finish_settles WHERE thread_id=${threadId}`;
      yield* TestClock.adjust("2 minutes");
      yield* invoke(threadId, { to: "none", reason: "settled" });
      expect(yield* settles).toHaveLength(1);
      yield* TestClock.adjust(1);
      yield* sink.write({
        events: [
          messageUpdatedEvent(
            "more-" + threadId,
            makeMessage(threadId, MessageId.make("more-" + threadId), yield* DateTime.now, {
              runId,
              role: "user",
              createdBy: "agent",
              creationSource: "mcp",
            }),
          ),
        ],
      });
      expect(yield* invoke(threadId, { to: "user" })).toMatchObject({ code: "invalid_request" });
      expect(yield* settles).toHaveLength(1);
      const card = { kind: "result", title: "Late result" };
      expect(yield* invoke(threadId, { to: "user", card })).toMatchObject({ recipient: "user" });
      expect(yield* settles).toHaveLength(0);
    }),
  );
  it.effect.each([1, 6])("publishes %i run-bound cards once, even without oui", (count) =>
    Effect.gen(function* () {
      calls.length = 0;
      const { threadId, runId, attemptId } = yield* seed("batch-" + count, { readOnly: true });
      const threads = yield* ThreadManagement.ThreadManagementService;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const cards = Array.from({ length: count }, (_, i) => ({
        title: "Question " + i,
        kind: "ask",
        ask: "Choose " + i,
        options: [{ label: "Continue" }],
      }));
      const card = cards[0]!;
      expect(yield* invoke(threadId, { to: "user", card, settle: true })).toMatchObject({
        code: "invalid_request",
      });
      for (const name of ["gate--hold", "link-approval--peer"])
        expect(yield* invoke(threadId, { to: "user", card: { ...card, name } })).toMatchObject({
          code: "invalid_request",
        });
      expect(yield* invoke(threadId, { to: "user", htmlPath: "/tmp/card.html" })).toMatchObject({
        code: "capability_denied",
      });
      const input = { to: "user", ...(count === 1 ? { card } : { cards }) };
      yield* threads.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make("sleep-" + threadId),
        threadId,
        snoozedUntil: "2099-01-01T00:00:00.000Z",
      });
      const result = yield* invoke(threadId, input);
      expect(result).toMatchObject({ runId, recipient: "user" });
      expect(result).not.toHaveProperty("htmlRender");
      expect((yield* threads.getThreadRecords(threadId, [])).thread.snoozedUntil).toBeNull();
      const sink = yield* EventSink.EventSinkV2;
      const events = yield* sink
        .stream({ threadId, afterSequence: 0, throughSequence: yield* sink.latestSequence() })
        .pipe(
          Stream.map(({ event }) => event.type),
          Stream.runCollect,
        );
      expect(events.filter((type) => type === "run.turn-finished")).toHaveLength(1);
      expect(events.filter((type) => type === "card.upserted")).toHaveLength(count);
      expect(events.filter((type) => type === "turn-item.updated")).toHaveLength(count);
      expect(calls.length).toBeGreaterThan(0);
      expect(
        calls.every((c) => c.args.includes("--no-local-files") && c.args.includes("--stdin")),
      ).toBe(true);
      expect(yield* invoke(threadId, input)).toMatchObject({ code: "invalid_request" });
      const { turnItems, runs } = yield* threads.getThreadRecords(threadId, ["turnItems", "runs"]);
      const rows = yield* store.listOpenUserCardsForThread(threadId);
      expect(rows).toHaveLength(count);
      expect(turnItems).toHaveLength(count);
      expect(rows.map((row) => row.cardId)).toEqual(result.cardIds);
      expect(runs[0]?.turnFinish).toMatchObject({
        source: "finish_turn",
        attemptId,
        cardIds: result.cardIds,
      });
      for (const [index, item] of turnItems.entries()) {
        expect(item).toMatchObject({
          type: "dynamic_tool",
          runId,
          attemptId,
          toolName: "mcp__t3-code__html_render",
          status: "completed",
        });
        if (item.type !== "dynamic_tool") continue;
        expect(rows[index]).toMatchObject({
          runId,
          attemptId,
          kind: "decision",
          revision: 1,
          attachmentId: htmlRenderFromToolItem(item)?.attachmentId,
        });
      }
    }),
  );
  it.effect("a delegated task keeps an automatic report quiet and supplies a wake", () =>
    Effect.gen(function* () {
      const { threadId, runId, now } = yield* seed("awaiting", {
        sender: ThreadId.make("sender"),
        readOnly: true,
      });
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          {
            id: EventId.make("child-active"),
            threadId,
            runId,
            occurredAt: now,
            type: "subagent.updated",
            payload: {
              id: NodeId.make("child-active"),
              threadId,
              runId,
              parentNodeId: NodeId.make("root"),
              origin: "app_owned",
              createdBy: "agent",
              driver: TEST_PROVIDER_DRIVER,
              providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
              providerThreadId: null,
              childThreadId: ThreadId.make("delegated"),
              nativeTaskRef: null,
              prompt: "Child",
              title: null,
              model: null,
              status: "running",
              result: null,
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            },
          },
        ],
      });
      expect(
        yield* invoke(threadId, { to: "user", card: { kind: "result", title: "Half done" } }),
      ).toMatchObject({ code: "invalid_request", message: expect.stringContaining("Subagents") });
      expect(yield* invoke(threadId, { to: "none", reason: "waiting_external" })).toMatchObject({
        recipient: "none",
        runId,
      });
    }),
  );
  it.effect("checks reader and wake guards, then persists the request to settle", () =>
    Effect.gen(function* () {
      const { threadId, runId, run, now } = yield* seed("quiet");
      for (const reason of ["no_change", "waiting_external"])
        expect(yield* invoke(threadId, { to: "none", reason })).toMatchObject({
          code: "invalid_request",
        });
      expect(yield* invoke(threadId, { to: "none", reason: "settled" })).toMatchObject({
        runId,
        recipient: "none",
      });
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql`SELECT run_id FROM orchestration_v2_turn_finish_settles WHERE thread_id=${threadId}`,
      ).toEqual([{ run_id: runId }]);
      const sink = yield* EventSink.EventSinkV2;
      const threads = yield* Orchestrator.OrchestratorV2;
      const afterSequence = yield* threads.getThreadEventSequence(threadId);
      yield* sink.write({
        events: [
          runEvent("finish-quiet", "run.updated", {
            ...run,
            status: "completed",
            completedAt: now,
          }),
        ],
      });
      yield* threads
        .streamStoredEventsFrom({ threadId, afterSequence, eventType: "thread.settled" })
        .pipe(Stream.runHead);
      expect((yield* threads.getThreadRecords(threadId, [])).thread.quietRunId).toBe(runId);
    }),
  );
  it.effect("a worker report never becomes another request or a report back to the worker", () =>
    Effect.gen(function* () {
      const { threadId: sender, run, now } = yield* seed("sender-A");
      const { threadId: worker } = yield* seed("worker-B", { idle: true });
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const sink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const sent = yield* service.sendToThread(
        {
          thread: {
            threadId: sender,
            providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
            providerSessionId: sender,
          },
          environmentId: EnvironmentId.make("env-local"),
          requestNamespace: sender,
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
          client: undefined,
        },
        { threadId: worker, message: "Do the task", clientRequestId: "give-work" },
      );
      const follower = yield* OpenWork.makeFollower;
      yield* follower.hear({ type: "message", threadId: worker, messageId: sent.messageId });
      expect(yield* OpenWork.owes({ threadId: sender }, worker)).toBeDefined();
      const workerRun = (yield* threads.getThreadRecords(worker, ["runs"])).runs[0]!;
      yield* sink.write({
        events: [
          runEvent("done-a", "run.updated", { ...run, status: "completed", completedAt: now }),
          runEvent("work-b", "run.updated", {
            ...workerRun,
            status: "running",
            startedAt: now,
            finishToolExposed: true,
          }),
        ],
      });
      const input = { to: "orchestrator", report: "Done" };
      expect(yield* invoke(worker, input, workerRun.activeAttemptId!, workerRun.id)).toMatchObject({
        delivered: true,
      });
      const received = yield* threads.getThreadRecords(sender, ["messages", "runs"]);
      const report = received.messages.find((message) => message.senderThreadId === worker)!;
      expect(report.senderThreadId).toBe(worker);
      yield* follower.hear({ type: "message", threadId: sender, messageId: report.id });
      expect(yield* OpenWork.owes({ threadId: worker }, sender)).toBeUndefined();
      const reply = received.runs.find((candidate) => candidate.id === report.runId)!;
      yield* sink.write({
        events: [
          runEvent("done-b", "run.updated", {
            ...workerRun,
            status: "completed",
            startedAt: now,
            completedAt: now,
            finishToolExposed: true,
          }),
          runEvent("received-a", "run.updated", {
            ...reply,
            status: "completed",
            startedAt: now,
            completedAt: now,
            finishToolExposed: true,
          }),
        ],
      });
      yield* TestClock.adjust(1501).pipe(Effect.provide(Guard.layer));
      expect((yield* threads.getThreadRecords(sender, ["runs"])).runs).toHaveLength(2);
      expect(
        yield* invoke(
          sender,
          { ...input, targetThreadId: worker },
          reply.activeAttemptId!,
          reply.id,
        ),
      ).toMatchObject({ delivered: false, reason: "no_owed_recipient" });
      yield* TestClock.adjust(1501).pipe(Effect.provide(Guard.layer));
      expect((yield* threads.getThreadRecords(worker, ["runs"])).runs).toHaveLength(1);
    }),
  );
  it.effect("only reports against open work and never asks for a reply to a report", () =>
    Effect.gen(function* () {
      const { threadId: boss } = yield* seed("boss", { idle: true });
      const { threadId, now } = yield* seed("worker", { sender: boss });
      const threads = yield* ThreadManagement.ThreadManagementService;
      yield* threads.dispatch({
        type: "thread.open-work.record",
        commandId: CommandId.make("ask"),
        threadId: boss,
        change: {
          type: "asked",
          target: { threadId, title: "worker" },
          at: DateTime.formatIso(now),
          askId: "work",
          ownTurn: true,
        },
      });
      const input = { to: "orchestrator", report: "Finished" };
      const result = yield* invoke(threadId, input);
      expect(result).toMatchObject({ delivered: true });
      const received = yield* threads.getThreadRecords(boss, ["messages"]);
      expect(received.thread.openWork?.items).toEqual([]);
      expect(received.messages).toHaveLength(1);
      const follower = yield* OpenWork.makeFollower;
      yield* follower.hear({
        type: "message",
        threadId: boss,
        messageId: received.messages[0]!.id,
      });
      expect((yield* threads.getThreadRecords(threadId, [])).thread.openWork?.items ?? []).toEqual(
        [],
      );
      const { threadId: other } = yield* seed("unowed", { sender: threadId });
      expect(yield* invoke(other, input)).toMatchObject({
        delivered: false,
        reason: "no_owed_recipient",
      });
      const { threadId: sent, runId } = yield* seed("sent", { sender: boss });
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          {
            type: "turn-item.updated",
            id: EventId.make("sent"),
            threadId: sent,
            runId,
            occurredAt: now,
            payload: makeDynamicToolItem(sent, TurnItemId.make("sent"), now, {
              runId,
              toolName: "mcp__t3-code__t3_thread_send",
              input: { threadId: boss },
              output: { threadId: boss },
            }),
          },
        ],
      });
      expect(yield* invoke(sent, { ...input, targetThreadId: boss })).toMatchObject({
        delivered: false,
        reason: "already_sent",
      });
      const { threadId: child } = yield* seed("child", { parent: boss });
      const delegated = yield* invoke(child, { ...input, targetThreadId: boss });
      expect(delegated).toMatchObject({ delivered: true });
      expect(
        (yield* threads.getThreadRecords(child, ["runs"])).runs[0]?.turnFinish?.reportSummary,
      ).toBe("Finished");
      expect((yield* threads.getThreadRecords(boss, ["messages"])).messages).toHaveLength(1);
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql`SELECT status FROM orchestration_v2_projection_cards WHERE recipient='orchestrator' AND thread_id IN (${threadId},${other},${sent},${child})`,
      ).toEqual(Array.from({ length: 4 }, () => ({ status: "delivered" })));
    }),
  );
  it.effect("only the latest bound attempt can finish after completion", () =>
    Effect.gen(function* () {
      const { threadId, run, now } = yield* seed("late", { readOnly: true });
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          runEvent("end-late", "run.updated", { ...run, status: "completed", completedAt: now }),
        ],
      });
      const input = { to: "orchestrator", report: "Done" };
      expect(yield* invoke(threadId, input, RunAttemptId.make("stale"))).toMatchObject({
        code: "invalid_request",
      });
      expect(yield* invoke(threadId, input)).toMatchObject({
        delivered: false,
        reason: "no_owed_recipient",
      });
    }),
  );
  it.effect("rejects native background credentials and read-only sends", () =>
    Effect.gen(function* () {
      const { threadId, now } = yield* seed("native", { readOnly: true });
      const { threadId: targetThreadId } = yield* seed("target", { idle: true });
      expect(
        yield* invoke(threadId, { to: "orchestrator", report: "hi", targetThreadId }),
      ).toMatchObject({ code: "capability_denied" });
      expect(yield* invoke(threadId, { to: "none", reason: "settled" })).toMatchObject({
        code: "capability_denied",
      });
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          {
            type: "provider-thread.updated",
            threadId,
            id: EventId.make("native-child"),
            occurredAt: now,
            payload: makeProviderThread(threadId, ProviderThreadId.make("native-child"), now, {
              pendingBackgroundTasks: [{ taskId: "child", kind: "subagent" }],
            }),
          },
        ],
      });
      expect(yield* invoke(threadId, { to: "none", reason: "waiting_children" })).toMatchObject({
        code: "capability_denied",
      });
    }),
  );
});
