/**
 * Keeps the server's configured `front-thread` pinned at #1 (`FRONT_THREAD_PIN_ORDER_KEY`) while
 * `pinFrontThreadTop` is enabled, and demotes any prior front-thread key when the target changes or
 * the setting turns off.
 */
import crypto from "node:crypto";

import { CommandId, type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FRONT_THREAD_PIN_ORDER_KEY,
  isFrontThreadPinOrderKey,
  topOfPinnedRunOrderKey,
} from "@t3tools/shared/pinOrderKey";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";

export const FRONT_THREAD_PIN_FILE = "front-thread";
const POLL_INTERVAL = Duration.seconds(15);
const RELISTEN_DELAY = Duration.seconds(5);
const STARTUP_RETRY = Schedule.spaced(RELISTEN_DELAY).pipe(
  Schedule.upTo({ duration: "10 minutes" }),
);
const FALLBACK_DEMOTED_PIN_ORDER_KEY = "n";

const RELEVANT_EVENTS = new Set([
  "thread.created",
  "thread.unarchived",
  "thread.settled",
  "thread.unpinned",
  "thread.snoozed",
  "thread.pin-reordered",
]);

/**
 * Parses `<stateDir>/front-thread` and returns the local `ThreadId` when it points to a thread on
 * this environment (bare thread id or `t3-thread://` link targeting `hereId`).
 */
export function parseLocalFrontThreadId(
  text: string,
  hereId?: EnvironmentId | null,
): ThreadId | null {
  const written = text.trim();
  if (written === "") return null;
  const link = parseThreadLinkHref(written);
  if (link === null && written.includes("://")) return null;
  if (link === null) return ThreadId.make(written);
  return link.environmentId === null || (hereId != null && link.environmentId === hereId)
    ? link.threadId
    : null;
}

export function readLocalFrontThreadId(input: {
  readonly fs: FileSystem.FileSystem;
  readonly path?: Path.Path | undefined;
  readonly stateDir: string;
  readonly hereId?: EnvironmentId | null;
}): Effect.Effect<ThreadId | null> {
  const file =
    input.path !== undefined
      ? input.path.join(input.stateDir, FRONT_THREAD_PIN_FILE)
      : `${input.stateDir.replace(/[\\/]+$/, "")}/${FRONT_THREAD_PIN_FILE}`;
  return input.fs.readFileString(file).pipe(
    Effect.map((text) => parseLocalFrontThreadId(text, input.hereId)),
    Effect.orElseSucceed(() => null),
  );
}

const nextCommandId = () => CommandId.make(`server:front-thread-pin:${crypto.randomUUID()}`);

export const makeReconciler = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const lock = yield* Semaphore.make(1);
  let lastTarget: ThreadId | null | undefined = undefined;

  const resolveTarget = Effect.fn("FrontThreadPin.resolveTarget")(function* () {
    const settings = yield* serverSettings.getSettings;
    if (!settings.pinFrontThreadTop) return null;
    return yield* readLocalFrontThreadId({ fs, path, stateDir, hereId });
  });

  const reconcile = (options?: { readonly onlyIfTargetChanged?: boolean }) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const targetId = yield* resolveTarget();
        if (options?.onlyIfTargetChanged === true && targetId === lastTarget) {
          return false;
        }
        const index = yield* threads.listActiveShellIndex();
        const regularPinnedKeys = index.flatMap((entry) =>
          entry.pinnedAt != null && !isFrontThreadPinOrderKey(entry.pinOrderKey)
            ? [entry.pinOrderKey]
            : [],
        );
        let changed = false;

        // Demote any stale front-thread holder when front-thread rotated or the setting turned off.
        for (const entry of index) {
          if (!isFrontThreadPinOrderKey(entry.pinOrderKey) || entry.id === targetId) continue;
          const demotedKey =
            topOfPinnedRunOrderKey(regularPinnedKeys) ?? FALLBACK_DEMOTED_PIN_ORDER_KEY;
          regularPinnedKeys.push(demotedKey);
          yield* threads.dispatch({
            type: "thread.pin.reorder",
            commandId: nextCommandId(),
            threadId: entry.id,
            orderKey: demotedKey,
          });
          changed = true;
        }

        if (targetId !== null) {
          const target = index.find((entry) => entry.id === targetId);
          if (target !== undefined) {
            const needsPin =
              target.pinnedAt === null ||
              target.settledOverride === "settled" ||
              target.snoozedUntil !== null;
            if (needsPin) {
              yield* threads.dispatch({
                type: "thread.pin",
                commandId: nextCommandId(),
                threadId: target.id,
                orderKey: FRONT_THREAD_PIN_ORDER_KEY,
              });
              changed = true;
            } else if (!isFrontThreadPinOrderKey(target.pinOrderKey)) {
              yield* threads.dispatch({
                type: "thread.pin.reorder",
                commandId: nextCommandId(),
                threadId: target.id,
                orderKey: FRONT_THREAD_PIN_ORDER_KEY,
              });
              changed = true;
            }
          }
        }

        lastTarget = targetId;
        return changed;
      }),
    );

  return { reconcile, resolveTarget };
});

const warn = (what: string) => (cause: Cause.Cause<unknown>) =>
  Cause.hasInterrupts(cause)
    ? Effect.interrupt
    : Effect.logWarning(`FrontThreadPin: ${what}`, { cause });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const reconciler = yield* makeReconciler;

  yield* forkParked(
    reconciler.reconcile().pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("FrontThreadPin startup reconcile failed", { cause }),
      ),
      Effect.retry(STARTUP_RETRY),
      Effect.catchCause(warn("startup reconcile stopped")),
    ),
  );

  yield* forkParked(
    Stream.runForEach(serverSettings.streamChanges, () =>
      reconciler.reconcile().pipe(Effect.catchCause(warn("settings reconcile failed"))),
    ).pipe(Effect.catchCause(warn("settings stream ended"))),
  );

  yield* forkParked(
    Effect.sleep(POLL_INTERVAL).pipe(
      Effect.andThen(
        reconciler
          .reconcile({ onlyIfTargetChanged: true })
          .pipe(Effect.catchCause(warn("periodic reconcile failed"))),
      ),
      Effect.forever,
    ),
  );

  yield* forkParked(
    Stream.runForEach(threads.streamReactorEvents("lifecycle"), (event) => {
      if (!RELEVANT_EVENTS.has(event.type)) return Effect.void;
      return reconciler.resolveTarget().pipe(
        Effect.flatMap((targetId) =>
          targetId === event.threadId ? reconciler.reconcile().pipe(Effect.asVoid) : Effect.void,
        ),
        Effect.catchCause(warn("event reconcile failed")),
      );
    }).pipe(
      Effect.exit,
      Effect.tap((ended) => Effect.logWarning("FrontThreadPin lost thread events", { ended })),
      Effect.andThen(Effect.sleep(RELISTEN_DELAY)),
      Effect.forever,
    ),
  );
});

export const layer = Layer.effectDiscard(make);
