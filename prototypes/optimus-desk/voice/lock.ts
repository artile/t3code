// oxlint-disable effecttsgo/node-builtin-import -- POSIX flock(2) via bun:ffi + node:fs fd
import { dlopen, FFIType } from "bun:ffi";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { LockError } from "./errors.ts";

// LOCK_EX | LOCK_NB and LOCK_UN share identical numeric values on macOS (Darwin) and Linux.
const LOCK_EX_NB = 2 | 4;
const LOCK_UN = 8;

interface FlockLib {
  readonly symbols: {
    readonly flock: (fd: number, operation: number) => number;
  };
}

let cachedFlock: FlockLib | null = null;

function getFlock(): FlockLib {
  if (cachedFlock !== null) return cachedFlock;
  // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone Bun voice package selects libc by OS for flock(2)
  const libName = NodeOS.platform() === "darwin" ? "libSystem.B.dylib" : "libc.so.6";
  cachedFlock = dlopen(libName, {
    flock: {
      args: [FFIType.i32, FFIType.i32],
      returns: FFIType.i32,
    },
  });
  return cachedFlock;
}

function closeFdQuietly(fd: number): void {
  try {
    NodeFS.closeSync(fd);
  } catch {
    // Ignore close error on failed acquire.
  }
}

export interface AcquiredLock {
  readonly lockPath: string;
  readonly fd: number;
  readonly release: () => void;
}

export interface AcquireLockOptions {
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
}

/**
 * Acquire an exclusive non-blocking POSIX flock(2) on `voice.lock`.
 * Matches the legacy Python server's `fcntl.flock` lifecycle: the file stays on disk
 * (including empty files left by Python) and the kernel releases the lock when the fd closes.
 */
export const acquireVoiceLock = Effect.fn("Lock.acquireVoiceLock")(function* (
  lockPath: string,
  options?: AcquireLockOptions,
) {
  const maxAttempts = options?.maxAttempts ?? 50;
  const retryDelayMs = options?.retryDelayMs ?? 200;

  const { flockLib, fd } = yield* Effect.try({
    try: () => {
      const lib = getFlock();
      const flags = NodeFS.constants.O_RDWR | NodeFS.constants.O_CREAT;
      const openedFd = NodeFS.openSync(lockPath, flags, 0o600);
      try {
        NodeFS.fchmodSync(openedFd, 0o600);
      } catch {
        // Ignore if chmod on fd is unsupported.
      }
      return { flockLib: lib, fd: openedFd };
    },
    catch: (cause) =>
      new LockError({
        lockPath,
        message: `Failed to open lock ${lockPath}: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      }),
  });

  let acquired = false;
  return yield* Effect.gen(function* () {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const rc = flockLib.symbols.flock(fd, LOCK_EX_NB);
      if (rc === 0) {
        acquired = true;
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          try {
            flockLib.symbols.flock(fd, LOCK_UN);
          } catch {
            // Best-effort unlock.
          }
          closeFdQuietly(fd);
        };
        return { lockPath, fd, release } satisfies AcquiredLock;
      }

      if (attempt + 1 < maxAttempts) {
        yield* Effect.sleep(Duration.millis(retryDelayMs));
      }
    }

    return yield* new LockError({
      lockPath,
      message: "another voice server holds this state folder",
    });
  }).pipe(Effect.onExit(() => (acquired ? Effect.void : Effect.sync(() => closeFdQuietly(fd)))));
});

export const scopedVoiceLock = (lockPath: string, options?: AcquireLockOptions) =>
  Effect.acquireRelease(acquireVoiceLock(lockPath, options), (lock) =>
    Effect.sync(() => lock.release()),
  );
