import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as ConfigProvider from "effect/ConfigProvider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as CosmohubCardSync from "../cosmos/CosmohubCardSync.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerConfig from "../config.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layerTest = ProjectionStore.layer.pipe(
  Layer.provide(
    CosmohubCardSync.layer.pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
        }),
      ),
      Layer.provide(
        Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({
            COSMOHUB_CONFIG: "/missing/config.toml",
            T3CODE_PROJECTS_TOML: "/missing/projects.toml",
            T3CODE_COSMOS_CONSOLE: "/missing/console.toml",
          }),
        ),
      ),
    ),
  ),
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-waiting-card-" })),
  Layer.provideMerge(NodeServices.layer),
);

const PAGE = `<script>const CFG = ${JSON.stringify({
  parts: [{ type: "oui", text: 'CardHeader("Plan")\nCallout("success", "Ready", "Pick one")' }],
})}</script>`;

const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-12-28T10:${String(minute).padStart(2, "0")}:00.000Z`);

/** A thread whose first run showed a page, then one more run that `secondAuthor` started. */
const seed = Effect.fn(function* (
  name: string,
  secondAuthor: "agent" | "user",
  settled: boolean = false,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threadId = ThreadId.make(name);
  const attachmentId = `${name}-00000000-0000-4000-8000-000000000001-html`;
  yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
  yield* fs.writeFileString(path.join(config.attachmentsDir, `${attachmentId}.html`), PAGE);
  yield* store.apply(
    threadCreatedEvent(
      `${name}:created`,
      makeThread(threadId, at(0), settled ? { settledOverride: "settled", settledAt: at(9) } : {}),
    ),
  );
  for (const [ordinal, createdBy] of [
    [1, "user"],
    [2, secondAuthor],
  ] as const) {
    const runId = RunId.make(`${name}:run:${ordinal}`);
    const messageId = MessageId.make(`${name}:message:${ordinal}`);
    const now = at(ordinal * 2);
    yield* store.apply(
      messageUpdatedEvent(
        `${messageId}:updated`,
        makeMessage(threadId, messageId, now, { role: "user", createdBy, runId }),
      ),
    );
    yield* store.apply(
      runEvent(
        `${runId}:created`,
        "run.created",
        makeRun(threadId, runId, now, {
          ordinal,
          userMessageId: messageId,
          completedAt: at(ordinal * 2 + 1),
        }),
      ),
    );
    if (ordinal === 1)
      yield* store.apply(
        turnItemUpdatedEvent(
          `${name}:page`,
          makeDynamicToolItem(threadId, TurnItemId.make(`${name}:page`), at(3), {
            runId,
            ordinal: 1_000_001,
            toolName: "mcp__t3-code__html_render",
            output: JSON.stringify({ htmlRender: { attachmentId, title: "Plan", height: 200 } }),
          }),
        ),
      );
  }
  const { threads } = yield* store.getShellSnapshot();
  return {
    attachmentId,
    waiting: threads.find((thread) => thread.id === threadId)?.pendingNote?.id,
  };
});

it.layer(layerTest)("a thread's waiting card", (it) => {
  it.effect("still waits after another agent's message started a run without a page", () =>
    Effect.gen(function* () {
      const { waiting, attachmentId } = yield* seed("agent-wrote", "agent");
      assert.strictEqual(waiting, attachmentId);
    }),
  );

  it.effect("is gone once the reader wrote", () =>
    Effect.gen(function* () {
      const { waiting } = yield* seed("reader-wrote", "user");
      assert.isUndefined(waiting);
    }),
  );

  it.effect("is not looked for in a settled thread", () =>
    Effect.gen(function* () {
      const { waiting } = yield* seed("settled", "agent", true);
      assert.isUndefined(waiting);
    }),
  );
});

it.layer(layerTest)("a thread with several cards", (it) => {
  it.effect("lists each one, and an answer takes away only its own", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const threadId = ThreadId.make("several");
      const day = (minute: number) => DateTime.add(at(minute), { days: 1 });
      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* store.apply(
        threadCreatedEvent("several:created", makeThread(threadId, day(0), { title: "coop MAL" })),
      );
      const say = (id: string, minute: number, text: string, relayed: object = {}) =>
        store.apply(
          messageUpdatedEvent(
            `${id}:updated`,
            makeMessage(threadId, MessageId.make(id), day(minute), {
              role: "user",
              createdBy: "user",
              text,
              ...relayed,
            }),
          ),
        );
      const runId = RunId.make("several:run");
      yield* say("several:ask", 1, "Go");
      yield* store.apply(
        runEvent(
          `${runId}:created`,
          "run.created",
          makeRun(threadId, runId, day(1), {
            userMessageId: MessageId.make("several:ask"),
            status: "running",
            completedAt: null,
          }),
        ),
      );
      for (const [index, name] of ["overview", "door", "bot"].entries()) {
        const attachmentId = `several-00000000-0000-4000-8000-00000000000${index}-html`;
        const cfg = {
          parts: [
            { type: "oui", text: `Callout("success", "${name}", "Pick one MAL-7")` },
            ...(name === "overview" ? [] : [{ type: "questions" }]),
          ],
          reply: `${name}.oui`,
          urgent: name === "door",
          blocker: name !== "overview",
          ticket: name === "bot" ? "COSM-906" : undefined,
        };
        yield* fs.writeFileString(
          path.join(config.attachmentsDir, `${attachmentId}.html`),
          `<script>const CFG = ${JSON.stringify(cfg)};\nconst OUI_SEVERAL_CARDS = true;</script>`,
        );
        yield* store.apply(
          turnItemUpdatedEvent(
            `several:page:${name}`,
            makeDynamicToolItem(threadId, TurnItemId.make(`several:page:${name}`), day(2 + index), {
              runId,
              ordinal: 1_000_001 + index,
              toolName: "mcp__t3-code__html_render",
              output: JSON.stringify({ htmlRender: { attachmentId, title: name, height: 200 } }),
            }),
          ),
        );
      }
      const waiting = store
        .getShellSnapshot()
        .pipe(
          Effect.map(({ threads }) =>
            threads
              .find((thread) => thread.id === threadId)
              ?.waitingCards?.map((card) => [card.title, card.kind]),
          ),
        );
      assert.deepStrictEqual(yield* waiting, [
        ["overview", "result"],
        ["door", "urgent"],
        ["bot", "blocker"],
      ]);

      const shell = (yield* store.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      );
      assert.strictEqual(
        shell?.waitingCards?.find((card) => card.name === "overview")?.ticketId,
        "MAL-7",
      );
      assert.strictEqual(shell?.waitingCards?.find((card) => card.name === "bot")?.tier, "client");
      assert.strictEqual(
        shell?.waitingCards?.find((card) => card.name === "bot")?.ticketId,
        "COSM-906",
      );

      // Another agent's message closes nothing, also when it quotes an answer.
      const agent = { createdBy: "agent", creationSource: "mcp" } as const;
      yield* say("several:agent", 5, "— зі сторінки door", {
        ...agent,
        senderThreadId: ThreadId.make("other"),
      });
      yield* say("several:linked-agent", 5, "— зі сторінки door", {
        ...agent,
        linkedSender: { environmentId: "env-other", threadId: "other", title: "Agent" },
      });
      assert.strictEqual((yield* waiting)?.length, 3);

      // Nor does a message that the server or a provider wrote as the user's.
      const signature = "✓ Yes\n\n— зі сторінки door";
      yield* say("async-answer:one", 5, signature, { creationSource: "web" });
      yield* say("async-answer:two", 5, signature, agent);
      yield* say("several:server", 5, signature, { creationSource: "server" });
      yield* say("several:provider", 5, signature, { creationSource: "provider" });
      yield* say("several:guest", 5, signature, {
        context: {
          version: 1,
          records: [],
          guest: { guestMessageId: "guest", name: "Guest", text: signature },
        },
      });
      assert.strictEqual((yield* waiting)?.length, 3);

      yield* say("several:answer", 6, "✓ Yes\n\n— зі сторінки door", agent);
      assert.deepStrictEqual(yield* waiting, [
        ["overview", "result"],
        ["bot", "blocker"],
      ]);

      yield* say("several:chat", 7, "One more thing");
      assert.strictEqual((yield* waiting)?.length, 2);

      yield* store.apply({
        ...threadCreatedEvent("several:seen", makeThread(threadId, day(0), { title: "coop MAL" })),
        type: "thread.visit-recorded",
        payload: {
          lastVisitedAt: null,
          closedCards: ["several-00000000-0000-4000-8000-000000000000-html"],
        },
      });
      assert.deepStrictEqual(yield* waiting, [["bot", "blocker"]]);
    }),
  );
});

it.layer(layerTest)("a question with many newer pages", (it) => {
  const showPages = Effect.fn(function* (threadId: ThreadId) {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const time = (second: number) => DateTime.add(at(0), { days: 1, seconds: second });
    yield* TestClock.setTime(DateTime.toEpochMillis(time(3_600)));
    yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
    yield* store.apply(threadCreatedEvent(`${threadId}:created`, makeThread(threadId, time(0))));
    let shown = 0;
    const show = Effect.fn(function* (
      name: string,
      page: {
        readonly asks?: true;
        readonly closes?: string;
        readonly hasFile?: boolean;
        readonly runId?: RunId;
      } = {},
    ) {
      shown += 1;
      const attachmentId = `${threadId}-00000000-0000-4000-8000-${String(shown).padStart(12, "0")}-html`;
      const cfg = {
        parts: page.asks
          ? [{ type: "questions", questions: [{ title: name, opts: [{ label: "Yes" }] }] }]
          : [{ type: "oui", text: `Callout("success", "${name}", "Done")` }],
        reply: name,
        ...(page.closes === undefined ? {} : { closes: [page.closes] }),
      };
      const file = path.join(config.attachmentsDir, `${attachmentId}.html`);
      const write = fs.writeFileString(
        file,
        `<script>const CFG = ${JSON.stringify(cfg)};\nconst OUI_SEVERAL_CARDS = true;</script>`,
      );
      if (page.hasFile !== false) yield* write;
      yield* store.apply(
        turnItemUpdatedEvent(
          `${attachmentId}:shown`,
          makeDynamicToolItem(threadId, TurnItemId.make(attachmentId), time(shown), {
            ordinal: shown,
            runId: page.runId ?? null,
            toolName: "mcp__t3-code__html_render",
            output: {
              htmlRender: {
                attachmentId,
                title: `Page of ${name}`,
                height: 200,
                card: { name, ...(page.asks ? { asks: "decision" } : {}) },
              },
            },
          }),
        ),
      );
      return { write };
    });
    const showTask = Effect.suspend(() => {
      shown += 1;
      return store.apply(
        turnItemUpdatedEvent(
          `${threadId}:task:${shown}`,
          makeDynamicToolItem(threadId, TurnItemId.make(`${threadId}:task:${shown}`), time(shown), {
            ordinal: shown,
            toolName: "mcp__t3-code__delegate_task",
            output: { sentMessage: "New tasks", tasks: [] },
          }),
        ),
      );
    });
    const showMany = Effect.forEach([...Array(70).keys()], () => show(`report-${shown}`), {
      discard: true,
    });
    const questions = store
      .getThreadShell(threadId)
      .pipe(
        Effect.map((shell) =>
          (shell?.waitingCards ?? []).flatMap(({ kind, name }) =>
            kind === "decision" ? [name] : [],
          ),
        ),
      );
    const answer = (name: string) =>
      store.apply(
        messageUpdatedEvent(
          `${threadId}:answer:${name}`,
          makeMessage(threadId, MessageId.make(`${threadId}:answer:${name}`), time(shown + 1), {
            role: "user",
            createdBy: "user",
            text: `✓ Yes\n\n— зі сторінки ${name}`,
          }),
        ),
      );
    return { store, show, showMany, showTask, questions, answer };
  });

  it.effect("waits until it is answered, replaced or closed", () =>
    Effect.gen(function* () {
      const { store, show, showMany, questions, answer } = yield* showPages(ThreadId.make("many"));
      for (const name of ["open", "answered", "replaced", "closed"])
        yield* show(name, { asks: true });
      yield* showMany;
      // Its own page is long out of the window too, and still closes the question.
      yield* show("replaced");
      yield* show("closer", { closes: "closed" });
      yield* showMany;
      assert.deepStrictEqual(yield* questions, ["open", "answered"]);
      yield* answer("answered");
      assert.deepStrictEqual(yield* questions, ["open"]);
      yield* showMany;
      assert.deepStrictEqual(yield* questions, ["open"]);
      // The question does not bring old results back with it.
      const shell = yield* store.getThreadShell(ThreadId.make("many"));
      assert.strictEqual(shell?.waitingCards?.length, 61);
      yield* answer("open");
      assert.deepStrictEqual(yield* questions, []);
    }),
  );

  it.effect("does not fall out behind other work of the agent", () =>
    Effect.gen(function* () {
      const { show, showMany, showTask, questions } = yield* showPages(ThreadId.make("tasks"));
      yield* show("price", { asks: true });
      yield* Effect.forEach(Array(210).keys(), () => showTask, { discard: true });
      yield* showMany;
      assert.deepStrictEqual(yield* questions, ["price"]);
    }),
  );

  it.effect("stays while its file cannot be read", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("unreadable");
      const { store, show, questions } = yield* showPages(threadId);
      const gate = `gate--${"a1".repeat(16)}`;
      const hasFile = false;
      const { write } = yield* show("price", { asks: true, hasFile });
      yield* show("report", { hasFile });
      yield* show(gate, { asks: true, hasFile });
      // Only the server's own page, which has no run, may say that it has a name of Aplink.
      yield* show(`${gate}0`, { asks: true, hasFile, runId: RunId.make("run") });
      assert.deepStrictEqual(yield* questions, ["price", gate]);
      const titles = store
        .getThreadShell(threadId)
        .pipe(Effect.map((shell) => shell?.waitingCards?.map(({ title }) => title)));
      assert.deepStrictEqual(yield* titles, ["Page of price", `Page of ${gate}`]);
      yield* write;
      yield* TestClock.adjust("31 seconds");
      assert.deepStrictEqual(yield* titles, ["price", `Page of ${gate}`]);
    }),
  );
});

it.layer(layerTest)("a thread that promised to come back", (it) => {
  it.effect("shows the promise until the reader writes", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("promise");
      const runId = RunId.make("promise:run");
      const message = (id: string, minute: number, role: "user" | "assistant", text: string) =>
        store.apply(
          messageUpdatedEvent(
            `${id}:updated`,
            makeMessage(threadId, MessageId.make(id), at(minute), { role, text, runId }),
          ),
        );
      const shellNow = store
        .getShellSnapshot()
        .pipe(Effect.map(({ threads }) => threads.find((thread) => thread.id === threadId)));
      const promise = Effect.map(shellNow, (thread) => thread?.promise);
      yield* store.apply(threadCreatedEvent("promise:created", makeThread(threadId, at(0))));
      yield* message("promise:ask", 1, "user", "Research this");
      yield* store.apply(
        runEvent(
          `${runId}:created`,
          "run.created",
          makeRun(threadId, runId, at(1), {
            userMessageId: MessageId.make("promise:ask"),
            completedAt: at(3),
          }),
        ),
      );
      yield* message("promise:progress", 2, "assistant", "⏳ Working");
      assert.isNotNull(yield* promise);
      yield* message("promise:line", 3, "assistant", "⏳ Started 7 agents");
      assert.deepStrictEqual(yield* promise, {
        text: "Started 7 agents",
        createdAt: "2026-12-28T10:03:00.000Z",
        dueAt: "2026-12-28T10:18:00.000Z",
      });

      // A promise is no result to announce.
      assert.isTrue((yield* shellNow)?.latestRunQuiet);

      yield* message("promise:chat", 5, "user", "Never mind");
      assert.isNull(yield* promise);
    }),
  );
});
