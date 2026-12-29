// oxlint-disable effecttsgo/node-builtin-import -- standalone node:test suite for desk HTTP + SSE skills/reopen
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import type {
  Bridge,
  ChatState,
  DeskEvent,
  DeskSlashCatalog,
  DeskState,
  ReopenCardInput,
} from "../shared/protocol.ts";
import type { DeskConfig } from "./config.ts";
import { openEvents } from "./events.ts";
import { startFakeBridge } from "./fakeBridge.ts";
import { openDesk } from "./http.ts";
import { openSignIn } from "./signIn.ts";

async function httpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return await new Promise((resolve, reject) => {
    const req = NodeHttp.request(
      {
        host: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

NodeTest.describe("optimus-desk HTTP + SSE skills and card reopen", () => {
  let stateDir: string;
  let server: NodeHttp.Server;
  let desk: ReturnType<typeof openDesk>;
  let events: ReturnType<typeof openEvents>;
  let port: number;
  let origin: string;
  let hostHeader: string;
  let cookie: string;
  let lastReopen: ReopenCardInput | null = null;
  let currentSkills: DeskSlashCatalog = {
    slashCommands: [{ name: "compact", description: "Compact" }],
    skills: [{ name: "full-force", displayName: "Full Force", scope: "personal" }],
  };
  const listeners = new Set<(event: DeskEvent) => void>();

  NodeTest.before(async () => {
    stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "desk-skills-test-"));
    const signIn = openSignIn(stateDir);
    const emptyState: DeskState = { environments: [], cards: [], work: [] };
    const emptyChat: ChatState = {
      threadId: "t",
      environmentId: "e",
      running: false,
      activity: null,
      entries: [],
      earlier: null,
    };
    const bridge: Bridge = {
      state: () => emptyState,
      chat: () => emptyChat,
      skills: () => currentSkills,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      chatBefore: async () => emptyChat,
      cardPage: async () => null,
      answer: async () => ({ ok: true }),
      done: async () => ({ ok: true }),
      updateCard: async () => ({ ok: true }),
      reopen: async (input) => {
        lastReopen = input;
        return { ok: true };
      },
      send: async () => ({ ok: true }),
      replyThread: async () => ({ ok: true }),
      findRemoteThreads: async () => [],
      readRemoteThread: async () => [],
      close: async () => {},
    };
    events = openEvents(bridge);
    server = NodeHttp.createServer((req, res) => desk.handle(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
    hostHeader = `127.0.0.1:${port}`;
    origin = `http://${hostHeader}`;
    const config: DeskConfig = {
      origins: [origin],
      listen: [["127.0.0.1", port]],
      peers: ["100.111.0.2"],
      environments: [],
      optimus: { environmentId: "", threadId: "" },
    };
    desk = openDesk(config, bridge, signIn, events);
    const session = signIn.signIn(signIn.newCode(), origin, "test-agent");
    NodeAssert.ok(session);
    cookie = `__Host-optimus_desk=${session.token}`;
  });

  NodeTest.after(async () => {
    events.close();
    desk.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await NodeFSP.rm(stateDir, { recursive: true, force: true });
  });

  NodeTest.it(
    "serves GET /api/skills and streams state, chat, and skills immediately over SSE",
    async () => {
      const res = await httpRequest({
        port,
        method: "GET",
        path: "/api/skills",
        headers: {
          Host: hostHeader,
          "X-Forwarded-For": "100.111.0.2",
          "Sec-Fetch-Site": "same-origin",
          Cookie: cookie,
        },
      });
      NodeAssert.equal(res.status, 200);
      NodeAssert.deepEqual(JSON.parse(res.body), currentSkills);

      const sseEvents = await new Promise<DeskEvent[]>((resolve, reject) => {
        const received: DeskEvent[] = [];
        let buffer = "";
        const req = NodeHttp.request(
          {
            host: "127.0.0.1",
            port,
            method: "GET",
            path: "/api/events",
            headers: {
              Host: hostHeader,
              "X-Forwarded-For": "100.111.0.2",
              "Sec-Fetch-Site": "same-origin",
              Cookie: cookie,
            },
          },
          (stream) => {
            stream.setEncoding("utf8");
            stream.on("data", (chunk: string) => {
              buffer += chunk;
              for (const block of buffer.split("\n\n")) {
                if (!block.startsWith("data: ")) continue;
                received.push(JSON.parse(block.slice(6)) as DeskEvent);
              }
              buffer = "";
              if (received.length >= 3) {
                req.destroy();
                resolve(received);
              }
            });
            stream.on("error", () => {
              if (received.length >= 3) resolve(received);
            });
          },
        );
        req.on("error", (err) => {
          if (received.length >= 3) resolve(received);
          else reject(err);
        });
        req.end();
      });

      NodeAssert.deepEqual(
        sseEvents.slice(0, 3).map((ev) => ev.type),
        ["state", "chat", "skills"],
      );
      const skillsEv = sseEvents.find((ev) => ev.type === "skills");
      NodeAssert.ok(skillsEv !== undefined && skillsEv.type === "skills");
      NodeAssert.deepEqual(skillsEv.skills, currentSkills);
    },
  );

  NodeTest.it("validates and forwards POST /api/cards/reopen", async () => {
    lastReopen = null;
    const bad = await httpRequest({
      port,
      method: "POST",
      path: "/api/cards/reopen",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "X-Forwarded-For": "100.111.0.2",
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({
        environmentId: "env-1",
        threadId: "mcp:1",
        cardId: "card-1",
        visitedAt: "not-a-timestamp",
      }),
    });
    NodeAssert.equal(bad.status, 400);
    NodeAssert.equal(lastReopen, null);

    const payload: ReopenCardInput = {
      environmentId: "env-1",
      threadId: "mcp:1",
      cardId: "reply-1-html",
      visitedAt: "2026-12-29T18:00:00.000Z",
    };
    const ok = await httpRequest({
      port,
      method: "POST",
      path: "/api/cards/reopen",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "X-Forwarded-For": "100.111.0.2",
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify(payload),
    });
    NodeAssert.equal(ok.status, 200);
    NodeAssert.deepEqual(JSON.parse(ok.body), { ok: true });
    NodeAssert.deepEqual(lastReopen, payload);
  });

  NodeTest.it(
    "fakeBridge exposes demo skills and supports closing + reopening a card",
    async () => {
      const fake = await startFakeBridge();
      try {
        const catalog = fake.skills();
        NodeAssert.ok(catalog.slashCommands.some((c) => c.name === "compact"));
        NodeAssert.ok(catalog.slashCommands.some((c) => c.name === "ff"));
        NodeAssert.ok(catalog.skills.some((s) => s.name === "full-force"));
        NodeAssert.ok(catalog.skills.some((s) => s.name === "browser-use"));

        const first = fake.state().cards.find((c) => c.pageId !== null);
        NodeAssert.ok(first !== undefined && first.pageId !== null);
        const closed = await fake.done(first.key);
        NodeAssert.equal(closed.ok, true);
        NodeAssert.equal(
          fake.state().cards.some((c) => c.key === first.key),
          false,
        );

        const reopened = await fake.reopen({
          environmentId: first.environmentId,
          threadId: first.threadId,
          cardId: first.pageId,
          visitedAt: first.createdAt,
        });
        NodeAssert.equal(reopened.ok, true);
        NodeAssert.equal(
          fake.state().cards.some((c) => c.key === first.key),
          true,
        );
      } finally {
        await fake.close();
      }
    },
  );
});
