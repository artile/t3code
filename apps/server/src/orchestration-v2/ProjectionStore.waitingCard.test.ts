import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  PlanId,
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
import * as SqlClient from "effect/sql/SqlClient";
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
  html = PAGE,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threadId = ThreadId.make(name);
  const attachmentId = `${name}-00000000-0000-4000-8000-000000000001-html`;
  yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
  yield* fs.writeFileString(path.join(config.attachmentsDir, `${attachmentId}.html`), html);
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

  it.effect("backfills a pre-multicard question followed by plain chat as closed", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("legacy");
      const { attachmentId } = yield* seed(
        threadId,
        "user",
        false,
        '<script>const CFG = {"reply":"legacy","parts":[{"type":"questions","questions":[{"title":"Ship?","opts":[{"label":"Yes"}]}]}]}</script>',
      );
      const id = `html_render:${threadId}:${attachmentId}`;
      assert.strictEqual((yield* store.getCardById(id))?.kind, "decision");
      yield* sql`DELETE FROM orchestration_v2_projection_cards WHERE thread_id=${threadId}`;
      yield* store.backfillCardsIfNeeded();
      assert.deepInclude(yield* store.getCardById(id), {
        status: "closed",
        hubSyncedRevision: 1,
        revision: 1,
      });
      assert.isFalse((yield* store.listUnsyncedCardsForHub()).some((card) => card.cardId === id));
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
  it.effect("replaces an open card, protects approvals and ignores stale or relayed answers", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("versions");
      const base = threadCreatedEvent("versions:created", makeThread(threadId, at(0)));
      yield* store.apply(base);
      const show = (cardId: string, pageName: string, minute: number, closes: string[] = []) =>
        store.apply({
          ...base,
          type: "card.upserted",
          occurredAt: at(minute),
          payload: {
            cardId,
            sourceKey: cardId,
            recipient: "user",
            pageName,
            kind: "decision",
            title: pageName,
            createdAt: DateTime.formatIso(at(minute)),
            closes,
          },
        });
      const gate = "gate--prod";
      const link = "link-approval--prod";
      yield* show("old", "deploy", 1);
      yield* show("gate", gate, 2);
      yield* show("link", link, 2);
      yield* show("review", "review", 2);
      yield* show("new", "deploy", 4, ["review", gate, link]);
      assert.deepInclude(yield* store.getCardById("old"), {
        status: "superseded",
        supersededBy: "new",
        revision: 2,
      });
      assert.deepInclude(yield* store.getCardById("review"), { status: "closed", revision: 2 });
      const sign = (id: string, minute: number, relay = false) =>
        store.apply(
          messageUpdatedEvent(
            id,
            makeMessage(threadId, MessageId.make(id), at(minute), {
              role: "user",
              text: "✓ Yes\n— зі сторінки deploy\n— зі сторінки link-approval--prod",
              ...(relay
                ? {
                    createdBy: "agent",
                    creationSource: "mcp",
                    senderThreadId: ThreadId.make("sender"),
                  }
                : {}),
            }),
          ),
        );
      yield* sign("stale", 3);
      yield* sign("spoof", 5, true);
      assert.strictEqual((yield* store.listOpenUserCardsForThread(threadId)).length, 3);
      yield* sign("reader", 4);
      assert.deepInclude(yield* store.getCardById("new"), {
        status: "answered",
        answeredMessageId: "reader",
        revision: 2,
      });
      assert.deepStrictEqual(
        (yield* store.listOpenUserCardsForThread(threadId)).map((row) => row.cardId),
        ["gate", "link"],
      );
      yield* store.markCardHubSynced("new", 1);
      assert.isTrue((yield* store.listUnsyncedCardsForHub()).some((card) => card.cardId === "new"));
      yield* store.markCardHubSynced("new", 2);
      yield* store.markCardHubSynced("new", 1);
      assert.isFalse(
        (yield* store.listUnsyncedCardsForHub()).some((card) => card.cardId === "new"),
      );
      yield* store.apply({
        ...base,
        type: "thread.deleted",
        payload: { ...base.payload, deletedAt: at(7) },
      });
      assert.isUndefined(yield* store.getCardById("gate"));
    }),
  );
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

      // An upgraded database retains the original pages and messages, without any card rows.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM orchestration_v2_projection_cards WHERE thread_id = ${threadId}`;
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = json_remove(payload_json, '$.turnFinish') WHERE run_id = ${runId}`;
      yield* store.backfillCardsIfNeeded();
      const rebuiltFinish = (yield* store.getRun(threadId, runId))?.turnFinish;
      assert.strictEqual(rebuiltFinish?.source, "html_render");
      assert.lengthOf(rebuiltFinish?.cardIds ?? [], 3);
      const restored = yield* store.listOpenUserCardsForThread(threadId);
      assert.deepStrictEqual(
        restored.map((card) => card.pageName),
        ["bot"],
      );
      yield* store.backfillCardsIfNeeded();
      assert.deepStrictEqual(yield* store.listOpenUserCardsForThread(threadId), restored);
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
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM orchestration_v2_projection_cards WHERE thread_id='many'`;
      yield* store.backfillCardsIfNeeded();
      const pending = (yield* store.listUnsyncedCardsForHub()).filter(
        (card) => card.threadId === "many",
      );
      assert.deepStrictEqual(
        pending.map((card) => card.attachmentId),
        shell?.waitingCards?.map((card) => card.id),
      );
      assert.deepStrictEqual(
        yield* sql`SELECT status,revision,hub_synced_revision
        FROM orchestration_v2_projection_cards WHERE thread_id='many' AND page_name='report-4'`,
        [{ status: "closed", revision: 1, hub_synced_revision: 1 }],
      );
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

  it.effect(
    "does not resurrect answered cards when a newer runless PolicyGate page sits at ordinal 1",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("zombie-flood");
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = DateTime.makeUnsafe("2026-12-28T20:00:00.000Z");
        const atSec = (sec: number) => DateTime.add(base, { seconds: sec });
        yield* TestClock.setTime(DateTime.toEpochMillis(atSec(50_000)));
        yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
        yield* store.apply(
          threadCreatedEvent(`${threadId}:created`, makeThread(threadId, atSec(0))),
        );

        const writePage = Effect.fn(function* (input: {
          readonly id: string;
          readonly name: string;
          readonly ordinal: number;
          readonly sec: number;
          readonly asks?: true;
          readonly runId?: RunId | null;
          readonly title?: string;
        }) {
          const attachmentId = `${threadId}-${input.id}-html`;
          const cfg = {
            parts: input.asks
              ? [
                  {
                    type: "questions",
                    questions: [{ title: input.title ?? input.name, opts: [{ label: "Так" }] }],
                  },
                ]
              : [{ type: "oui", text: `Callout("success", "${input.name}", "Done")` }],
            reply: input.name,
          };
          yield* fs.writeFileString(
            path.join(config.attachmentsDir, `${attachmentId}.html`),
            `<script>const CFG = ${JSON.stringify(cfg)};\nconst OUI_SEVERAL_CARDS = true;</script>`,
          );
          yield* store.apply(
            turnItemUpdatedEvent(
              `${attachmentId}:shown`,
              makeDynamicToolItem(
                threadId,
                TurnItemId.make(`turn-item:page:${attachmentId}`),
                atSec(input.sec),
                {
                  ordinal: input.ordinal,
                  runId: input.runId ?? null,
                  toolName: "mcp__t3-code__html_render",
                  output: {
                    htmlRender: {
                      attachmentId,
                      title: input.title ?? input.name,
                      height: 200,
                      card: { name: input.name, ...(input.asks ? { asks: "decision" } : {}) },
                    },
                  },
                },
              ),
            ),
          );
          return attachmentId;
        });

        const answer = (id: string, name: string, sec: number) =>
          store.apply(
            messageUpdatedEvent(
              `${threadId}:answer:${id}`,
              makeMessage(threadId, MessageId.make(`${threadId}:answer:${id}`), atSec(sec), {
                role: "user",
                createdBy: "user",
                creationSource: "web",
                text: `✓ Так\n\n— зі сторінки ${name}`,
              }),
            ),
          );

        // Pre-window answered question (before WAITING_CARD_PAGE_WINDOW) that must not resurrect.
        yield* writePage({
          id: "old-q",
          name: "old-answered-q",
          ordinal: 10_000_001,
          sec: 10,
          asks: true,
          runId: RunId.make(`${threadId}:run:10`),
        });
        yield* answer("old-q", "old-answered-q", 15);

        // Fill more than WAITING_CARD_PAGE_WINDOW (60) newer pages across runs, answering each decision.
        for (let i = 1; i <= 65; i += 1) {
          const isDecision = i % 5 === 0;
          const name = isDecision ? `decision-${i}` : `report-${i}`;
          const sec = 100 + i * 10;
          yield* writePage({
            id: `p-${i}`,
            name,
            ordinal: (100 + i) * 1_000_000 + 1,
            sec,
            ...(isDecision ? { asks: true as const } : {}),
            runId: RunId.make(`${threadId}:run:${100 + i}`),
          });
          if (isDecision) {
            yield* answer(`d-${i}`, name, sec + 5);
          }
        }

        // Most recent answered agent decision card (like `mr3472-grant`, answered 11m ago).
        yield* writePage({
          id: "mr3472",
          name: "mr3472-grant",
          ordinal: 488_000_005,
          sec: 2_000,
          asks: true,
          runId: RunId.make(`${threadId}:run:488`),
        });
        yield* answer("mr3472", "mr3472-grant", 2_060);

        // Close all 65 reports so only unanswered decisions would remain in waitingCards.
        const closedIds: string[] = [];
        for (let i = 1; i <= 65; i += 1) {
          if (i % 5 !== 0) closedIds.push(`${threadId}-p-${i}-html`);
        }
        yield* store.apply({
          ...threadCreatedEvent(`${threadId}:seen`, makeThread(threadId, atSec(0))),
          type: "thread.visit-recorded",
          payload: { lastVisitedAt: null, closedCards: closedIds },
        });

        // Legacy runless PolicyGate card stored at ordinal 1 with a timestamp newer than every answer.
        const gateName = `gate--${"d5".repeat(16)}`;
        const gateAttachmentId = yield* writePage({
          id: "gate",
          name: gateName,
          ordinal: 1,
          sec: 2_700,
          asks: true,
          runId: null,
          title: "Надіслати? Myremotely: лист",
        });

        const shell = yield* store.getThreadShell(threadId);
        assert.deepStrictEqual(
          (shell?.waitingCards ?? []).map(({ id, name, kind }) => ({ id, name, kind })),
          [{ id: gateAttachmentId, name: gateName, kind: "decision" }],
        );

        // A legacy ordinal-1 page that replaces an older same-name card in the window also wins.
        const replacedName = "mr3472-grant";
        const newerGrantId = yield* writePage({
          id: "mr3472-v2",
          name: replacedName,
          ordinal: 2,
          sec: 2_800,
          asks: true,
          runId: null,
          title: "Повторний запит GRANT",
        });
        const shellAfter = yield* store.getThreadShell(threadId);
        assert.deepStrictEqual(
          (shellAfter?.waitingCards ?? []).map(({ id, name }) => ({ id, name })),
          [
            { id: gateAttachmentId, name: gateName },
            { id: newerGrantId, name: replacedName },
          ],
        );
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

      const base = threadCreatedEvent("promise:result", makeThread(threadId, at(0)));
      yield* store.apply({
        ...base,
        type: "card.upserted",
        occurredAt: at(4),
        payload: {
          cardId: "done",
          sourceKey: "done",
          recipient: "user",
          pageName: "done",
          kind: "result",
          title: "Ready",
          createdAt: DateTime.formatIso(at(4)),
        },
      });
      assert.isNull(yield* promise);
      yield* store.apply({
        ...base,
        type: "card.state-changed",
        occurredAt: at(5),
        payload: { cardId: "done", status: "closed" },
      });
      assert.isNull(yield* promise);

      yield* message("promise:more", 6, "assistant", "⏳ More research");
      assert.isNotNull(yield* promise);
      yield* message("promise:chat", 7, "user", "Never mind");
      assert.isNull(yield* promise);
    }),
  );
});

