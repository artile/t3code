// oxlint-disable effecttsgo/node-builtin-import -- a Node process with one file to read
// One T3 server: a session that comes back by itself, its thread shells, and requests to it.
import * as NodeFSP from "node:fs/promises";

import {
  fetchRemoteSessionState,
  resolveDirectBearerWebSocketConnection,
} from "../../../../packages/client-runtime/src/authorization/remote.ts";
import {
  appendOrchestrationProtocol,
  orchestrationProtocolCompatibilityError,
} from "../../../../packages/client-runtime/src/connection/compatibility.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  ConnectionBlockedError,
  type PreparedConnection,
} from "../../../../packages/client-runtime/src/connection/model.ts";
import * as EnvironmentSupervisor from "../../../../packages/client-runtime/src/connection/supervisor.ts";
import { fetchRemoteEnvironmentDescriptor } from "../../../../packages/client-runtime/src/environment/descriptor.ts";
import {
  request,
  requestGuarded,
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- no UI to gate here; the server checks the token's scopes
  RpcPermissionGuard,
} from "../../../../packages/client-runtime/src/rpc/client.ts";
import * as RpcSession from "../../../../packages/client-runtime/src/rpc/session.ts";
import {
  applyShellStreamEventsWithStatus,
  mergeShellSnapshotProjects,
  reuseUnchangedThreadShells,
  type ShellStreamEvent,
} from "../../../../packages/client-runtime/src/state/shellReducer.ts";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { BridgeConfig } from "../shared/protocol.ts";

const SETUP_TIMEOUT = "75 seconds";
const SYNC_TIMEOUT = "30 seconds";
const PROBE_TIMEOUT = "5 seconds";
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 5_000;
const SLEEP_CHECK_MS = 5_000;

export type MachineProblem = "connecting" | "unreachable" | "refused" | "version";

export interface MachineEvents {
  readonly onShell: (snapshot: OrchestrationV2ShellSnapshot) => void;
  /** Called once initialConfig arrives on each connected session. */
  readonly onConfig?: (config: ServerConfig) => void;
  /** Null: connected, and the shells are live. */
  readonly onProblem: (problem: MachineProblem | null) => void;
  /** Runs beside the shells, for as long as each session lives. */
  readonly beside?: (session: RpcSession.RpcSession) => Effect.Effect<void>;
}

const problemOf = (cause: Cause.Cause<unknown>): MachineProblem => {
  const error = Cause.squash(cause) as { readonly _tag?: string; readonly reason?: string };
  if (
    error._tag === "EnvironmentAuthorizationError" ||
    error._tag === "EnvironmentAuthInvalidError" ||
    error._tag === "TokenFileError"
  )
    return "refused";
  if (error._tag !== "ConnectionBlockedError") return "unreachable";
  return error.reason === "authentication" || error.reason === "permission" ? "refused" : "version";
};

/** The shells of one session, until it ends. A gap in them starts the subscription again. */
const followShells = Effect.fn("bridge.followShells")(function* (
  session: RpcSession.RpcSession,
  config: ServerConfig,
  held: { current: OrchestrationV2ShellSnapshot | null },
  onShell: MachineEvents["onShell"],
  onLive: () => void,
) {
  const omitIdleSubagents = config.shellThreadFamilies === true;
  const omitOlderSettled = config.shellOlderSettled === true && omitIdleSubagents;
  for (let retries = 0; ; retries += 1) {
    let complete = true;
    let live = false;
    const apply = (items: ReadonlyArray<OrchestrationV2ShellStreamItem>) => {
      const before = held.current;
      let deltas: ShellStreamEvent[] = [];
      const flush = () => {
        if (deltas.length === 0 || held.current === null) return;
        const applied = applyShellStreamEventsWithStatus(held.current, deltas);
        if (applied.missingPatchTarget) complete = false;
        else held.current = applied.snapshot;
        deltas = [];
      };
      for (const item of items) {
        if (item.kind === "snapshot-required") {
          complete = false;
          break;
        }
        if (item.kind === "snapshot") {
          flush();
          const roots = item.resolvedRepositoryIdentityRoots;
          held.current = mergeShellSnapshotProjects(
            held.current,
            roots === undefined
              ? reuseUnchangedThreadShells(held.current, item.snapshot)
              : item.snapshot,
            roots === undefined ? undefined : { resolvedRepositoryIdentityRoots: roots },
          );
        } else if (item.kind === "synchronized") {
          flush();
          live = held.current !== null;
          if (live) {
            onShell(held.current!);
            onLive();
          }
        } else deltas.push(item);
      }
      flush();
      if (held.current !== null && held.current !== before) onShell(held.current);
      return complete;
    };
    const stream = session.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({
      requestCompletionMarker: true,
      ...(omitIdleSubagents ? { omitIdleSubagents } : {}),
      ...(omitOlderSettled ? { omitOlderSettled } : {}),
      compactShell: true,
      compactIds: true,
      acceptShellDeltas: true,
    }).pipe(
      Stream.chunks,
      Stream.takeWhile((items) => apply(items)),
      Stream.runDrain,
    );
    const stalled = Effect.sleep(SYNC_TIMEOUT).pipe(
      Effect.andThen(Effect.suspend(() => (live ? Effect.never : Effect.void))),
    );
    yield* Effect.raceFirst(stream, stalled);
    if (live) retries = 0;
    yield* Effect.sleep(Math.min(250 * 2 ** retries, RETRY_MAX_MS));
  }
});

