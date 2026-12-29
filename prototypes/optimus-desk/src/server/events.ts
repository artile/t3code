// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- a plain Node program, with no Effect runtime
import type * as NodeHttp from "node:http";

import type { Bridge, DeskEvent } from "../shared/protocol.ts";

const HEARTBEAT = 15_000;
const DEAD_AFTER = 45_000;
/** Words of a streamed answer arrive one by one; one write per frame or two is enough. */
const GATHER = 50;

type Kind = "state" | "chat" | "skills";
const KINDS: readonly Kind[] = ["state", "chat", "skills"];

interface Client {
  readonly res: NodeHttp.ServerResponse;
  readonly sent: Record<Kind, string>;
  stuckSince: number | null;
}

/** Each client gets the newest whole state when it can take it; nothing waits in a queue. */
export function openEvents(bridge: Bridge) {
  const clients = new Set<Client>();
  const newest: Record<Kind, string> = { state: "", chat: "", skills: "" };
  let gathering: NodeJS.Timeout | null = null;

  const line = (event: DeskEvent) => `data: ${JSON.stringify(event)}\n\n`;
  const refresh = () => {
    newest.state = line({ type: "state", state: bridge.state() });
    newest.chat = line({ type: "chat", chat: bridge.chat() });
    newest.skills = line({ type: "skills", skills: bridge.skills() });
  };
  const flush = (client: Client) => {
    for (const kind of KINDS) {
      if (client.stuckSince !== null) return;
      if (client.sent[kind] === newest[kind]) continue;
      client.sent[kind] = newest[kind];
      if (!client.res.write(newest[kind])) client.stuckSince = Date.now();
    }
  };
  const drop = (client: Client) => {
    clients.delete(client);
    client.res.destroy();
  };
  const unsubscribe = bridge.subscribe(() => {
    if (clients.size === 0) return;
    gathering ??= setTimeout(() => {
      gathering = null;
      refresh();
      clients.forEach(flush);
    }, GATHER);
  });
  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (client.stuckSince === null) {
        if (!client.res.write(": alive\n\n")) client.stuckSince = Date.now();
      } else if (Date.now() - client.stuckSince > DEAD_AFTER) drop(client);
    }
  }, HEARTBEAT);

  return {
    /** Returns the way to close the stream of a signed-out session. */
    add(res: NodeHttp.ServerResponse): () => void {
      const client: Client = { res, sent: { state: "", chat: "", skills: "" }, stuckSince: null };
      res.on("drain", () => {
        client.stuckSince = null;
        flush(client);
      });
      res.on("close", () => clients.delete(client));
      res.on("error", () => drop(client));
      clients.add(client);
      refresh();
      flush(client);
      return () => {
        clients.delete(client);
        res.end(line({ type: "signed-out" }));
        // A client that does not read must not keep the stream of a revoked session open.
        setTimeout(() => res.destroy(), 1000).unref();
      };
    },
    count: () => clients.size,
    close() {
      unsubscribe();
      clearInterval(heartbeat);
      if (gathering) clearTimeout(gathering);
      clients.forEach(drop);
    },
  };
}
export type Events = ReturnType<typeof openEvents>;
