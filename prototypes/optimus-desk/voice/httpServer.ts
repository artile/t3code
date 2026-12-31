// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers -- Bun Unix socket HTTP boundary & SSE heartbeat timer
import * as NodeFS from "node:fs";

import * as Effect from "effect/Effect";

import type { ElevenLabsError } from "./errors.ts";
import { ActionStore, type VoiceSseEvent } from "./store.ts";
import { VoiceService } from "./voiceService.ts";

const COMMON_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

const MAX_POST_BODY_BYTES = 32_000;
const SSE_HEARTBEAT_MS = 10_000;

function jsonResponse(status: number, body: unknown): Response {
  const payload = JSON.stringify(body);
  const headers: Record<string, string> = {
    ...COMMON_HEADERS,
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(payload, "utf8")),
  };
  if (status >= 400) {
    headers["Connection"] = "close";
  }
  return new Response(payload, { status, headers });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unwrapElevenLabsError(cause: unknown): ElevenLabsError | null {
  if (typeof cause === "object" && cause !== null && "_tag" in cause) {
    if ((cause as { _tag?: unknown })._tag === "ElevenLabsError") {
      return cause as ElevenLabsError;
    }
  }
  // Effect FiberFailure wraps the original failure in cause or Symbol.
  if (cause instanceof Error && "cause" in cause) {
    return unwrapElevenLabsError((cause as { cause?: unknown }).cause);
  }
  return null;
}

export interface VoiceHttpServerOptions {
  readonly socketPath: string;
  readonly heartbeatMs?: number;
}

export interface RunningVoiceHttpServer {
  readonly socketPath: string;
  readonly stop: () => void;
}

export interface VoiceHttpRuntime {
  readonly runPromise: <A, E>(
    effect: Effect.Effect<A, E, VoiceService | ActionStore>,
  ) => Promise<A>;
}

export function startVoiceHttpServer(
  runtime: VoiceHttpRuntime,
  options: VoiceHttpServerOptions,
): RunningVoiceHttpServer {
  const heartbeatMs = options.heartbeatMs ?? SSE_HEARTBEAT_MS;

  // Safe to remove stale socket/symlink because voice.lock guarantees single ownership.
  try {
    const stat = NodeFS.lstatSync(options.socketPath);
    if (stat.isSocket() || stat.isSymbolicLink()) {
      NodeFS.unlinkSync(options.socketPath);
    }
  } catch {
    // Does not exist yet.
  }

  const encoder = new TextEncoder();

  const server = Bun.serve({
    unix: options.socketPath,
    idleTimeout: 0,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      const path = url.pathname;

      if (req.method === "GET") {
        if (path === "/config") {
          const cfg = await runtime.runPromise(
            Effect.service(VoiceService).pipe(Effect.map((svc) => svc.getPublicConfig())),
          );
          return jsonResponse(200, cfg);
        }

        if (path === "/events") {
          const store = await runtime.runPromise(Effect.service(ActionStore));
          let unsubscribe: (() => void) | null = null;
          let heartbeat: ReturnType<typeof setInterval> | null = null;
          let closed = false;

          const cleanup = () => {
            if (closed) return;
            closed = true;
            if (heartbeat) {
              clearInterval(heartbeat);
              heartbeat = null;
            }
            if (unsubscribe) {
              unsubscribe();
              unsubscribe = null;
            }
          };

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const sendChunk = (line: string) => {
                if (closed) return;
                try {
                  controller.enqueue(encoder.encode(line));
                } catch {
                  cleanup();
                }
              };
              const onEvent = (event: VoiceSseEvent) => {
                sendChunk(`data: ${JSON.stringify(event)}\n\n`);
              };
              unsubscribe = store.subscribe(onEvent);
              heartbeat = setInterval(() => {
                sendChunk(": alive\n\n");
              }, heartbeatMs);
            },
            cancel() {
              cleanup();
            },
          });

          return new Response(stream, {
            status: 200,
            headers: {
              ...COMMON_HEADERS,
              "Content-Type": "text/event-stream",
              Connection: "close",
            },
          });
        }

        return jsonResponse(404, { error: "Немає." });
      }

      if (req.method === "POST") {
        if (req.headers.get("content-type") !== "application/json") {
          return jsonResponse(403, { error: "Заборонено." });
        }

        const isKnownRoute =
          path === "/call/start" ||
          path === "/call/live" ||
          path === "/call/end" ||
          path === "/read" ||
          path === "/propose" ||
          path === "/confirm" ||
          path === "/cancel";

        if (!isKnownRoute) {
          return jsonResponse(404, { error: "Немає." });
        }

        const rawBytes = new Uint8Array(await req.arrayBuffer());
        if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_POST_BODY_BYTES) {
          return jsonResponse(413, { error: "Немає." });
        }

        let body: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(new TextDecoder().decode(rawBytes));
          if (!isPlainObject(parsed)) {
            throw new Error("not an object");
          }
          body = parsed;
        } catch (error) {
          console.error(path, error);
          return jsonResponse(500, { error: "Збій на сервері." });
        }

        try {
          const result = await runtime.runPromise(
            Effect.gen(function* () {
              const svc = yield* VoiceService;
              switch (path) {
                case "/call/start":
                  return yield* svc.callStart();
                case "/call/live":
                  return yield* svc.noteCall(body, false);
                case "/call/end":
                  return yield* svc.noteCall(body, true);
                case "/read":
                  return { text: yield* svc.readState(body.what, body.query) };
                case "/propose":
                  return { text: yield* svc.propose(body) };
                case "/confirm":
                  return { text: yield* svc.confirm(body) };
                case "/cancel":
                  return { text: yield* svc.cancel(body) };
              }
            }),
          );
          return jsonResponse(200, result);
        } catch (error) {
          const eleven = unwrapElevenLabsError(error);
          if (eleven && eleven.status !== undefined) {
            console.error("elevenlabs:", eleven.status);
            return jsonResponse(502, { error: `ElevenLabs відповів ${eleven.status}.` });
          }
          console.error(path, error);
          return jsonResponse(500, { error: "Збій на сервері." });
        }
      }

      return jsonResponse(404, { error: "Немає." });
    },
  });

  try {
    NodeFS.chmodSync(options.socketPath, 0o600);
  } catch {
    // Ignore on platforms where chmod on unix socket is unsupported.
  }

  return {
    socketPath: options.socketPath,
    stop: () => {
      server.stop(true);
      try {
        NodeFS.unlinkSync(options.socketPath);
      } catch {
        // Ignore if already unlinked.
      }
    },
  };
}
