import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { sanitizeChildEnv } from "./config.ts";
import { T3SendError } from "./errors.ts";
import { cut } from "./orders.ts";

export const T3SendAnsweredSchema = Schema.Struct({
  delivery: Schema.Literal("answered"),
  threadId: Schema.optional(Schema.String),
  requestId: Schema.optional(Schema.String),
});

export const T3SendQueuedSchema = Schema.Struct({
  delivery: Schema.optional(Schema.String),
  messageId: Schema.String,
  runId: Schema.optional(Schema.NullOr(Schema.String)),
  link: Schema.optional(Schema.NullOr(Schema.String)),
});

export const T3SendResultSchema = Schema.Union([T3SendAnsweredSchema, T3SendQueuedSchema]);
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
  readonly signalCode: string | number | null;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function terminateAndWait(proc: ReturnType<typeof Bun.spawn>): Promise<void> {
  if (proc.exitCode !== null) return;
  try {
    proc.kill("SIGKILL");
  } catch {
    // Process may have already exited.
  }
  await proc.exited.catch(() => undefined);
}

async function readT3SendOutput(
  proc: Bun.Subprocess<Response, "pipe", "pipe">,
  timeoutMs: number,
): Promise<SpawnSendOutcome> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<SpawnSendOutcome>((resolve) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- subprocess deadline guard for Bun.spawn
    timer = setTimeout(() => {
      timedOut = true;
      void terminateAndWait(proc).then(() =>
        resolve({
          timedOut: true,
          signalCode: proc.signalCode ?? "SIGKILL",
          exitCode: -1,
          stdout: "",
          stderr: "",
        }),
      );
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([
      Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]).then(([stdout, stderr, exitCode]) => ({
        timedOut,
        signalCode: proc.signalCode,
        exitCode,
        stdout,
        stderr,
      })),
      timeoutPromise,
    ]);
    return timedOut ? { ...result, timedOut: true } : result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const AMBIGUOUS_SEND_RE =
  /unexpected\s+\S+\s+result|timed?\s*out|econnreset|socket hang up|epipe|broken pipe|aborted|terminated|fetch failed|tools\/call failed/i;

const CONFIRMED_REFUSAL_RE =
  /no running t3 code server|econnrefused|connection refused|ehostunreach|enetunreach|has no \S+ tool|no t3 code project matches|is waiting for an answer|refused|rejected|busy|locked|rate limit|unavailable|not found|queue is full|cannot send|\b(?:401|403|404|409|429|503)\b/i;

/**
 * Only retry a failed `t3 thread send` when stderr/stdout confirms the server did not accept the message.
 * Post-delivery decode failures (`unexpected t3_thread_send result`), mid-flight resets, and unknown errors
 * must not auto-retry because the message may already be queued.
 */
export function isConfirmedT3Refusal(output: string): boolean {
  if (!output.trim()) return false;
  if (AMBIGUOUS_SEND_RE.test(output)) return false;
  return CONFIRMED_REFUSAL_RE.test(output);
}

export function makeT3SenderLive(options: T3SenderLiveOptions): Layer.Layer<T3Sender> {
  const t3Bin = options.t3Bin ?? "t3";
  const timeoutMs = options.timeoutMs ?? 90_000;

  return Layer.succeed(T3Sender, {
    send: Effect.fn("T3Sender.send")(function* (threadId: string, text: string) {
      const childEnv = sanitizeChildEnv(options.env ?? process.env);

      const rawOutput = yield* Effect.acquireUseRelease(
        Effect.try({
          try: () =>
            Bun.spawn([t3Bin, "thread", "send", threadId, "-", "--mode", "queue", "--json"], {
              cwd: options.stateDir,
              env: childEnv,
              stdin: new Response(text),
              stdout: "pipe",
              stderr: "pipe",
            }),
          catch: (cause) =>
            new T3SendError({
              timedOut: false,
              retryable: true,
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        }),
        (proc) =>
          Effect.tryPromise({
            try: () => readT3SendOutput(proc, timeoutMs),
            // Once spawned, a read/stream error does not prove CLI refusal: never auto-retry.
            catch: (cause) =>
              new T3SendError({
                timedOut: false,
                retryable: false,
                message: cause instanceof Error ? cause.message : String(cause),
                cause,
              }),
          }),
        (proc) => Effect.promise(() => terminateAndWait(proc)),
      );

      if (rawOutput.timedOut) {
        return yield* new T3SendError({
          timedOut: true,
          retryable: false,
          message: `t3 thread send timed out after ${timeoutMs}ms`,
        });
      }

      if (rawOutput.signalCode !== null) {
        return yield* new T3SendError({
          timedOut: false,
          retryable: false,
          message: `t3 thread send terminated by signal ${rawOutput.signalCode}`,
        });
      }

      if (rawOutput.exitCode !== 0) {
        const detail = cut(rawOutput.stderr || rawOutput.stdout, 300);
        return yield* new T3SendError({
          timedOut: false,
          retryable: isConfirmedT3Refusal(detail),
          message: detail,
        });
      }

      const lines = rawOutput.stdout
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
      const lastLine = lines[lines.length - 1] ?? "";

      // Exit code 0 means T3 accepted the command: never auto-retry on decode mismatch.
      return yield* decodeSendResultJson(lastLine).pipe(
        Effect.mapError(
          (cause) =>
            new T3SendError({
              timedOut: false,
              retryable: false,
              message: `Unexpected t3 thread send response: ${cause.message}`,
              cause,
            }),
        ),
      );
    }),
  });
}
