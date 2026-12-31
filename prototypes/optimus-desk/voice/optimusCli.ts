import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { sanitizeChildEnv } from "./config.ts";
import { OptimusCliError } from "./errors.ts";
import { bare } from "./orders.ts";

export const CoopEntrySchema = Schema.Struct({
  title: Schema.String,
  name: Schema.String,
  threadId: Schema.String,
  environmentId: Schema.String,
  isLocal: Schema.optional(Schema.Boolean),
});
export type CoopEntry = typeof CoopEntrySchema.Type;

export interface RemoteThreadRef {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
}

const JsonCoopsArraySchema = Schema.Array(
  Schema.Struct({
    title: Schema.String,
    name: Schema.optional(Schema.String),
    threadId: Schema.String,
    environmentId: Schema.String,
    isLocal: Schema.optional(Schema.Boolean),
  }),
);

const JsonCoopsEnvelopeSchema = Schema.Struct({
  coops: JsonCoopsArraySchema,
});

const decodeCoopsArray = Schema.decodeUnknownSync(JsonCoopsArraySchema);
const decodeCoopsEnvelope = Schema.decodeUnknownSync(JsonCoopsEnvelopeSchema);

const COOP_NAMED_RE = /(?<![\p{L}\p{N}_])(?:coop|кооп)(?![\p{L}\p{N}_])/iu;

function sameWordList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Parse coop definitions from `./optimus projects` output.
 * Supports both JSON (array or `{ coops: [...] }`) and the current plain-text `COOPS` section.
 */
export function parseCoopsFromProjects(
  output: string,
  localEnvironmentId?: string,
): readonly CoopEntry[] {
  const trimmed = output.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const rows = Array.isArray(parsed)
        ? decodeCoopsArray(parsed)
        : decodeCoopsEnvelope(parsed).coops;
      return rows.map((row) => ({
        title: row.title,
        name: row.name ?? row.title,
        threadId: row.threadId,
        environmentId: row.environmentId,
        isLocal:
          row.isLocal ??
          (localEnvironmentId !== undefined && row.environmentId === localEnvironmentId),
      }));
    } catch {
      // Fall through to plain-text parser if output only looked like JSON.
    }
  }

  const lines = output.split(/\r?\n/);
  const entries: CoopEntry[] = [];
  let inCoopsSection = false;
  let pendingHead: { readonly title: string; readonly name: string } | null = null;

  for (const rawLine of lines) {
    if (/^COOPS\b/.test(rawLine)) {
      inCoopsSection = true;
      pendingHead = null;
      continue;
    }
    if (!inCoopsSection) continue;
    if (rawLine.trim() === "" || /^PROJECTS\b/.test(rawLine)) {
      if (entries.length > 0 || /^PROJECTS\b/.test(rawLine)) {
        inCoopsSection = false;
        pendingHead = null;
        continue;
      }
      continue;
    }

    if (/^\s+thread\s+/.test(rawLine)) {
      if (!pendingHead) continue;
      const match = /^\s+thread\s+(\S+)\s+environment\s+(.+?)\s*$/.exec(rawLine);
      if (match && match[1] && match[2]) {
        const threadId = match[1].trim();
        const envRaw = match[2].trim();
        const hasHereNote = /\(here:[^)]*\)$/.test(envRaw);
        const environmentId = envRaw.replace(/\s*\(here:[^)]*\)$/, "").trim();
        entries.push({
          title: pendingHead.title,
          name: pendingHead.name,
          threadId,
          environmentId,
          isLocal:
            hasHereNote ||
            (localEnvironmentId !== undefined && environmentId === localEnvironmentId),
        });
      }
      pendingHead = null;
      continue;
    }

    const dashIdx = rawLine.indexOf(" — ");
    if (dashIdx >= 0) {
      pendingHead = {
        title: rawLine.slice(0, dashIdx).trim(),
        name: rawLine.slice(dashIdx + 3).trim(),
      };
    } else {
      pendingHead = null;
    }
  }

  return entries;
}