it.layer(layerTest)("a card shown during a background-task wake run", (it) => {
  it.effect("stays visible in waitingCards while keeping latestRunBackgroundWake true", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const threadId = ThreadId.make("bg-wake-card");
      const runId = RunId.make("bg-wake-card:run:2");
      const wakeMessageId = MessageId.make("bg-wake-card:wake:2");
      const attachmentId = `${threadId}-00000000-0000-4000-8000-000000000002-html`;
      const cfg = {
        parts: [
          {
            type: "questions",
            questions: [{ title: "Злити гілку в omp-nightly?", opts: [{ label: "Злити" }] }],
          },
        ],
        reply: "merge-card",
      };
      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(config.attachmentsDir, `${attachmentId}.html`),
        `<script>const CFG = ${JSON.stringify(cfg)};\nconst OUI_SEVERAL_CARDS = true;</script>`,
      );
      yield* store.apply(threadCreatedEvent(`${threadId}:created`, makeThread(threadId, at(0))));
      yield* store.apply(
        messageUpdatedEvent(
          `${wakeMessageId}:updated`,
          makeMessage(threadId, wakeMessageId, at(2), {
            role: "user",
            createdBy: "agent",
            creationSource: "provider",
            runId,
            text: "Background task completed.",
            notification: {
              source: { kind: "background_task" },
              outcome: "updated",
              summary: "Background activity updated",
            },
          }),
        ),
      );
      yield* store.apply(
        runEvent(
          `${runId}:created`,
          "run.created",
          makeRun(threadId, runId, at(2), {
            ordinal: 2,
            userMessageId: wakeMessageId,
            completedAt: at(3),
          }),
        ),
      );
      yield* store.apply(
        turnItemUpdatedEvent(
          `${attachmentId}:shown`,
          makeDynamicToolItem(threadId, TurnItemId.make(attachmentId), at(3), {
            ordinal: 2_000_042,
            runId,
            toolName: "t3-code.html_render",
            output: {
              htmlRender: {
                attachmentId,
                title: "Згортання закритих карток у чаті",
                height: 2000,
                card: { name: "merge-card", asks: "decision" },
              },
            },
          }),
        ),
      );

      const shell = yield* store.getThreadShell(threadId);
      assert.strictEqual(shell?.latestRunBackgroundWake, true);
      assert.deepStrictEqual(
        (shell?.waitingCards ?? []).map(({ id, name, kind }) => ({ id, name, kind })),
        [{ id: attachmentId, name: "merge-card", kind: "decision" }],
      );
      assert.strictEqual(shell?.pendingDecision?.id, attachmentId);
    }),
  );

  it.effect(
    "counts all closed user cards beyond 80 and updates immediately on close and reopen",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("closed-count-over-80");
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const base = DateTime.makeUnsafe("2026-12-28T22:00:00.000Z");
        const at = (sec: number) => DateTime.add(base, { seconds: sec });
        yield* store.apply(threadCreatedEvent(`${threadId}:created`, makeThread(threadId, at(0))));

        const closedIds: string[] = [];
        for (let i = 1; i <= 95; i++) {
          const cardId = `closed-card-${i}`;
          closedIds.push(cardId);
          yield* store.apply({
            id: EventId.make(`${threadId}:upsert:${i}`),
            type: "card.upserted",
            threadId,
            occurredAt: at(i),
            payload: {
              cardId,
              sourceKey: `src:${threadId}:${cardId}`,
              recipient: "user",
              pageName: `page-${i}`,
              attachmentId: cardId,
              kind: "result",
              title: `Card ${i}`,
              createdAt: DateTime.formatIso(at(i)),
            },
          });
        }
        // One open card that stays waiting, plus one orchestrator handoff (must not be counted).
        yield* store.apply({
          id: EventId.make(`${threadId}:upsert:open`),
          type: "card.upserted",
          threadId,
          occurredAt: at(200),
          payload: {
            cardId: "open-card",
            sourceKey: `src:${threadId}:open-card`,
            recipient: "user",
            pageName: "open-page",
            attachmentId: "open-card",
            kind: "decision",
            title: "Open card",
            createdAt: DateTime.formatIso(at(200)),
          },
        });
        yield* store.apply({
          id: EventId.make(`${threadId}:upsert:handoff`),
          type: "card.upserted",
          threadId,
          occurredAt: at(201),
          payload: {
            cardId: "handoff-card",
            sourceKey: `src:${threadId}:handoff-card`,
            recipient: "orchestrator",
            pageName: "handoff-page",
            kind: "handoff",
            title: "Handoff",
            createdAt: DateTime.formatIso(at(201)),
          },
        });

        // Close all 95 cards via thread visit.
        yield* store.apply({
          id: EventId.make(`${threadId}:visit:95`),
          type: "thread.visit-recorded",
          threadId,
          occurredAt: at(300),
          payload: {
            lastVisitedAt: at(300),
            closedCards: closedIds,
          },
        });
        assert.strictEqual(yield* store.countClosedUserCards(), 95);

        // Close the 96th card -> increments immediately to 96.
        yield* store.apply({
          id: EventId.make(`${threadId}:visit:96`),
          type: "thread.visit-recorded",
          threadId,
          occurredAt: at(301),
          payload: {
            lastVisitedAt: at(301),
            closedCards: [...closedIds, "open-card"],
          },
        });
        assert.strictEqual(yield* store.countClosedUserCards(), 96);

        // Reopen the 96th card -> decrements immediately back to 95.
        yield* store.apply({
          id: EventId.make(`${threadId}:visit:reopen`),
          type: "thread.visit-recorded",
          threadId,
          occurredAt: at(302),
          payload: {
            lastVisitedAt: at(302),
            closedCards: closedIds,
            reopenedCards: ["open-card"],
          },
        });
        assert.strictEqual(yield* store.countClosedUserCards(), 95);
      }),
  );
});

