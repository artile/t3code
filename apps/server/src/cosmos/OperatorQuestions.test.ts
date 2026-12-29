import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as OperatorQuestions from "./OperatorQuestions.ts";
import * as QuestionCards from "./QuestionCards.ts";
import { readQuestionSettings, saveQuestionSettings } from "./questionSettings.ts";

const instanceId = ProviderInstanceId.make("codex");
const model = "gpt-5";
const threadId = ThreadId.make("thread:questions");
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
const layerTest = QuestionCards.layer.pipe(
  Layer.provideMerge(
    HtmlRender.layer.pipe(
      Layer.provide(ThreadViewers.layer),
      Layer.provide(McpProviderSessions.layer),
      Layer.provide(
        Layer.succeed(PreviewBrowser.PreviewBrowser, {
          installed: Effect.succeedNone,
          executable: Effect.fail(noBrowser),
        }),
      ),
    ),
  ),
  Layer.provideMerge(
    McpToolkitSupport.makeMcpTestBaseLayer({
      name: "operator-questions",
      adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

interface Sent {
  readonly url: string;
  readonly token: string | undefined;
  readonly body: {
    readonly environmentId: string;
    readonly sentAt: string;
    readonly readerActiveAt: string | null;
    readonly questions: ReadonlyArray<Record<string, unknown>>;
    readonly answered: ReadonlyArray<{ readonly id: string; readonly answeredAt: string }>;
  };
}

/** A thread, and a sender whose Aplink answers with `status`. */
const setup = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const cards = yield* QuestionCards.QuestionCards;
  const sent: Array<Sent> = [];
  const aplink = { status: 200 };
  const sender = yield* OperatorQuestions.makeSender.pipe(
    Effect.provideService(
      ServerEnvironment.ServerEnvironmentIdentity,
      ServerEnvironment.ServerEnvironmentIdentity.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("env-local")),
      }),
    ),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          const body = request.body as unknown as { readonly body: Uint8Array };
          sent.push({
            url: `${request.method} ${request.url}`,
            token: request.headers.authorization,
            body: JSON.parse(new TextDecoder().decode(body.body)) as Sent["body"],
          });
          return HttpClientResponse.fromWeb(request, new Response("{}", { status: aplink.status }));
        }),
      ),
    ),
  );
  yield* threads.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make("project:questions"),
    title: "Questions",
    modelSelection: { instanceId, model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  /** Hears the events of a command as the server's stream would tell them. */
  const dispatch = (command: Parameters<typeof threads.dispatch>[0]) =>
    threads
      .dispatch(command)
      .pipe(
        Effect.tap(({ storedEvents }) =>
          Effect.sync(() => storedEvents.forEach(({ event }) => sender.hear(event))),
        ),
      );
  const say = (id: string, text: string, from: "reader" | "agent" = "reader") =>
    dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(id),
      threadId,
      messageId: MessageId.make(id),
      text,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: from === "reader" ? "user" : "agent",
      creationSource: from === "reader" ? "web" : "mcp",
    });
  const ask = (name: string, blocker = false) =>
    cards
      .show(threadId, {
        name,
        title: name,
        question: `${name}?`,
        context: "Why",
        options: [{ label: "Yes" }],
        urgent: false,
        blocker,
      })
      .pipe(
        Effect.tap(() =>
          threads.getThreadProjection(threadId).pipe(
            Effect.tap(({ turnItems }) =>
              Effect.sync(() =>
                sender.hear({
                  type: "turn-item.updated",
                  threadId,
                  payload: turnItems.at(-1),
                } as unknown as Parameters<typeof sender.hear>[0]),
              ),
            ),
          ),
        ),
        Effect.map((card) => (card.shown ? card.attachmentId : "")),
      );
  return { sender, sent, aplink, threads, say, ask, dispatch };
});

const turnOn = saveQuestionSettings({ url: "https://aplink.test/", token: "secret-token" });
const idsOf = (sent: Sent | undefined) => sent?.body.questions.map(({ name }) => name);

