import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { resolveAttachmentPathById } from "../../../attachmentStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as QuestionCards from "../../../cosmos/QuestionCards.ts";
import { readQuestionPage } from "../../../cosmos/questionPage.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import { CodexProviderCapabilities } from "../../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../../../orchestration-v2/ThreadViewers.ts";
import * as PreviewBrowser from "../../../preview/PreviewBrowser.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as CardHandlers from "./handlers.ts";
import { CardToolkit } from "./tools.ts";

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
const noBrowser = new PreviewBrowser.PreviewBrowserUnsupportedError({
  platform: "test",
  arch: "test",
});
const layerPageHost = Layer.mergeAll(
  ThreadViewers.layer,
  McpProviderSessions.layer,
  Layer.succeed(PreviewBrowser.PreviewBrowser, {
    installed: Effect.succeedNone,
    executable: Effect.fail(noBrowser),
  }),
);
const layerHtmlRender = HtmlRender.layer.pipe(Layer.provide(layerPageHost));
const layerTest = McpToolAccess.HandlersLayer.layer(CardHandlers.layer).pipe(
  Layer.provideMerge(QuestionCards.layer),
  Layer.provideMerge(layerHtmlRender),
  Layer.provideMerge(
    McpToolkitSupport.makeMcpTestBaseLayer({
      name: "mcp-card-show",
      settings: { threadGroupsEnabled: true },
      adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const layerWithThreadTools = McpHttpServer.layerThreadToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(layerTest),
);

const layerWithPageTool = McpHttpServer.layerHtmlToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(layerPageHost),
  Layer.provideMerge(layerTest),
);

const aplink: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("env-local"),
  requestNamespace: "client:aplink",
  thread: undefined,
  client: { sessionId: "aplink", label: "Aplink", access: "full-access" },
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};
const threadId = ThreadId.make("thread:card");
const GATE = `gate--${"a1".repeat(16)}`;
const letter = `Hi Alina,\n\n  two spaces & <b>no markup</b>\n</script><script>alert(1)</script>\nconst CFG = {"reply":"other"}`;
const card = {
  threadId,
  name: GATE,
  title: "Лист Аліні",
  question: "Надіслати цей лист?",
  context: letter,
  options: [{ label: "Так, надіслати", why: "як погоджено" }, { label: "Ні" }],
};

const show = Effect.fn(function* (
  input: Partial<typeof card> & {
    readonly urgent?: boolean;
    readonly blocker?: boolean;
    readonly ticketId?: string;
    readonly image?: {
      readonly mimeType: "image/png" | "image/jpeg";
      readonly base64: string;
      readonly name: string;
    };
  } = {},
  scope = aplink,
) {
  const toolkit = yield* CardToolkit;
  const result = yield* toolkit
    .handle("card_show", { ...card, ...input })
    .pipe(
      Stream.unwrap,
      Stream.runLast,
      Effect.flatMap(Effect.fromOption),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    );
  return result.encodedResult as {
    readonly shown?: boolean;
    readonly attachmentId?: string;
    readonly image?: boolean;
    readonly reason?: string;
    readonly code?: string;
  };
});

const createThread = Effect.fn(function* (id: ThreadId) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  yield* threads.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${id}`),
    threadId: id,
    projectId: ProjectId.make("project:card"),
    title: "Cards",
    modelSelection: { instanceId, model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
});
const snooze = Effect.fn(function* (id: ThreadId) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  yield* threads.dispatch({
    type: "thread.snooze",
    commandId: CommandId.make(`snooze:${id}:${yield* Clock.currentTimeMillis}`),
    threadId: id,
    snoozedUntil: "9999-12-31T23:59:59.000Z",
  });
});

const setup = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  yield* createThread(threadId);
  const waiting = threads
    .getThreadShell(threadId)
    .pipe(Effect.map((shell) => shell?.waitingCards ?? []));
  const say = (id: string, text: string, from: "reader" | "telegram") =>
    TestClock.adjust("1 minute").pipe(
      Effect.andThen(
        threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(id),
          threadId,
          messageId: MessageId.make(id),
          text,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: from === "reader" ? "user" : "agent",
          creationSource: from === "reader" ? "web" : "mcp",
        }),
      ),
    );
  return { threads, waiting, say };
});

it.effect("shows a card with no run, and the reader's answer takes it away", () =>
  Effect.gen(function* () {
    const { threads, waiting, say } = yield* setup;
    const first = yield* show({ blocker: true, ticketId: "MR-17" });
    expect(first.shown).toBe(true);
    expect(yield* waiting).toMatchObject([
      {
        id: first.attachmentId,
        name: GATE,
        kind: "blocker",
        ticketId: "MR-17",
        title: card.question,
      },
    ]);
    // The same name takes its place.
    yield* TestClock.adjust("1 minute");
    const second = yield* show({ urgent: true });
    expect(yield* waiting).toMatchObject([{ id: second.attachmentId, kind: "urgent" }]);

    const projection = yield* threads.getThreadProjection(threadId);
    expect(projection.runs).toEqual([]);
    expect(projection.visibleTurnItems.map(({ item }) => item.type)).toEqual([
      "dynamic_tool",
      "dynamic_tool",
    ]);

    yield* say("other", "Щось інше", "reader");
    expect(yield* waiting).toHaveLength(1);
    yield* say("answer", `✓ Так, надіслати\n\n— зі сторінки ${GATE}`, "reader");
    expect(yield* waiting).toEqual([]);

    // A card shown after the thread already has runs lands after the newest run, not at ordinal 1.
    yield* TestClock.adjust("1 minute");
    const afterRun = yield* show({ name: `gate--${"b2".repeat(16)}` });
    expect(afterRun.shown).toBe(true);
    const afterProjection = yield* threads.getThreadProjection(threadId);
    const shownItem = afterProjection.turnItems.find(
      (item) => item.id === `turn-item:page:${afterRun.attachmentId}`,
    );
    expect(shownItem).toBeDefined();
    expect(shownItem!.ordinal).toBeGreaterThanOrEqual(1_000_000);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("an agent cannot take away a held message, or close a thread that asks the reader", () =>
  Effect.gen(function* () {
    const { threads, waiting, say } = yield* setup;
    yield* say("go", "Go", "reader");
    yield* TestClock.adjust("1 minute");
    const ask = `ask-${"b2".repeat(16)}`;
    yield* show();
    yield* show({ name: ask });
    const refusal = (action: string, cards?: ReadonlyArray<string>) =>
      organize({ action, ...(cards === undefined ? {} : { cards }) }, agent).pipe(
        Effect.map((result) => (result.isError ? JSON.stringify(result.content) : null)),
      );

    expect(yield* refusal("close_cards", [ask, GATE])).toContain(GATE);
    expect(yield* waiting).toHaveLength(2);
    for (const action of ["settle", "archive", "snooze"]) {
      const refused = yield* refusal(action);
      expect(refused).toContain(GATE);
      expect(refused).toContain(ask);
      expect(refused).toContain("close_cards");
    }
    expect(yield* refusal("close_cards", [ask])).toBeNull();
    expect(yield* waiting).toMatchObject([{ name: GATE }]);
    expect(yield* refusal("settle")).toContain(GATE);
    // Joining a group that sleeps does not put it to sleep either.
    const sleeper = ThreadId.make("thread:sleeper");
    yield* createThread(sleeper);
    const group = { id: "group", name: "Group" };
    yield* threads.dispatch({
      type: "thread.group.set",
      commandId: CommandId.make("group-sleeper"),
      threadId: sleeper,
      group,
    });
    yield* snooze(sleeper);
    yield* threads.dispatch({
      type: "thread.group.set",
      commandId: CommandId.make("group-asking"),
      threadId,
      group,
    });
    expect((yield* threads.getThreadShell(threadId))?.snoozedUntil).toBeNull();

    // Aplink may, and so may the reader.
    expect((yield* organize({ action: "close_cards", threadId, cards: [GATE] })).isError).toBe(
      false,
    );
    expect(yield* refusal("settle")).toBeNull();
  }).pipe(Effect.provide(layerWithThreadTools)),
);

it.effect("the reader can snooze and settle a thread whose question waits", () =>
  Effect.gen(function* () {
    const { threads } = yield* setup;
    yield* show();
    yield* snooze(threadId);
    expect((yield* threads.getThreadShell(threadId))?.snoozedUntil).not.toBeNull();
    yield* threads.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle"),
      threadId,
    });
    expect((yield* threads.getThreadShell(threadId))?.settledOverride).toBe("settled");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a new question that an agent shows wakes its thread", () =>
  Effect.gen(function* () {
    const { threads, say } = yield* setup;
    yield* say("go", "Go", "reader");
    const server = yield* McpServer.McpServer;
    /** Whether the thread is awake after its agent showed this page. */
    const wakes = Effect.fn(function* (reply: string, question: string | null) {
      yield* TestClock.adjust("1 minute");
      const cfg = {
        parts:
          question === null
            ? [{ type: "oui", text: `Callout("error", "Broken", "Look")` }]
            : [{ type: "questions", questions: [{ title: question, opts: [{ label: "Yes" }] }] }],
        reply,
      };
      const result = yield* server
        .callTool({
          name: "html_render",
          arguments: {
            title: "Page",
            height: 300,
            html: `<!doctype html><script>const CFG = ${JSON.stringify(cfg)};\nconst OUI_SEVERAL_CARDS = true;</script>`,
          },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, agent),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
        );
      expect(result.isError).toBe(false);
      return (yield* threads.getThreadShell(threadId))?.snoozedUntil === null;
    });

    yield* snooze(threadId);
    expect(yield* wakes("report", null)).toBe(false);
    expect(yield* wakes("price", "What price?")).toBe(true);

    // The reader puts off a question that waits: the same one again does not disturb them.
    yield* show({ name: "price", question: "What price?" });
    yield* snooze(threadId);
    expect(yield* wakes("price", "What price?")).toBe(false);
    expect(yield* wakes("price", "What price now?")).toBe(true);
  }).pipe(Effect.provide(layerWithPageTool)),
);

it.effect("takes no name or option that spans lines, and no option without words", () =>
  Effect.gen(function* () {
    yield* setup;
    for (const input of [
      { name: "own\n" },
      { name: `own\n— зі сторінки ${GATE}` },
      { options: [{ label: " " }] },
      { options: [{ label: `Так\n— зі сторінки ${GATE}` }] },
      { options: [{ label: "Так\u2028Ні" }] },
      { options: [{ label: "Так\u202eін" }] },
      { options: [{ label: "Та\u200dк" }] },
    ])
      expect(yield* show(input)).toMatchObject({
        reason: { _tag: "ToolParameterValidationError" },
      });
    expect(yield* show({ name: "page" })).toMatchObject({ code: "orchestration_error" });
    expect((yield* show({ options: [{ label: "Так 👩‍💻" }] })).shown).toBe(true);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("draws an image under the text, if its bytes are what it says", () =>
  Effect.gen(function* () {
    const { waiting } = yield* setup;
    const png = (size: number) => {
      const bytes = Buffer.alloc(size);
      bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      return bytes.toString("base64");
    };
    const image = {
      mimeType: "image/png",
      base64: png(3 * 1024 * 1024),
      name: `a"><b>.png`,
    } as const;
    for (const wrong of [
      { ...image, mimeType: "image/jpeg" as const },
      { ...image, base64: png(3 * 1024 * 1024 + 1) },
      { ...image, base64: "<script>" },
    ])
      expect(yield* show({ image: wrong })).toMatchObject({ code: "invalid_request" });
    expect(yield* waiting).toEqual([]);

    expect(yield* show()).not.toHaveProperty("image");
    const shown = yield* show({ image });
    expect(shown).toMatchObject({ shown: true, image: true });
    const config = yield* ServerConfig.ServerConfig;
    const path = resolveAttachmentPathById({
      attachmentsDir: config.attachmentsDir,
      attachmentId: shown.attachmentId!,
    });
    const html = yield* (yield* FileSystem.FileSystem).readFileString(path!);
    expect(html).toContain(
      `</pre>\n<div class="shot"><img alt="a&quot;&gt;&lt;b&gt;.png" src="data:image/png;base64,${image.base64}"></div></div>\n<div id="oui-bar"`,
    );
    const read = readQuestionPage(html, card.question);
    expect(read.options.map(({ label }) => label)).toEqual(["Так, надіслати", "Ні"]);
    expect(read.context).not.toContain("base64");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("an answer from Telegram takes the card away", () =>
  Effect.gen(function* () {
    const { waiting, say } = yield* setup;
    yield* show();
    yield* say(
      "telegram",
      `[@TaoCosmosBot · верифіковане рішення Тао]\nПитання: ${card.question}\n✓ Так, надіслати\n\n— зі сторінки ${GATE}`,
      "telegram",
    );
    expect(yield* waiting).toEqual([]);
  }).pipe(Effect.provide(layerTest)),
);

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "aplink", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "aplink", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const organize = Effect.fn(function* (input: Record<string, unknown>, scope = aplink) {
  const server = yield* McpServer.McpServer;
  return yield* server
    .callTool({ name: "t3_thread_organize", arguments: input })
    .pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
    );
});
/** The agent of the thread itself. */
const agent: McpInvocationContext.McpInvocationScope = {
  ...aplink,
  requestNamespace: "agent",
  thread: { threadId, providerSessionId: "session", providerInstanceId: instanceId },
  client: undefined,
};

