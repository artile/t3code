// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- a plain Node program, with no Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";

import { STATE, VOICE_SOCKET } from "./config.ts";
import { VOICE, VOICE_RUN } from "./paths.ts";
import { API_HEADERS, refuse } from "./replies.ts";

/**
 * Keeps the Bun voice server alive. With no key at hand its own run.sh asks Infisical, so the key never
 * enters this process and a sleeping Infisical at boot costs the voice only.
 */
export function keepVoice(wanted: boolean, key: string | undefined) {
  let child: NodeChildProcess.ChildProcess | null = null;
  let again: NodeJS.Timeout | null = null;
  let wait = 1000;
  let stopped = false;

  const start = () => {
    again = null;
    const startedAt = Date.now();
    const { PATH, HOME, USER, LANG, TMPDIR } = process.env;
    const env = {
      PATH,
      HOME,
      USER,
      TMPDIR,
      LANG: LANG ?? "en_US.UTF-8",
      OPTIMUS_DESK_STATE: STATE,
    };
    const bunBin = process.env.OPTIMUS_DESK_BUN ?? "bun";
    const [command, args] = key ? [bunBin, ["run", VOICE]] : ["/bin/sh", [VOICE_RUN]];
    child = NodeChildProcess.spawn(command, args, {
      env: key ? { ...env, ELEVENLABS_API_KEY: key } : env,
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

  if (!wanted) console.error("voice is off");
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

/** One checked request for the voice server: nothing of the client but the path and the JSON body. */
export function toVoice(res: NodeHttp.ServerResponse, path: string, body: Buffer | null) {
  const upstream = NodeHttp.request({
    socketPath: VOICE_SOCKET,
    agent: false,
    path,
    method: body ? "POST" : "GET",
    headers: {
      Host: "voice",
      ...(body ? { "Content-Type": "application/json", "Content-Length": body.length } : {}),
    },
  });
  upstream.on("response", (answer) => {
    const { "content-type": type, "content-length": length } = answer.headers;
    res.writeHead(answer.statusCode ?? 502, {
      ...API_HEADERS,
      ...(type === undefined ? {} : { "Content-Type": type }),
      ...(length === undefined ? {} : { "Content-Length": length }),
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    answer.pipe(res);
    answer.on("error", () => res.destroy());
  });
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) refuse(res, 502, "Голос зараз не працює.");
  });
  res.on("close", () => upstream.destroy());
  upstream.end(body ?? undefined);
}
