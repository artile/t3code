// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a plain Node program, with no Effect runtime
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";

import type { Bridge } from "../shared/protocol.ts";
import { BRIDGE_SOCKET } from "./config.ts";
import { brief, json, refuse } from "./replies.ts";

export function serveBridgeRead(
  bridge: Bridge,
  res: NodeHttp.ServerResponse,
  path: string,
  query: string,
) {
  const params = new URLSearchParams(query);
  const read = async () => {
    if (path === "/cards") {
      const { cards, environments } = bridge.state();
      return json(res, 200, [{ cards, environments }]);
    }
    if (path === "/remote/find") {
      const words = (params.get("words") ?? "").trim().slice(0, 200);
      return json(res, 200, words === "" ? [] : await bridge.findRemoteThreads(words));
    }
    if (path === "/remote/thread") {
      const environmentId = params.get("environmentId");
      const threadId = params.get("threadId");
      const count = Math.trunc(Number(params.get("count") ?? 6));
      if (!environmentId || !threadId || !(count >= 1)) return refuse(res, 400);
      const last = Math.min(count, 30);
      return json(res, 200, await bridge.readRemoteThread(environmentId, threadId, last));
    }
    return refuse(res, 404);
  };
  read().catch((error: unknown) => {
    console.error("a read for the voice failed:", brief(error));
    if (!res.headersSent) refuse(res, 502);
  });
}

/** The cards as the desk shows them, and two reads of the linked machine, for the voice process, on a socket only this user can open. */
export function openBridgeSocket(bridge: Bridge) {
  const server = NodeHttp.createServer((req, res) => {
    if (req.method !== "GET") return refuse(res, 405);
    const [path = "", query = ""] = (req.url ?? "").split(/\?(.*)/s, 2);
    serveBridgeRead(bridge, res, path, query);
  });
  NodeFS.rmSync(BRIDGE_SOCKET, { force: true });
  const mask = process.umask(0o177);
  server.listen(BRIDGE_SOCKET, () => NodeFS.chmodSync(BRIDGE_SOCKET, 0o600));
  process.umask(mask);
  return server;
}
