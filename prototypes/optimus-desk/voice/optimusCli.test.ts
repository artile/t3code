// oxlint-disable effecttsgo/node-builtin-import, t3code/no-manual-effect-runtime-in-tests -- bun:test runner executes Effect via runPromise
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import {
  makeOptimusCliLive,
  matchCoops,
  OptimusCli,
  parseCoopsFromProjects,
} from "./optimusCli.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseCoopsFromProjects & matchCoops", () => {
  test("parses plain-text COOPS section from ./optimus projects output", () => {
    const sample = `COOPS (write to the coop's thread)
coop SALES — MyRemotely Sales; tickets SALES; repos -
    thread far1  environment env-box
coop VHR — VHR Client; tickets VHR; repos org/vhr; over worker
    thread far2  environment env-box
coop LOCAL — Local Coop; tickets LOC; repos -
    thread loc1  environment env-mac (here: no environmentId)
coop BROKEN — Missing Env; tickets BRK; repos -
    thread brk1  environment -

PROJECTS HERE (macmax, no environmentId)
MyRemotely — main app
    project p1  /Users/tao/Projects/myremotely
`;
    const coops = parseCoopsFromProjects(sample, "env-mac");
    expect(coops).toHaveLength(4);
    expect(coops[0]).toEqual({
      title: "coop SALES",
      name: "MyRemotely Sales; tickets SALES; repos -",
      threadId: "far1",
      environmentId: "env-box",
      isLocal: false,
    });
    expect(coops[2]?.isLocal).toBe(true);
    expect(coops[2]?.environmentId).toBe("env-mac");

    expect(matchCoops(coops, "sales")).toEqual([
      { environmentId: "env-box", threadId: "far1", title: "coop SALES" },
    ]);
    expect(matchCoops(coops, "coop@sales")).toEqual([
      { environmentId: "env-box", threadId: "far1", title: "coop SALES" },
    ]);
    expect(matchCoops(coops, "кооп vhr")).toEqual([
      { environmentId: "env-box", threadId: "far2", title: "coop VHR" },
    ]);
    // Prefix match works when "coop"/"кооп" is spoken, not without it
    expect(matchCoops(coops, "coop sal")).toEqual([
      { environmentId: "env-box", threadId: "far1", title: "coop SALES" },
    ]);
    expect(matchCoops(coops, "sal")).toEqual([]);
    // Local and environment "-" coops are excluded from remote routing
    expect(matchCoops(coops, "local")).toEqual([]);
    expect(matchCoops(coops, "broken")).toEqual([]);
  });

  test("parses JSON array and JSON envelope outputs", () => {
    const jsonEnvelope = JSON.stringify({
      coops: [
        {
          title: "coop MR",
          name: "MyRemotely",
          threadId: "t-mr",
          environmentId: "env-box",
        },
        {
          title: "coop HOME",
          name: "Local",
          threadId: "t-home",
          environmentId: "env-mac",
        },
      ],
    });
    const parsed = parseCoopsFromProjects(jsonEnvelope, "env-mac");
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.isLocal).toBe(false);
    expect(parsed[1]?.isLocal).toBe(true);
    expect(matchCoops(parsed, "mr")).toEqual([
      { environmentId: "env-box", threadId: "t-mr", title: "coop MR" },
    ]);
  });

  test("handles missing CosmOS console line gracefully", () => {
    const sample = `COOPS (write to the coop's thread)
(no CosmOS console here: []; use t3_thread_list)

PROJECTS HERE (macmax, no environmentId)
`;
    expect(parseCoopsFromProjects(sample)).toEqual([]);
  });
});

