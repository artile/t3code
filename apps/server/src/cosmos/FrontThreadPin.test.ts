import { assert, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FRONT_THREAD_PIN_ORDER_KEY } from "@t3tools/shared/pinOrderKey";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makeThread, threadCreatedEvent } from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as FrontThreadPin from "./FrontThreadPin.ts";

const setUp = Effect.fn(function* (name: string) {
  const { write } = yield* EventSink.EventSinkV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const frontFile = path.join(stateDir, FrontThreadPin.FRONT_THREAD_PIN_FILE);

  const front = ThreadId.make(`${name}:front`);
  const nextFront = ThreadId.make(`${name}:next-front`);
  const other = ThreadId.make(`${name}:other`);
  const now = yield* DateTime.now;
  for (const id of [front, nextFront, other]) {
    yield* write({
      events: [threadCreatedEvent(`${id}:created`, makeThread(id, now))],
    });
  }

  const writeFront = Effect.fnUntraced(function* (written: string | null) {
    yield* fs.makeDirectory(stateDir, { recursive: true });
    if (written === null) {
      yield* fs.remove(frontFile).pipe(Effect.ignore);
      return;
    }
    yield* fs.writeFileString(frontFile, `${written}\n`);
  });

  yield* Effect.addFinalizer(() =>
    Effect.all([
      fs.remove(frontFile).pipe(Effect.ignore),
      settings.updateSettings({ pinFrontThreadTop: true }).pipe(Effect.ignore),
    ]),
  );

  const reconciler = yield* FrontThreadPin.makeReconciler;
  const readThread = (id: ThreadId) =>
    Effect.map(threads.getThreadRecords(id, []), ({ thread }) => thread);

  return {
    front,
    nextFront,
    other,
    hereId,
    threads,
    settings,
    writeFront,
    reconciler,
    readThread,
  };
});

it.layer(
  McpToolkitSupport.makeMcpTestBaseLayer({
    name: "front-thread-pin",
    shareOrchestratorConfig: true,
  }),
)("front thread pin", (it) => {
  it.effect("parses bare ids and local links, ignoring remote links", () =>
    Effect.sync(() => {
      const local = EnvironmentId.make("env-mac");
      assert.equal(FrontThreadPin.parseLocalFrontThreadId("mcp:optimus\n", local), "mcp:optimus");
      assert.equal(
        FrontThreadPin.parseLocalFrontThreadId("t3-thread://v2/env-mac/mcp:optimus", local),
        "mcp:optimus",
      );
      assert.isNull(
        FrontThreadPin.parseLocalFrontThreadId("t3-thread://v2/env-vps/mcp:coop", local),
      );
      assert.isNull(FrontThreadPin.parseLocalFrontThreadId("   ", local));
    }),
  );

  it.effect(
    "auto-pins front-thread at #1 and blocks settle, unpin, snooze, and reorder from dropping it",
    () =>
      Effect.gen(function* () {
        const { front, other, threads, writeFront, reconciler, readThread } =
          yield* setUp("protect");

        // Start settled and unpinned, then configure front-thread.
        yield* threads.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("protect:initial-settle"),
          threadId: front,
        });
        assert.equal((yield* readThread(front)).settledOverride, "settled");
        assert.isNull((yield* readThread(front)).pinnedAt);

        yield* writeFront(front);
        assert.isTrue(yield* reconciler.reconcile());

        const afterReconcile = yield* readThread(front);
        assert.isNotNull(afterReconcile.pinnedAt);
        assert.equal(afterReconcile.pinOrderKey, FRONT_THREAD_PIN_ORDER_KEY);
        assert.isNull(afterReconcile.settledAt);

        // Settle, unpin, snooze, and reorder must all leave front-thread pinned at #1.
        yield* threads.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("protect:try-settle"),
          threadId: front,
        });
        yield* threads.dispatch({
          type: "thread.unpin",
          commandId: CommandId.make("protect:try-unpin"),
          threadId: front,
        });
        yield* threads.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make("protect:try-snooze"),
          threadId: front,
          snoozedUntil: DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 2 })),
        });
        yield* threads.dispatch({
          type: "thread.pin.reorder",
          commandId: CommandId.make("protect:try-reorder"),
          threadId: front,
          orderKey: "z",
        });

        const protectedThread = yield* readThread(front);
        assert.isNotNull(protectedThread.pinnedAt);
        assert.equal(protectedThread.pinOrderKey, FRONT_THREAD_PIN_ORDER_KEY);
        assert.isNull(protectedThread.settledAt);
        assert.notEqual(protectedThread.settledOverride, "settled");
        assert.isNull(protectedThread.snoozedUntil);

        // Pinning another thread without an orderKey (stock mobile client fallback) or with "!"
        // must place it strictly below FRONT_THREAD_PIN_ORDER_KEY.
        yield* threads.dispatch({
          type: "thread.pin",
          commandId: CommandId.make("protect:pin-other-stock"),
          threadId: other,
        });
        const otherPinned = yield* readThread(other);
        assert.isNotNull(otherPinned.pinnedAt);
        assert.isNotNull(otherPinned.pinOrderKey);
        assert.isTrue(FRONT_THREAD_PIN_ORDER_KEY < otherPinned.pinOrderKey!);

        yield* threads.dispatch({
          type: "thread.pin.reorder",
          commandId: CommandId.make("protect:other-steal"),
          threadId: other,
          orderKey: FRONT_THREAD_PIN_ORDER_KEY,
        });
        const otherAfterSteal = yield* readThread(other);
        assert.notEqual(otherAfterSteal.pinOrderKey, FRONT_THREAD_PIN_ORDER_KEY);
        assert.isTrue(FRONT_THREAD_PIN_ORDER_KEY < otherAfterSteal.pinOrderKey!);
      }),
  );

  it.effect("rotates to a new front-thread and unlocks when pinFrontThreadTop is turned off", () =>
    Effect.gen(function* () {
      const { front, nextFront, threads, settings, writeFront, reconciler, readThread } =
        yield* setUp("rotate");

      // Pre-pin front with a normal key "h" to simulate existing Optimus state.
      yield* threads.dispatch({
        type: "thread.pin",
        commandId: CommandId.make("rotate:pre-pin"),
        threadId: front,
        orderKey: "h",
      });
      yield* writeFront(front);
      yield* reconciler.reconcile();
      assert.equal((yield* readThread(front)).pinOrderKey, FRONT_THREAD_PIN_ORDER_KEY);

      // Rotate front-thread to nextFront: old front is demoted, new front gets #1.
      yield* writeFront(nextFront);
      yield* reconciler.reconcile();
      const oldFront = yield* readThread(front);
      const newFront = yield* readThread(nextFront);
      assert.isNotNull(oldFront.pinnedAt);
      assert.notEqual(oldFront.pinOrderKey, FRONT_THREAD_PIN_ORDER_KEY);
      assert.equal(newFront.pinOrderKey, FRONT_THREAD_PIN_ORDER_KEY);

      // Disable setting: newFront is demoted and can now be unpinned and settled.
      yield* settings.updateSettings({ pinFrontThreadTop: false });
      yield* reconciler.reconcile();
      const demoted = yield* readThread(nextFront);
      assert.notEqual(demoted.pinOrderKey, FRONT_THREAD_PIN_ORDER_KEY);

      yield* threads.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("rotate:settle-unlocked"),
        threadId: nextFront,
      });
      const settled = yield* readThread(nextFront);
      assert.equal(settled.settledOverride, "settled");
      assert.isNull(settled.pinnedAt);
    }),
  );
});
