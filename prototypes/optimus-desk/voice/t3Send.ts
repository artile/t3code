import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { sanitizeChildEnv } from "./config.ts";
import { T3SendError } from "./errors.ts";
import { cut } from "./orders.ts";

export const T3SendResultSchema = Schema.Struct({
  messageId: Schema.String,
  runId: Schema.optional(Schema.NullOr(Schema.String)),
  link: Schema.optional(Schema.NullOr(Schema.String)),
});
export type T3SendResult = typeof T3SendResultSchema.Type;

const decodeSendResultJson = Schema.decodeUnknownEffect(Schema.fromJsonString(T3SendResultSchema));

export interface T3SenderShape {
  readonly send: (threadId: string, text: string) => Effect.Effect<T3SendResult, T3SendError>;
}

export class T3Sender extends Context.Service<T3Sender, T3SenderShape>()(
  "@t3tools/optimus-desk-voice/t3Send/T3Sender",
) {}

export interface T3SenderLiveOptions {
  readonly stateDir: string;
  readonly t3Bin?: string;
  readonly timeoutMs?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

interface SpawnSendOutcome {
  readonly timedOut: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function spawnT3Send(
  t3Bin: string,
  threadId: string,
  text: string,
  stateDir: string,
  childEnv: Record<string, string>,
  timeoutMs: number,
): Promise<SpawnSendOutcome> {
  const proc = Bun.spawn([t3Bin, "thread", "send", threadId, "-", "--mode", "queue", "--json"], {
    cwd: stateDir,
    env: childEnv,
    stdin: new Response(text),
    stdout: "pipe",
    stderr: "pipe",
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<SpawnSendOutcome>((resolve) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- subprocess deadline guard for Bun.spawn
    timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Process may have already exited.
      }
      resolve({ timedOut: true, exitCode: -1, stdout: "", stderr: "" });
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]).then(([stdout, stderr, exitCode]) => ({
        timedOut: false,
        exitCode,
        stdout,
        stderr,
      })),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function makeT3SenderLive(options: T3SenderLiveOptions): Layer.Layer<T3Sender> {
  const t3Bin = options.t3Bin ?? "t3";
  const timeoutMs = options.timeoutMs ?? 90_000;

  return Layer.succeed(T3Sender, {
    send: Effect.fn("T3Sender.send")(function* (threadId: string, text: string) {
      const childEnv = sanitizeChildEnv(options.env ?? process.env);

      const rawOutput = yield* Effect.tryPromise({
        try: () => spawnT3Send(t3Bin, threadId, text, options.stateDir, childEnv, timeoutMs),
        catch: (cause) =>
          new T3SendError({
            timedOut: false,
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      });

      if (rawOutput.timedOut) {
        return yield* new T3SendError({
          timedOut: true,
          message: `t3 thread send timed out after ${timeoutMs}ms`,
        });
      }

      if (rawOutput.exitCode !== 0) {
        return yield* new T3SendError({
          timedOut: false,
          message: cut(rawOutput.stderr || rawOutput.stdout, 300),
        });
      }

      const lines = rawOutput.stdout
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
      const lastLine = lines[lines.length - 1] ?? "";

      return yield* decodeSendResultJson(lastLine).pipe(
        Effect.mapError(
          (cause) =>
            new T3SendError({
              timedOut: false,
              message: `Unexpected t3 thread send response: ${cause.message}`,
              cause,
            }),
        ),
      );
    }),
  });
}
