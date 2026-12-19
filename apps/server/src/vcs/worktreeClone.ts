import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

/**
 * Helpers for the "clone" worktree strategy: a new worktree starts as a
 * copy-on-write clone of the project checkout (APFS on macOS, XFS/Btrfs
 * reflink on Linux), and git then rewrites only the files that differ from
 * the worktree's commit.
 */

/** A clone step failed; the caller falls back to a plain checkout. */
export class WorktreeCloneError extends Schema.TaggedError<WorktreeCloneError>()(
  "WorktreeCloneError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

/** One `cp` call: copy every source into the destination folder. */
export interface CloneBatch {
  readonly sources: readonly string[];
  readonly destination: string;
}

export interface ClonePlan {
  /** Folders to create in the destination, parents first, before any batch runs. */
  readonly directories: readonly string[];
  readonly batches: readonly CloneBatch[];
}

/**
 * Ignored paths of the project checkout that a clone never takes: per-checkout
 * scratch state (local databases, stack state, run logs) and local env overrides.
 * Sharing them would let a new worktree read the project checkout's own state.
 */
export const DEFAULT_CLONE_EXCLUDES: readonly string[] = [".scratch", ".env.local"];

/** Every worktree path in `git worktree list --porcelain -z` output, prunable or not. */
export function parseWorktreeListPaths(stdout: string): string[] {
  return stdout
    .split("\0")
    .filter((field) => field.startsWith("worktree "))
    .map((field) => field.slice("worktree ".length));
}

/**
 * The candidates that sit strictly inside `root`, relative to it. Linked
 * worktrees kept inside the project checkout (for example
 * `.claude/worktrees/x`) must not be cloned: their `.git` file points at the
 * same admin folder, so a copy would be a second checkout that shares one index.
 */
export function nestedRelativePaths(
  path: Path.Path,
  root: string,
  candidates: readonly string[],
): string[] {
  const nested = new Set<string>();
  for (const candidate of candidates) {
    const relative = path.relative(root, candidate);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    nested.add(relative);
  }
  return [...nested];
}

/**
 * Plan the `cp -c -R` calls that copy `sourceRoot` without `.git` and the excluded paths.
 * A folder is walked only when an excluded path sits inside it; otherwise it is copied whole.
 * Excluded paths must be real folders (as git reports them), so a symlink is never walked.
 */
export const planClone = Effect.fn("planClone")(function* (input: {
  readonly sourceRoot: string;
  readonly destinationRoot: string;
  readonly excludes: readonly string[];
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const excluded = new Set([".git", ...input.excludes]);
  const directories: string[] = [];
  const batches: CloneBatch[] = [];

  const visit: (relativeDirectory: string) => Effect.Effect<void, PlatformError.PlatformError> =
    Effect.fn("planClone.visit")(function* (relativeDirectory: string) {
      const names = yield* fileSystem.readDirectory(
        relativeDirectory === ""
          ? input.sourceRoot
          : path.join(input.sourceRoot, relativeDirectory),
      );
      const sources: string[] = [];
      for (const name of names.toSorted()) {
        const relative = relativeDirectory === "" ? name : path.join(relativeDirectory, name);
        if (excluded.has(relative)) continue;
        const prefix = `${relative}${path.sep}`;
        if ([...excluded].some((entry) => entry.startsWith(prefix))) {
          directories.push(relative);
          yield* visit(relative);
          continue;
        }
        sources.push(path.join(input.sourceRoot, relative));
      }
      if (sources.length > 0) {
        batches.push({
          sources,
          destination:
            relativeDirectory === ""
              ? input.destinationRoot
              : path.join(input.destinationRoot, relativeDirectory),
        });
      }
    });

  yield* visit("");
  return { directories, batches } satisfies ClonePlan;
});

/** Keep each `cp` argument list well under ARG_MAX. */
const MAX_SOURCES_PER_COPY = 256;

/**
 * Python that calls clonefile(2) once per source: one call clones a whole folder
 * in the kernel, ~25x faster than `cp -c -R` file by file. Run as
 * `python3 -I -c CLONEFILE_SCRIPT <destination> <source>...`; a refused source uses `cp -c -R -p`.
 */
const CLONEFILE_SCRIPT = [
  "import ctypes, os, subprocess, sys",
  'libc = ctypes.CDLL("libc.dylib", use_errno=True)',
  "dest = sys.argv[1]",
  "for src in sys.argv[2:]:",
  "    target = os.path.join(dest, os.path.basename(src))",
  "    if libc.clonefile(src.encode(), target.encode(), 0) != 0:",
  '        subprocess.run(["/bin/cp", "-c", "-R", "-p", src, dest + "/"], check=True)',
].join("\n");

/** Arguments for `/usr/bin/python3` that run CLONEFILE_SCRIPT, split like cloneCopyArgs. */
export function cloneFileArgs(batch: CloneBatch): string[][] {
  const calls: string[][] = [];
  for (let start = 0; start < batch.sources.length; start += MAX_SOURCES_PER_COPY) {
    calls.push([
      "-I",
      "-c",
      CLONEFILE_SCRIPT,
      batch.destination,
      ...batch.sources.slice(start, start + MAX_SOURCES_PER_COPY),
    ]);
  }
  return calls;
}

/** Copy binary for clone operations (`cp` via PATH on Linux/NixOS, `/bin/cp` on macOS). */
export function cloneCopyCommand(platform: NodeJS.Platform = "darwin"): string {
  return platform === "linux" ? "cp" : "/bin/cp";
}

/** Arguments for cloning a single file (`cp -a --reflink=always` on Linux, `cp -c` on macOS). */
export function cloneSingleFileArgs(
  source: string,
  destination: string,
  platform: NodeJS.Platform = "darwin",
): string[] {
  return platform === "linux"
    ? ["-a", "--reflink=always", source, destination]
    : ["-c", source, destination];
}

/**
 * Arguments for `cp`: copy-on-write clone (`-c -R -p` on macOS, `-a --reflink=always` on Linux),
 * recurse without following symlinks, keep times and modes.
 */
export function cloneCopyArgs(batch: CloneBatch, platform: NodeJS.Platform = "darwin"): string[][] {
  const prefix = platform === "linux" ? ["-a", "--reflink=always"] : ["-c", "-R", "-p"];
  const calls: string[][] = [];
  for (let start = 0; start < batch.sources.length; start += MAX_SOURCES_PER_COPY) {
    calls.push([
      ...prefix,
      ...batch.sources.slice(start, start + MAX_SOURCES_PER_COPY),
      `${batch.destination}/`,
    ]);
  }
  return calls;
}
