import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import { resolveWorktreeCowPaths } from "@t3tools/shared/projectSettings";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as VcsProcess from "../vcs/VcsProcess.ts";

const COPY_TIMEOUT_MS = Duration.toMillis(Duration.minutes(5));

/** What new worktrees of a project copy. Reads t3.json only once the settings turn copying on. */
export const readWorktreeCowPaths = Effect.fn("worktreeCowClone.readPaths")(function* (
  settings: Pick<ServerSettings, "worktreeCowEnabled" | "worktreeCowPaths">,
  projectRoot: string,
) {
  if (!settings.worktreeCowEnabled) return [];
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectFile = yield* fileSystem
    .readFileString(path.join(projectRoot, T3_PROJECT_FILE_NAME))
    .pipe(
      Effect.map(parseT3ProjectFile),
      Effect.orElseSucceed(() => null),
    );
  return resolveWorktreeCowPaths(settings, projectFile);
});

/** The path without `.` segments, or null when it could leave its folder or touch Git's own files. */
const safeRelativePath = (path: Path.Path, configured: string): string | null => {
  if (path.isAbsolute(configured)) return null;
  const segments = configured.split(/[\\/]/u);
  if (segments.some((segment) => segment === ".." || segment.toLowerCase() === ".git")) return null;
  const relative = path.normalize(configured).replace(/[\\/]+$/u, "");
  return relative === "" || relative === "." ? null : relative;
};

const cloneOne = Effect.fn("worktreeCowClone.clonePath")(function* (input: {
  readonly sourceRoot: string;
  readonly worktreeRoot: string;
  readonly relative: string;
  readonly platform: "linux" | "darwin";
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* VcsProcess.VcsProcess;
  const { sourceRoot, worktreeRoot, relative, platform } = input;
  const source = path.join(sourceRoot, relative);
  const destination = path.join(worktreeRoot, relative);
  const present = (target: string) =>
    fileSystem.lstat(target).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
    );
  if (!(yield* present(source)) || (yield* present(destination))) return;

  // A tracked link above the path could lead either side out of its checkout.
  const sourceParent = yield* fileSystem.realPath(path.dirname(source));
  let destinationParent = path.dirname(destination);
  while (!(yield* present(destinationParent))) destinationParent = path.dirname(destinationParent);
  const realWorktreeRoot = yield* fileSystem.realPath(worktreeRoot);
  if (
    !isSameOrInsideProjectPath(yield* fileSystem.realPath(sourceRoot), sourceParent) ||
    !isSameOrInsideProjectPath(realWorktreeRoot, yield* fileSystem.realPath(destinationParent)) ||
    // A folder that holds the worktree would be copied into itself.
    isSameOrInsideProjectPath(path.join(sourceParent, path.basename(source)), realWorktreeRoot)
  ) {
    yield* Effect.logWarning("Skipped a worktree copy path that leaves its checkout", {
      worktreeRoot,
      path: relative,
    });
    return;
  }

  const removePartial = fileSystem
    .remove(destination, { recursive: true, force: true })
    .pipe(Effect.ignore({ log: true }));
  const copy = (...options: ReadonlyArray<string>) =>
    processes
      .run({
        operation: "worktreeCowClone.copy",
        command: "cp",
        args: [...options, "--", source, destination],
        cwd: sourceRoot,
        timeoutMs: COPY_TIMEOUT_MS,
        // Several worktrees are made at once; long copies must leave process slots for forge CLIs.
        concurrency: { key: "worktreeCowClone", limit: 2 },
      })
      .pipe(Effect.onError(() => removePartial));
  yield* fileSystem.makeDirectory(path.dirname(destination), { recursive: true });
  yield* platform === "linux"
    ? copy("-a", "--reflink=auto")
    : copy("-c", "-R", "-p").pipe(Effect.catch(() => copy("-R", "-p")));
});

/**
 * Copies `paths` from one checkout into a new worktree of it, sharing disk blocks where the file
 * system can. Best effort: it never replaces what the worktree already holds, and a path that
 * cannot be copied is logged and left out.
 */
export const cloneWorktreePaths = Effect.fn("worktreeCowClone.clonePaths")(function* (input: {
  readonly sourceRoot: string;
  readonly worktreeRoot: string;
  readonly paths: ReadonlyArray<string>;
}) {
  if (input.paths.length === 0) return;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const { sourceRoot, worktreeRoot } = input;
  if (platform !== "linux" && platform !== "darwin") {
    yield* Effect.logDebug("Worktree copy paths are not supported on this platform", { platform });
    return;
  }
  for (const configured of input.paths) {
    const relative = safeRelativePath(path, configured);
    if (relative === null) {
      yield* Effect.logWarning("Skipped an unsafe worktree copy path", {
        worktreeRoot,
        path: configured,
      });
      continue;
    }
    yield* cloneOne({ sourceRoot, worktreeRoot, relative, platform }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not copy a path into a new worktree", {
          worktreeRoot,
          path: relative,
          cause,
        }),
      ),
    );
  }
});
