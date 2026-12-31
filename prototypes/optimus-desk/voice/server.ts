#!/usr/bin/env bun
/**
 * The voice part of the Optimus desk. It listens on a unix socket only; the Node server in front of it signs Tao in.
 *
 * Optimus in T3 stays the one brain. This server reads T3 without writing to its database, sends
 * actions with `t3 thread send`, follows their runs, and mints one token per call. The ElevenLabs key
 * stays in this process: child processes and the browser never get it.
 */
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- CLI process entrypoint
import * as NodeFS from "node:fs";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { makeDeskBridgeLive } from "./bridge.ts";
import { loadDeskConfig, resolveRuntimePaths } from "./config.ts";
import { makeElevenLabsLive } from "./elevenLabs.ts";
import { startVoiceHttpServer } from "./httpServer.ts";
import { acquireVoiceLock } from "./lock.ts";
import { makeOptimusCliLive } from "./optimusCli.ts";
import { nowIso } from "./orders.ts";
import { ActionStore, makeActionStoreLive } from "./store.ts";
import { makeT3DbLive } from "./t3Db.ts";
import { makeT3SenderLive } from "./t3Send.ts";
import { makeVoiceServiceLive, VoiceService } from "./voiceService.ts";

async function main(): Promise<void> {
  const apiKey = process.env.ELEVENLABS_API_KEY ?? "";
  delete process.env.ELEVENLABS_API_KEY;

  if (!apiKey) {
    console.error("no ELEVENLABS_API_KEY: start it with run.sh");
    process.exit(1);
  }

  const parentPid = Number.parseInt(process.env.OPTIMUS_DESK_PARENT ?? "", 10) || process.ppid;
  process.umask(0o077);

  const paths = resolveRuntimePaths();
  NodeFS.mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
  NodeFS.chmodSync(paths.stateDir, 0o700);

  const lock = await Effect.runPromise(acquireVoiceLock(paths.lockPath)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });

  const deskConfig = await Effect.runPromise(loadDeskConfig(paths.configPath)).catch((error) => {
    lock.release();
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });

  const depsLayer = Layer.mergeAll(
    makeOptimusCliLive({
      binaryPath: paths.optimusBin,
      localEnvironmentId: deskConfig.optimus.environmentId,
    }),
    makeDeskBridgeLive({ socketPath: paths.bridgeSocket }),
    makeT3DbLive({ t3Home: paths.t3Home }),
    makeT3SenderLive({ stateDir: paths.stateDir }),
    makeElevenLabsLive({ apiKey }),
    makeActionStoreLive({ stateDir: paths.stateDir }),
  );

  const appLayer = Layer.provideMerge(
    makeVoiceServiceLive({ deskConfig, configPath: paths.configPath }),
    depsLayer,
  );

  const runtime = ManagedRuntime.make(appLayer);

  await runtime.runPromise(
    Effect.gen(function* () {
      const store = yield* ActionStore;
      yield* store.load();
      const voice = yield* VoiceService;
      yield* voice.resumePendingCalls();
    }),
  );

  const httpServer = startVoiceHttpServer(runtime, { socketPath: paths.voiceSocket });

  const watchFiber = runtime.runFork(
    Effect.gen(function* () {
      const voice = yield* VoiceService;
      const state = { since: nowIso(), seen: new Set<string>() };
      while (true) {
        yield* voice.watchTick(state);
        yield* Effect.sleep(Duration.seconds(1));
      }
    }),
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    httpServer.stop();
    await Effect.runPromise(Fiber.interrupt(watchFiber)).catch(() => undefined);
    await Effect.runPromise(Fiber.interrupt(orphanFiber)).catch(() => undefined);
    await runtime.dispose().catch(() => undefined);
    lock.release();
    process.exit(0);
  };

  const orphanFiber = runtime.runFork(
    Effect.gen(function* () {
      while (process.ppid === parentPid) {
        yield* Effect.sleep(Duration.seconds(1));
      }
      yield* Effect.sync(() => {
        void shutdown();
      });
    }),
  );

  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(sig, () => {
      void shutdown();
    });
  }

  console.log("voice: ready");
}

if (import.meta.main) {
  void main();
}
