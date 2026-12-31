import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { VcsProcessExitError } from "@t3tools/contracts/vcs";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import { cloneWorktreePaths, readWorktreeCowPaths } from "./worktreeCowClone.ts";

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-worktree-cow-" }),
  );
  const sourceRoot = path.join(tmp, "source");
  const worktreeRoot = path.join(tmp, "worktree");
  yield* fileSystem.makeDirectory(sourceRoot);
  yield* fileSystem.makeDirectory(worktreeRoot);
  const write = Effect.fnUntraced(function* (root: string, relative: string, content = relative) {
    const file = path.join(root, relative);
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(file, content);
  });
  return { fileSystem, path, tmp, sourceRoot, worktreeRoot, write };
});

/** Records each copy; the first `failures` of them leave half a copy behind and exit 1. */
const recordCopies = Effect.fnUntraced(function* (failures = 0) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const copies: Array<ReadonlyArray<string>> = [];
  const service = VcsProcess.VcsProcess.of({
    run: Effect.fnUntraced(function* (input) {
      copies.push([input.command, ...input.args]);
      const destination = input.args.at(-1)!;
      assert.isFalse(yield* fileSystem.exists(destination).pipe(Effect.orDie));
      if (copies.length <= failures) {
        yield* fileSystem.makeDirectory(destination).pipe(Effect.orDie);
        yield* fileSystem.writeFileString(path.join(destination, "partial"), "").pipe(Effect.orDie);
        return yield* new VcsProcessExitError({
          operation: input.operation,
          command: input.command,
          cwd: input.cwd,
          exitCode: 1,
          detail: "cp failed",
        });
      }
      return {
        exitCode: ChildProcessSpawner.ExitCode(0),
        stdout: "",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      };
    }),
  });
  return { copies, service };
});

it.layer(NodeServices.layer)("worktreeCowClone", (it) => {
  it.effect("takes t3.json paths only once the settings turn copying on", () =>
    Effect.gen(function* () {
      const { sourceRoot, write } = yield* fixture;
      yield* write(
        sourceRoot,
        "t3.json",
        JSON.stringify({
          worktreeCowPaths: ["node_modules", ".cache"],
          worktreeLayout: { create: "true", cowPaths: [".cache", "target"] },
        }),
      );
      const read = (worktreeCowEnabled: boolean, worktreeCowPaths: ReadonlyArray<string> = []) =>
        readWorktreeCowPaths({ worktreeCowEnabled, worktreeCowPaths }, sourceRoot);

      assert.deepEqual(yield* read(false), []);
      assert.deepEqual(yield* read(false, ["dist"]), []);
      assert.deepEqual(yield* read(true), ["node_modules", ".cache", "target"]);
      assert.deepEqual(yield* read(true, ["dist", "dist"]), ["dist"]);
    }),
  );

  it.effect.each([
    {
      platform: "linux" as const,
      failures: 0,
      options: [["-a", "--reflink=auto"]],
    },
    { platform: "darwin" as const, failures: 0, options: [["-c", "-R", "-p"]] },
    {
      platform: "darwin" as const,
      failures: 1,
      options: [
        ["-c", "-R", "-p"],
        ["-R", "-p"],
      ],
    },
    {
      platform: "darwin" as const,
      failures: 2,
      options: [
        ["-c", "-R", "-p"],
        ["-R", "-p"],
      ],
    },
    { platform: "win32" as const, failures: 0, options: [] },
  ])("runs $options.length copies on $platform after $failures failures", (scenario) =>
    Effect.gen(function* () {
      const { fileSystem, path, sourceRoot, worktreeRoot, write } = yield* fixture;
      yield* write(sourceRoot, "node_modules/dep/index.js");
      const { copies, service } = yield* recordCopies(scenario.failures);

      yield* cloneWorktreePaths({ sourceRoot, worktreeRoot, paths: ["node_modules"] }).pipe(
        Effect.provideService(VcsProcess.VcsProcess, service),
        Effect.provideService(HostProcess.Platform, scenario.platform),
      );

      const target = path.join(worktreeRoot, "node_modules");
      assert.deepEqual(
        copies,
        scenario.options.map((options) => [
          "cp",
          ...options,
          "--",
          path.join(sourceRoot, "node_modules"),
          target,
        ]),
      );
      // The recorder writes only partial copies, so nothing may be left of them.
      assert.isFalse(yield* fileSystem.exists(target));
    }),
  );

  it.effect("runs nothing for unsafe, missing and already present paths", () =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, sourceRoot, worktreeRoot, write } = yield* fixture;
      yield* write(tmp, "secret");
      yield* write(tmp, "outside/file");
      yield* write(sourceRoot, ".git/hooks/pre-commit");
      yield* write(sourceRoot, "tracked/file", "source");
      yield* write(worktreeRoot, "tracked/file", "worktree");
      yield* write(sourceRoot, "dangling");
      yield* fileSystem.symlink(path.join(tmp, "gone"), path.join(worktreeRoot, "dangling"));
      // Links above a path: one leads the read outside, the other the write.
      yield* fileSystem.symlink(path.join(tmp, "outside"), path.join(sourceRoot, "linked-source"));
      yield* fileSystem.symlink(path.join(sourceRoot, ".git"), path.join(sourceRoot, "git-link"));
      yield* fileSystem.symlink(
        path.join(sourceRoot, ".git/hooks"),
        path.join(sourceRoot, "git-hooks-link"),
      );
      yield* fileSystem.symlink(path.join(tmp, "outside"), path.join(sourceRoot, "outside-link"));
      yield* write(sourceRoot, "linked-target/nested/file");
      yield* fileSystem.symlink(
        path.join(tmp, "outside"),
        path.join(worktreeRoot, "linked-target"),
      );
      const { copies, service } = yield* recordCopies();

      yield* cloneWorktreePaths({
        sourceRoot,
        worktreeRoot,
        paths: [
          "",
          ".",
          "../secret",
          "tracked/../../secret",
          "/etc/passwd",
          ".git",
          ".GIT",
          ".git/hooks",
          "tracked/.git/config",
          "missing",
          "tracked",
          "tracked/file",
          "dangling",
          "linked-source/file",
          "git-link",
          "git-hooks-link",
          "outside-link",
          "linked-target/nested/file",
        ],
      }).pipe(
        Effect.provideService(VcsProcess.VcsProcess, service),
        Effect.provideService(HostProcess.Platform, "linux"),
      );

      // Subproject directory symlinked outside the worktree checkout root must be refused too.
      yield* write(sourceRoot, "sub/node_modules/pkg.js");
      yield* fileSystem.symlink(path.join(tmp, "outside"), path.join(worktreeRoot, "sub"));
      yield* cloneWorktreePaths({
        sourceRoot: path.join(sourceRoot, "sub"),
        sourceBoundaryRoot: sourceRoot,
        worktreeRoot: path.join(worktreeRoot, "sub"),
        worktreeBoundaryRoot: worktreeRoot,
        paths: ["node_modules"],
      }).pipe(
        Effect.provideService(VcsProcess.VcsProcess, service),
        Effect.provideService(HostProcess.Platform, "linux"),
      );

      assert.deepEqual(copies, []);
      assert.equal(
        yield* fileSystem.readFileString(path.join(worktreeRoot, "tracked/file")),
        "worktree",
      );
      assert.deepEqual(yield* fileSystem.readDirectory(path.join(tmp, "outside")), ["file"]);
    }),
  );
});

