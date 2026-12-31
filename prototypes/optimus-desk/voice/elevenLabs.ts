// oxlint-disable effecttsgo/global-fetch -- HTTP boundary adapter for ElevenLabs ConvAI API
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { ElevenLabsError } from "./errors.ts";

export interface ElevenLabsClientShape {
  readonly request: (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    timeoutMs?: number,
  ) => Effect.Effect<Record<string, unknown>, ElevenLabsError>;
}

export class ElevenLabsClient extends Context.Service<ElevenLabsClient, ElevenLabsClientShape>()(
  "@t3tools/optimus-desk-voice/elevenLabs/ElevenLabsClient",
) {}

export interface ElevenLabsLiveOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly defaultTimeoutMs?: number;
}

const JsonObjectSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeJsonObject = Schema.decodeUnknownEffect(JsonObjectSchema);
const encodeJsonUnknown = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

async function fetchConvAi(
  url: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  apiKey: string,
  encodedBody: string | undefined,
  timeoutMs: number,
): Promise<{ readonly status: number; readonly ok: boolean; readonly text: string }> {
  const headers: Record<string, string> = { "xi-api-key": apiKey };
  if (encodedBody !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(url, {
    method,
    headers,
    ...(encodedBody === undefined ? {} : { body: encodedBody }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  return { status: res.status, ok: res.ok, text };
}

export function makeElevenLabsLive(options: ElevenLabsLiveOptions): Layer.Layer<ElevenLabsClient> {
  const baseUrl = (options.baseUrl ?? "https://api.elevenlabs.io/v1/convai").replace(/\/+$/, "");
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;
  // Keep apiKey captured inside this closure, never in process.env or logs.
  const apiKey = options.apiKey;

  return Layer.succeed(ElevenLabsClient, {
    request: Effect.fn("ElevenLabsClient.request")(function* (
      method: "GET" | "POST" | "PATCH" | "DELETE",
      path: string,
      body?: unknown,
      timeoutMs?: number,
    ) {
      const cleanPath = path.replace(/^\/+/, "");
      const url = `${baseUrl}/${cleanPath}`;
      const effectiveTimeout = timeoutMs ?? defaultTimeoutMs;
      const safePath = cleanPath.split("?")[0] ?? cleanPath;

      const encodedBody =
        body === undefined
          ? undefined
          : yield* encodeJsonUnknown(body).pipe(
              Effect.mapError(
                (cause) =>
                  new ElevenLabsError({
                    method,
                    path: safePath,
                    message: `Failed to encode ElevenLabs request body: ${cause.message}`,
                    cause,
                  }),
              ),
            );

      const response = yield* Effect.tryPromise({
        try: () => fetchConvAi(url, method, apiKey, encodedBody, effectiveTimeout),
        catch: (cause) =>
          new ElevenLabsError({
            method,
            path: safePath,
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      });

      if (!response.ok) {
        return yield* new ElevenLabsError({
          method,
          path: safePath,
          status: response.status,
          message: `${method} ${safePath}: ${response.status} ${response.text.slice(0, 600)}`,
        });
      }

      if (!response.text.trim()) return {};

      return yield* decodeJsonObject(response.text).pipe(
        Effect.mapError(
          (cause) =>
            new ElevenLabsError({
              method,
              path: safePath,
              message: `Invalid JSON object from ElevenLabs: ${cause.message}`,
              cause,
            }),
        ),
      );
    }),
  });
}
