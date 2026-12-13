// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, t3code/no-global-process-runtime -- Plain Node CLI, the last step of fork:build on macOS.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ForkVersionError,
  liveSources,
  resolveForkDesktopVersion,
} from "./fork-desktop-version.ts";

/**
 * Fork: builds release-fork/mac-arm64 for scripts/omp-fork-app.sh with the version of the upstream
 * nightly the fork sits on. The previous build moves to release-fork.prev.
 */
const root = new URL("../", import.meta.url).pathname;
if (process.platform !== "darwin" || process.env.T3CODE_FORK_SKIP_DESKTOP === "1") {
  console.log("Skipped the desktop app build (macOS only; T3CODE_FORK_SKIP_DESKTOP=1 skips it).");
  process.exit(0);
}
let version: string;
try {
  version = resolveForkDesktopVersion(liveSources(root)).version;
} catch (error) {
  console.error(error instanceof ForkVersionError ? error.message : error);
  process.exit(1);
}
const output = NodePath.join(root, "release-fork");
const previous = NodePath.join(root, "release-fork.prev");
if (NodeFS.existsSync(output)) {
  NodeFS.rmSync(previous, { recursive: true, force: true });
  NodeFS.renameSync(output, previous);
}
console.log(`Building the desktop app ${version} (upstream nightly the fork sits on).`);
const result = NodeChildProcess.spawnSync(
  process.execPath,
  [
    NodePath.join(root, "scripts/build-desktop-artifact.ts"),
    "--platform",
    "mac",
    "--target",
    "dir",
    "--arch",
    "arm64",
    "--build-version",
    version,
    "--output-dir",
    "release-fork",
  ],
  { cwd: root, stdio: "inherit" },
);
process.exit(result.status ?? 1);
