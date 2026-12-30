// oxlint-disable effecttsgo/any-unknown-in-error-context, effecttsgo/global-timers -- where T3's Effect client meets the desk's Promises
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { fetchEnvironmentBoundedThreadSnapshot } from "../../../../packages/client-runtime/src/state/boundedThreadSnapshotHttp.ts";
import { shouldRetryThreadOutboxDelivery } from "../../../../packages/client-runtime/src/state/threadOutbox.ts";
import type { ActionResult } from "../shared/protocol.ts";
import { inMachine, type Machine, type MachineProblem } from "./machine.ts";
import type { BridgeRuntime } from "./runtime.ts";
import { readHistory } from "./thread.ts";

const LOST_CHECK_MS = 200;

/** A machine as the desk holds it: its last shells stay when it goes offline. */
export interface Host {
  readonly machine: Machine;
  readonly optional?: boolean;
  shells: OrchestrationV2ShellSnapshot | null;
  config: ServerConfig | null;
  problem: MachineProblem | null;
}
export type Hosts = ReadonlyMap<string, Host>;

class NotConnectedError extends Schema.TaggedError<NotConnectedError>()("NotConnectedError", {}) {}

const connectionOf = Effect.fn("bridge.connectionOf")(function* (machine: Machine) {
  const prepared = Option.getOrNull(yield* SubscriptionRef.get(machine.supervisor.prepared));
  return prepared ?? (yield* new NotConnectedError());
});

const readThread = Effect.fn("bridge.readThread")(function* (machine: Machine, threadId: ThreadId) {
  return yield* fetchEnvironmentBoundedThreadSnapshot({
    prepared: yield* connectionOf(machine),
    threadId,
    signer: Option.none(),
    deferTurns: false,
    timeoutMs: 20_000,
  });
});

const readOlder = Effect.fn("bridge.readOlder")(function* (
  machine: Machine,
  threadId: ThreadId,
  cursor: string,
) {
  return yield* readHistory(yield* connectionOf(machine), threadId, cursor);
});

export const offline = (label: string): ActionResult => ({
  ok: false,
  reason: "offline",
  message: `Немає зв'язку з ${label}. Спробуй ще раз, коли він повернеться.`,
});

function resultOf(exit: Exit.Exit<unknown, unknown>, label: string): ActionResult {
  if (Exit.isSuccess(exit)) return { ok: true };
  const error = Cause.squash(exit.cause);
  if (Cause.hasInterruptsOnly(exit.cause) || shouldRetryThreadOutboxDelivery(error))
    return {
      ok: false,
      reason: "offline",
      message: `Зв'язок з ${label} обірвався. Надішли ще раз: двічі це не дійде.`,
    };
  const said = error instanceof Error ? error.message : String(error);
  return { ok: false, reason: "refused", message: `T3 відмовив: ${said}` };
}

/** T3's client effects as Promises. */
export function makeReach(runtime: BridgeRuntime) {
  type Provided = Effect.Services<Parameters<typeof runtime.runPromise>[0]>;
  const run = <A, E>(host: Host, effect: Effect.Effect<A, E, any>): Promise<A> =>
    runtime.runPromise(inMachine(host.machine, effect) as Effect.Effect<A, E, Provided>);
  return {
    run,
    readThread: (host: Host, threadId: ThreadId) => run(host, readThread(host.machine, threadId)),
    readOlder: (host: Host, threadId: ThreadId, cursor: string) =>
      run(host, readOlder(host.machine, threadId, cursor)),
    /** A command to T3, and what became of it in words for Tao. It ends when the machine is lost. */
    operate: async (
      host: Host,
      command: Effect.Effect<unknown, unknown, any>,
    ): Promise<ActionResult> => {
      const lost = new AbortController();
      const watch = setInterval(() => {
        if (host.problem !== null) lost.abort();
      }, LOST_CHECK_MS);
      const exit = await runtime
        .runPromiseExit(
          inMachine(host.machine, command) as Effect.Effect<unknown, unknown, Provided>,
          { signal: lost.signal },
        )
        .finally(() => clearInterval(watch));
      return resultOf(exit, host.machine.label);
    },
  };
}
export type Reach = ReturnType<typeof makeReach>;
