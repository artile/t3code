// oxlint-disable effecttsgo/node-builtin-import -- Unix domain socket HTTP GET client
import * as NodeHttp from "node:http";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { BridgeError } from "./errors.ts";

export const BridgeCardSchema = Schema.Struct({
  kind: Schema.String,
  title: Schema.String,
  threadTitle: Schema.String,
  environmentLabel: Schema.String,
  createdAt: Schema.String,
});
export type BridgeCard = typeof BridgeCardSchema.Type;

export const BridgeEnvironmentSchema = Schema.Struct({
  label: Schema.String,
  online: Schema.Boolean,
});
export type BridgeEnvironment = typeof BridgeEnvironmentSchema.Type;

export const BridgeCardsPayloadSchema = Schema.Struct({
  cards: Schema.Array(BridgeCardSchema),
  environments: Schema.Array(BridgeEnvironmentSchema),
});
export type BridgeCardsPayload = typeof BridgeCardsPayloadSchema.Type;

export const BridgeRemoteThreadSchema = Schema.Struct({
  environmentId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
});
export type BridgeRemoteThread = typeof BridgeRemoteThreadSchema.Type;

export const BridgeRemoteMessageSchema = Schema.Struct({
  at: Schema.optional(Schema.NullOr(Schema.String)),
  from: Schema.optional(Schema.NullOr(Schema.String)),
  text: Schema.optional(Schema.NullOr(Schema.String)),
});
export type BridgeRemoteMessage = typeof BridgeRemoteMessageSchema.Type;

export interface DeskBridgeShape {
  readonly getCards: () => Effect.Effect<BridgeCardsPayload, BridgeError>;
  readonly findRemote: (words: string) => Effect.Effect<readonly BridgeRemoteThread[], BridgeError>;
  readonly readRemoteThread: (
    environmentId: string,
    threadId: string,
    count: number,
  ) => Effect.Effect<readonly BridgeRemoteMessage[], BridgeError>;
}

export class DeskBridge extends Context.Service<DeskBridge, DeskBridgeShape>()(
  "@t3tools/optimus-desk-voice/bridge/DeskBridge",
) {}

const MAX_BRIDGE_BYTES = 500_001;

const decodeCardsArray = Schema.decodeUnknownEffect(Schema.Array(BridgeCardsPayloadSchema));
const decodeRemoteThreads = Schema.decodeUnknownEffect(Schema.Array(BridgeRemoteThreadSchema));
const decodeRemoteMessages = Schema.decodeUnknownEffect(Schema.Array(BridgeRemoteMessageSchema));

function requestBridgeJson(
  socketPath: string,
  requestPath: string,
  timeoutMs: number,
): Promise<readonly Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const req = NodeHttp.request(
      {
        socketPath,
        method: "GET",
        path: requestPath,
        headers: { Host: "localhost" },
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let overflowed = false;

        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_BRIDGE_BYTES) {
            overflowed = true;
            req.destroy();
            reject(new Error(`Bridge response exceeded ${MAX_BRIDGE_BYTES} bytes`));
            return;
          }
          chunks.push(chunk);
        });

        res.on("end", () => {
          if (overflowed) return;
          if (res.statusCode !== 200) {
            reject(new Error(`status ${res.statusCode ?? 0}`));
            return;
          }
          try {
            const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (!Array.isArray(parsed)) {
              reject(new Error("Bridge response is not a JSON array"));
              return;
            }
            const objects = parsed.filter(
              (item): item is Record<string, unknown> =>
                typeof item === "object" && item !== null && !Array.isArray(item),
            );
            resolve(objects);
          } catch (cause) {
            reject(cause);
          }
        });

        res.on("error", reject);
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Bridge request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    req.end();
  });
}

export interface DeskBridgeLiveOptions {
  readonly socketPath: string;
  readonly timeoutMs?: number;
}

export function makeDeskBridgeLive(options: DeskBridgeLiveOptions): Layer.Layer<DeskBridge> {
  const timeoutMs = options.timeoutMs ?? 7_000;

  const getRaw = Effect.fn("DeskBridge.getRaw")(function* (
    path: string,
    query: Readonly<Record<string, string | number>>,
  ) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      params.set(key, String(value));
    }
    const qs = params.toString();
    const requestPath = qs ? `${path}?${qs}` : `${path}?`;
    return yield* Effect.tryPromise({
      try: () => requestBridgeJson(options.socketPath, requestPath, timeoutMs),
      catch: (cause) =>
        new BridgeError({
          path: requestPath,
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });
  });

  return Layer.succeed(DeskBridge, {
    getCards: Effect.fn("DeskBridge.getCards")(function* () {
      const rows = yield* getRaw("/cards", {});
      const decoded = yield* decodeCardsArray(rows).pipe(
        Effect.mapError(
          (cause) =>
            new BridgeError({
              path: "/cards",
              message: `Invalid bridge cards payload: ${cause.message}`,
              cause,
            }),
        ),
      );
      const first = decoded[0];
      if (!first) {
        return yield* new BridgeError({
          path: "/cards",
          message: "Bridge returned empty cards list",
        });
      }
      return first;
    }),

    findRemote: Effect.fn("DeskBridge.findRemote")(function* (words: string) {
      const rows = yield* getRaw("/remote/find", { words });
      return yield* decodeRemoteThreads(rows).pipe(
        Effect.mapError(
          (cause) =>
            new BridgeError({
              path: "/remote/find",
              message: `Invalid bridge find payload: ${cause.message}`,
              cause,
            }),
        ),
      );
    }),

    readRemoteThread: Effect.fn("DeskBridge.readRemoteThread")(function* (
      environmentId: string,
      threadId: string,
      count: number,
    ) {
      const rows = yield* getRaw("/remote/thread", { environmentId, threadId, count });
      return yield* decodeRemoteMessages(rows).pipe(
        Effect.mapError(
          (cause) =>
            new BridgeError({
              path: "/remote/thread",
              message: `Invalid bridge thread payload: ${cause.message}`,
              cause,
            }),
        ),
      );
    }),
  });
}
