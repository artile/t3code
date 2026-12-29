import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/**
 * In the state folder: the thread that looks after stalled work and failed runs, as its id or its
 * `t3-thread:` link (which can lead to a linked environment). Read on demand so a new front thread
 * takes effect without a server restart.
 */
export const FRONT_THREAD_FILE = "front-thread";
export const FRONT_ERROR_NOTIFIED_FILE = "front-error-notified.json";
/** Window for startup failure catch-up and pre-delivery error card suppression. */
export const FRONT_ERROR_RECENT_WINDOW_MS = 2 * 60 * 60_000;
export const FRONT_ERROR_NOTIFIED_LIMIT = 500;

const NotifiedRunsSchema = Schema.fromJsonString(Schema.Array(Schema.String));
export const decodeNotifiedFrontErrorRuns = Schema.decodeUnknownOption(NotifiedRunsSchema);
export const encodeNotifiedFrontErrorRuns = Schema.encodeUnknownOption(NotifiedRunsSchema);

export interface FrontThread {
  readonly threadId: ThreadId;
  /** Absent when the front thread lives in this server's own environment. */
  readonly environmentId?: EnvironmentId;
}

export function parseFrontThread(text: string, hereId?: EnvironmentId | null): FrontThread | null {
  const written = text.trim();
  if (written === "") return null;
  const link = parseThreadLinkHref(written);
  if (link === null && written.includes("://")) return null;
  if (link === null) {
    return { threadId: ThreadId.make(written) };
  }
  return link.environmentId === null || (hereId != null && link.environmentId === hereId)
    ? { threadId: link.threadId }
    : { threadId: link.threadId, environmentId: link.environmentId };
}

/** True when `threadId` in this environment is the configured front thread itself. */
export const isSelfFrontThread = (front: FrontThread, threadId: ThreadId): boolean =>
  front.environmentId === undefined && front.threadId === threadId;

const joinStateFile = (stateDir: string, file: string, path?: Path.Path) =>
  path !== undefined ? path.join(stateDir, file) : `${stateDir.replace(/[\\/]+$/, "")}/${file}`;

export function readFrontThreadFromDir(input: {
  readonly fs: FileSystem.FileSystem;
  readonly path?: Path.Path | undefined;
  readonly stateDir: string;
  readonly hereId?: EnvironmentId | null;
}): Effect.Effect<FrontThread | null> {
  return input.fs.readFileString(joinStateFile(input.stateDir, FRONT_THREAD_FILE, input.path)).pipe(
    Effect.map((text) => parseFrontThread(text, input.hereId)),
    Effect.orElseSucceed(() => null),
  );
}

export function readNotifiedFrontErrorRunsFromDir(input: {
  readonly fs: FileSystem.FileSystem;
  readonly path?: Path.Path | undefined;
  readonly stateDir: string;
}): Effect.Effect<ReadonlySet<string>> {
  return input.fs
    .readFileString(joinStateFile(input.stateDir, FRONT_ERROR_NOTIFIED_FILE, input.path))
    .pipe(
      Effect.map((raw) => {
        const decoded = decodeNotifiedFrontErrorRuns(raw);
        return Option.isSome(decoded)
          ? new Set(decoded.value.slice(-FRONT_ERROR_NOTIFIED_LIMIT))
          : new Set<string>();
      }),
      Effect.orElseSucceed(() => new Set<string>()),
    );
}
