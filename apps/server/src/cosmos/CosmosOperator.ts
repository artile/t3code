/**
 * Fork: the T3 user of a session, their saved view of the CosmOS category, and operator input to
 * Boxer (COSM-562). In a CosmOS T3 thread the fork never gives operator input to the Harness:
 * Boxer writes it to the Project Record first, then delivers it.
 */
import * as NodeOS from "node:os";

import { AuthSettingsWriteScope, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import {
  CosmosOperatorInputResult,
  CosmosViewSettings,
  type CosmosOperatorInput,
} from "@t3tools/contracts/cosmosConsole";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { loadUndici } from "../outboundHttp.ts";
import type { CosmosConsole } from "./CosmosConsole.ts";

export const COSMOS_T3_USER_ENV = "T3CODE_COSMOS_T3_USER";
export const COSMOS_BOXER_URL_ENV = "COSMOS_BOXER_URL";

const T3_USER_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * The T3 user of a session, never chosen by the browser. A session whose subject has its own
 * `[operator.<t3_user>]` entry is that user; a full session is the host's owner
 * (`T3CODE_COSMOS_T3_USER`, else the host login name). Any other session has none.
 */
export function resolveT3User(input: {
  readonly session: {
    readonly subject: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  };
  readonly operators: ReadonlyMap<string, string>;
  readonly ownerUser: string | undefined;
}): string | null {
  const { session, operators, ownerUser } = input;
  if (T3_USER_PATTERN.test(session.subject) && operators.has(session.subject)) {
    return session.subject;
  }
  if (!session.scopes.includes(AuthSettingsWriteScope)) return null;
  const owner = ownerUser?.trim().toLowerCase();
  return owner !== undefined && T3_USER_PATTERN.test(owner) ? owner : null;
}

export const readOwnerUser = Config.String(COSMOS_T3_USER_ENV).pipe(
  Config.option,
  Effect.map(Option.getOrUndefined),
  Effect.orElseSucceed(() => undefined),
  Effect.map((configured) => {
    if (configured !== undefined && configured.trim() !== "") return configured;
    try {
      return NodeOS.userInfo().username;
    } catch {
      return undefined;
    }
  }),
);

const ViewFile = Schema.Record(Schema.String, CosmosViewSettings);
const decodeViewFile = Schema.decodeUnknownOption(Schema.fromJsonString(ViewFile));
const encodeViewFile = Schema.encodeSync(Schema.fromJsonString(ViewFile));
// One server process writes the file; the lock keeps two sockets from losing a write.
const viewFileLock = Semaphore.makeUnsafe(1);

const viewFilePath = (stateDir: string) =>
  Path.Path.pipe(Effect.map((path) => path.join(stateDir, "cosmos-view.json")));

const readViewFile = Effect.fn("CosmosOperator.readViewFile")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(yield* viewFilePath(stateDir)).pipe(Effect.option);
  return Option.getOrElse(
    Option.flatMap(text, decodeViewFile),
    (): Readonly<Record<string, CosmosViewSettings>> => ({}),
  );
});

/** The saved view of one T3 user, or none. */
export const readCosmosView = Effect.fn("CosmosOperator.readView")(function* (
  stateDir: string,
  t3User: string,
) {
  const views = yield* readViewFile(stateDir);
  return Option.fromNullishOr(Object.hasOwn(views, t3User) ? views[t3User] : undefined);
});

/** Saves the view of one T3 user; other users keep theirs. */
export const writeCosmosView = Effect.fn("CosmosOperator.writeView")(function* (
  stateDir: string,
  t3User: string,
  view: CosmosViewSettings,
) {
  const fs = yield* FileSystem.FileSystem;
  const target = yield* viewFilePath(stateDir);
  yield* Effect.gen(function* () {
    const views = yield* readViewFile(stateDir);
    const temporary = `${target}.${process.pid}.tmp`;
    yield* fs.writeFileString(temporary, encodeViewFile({ ...views, [t3User]: view }));
    yield* fs.rename(temporary, target);
  }).pipe(viewFileLock.withPermits(1));
  return view;
});

const BoxerAnswer = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literals(["noted", "cancelled"]),
    projectSlug: Schema.String,
    runId: Schema.String,
    delivered: Schema.optionalKey(Schema.Boolean),
    leaseHeld: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ refusal: Schema.String, reason: Schema.optionalKey(Schema.String) }),
]);
const decodeBoxerAnswer = Schema.decodeUnknownOption(BoxerAnswer);