it.layer(VcsProcess.layer.pipe(Layer.provideMerge(NodeServices.layer)))(
  "worktreeCowClone on disk",
  (it) => {
    it.effect("copies folders with their links and modes, and never into themselves", (ctx) =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform !== "linux" && platform !== "darwin") return ctx.skip("Needs cp.");
        const { fileSystem, path, sourceRoot, write } = yield* fixture;
        const worktreeRoot = path.join(sourceRoot, ".cache/worktrees/thread");
        yield* fileSystem.makeDirectory(worktreeRoot, { recursive: true });
        yield* write(sourceRoot, "packages/app/node_modules/dep/cli.js", "run");
        const modules = path.join(sourceRoot, "packages/app/node_modules");
        yield* fileSystem.chmod(path.join(modules, "dep/cli.js"), 0o755);
        yield* fileSystem.symlink("dep", path.join(modules, "alias"));

        yield* cloneWorktreePaths({
          sourceRoot,
          worktreeRoot,
          paths: [".cache", "./packages/app/node_modules/"],
        });

        const copied = path.join(worktreeRoot, "packages/app/node_modules");
        assert.equal(yield* fileSystem.readFileString(path.join(copied, "dep/cli.js")), "run");
        assert.equal(
          Number((yield* fileSystem.stat(path.join(copied, "dep/cli.js"))).mode) & 0o777,
          0o755,
        );
        assert.equal(yield* fileSystem.readLink(path.join(copied, "alias")), "dep");
        assert.isFalse(yield* fileSystem.exists(path.join(worktreeRoot, ".cache")));
        // The copy is its own: writing to it leaves the source alone.
        yield* write(copied, "dep/cli.js", "changed");
        assert.equal(yield* fileSystem.readFileString(path.join(modules, "dep/cli.js")), "run");
      }),
    );
  },
);
