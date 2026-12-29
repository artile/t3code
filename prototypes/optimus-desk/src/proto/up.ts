// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-fetch -- plain Node detached launcher for desk proto
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { noteThread } from "./comments.ts";

const protoDir = import.meta.dirname;
const deskRoot = NodePath.resolve(protoDir, "../..");
const repoRoot = NodePath.resolve(deskRoot, "../..");
const scratchDir = NodePath.join(repoRoot, ".scratch/optimus-desk-proto");
const pidFile = NodePath.join(scratchDir, "server.pid");
const logFile = NodePath.join(scratchDir, "server.log");
const serveScript = NodePath.join(protoDir, "serve.ts");

const port = Number(process.env.DESK_PROTO_PORT ?? process.env.PROTO_PORT ?? 4472) || 4472;
const restart = process.env.DESK_PROTO_RESTART === "1" || process.env.PROTO_RESTART === "1";
const stateUrl = `http://127.0.0.1:${port}/__proto/state`;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function readPid(): number | undefined {
  try {
    const parsed = Number(NodeFS.readFileSync(pidFile, "utf8").trim());
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function probeState(): Promise<{ raw: string; thread: string | null } | undefined> {
  try {
    const res = await fetch(stateUrl, { signal: AbortSignal.timeout(800) });
    if (!res.ok) return undefined;
    const raw = await res.text();
    const parsed = JSON.parse(raw) as { thread?: string | null };
    return { raw, thread: parsed.thread ?? null };
  } catch {
    return undefined;
  }
}

async function stopPid(pid: number): Promise<void> {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }
  for (let i = 0; i < 40 && isAlive(pid); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const env: NodeJS.ProcessEnv = { ...process.env };
const expectedThread = noteThread(env) ?? null;
if (expectedThread) env.PROTO_THREAD = expectedThread;

const existingPid = readPid();
if (!restart && existingPid && isAlive(existingPid)) {
  const existing = await probeState();
  if (existing && existing.thread === expectedThread) {
    console.log(`[desk-proto:up] reused pid=${existingPid} state=${existing.raw}`);
    process.exit(0);
  }
}

if (existingPid && isAlive(existingPid)) {
  await stopPid(existingPid);
}
NodeFS.rmSync(pidFile, { force: true });
NodeFS.mkdirSync(scratchDir, { recursive: true, mode: 0o700 });

const logFd = NodeFS.openSync(logFile, "w", 0o600);
let pid: number | undefined;
try {
  const child = NodeChildProcess.spawn(process.execPath, [serveScript], {
    cwd: deskRoot,
    env,
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  child.unref();
  pid = child.pid;
} finally {
  NodeFS.closeSync(logFd);
}

if (!pid) {
  console.error("[desk-proto:up] failed to spawn serve.ts");
  process.exit(1);
}
NodeFS.writeFileSync(pidFile, `${pid}\n`, { mode: 0o600 });

const started = Date.now();
while (Date.now() - started < 20_000) {
  const ready = await probeState();
  if (ready) {
    const log = NodeFS.readFileSync(logFile, "utf8").trim();
    console.log(`[desk-proto:up] pid=${pid} log=${logFile}`);
    if (log) console.log(log);
    process.exit(0);
  }
  if (!isAlive(pid)) {
    const log = NodeFS.readFileSync(logFile, "utf8");
    console.error(`[desk-proto:up] server exited early:\n${log}`);
    NodeFS.rmSync(pidFile, { force: true });
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
}

console.error(`[desk-proto:up] timed out waiting for ${stateUrl} (check ${logFile})`);
process.exit(1);
