import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Serve actual HTTP and SSE frames on loopback.
import * as NodeHttp from "node:http";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sync from "./CosmohubCardSync.ts";

const thread = { id: ThreadId.make("thread:1"), title: "coop FP" };
const page = {
  id: "a-html",
  name: "gate--outbound~7",
  kind: "blocker",
  ticketId: "FP-12",
  title: "private draft",
  createdAt: "2026-12-29T12:00:00Z",
} as const;

const testLayer = (url?: string) =>
  Sync.layer.pipe(
    Layer.provide(NodeServices.layer),
    Layer.provide(FetchHttpClient.layer),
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
          ...(url ? { COSMOHUB_URL: url, COSMOHUB_TOKEN: "test" } : {}),
        }),
      ),
    ),
  );

it.live("keeps local priority without config and on a refused connection", () =>
  Effect.forEach(
    [undefined, "http://127.0.0.1:1"],
    (url) =>
      Effect.gen(function* () {
        const sync = yield* Sync.CosmohubCardSync;
        const enrich = yield* sync.prepare;
        expect(enrich(thread, [page])).toEqual([{ ...page, tier: "client" }]);
        expect(yield* sync.syncCardState({ cardId: "CRD-1", action: "seen" })).toBe(false);
      }).pipe(Effect.provide(testLayer(url))),
    { discard: true },
  ),
);

it.live("upserts only metadata once, follows SSE and syncs local state and priority", () =>
  Effect.gen(function* () {
    const sent: string[] = [];
    let row = {
      card_id: "CRD-7",
      source_key: "t3:env:thread:1:a-html",
      tier_override: "product",
      status: "aside",
      seen_at: 1,
    };
    const stream = Promise.withResolvers<NodeHttp.ServerResponse>();
    const url = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const server = NodeHttp.createServer((req, res) => {
          if (req.headers.authorization !== "Bearer test") {
            res.writeHead(401).end();
            return;
          }
          if (req.url === "/api/v1/cards/stream") {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.flushHeaders();
            stream.resolve(res);
            return;
          }
          if (req.method === "GET" && req.url === "/api/v1/cards/CRD-7") {
            res.end(JSON.stringify({ card: row, events: [] }));
            return;
          }
          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", () => {
            sent.push(req.method + " " + req.url + " " + body);
            if (req.url?.endsWith("/tier")) row = { ...row, tier_override: "" };
            if (req.url?.endsWith("/state")) row = { ...row, status: "open" };
            res.end(JSON.stringify(row));
          });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        return {
          server,
          url: "http://127.0.0.1:" + (typeof address === "object" && address?.port),
        };
      }),
      ({ server }) =>
        Effect.sync(() => {
          server.close();
          server.closeAllConnections();
        }),
    );
    yield* Effect.gen(function* () {
      const sync = yield* Sync.CosmohubCardSync;
      const changes = yield* sync.subscribeChanges;
      const enrich = yield* sync.prepare;
      const cards = () => enrich(thread, [page]);
      cards();
      cards();
      expect(yield* PubSub.take(changes)).toBe(thread.id);
      expect(cards()).toMatchObject([
        { cardId: "CRD-7", status: "aside", tierOverride: "product", seenAt: 1 },
      ]);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("PUT /api/v1/cards/upsert");
      expect(sent[0]).toContain('"source_key":"t3:env:thread:1:a-html"');
      expect(sent[0]).not.toContain("private draft");
      const sse = yield* Effect.promise(() => stream.promise);
      row = { ...row, status: "answered" };
      sse.write("event: card_state\ndata: " + JSON.stringify(row) + "\n\n");
      yield* PubSub.take(changes);
      expect(cards()).toEqual([]);
      expect(yield* sync.syncCardState({ cardId: "CRD-7", action: "reopened" })).toBe(true);
      expect(cards()).toMatchObject([{ status: "open" }]);
      expect(yield* sync.setCardTierOverride({ cardId: "CRD-7", tierOverride: null })).toBe(true);
      expect(cards()[0]?.tierOverride).toBeUndefined();
      expect(sent[1]).toContain('POST /api/v1/cards/CRD-7/state {"action":"reopened"');
      expect(sent[2]).toContain('POST /api/v1/cards/CRD-7/tier {"tier_override":""');
      yield* PubSub.take(changes);
      yield* PubSub.take(changes);
      sse.end();
      row = { ...row, status: "dismissed" };
      yield* PubSub.take(changes);
      expect(cards()).toEqual([]);
      expect(sent).toHaveLength(3);
      sync.forgetThread(thread.id);
      expect(yield* sync.activeThreads).toEqual([]);
      expect(yield* sync.syncCardState({ cardId: "CRD-7", action: "reopened" })).toBe(true);
    }).pipe(Effect.provide(testLayer(url.url)));
  }).pipe(Effect.scoped),
);

