// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, t3code/no-manual-effect-runtime-in-tests, t3code/no-wall-clock-in-tests -- bun:test runner executes Effect via ManagedRuntime
import { Database } from "bun:sqlite";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { DeskBridge } from "./bridge.ts";
import type { DeskConfig } from "./config.ts";
import { ElevenLabsClient } from "./elevenLabs.ts";
import { BridgeError, T3SendError } from "./errors.ts";
import { OptimusCli } from "./optimusCli.ts";
import { ActionStore, makeActionStoreLive } from "./store.ts";
import { makeT3DbLive } from "./t3Db.ts";
import { T3Sender } from "./t3Send.ts";
import { makeVoiceServiceLive, VoiceService } from "./voiceService.ts";

const P = "orchestration_v2_projection_";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function setupHarness(overrides?: {
  bridgeDown?: boolean;
  sendImpl?: (threadId: string, text: string) => Effect.Effect<{ messageId: string }, T3SendError>;
}) {
  const root = NodeFS.mkdtempSync("/tmp/voice-svc-test-");
  tempDirs.push(root);
  const configPath = NodePath.join(root, "config.json");
  const deskConfig: DeskConfig = {
    voice: {
      testThread: "t-test",
      optimusThread: "t-live",
      voices: [{ id: "uk1", name: "Олег", note: "теплий" }],
      englishVoice: "en1",
      agentId: "agent_1",
    },
    optimus: { environmentId: "env-mac", threadId: "t-live" },
    environments: [
      { id: "env-mac", label: "Mac" },
      { id: "env-box", label: "cosmobox" },
    ],
  };
  NodeFS.writeFileSync(configPath, JSON.stringify(deskConfig));

  const db = new Database(NodePath.join(root, "statev2.sqlite"));
  db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE ${P}threads (thread_id TEXT PRIMARY KEY, project_id, title, updated_at, archived_at, deleted_at, payload_json);
CREATE TABLE ${P}runs (run_id TEXT PRIMARY KEY, thread_id, ordinal INTEGER, status, completed_at, payload_json);
CREATE TABLE ${P}messages (message_id TEXT PRIMARY KEY, thread_id, run_id, role, streaming INTEGER DEFAULT 0, created_at, payload_json);
CREATE TABLE ${P}turn_items (turn_item_id TEXT PRIMARY KEY, thread_id, run_id, ordinal INTEGER, type, status, payload_json);
CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title);
INSERT INTO projection_projects VALUES ('p', 'MyRemotely');`);
  db.close();

  const sent: Array<{ threadId: string; text: string }> = [];
  const deps = Layer.mergeAll(
    Layer.succeed(OptimusCli, {
      run: () => Effect.succeed(""),
      projects: () =>
        Effect.succeed(
          "COOPS (write to the coop's thread)\ncoop SALES — MyRemotely Sales; tickets SALES; repos -\n    thread far1  environment env-box\n",
        ),
      open: () => Effect.succeed("0 wait for Tao, 0 open"),
      find: () => Effect.succeed("0 found"),
      threads: (p) => Effect.succeed(`Threads of ${p}`),
      coops: () =>
        Effect.succeed([
          {
            title: "coop SALES",
            name: "MyRemotely Sales",
            threadId: "far1",
            environmentId: "env-box",
            isLocal: false,
          },
        ]),
    }),
    Layer.succeed(DeskBridge, {
      getCards: () =>
        overrides?.bridgeDown
          ? Effect.fail(new BridgeError({ path: "/cards", message: "down" }))
          : Effect.succeed({
              cards: [
                {
                  kind: "decision",
                  title: "Задеплоїти?",
                  threadTitle: "Реліз",
                  environmentLabel: "Mac",
                  createdAt: new Date().toISOString(),
                },
              ],
              environments: [
                { label: "Mac", online: true },
                { label: "cosmobox", online: false },
              ],
            }),
      findRemote: () =>
        overrides?.bridgeDown
          ? Effect.fail(new BridgeError({ path: "/remote/find", message: "down" }))
          : Effect.succeed([]),
      readRemoteThread: () =>
        overrides?.bridgeDown
          ? Effect.fail(new BridgeError({ path: "/remote/thread", message: "down" }))
          : Effect.succeed([]),
    }),
    makeT3DbLive({ t3Home: root }),
    Layer.succeed(T3Sender, {
      send: (threadId, text) =>
        overrides?.sendImpl
          ? overrides.sendImpl(threadId, text)
          : Effect.sync(() => {
              sent.push({ threadId, text });
              return { messageId: `m${sent.length}` };
            }),
    }),
    Layer.succeed(ElevenLabsClient, {
      request: (_method, path) =>
        Effect.succeed(
          path.startsWith("conversation/token") ? { token: "tok_123" } : { status: "done" },
        ),
    }),
    makeActionStoreLive({ stateDir: root }),
  );

  const runtime = ManagedRuntime.make(
    Layer.provideMerge(
      makeVoiceServiceLive({
        deskConfig,
        configPath,
        timing: {
          graceSeconds: 0,
          pollEndedMs: 0,
          pollActiveMs: 0,
          summaryRetryDelaysMs: [5, null],
        },
      }),
      deps,
    ),
  );
  return { root, runtime, sent };
}

describe("VoiceService flows", () => {
  test("openCards formats bridge cards + offline warning, and falls back to macCards when bridge is down", async () => {
    const h1 = setupHarness();
    const liveCards = await h1.runtime.runPromise(
      Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.openCards())),
    );
    expect(liveCards).toContain("Усього 1.");
    expect(liveCards).toContain("[рішення] «Задеплоїти?»");
    expect(liveCards).toContain("cosmobox зараз не відповідає");
    await h1.runtime.dispose();

    const h2 = setupHarness({ bridgeDown: true });
    const fallback = await h2.runtime.runPromise(
      Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.openCards())),
    );
    expect(fallback).toStartWith("Лише цей Mac, список може бути неточний.");
    expect(fallback).toContain("Жодної.");
    await h2.runtime.dispose();
  });

  test("propose supports twin dedup, replaces on draft, immediate now-mode dispatch, and cancel", async () => {
    const h = setupHarness();
    const r1 = await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) =>
          v.propose({
            text: "Перевірити оплату Stripe",
            certainty: "command",
            mode: "confirm",
            callId: "c1",
          }),
        ),
      ),
    );
    expect(r1).toContain("у чернетках");

    // Duplicate proposal in same call is deduplicated
    const dup = await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) =>
          v.propose({
            text: "перевірити оплату stripe!",
            certainty: "command",
            mode: "confirm",
            callId: "c1",
          }),
        ),
      ),
    );
    expect(dup).toContain("Ця дія вже є в списку");

    const [draft] = await h.runtime.runPromise(
      Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.listActions())),
    );
    expect(draft).toBeDefined();

    // Update draft via replaces
    const replaced = await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) =>
          v.propose({
            text: "Перевірити оплату Stripe на staging",
            certainty: "command",
            mode: "confirm",
            callId: "c1",
            replaces: draft!.id,
          }),
        ),
      ),
    );
    expect(replaced).toContain(draft!.id);

    // Cancel draft
    const cancelled = await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.cancel({ id: draft!.id }))),
    );
    expect(cancelled).toContain("прибрано");

    // Direct command in mode=now dispatches immediately
    const immediate = await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) =>
          v.propose({
            text: "Перевірити білд MyRemotely",
            certainty: "command",
            mode: "now",
            target: "live",
            callId: "c1",
            phrase: 2,
            heardTao: true,
            last: "Перевір білд MyRemotely",
            utterance: "Перевір білд MyRemotely",
            agoMs: 0,
          }),
        ),
      ),
    );
    expect(immediate).toContain("надіслано");
    await Bun.sleep(50);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.threadId).toBe("t-live");
    await h.runtime.dispose();
  });

  test("confirm supports 'обидві' for exactly two drafts and button confirmation", async () => {
    const h = setupHarness();
    await h.runtime.runPromise(
      Effect.gen(function* () {
        const svc = yield* VoiceService;
        yield* svc.propose({
          text: "Перевірити тести",
          certainty: "command",
          mode: "confirm",
          callId: "c2",
        });
        yield* svc.propose({
          text: "Оновити документацію",
          certainty: "command",
          mode: "confirm",
          callId: "c2",
        });
      }),
    );
    await Bun.sleep(20);
    const [a1, a2] = await h.runtime.runPromise(
      Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.listActions())),
    );
    const c1 = await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) =>
          v.confirm({
            id: a1!.id,
            utterance: "Так, роби обидві",
            callId: "c2",
            phrase: 7,
            agoMs: 0,
          }),
        ),
      ),
    );
    const c2 = await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) =>
          v.confirm({
            id: a2!.id,
            utterance: "Так, роби обидві",
            callId: "c2",
            phrase: 7,
            agoMs: 0,
          }),
        ),
      ),
    );
    expect(c1).toContain("надіслано");
    expect(c2).toContain("надіслано");
    await Bun.sleep(50);
    expect(h.sent).toHaveLength(2);
    await h.runtime.dispose();
  });

  test("dispatch records timeout vs failure reply accurately", async () => {
    const h = setupHarness({
      sendImpl: () => Effect.fail(new T3SendError({ timedOut: true, message: "timed out" })),
    });
    await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) =>
          v.propose({
            text: "Запустити тест",
            certainty: "command",
            mode: "confirm",
            callId: "c3",
          }),
        ),
      ),
    );
    const [a] = await h.runtime.runPromise(
      Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.listActions())),
    );
    await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) => v.confirm({ id: a!.id, via: "button", target: "test" })),
      ),
    );
    await Bun.sleep(50);
    const updated = await h.runtime.runPromise(
      Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.getAction(a!.id))),
    );
    expect(updated?.status).toBe("failed");
    expect(updated?.reply).toContain("90 секунд");
    await h.runtime.dispose();
  });

  test("callStart mints token and builds snapshot", async () => {
    const h = setupHarness();
    const started = await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.callStart())),
    );
    expect(started.token).toBe("tok_123");
    expect(started.callId).toHaveLength(8);
    expect(started.snapshot).toContain("## Картки, що чекають на Тао");
    expect(started.snapshot).toContain("## Проєкти і coop");
    await h.runtime.dispose();
  });
});
