// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, t3code/no-manual-effect-runtime-in-tests -- bun:test runner over real Unix domain socket
import { Database } from "bun:sqlite";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import { afterEach, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { DeskBridge } from "./bridge.ts";
import type { DeskConfig } from "./config.ts";
import { ElevenLabsClient } from "./elevenLabs.ts";
import { ElevenLabsError } from "./errors.ts";
import { startVoiceHttpServer } from "./httpServer.ts";
import { acquireVoiceLock } from "./lock.ts";
import { makeOptimusCliLive } from "./optimusCli.ts";
import { ActionStore, makeActionStoreLive } from "./store.ts";
import { makeT3DbLive } from "./t3Db.ts";
import { T3Sender } from "./t3Send.ts";
import { makeVoiceServiceLive } from "./voiceService.ts";

const P = "orchestration_v2_projection_";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function unixRequest(
  socketPath: string,
  method: "GET" | "POST",
  path: string,
  options?: { body?: string; contentType?: string },
): Promise<{ status: number; headers: NodeHttp.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const bodyBuf = options?.body !== undefined ? Buffer.from(options.body, "utf8") : undefined;
    const headers: Record<string, string | number> = { Host: "voice" };
    if (options?.contentType !== undefined) headers["Content-Type"] = options.contentType;
    if (bodyBuf !== undefined) headers["Content-Length"] = bodyBuf.length;

    const req = NodeHttp.request({ socketPath, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

describe("HTTP Unix socket server & lock", () => {
  test("serves /config, /events SSE, POST endpoints, and enforces HTTP guards", async () => {
    const root = NodeFS.mkdtempSync("/tmp/voice-http-");
    tempDirs.push(root);
    const configPath = NodePath.join(root, "config.json");
    const socketPath = NodePath.join(root, "voice.sock");
    const deskConfig: DeskConfig = {
      voice: {
        testThread: "t-test",
        optimusThread: "t-live",
        voices: [{ id: "v1", name: "Voice 1", note: "note" }],
        englishVoice: "en1",
        agentId: "agent_http",
      },
      optimus: { environmentId: "env-mac", threadId: "t-live" },
      environments: [{ id: "env-mac", label: "Mac" }],
    };
    NodeFS.writeFileSync(configPath, JSON.stringify(deskConfig));
    const db = new Database(NodePath.join(root, "statev2.sqlite"));
    db.exec(`CREATE TABLE ${P}threads (thread_id TEXT PRIMARY KEY, project_id, title, updated_at, archived_at, deleted_at, payload_json);
CREATE TABLE ${P}runs (run_id TEXT PRIMARY KEY, thread_id, ordinal INTEGER, status, completed_at, payload_json);
CREATE TABLE ${P}messages (message_id TEXT PRIMARY KEY, thread_id, run_id, role, streaming INTEGER DEFAULT 0, created_at, payload_json);
CREATE TABLE ${P}turn_items (turn_item_id TEXT PRIMARY KEY, thread_id, run_id, ordinal INTEGER, type, status, payload_json);
CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title);`);
    db.close();

    let failElevenLabs = false;
    const fakeOptimus = NodePath.join(root, "optimus");
    NodeFS.writeFileSync(fakeOptimus, "#!/bin/sh\necho '0 open'\n", { mode: 0o755 });
    const deps = Layer.mergeAll(
      makeOptimusCliLive({ binaryPath: fakeOptimus, localEnvironmentId: "env-mac" }),
      Layer.succeed(DeskBridge, {
        getCards: () =>
          Effect.succeed({ cards: [], environments: [{ label: "Mac", online: true }] }),
        findRemote: () => Effect.succeed([]),
        readRemoteThread: () => Effect.succeed([]),
      }),
      makeT3DbLive({ t3Home: root }),
      Layer.succeed(T3Sender, {
        send: () => Effect.succeed({ messageId: "m1" }),
      }),
      Layer.succeed(ElevenLabsClient, {
        request: () =>
          failElevenLabs
            ? Effect.fail(
                new ElevenLabsError({
                  method: "GET",
                  path: "conversation/token",
                  status: 429,
                  message: "rate limited",
                }),
              )
            : Effect.succeed({ token: "tok_unix" }),
      }),
      makeActionStoreLive({ stateDir: root }),
    );
    const runtime = ManagedRuntime.make(
      Layer.provideMerge(makeVoiceServiceLive({ deskConfig, configPath }), deps),
    );
    const server = startVoiceHttpServer(runtime, { socketPath, heartbeatMs: 60 });

    try {
      // GET /config
      const cfg = await unixRequest(socketPath, "GET", "/config");
      expect(cfg.status).toBe(200);
      expect(cfg.headers["x-content-type-options"]).toBe("nosniff");
      expect(cfg.headers["cache-control"]).toBe("no-store");
      expect(JSON.parse(cfg.body)).toEqual({
        voices: deskConfig.voice.voices,
        englishVoice: "en1",
      });

      // Unknown GET -> 404
      const nf = await unixRequest(socketPath, "GET", "/nope");
      expect(nf.status).toBe(404);

      // POST without application/json -> 403
      const forbidden = await unixRequest(socketPath, "POST", "/read", {
        body: "{}",
        contentType: "text/plain",
      });
      expect(forbidden.status).toBe(403);

      // POST empty or > 32KB -> 413
      const empty = await unixRequest(socketPath, "POST", "/read", {
        body: "",
        contentType: "application/json",
      });
      expect(empty.status).toBe(413);
      const huge = await unixRequest(socketPath, "POST", "/read", {
        body: JSON.stringify({ what: "open", pad: "x".repeat(33_000) }),
        contentType: "application/json",
      });
      expect(huge.status).toBe(413);

      // POST /call/start happy path
      const started = await unixRequest(socketPath, "POST", "/call/start", {
        body: "{}",
        contentType: "application/json",
      });
      expect(started.status).toBe(200);
      expect(JSON.parse(started.body).token).toBe("tok_unix");

      // POST /call/start ElevenLabs 429 -> 502
      failElevenLabs = true;
      const err502 = await unixRequest(socketPath, "POST", "/call/start", {
        body: "{}",
        contentType: "application/json",
      });
      expect(err502.status).toBe(502);
      expect(JSON.parse(err502.body).error).toBe("ElevenLabs відповів 429.");

      // GET /events SSE stream receives initial actions, live event, and heartbeat
      const sseText = await new Promise<string>((resolve, reject) => {
        let collected = "";
        const req = NodeHttp.request(
          { socketPath, method: "GET", path: "/events", headers: { Host: "voice" }, agent: false },
          (res) => {
            expect(res.statusCode).toBe(200);
            expect(res.headers["content-type"]).toBe("text/event-stream");
            res.on("data", (chunk: Buffer) => {
              collected += chunk.toString("utf8");
              if (collected.includes('"type":"note"') && collected.includes(": alive")) {
                req.destroy();
                resolve(collected);
              }
            });
            setTimeout(() => {
              void runtime.runPromise(
                Effect.service(ActionStore).pipe(
                  Effect.flatMap((s) => s.emit({ type: "note", text: "Привіт" })),
                ),
              );
            }, 20);
          },
        );
        req.on("error", (err) => {
          if (!collected.includes(": alive")) reject(err);
        });
        req.end();
      });
      expect(sseText).toContain('"type":"actions"');
      expect(sseText).toContain('"type":"note","text":"Привіт"');
      expect(sseText).toContain(": alive");
    } finally {
      server.stop();
      await runtime.dispose();
    }
  });

  test("acquireVoiceLock upgrades from empty Python voice.lock and blocks concurrent processes via flock", async () => {
    const root = NodeFS.mkdtempSync("/tmp/voice-lock-");
    tempDirs.push(root);
    const lockPath = NodePath.join(root, "voice.lock");

    // Simulate legacy Python server leaving an empty unlocked voice.lock file behind
    NodeFS.writeFileSync(lockPath, "", { mode: 0o600 });
    const lock = await Effect.runPromise(
      acquireVoiceLock(lockPath, { maxAttempts: 3, retryDelayMs: 10 }),
    );
    expect(lock.fd).toBeGreaterThanOrEqual(0);

    // Same-process second acquire on a new fd contends and fails with LockError
    const second = await Effect.runPromise(
      acquireVoiceLock(lockPath, { maxAttempts: 2, retryDelayMs: 10 }).pipe(Effect.result),
    );
    expect(second._tag).toBe("Failure");
    if (second._tag === "Failure") {
      expect(second.failure._tag).toBe("LockError");
      expect(second.failure.message).toContain("another voice server");
    }

    // Separate OS process trying to acquire the same lock also fails while held
    const contenderScript = `
      import * as Effect from "effect/Effect";
      import { acquireVoiceLock } from "${NodePath.join(import.meta.dirname, "lock.ts")}";
      const res = await Effect.runPromise(
        acquireVoiceLock(${JSON.stringify(lockPath)}, { maxAttempts: 2, retryDelayMs: 10 }).pipe(Effect.result),
      );
      process.exit(res._tag === "Failure" ? 42 : 0);
    `;
    const proc = Bun.spawn(["bun", "-e", contenderScript], {
      cwd: import.meta.dirname,
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(await proc.exited).toBe(42);

    // Interrupting a contending acquire closes its opened fd without leaking
    const fdDir = "/proc/self/fd";
    const beforeFds = NodeFS.existsSync(fdDir) ? NodeFS.readdirSync(fdDir).length : null;
    for (let i = 0; i < 3; i++) {
      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            acquireVoiceLock(lockPath, { maxAttempts: 50, retryDelayMs: 50 }),
          );
          yield* Effect.promise(() => Bun.sleep(15));
          yield* Fiber.interrupt(fiber);
        }),
      );
    }
    if (beforeFds !== null) {
      expect(NodeFS.readdirSync(fdDir).length).toBeLessThanOrEqual(beforeFds);
    }

    // After release, lock file stays on disk (Python-compatible) and a new caller succeeds
    lock.release();
    expect(NodeFS.existsSync(lockPath)).toBe(true);
    const third = await Effect.runPromise(
      acquireVoiceLock(lockPath, { maxAttempts: 2, retryDelayMs: 10 }),
    );
    third.release();
  });
});