describe("OptimusCli live subprocess integration", () => {
  test("invokes ./optimus CLI, strips secret env vars, and parses coops", async () => {
    const dir = NodeFS.mkdtempSync("/tmp/optimus-cli-test-");
    tempDirs.push(dir);
    const bin = NodePath.join(dir, "optimus");
    const envDump = NodePath.join(dir, "env.txt");

    NodeFS.writeFileSync(
      bin,
      `#!/bin/sh
env > "${envDump}"
case "$1" in
  projects)
    cat <<'EOF'
COOPS (write to the coop's thread)
coop SALES — MyRemotely Sales; tickets SALES; repos -
    thread far1  environment env-box

PROJECTS HERE (macmax, no environmentId)
EOF
    ;;
  open)
    echo "0 wait for Tao, 1 open"
    ;;
  find)
    echo "Found for: $2"
    ;;
  threads)
    echo "Threads of: $2"
    ;;
  failcmd)
    echo "boom stderr" >&2
    exit 2
    ;;
  slow)
    exec sleep 5
    ;;
esac
`,
      { mode: 0o755 },
    );

    const layer = makeOptimusCliLive({
      binaryPath: bin,
      localEnvironmentId: "env-mac",
      timeoutMs: 300,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        SAFE_VAR: "visible",
        ELEVENLABS_API_KEY: "super-secret-key",
        MY_SECRET: "nope",
        AUTH_TOKEN: "nope",
        INFISICAL_PROJECT_ID: "nope",
        T3CODE_TOKEN: "nope",
      },
    });

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const cli = yield* OptimusCli;
        const coops = yield* cli.coops();
        const open = yield* cli.open();
        const found = yield* cli.find("stripe");
        const threads = yield* cli.threads("MyRemotely");
        const failedText = yield* cli.run(["failcmd"]);
        return { coops, open, found, threads, failedText };
      }).pipe(Effect.provide(layer)),
    );

    expect(result.coops).toHaveLength(1);
    expect(result.coops[0]?.threadId).toBe("far1");
    expect(result.open).toBe("0 wait for Tao, 1 open");
    expect(result.found).toBe("Found for: stripe");
    expect(result.threads).toBe("Threads of: MyRemotely");
    expect(result.failedText).toBe("boom stderr");

    // Verify zero secrets leaked into child process environment
    const seenEnv = NodeFS.readFileSync(envDump, "utf8");
    expect(seenEnv).toContain("SAFE_VAR=visible");
    expect(seenEnv).not.toContain("ELEVENLABS_API_KEY");
    expect(seenEnv).not.toContain("MY_SECRET");
    expect(seenEnv).not.toContain("AUTH_TOKEN");
    expect(seenEnv).not.toContain("INFISICAL_PROJECT_ID");
    expect(seenEnv).not.toContain("T3CODE_TOKEN");

    // Verify timeout produces typed OptimusCliError
    const exit = await Effect.runPromise(
      Effect.service(OptimusCli).pipe(
        Effect.flatMap((cli) => cli.run(["slow"])),
        Effect.result,
        Effect.provide(layer),
      ),
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(exit.failure._tag).toBe("OptimusCliError");
      expect(exit.failure.message).toContain("Timed out");
    }

    // Verify fiber interruption kills the spawned child process
    const pidFile = NodePath.join(dir, "slow.pid");
    const pidBin = NodePath.join(dir, "optimus-pid");
    NodeFS.writeFileSync(pidBin, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`, {
      mode: 0o755,
    });
    const slowLayer = makeOptimusCliLive({ binaryPath: pidBin, timeoutMs: 10_000 });
    await Effect.runPromise(
      Effect.gen(function* () {
        const cli = yield* OptimusCli;
        const fiber = yield* Effect.forkChild(cli.run(["hold"]));
        for (let i = 0; i < 40 && !NodeFS.existsSync(pidFile); i++) {
          yield* Effect.promise(() => Bun.sleep(15));
        }
        yield* Fiber.interrupt(fiber);
      }).pipe(Effect.provide(slowLayer)),
    );
    const childPid = Number.parseInt(NodeFS.readFileSync(pidFile, "utf8").trim(), 10);
    expect(Number.isInteger(childPid)).toBe(true);
    let alive = true;
    try {
      process.kill(childPid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  });
});
