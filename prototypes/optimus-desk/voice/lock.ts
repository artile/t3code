// oxlint-disable effecttsgo/node-builtin-import -- POSIX exclusive PID lockfile
import * as NodeFS from "node:fs";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { LockError } from "./errors.ts";

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

function readLockPid(lockPath: string): number | null {
  try {
    const raw = NodeFS.readFileSync(lockPath, "utf8").trim();
    if (!raw) return null;
    const pid = Number.parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function tryCreateOrReclaimLock(lockPath: string, myPid: number): boolean {
  try {
    const fd = NodeFS.openSync(lockPath, "wx", 0o600);
    try {
      NodeFS.writeFileSync(fd, `${myPid}\n`, "utf8");
    } finally {
      NodeFS.closeSync(fd);
    }
    return true;
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code !== "EEXIST") throw cause;
    const holderPid = readLockPid(lockPath);
    if (holderPid !== null && holderPid !== myPid && !isPidAlive(holderPid)) {
      try {
        // Re-verify PID immediately before unlinking to minimize races.
        if (readLockPid(lockPath) === holderPid) {
          NodeFS.unlinkSync(lockPath);
        }
      } catch {
        // Another contender may have already unlinked it.
      }
    }
    return false;
  }
}

export interface AcquiredLock {
  readonly lockPath: string;
  readonly pid: number;
  readonly release: () => void;
}

export interface AcquireLockOptions {
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
}

/**
 * Acquire an exclusive single-instance lock file using atomic `wx` creation and stale-PID recovery.
 * Two voice servers on one state folder could double-send actions.
 */
export const acquireVoiceLock = Effect.fn("Lock.acquireVoiceLock")(function* (
  lockPath: string,
  options?: AcquireLockOptions,
) {
  const maxAttempts = options?.maxAttempts ?? 50;
  const retryDelayMs = options?.retryDelayMs ?? 200;
  const myPid = process.pid;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const acquired = yield* Effect.try({
      try: () => tryCreateOrReclaimLock(lockPath, myPid),
      catch: (cause) =>
        new LockError({
          lockPath,
          message: `Failed to acquire lock ${lockPath}: ${cause instanceof Error ? cause.message : String(cause)}`,
          cause,
        }),
    });

    if (acquired) {
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        try {
          if (readLockPid(lockPath) === myPid) {
            NodeFS.unlinkSync(lockPath);
          }
        } catch {
          // Best-effort release on shutdown.
        }
      };
      return { lockPath, pid: myPid, release } satisfies AcquiredLock;
    }

    if (attempt + 1 < maxAttempts) {
      yield* Effect.sleep(Duration.millis(retryDelayMs));
    }
  }

  return yield* new LockError({
    lockPath,
    message: "another voice server holds this state folder",
  });
});

export const scopedVoiceLock = (lockPath: string, options?: AcquireLockOptions) =>
  Effect.acquireRelease(acquireVoiceLock(lockPath, options), (lock) =>
    Effect.sync(() => lock.release()),
  );
