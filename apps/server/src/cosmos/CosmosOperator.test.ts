// oxlint-disable effecttsgo/node-builtin-import -- A real HTTP server stands in for Boxer.
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { CosmosOperatorInput } from "@t3tools/contracts/cosmosConsole";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { parseCosmosConsole } from "./CosmosConsole.ts";
import {
  boxerTarget,
  postOperatorInput,
  readBoxerAnswer,
  readCosmosView,
  resolveT3User,
  writeCosmosView,
} from "./CosmosOperator.ts";

const console = Option.getOrThrow(
  parseCosmosConsole(`hq_url = "https://hq.example.com"\n[operator.tao]\nactor = "founder-tao"`),
);

const note: CosmosOperatorInput = {
  kind: "note",
  actorId: "founder-tao",
  t3ThreadId: "thread-1",
  itemId: "item-1",
  at: 1797156000000,
  text: "Call Mark before Friday",
  signature: "c2lnbmF0dXJl",
};

describe("resolveT3User", () => {
  const operators = console.operators;
  it("takes an operator subject, else the owner for a full session, else none", () => {
    const full = ["settings:write" as const];
    assert.equal(
      resolveT3User({ session: { subject: "tao", scopes: [] }, operators, ownerUser: "x" }),
      "tao",
    );
    assert.equal(
      resolveT3User({
        session: { subject: "one-time-token", scopes: full },
        operators,
        ownerUser: "Tao",
      }),
      "tao",
    );
    assert.isNull(
      resolveT3User({
        session: { subject: "one-time-token", scopes: [] },
        operators,
        ownerUser: "tao",
      }),
    );
    assert.isNull(
      resolveT3User({
        session: { subject: "one-time-token", scopes: full },
        operators,
        ownerUser: "Not A User",
      }),
    );
  });
});

describe("readBoxerAnswer", () => {
  it("maps each Boxer answer to the composer result", () => {
    assert.deepEqual(
      readBoxerAnswer(202, { _tag: "noted", projectSlug: "p", runId: "r", delivered: true }),
      { _tag: "noted", projectSlug: "p", runId: "r", delivered: true },
    );
    assert.deepEqual(
      readBoxerAnswer(202, { _tag: "cancelled", projectSlug: "p", runId: "r", leaseHeld: false }),
      { _tag: "cancelled", projectSlug: "p", runId: "r", leaseHeld: false },
    );
    assert.deepEqual(readBoxerAnswer(403, { refusal: "signature", reason: "Bad signature" }), {
      _tag: "refused",
      status: 403,
      refusal: "signature",
      reason: "Bad signature",
    });
    assert.equal(readBoxerAnswer(500, null)._tag, "refused");
  });

  it("reads an http origin or a unix socket", () => {
    assert.deepEqual(boxerTarget("http://127.0.0.1:7781"), {
      url: "http://127.0.0.1:7781/t3/operator-input",
    });
    assert.deepEqual(boxerTarget("unix:/run/cosmos/boxer.sock"), {
      url: "http://boxer/t3/operator-input",
      socketPath: "/run/cosmos/boxer.sock",
    });
  });
});

const withBoxer = <A, E, R>(
  answer: { readonly status: number; readonly body: unknown },
  run: (base: string, posts: Array<unknown>) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const posts: Array<unknown> = [];
      const server = NodeHttp.createServer((request, response) => {
        let text = "";
        request.on("data", (chunk) => (text += chunk));
        request.on("end", () => {
          posts.push({ method: request.method, url: request.url, body: JSON.parse(text) });
          response.writeHead(answer.status, { "content-type": "application/json" });
          response.end(JSON.stringify(answer.body));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      return { server, posts, base: `http://127.0.0.1:${port}` };
    }),
    ({ base, posts }) => run(base, posts),
    ({ server }) =>
      Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
  );

const withBoxerUrl = (base: string) =>
  Effect.provideService(
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromUnknown({ COSMOS_BOXER_URL: base }),
  );

describe("postOperatorInput", () => {
  it.effect("posts one signed note with the server's T3 user and reads the answer", () =>
    withBoxer(
      { status: 202, body: { _tag: "noted", projectSlug: "p", runId: "r", delivered: false } },
      (base, posts) =>
        Effect.gen(function* () {
          const result = yield* postOperatorInput({
            console,
            t3User: "tao",
            boundThread: true,
            request: note,
          }).pipe(withBoxerUrl(base));
          assert.deepEqual(result, {
            _tag: "noted",
            projectSlug: "p",
            runId: "r",
            delivered: false,
          });
          assert.deepEqual(posts, [
            {
              method: "POST",
              url: "/t3/operator-input",
              body: {
                _tag: "note",
                t3User: "tao",
                actorId: "founder-tao",
                t3ThreadId: "thread-1",
                itemId: "item-1",
                at: 1797156000000,
                text: "Call Mark before Friday",
                signature: "c2lnbmF0dXJl",
              },
            },
          ]);
        }),
    ),
  );

  it.effect("refuses before any post for a foreign Actor or a thread outside CosmOS", () =>
    withBoxer({ status: 202, body: {} }, (base, posts) =>
      Effect.gen(function* () {
        const mismatch = yield* postOperatorInput({
          console,
          t3User: "tao",
          boundThread: true,
          request: { ...note, actorId: "someone-else" },
        }).pipe(withBoxerUrl(base));
        const outside = yield* postOperatorInput({
          console,
          t3User: "tao",
          boundThread: false,
          request: note,
        }).pipe(withBoxerUrl(base));
        assert.equal(mismatch._tag === "refused" && mismatch.refusal, "actorMismatch");
        assert.equal(outside._tag === "refused" && outside.refusal, "notCosmos");
        assert.deepEqual(posts, []);
      }),
    ),
  );

  it.effect("marks the input unreachable when Boxer does not answer", () =>
    Effect.gen(function* () {
      const result = yield* postOperatorInput({
        console,
        t3User: "tao",
        boundThread: true,
        request: { ...note, kind: "interrupt" },
      }).pipe(withBoxerUrl("http://127.0.0.1:1"));
      assert.equal(result._tag, "unreachable");
    }),
  );
});

describe("cosmos view", () => {
  it.effect("keeps one view per T3 user", () =>
    Effect.gen(function* () {
      const stateDir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cosmos-view-")),
      );
      yield* writeCosmosView(stateDir, "tao", {
        filter: { kind: "organization", id: "cosmos" },
        grouping: "organization-project",
      });
      yield* writeCosmosView(stateDir, "anna", { filter: { kind: "all" }, grouping: "none" });
      const tao = yield* readCosmosView(stateDir, "tao");
      assert.deepEqual(Option.getOrNull(tao), {
        filter: { kind: "organization", id: "cosmos" },
        grouping: "organization-project",
      });
      assert.isTrue(Option.isNone(yield* readCosmosView(stateDir, "nobody")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
