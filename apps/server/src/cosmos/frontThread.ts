import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * In the state folder: the thread that looks after stalled work and failed runs, as its id or its
 * `t3-thread:` link (which can lead to a linked environment). Read on demand so a new front thread
 * takes effect without a server restart.
 */
export const FRONT_THREAD_FILE = "front-thread";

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

export function readFrontThreadFromDir(input: {
  readonly fs: FileSystem.FileSystem;
  readonly path?: Path.Path | undefined;
  readonly stateDir: string;
  readonly hereId?: EnvironmentId | null;
}): Effect.Effect<FrontThread | null> {
  const filePath =
    input.path !== undefined
      ? input.path.join(input.stateDir, FRONT_THREAD_FILE)
      : `${input.stateDir.replace(/[\\/]+$/, "")}/${FRONT_THREAD_FILE}`;
  return input.fs.readFileString(filePath).pipe(
    Effect.map((text) => parseFrontThread(text, input.hereId)),
    Effect.orElseSucceed(() => null),
  );
}
