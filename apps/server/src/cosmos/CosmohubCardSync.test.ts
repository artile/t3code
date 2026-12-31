import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2CardStateChanged } from "@t3tools/contracts/orchestrationV2";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  makeThread,
  makeRun,
  runEvent,
  threadCreatedEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as Sync from "./CosmohubCardSync.ts";

const thread = { id: ThreadId.make("thread:1"), title: "coop FP" };
const page = {
  id: "a-html",
  name: "gate--outbound~7",
  kind: "blocker",
  ticketId: "FP-12",
  title: "private draft",
  createdAt: "2026-12-29T12:00:00.000Z",
} as const;
const layer = McpToolkitSupport.makeMcpTestBaseLayer({
  name: "hub",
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
});
const testLayer = (client: HttpClient.HttpClient, enabled = true) =>
  Sync.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("env")),
      }),
    ),
    Layer.provide(
      Layer.succeed(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          COSMOHUB_CONFIG: "/missing/hub.toml",
          T3CODE_PROJECTS_TOML: "/missing/projects.toml",
          T3CODE_COSMOS_CONSOLE: "/missing/console.toml",
          ...(enabled ? { COSMOHUB_URL: "https://hub.test", COSMOHUB_TOKEN: "test" } : {}),
        }),
      ),
    ),
  );

const setup = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sink = yield* EventSink.EventSinkV2;
  const threadId = thread.id;
  yield* sink.write({
    events: [
      threadCreatedEvent(
        "thread",
        makeThread(threadId, yield* DateTime.now, { title: thread.title }),
      ),
    ],
  });
  const add = (id: number, name = "page-" + id, internal = false, runId?: RunId) =>
    orchestrator.dispatch({
      type: "card.upsert",
      threadId,
      commandId: CommandId.make("add-" + id),
      card: {
        cardId: String(id),
        runId,
        sourceKey: "source-" + id,
        recipient: internal ? "orchestrator" : "user",
        kind: internal ? "handoff" : name === "urgent" ? "urgent" : "result",
        pageName: name,
        attachmentId: id === 1 ? page.id : `${id}-html`,
        title: page.title,
        summary: "private payload",
        createdAt: DateTime.formatIso(
          DateTime.add(DateTime.makeUnsafe(page.createdAt), { seconds: id }),
        ),
      },
    });
  let seq = 0;
  const change = (
    id: number,
    status: OrchestrationV2CardStateChanged["status"],
    hubRevision?: number,
  ) =>
    orchestrator.dispatch({
      type: "card.state.change",
      threadId,
      commandId: CommandId.make("change-" + ++seq),
      cardId: String(id),
      status,
      hubRevision,
    });
  let online = true;
  const sent: string[] = [];
  const actions: string[] = [];
  const rows = new Map<string, string>();
  const rejected = new Set<string>();
  const conflicts = new Set<string>();
  const missing = new Set<string>();
  const raceClosed = new Map<string, string>();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      expect(request.headers.authorization).toBe("Bearer test");
      const respond = (response: Response) => HttpClientResponse.fromWeb(request, response);
      if (url.pathname.endsWith("/stream"))
        return respond(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller;
              },
            }),
            { headers: { "Content-Type": "text/event-stream" } },
          ),
        );
      const body =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
      if (body) sent.push(body);
      if (!online) return respond(new Response(null, { status: 503 }));
      const input = body
        ? (JSON.parse(body) as { attachment_id?: string; action?: string; tier_override?: string })
        : {};
      const id = input.attachment_id
        ? "CRD-" + (input.attachment_id === page.id ? "1" : input.attachment_id.split("-")[0])
        : url.pathname.split("/").find((part) => part.startsWith("CRD-"))!;
      if (rejected.has(id)) return respond(new Response(null, { status: 400 }));
      if (missing.has(id) && request.method !== "PUT")
        return respond(Response.json({ error: "not_found" }, { status: 404 }));
      if (input.action) {
        actions.push(id + " " + input.action);
        const raced = raceClosed.get(id);
        if (raced) {
          raceClosed.delete(id);
          rows.set(id, raced);
          return respond(Response.json({ error: "invalid_transition" }, { status: 409 }));
        }
        if (conflicts.has(id))
          return respond(Response.json({ error: "invalid_transition" }, { status: 409 }));
        const current = rows.get(id) ?? "open";
        const isClosed = current !== "open" && current !== "aside";
        if (
          (input.action === "reopened" && !isClosed) ||
          (["answered", "dismissed", "superseded", "expired"].includes(input.action) && isClosed)
        )
          return respond(Response.json({ error: "invalid_transition" }, { status: 409 }));
        if (input.action !== "seen")
          rows.set(id, input.action === "reopened" ? "open" : input.action);
      }
      return respond(
        Response.json({
          card_id: id,
          status: rows.get(id) ?? "open",
          updated_at: sent.length,
          tier_override: input.tier_override ?? "product",
          seen_at: 1,
        }),
      );
    }),
  );
  return {
    store,
    orchestrator,
    add,
    change,
    sent,
    actions,
    rows,
    rejected,
    conflicts,
    missing,
    raceClosed,
    client,
    connect: (available: boolean) => {
      online = available;
    },
    emit: (status: string, updated_at: number) => {
      rows.set("CRD-1", status);
      stream.enqueue(
        new TextEncoder().encode(
          "event: card_state\ndata: " +
            JSON.stringify({ card_id: "CRD-1", status, updated_at }) +
            "\n\n",
        ),
      );
    },
  };
});

