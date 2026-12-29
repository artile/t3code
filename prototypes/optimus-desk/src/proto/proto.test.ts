// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- plain Node tests for optimus-desk proto harness
import * as assert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { after, before, describe, it } from "node:test";

import { openSignIn } from "../server/signIn.ts";
import { createDeskProtoController, type LiveDeskTarget, readLiveDeskTarget } from "./backend.ts";
import { newlyDone, parseTodos, todoCount } from "./board.ts";
import { parseCommentInput, threadMessage } from "./comments.ts";
import { createDeliverer, type DeliveryResult, type Sender } from "./deliver.ts";

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function rawRequest(options: {
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: NodeHttp.IncomingHttpHeaders; body: string }> {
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
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

describe("optimus-desk proto board & comments", () => {
  it("prefers the tailnet origin when a public origin comes first in config", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "desk-proto-target-"));
    try {
      await NodeFSP.writeFile(
        NodePath.join(dir, "config.json"),
        JSON.stringify({
          origins: ["https://optimus.warmdevs.com", "https://macmax.airplane-searobin.ts.net:4471"],
          listen: [
            ["100.111.0.1", 4470],
            ["127.0.0.1", 4470],
          ],
          peers: ["100.111.0.2"],
        }),
      );
      const target = readLiveDeskTarget(dir);
      assert.equal(target?.origin, "https://macmax.airplane-searobin.ts.net:4471");
      assert.equal(target?.tailnetHost, "macmax.airplane-searobin.ts.net");
      assert.equal(target?.upstreamHost, "127.0.0.1");
      assert.equal(target?.upstreamPort, 4470);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("parses todos, counts states, and detects newlyDone", () => {
    const beforeTodos = parseTodos("+ done one\n> working\n- queued\n? waiting\n! blocked");
    assert.deepEqual(todoCount(beforeTodos), {
      doing: 1,
      open: 2,
      asks: 1,
      done: 1,
      total: 5,
    });
    const afterTodos = parseTodos("+ done one\n+ working\n- queued");
    assert.deepEqual(newlyDone(beforeTodos, afterTodos), ["working"]);
  });

  it("validates comment input and formats Ukrainian thread message", () => {
    assert.equal(typeof parseCommentInput({ text: "", url: "/" }), "string");
    assert.equal(
      typeof parseCommentInput({
        text: "hi",
        url: "https://evil.test",
        viewport: { width: 1, height: 1 },
      }),
      "string",
    );
    const parsed = parseCommentInput({
      text: "Підтягни відступ [img1]",
      url: "/#chat",
      mode: "mobile",
      dataMode: "live",
      viewport: { width: 412, height: 915 },
      theme: "dark",
      target: {
        selector: "header > nav > button",
        label: 'tab "Optimus"',
        text: "Optimus",
        rect: { x: 10, y: 12, width: 120, height: 44 },
      },
      images: [{ tag: "[img1]", data: `data:image/png;base64,${TINY_PNG_B64}` }],
    });
    assert.equal(typeof parsed, "object");
    if (typeof parsed === "string") return;
    const msg = threadMessage(
      {
        ...parsed,
        id: "c123",
        at: "2026-12-29T14:00:00.000Z",
        imageFiles: [{ tag: "[img1]", path: "/tmp/c123-img1.png" }],
      },
      ".scratch/optimus-desk-proto/comments.toml",
    );
    assert.ok(msg.includes("Підтягни відступ [img1]"));
    assert.ok(msg.includes("[img1]: /tmp/c123-img1.png"));
    assert.ok(msg.includes("мобілка 412×915 · dark · data=live"));
    assert.ok(msg.includes('Елемент: tab "Optimus"'));
  });

  it("falls back from steerer to sendOnce when steerer fails", async () => {
    const sentViaFallback: string[] = [];
    let steererAlive = true;
    const fakeSteerer = (): Sender => ({
      isAlive: () => steererAlive,
      write: async () => {
        steererAlive = false;
        return { delivered: false, thread: "mcp:test", error: "steerer closed" };
      },
      kill: () => {
        steererAlive = false;
      },
    });
    const deliverer = createDeliverer({
      thread: "mcp:test",
      startSteerer: fakeSteerer,
      sendOnce: async (thread, message) => {
        sentViaFallback.push(message);
        return { delivered: true, thread };
      },
    });
    const res = await deliverer.deliver("hello");
    assert.deepEqual(res, { delivered: true, thread: "mcp:test" });
    assert.deepEqual(sentViaFallback, ["hello"]);
    deliverer.kill();
  });
});

describe("optimus-desk proto HTTP controller & auth", () => {
  let tmpDir: string;
  let stateDir: string;
  let scratchDir: string;
  let liveMock: NodeHttp.Server;
  let protoServer: NodeHttp.Server;
  let livePort: number;
  let protoPort: number;
  let cookie: string;
  let deliveredMessages: string[] = [];
  let failNextDelivery = false;
  let lastLiveHeaders: NodeHttp.IncomingHttpHeaders = {};
  let controller: ReturnType<typeof createDeskProtoController>;

  const TAILNET_HOST = "macmax.airplane-searobin.ts.net";
  const TAILNET_PORT = 4473;
  const TAILNET_ORIGIN = `https://${TAILNET_HOST}:${TAILNET_PORT}`;
  const PIXEL_IP = "100.111.0.2";

  before(async () => {
    tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "optimus-desk-proto-test-"));
    stateDir = NodePath.join(tmpDir, "state");
    scratchDir = NodePath.join(tmpDir, "scratch");
    await NodeFSP.mkdir(stateDir, { recursive: true, mode: 0o700 });

    const signIn = openSignIn(stateDir);
    const code = signIn.newCode();
    const session = signIn.signIn(code, `https://${TAILNET_HOST}:4471`, "Pixel 6 Test");
    assert.ok(session);
    cookie = `__Host-optimus_desk=${session.token}`;

    liveMock = NodeHttp.createServer((req, res) => {
      lastLiveHeaders = req.headers;
      if (req.url === "/login") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html>login</html>");
        return;
      }
      if (req.url === "/api/chat") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ threadId: "mcp:optimus", entries: [] }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => liveMock.listen(0, "127.0.0.1", resolve));
    livePort = (liveMock.address() as { port: number }).port;

    const liveTarget: LiveDeskTarget = {
      origin: `https://${TAILNET_HOST}:4471`,
      upstreamHost: "127.0.0.1",
      upstreamPort: livePort,
      peers: [PIXEL_IP],
      tailnetHost: TAILNET_HOST,
    };

    protoServer = NodeHttp.createServer((req, res) => {
      controller.handleRequest(req, res, () => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html>app-vite-passthrough</html>");
      });
    });
    await new Promise<void>((resolve) => protoServer.listen(0, "127.0.0.1", resolve));
    protoPort = (protoServer.address() as { port: number }).port;

    controller = createDeskProtoController({
      deskRoot: NodePath.resolve(import.meta.dirname, "../.."),
      repoRoot: NodePath.resolve(import.meta.dirname, "../../../.."),
      port: protoPort,
      tailnetPort: TAILNET_PORT,
      thread: "mcp:test-thread",
      scratchDir,
      stateDir,
      liveTarget,
      signIn,
      deliverer: {
        thread: "mcp:test-thread",
        deliver: async (message: string): Promise<DeliveryResult> => {
          if (failNextDelivery) {
            failNextDelivery = false;
            return { delivered: false, thread: "mcp:test-thread", error: "transient error" };
          }
          deliveredMessages.push(message);
          return { delivered: true, thread: "mcp:test-thread" };
        },
        kill: () => {},
      },
    });
  });

  after(async () => {
    await controller?.close();
    protoServer?.close();
    liveMock?.close();
    if (tmpDir) await NodeFSP.rm(tmpDir, { recursive: true, force: true });
  });

  it("refuses unknown Host (421) and untrusted tailnet peer (403)", async () => {
    const badHost = await rawRequest({
      port: protoPort,
      method: "GET",
      path: "/",
      headers: { Host: "evil.example:4473" },
    });
    assert.equal(badHost.status, 421);

    const badPeer = await rawRequest({
      port: protoPort,
      method: "GET",
      path: "/",
      headers: {
        Host: `${TAILNET_HOST}:${TAILNET_PORT}`,
        "X-Forwarded-For": "100.64.99.99",
        Cookie: cookie,
      },
    });
    assert.equal(badPeer.status, 403);
  });

  it("blocks unauthenticated tailnet requests to app, API, and proto endpoints", async () => {
    const page = await rawRequest({
      port: protoPort,
      method: "GET",
      path: "/",
      headers: {
        Host: `${TAILNET_HOST}:${TAILNET_PORT}`,
        "X-Forwarded-For": PIXEL_IP,
        Accept: "text/html",
      },
    });
    assert.equal(page.status, 302);
    assert.equal(page.headers.location, "/login");

    for (const path of ["/__proto/state", "/__proto/todo", "/__proto/comment", "/api/chat"]) {
      const res = await rawRequest({
        port: protoPort,
        method: path === "/api/chat" || path === "/__proto/state" ? "GET" : "POST",
        path,
        headers: {
          Host: `${TAILNET_HOST}:${TAILNET_PORT}`,
          Origin: TAILNET_ORIGIN,
          "Sec-Fetch-Site": "same-origin",
          "X-Forwarded-For": PIXEL_IP,
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      assert.equal(res.status, 401, `${path} must require session cookie`);
    }
  });

  it("refuses cross-origin POST even with valid session cookie", async () => {
    const res = await rawRequest({
      port: protoPort,
      method: "POST",
      path: "/__proto/comment",
      headers: {
        Host: `${TAILNET_HOST}:${TAILNET_PORT}`,
        Origin: "https://attacker.example",
        "X-Forwarded-For": PIXEL_IP,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: "x", url: "/", viewport: { width: 412, height: 915 } }),
    });
    assert.equal(res.status, 403);
  });

  it("serves host shell on /, proxies live API with peer+cookie, and delivers comments + screenshots + retry", async () => {
    const host = await rawRequest({
      port: protoPort,
      method: "GET",
      path: "/",
      headers: {
        Host: `${TAILNET_HOST}:${TAILNET_PORT}`,
        "X-Forwarded-For": PIXEL_IP,
        "Sec-Fetch-Dest": "document",
        Accept: "text/html",
        Cookie: cookie,
      },
    });
    assert.equal(host.status, 200);
    assert.ok(host.body.includes("src/proto/ui/host.ts"));

    const chat = await rawRequest({
      port: protoPort,
      method: "GET",
      path: "/api/chat",
      headers: {
        Host: `${TAILNET_HOST}:${TAILNET_PORT}`,
        "X-Forwarded-For": PIXEL_IP,
        Cookie: cookie,
      },
    });
    assert.equal(chat.status, 200);
    assert.equal(lastLiveHeaders.host, `${TAILNET_HOST}:4471`);
    assert.equal(lastLiveHeaders["x-forwarded-for"], PIXEL_IP);
    assert.equal(lastLiveHeaders.cookie, cookie);

    // Deliver comment with screenshot
    const posted = await rawRequest({
      port: protoPort,
      method: "POST",
      path: "/__proto/comment",
      headers: {
        Host: `${TAILNET_HOST}:${TAILNET_PORT}`,
        Origin: TAILNET_ORIGIN,
        "Sec-Fetch-Site": "same-origin",
        "X-Forwarded-For": PIXEL_IP,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: "Зменш падінг кнопки [img1]",
        url: "/#cards",
        mode: "mobile",
        dataMode: "live",
        viewport: { width: 412, height: 915 },
        theme: "dark",
        images: [{ tag: "[img1]", data: `data:image/png;base64,${TINY_PNG_B64}` }],
      }),
    });
    assert.equal(posted.status, 200);
    const parsed = JSON.parse(posted.body) as { delivered: boolean; commentId: string };
    assert.equal(parsed.delivered, true);
    assert.equal(deliveredMessages.length, 1);
    assert.ok(deliveredMessages[0]!.includes("Зменш падінг кнопки [img1]"));
    const savedImage = NodePath.join(scratchDir, "images", `${parsed.commentId}-img1.png`);
    assert.ok(NodeFS.existsSync(savedImage));
    assert.ok(
      NodeFS.readFileSync(NodePath.join(scratchDir, "comments.toml"), "utf8").includes(
        parsed.commentId,
      ),
    );

    // Failed delivery + explicit retry
    failNextDelivery = true;
    const failed = await rawRequest({
      port: protoPort,
      method: "POST",
      path: "/__proto/comment",
      headers: {
        Host: `${TAILNET_HOST}:${TAILNET_PORT}`,
        Origin: TAILNET_ORIGIN,
        "Sec-Fetch-Site": "same-origin",
        "X-Forwarded-For": PIXEL_IP,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: "Друга нотатка",
        url: "/#chat",
        mode: "mobile",
        dataMode: "live",
        viewport: { width: 412, height: 915 },
        theme: "dark",
      }),
    });
    assert.equal(failed.status, 200);
    const failedData = JSON.parse(failed.body) as {
      delivered: boolean;
      commentId: string;
      error: string;
    };
    assert.equal(failedData.delivered, false);
    assert.equal(failedData.error, "transient error");

    const retried = await rawRequest({
      port: protoPort,
      method: "POST",
      path: "/__proto/comment/retry",
      headers: {
        Host: `${TAILNET_HOST}:${TAILNET_PORT}`,
        Origin: TAILNET_ORIGIN,
        "Sec-Fetch-Site": "same-origin",
        "X-Forwarded-For": PIXEL_IP,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id: failedData.commentId }),
    });
    assert.equal(retried.status, 200);
    assert.equal((JSON.parse(retried.body) as { delivered: boolean }).delivered, true);
    assert.equal(deliveredMessages.length, 2);
  });

  it("allows direct loopback CLI calls to /__proto/todo and /__proto/notice and broadcasts SSE", async () => {
    const sseChunks: string[] = [];
    const sseReq = NodeHttp.get({
      host: "127.0.0.1",
      port: protoPort,
      path: "/__proto/events",
      headers: { Host: `127.0.0.1:${protoPort}` },
    });
    const sseReady = new Promise<void>((resolve) => {
      sseReq.on("response", (res) => {
        res.on("data", (chunk: Buffer) => {
          sseChunks.push(chunk.toString("utf8"));
          if (sseChunks.join("").includes("event: notice")) resolve();
        });
      });
    });

    const todoRes = await rawRequest({
      port: protoPort,
      method: "POST",
      path: "/__proto/todo",
      headers: { Host: `127.0.0.1:${protoPort}` },
      body: "> поправити відступ\n+ готово",
    });
    assert.equal(todoRes.status, 200);

    const noticeRes = await rawRequest({
      port: protoPort,
      method: "POST",
      path: "/__proto/notice",
      headers: { Host: `127.0.0.1:${protoPort}` },
      body: "Оновлено шапку",
    });
    assert.equal(noticeRes.status, 200);

    await Promise.race([
      sseReady,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("SSE timeout")), 2000)),
    ]);
    sseReq.destroy();
    const combined = sseChunks.join("");
    assert.ok(combined.includes("поправити відступ"));
    assert.ok(combined.includes("Оновлено шапку"));
  });
});