it.layer(layerTest)("explicit t3_finish_turn and user-only secret/link requests", (it) => {
  it.effect(
    "keeps t3_finish_turn(to: none) + trailing text quiet with 0 cards and exposes secret_request with options: [] instead of a confirm fallback",
    () =>
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const threadId = ThreadId.make("coop-mr-654");
        const run654 = RunId.make("run-654");
        const run655 = RunId.make("run-655");
        const base = DateTime.makeUnsafe("2026-12-31T12:40:00.000Z");
        const at = (sec: number) => DateTime.add(base, { seconds: sec });
        yield* TestClock.setTime(DateTime.toEpochMillis(at(400)));

        yield* store.apply(threadCreatedEvent("t654:created", makeThread(threadId, at(0))));
        // Seed an older active proposed_plan to prove explicit finish suppresses plan fallback too.
        yield* store.apply({
          id: EventId.make("t654:plan"),
          type: "plan.updated",
          threadId,
          runId: run654,
          occurredAt: at(10),
          payload: {
            id: PlanId.make("old-plan"),
            threadId,
            runId: run654,
            nodeId: NodeId.make("node-plan"),
            kind: "proposed_plan",
            status: "active",
            markdown: "# Old plan\n1. Step one",
          },
        });
        yield* store.apply(
          messageUpdatedEvent(
            "t654:u1",
            makeMessage(threadId, MessageId.make("m-u1"), at(20), {
              role: "user",
              runId: run654,
              text: "Run SEO fixes",
            }),
          ),
        );
        yield* store.apply(
          runEvent(
            "t654:r654",
            "run.created",
            makeRun(threadId, run654, at(20), {
              ordinal: 654,
              userMessageId: MessageId.make("m-u1"),
              status: "completed",
              startedAt: at(21),
              completedAt: at(133),
            }),
          ),
        );
        yield* store.apply({
          id: EventId.make("t654:finish-654"),
          type: "run.turn-finished",
          threadId,
          runId: run654,
          occurredAt: at(125),
          payload: {
            runId: run654,
            turnFinish: {
              source: "finish_turn",
              recipient: "none",
              reason: "waiting_children",
              note: "Я запустив окремого воркера на SEO-фікси.",
              cardIds: [],
              recordedAt: DateTime.formatIso(at(125)),
            },
          },
        });
        yield* store.apply(
          messageUpdatedEvent(
            "t654:a654",
            makeMessage(threadId, MessageId.make("m-a654"), at(133), {
              role: "assistant",
              runId: run654,
              text: "Я запустив окремого воркера на SEO-фікси, які можна зробити вже зараз.",
            }),
          ),
        );

        const after654 = (yield* store.getShellSnapshot()).threads.find((t) => t.id === threadId);
        const memoryAfter654 = ProjectionStore.threadShellFromProjection(
          yield* store.getThreadProjection(threadId),
        );
        assert.isTrue(after654?.latestRunQuiet);
        assert.isTrue(memoryAfter654.latestRunQuiet);
        assert.deepStrictEqual(after654?.waitingCards, []);
        assert.isUndefined(after654?.pendingDecision);
        assert.isUndefined(after654?.pendingNote);
        assert.deepStrictEqual(yield* store.listOpenUserCardsForThread(threadId), []);
        assert.deepStrictEqual(yield* store.listUnsyncedCardsForHub(10), []);
        // Must NOT trigger immediate auto-settlement while children are running.
        const settlementCandidate = (yield* store.getSettlementCandidates(threadId))[0];
        assert.isFalse(settlementCandidate?.latestRunQuiet);

        // Next run (ordinal 655) calls request_secret, then an agent steer arrives:
        // server must surface the real secret label/reason with options: [], never dropping to confirm fallback.
        yield* store.apply(
          runEvent(
            "t654:r655",
            "run.created",
            makeRun(threadId, run655, at(263), {
              ordinal: 655,
              userMessageId: MessageId.make("m-wake"),
              status: "running",
              startedAt: at(264),
              completedAt: null,
            }),
          ),
        );
        const secretId = TurnItemId.make("turn-item:secret-request:coop-mr:booking-client-json-1");
        yield* store.apply(
          turnItemUpdatedEvent("t654:secret", {
            id: secretId,
            threadId,
            runId: run655,
            nodeId: NodeId.make("node-655"),
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 655000005,
            status: "waiting",
            title: "Google client JSON (Desktop app)",
            startedAt: at(273),
            completedAt: null,
            updatedAt: at(273),
            type: "secret_request",
            label: "Google client JSON (Desktop app)",
            reason: "Для календаря бронювання на myremotely.ai вставте повний вміст JSON.",
            delivery: "file",
            secretStatus: "pending",
          }),
        );
        yield* store.apply(
          messageUpdatedEvent(
            "t654:agent-steer",
            makeMessage(threadId, MessageId.make("m-agent-steer"), at(286), {
              role: "user",
              createdBy: "agent",
              creationSource: "mcp",
              runId: run655,
              text: "[telegram] unrelated chat message",
            }),
          ),
        );

        const during655 = (yield* store.getShellSnapshot()).threads.find((t) => t.id === threadId);
        assert.isTrue(during655?.pendingRuntimeRequest?.userOnly);
        assert.deepStrictEqual(during655?.pendingDecision, {
          id: `req:${secretId}`,
          channel: "Secret",
          trigger: "Для календаря бронювання на myremotely.ai вставте повний вміст JSON.",
          details: ["Відкрий тред (⌘I), щоб безпечно ввести секрет. Не надсилай його у чат."],
          question: "Ввести секрет у треді (⌘I): Google client JSON (Desktop app)",
          options: [],
          createdAt: DateTime.formatIso(at(273)),
        });
      }),
  );

  it.effect(
    "suppresses user cards for all to: none reasons and to: orchestrator, and suppresses duplicate fallback for to: user",
    () =>
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const base = DateTime.makeUnsafe("2026-12-31T13:00:00.000Z");
        const at = (sec: number) => DateTime.add(base, { seconds: sec });
        yield* TestClock.setTime(DateTime.toEpochMillis(at(300)));

        for (const reason of [
          "waiting_children",
          "waiting_external",
          "no_change",
          "settled",
        ] as const) {
          const threadId = ThreadId.make(`none-${reason}`);
          const runId = RunId.make(`run-none-${reason}`);
          yield* store.apply(threadCreatedEvent(`${threadId}:c`, makeThread(threadId, at(0))));
          yield* store.apply(
            runEvent(
              `${threadId}:r`,
              "run.created",
              makeRun(threadId, runId, at(1), {
                status: "completed",
                startedAt: at(1),
                completedAt: at(10),
              }),
            ),
          );
          yield* store.apply({
            id: EventId.make(`${threadId}:f`),
            type: "run.turn-finished",
            threadId,
            runId,
            occurredAt: at(9),
            payload: {
              runId,
              turnFinish: {
                source: "finish_turn",
                recipient: "none",
                reason,
                cardIds: [],
                recordedAt: DateTime.formatIso(at(9)),
              },
            },
          });
          yield* store.apply(
            messageUpdatedEvent(
              `${threadId}:m`,
              makeMessage(threadId, MessageId.make(`m-${reason}`), at(10), {
                role: "assistant",
                runId,
                text: `Trailing summary for ${reason}`,
              }),
            ),
          );
          const shell = (yield* store.getShellSnapshot()).threads.find((t) => t.id === threadId);
          assert.isTrue(shell?.latestRunQuiet);
          assert.deepStrictEqual(shell?.waitingCards, []);
          assert.isUndefined(shell?.pendingDecision);
          assert.deepStrictEqual(yield* store.listOpenUserCardsForThread(threadId), []);
        }

        // to: "orchestrator" creates a delivered handoff card (never synced or shown to Tao).
        const orchThread = ThreadId.make("finish-orch");
        const orchRun = RunId.make("run-orch");
        yield* store.apply(threadCreatedEvent("orch:c", makeThread(orchThread, at(0))));
        yield* store.apply(
          runEvent(
            "orch:r",
            "run.created",
            makeRun(orchThread, orchRun, at(1), {
              status: "completed",
              startedAt: at(1),
              completedAt: at(10),
            }),
          ),
        );
        yield* store.apply({
          id: EventId.make("orch:handoff"),
          type: "card.upserted",
          threadId: orchThread,
          runId: orchRun,
          occurredAt: at(9),
          payload: {
            cardId: "handoff-1",
            sourceKey: "handoff-1",
            runId: orchRun,
            recipient: "orchestrator",
            pageName: "handoff-1",
            kind: "handoff",
            title: "done",
            summary: "Worker report to Optimus",
            createdAt: DateTime.formatIso(at(9)),
          },
        });
        yield* store.apply({
          id: EventId.make("orch:handoff-delivered"),
          type: "card.state-changed",
          threadId: orchThread,
          runId: orchRun,
          occurredAt: at(9),
          payload: { cardId: "handoff-1", status: "delivered" },
        });
        yield* store.apply({
          id: EventId.make("orch:finish"),
          type: "run.turn-finished",
          threadId: orchThread,
          runId: orchRun,
          occurredAt: at(9),
          payload: {
            runId: orchRun,
            turnFinish: {
              source: "finish_turn",
              recipient: "orchestrator",
              cardIds: ["handoff-1"],
              reportSummary: "Worker report to Optimus",
              recordedAt: DateTime.formatIso(at(9)),
            },
          },
        });
        yield* store.apply(
          messageUpdatedEvent(
            "orch:msg",
            makeMessage(orchThread, MessageId.make("m-orch"), at(10), {
              role: "assistant",
              runId: orchRun,
              text: "Trailing summary after orchestrator report",
            }),
          ),
        );
        const orchShell = (yield* store.getShellSnapshot()).threads.find(
          (t) => t.id === orchThread,
        );
        assert.isTrue(orchShell?.latestRunQuiet);
        assert.deepStrictEqual(orchShell?.waitingCards, []);
        assert.isUndefined(orchShell?.pendingDecision);
        assert.deepStrictEqual(yield* store.listOpenUserCardsForThread(orchThread), []);
        assert.deepStrictEqual(yield* store.listUnsyncedCardsForHub(10), []);

        // to: "user" with a real result card + trailing assistant text + leftover active plan -> ONLY 1 real card.
        const userThread = ThreadId.make("finish-user");
        const userRun = RunId.make("run-user");
        yield* store.apply(threadCreatedEvent("user:c", makeThread(userThread, at(0))));
        yield* store.apply({
          id: EventId.make("user:plan"),
          type: "plan.updated",
          threadId: userThread,
          runId: userRun,
          occurredAt: at(2),
          payload: {
            id: PlanId.make("user-plan"),
            threadId: userThread,
            runId: userRun,
            nodeId: NodeId.make("node-uplan"),
            kind: "proposed_plan",
            status: "active",
            markdown: "# Plan\n1. Already shipped",
          },
        });
        yield* store.apply(
          runEvent(
            "user:r",
            "run.created",
            makeRun(userThread, userRun, at(1), {
              status: "completed",
              startedAt: at(1),
              completedAt: at(10),
            }),
          ),
        );
        yield* store.apply({
          id: EventId.make("user:card"),
          type: "card.upserted",
          threadId: userThread,
          runId: userRun,
          occurredAt: at(9),
          payload: {
            cardId: "html_render:finish-user:u1-html",
            sourceKey: "html_render:finish-user:u1-html",
            runId: userRun,
            recipient: "user",
            pageName: "ship-result",
            attachmentId: "u1-html",
            kind: "result",
            title: "Готово",
            summary: "Усе зроблено",
            createdAt: DateTime.formatIso(at(9)),
          },
        });
        yield* store.apply({
          id: EventId.make("user:finish"),
          type: "run.turn-finished",
          threadId: userThread,
          runId: userRun,
          occurredAt: at(9),
          payload: {
            runId: userRun,
            turnFinish: {
              source: "finish_turn",
              recipient: "user",
              cardIds: ["html_render:finish-user:u1-html"],
              recordedAt: DateTime.formatIso(at(9)),
            },
          },
        });
        yield* store.apply(
          messageUpdatedEvent(
            "user:msg",
            makeMessage(userThread, MessageId.make("m-user"), at(10), {
              role: "assistant",
              runId: userRun,
              text: "Trailing plain assistant text after real card",
            }),
          ),
        );
        const userShell = (yield* store.getShellSnapshot()).threads.find(
          (t) => t.id === userThread,
        );
        assert.isFalse(userShell?.latestRunQuiet);
        assert.strictEqual(userShell?.waitingCards?.length, 1);
        assert.strictEqual(userShell?.waitingCards?.[0]?.id, "u1-html");
        assert.isUndefined(userShell?.pendingDecision);
      }),
  );
});
