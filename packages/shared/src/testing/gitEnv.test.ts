import * as NodeFS from "node:fs";

import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

describe("git test setup", () => {
  it("starts tests without the repository selectors git exported to the run", async () => {
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    vi.stubEnv("GIT_DIR", "/repo/.git/worktrees/wt");
    vi.stubEnv("GIT_INDEX_FILE", "/repo/.git/worktrees/wt/index");
    vi.stubEnv("GIT_EDITOR", "true");

    vi.resetModules();
    await import("./gitEnv.ts");

    expect(process.env).not.toHaveProperty("GIT_DIR");
    expect(process.env).not.toHaveProperty("GIT_INDEX_FILE");
    expect(process.env.GIT_EDITOR).toBe("true");
  });

  // cosmobox, 2027-01-02: a global Git write under GIT_CONFIG_GLOBAL=/dev/null, run as root, replaced the
  // /dev/null device with a regular file for every user of the host.
  it.skipIf(process.platform === "win32")("points the global Git config at a private empty file, never /dev/null", async () => {
    vi.resetModules();
    await import("./gitEnv.ts");
    const file = process.env.GIT_CONFIG_GLOBAL;
    expect(file).toBeDefined();
    expect(file).not.toBe("/dev/null");
    expect(NodeFS.statSync(file!).isFile()).toBe(true);
  });
});
