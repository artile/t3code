// oxlint-disable-next-line effecttsgo/node-builtin-import -- runs the real clonefile(2) helper through /usr/bin/python3.
import * as NodeChildProcess from "node:child_process";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  cloneCopyArgs,
  cloneCopyCommand,
  cloneFileArgs,
  cloneSingleFileArgs,
  nestedRelativePaths,
  parseWorktreeListPaths,
  DEFAULT_CLONE_EXCLUDES,
  planClone,
} from "./worktreeClone.ts";

describe("worktreeClone", () => {
  it("lists every worktree path from porcelain output", () => {
    const stdout = [
      "worktree /repo",
      "HEAD abc",
      "branch refs/heads/main",
      "",
      "worktree /repo/.claude/worktrees/x",
      "HEAD def",
      "detached",
      "prunable gitdir file points to non-existent location",
      "",
      "",
    ].join("\0");
    assert.deepStrictEqual(parseWorktreeListPaths(stdout), ["/repo", "/repo/.claude/worktrees/x"]);
  });

  it.effect("keeps only paths strictly inside the root", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      assert.deepStrictEqual(
        nestedRelativePaths(path, "/repo", [
          "/repo",
          "/repo/.claude/worktrees/x",
          "/repo-other",
          "/elsewhere/y",
          "/repo/.claude/worktrees/x",
        ]),
        [path.join(".claude", "worktrees", "x")],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("copies folders whole and walks only into folders that hold an exclude", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "worktree-clone-plan-" });
      for (const file of [
        ".git/HEAD",
        "README.md",
        "src/index.ts",
        ".claude/skills/a.md",
        ".claude/worktrees/x/file",
        ".claude/worktrees/y/file",
      ]) {
        yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
        yield* fs.writeFileString(path.join(root, file), "");
      }

      const plan = yield* planClone({
        sourceRoot: root,
        destinationRoot: "/dest",
        excludes: [path.join(".claude", "worktrees", "x")],
      });

      assert.deepStrictEqual(plan.directories, [".claude", path.join(".claude", "worktrees")]);
      assert.deepStrictEqual(plan.batches, [
        {
          sources: [path.join(root, ".claude", "worktrees", "y")],
          destination: path.join("/dest", ".claude", "worktrees"),
        },
        {
          sources: [path.join(root, ".claude", "skills")],
          destination: path.join("/dest", ".claude"),
        },
        {
          sources: [path.join(root, "README.md"), path.join(root, "src")],
          destination: "/dest",
        },
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("never clones the default excludes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      for (const file of ["README.md", ".scratch/pg-test/PG_VERSION", ".env.local", ".env"]) {
        yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
        yield* fs.writeFileString(path.join(root, file), "");
      }

      const plan = yield* planClone({
        sourceRoot: root,
        destinationRoot: "/dest",
        excludes: DEFAULT_CLONE_EXCLUDES,
      });

      assert.deepStrictEqual(plan.directories, []);
      assert.deepStrictEqual(plan.batches, [
        { sources: [path.join(root, ".env"), path.join(root, "README.md")], destination: "/dest" },
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
    "clones folders and files with one clonefile call each",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "worktree-clonefile-" });
        const source = path.join(root, "src");
        const destination = path.join(root, "dest");
        yield* fs.makeDirectory(path.join(source, "node_modules", "a"), { recursive: true });
        yield* fs.writeFileString(path.join(source, "node_modules", "a", "index.js"), "x");
        yield* fs.writeFileString(path.join(source, "README.md"), "r");
        yield* fs.makeDirectory(destination);

        const [args] = cloneFileArgs({
          sources: [path.join(source, "node_modules"), path.join(source, "README.md")],
          destination,
        });
        const result = NodeChildProcess.spawnSync("/usr/bin/python3", args!, { encoding: "utf8" });

        assert.equal(result.status, 0, result.stderr);
        assert.equal(
          yield* fs.readFileString(path.join(destination, "node_modules", "a", "index.js")),
          "x",
        );
        assert.equal(yield* fs.readFileString(path.join(destination, "README.md")), "r");
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it("splits long source lists into several cp calls", () => {
    const sources = Array.from({ length: 300 }, (_, index) => `/src/${index}`);
    const calls = cloneCopyArgs({ sources, destination: "/dest" });
    assert.equal(calls.length, 2);
    assert.deepStrictEqual(calls[0]!.slice(0, 3), ["-c", "-R", "-p"]);
    assert.equal(calls[0]!.at(-1), "/dest/");
    assert.equal(calls[0]!.length + calls[1]!.length, 300 + 2 * 4);
  });

  it("uses GNU cp -a --reflink=always on linux", () => {
    assert.equal(cloneCopyCommand("linux"), "cp");
    assert.equal(cloneCopyCommand("darwin"), "/bin/cp");
    assert.deepStrictEqual(cloneSingleFileArgs("/src/index", "/dest/index", "linux"), [
      "-a",
      "--reflink=always",
      "/src/index",
      "/dest/index",
    ]);
    const calls = cloneCopyArgs({ sources: ["/src/a", "/src/b"], destination: "/dest" }, "linux");
    assert.deepStrictEqual(calls, [["-a", "--reflink=always", "/src/a", "/src/b", "/dest/"]]);
  });
});
