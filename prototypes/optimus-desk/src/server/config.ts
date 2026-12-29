// oxlint-disable effecttsgo/node-builtin-import -- a plain Node program, with no Effect runtime
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { BridgeConfig } from "../shared/protocol.ts";

export interface DeskConfig extends BridgeConfig {
  readonly origins: readonly string[];
  readonly listen: readonly (readonly [host: string, port: number])[];
  /** Tailnet addresses of his own devices. Anybody else is refused before the sign-in page. */
  readonly peers: readonly string[];
}

export const FAKE = process.env.OPTIMUS_DESK_FAKE === "1";
/** No sign-in at all: only with fake data, on loopback. */
export const OPEN = FAKE && process.env.OPTIMUS_DESK_OPEN === "1";
export const STATE =
  process.env.OPTIMUS_DESK_STATE ??
  (FAKE
    ? NodePath.join(NodeOS.tmpdir(), "optimus-desk-fake")
    : NodePath.join(NodeOS.homedir(), ".local/state/optimus-desk"));
export const VOICE_SOCKET = NodePath.join(STATE, "voice.sock");
export const BRIDGE_SOCKET = NodePath.join(STATE, "bridge.sock");

/** Loopback or the tailnet range. Never a wildcard, a LAN address or a name. */
function mayListen(host: string): boolean {
  if (!NodeNet.isIPv4(host)) return false;
  const [a, b] = host.split(".").map(Number) as [number, number];
  return a === 127 || (a === 100 && b >= 64 && b < 128);
}

export function readConfig(): DeskConfig {
  NodeFS.mkdirSync(STATE, { recursive: true, mode: 0o700 });
  const port = Number(process.env.OPTIMUS_DESK_PORT) || undefined;
  const file = NodePath.join(STATE, "config.json");
  if (FAKE && (OPEN || !NodeFS.existsSync(file))) {
    const own = port ?? 4475;
    const more = process.env.OPTIMUS_DESK_ORIGINS?.split(",") ?? [];
    return {
      origins: [`http://localhost:${own}`, `http://127.0.0.1:${own}`, ...more],
      listen: [["127.0.0.1", own]],
      peers: [],
      environments: [],
      optimus: { environmentId: "", threadId: "" },
    };
  }
  const config = JSON.parse(NodeFS.readFileSync(file, "utf8")) as DeskConfig;
  const listen = config.listen.map(([host, own]) => [host, port ?? own] as const);
  const wrong = listen.find(([host]) => !mayListen(host));
  if (wrong) throw new Error(`config.json: the desk may not listen on ${wrong[0]}`);
  if (listen.length === 0 || config.origins.length === 0)
    throw new Error("config.json: listen and origins must not be empty");
  if (!Array.isArray(config.peers) || !config.peers.every((peer) => NodeNet.isIP(peer) !== 0))
    throw new Error("config.json: peers must list the addresses of his devices");
  for (const origin of config.origins)
    if (new URL(origin).origin !== origin || !origin.startsWith("https://"))
      throw new Error(`config.json: ${origin} is not a plain https origin`);
  return { ...config, listen };
}