it.live(
  "auto-dismisses open remote cards when a thread is forgotten, except departed handoffs",
  () =>
    Effect.gen(function* () {
      const sent: string[] = [];
      let dismissFailuresRemaining = 1;
      const dismissed = Promise.withResolvers<void>();
      const url = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const server = NodeHttp.createServer((req, res) => {
            if (req.url === "/api/v1/cards/stream") {
              res.writeHead(200, { "Content-Type": "text/event-stream" });
              res.flushHeaders();
              return;
            }
            let body = "";
            req.on("data", (chunk) => (body += chunk));
            req.on("end", () => {
              sent.push(req.method + " " + req.url + " " + body);
              if (req.url === "/api/v1/cards/upsert") {
                const parsed = JSON.parse(body) as { source_key: string };
                const cardId = parsed.source_key.endsWith(":a-html") ? "CRD-10" : "CRD-11";
                res.end(
                  JSON.stringify({
                    card_id: cardId,
                    source_key: parsed.source_key,
                    status: "open",
                    updated_at: 1,
                  }),
                );
                return;
              }
              if (req.url === "/api/v1/cards/CRD-10/state" && body.includes('"dismissed"')) {
                if (dismissFailuresRemaining > 0) {
                  dismissFailuresRemaining -= 1;
                  res.writeHead(503).end("retry");
                  return;
                }
                dismissed.resolve();
              }
              res.end(
                JSON.stringify({
                  card_id: "CRD-10",
                  status: body.includes('"dismissed"') ? "dismissed" : "open",
                  updated_at: body.includes('"dismissed"') ? 3 : 2,
                }),
              );
            });
          });
          await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
          const address = server.address();
          return {
            server,
            url: "http://127.0.0.1:" + (typeof address === "object" && address?.port),
          };
        }),
        ({ server }) =>
          Effect.sync(() => {
            server.close();
            server.closeAllConnections();
          }),
      );
      const thread2 = { id: ThreadId.make("thread:2"), title: "departed" };
      const page2 = { ...page, id: "b-html" } as const;
      yield* Effect.gen(function* () {
        const sync = yield* Sync.CosmohubCardSync;
        const changes = yield* sync.subscribeChanges;
        const enrich = yield* sync.prepare;
        enrich(thread, [page]);
        enrich(thread2, [page2]);
        yield* PubSub.take(changes);
        yield* PubSub.take(changes);

        // Departed thread forgets locally without dismissing in Cosmohub.
        sync.forgetThread(thread2.id, false);
        // Settled/closed thread auto-dismisses its open remote card after grace; `seen` must not cancel it.
        sync.forgetThread(thread.id, true);
        expect(yield* sync.syncCardState({ cardId: "CRD-10", action: "seen" })).toBe(true);
        yield* Effect.promise(() => dismissed.promise);
        expect(
          sent.some(
            (entry) =>
              entry.includes("POST /api/v1/cards/CRD-10/state") &&
              entry.includes('"action":"dismissed"'),
          ),
        ).toBe(true);
        expect(sent.some((entry) => entry.includes("CRD-11/state"))).toBe(false);
      }).pipe(Effect.provide(testLayer(url.url)), Effect.provideService(Sync.CloseGraceMs, 30));
    }).pipe(Effect.scoped),
);