const refused = (status: number, refusal: string, reason: string): CosmosOperatorInputResult => ({
  _tag: "refused",
  status,
  refusal,
  reason,
});

/** Maps Boxer's HTTP answer to the result the composer shows. */
export function readBoxerAnswer(status: number, body: unknown): CosmosOperatorInputResult {
  const answer = decodeBoxerAnswer(body);
  if (status === 202 && Option.isSome(answer) && "_tag" in answer.value) {
    const { _tag, projectSlug, runId } = answer.value;
    return _tag === "noted"
      ? { _tag, projectSlug, runId, delivered: answer.value.delivered === true }
      : { _tag, projectSlug, runId, leaseHeld: answer.value.leaseHeld === true };
  }
  if (status >= 400 && status < 500 && Option.isSome(answer) && "refusal" in answer.value) {
    return refused(status, answer.value.refusal, answer.value.reason ?? answer.value.refusal);
  }
  return refused(status, "unexpected", `Boxer answered ${status}.`);
}

/** Where Boxer listens: an http(s) origin, or `unix:<socket path>`. */
export function boxerTarget(base: string): { readonly url: string; readonly socketPath?: string } {
  const trimmed = base.trim();
  if (trimmed.startsWith("unix:")) {
    return { url: "http://boxer/t3/operator-input", socketPath: trimmed.slice("unix:".length) };
  }
  return { url: new URL("/t3/operator-input", trimmed).href };
}

const BOXER_TIMEOUT_MS = 10_000;

class BoxerUnreachableError extends Schema.TaggedError<BoxerUnreachableError>()(
  "BoxerUnreachableError",
  { reason: Schema.String },
) {}

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/**
 * Posts one input to Boxer. Each failure ends as a result for the composer, never as a fallback:
 * an input Boxer did not take is not delivered at all.
 */
export const postOperatorInput = Effect.fn("CosmosOperator.postOperatorInput")(function* (input: {
  readonly console: CosmosConsole;
  readonly t3User: string | null;
  readonly boundThread: boolean;
  readonly request: CosmosOperatorInput;
}) {
  const { console, t3User, request } = input;
  if (!input.boundThread) {
    return refused(0, "notCosmos", "This thread is not in the CosmOS category.");
  }
  if (t3User === null || !console.operators.has(t3User)) {
    return refused(
      0,
      "unknownOperator",
      "This T3 user has no [operator] entry in the console file.",
    );
  }
  if (console.operators.get(t3User) !== request.actorId) {
    return refused(
      0,
      "actorMismatch",
      `The T3 user ${t3User} is not the Actor ${request.actorId}.`,
    );
  }
  const base = yield* Config.String(COSMOS_BOXER_URL_ENV).pipe(
    Config.option,
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );
  if (base === undefined || base.trim() === "") {
    return { _tag: "unreachable", reason: `${COSMOS_BOXER_URL_ENV} is not set.` } as const;
  }
  const body = yield* encodeJson({
    _tag: request.kind,
    t3User,
    actorId: request.actorId,
    t3ThreadId: request.t3ThreadId,
    itemId: request.itemId,
    at: request.at,
    ...(request.kind === "note" ? { text: request.text ?? "" } : {}),
    signature: request.signature,
  }).pipe(Effect.orDie);
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const target = boxerTarget(base);
      const undici = loadUndici();
      const dispatcher =
        target.socketPath === undefined
          ? undefined
          : new undici.Agent({ connect: { socketPath: target.socketPath } });
      try {
        const response = await undici.fetch(target.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(BOXER_TIMEOUT_MS)]),
          ...(dispatcher === undefined ? {} : { dispatcher }),
        });
        return { status: response.status, text: await response.text() };
      } finally {
        await dispatcher?.close();
      }
    },
    catch: (cause) =>
      new BoxerUnreachableError({
        reason: cause instanceof Error ? cause.message : "Boxer did not answer.",
      }),
  }).pipe(
    Effect.map(({ status, text }) => readBoxerAnswer(status, Option.getOrNull(decodeJson(text)))),
    Effect.catchTags({
      BoxerUnreachableError: ({ reason }) =>
        Effect.succeed({ _tag: "unreachable", reason } as const),
    }),
  );
});
