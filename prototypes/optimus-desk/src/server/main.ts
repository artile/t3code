// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers -- a plain Node program, with no Effect runtime
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";

import type { Bridge, BridgeConfig } from "../shared/protocol.ts";
import { openBridgeSocket } from "./bridgeSocket.ts";
import { FAKE, headlessConfig, OPEN, readConfig, STATE, type DeskConfig } from "./config.ts";
import { openEvents } from "./events.ts";
import { openDesk, openHeadlessBridge } from "./http.ts";
import { openPush } from "./push.ts";
import {
  createLatestScreenshotStore,
  MIN_SCREENSHOT_TOKEN_LEN,
  openScreenshotIngest,
} from "./screenshots.ts";
import { openSignIn } from "./signIn.ts";
import { keepVoice } from "./voice.ts";

const headless =
  process.argv.includes("--headless-bridge") || process.env.DESK_HEADLESS_BRIDGE === "1";
const config = headless ? headlessConfig() : readConfig();
const key = headless ? undefined : process.env.ELEVENLABS_API_KEY;
for (const name of Object.keys(process.env))
  if (/KEY|SECRET|TOKEN|INFISICAL/.test(name)) delete process.env[name];
process.umask(0o077);

async function openBridge(bridgeConfig: BridgeConfig): Promise<Bridge> {
  if (FAKE) return (await import("./fakeBridge.ts")).startFakeBridge();
  // @ts-ignore -- the other part of the desk
  return (await import("../bridge/index.ts")).startBridge(bridgeConfig);
}

if (!headless) NodeFS.chmodSync(STATE, 0o700);
const servers: NodeHttp.Server[] = [];
let answer: ReturnType<typeof openDesk>["handle"] | null = null;

/** The tailnet address may come up long after boot, so its listener waits for it. */
const listen = (host: string, port: number) =>
  new Promise<void>((resolve) => {
    const server = NodeHttp.createServer((req, res) => {
      if (answer) return answer(req, res);
      res.writeHead(503, { "Retry-After": "2" }).end();
    });
    server.headersTimeout = 10_000;
    server.maxConnections = 200;
    server.requestTimeout = 300_000;
    server.keepAliveTimeout = 75_000;
    server.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EADDRNOTAVAIL") {
        console.error(`cannot listen on ${host}:${port}: ${error.code ?? error.message}`);
        process.exit(1);
      }
      if (servers.includes(server)) return;
      console.error(`${host} is not up yet, next try in 5 s`);
      setTimeout(() => void listen(host, port), 5000);
      resolve();
    });
    server.listen(port, host, () => {
      servers.push(server);
      console.log(`listens on ${host}:${port}`);
      resolve();
    });
  });

// The ports come first: a second copy stops here, before it touches the sockets of the first.
await Promise.all(config.listen.map(([host, port]) => listen(host, port)));
const bridge = await openBridge(config);
const events = openEvents(bridge);

const screenshotStore = createLatestScreenshotStore({
  ttlMs: config.screenshotIngest?.ttlMs,
});
let screenshotIngestServer: NodeHttp.Server | null = null;
let screenshotIngest: ReturnType<typeof openScreenshotIngest> | null = null;

function openScreenshotIngestListener() {
  const ingestConfig = config.screenshotIngest;
  if (!headless || !ingestConfig) return;
  let token: string;
  try {
    token = NodeFS.readFileSync(ingestConfig.tokenFile, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      console.log(`screenshot ingest disabled: token file missing (${ingestConfig.tokenFile})`);
      return;
    }
    throw error;
  }
  if (token.length < MIN_SCREENSHOT_TOKEN_LEN) {
    console.error(
      `screenshot ingest disabled: token in ${ingestConfig.tokenFile} is shorter than ${MIN_SCREENSHOT_TOKEN_LEN} chars`,
    );
    return;
  }
  const ingest = openScreenshotIngest(screenshotStore, { token });
  const server = NodeHttp.createServer((req, res) => ingest.handle(req, res));
  server.headersTimeout = 10_000;
  server.maxConnections = 20;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 15_000;
  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error(
      `screenshot ingest cannot listen on ${ingestConfig.host}:${ingestConfig.port}: ${error.code ?? error.message}`,
    );
    process.exit(1);
  });
  server.listen(ingestConfig.port, ingestConfig.host, () => {
    console.log(`screenshot ingest listens on ${ingestConfig.host}:${ingestConfig.port}`);
  });
  screenshotIngest = ingest;
  screenshotIngestServer = server;
}

function openFullDesk(full: DeskConfig) {
  const signIn = openSignIn(STATE);
  const push = openPush(STATE, bridge);
  const desk = openDesk(full, bridge, signIn, events, { push, screenshots: screenshotStore });
  const remote = openBridgeSocket(bridge);
  const voice = keepVoice(!FAKE || (key !== undefined && !OPEN), key);
  return {
    handle: desk.handle,
    close() {
      desk.close();
      push.close();
      voice.stop();
      remote.close();
    },
  };
}

const desk = headless
  ? openHeadlessBridge(bridge, events, { ...config, screenshots: screenshotStore })
  : openFullDesk(config as DeskConfig);
answer = desk.handle;
openScreenshotIngestListener();
console.log(
  `the desk is ready${headless ? " (headless bridge)" : FAKE ? ` with fake data${OPEN ? ", no sign-in" : ""}` : ""}`,
);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 3000).unref();
  desk.close();
  screenshotIngest?.close();
  screenshotStore.clear();
  events.close();
  screenshotIngestServer?.close();
  screenshotIngestServer?.closeAllConnections();
  servers.forEach((server) => {
    server.close();
    server.closeAllConnections();
  });
  void bridge.close().finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
