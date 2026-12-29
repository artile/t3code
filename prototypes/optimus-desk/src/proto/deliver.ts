// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers -- plain Node dev proto deliverer
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export interface DeliveryResult {
  readonly delivered: boolean;
  readonly thread: string | null;
  readonly error?: string;
}

export interface Sender {
  readonly write: (message: string) => Promise<DeliveryResult>;
  readonly isAlive: () => boolean;
  readonly kill: () => void;
}

export interface Deliverer {
  readonly thread: string | null;
  readonly deliver: (message: string) => Promise<DeliveryResult>;
  readonly kill: () => void;
}

export interface DelivererDeps {
  readonly thread: string | undefined;
  readonly startSteerer?: (thread: string) => Sender;
  readonly sendOnce?: (thread: string, message: string) => Promise<DeliveryResult>;
}

const trimError = (text: string) => text.trim().slice(0, 400);

export function resolveT3Binary(): string {
  if (process.env.PROTO_T3_BIN) return process.env.PROTO_T3_BIN;
  const which = NodeChildProcess.spawnSync("sh", ["-c", "command -v t3"], { encoding: "utf8" });
  const found = (which.stdout ?? "").trim();
  if (found) return found;
  for (const candidate of [
    "/opt/homebrew/bin/t3",
    "/usr/local/bin/t3",
    NodePath.join(NodeOS.homedir(), ".t3", "bin", "t3"),
  ]) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  return "t3";
}

function parseSteerLine(line: string, thread: string, fallbackError: () => string): DeliveryResult {
  try {
    const parsed = JSON.parse(line) as { ok?: unknown; error?: unknown };
    if (parsed && parsed.ok === true) return { delivered: true, thread };
    return {
      delivered: false,
      thread,
      error:
        (typeof parsed?.error === "string" ? trimError(parsed.error) : "") ||
        fallbackError() ||
        "t3 steer returned ok=false",
    };
  } catch {
    return {
      delivered: false,
      thread,
      error: fallbackError() || `invalid t3 steer response: ${trimError(line)}`,
    };
  }
}

export function startSteerer(thread: string, binary = resolveT3Binary()): Sender {
  const child = NodeChildProcess.spawn(
    binary,
    ["thread", "send", thread, "--lines", "--mode", "steer"],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let alive = true;
  let exitCode: number | null = null;
  let lastStderr = "";
  let stdoutRest = "";
  const waiting: Array<(result: DeliveryResult) => void> = [];

  const errorNow = () =>
    trimError(lastStderr) ||
    (exitCode !== null ? `t3 steerer exited with code ${exitCode}` : "t3 steerer closed");

  const failAll = () => {
    const failure: DeliveryResult = { delivered: false, thread, error: errorNow() };
    while (waiting.length > 0) waiting.shift()?.(failure);
  };

  child.stderr.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    lastStderr = `${lastStderr}${text}`.slice(-4000);
    if (text.trim()) console.warn(`[desk-proto] t3 steer stderr: ${text.trim()}`);
  });

  child.stdout.on("data", (chunk: Buffer) => {
    stdoutRest += chunk.toString("utf8");
    const lines = stdoutRest.split("\n");
    stdoutRest = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const result = parseSteerLine(line, thread, errorNow);
      waiting.shift()?.(result);
    }
  });

  child.on("error", (error) => {
    alive = false;
    lastStderr = `${lastStderr}\n${String(error)}`.slice(-4000);
    failAll();
  });

  child.on("close", (code) => {
    alive = false;
    exitCode = code;
    failAll();
  });

  return {
    isAlive: () => alive,
    write: (message: string) =>
      new Promise<DeliveryResult>((resolve) => {
        if (!alive) return resolve({ delivered: false, thread, error: errorNow() });
        let settled = false;
        const finish = (result: DeliveryResult) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        };
        const timer = setTimeout(() => {
          const at = waiting.indexOf(finish);
          if (at >= 0) waiting.splice(at, 1);
          finish({
            delivered: false,
            thread,
            error: trimError(lastStderr) || "t3 steerer timed out after 10s",
          });
        }, 10_000);
        waiting.push(finish);
        try {
          child.stdin.write(`${JSON.stringify({ message })}\n`);
        } catch (error) {
          alive = false;
          const at = waiting.indexOf(finish);
          if (at >= 0) waiting.splice(at, 1);
          finish({
            delivered: false,
            thread,
            error: trimError(lastStderr) || `t3 steer stdin failed: ${trimError(String(error))}`,
          });
        }
      }),
    kill: () => {
      alive = false;
      try {
        child.kill();
      } catch {
        // Already exited.
      }
    },
  };
}

export function sendOnce(
  thread: string,
  message: string,
  binary = resolveT3Binary(),
): Promise<DeliveryResult> {
  return new Promise<DeliveryResult>((resolve) => {
    const child = NodeChildProcess.spawn(
      binary,
      ["thread", "send", "--mode", "auto", thread, "-"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (result: DeliveryResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignore.
      }
      finish({ delivered: false, thread, error: "t3 thread send timed out after 15s" });
    }, 15_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      finish({ delivered: false, thread, error: trimError(String(error)) });
    });
    child.on("close", (code) => {
      if (code === 0) return finish({ delivered: true, thread });
      const detail = trimError(stderr) || trimError(stdout);
      finish({
        delivered: false,
        thread,
        error: detail || `t3 thread send exited with code ${code}`,
      });
    });
    try {
      child.stdin.end(message);
    } catch (error) {
      try {
        child.kill();
      } catch {
        // Ignore.
      }
      finish({ delivered: false, thread, error: `t3 thread send stdin failed: ${String(error)}` });
    }
  });
}

export function createDeliverer(deps: DelivererDeps): Deliverer {
  const bound = deps.thread?.trim() ? deps.thread.trim() : null;
  const openSteerer = deps.startSteerer ?? ((thread: string) => startSteerer(thread));
  const fallbackSend =
    deps.sendOnce ?? ((thread: string, message: string) => sendOnce(thread, message));
  let steerer: Sender | undefined;

  const resetSteerer = () => {
    steerer?.kill();
    steerer = undefined;
  };

  return {
    thread: bound,
    async deliver(message: string): Promise<DeliveryResult> {
      if (bound === null)
        return { delivered: false, thread: null, error: "no target thread bound" };
      if (!steerer || !steerer.isAlive()) {
        resetSteerer();
        steerer = openSteerer(bound);
      }
      const steerResult = await steerer.write(message);
      if (steerResult.delivered) return steerResult;
      if (!steerer.isAlive() || steerResult.error?.includes("timed out")) resetSteerer();
      console.warn(
        `[desk-proto] steerer failed (${steerResult.error ?? "unknown"}), falling back to --mode auto`,
      );
      const fallbackResult = await fallbackSend(bound, message);
      if (fallbackResult.delivered) return fallbackResult;
      return {
        delivered: false,
        thread: bound,
        error: fallbackResult.error ?? steerResult.error ?? "delivery failed",
      };
    },
    kill: resetSteerer,
  };
}
