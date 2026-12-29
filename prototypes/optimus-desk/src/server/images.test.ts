// oxlint-disable effecttsgo/node-builtin-import -- plain Node test for optimus-desk photo attachment validation & endpoints
import * as NodeAssert from "node:assert";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import type { AnswerInput, Bridge, ChatState, DeskState, SendInput } from "../shared/protocol.ts";
import type { DeskConfig } from "./config.ts";
import { openEvents } from "./events.ts";
import { openDesk } from "./http.ts";
import { MAX_IMAGE_BYTES, MAX_IMAGES_PER_MESSAGE, parseAttachments } from "./images.ts";
import { openSignIn } from "./signIn.ts";

const assert: typeof NodeAssert.strict = NodeAssert.strict;
const { after, before, describe, it } = NodeTest;

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const PNG_DATA_URL = `data:image/png;base64,${PNG_1X1.toString("base64")}`;
const JPEG_STUB = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const JPEG_DATA_URL = `data:image/jpeg;base64,${JPEG_STUB.toString("base64")}`;

async function rawRequest(options: {
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: Buffer;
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
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe("optimus-desk photo attachments", () => {
  let stateDir: string;
  let server: NodeHttp.Server;
  let port: number;
  let hostHeader: string;
  let origin: string;
  let cookie: string;
  let desk: ReturnType<typeof openDesk>;
  let events: ReturnType<typeof openEvents>;
  let lastSent: SendInput | null = null;
  let lastAnswer: AnswerInput | null = null;

  before(async () => {
    stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "optimus-desk-img-test-"));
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
      skills: () => ({ slashCommands: [], skills: [] }),
      subscribe: () => () => {},
      chatBefore: async () => emptyChat,
      cardPage: async () => null,
      answer: async (input) => {
        lastAnswer = input;
        return { ok: true };
      },
      done: async () => ({ ok: true }),
      updateCard: async () => ({ ok: true }),
      reopen: async () => ({ ok: true }),
      send: async (input) => {
        lastSent = input;
        return { ok: true };
      },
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

    const code = signIn.newCode();
    const login = await rawRequest({
      port,
      method: "POST",
      path: "/api/login",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      },
      body: Buffer.from(JSON.stringify({ code })),
    });
    assert.equal(login.status, 204);
    cookie = (login.headers["set-cookie"]?.[0] ?? "").split(";")[0]!;
  });

  after(async () => {
    desk?.close();
    events?.close();
    server?.close();
    if (stateDir) await NodeFSP.rm(stateDir, { recursive: true, force: true });
  });

  it("sanitizes filenames and overwrites client-supplied sizeBytes", () => {
    const parsed = parseAttachments([
      {
        name: "../../etc/evil\x00shot.png",
        mimeType: "image/png",
        sizeBytes: 999999,
        dataUrl: PNG_DATA_URL,
      },
    ]);
    assert.ok(parsed);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.name, "evilshot.png");
    assert.equal(parsed[0]!.sizeBytes, PNG_1X1.length);
  });

  it("rejects unauthenticated photo upload (401) and untrusted peer (403)", async () => {
    const payload = Buffer.from(
      JSON.stringify({
        requestId: NodeCrypto.randomUUID(),
        text: "",
        attachments: [
          { name: "a.png", mimeType: "image/png", sizeBytes: 1, dataUrl: PNG_DATA_URL },
        ],
      }),
    );
    const noCookie = await rawRequest({
      port,
      method: "POST",
      path: "/api/chat/send",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      },
      body: payload,
    });
    assert.equal(noCookie.status, 401);

    const badPeer = await rawRequest({
      port,
      method: "POST",
      path: "/api/chat/send",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "X-Forwarded-For": "100.64.99.99",
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: payload,
    });
    assert.equal(badPeer.status, 403);
  });

  it("rejects unsupported MIME (SVG/PDF) and spoofed magic bytes with 415", async () => {
    const svg = await rawRequest({
      port,
      method: "POST",
      path: "/api/chat/send",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: Buffer.from(
        JSON.stringify({
          requestId: NodeCrypto.randomUUID(),
          text: "",
          attachments: [
            {
              name: "xss.svg",
              mimeType: "image/svg+xml",
              sizeBytes: 10,
              dataUrl: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
            },
          ],
        }),
      ),
    });
    assert.equal(svg.status, 415);

    const spoofed = await rawRequest({
      port,
      method: "POST",
      path: "/api/chat/send",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: Buffer.from(
        JSON.stringify({
          requestId: NodeCrypto.randomUUID(),
          text: "",
          attachments: [
            {
              name: "fake.png",
              mimeType: "image/png",
              sizeBytes: 10,
              dataUrl: `data:image/png;base64,${Buffer.from("not actually a png").toString("base64")}`,
            },
          ],
        }),
      ),
    });
    assert.equal(spoofed.status, 415);
  });

  it("rejects >4 MiB photo (413) and >6 photos (400)", async () => {
    const hugePng = Buffer.concat([PNG_1X1, Buffer.alloc(MAX_IMAGE_BYTES + 100)]);
    const overSize = await rawRequest({
      port,
      method: "POST",
      path: "/api/chat/send",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: Buffer.from(
        JSON.stringify({
          requestId: NodeCrypto.randomUUID(),
          text: "",
          attachments: [
            {
              name: "big.png",
              mimeType: "image/png",
              sizeBytes: hugePng.length,
              dataUrl: `data:image/png;base64,${hugePng.toString("base64")}`,
            },
          ],
        }),
      ),
    });
    assert.equal(overSize.status, 413);

    const tooMany = await rawRequest({
      port,
      method: "POST",
      path: "/api/chat/send",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: Buffer.from(
        JSON.stringify({
          requestId: NodeCrypto.randomUUID(),
          text: "",
          attachments: Array.from({ length: MAX_IMAGES_PER_MESSAGE + 1 }, (_, i) => ({
            name: `p${i}.png`,
            mimeType: "image/png",
            sizeBytes: PNG_1X1.length,
            dataUrl: PNG_DATA_URL,
          })),
        }),
      ),
    });
    assert.equal(tooMany.status, 400);
  });

  it("accepts valid photo-only chat send and card answer and forwards attachments to bridge", async () => {
    const chatRes = await rawRequest({
      port,
      method: "POST",
      path: "/api/chat/send",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "X-Forwarded-For": "100.111.0.2",
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: Buffer.from(
        JSON.stringify({
          requestId: NodeCrypto.randomUUID(),
          text: "",
          attachments: [
            { name: "shot.png", mimeType: "image/png", sizeBytes: 1, dataUrl: PNG_DATA_URL },
            { name: "cam.jpg", mimeType: "image/jpeg", sizeBytes: 1, dataUrl: JPEG_DATA_URL },
          ],
        }),
      ),
    });
    assert.equal(chatRes.status, 200);
    assert.equal(lastSent?.attachments?.length, 2);
    assert.equal(lastSent?.attachments?.[0]?.sizeBytes, PNG_1X1.length);

    const cardRes = await rawRequest({
      port,
      method: "POST",
      path: "/api/cards/answer",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "X-Forwarded-For": "100.111.0.2",
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: Buffer.from(
        JSON.stringify({
          requestId: NodeCrypto.randomUUID(),
          key: "env:thread:page",
          text: "Ось скріншот [IMG1]",
          attachments: [
            { name: "card.png", mimeType: "image/png", sizeBytes: 1, dataUrl: PNG_DATA_URL },
          ],
        }),
      ),
    });
    assert.equal(cardRes.status, 200);
    assert.equal(lastAnswer?.attachments?.length, 1);
    assert.equal(lastAnswer?.attachments?.[0]?.name, "card.png");
  });

  it("rejects high-bit spoofed GIF/WebP headers and non-canonical base64 padding", () => {
    const highBitGif = Buffer.from([0xc7, 0xc9, 0xc6, 0xb8, 0xb9, 0xe1, 0x00, 0x00]);
    assert.throws(
      () =>
        parseAttachments([
          {
            name: "bad.gif",
            mimeType: "image/gif",
            sizeBytes: highBitGif.length,
            dataUrl: `data:image/gif;base64,${highBitGif.toString("base64")}`,
          },
        ]),
      { status: 415 },
    );
    const highBitWebp = Buffer.from([0xd2, 0xc9, 0xc6, 0xc6, 0, 0, 0, 0, 0xd7, 0xc5, 0xc2, 0xd0]);
    assert.throws(
      () =>
        parseAttachments([
          {
            name: "bad.webp",
            mimeType: "image/webp",
            sizeBytes: highBitWebp.length,
            dataUrl: `data:image/webp;base64,${highBitWebp.toString("base64")}`,
          },
        ]),
      { status: 415 },
    );
    // Non-canonical trailing bits on valid PNG base64: replace last char before '='
    const rawB64 = PNG_1X1.toString("base64");
    const nonCanonical = `${rawB64.slice(0, -3)}Z==`;
    assert.throws(
      () =>
        parseAttachments([
          {
            name: "noncanon.png",
            mimeType: "image/png",
            sizeBytes: PNG_1X1.length,
            dataUrl: `data:image/png;base64,${nonCanonical}`,
          },
        ]),
      { status: 400 },
    );
  });

  it("caps concurrent large attachment body reads with 429", async () => {
    // Open 4 chunked POST /api/chat/send requests (each holds a large-body slot while reading).
    const openReqs: NodeHttp.ClientRequest[] = [];
    const responses: Promise<number>[] = [];
    try {
      for (let i = 0; i < 4; i += 1) {
        let markReady!: () => void;
        const ready = new Promise<void>((r) => {
          markReady = r;
        });
        const req = NodeHttp.request({
          host: "127.0.0.1",
          port,
          method: "POST",
          path: "/api/chat/send",
          headers: {
            Host: hostHeader,
            Origin: origin,
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
            "Transfer-Encoding": "chunked",
            Cookie: cookie,
          },
        });
        openReqs.push(req);
        responses.push(
          new Promise<number>((resolve) => {
            req.on("response", (res) => {
              res.resume();
              resolve(res.statusCode ?? 0);
            });
            req.on("error", () => resolve(0));
          }),
        );
        server.once("request", markReady);
        req.write("{");
        await ready;
      }
      const fifth = await rawRequest({
        port,
        method: "POST",
        path: "/api/chat/send",
        headers: {
          Host: hostHeader,
          Origin: origin,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": "application/json",
          "Content-Length": String(200_000),
          Cookie: cookie,
        },
        body: Buffer.alloc(200_000, 0x20),
      });
      assert.equal(fifth.status, 429);
    } finally {
      for (const req of openReqs) req.destroy();
      await Promise.all(responses);
    }
  });
});
