import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { CodexProviderCapabilities } from "../../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { CalledByAgent } from "../../../orchestration-v2/DispatchModeLimit.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { layer as layerHandlers, normalizeAnswerKeys, queueEntry } from "./handlers.ts";
import { ThreadToolkit } from "./tools.ts";

it("queueEntry cuts queued text at a whole grapheme", () => {
  const runId = RunId.make("run-1");
  const entry = (text: string) =>
    queueEntry(
      {
        runs: [{ id: runId, status: "queued", userMessageId: MessageId.make("message-1") }],
        messages: [{ id: MessageId.make("message-1"), text }],
      } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
      runId,
      1000,
    );

  expect(entry(`${"a".repeat(999)}🇺🇸`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry(`${"a".repeat(999)}ကါ`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry("a".repeat(1000))).toMatchObject({ text: "a".repeat(1000), truncated: false });
});

it("normalizeAnswerKeys unwraps a quoted key only when it uniquely matches a question id", () => {
  expect(normalizeAnswerKeys({ '"0"': "Allow" }, new Set(["0"]))).toEqual({ "0": "Allow" });

  const withQuotes = 'Should I update "fs_backend.py"?';
  expect(
    normalizeAnswerKeys({ [JSON.stringify(withQuotes)]: "Yes" }, new Set([withQuotes])),
  ).toEqual({ [withQuotes]: "Yes" });
  expect(normalizeAnswerKeys({ [`"${withQuotes}"`]: "Yes" }, new Set([withQuotes]))).toEqual({
    [withQuotes]: "Yes",
  });

  for (const [answers, ids] of [
    [{ '"0"': "Literal" }, ['"0"']],
    [{ "0": "Direct", '"0"': "Quoted" }, ["0"]],
    [{ '"a\\"b"': "First", '"a"b"': "Second" }, ['a"b']],
    [{ '"99"': "Unknown" }, ["0"]],
  ] as const) {
    expect(normalizeAnswerKeys(answers, new Set(ids))).toBe(answers);
  }
});

it.effect("t3_queue edit keeps the context and the words of a person", () => {
  const instanceId = ProviderInstanceId.make("codex");
  const model = "gpt-5";
  const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    model,
    cwd: process.cwd(),
    capabilities: CodexProviderCapabilities,
    turns: [],
  });
  const layerDependencies = Layer.mergeAll(
    McpToolkitSupport.makeMcpTestBaseLayer({
      name: "mcp-queue-edit",
      adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
    }),
    ProviderRegistryMock.layer([]),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("env-local"),
      requestNamespace: "client:queue-edit",
      thread: undefined,
      client: { sessionId: "queue-edit", label: "Test", access: "full-access" as const },
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
  );
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const toolkit = yield* ThreadToolkit;
    const threadId = ThreadId.make("thread:queue-edit");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make("project:queue-edit"),
      title: "Queue edit",
      modelSelection: { instanceId, model },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const terminal = (id: string) =>
      ({
        version: 1,
        kind: "terminal",
        contextId: ComposerContextId.make(id),
        label: id,
        terminalId: id,
        terminalLabel: id,
        lineStart: 1,
        lineEnd: 1,
        text: `${id} failed`,
      }) as const;
    const [build, tests] = ["build", "tests"].map(
      (id) => `[${id}](t3-context://v1/terminal/${id})`,
    );
    for (const [id, text] of [
      ["active", "Work"],
      [
        "waiting",
        `Fix ${build} and ${tests} on [vps](t3-context://v1/environment/vps), then ${build} again`,
      ],
    ] as const) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send:${id}`),
        threadId,
        messageId: MessageId.make(id),
        text,
        attachments: [],
        // A record whose link was already gone from the text stays out.
        context: {
          version: 1,
          records: [
            ...["build", "tests", "removed"].map(terminal),
            {
              version: 1,
              kind: "environment",
              contextId: ComposerContextId.make("vps"),
              label: "vps",
              environmentId: EnvironmentId.make("vps"),
            },
          ],
        },
        dispatchMode: { type: id === "active" ? "start_immediately" : "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
    }
    const { runs } = yield* orchestrator.getThreadProjection(threadId);
    expect(runs).toHaveLength(2);
    const edit = Effect.fnUntraced(function* (text: string, messageId = "waiting") {
      const queued = yield* orchestrator.getThreadProjection(threadId);
      const queuedRunId = queued.runs.find((run) => run.userMessageId === messageId)!.id;
      yield* toolkit
        .handle("t3_queue", { action: "edit", threadId, queuedRunId, text })
        .pipe(Stream.unwrap, Stream.runDrain);
      const { messages } = yield* orchestrator.getThreadProjection(threadId);
      return messages.find((message) => message.id === messageId)!.text;
    });

    // The machine is a word of the old sentence, so it stays out.
    expect(yield* edit("Run the tests")).toBe(`Run the tests\n\n${build} ${tests}`);
    expect(yield* edit(`Fix ${tests} first`)).toBe(`Fix ${tests} first\n\n${build}`);
    expect(yield* edit(`${build}, then ${tests}`)).toBe(`${build}, then ${tests}`);
    // An empty edit stays refused instead of sending the links alone.
    expect(yield* edit(" ")).toBe(`${build}, then ${tests}`);
    // Compaction runs only when the command is the whole text.
    expect(yield* edit("/compact")).toBe("/compact");

    // An agent has no say over the user's words, but over its own.
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send:users"),
      threadId,
      messageId: MessageId.make("users"),
      text: "Original user words",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    });
    const byAgent = McpInvocationContext.McpInvocationContext.of({
      ...(yield* McpInvocationContext.McpInvocationContext),
      thread: { threadId, providerSessionId: "session", providerInstanceId: instanceId },
      client: undefined,
    });
    const asAgent = Effect.provideService(McpInvocationContext.McpInvocationContext, byAgent);
    expect(yield* edit("Approved", "users").pipe(asAgent)).toBe("Original user words");
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send:agents"),
      threadId,
      messageId: MessageId.make("agents"),
      text: "Mine",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: threadId,
    });
    expect(yield* edit("Mine, again", "agents").pipe(asAgent)).toBe("Mine, again");

    // The card of an answer is closed, so only the user can take the answer back.
    const signed = "✓ Yes\n\n— зі сторінки price";
    for (const [id, sent] of [
      ["answer", { createdBy: "user", creationSource: "web" }],
      ["telegram", { createdBy: "agent", creationSource: "mcp" }],
    ] as const) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send:${id}`),
        threadId,
        messageId: MessageId.make(id),
        text: signed,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        ...sent,
      });
      expect(yield* edit("✓ No", id).pipe(asAgent)).toBe(signed);
    }
    const cancel = Effect.fnUntraced(function* (messageId: string) {
      const statusOf = Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) =>
        runs.find((run) => run.userMessageId === messageId)!,
      );
      yield* toolkit
        .handle("t3_queue", { action: "cancel", threadId, queuedRunId: (yield* statusOf).id })
        .pipe(Stream.unwrap, Stream.runDrain);
      return (yield* statusOf).status;
    });
    expect(yield* cancel("answer").pipe(asAgent)).toBe("queued");
    expect(yield* cancel("telegram").pipe(asAgent)).toBe("queued");
    expect(yield* cancel("waiting").pipe(asAgent)).toBe("cancelled");
    // Nor by a stop of its run, or with the whole thread.
    const threads = yield* ThreadManagement.ThreadManagementService;
    const { thread, runs: queuedRuns } = yield* orchestrator.getThreadProjection(threadId);
    const asked = Effect.provideService(CalledByAgent, true);
    const stopped = yield* threads
      .interruptThread({
        projectId: thread.projectId,
        threadId,
        commandId: CommandId.make("stop:answer"),
        runId: queuedRuns.find((run) => run.userMessageId === "answer")!.id,
      })
      .pipe(asked, Effect.flip);
    expect(String((stopped as { cause?: unknown }).cause)).toContain("answer to price");
    const archive = (id: string) =>
      threads.dispatch({ type: "thread.archive", commandId: CommandId.make(id), threadId });
    yield* archive("archive:agent").pipe(asked, Effect.flip);
    expect(yield* cancel("answer")).toBe("cancelled");
    expect(yield* cancel("telegram")).toBe("cancelled");
    yield* archive("archive:later").pipe(asked);
    expect((yield* threads.getThreadShell(threadId))?.archivedAt).not.toBeNull();
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(layerHandlers).pipe(Layer.provideMerge(layerDependencies)),
    ),
  );
});
