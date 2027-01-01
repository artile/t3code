import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { unsetInheritedGitRepositoryEnv } from "./gitRepositoryEnv.ts";

/** An empty global Git config in a private temp folder: a stray global write lands here, never on /dev/null. */
function emptyGlobalGitConfig(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-test-gitconfig-"));
  const file = NodePath.join(dir, "gitconfig");
  NodeFS.writeFileSync(file, "");
  return file;
}

// A test run started from `git bisect run`, `git rebase --exec` or a hook inherits GIT_DIR. Every git
// command a test or the code under test starts would then write into that repository.
// oxlint-disable-next-line t3code/no-global-process-runtime -- test bootstrap needs the real host before Effect is loaded.
const inherited = unsetInheritedGitRepositoryEnv(process.env, process.platform);
for (const name of Object.keys(inherited)) {
  delete process.env[name];
}

// Hooks, URL rewrites and excludes in the developer's global or system config would reach every fixture.
// Git for Windows special-cases the literal "/dev/null", so it is safer there than `NUL` or `os.devNull`.
// Elsewhere point at an empty file of this run: `git config --global` writes through a lock file and a
// rename, so under root a global write with GIT_CONFIG_GLOBAL=/dev/null replaces the /dev/null device
// with a regular file for the whole host (cosmobox, 2027-01-02).
// oxlint-disable-next-line t3code/no-global-process-runtime -- test bootstrap needs the real host before Effect is loaded.
process.env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "/dev/null" : emptyGlobalGitConfig();
process.env.GIT_CONFIG_NOSYSTEM = "1";