/** A socket that died while the machine slept says nothing: ask it as soon as the clock jumps. */
const failAfterSleep = Effect.fn("bridge.failAfterSleep")(function* (
  session: RpcSession.RpcSession,
) {
  for (;;) {
    const before = yield* Clock.currentTimeMillis;
    yield* Effect.sleep(SLEEP_CHECK_MS);
    if ((yield* Clock.currentTimeMillis) - before < 2 * SLEEP_CHECK_MS) continue;
    yield* session.probe.pipe(Effect.timeout(PROBE_TIMEOUT));
  }
});

class TokenFileError extends Schema.TaggedError<TokenFileError>()("TokenFileError", {
  cause: Schema.Defect(),
}) {}

export const makeMachine = Effect.fn("bridge.makeMachine")(function* (
  config: BridgeConfig["environments"][number],
  events: MachineEvents,
) {
  const environmentId = EnvironmentId.make(config.id);
  const httpBaseUrl = new URL(config.origin).toString();
  const wsBaseUrl = httpBaseUrl.replace(/^http/, "ws");
  const target = new BearerConnectionTarget({
    environmentId,
    label: config.label,
    connectionId: config.id,
  });
  const factory = yield* RpcSession.RpcSessionFactory;
  const session = yield* SubscriptionRef.make(Option.none<RpcSession.RpcSession>());
  const prepared = yield* SubscriptionRef.make(Option.none<PreparedConnection>());
  const state = yield* SubscriptionRef.make({ ...AVAILABLE_CONNECTION_STATE, desired: true });
  const setPhase = (phase: "connecting" | "connected" | "backoff") =>
    SubscriptionRef.update(state, (current) => ({ ...current, phase }));
  const held = { current: null as OrchestrationV2ShellSnapshot | null };

  const prepare = Effect.gen(function* () {
    // Read each time, so a new token in the file needs no restart.
    const bearerToken = (yield* Effect.tryPromise({
      try: () => NodeFSP.readFile(config.tokenFile, "utf8"),
      catch: (cause) => new TokenFileError({ cause }),
    })).trim();
    const descriptor = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl });
    const incompatible = orchestrationProtocolCompatibilityError(descriptor);
    if (incompatible !== null) return yield* incompatible;
    // A refused handshake says no more than a dead one, so ask first whether the token still counts.
    const { authenticated } = yield* fetchRemoteSessionState({ httpBaseUrl, bearerToken });
    if (!authenticated)
      return yield* new ConnectionBlockedError({
        reason: "authentication",
        detail: "Token refused.",
      });
    // The token goes in the handshake's header, so there is no ticket that could expire.
    const socket = yield* resolveDirectBearerWebSocketConnection({ wsBaseUrl, bearerToken });
    return {
      environmentId,
      label: config.label,
      httpBaseUrl,
      socketUrl: appendOrchestrationProtocol(socket.socketUrl),
      socketHeaders: socket.socketHeaders,
      httpAuthorization: { _tag: "Bearer", token: bearerToken },
      target,
      descriptor,
    } satisfies PreparedConnection;
  });

  const connectOnce = (onLive: () => void) =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* setPhase("connecting");
        const [connection, next, serverConfig] = yield* Effect.gen(function* () {
          const connection = yield* prepare;
          const next = yield* factory.connect(connection);
          return [connection, next, yield* next.initialConfig] as const;
        }).pipe(Effect.timeout(SETUP_TIMEOUT));
        yield* SubscriptionRef.set(prepared, Option.some(connection));
        yield* SubscriptionRef.set(session, Option.some(next));
        yield* setPhase("connected");
        events.onConfig?.(serverConfig);
        return yield* Effect.raceAllFirst([
          next.closed,
          failAfterSleep(next),
          followShells(next, serverConfig, held, events.onShell, onLive),
          (events.beside?.(next) ?? Effect.void).pipe(Effect.andThen(Effect.never)),
        ]);
      }).pipe(Effect.ensuring(SubscriptionRef.set(session, Option.none()))),
    );

  const run = Effect.gen(function* () {
    for (let failures = 0; ; failures += 1) {
      const exit = yield* Effect.exit(
        connectOnce(() => {
          failures = 0;
          events.onProblem(null);
        }),
      );
      yield* setPhase("backoff");
      events.onProblem(exit._tag === "Failure" ? problemOf(exit.cause) : "unreachable");
      const wait = Math.min(RETRY_MIN_MS * 2 ** failures, RETRY_MAX_MS);
      yield* Effect.sleep(wait * (0.75 + (yield* Random.next) / 2));
    }
  });

  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state,
    session,
    prepared,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });

  return { environmentId, label: config.label, httpBaseUrl, supervisor, prepared, run };
});
export type Machine = Effect.Success<ReturnType<typeof makeMachine>>;

export { request, requestGuarded };
/** Runs T3's own client commands against this server, which checks the token's rights itself. */
export const inMachine = <A, E, R>(machine: Machine, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, machine.supervisor),
    Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
  );
