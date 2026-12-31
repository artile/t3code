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
import { isConfirmedT3Refusal, makeT3SenderLive, T3Sender, type T3SendResult } from "./t3Send.ts";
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
  sendImpl?: (threadId: string, text: string) => Effect.Effect<T3SendResult, T3SendError>;
  elevenImpl?: (method: string, path: string) => Record<string, unknown>;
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
      request: (method, path) =>
        Effect.sync(() =>
          overrides?.elevenImpl
            ? overrides.elevenImpl(method, path)
            : path.startsWith("conversation/token")
              ? { token: "tok_123" }
              : { status: "done" },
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
      sendImpl: () =>
        Effect.fail(new T3SendError({ timedOut: true, retryable: false, message: "timed out" })),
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

  test("t3Send accepts delivery=answered without retrying summary and forbids retry on ambiguous exit-0 output", async () => {
    const root = NodeFS.mkdtempSync("/tmp/voice-t3send-");
    tempDirs.push(root);
    const fakeT3Answered = NodePath.join(root, "t3-answered");
    const countFile = NodePath.join(root, "count");
    NodeFS.writeFileSync(
      fakeT3Answered,
      `#!/bin/sh
echo x >> "${countFile}"
echo '{"threadId":"t-test","requestId":"req-1","delivery":"answered"}'
`,
      { mode: 0o755 },
    );

    const answeredOut = await Effect.runPromise(
      Effect.service(T3Sender).pipe(
        Effect.flatMap((s) => s.send("t-test", "summary text")),
        Effect.provide(makeT3SenderLive({ stateDir: root, t3Bin: fakeT3Answered })),
      ),
    );
    expect(answeredOut.delivery).toBe("answered");

    // Verify summarize sends once when T3 CLI responds with delivery=answered
    let sendCalls = 0;
    const hAnswered = setupHarness({
      elevenImpl: () => ({
        status: "done",
        agent_id: "agent_1",
        transcript: [{ role: "user", message: "Привіт" }],
        analysis: { transcript_summary: "Короткий підсумок." },
      }),
      sendImpl: () =>
        Effect.sync(() => {
          sendCalls += 1;
          return { delivery: "answered" as const, threadId: "t-test", requestId: "req-1" };
        }),
    });
    await hAnswered.runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* ActionStore;
        yield* store.upsertCall("conv_ans", () => ({
          call: "ans",
          ended: true,
          since: Date.now() / 1000,
          target: "test",
        }));
        const svc = yield* VoiceService;
        yield* svc.summarize("conv_ans");
      }),
    );
    expect(sendCalls).toBe(1);
    await hAnswered.runtime.dispose();

    // Verify exit-0 with unknown JSON sets retryable=false so summarize never double-sends
    const fakeT3Unknown = NodePath.join(root, "t3-unknown");
    NodeFS.writeFileSync(fakeT3Unknown, `#!/bin/sh\necho '{"weird":true}'\n`, { mode: 0o755 });
    const unknownRes = await Effect.runPromise(
      Effect.service(T3Sender).pipe(
        Effect.flatMap((s) => s.send("t-test", "summary")),
        Effect.result,
        Effect.provide(makeT3SenderLive({ stateDir: root, t3Bin: fakeT3Unknown })),
      ),
    );
    expect(unknownRes._tag).toBe("Failure");
    if (unknownRes._tag === "Failure") {
      expect(unknownRes.failure.retryable).toBe(false);
    }

    let ambiguousCalls = 0;
    const hAmbiguous = setupHarness({
      elevenImpl: () => ({
        status: "done",
        agent_id: "agent_1",
        transcript: [{ role: "user", message: "Привіт" }],
        analysis: { transcript_summary: "Короткий підсумок." },
      }),
      sendImpl: () => {
        ambiguousCalls += 1;
        return Effect.fail(
          new T3SendError({ timedOut: false, retryable: false, message: "unknown exit-0 json" }),
        );
      },
    });
    await hAmbiguous.runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* ActionStore;
        yield* store.upsertCall("conv_amb", () => ({
          call: "amb",
          ended: true,
          since: Date.now() / 1000,
          target: "test",
        }));
        const svc = yield* VoiceService;
        yield* svc.summarize("conv_amb");
      }),
    );
    expect(ambiguousCalls).toBe(1);
    await hAmbiguous.runtime.dispose();

    // Verify exec sleep timeout in live T3Sender always reports timedOut=true, retryable=false (no Promise.race loss)
    const fakeT3Slow = NodePath.join(root, "t3-slow");
    const slowCountFile = NodePath.join(root, "slow-count");
    NodeFS.writeFileSync(fakeT3Slow, `#!/bin/sh\necho x >> "${slowCountFile}"\nexec sleep 5\n`, {
      mode: 0o755,
    });
    const slowLayer = makeT3SenderLive({ stateDir: root, t3Bin: fakeT3Slow, timeoutMs: 80 });
    for (let i = 0; i < 4; i++) {
      const slowRes = await Effect.runPromise(
        Effect.service(T3Sender).pipe(
          Effect.flatMap((s) => s.send("t-test", "summary")),
          Effect.result,
          Effect.provide(slowLayer),
        ),
      );
      expect(slowRes._tag).toBe("Failure");
      if (slowRes._tag === "Failure") {
        expect(slowRes.failure.timedOut).toBe(true);
        expect(slowRes.failure.retryable).toBe(false);
      }
    }

    // Verify delivery=answered on action dispatch marks action terminal "done" (not stuck in "sent")
    const hActionAnswered = setupHarness({
      sendImpl: () =>
        Effect.succeed({ delivery: "answered" as const, threadId: "t-test", requestId: "req-2" }),
    });
    await hActionAnswered.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) =>
          v.propose({
            text: "Підтвердити питання",
            certainty: "command",
            mode: "confirm",
            callId: "c-ans",
          }),
        ),
      ),
    );
    const [ansAction] = await hActionAnswered.runtime.runPromise(
      Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.listActions())),
    );
    await hActionAnswered.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) => v.confirm({ id: ansAction!.id, via: "button", target: "test" })),
      ),
    );
    await Bun.sleep(50);
    const ansAfter = await hActionAnswered.runtime.runPromise(
      Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.getAction(ansAction!.id))),
    );
    expect(ansAfter?.status).toBe("done");
    expect(ansAfter?.reply).toContain("Відповідь передано");
    await hActionAnswered.runtime.dispose();

    // Verify summarize aborts BEFORE sending if persisting sending=true fails with StoreError
    let sendWhenUnwritable = 0;
    const hUnwritable = setupHarness({
      elevenImpl: () => ({
        status: "done",
        agent_id: "agent_1",
        transcript: [{ role: "user", message: "Привіт" }],
        analysis: { transcript_summary: "Короткий підсумок." },
      }),
      sendImpl: () =>
        Effect.sync(() => {
          sendWhenUnwritable += 1;
          return { messageId: "m-should-not-send" };
        }),
    });
    await hUnwritable.runtime.runPromise(
      Effect.service(ActionStore).pipe(
        Effect.flatMap((store) =>
          store.upsertCall("conv_ro", () => ({
            call: "ro",
            ended: true,
            since: Date.now() / 1000,
            target: "test",
          })),
        ),
      ),
    );
    // Block calls.json.new so patchCall({ sending: true }) fails with StoreError
    NodeFS.mkdirSync(NodePath.join(hUnwritable.root, "calls.json.new"));
    await hUnwritable.runtime.runPromise(
      Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.summarize("conv_ro"))),
    );
    expect(sendWhenUnwritable).toBe(0);
    await hUnwritable.runtime.dispose();

    // Verify unexpected t3_thread_send result (exit 1) is NOT retried by summarize, while confirmed refusal IS retried
    expect(
      isConfirmedT3Refusal(
        "The server sent an unexpected t3_thread_send result. Update the t3 CLI to match the server.",
      ),
    ).toBe(false);
    expect(
      isConfirmedT3Refusal("No running T3 Code server uses /tmp/t3. Start T3 Code, then retry."),
    ).toBe(true);
    expect(isConfirmedT3Refusal("Could not reach the T3 Code server. socket hang up")).toBe(false);
    expect(
      isConfirmedT3Refusal(
        "Could not reach the T3 Code server at http://127.0.0.1:3773. T3 Code MCP tools/call failed.",
      ),
    ).toBe(false);
    expect(
      isConfirmedT3Refusal(
        "Could not reach the T3 Code server at http://127.0.0.1:3773. terminated",
      ),
    ).toBe(false);
    expect(
      isConfirmedT3Refusal(
        "Could not reach the T3 Code server at http://127.0.0.1:3773. fetch failed",
      ),
    ).toBe(false);
    expect(
      isConfirmedT3Refusal(
        "Could not reach the T3 Code server at http://127.0.0.1:3773. connect ECONNREFUSED",
      ),
    ).toBe(true);
    expect(isConfirmedT3Refusal("")).toBe(false);

    // Lost MCP response (exit 1 with "Could not reach ... tools/call failed") must NOT be retried
    const fakeT3LostMcp = NodePath.join(root, "t3-lost-mcp");
    const lostMcpLog = NodePath.join(root, "lost-mcp-calls");
    NodeFS.writeFileSync(
      fakeT3LostMcp,
      `#!/bin/sh
echo x >> "${lostMcpLog}"
echo "Could not reach the T3 Code server at http://127.0.0.1:3773. T3 Code MCP tools/call failed." >&2
exit 1
`,
      { mode: 0o755 },
    );
    const liveLostMcpSender = makeT3SenderLive({ stateDir: root, t3Bin: fakeT3LostMcp });
    const hLostMcp = setupHarness({
      elevenImpl: () => ({
        status: "done",
        agent_id: "agent_1",
        transcript: [{ role: "user", message: "Привіт" }],
        analysis: { transcript_summary: "Короткий підсумок." },
      }),
      sendImpl: (threadId, text) =>
        Effect.service(T3Sender).pipe(
          Effect.flatMap((s) => s.send(threadId, text)),
          Effect.provide(liveLostMcpSender),
        ),
    });
    await hLostMcp.runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* ActionStore;
        yield* store.upsertCall("conv_lostmcp", () => ({
          call: "lostmcp",
          ended: true,
          since: Date.now() / 1000,
          target: "test",
        }));
        const svc = yield* VoiceService;
        yield* svc.summarize("conv_lostmcp");
      }),
    );
    expect(NodeFS.readFileSync(lostMcpLog, "utf8").trim().split("\n")).toHaveLength(1);
    await hLostMcp.runtime.dispose();

    const fakeT3Unexpected = NodePath.join(root, "t3-unexpected");
    const unexpectedLog = NodePath.join(root, "unexpected-calls");
    NodeFS.writeFileSync(
      fakeT3Unexpected,
      `#!/bin/sh
echo x >> "${unexpectedLog}"
echo "The server sent an unexpected t3_thread_send result. Update the t3 CLI to match the server." >&2
exit 1
`,
      { mode: 0o755 },
    );
    const liveUnexpectedSender = makeT3SenderLive({ stateDir: root, t3Bin: fakeT3Unexpected });
    const hUnexpected = setupHarness({
      elevenImpl: () => ({
        status: "done",
        agent_id: "agent_1",
        transcript: [{ role: "user", message: "Привіт" }],
        analysis: { transcript_summary: "Короткий підсумок." },
      }),
      sendImpl: (threadId, text) =>
        Effect.service(T3Sender).pipe(
          Effect.flatMap((s) => s.send(threadId, text)),
          Effect.provide(liveUnexpectedSender),
        ),
    });
    await hUnexpected.runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* ActionStore;
        yield* store.upsertCall("conv_unexp", () => ({
          call: "unexp",
          ended: true,
          since: Date.now() / 1000,
          target: "test",
        }));
        const svc = yield* VoiceService;
        yield* svc.summarize("conv_unexp");
      }),
    );
    expect(NodeFS.readFileSync(unexpectedLog, "utf8").trim().split("\n")).toHaveLength(1);
    await hUnexpected.runtime.dispose();

    const fakeT3Flaky = NodePath.join(root, "t3-flaky-refusal");
    const flakyLog = NodePath.join(root, "flaky-calls");
    NodeFS.writeFileSync(
      fakeT3Flaky,
      `#!/bin/sh
echo x >> "${flakyLog}"
if [ "$(wc -l < "${flakyLog}")" -eq 1 ]; then
  echo "No running T3 Code server uses /tmp/t3. Start T3 Code, then retry." >&2
  exit 1
fi
echo '{"messageId":"m-retry-ok"}'
`,
      { mode: 0o755 },
    );
    const liveFlakySender = makeT3SenderLive({ stateDir: root, t3Bin: fakeT3Flaky });
    const hFlaky = setupHarness({
      elevenImpl: () => ({
        status: "done",
        agent_id: "agent_1",
        transcript: [{ role: "user", message: "Привіт" }],
        analysis: { transcript_summary: "Короткий підсумок." },
      }),
      sendImpl: (threadId, text) =>
        Effect.service(T3Sender).pipe(
          Effect.flatMap((s) => s.send(threadId, text)),
          Effect.provide(liveFlakySender),
        ),
    });
    await hFlaky.runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* ActionStore;
        yield* store.upsertCall("conv_flaky", () => ({
          call: "flaky",
          ended: true,
          since: Date.now() / 1000,
          target: "test",
        }));
        const svc = yield* VoiceService;
        yield* svc.summarize("conv_flaky");
      }),
    );
    expect(NodeFS.readFileSync(flakyLog, "utf8").trim().split("\n")).toHaveLength(2);
    await hFlaky.runtime.dispose();
  });

  test("runtime.dispose interrupts scoped background fibers and store write failures do not corrupt memory", async () => {
    let interrupted = false;
    const h = setupHarness({
      sendImpl: () =>
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted = true;
            }),
          ),
        ),
    });
    await h.runtime.runPromise(
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) =>
          v.propose({ text: "Довга дія", certainty: "command", mode: "confirm", callId: "c4" }),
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
    await Bun.sleep(30);
    await h.runtime.dispose();
    expect(interrupted).toBe(true);

    // Store write failure keeps in-memory state intact and surfaces StoreError
    const readonlyDir = NodeFS.mkdtempSync("/tmp/voice-ro-");
    tempDirs.push(readonlyDir);
    // Create a directory at actions.json.new so atomic writeFileSync fails deterministically even as root
    NodeFS.mkdirSync(NodePath.join(readonlyDir, "actions.json.new"));
    const writeFail = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* ActionStore;
        const res = yield* store
          .appendAction({
            id: "fail1",
            text: "Test",
            status: "draft",
            createdAt: "2026-12-31T10:00:00.000Z",
            updatedAt: "2026-12-31T10:00:00.000Z",
          })
          .pipe(Effect.result);
        const list = yield* store.listActions();
        return { res, list };
      }).pipe(Effect.provide(makeActionStoreLive({ stateDir: readonlyDir }))),
    );
    expect(writeFail.res._tag).toBe("Failure");
    if (writeFail.res._tag === "Failure") {
      expect(writeFail.res.failure._tag).toBe("StoreError");
    }
    expect(writeFail.list).toHaveLength(0);
  });
});
