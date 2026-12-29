// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- a plain Node program, with no Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";

import { BRIDGE_SOCKET, STATE, VOICE_SOCKET } from "./config.ts";
import { VOICE } from "./paths.ts";
import { API_HEADERS, refuse } from "./replies.ts";

/** Keeps the Python server alive. It alone gets the ElevenLabs key. */
export function keepVoice(key: string | undefined) {
  let child: NodeChildProcess.ChildProcess | null = null;
  let again: NodeJS.Timeout | null = null;
  let wait = 1000;
  let stopped = false;

  const start = () => {
    again = null;
    const startedAt = Date.now();
    NodeFS.rmSync(VOICE_SOCKET, { force: true });
    const { PATH, HOME, USER, LANG, TMPDIR } = process.env;
    child = NodeChildProcess.spawn("python3", ["-u", VOICE], {
      env: {
        PATH,
        HOME,
        USER,
        TMPDIR,
        LANG: LANG ?? "en_US.UTF-8",
        ELEVENLABS_API_KEY: key,
        OPTIMUS_DESK_STATE: STATE,
        OPTIMUS_DESK_VOICE_SOCKET: VOICE_SOCKET,
        OPTIMUS_DESK_BRIDGE_SOCKET: BRIDGE_SOCKET,
      },
      stdio: ["ignore", "inherit", "inherit"],
    });
    let ended = false;
    const next = (why: string) => {
      if (ended) return;
      ended = true;
      child = null;
      if (stopped) return;
      wait = Date.now() - startedAt > 60_000 ? 1000 : Math.min(wait * 2, 30_000);
      console.error(`voice stopped (${why}), it starts again in ${wait} ms`);
      again = setTimeout(start, wait);
    };
    child.on("exit", (code, signal) => next(String(signal ?? code)));
    child.on("error", (error) => next(error.message));
  };

  if (!key) console.error("voice is off: no ELEVENLABS_API_KEY");
  else if (!NodeFS.existsSync(VOICE)) console.error(`voice is off: no ${VOICE}`);
  else start();
  return {
    stop() {
      stopped = true;
      if (again) clearTimeout(again);
      child?.kill("SIGTERM");
    },
  };
}

const VOICE_BODY_LIMIT = 1_000_000;

/** Passes one checked request to the voice server. Nothing of the client but type, length, body. */
export function toVoice(req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse, path: string) {
  const { "content-type": type, "content-length": length } = req.headers;
  const upstream = NodeHttp.request({
    socketPath: VOICE_SOCKET,
    path,
    method: req.method,
    headers: {
      Host: "voice",
      ...(type === undefined ? {} : { "Content-Type": type }),
      ...(length === undefined ? {} : { "Content-Length": length }),
    },
  });
  upstream.on("response", (answer) => {
    const own = answer.headers;
    res.writeHead(answer.statusCode ?? 502, {
      ...API_HEADERS,
      ...(own["content-type"] === undefined ? {} : { "Content-Type": own["content-type"] }),
      ...(own["content-length"] === undefined ? {} : { "Content-Length": own["content-length"] }),
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    answer.pipe(res);
    answer.on("error", () => res.destroy());
  });
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else refuse(res, 502, "Голос зараз не працює.");
  });
  res.on("close", () => upstream.destroy());

  let size = 0;
  req.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size <= VOICE_BODY_LIMIT) return;
    if (!res.headersSent) refuse(res, 413);
    upstream.destroy();
  });
  req.pipe(upstream);
}