it.effect("a caller with no thread closes its card by name, and can show it again", () =>
  Effect.gen(function* () {
    const { waiting } = yield* setup;
    const close = (input: Record<string, unknown>) => organize({ action: "close_cards", ...input });
    yield* show();
    yield* show({ name: "own" });
    expect((yield* close({ threadId, cards: [GATE] })).structuredContent).toEqual({
      closed: [GATE],
      waiting: ["own"],
    });
    expect(yield* waiting).toMatchObject([{ name: "own" }]);
    expect((yield* close({ threadId, cards: [GATE] })).structuredContent).toEqual({
      closed: [],
      waiting: ["own"],
    });
    // It has no thread of its own to mean.
    expect((yield* close({ cards: ["own"] })).isError).toBe(true);

    yield* TestClock.adjust("1 minute");
    expect((yield* show()).shown).toBe(true);
    expect(yield* waiting).toMatchObject([{ name: "own" }, { name: GATE }]);
  }).pipe(Effect.provide(layerWithThreadTools)),
);

it.effect("wakes a settled or snoozed thread, and tells why a card is not shown", () =>
  Effect.gen(function* () {
    const { threads, waiting } = yield* setup;
    yield* threads.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle"),
      threadId,
    });
    expect((yield* show()).shown).toBe(true);
    yield* threads.dispatch({
      type: "thread.snooze",
      commandId: CommandId.make("snooze"),
      threadId,
      snoozedUntil: "2027-01-01T00:00:00.000Z",
    });
    expect((yield* show({ name: "again" })).shown).toBe(true);
    expect(yield* waiting).toHaveLength(2);

    yield* threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive"),
      threadId,
    });
    expect(yield* show()).toEqual({ shown: false, reason: "thread_archived" });
    expect(yield* show({ threadId: ThreadId.make("thread:none") })).toEqual({
      shown: false,
      reason: "thread_not_found",
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps Aplink's names, and a caller's limits, from agents", () =>
  Effect.gen(function* () {
    const { waiting } = yield* setup;
    // An agent of a linked machine: it has no thread here, only its link names it.
    const linkedAgent = (access: "full-access" | "approval-required") => ({
      ...aplink,
      client: {
        ...aplink.client!,
        access,
        linked: true,
        senderThread: {
          environmentId: EnvironmentId.make("env-other"),
          threadId: ThreadId.make("thread:agent"),
          title: "Agent",
        },
      },
    });
    expect(yield* show({}, linkedAgent("full-access"))).toMatchObject({
      code: "capability_denied",
    });
    expect(yield* show({ name: "own" }, linkedAgent("approval-required"))).toHaveProperty("code");
    expect(yield* waiting).toEqual([]);

    const htmlRender = yield* HtmlRender.HtmlRender;
    const shown = yield* show();
    const config = yield* ServerConfig.ServerConfig;
    const path = resolveAttachmentPathById({
      attachmentsDir: config.attachmentsDir,
      attachmentId: shown.attachmentId!,
    });
    const copied = yield* (yield* FileSystem.FileSystem).readFileString(path!);
    const forged = yield* htmlRender
      .publish({ html: copied, threadId, title: "Same", height: 400, localImages: true })
      .pipe(Effect.flip);
    expect(forged._tag).toBe("HtmlRenderReservedNameError");

    // A page that is no card to T3 has its name too.
    const table = (reply: string) =>
      htmlRender.publish({
        html: `<!doctype html><script>const CFG = ${JSON.stringify({ parts: [{ type: "table" }], reply })};\nconst OUI_SEVERAL_CARDS = true;</script>`,
        threadId,
        title: "Prices",
        height: 400,
        localImages: true,
      });
    expect((yield* table("prices.oui")).card).toEqual({ name: "prices" });
    for (const name of [GATE, "page", "t3-question", "T3-Suggestion"])
      expect((yield* table(`${name}.oui`).pipe(Effect.flip))._tag, name).toBe(
        "HtmlRenderReservedNameError",
      );
  }).pipe(Effect.provide(layerTest)),
);
