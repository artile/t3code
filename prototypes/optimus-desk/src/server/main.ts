// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers -- a plain Node program, with no Effect runtime
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";

import type { Bridge } from "../shared/protocol.ts";
import { openBridgeSocket } from "./bridgeSocket.ts";
import { FAKE, OPEN, readConfig, STATE, type DeskConfig } from "./config.ts";
import { openEvents } from "./events.ts";
import { openDesk } from "./http.ts";
import { openPush } from "./push.ts";
import { openSignIn } from "./signIn.ts";
import { keepVoice } from "./voice.ts";

const key = process.env.ELEVENLABS_API_KEY;
for (const name of Object.keys(process.env))
  if (/KEY|SECRET|TOKEN|INFISICAL/.test(name)) delete process.env[name];
process.umask(0o077);

async function openBridge(config: DeskConfig): Promise<Bridge> {
  if (FAKE) return (await import("./fakeBridge.ts")).startFakeBridge();
  // @ts-ignore -- the other part of the desk
  return (await import("../bridge/index.ts")).startBridge(config);
}

const config = readConfig();
NodeFS.chmodSync(STATE, 0o700);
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
    server.requestTimeout = 120_000;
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
const signIn = openSignIn(STATE);
const events = openEvents(bridge);
const push = openPush(STATE, bridge);
const desk = openDesk(config, bridge, signIn, events, { push });
const remote = openBridgeSocket(bridge);
const voice = keepVoice(!FAKE || (key !== undefined && !OPEN), key);
answer = desk.handle;
console.log(`the desk is ready${FAKE ? ` with fake data${OPEN ? ", no sign-in" : ""}` : ""}`);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 3000).unref();
  desk.close();
  push.close();
  events.close();
  voice.stop();
  remote.close();
  servers.forEach((server) => {
    server.close();
    server.closeAllConnections();
  });
  void bridge.close().finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