export function matchCoops(coops: readonly CoopEntry[], query: string): readonly RemoteThreadRef[] {
  const words = bare(query);
  if (words.length === 0) return [];
  const named = COOP_NAMED_RE.test(query);
  const matched: Array<{ readonly notFull: number; readonly ref: RemoteThreadRef }> = [];

  for (const coop of coops) {
    if (!coop.environmentId || coop.environmentId === "-" || coop.isLocal) continue;
    const primaryName = coop.name.split(";")[0] ?? "";
    const names = [bare(coop.title), bare(primaryName)];
    const full = names.some((nameWords) => sameWordList(words, nameWords));
    const flat = names.flat();
    const prefixMatch =
      named && words.every((word) => flat.some((candidate) => candidate.startsWith(word)));
    if (full || prefixMatch) {
      matched.push({
        notFull: full ? 0 : 1,
        ref: {
          environmentId: coop.environmentId,
          threadId: coop.threadId,
          title: coop.title,
        },
      });
    }
  }

  matched.sort((a, b) => a.notFull - b.notFull);
  return matched.map((item) => item.ref);
}

export interface OptimusCliShape {
  readonly run: (args: readonly string[]) => Effect.Effect<string, OptimusCliError>;
  readonly projects: () => Effect.Effect<string, OptimusCliError>;
  readonly open: () => Effect.Effect<string, OptimusCliError>;
  readonly find: (query: string) => Effect.Effect<string, OptimusCliError>;
  readonly threads: (project: string) => Effect.Effect<string, OptimusCliError>;
  readonly coops: () => Effect.Effect<readonly CoopEntry[], OptimusCliError>;
}

export class OptimusCli extends Context.Service<OptimusCli, OptimusCliShape>()(
  "@t3tools/optimus-desk-voice/optimusCli",
) {}

export interface OptimusCliLiveOptions {
  readonly binaryPath: string;
  readonly localEnvironmentId?: string;
  readonly timeoutMs?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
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

async function readOptimusOutput(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
  timeoutMs: number,
): Promise<string> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- subprocess deadline guard for Bun.spawn
    timer = setTimeout(() => {
      timedOut = true;
      void terminateAndWait(proc).then(() => reject(new Error(`Timed out after ${timeoutMs}ms`)));
    }, timeoutMs);
  });

  try {
    const [stdout, stderr, exitCode] = await Promise.race([
      Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]),
      timeoutPromise,
    ]);
    if (timedOut) {
      throw new Error(`Timed out after ${timeoutMs}ms`);
    }
    return (exitCode === 0 ? stdout : stderr || stdout).trim();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function makeOptimusCliLive(options: OptimusCliLiveOptions): Layer.Layer<OptimusCli> {
  const timeoutMs = options.timeoutMs ?? 15_000;

  const run = Effect.fn("OptimusCli.run")(function* (args: readonly string[]) {
    const commandLabel = [options.binaryPath, ...args].join(" ");
    const childEnv = sanitizeChildEnv(options.env ?? process.env);

    return yield* Effect.acquireUseRelease(
      Effect.try({
        try: () =>
          Bun.spawn([options.binaryPath, ...args], {
            env: childEnv,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          }),
        catch: (cause) =>
          new OptimusCliError({
            command: commandLabel,
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      }),
      (proc) =>
        Effect.tryPromise({
          try: () => readOptimusOutput(proc, timeoutMs),
          catch: (cause) =>
            new OptimusCliError({
              command: commandLabel,
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        }),
      (proc) => Effect.promise(() => terminateAndWait(proc)),
    );
  });

  const projects = () => run(["projects"]);
  const open = () => run(["open"]);
  const find = (query: string) => run(["find", query]);
  const threads = (project: string) => run(["threads", project]);
  const coops = Effect.fn("OptimusCli.coops")(function* () {
    const raw = yield* projects();
    return parseCoopsFromProjects(raw, options.localEnvironmentId);
  });

  return Layer.succeed(OptimusCli, {
    run,
    projects,
    open,
    find,
    threads,
    coops,
  });
}