it.effect("sends nothing without its own settings, also in a copied home", () =>
  Effect.gen(function* () {
    const { sender, sent, ask } = yield* setup;
    yield* ask("price");
    yield* sender.look();
    yield* TestClock.adjust("20 minutes");
    yield* sender.look();
    expect(sent).toEqual([]);

    yield* turnOn;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const copy = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-copied-home-" });
    const [file] = (yield* fileSystem.readDirectory(config.secretsDir)).filter((name) =>
      name.includes("aplink"),
    );
    yield* fileSystem.copyFile(path.join(config.secretsDir, file!), path.join(copy, file!));
    // The original name, but a file that says it belongs to another directory.
    const copied = (yield* fileSystem.readFileString(path.join(copy, file!))).replace(
      yield* fileSystem.realPath(config.secretsDir),
      "/home/other/.t3/userdata/secrets",
    );
    yield* fileSystem.writeFileString(path.join(config.secretsDir, file!), copied);
    expect(yield* readQuestionSettings).toBeNull();
    yield* sender.look();
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("sends the list, then only news, activity once a minute, and all after 10 minutes", () =>
  Effect.gen(function* () {
    const { sender, sent, say, ask } = yield* setup;
    yield* turnOn;
    const id = yield* ask("price");
    yield* sender.look();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: "PUT https://aplink.test/operator/questions",
      token: "Bearer secret-token",
      body: {
        environmentId: "env-local",
        sentAt: "1970-01-01T00:00:00.000Z",
        readerActiveAt: null,
        questions: [
          {
            id,
            threadId,
            threadTitle: "Questions",
            name: "price",
            urgent: false,
            question: "price?",
            context: "price\n\nWhy",
            contextCut: false,
            options: [{ label: "Yes" }],
            answer: "one",
          },
        ],
        answered: [],
      },
    });
    yield* sender.look();
    expect(sent).toHaveLength(1);

    // An agent is not the reader; the reader's words count, but only after a minute.
    yield* TestClock.adjust("20 seconds");
    yield* say("from-agent", "News", "agent");
    yield* sender.look();
    yield* say("from-reader", "Something else");
    yield* sender.look();
    expect(sent).toHaveLength(1);
    yield* TestClock.adjust("40 seconds");
    yield* sender.look();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body.readerActiveAt).toBe("1970-01-01T00:00:20.000Z");

    // Looks go on while the machine is awake.
    for (let minute = 0; minute < 9; minute += 1) {
      yield* TestClock.adjust("1 minute");
      yield* sender.look();
    }
    expect(sent).toHaveLength(2);
    yield* TestClock.adjust("1 minute");
    yield* sender.look();
    expect(sent).toHaveLength(3);
    // It slept.
    yield* TestClock.adjust("5 minutes");
    yield* sender.look();
    expect(sent).toHaveLength(4);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("puts blockers before earlier decisions even without the hub", () =>
  Effect.gen(function* () {
    const { sender, sent, ask } = yield* setup;
    yield* turnOn;
    yield* ask("decision");
    yield* TestClock.adjust("1 second");
    yield* ask("blocker", true);
    yield* sender.look();
    expect(idsOf(sent.at(-1))).toEqual(["blocker", "decision"]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("tells an answered card from one that was replaced", () =>
  Effect.gen(function* () {
    const { sender, sent, say, ask } = yield* setup;
    yield* turnOn;
    const answered = yield* ask("price");
    yield* TestClock.adjust("1 second");
    yield* ask("date");
    yield* TestClock.adjust("1 second");
    const replacing = yield* ask("date");
    yield* TestClock.adjust("1 second");
    yield* ask("place");
    yield* sender.look();
    expect(idsOf(sent.at(-1))).toEqual(["price", "date", "place"]);
    expect(sent.at(-1)?.body.questions[1]?.id).toBe(replacing);

    yield* TestClock.adjust("1 second");
    yield* say("answer", "✓ Yes\n\n— зі сторінки price");
    yield* say(
      "telegram",
      "[@TaoCosmosBot · верифіковане рішення Тао]\n✓ Yes\n\n— зі сторінки place",
      "agent",
    );
    yield* sender.look();
    expect(idsOf(sent.at(-1))).toEqual(["date"]);
    expect(sent.at(-1)?.body.answered).toEqual([
      { id: answered, answeredAt: "1970-01-01T00:00:04.000Z" },
    ]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("reads every thread again for each full send, also when the clock went back", () =>
  Effect.gen(function* () {
    const { sender, sent, threads, ask } = yield* setup;
    yield* turnOn;
    yield* TestClock.adjust("1 hour");
    yield* ask("price");
    const date = yield* ask("date");
    yield* sender.look();
    /** Closes a card, and nobody tells the sender. */
    const closeUnheard = (card: string) =>
      threads.dispatch({
        type: "thread.visit",
        commandId: CommandId.make(`close:${card}`),
        threadId,
        visitedAt: "1970-01-01T00:00:00.000Z",
        closeCards: [card],
      });
    yield* closeUnheard(date);
    yield* TestClock.adjust("1 minute");
    yield* sender.look();
    expect(sent).toHaveLength(1);
    for (let minute = 0; minute < 9; minute += 1) {
      yield* TestClock.adjust("1 minute");
      yield* sender.look();
    }
    expect(sent).toHaveLength(2);
    expect(idsOf(sent.at(-1))).toEqual(["price"]);

    yield* TestClock.setTime(Date.parse("1970-01-01T00:30:00.000Z"));
    yield* sender.look();
    expect(sent).toHaveLength(3);
    yield* sender.look();
    expect(sent).toHaveLength(3);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("listens again after the events stop, and then reads what it missed", () =>
  Effect.gen(function* () {
    const log: Array<string> = [];
    const ends = [Effect.fail("gone"), Effect.die("defect"), Effect.never];
    const listen = Effect.suspend(() => {
      log.push("listen");
      return ends.shift()!;
    });
    const lost = Effect.sync(() => log.push("read all"));
    yield* Effect.forkChild(OperatorQuestions.keepListening(listen, lost));
    yield* TestClock.adjust("30 seconds");
    expect(log).toEqual(["listen", "listen", "read all", "listen", "read all"]);
  }),
);

it.effect("a closed card leaves the list and is no answer", () =>
  Effect.gen(function* () {
    const { sender, sent, ask, dispatch } = yield* setup;
    yield* turnOn;
    const visit = (id: string, closeCards?: ReadonlyArray<string>) =>
      dispatch({
        type: "thread.visit",
        commandId: CommandId.make(id),
        threadId,
        visitedAt: "1970-01-01T00:01:00.000Z",
        ...(closeCards === undefined ? {} : { closeCards }),
      });
    const price = yield* ask("price");
    yield* TestClock.adjust("1 second");
    const date = yield* ask("date");
    yield* sender.look();
    expect(idsOf(sent.at(-1))).toEqual(["price", "date"]);

    // Only a visit that closes a card is news.
    const [plain] = (yield* visit("seen")).storedEvents;
    expect(sender.hear(plain!.event)).toBe(false);
    const [closing] = (yield* visit("close", [price])).storedEvents;
    expect(sender.hear(closing!.event)).toBe(true);
    yield* sender.look();
    expect(idsOf(sent.at(-1))).toEqual(["date"]);
    yield* visit("close-last", [date]);
    yield* sender.look();
    expect(idsOf(sent.at(-1))).toEqual([]);
    expect(sent.at(-1)?.body.answered).toEqual([]);
    // The thread is not in the list now, as it is not while its first card is being read.
    expect(sender.hear(closing!.event)).toBe(true);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("takes no signature from the answer to an agent's question", () =>
  Effect.gen(function* () {
    const { sender, sent, say, ask } = yield* setup;
    yield* turnOn;
    yield* ask("price");
    yield* TestClock.adjust("1 second");
    // The agent wrote the words, and the reader clicked.
    yield* say("async-answer:request", "Send?\n✓ Yes\n\n— зі сторінки price");
    yield* sender.look();
    expect(idsOf(sent.at(-1))).toEqual(["price"]);
    expect(sent.at(-1)?.body.answered.map(({ id }) => id)).toEqual(["req:request"]);
    expect(sent.at(-1)?.body.readerActiveAt).toBe("1970-01-01T00:00:01.000Z");
    // The agent answered itself.
    yield* TestClock.adjust("1 minute");
    yield* say("async-answer:other", "Send?\n✓ Yes\n\n— зі сторінки price", "agent");
    yield* sender.look();
    expect(idsOf(sent.at(-1))).toEqual(["price"]);
    expect(sent.at(-1)?.body.readerActiveAt).toBe("1970-01-01T00:00:01.000Z");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("tries again with a growing wait and the newest list, but not a refused one", () =>
  Effect.gen(function* () {
    const { sender, sent, aplink, ask } = yield* setup;
    yield* turnOn;
    aplink.status = 503;
    yield* ask("price");
    const waits: Array<number> = [];
    for (let attempt = 0; attempt < 7; attempt += 1) waits.push(yield* sender.look());
    expect(waits).toEqual([2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);
    expect(sender.isFailing()).toBe(true);
    aplink.status = 200;
    yield* TestClock.adjust("1 second");
    yield* ask("date");
    yield* sender.look();
    expect(idsOf(sent.at(-1))).toEqual(["price", "date"]);
    expect(sender.isFailing()).toBe(false);

    aplink.status = 400;
    yield* ask("place");
    const before = sent.length;
    yield* sender.look();
    yield* sender.look();
    expect(sent).toHaveLength(before + 1);
  }).pipe(Effect.provide(layerTest)),
);