it.effect("syncs urgent and open cards first and skips unseen closed cards", () =>
  Effect.gen(function* () {
    const { add, change, store } = yield* setup;
    yield* add(1);
    yield* store.markCardHubSynced("1", 1, { id: "CRD-1", status: "open" });
    yield* change(1, "closed");
    yield* add(2);
    yield* add(3, "urgent");
    yield* add(4);
    yield* change(4, "closed");
    expect((yield* store.listUnsyncedCardsForHub()).map((card) => card.cardId)).toEqual([
      "3",
      "2",
      "1",
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("quarantines a rejected page and keeps draining the queue", () =>
  Effect.gen(function* () {
    const { client, add, rejected, sent, store } = yield* setup;
    rejected.add("CRD-1");
    yield* add(1);
    yield* add(2);
    yield* Effect.gen(function* () {
      const sync = yield* Sync.CosmohubCardSync;
      const changes = yield* sync.subscribeChanges;
      yield* sync.start;
      yield* PubSub.take(changes);
      expect(yield* store.getCardById("2")).toMatchObject({ hubCardId: "CRD-2" });
      yield* TestClock.adjust("30 seconds");
      expect(sent).toHaveLength(2);
      rejected.clear();
      yield* TestClock.adjust("30 seconds");
      yield* PubSub.take(changes);
      expect(yield* store.listUnsyncedCardsForHub()).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(testLayer(client)));
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "mirrors settlement and archive without closing the page, then dismisses it on deletion",
  () =>
    Effect.gen(function* () {
      const { client, add, orchestrator, actions, store, sent } = yield* setup;
      yield* add(1);
      yield* Effect.gen(function* () {
        const sync = yield* Sync.CosmohubCardSync;
        const changes = yield* sync.subscribeChanges;
        yield* sync.start;
        yield* PubSub.take(changes);
        for (const type of [
          "thread.settle",
          "thread.unsettle",
          "thread.archive",
          "thread.unarchive",
          "thread.delete",
        ] as const) {
          yield* orchestrator.dispatch({
            ...(type === "thread.unsettle" ? { type, reason: "user" as const } : { type }),
            threadId: thread.id,
            commandId: CommandId.make(type),
          });
          if (type === "thread.delete") {
            yield* Effect.flatMap(ProjectionMaintenance.ProjectionMaintenanceV2, (maintenance) =>
              maintenance.purgeDeletedThread(thread.id),
            ).pipe(Effect.provide(ProjectionMaintenance.layer));
            expect(yield* store.getCardById("1")).toMatchObject({
              status: "closed",
              title: "Deleted card",
            });
          }
          yield* TestClock.adjust(1001);
          yield* PubSub.take(changes);
          if (type !== "thread.settle") yield* PubSub.take(changes);
          if (type !== "thread.delete")
            expect((yield* store.getCardById("1"))?.status).toBe("open");
          if (type === "thread.settle") {
            yield* add(2);
            yield* TestClock.adjust(1001);
            expect(sent.join("")).not.toContain("2-html");
          }
        }
        expect(actions.filter((value) => value.startsWith("CRD-1"))).toEqual([
          "CRD-1 dismissed",
          "CRD-1 reopened",
          "CRD-1 dismissed",
          "CRD-1 reopened",
          "CRD-1 dismissed",
        ]);
        expect(yield* store.getCardById("1")).toBeUndefined();
        expect(yield* store.listUnsyncedCardsForHub()).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(testLayer(client)));
    }).pipe(Effect.provide(layer)),
);

it.effect.each([true, false])(
  "dismisses a rolled-back card, first PUT acknowledged %s",
  (acknowledged) =>
    Effect.gen(function* () {
      const { client, add, actions, store, connect } = yield* setup;
      const run = makeRun(thread.id, RunId.make("rollback"), yield* DateTime.now);
      yield* store.apply(runEvent("start", "run.created", run));
      yield* add(1, "rollback", false, run.id);
      connect(acknowledged);
      yield* Effect.gen(function* () {
        const sync = yield* Sync.CosmohubCardSync;
        const changes = yield* sync.subscribeChanges;
        yield* sync.start;
        if (acknowledged) yield* PubSub.take(changes);
        else {
          yield* TestClock.adjust(1);
          expect((yield* store.getCardById("1"))?.hubStatus).toBe("pending");
          connect(true);
        }
        yield* store.apply(runEvent("rollback", "run.updated", { ...run, status: "rolled_back" }));
        expect(yield* store.listOpenUserCardsForThread(thread.id)).toHaveLength(0);
        yield* TestClock.adjust(1001);
        yield* PubSub.take(changes);
        expect(actions).toEqual(["CRD-1 dismissed"]);
        expect(yield* store.listUnsyncedCardsForHub()).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(testLayer(client)));
    }).pipe(Effect.provide(layer)),
);

it.effect("keeps local priority without configuration", () =>
  Effect.gen(function* () {
    const sync = yield* Sync.CosmohubCardSync;
    expect((yield* sync.prepare)(thread, [page])).toEqual([{ ...page, tier: "client" }]);
    expect(yield* sync.syncCardState({ cardId: "CRD-1", action: "seen" })).toBe(false);
  }).pipe(
    Effect.provide(
      testLayer(
        HttpClient.make(() => Effect.die("unexpected request")),
        false,
      ).pipe(Layer.provide(layer)),
    ),
  ),
);

it.effect(
  "keeps turns independent through ten minutes of 503s and drains every revision in creation order",
  () =>
    Effect.gen(function* () {
      const { client, connect, add, change, orchestrator, store, sent, actions, conflicts } =
        yield* setup;
      for (const id of [4, 2, 1, 3]) {
        yield* add(id);
        if (id !== 1)
          yield* store.markCardHubSynced(String(id), 1, { id: "CRD-" + id, status: "open" });
      }
      connect(false);
      yield* Effect.gen(function* () {
        const sync = yield* Sync.CosmohubCardSync;
        const changes = yield* sync.subscribeChanges;
        yield* sync.start;
        yield* TestClock.adjust("5 minutes");
        expect(sent.length).toBeGreaterThan(5);
        const threadId = thread.id;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          threadId,
          commandId: CommandId.make("run"),
          messageId: MessageId.make("run"),
          text: "Run",
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
          attachments: [],
        });
        yield* worker.drain();
        expect((yield* store.getThreadRecords(threadId, ["runs"])).runs[0]?.status).toBe("running");
        yield* change(1, "answered");
        yield* change(2, "superseded");
        yield* change(3, "closed");
        yield* change(4, "dismissed");
        yield* TestClock.adjust("5 minutes");
        const pending = yield* store.listUnsyncedCardsForHub();
        expect(pending.map((card) => card.cardId)).toEqual(["1", "2", "3", "4"]);
        expect(pending.map((card) => card.hubSyncedRevision)).toEqual([0, 1, 1, 1]);
        expect(pending.every((card) => card.revision === 2)).toBe(true);
        expect(sent.length).toBeLessThan(20);
        sent.length = 0;
        conflicts.add("CRD-2");
        connect(true);
        yield* TestClock.adjust("60 seconds");
        for (let i = 0; i < 3; i++) yield* PubSub.take(changes);
        expect(actions).toEqual([
          "CRD-1 answered",
          "CRD-2 superseded",
          "CRD-3 dismissed",
          "CRD-4 dismissed",
        ]);
        expect(
          sent
            .filter((body) => body.includes("attachment_id"))
            .map((body) => JSON.parse(body).attachment_id),
        ).toEqual(["a-html", "2-html", "3-html", "4-html"]);
        expect((yield* store.listUnsyncedCardsForHub()).map((card) => card.cardId)).toEqual(["2"]);
        conflicts.clear();
        yield* TestClock.adjust("60 seconds");
        yield* PubSub.take(changes);
        expect(yield* store.listUnsyncedCardsForHub()).toHaveLength(0);
        expect(yield* sync.syncCardState({ cardId: "CRD-3", action: "dismissed" })).toBe(true);
        expect(yield* sync.syncCardState({ cardId: "CRD-3", action: "reopened" })).toBe(false);
        yield* change(3, "open");
        yield* TestClock.adjust(1001);
        yield* PubSub.take(changes);
        expect(actions.at(-1)).toBe("CRD-3 reopened");
        expect(yield* store.getCardById("3")).toMatchObject({ revision: 3, hubSyncedRevision: 3 });
      }).pipe(Effect.scoped, Effect.provide(testLayer(client)));
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "isolates handoffs and PolicyGate, accepts external state changes and rejects stale revisions",
  () =>
    Effect.gen(function* () {
      const { client, add, change, store, sent, emit } = yield* setup;
      yield* add(1, page.name);
      yield* add(2, "outbound-failure~7");
      yield* add(3, "private handoff", true);
      yield* Effect.gen(function* () {
        const sync = yield* Sync.CosmohubCardSync;
        const changes = yield* sync.subscribeChanges;
        yield* sync.start;
        yield* PubSub.take(changes);
        yield* PubSub.take(changes);
        expect(sent).toHaveLength(2);
        expect(sent.join("")).not.toContain("private");
        expect(JSON.parse(sent[0]!)).toMatchObject({
          attachment_id: page.id,
          source_key: "t3:env:thread:1:a-html",
          created_at: Date.parse(page.createdAt) + 1000,
          title: "PolicyGate",
          thread_title: "",
        });
        expect((yield* sync.prepare)(thread, [page])).toMatchObject([
          { cardId: "CRD-1", tierOverride: "product", seenAt: 1 },
        ]);
        expect(yield* sync.setCardTierOverride({ cardId: "CRD-1", tierOverride: null })).toBe(true);
        yield* PubSub.take(changes);
        expect((yield* sync.prepare)(thread, [page])[0]?.tierOverride).toBeUndefined();
        emit("aside", 4);
        yield* PubSub.take(changes);
        expect((yield* sync.prepare)(thread, [page])[0]?.status).toBe("aside");
        expect((yield* store.getCardById("1"))?.revision).toBe(1);
        emit("dismissed", 5);
        yield* PubSub.take(changes);
        yield* change(1, "open", 1);
        yield* TestClock.adjust("1 minute");
        expect(yield* store.getCardById("1")).toMatchObject({
          status: "dismissed",
          revision: 2,
          hubSyncedRevision: 2,
        });
        expect(sent).toHaveLength(3);
        expect(yield* store.listUnsyncedCardsForHub()).toEqual([]);
        emit("open", 4);
        emit("reopened", 6);
        yield* PubSub.take(changes);
        expect(yield* store.getCardById("1")).toMatchObject({
          status: "open",
          revision: 3,
          hubUpdatedAt: 6,
          hubSyncedRevision: 3,
        });
        emit("answered", 7);
        yield* PubSub.take(changes);
        expect(yield* store.getCardById("1")).toMatchObject({
          status: "answered",
          revision: 4,
          hubSyncedRevision: 4,
        });
      }).pipe(Effect.scoped, Effect.provide(testLayer(client)));
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "reconciles an answer missed during restart without re-upserting or reopening the page",
  () =>
    Effect.gen(function* () {
      const { client, add, store, sent, rows } = yield* setup;
      yield* add(1);
      const run = Effect.gen(function* () {
        const sync = yield* Sync.CosmohubCardSync;
        const changes = yield* sync.subscribeChanges;
        yield* sync.start;
        yield* PubSub.take(changes);
      }).pipe(Effect.scoped, Effect.provide(testLayer(client)));
      yield* run;
      rows.set("CRD-1", "answered");
      yield* run;
      expect(yield* store.getCardById("1")).toMatchObject({
        status: "answered",
        revision: 2,
        hubSyncedRevision: 2,
      });
      expect(sent).toHaveLength(1);
      rows.set("CRD-1", "reopened");
      yield* run;
      expect(yield* store.getCardById("1")).toMatchObject({ status: "open", revision: 3 });
      expect(sent).toHaveLength(1);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "converges closed-to-closed transitions, 409 races, and 404 removals without polling loops",
  () =>
    Effect.gen(function* () {
      const { client, add, change, orchestrator, actions, store, missing, raceClosed } =
        yield* setup;
      yield* add(1);
      yield* add(2);
      yield* add(3);
      yield* Effect.gen(function* () {
        const sync = yield* Sync.CosmohubCardSync;
        const changes = yield* sync.subscribeChanges;
        yield* sync.start;
        for (let i = 0; i < 3; i++) yield* PubSub.take(changes);

        // Card 1 answered on hub, then thread deleted -> removing must converge without 409 loop
        yield* change(1, "answered");
        yield* TestClock.adjust(1001);
        yield* PubSub.take(changes);
        expect(actions).toContain("CRD-1 answered");

        // Card 2 locally answered while hub concurrently transitions to dismissed -> 409 re-read converges
        raceClosed.set("CRD-2", "dismissed");
        yield* change(2, "answered");
        yield* TestClock.adjust(1001);
        yield* PubSub.take(changes);
        expect(yield* store.getCardById("2")).toMatchObject({
          status: "answered",
          revision: 2,
          hubSyncedRevision: 2,
          hubStatus: "dismissed",
        });

        // Card 3 missing on hub (404) when thread deleted -> removing row is cleaned up
        missing.add("CRD-3");
        actions.length = 0;
        yield* orchestrator.dispatch({
          type: "thread.delete",
          threadId: thread.id,
          commandId: CommandId.make("del-closed"),
        });
        yield* TestClock.adjust("5 minutes");
        expect(actions).toEqual([]);
        expect(yield* store.getCardById("1")).toBeUndefined();
        expect(yield* store.getCardById("2")).toBeUndefined();
        expect(yield* store.getCardById("3")).toBeUndefined();
        expect(yield* store.listUnsyncedCardsForHub()).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(testLayer(client)));
    }).pipe(Effect.provide(layer)),
);

it.effect("reopens hub cards when thread.pin clears settled visibility", () =>
  Effect.gen(function* () {
    const { client, add, orchestrator, actions, store } = yield* setup;
    yield* add(1);
    yield* Effect.gen(function* () {
      const sync = yield* Sync.CosmohubCardSync;
      const changes = yield* sync.subscribeChanges;
      yield* sync.start;
      yield* PubSub.take(changes);
      yield* orchestrator.dispatch({
        type: "thread.settle",
        threadId: thread.id,
        commandId: CommandId.make("pin-settle"),
      });
      yield* TestClock.adjust(1001);
      yield* PubSub.take(changes);
      const settledRev = (yield* store.getCardById("1"))?.revision;
      yield* orchestrator.dispatch({
        type: "thread.settle",
        threadId: thread.id,
        commandId: CommandId.make("pin-settle-again"),
      });
      expect((yield* store.getCardById("1"))?.revision).toBe(settledRev);
      yield* orchestrator.dispatch({
        type: "thread.pin",
        threadId: thread.id,
        commandId: CommandId.make("pin-reopen"),
      });
      yield* TestClock.adjust(1001);
      yield* PubSub.take(changes);
      expect(actions).toEqual(["CRD-1 dismissed", "CRD-1 reopened"]);
      expect(yield* store.listUnsyncedCardsForHub()).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(testLayer(client)));
  }).pipe(Effect.provide(layer)),
);
