// oxlint-disable effecttsgo/node-builtin-import -- plain Node test for optimus-desk photo attachment validation & endpoints
import * as NodeAssert from "node:assert";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import type {
  AnswerInput,
  Bridge,
  ChatState,
  DeskState,
  SendInput,
  UploadFileInput,
} from "../shared/protocol.ts";
import type { DeskConfig } from "./config.ts";
import { openEvents } from "./events.ts";
import { openDesk, openHeadlessBridge } from "./http.ts";
import {
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_MESSAGE,
  parseAttachments,
} from "./images.ts";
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
  let lastUpload: {
    readonly environmentId?: string | undefined;
    readonly name: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly bytes: Buffer;
  } | null = null;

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
      uploadFile: async (input: UploadFileInput) => {
        const chunks: Buffer[] = [];
        for await (const chunk of input.body) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const bytes = Buffer.concat(chunks);
        lastUpload = {
          environmentId: input.environmentId,
          name: input.name,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          bytes,
        };
        return {
          ok: true,
          attachment: {
            type: "file",
            id: "pending-11111111-1111-4111-8111-111111111111-mp4",
            name: input.name,
            mimeType: input.mimeType,
            sizeBytes: bytes.length,
          },
        };
      },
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

  it("validates uploaded file attachments and rejects non-pending IDs or oversized files", () => {
    const validId = "pending-11111111-1111-4111-8111-111111111111-mp4";
    const parsed = parseAttachments([
      {
        type: "file",
        id: validId,
        name: "../screen-20261230.mp4",
        mimeType: "video/mp4; codecs=avc1",
        sizeBytes: 12345,
      },
      {
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: PNG_1X1.length,
        dataUrl: PNG_DATA_URL,
      },
    ]);
    assert.ok(parsed);
    assert.equal(parsed.length, 2);
    assert.deepEqual(parsed[0], {
      type: "file",
      id: validId,
      name: "screen-20261230.mp4",
      mimeType: "video/mp4",
      sizeBytes: 12345,
    });

    assert.throws(
      () =>
        parseAttachments([
          {
            type: "file",
            id: "thread-other-11111111-1111-4111-8111-111111111111-mp4",
            name: "steal.mp4",
            mimeType: "video/mp4",
            sizeBytes: 100,
          },
        ]),
      { status: 400 },
    );

    assert.throws(
      () =>
        parseAttachments([
          {
            type: "file",
            id: validId,
            name: "huge.mp4",
            mimeType: "video/mp4",
            sizeBytes: MAX_FILE_BYTES + 1,
          },
        ]),
      { status: 413 },
    );
  });

  it("streams raw binary file uploads via POST /api/attachments/upload on full desk and headless bridge", async () => {
    const mp4Stub = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
    const res = await rawRequest({
      port,
      method: "POST",
      path: "/api/attachments/upload?name=screen-20261230.mp4&mimeType=video%2Fmp4",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "video/mp4",
        "Content-Length": String(mp4Stub.length),
        Cookie: cookie,
      },
      body: mp4Stub,
    });
    assert.equal(res.status, 200);
    const jsonBody = JSON.parse(res.body) as Record<string, unknown>;
    assert.equal(jsonBody.type, "file");
    assert.equal(jsonBody.name, "screen-20261230.mp4");
    assert.equal(jsonBody.mimeType, "video/mp4");
    assert.equal(jsonBody.sizeBytes, mp4Stub.length);
    assert.deepEqual(lastUpload?.bytes, mp4Stub);

    // Rejects >50 MiB declared Content-Length before streaming
    const tooLarge = await rawRequest({
      port,
      method: "POST",
      path: "/api/attachments/upload?name=huge.mp4&mimeType=video%2Fmp4",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "video/mp4",
        "Content-Length": String(MAX_FILE_BYTES + 1),
        Cookie: cookie,
      },
      body: Buffer.alloc(0),
    });
    assert.equal(tooLarge.status, 413);

    // Also verify headless bridge accepts /desk-bridge/api/attachments/upload with no Origin header
    const emptyState: DeskState = { environments: [], cards: [], work: [] };
    const emptyChat: ChatState = {
      threadId: "t",
      environmentId: "e",
      running: false,
      activity: null,
      entries: [],
      earlier: null,
    };
    const headlessBridgeStub: Bridge = {
      state: () => emptyState,
      chat: () => emptyChat,
      skills: () => ({ slashCommands: [], skills: [] }),
      subscribe: () => () => {},
      chatBefore: async () => emptyChat,
      cardPage: async () => null,
      answer: async () => ({ ok: true }),
      done: async () => ({ ok: true }),
      updateCard: async () => ({ ok: true }),
      reopen: async () => ({ ok: true }),
      send: async () => ({ ok: true }),
      replyThread: async () => ({ ok: true }),
      uploadFile: async (input) => {
        const chunks: Buffer[] = [];
        for await (const chunk of input.body) chunks.push(Buffer.from(chunk));
        return {
          ok: true,
          attachment: {
            type: "file",
            id: "pending-22222222-2222-4222-8222-222222222222-mp4",
            name: input.name,
            mimeType: input.mimeType,
            sizeBytes: Buffer.concat(chunks).length,
          },
        };
      },
      findRemoteThreads: async () => [],
      readRemoteThread: async () => [],
      close: async () => {},
    };
    const headlessEvents = openEvents(headlessBridgeStub);
    const headless = openHeadlessBridge(headlessBridgeStub, headlessEvents);
    const headlessServer = NodeHttp.createServer((req, res) => headless.handle(req, res));
    await new Promise<void>((resolve) => headlessServer.listen(0, "127.0.0.1", resolve));
    const headlessPort = (headlessServer.address() as { port: number }).port;
    try {
      const hRes = await rawRequest({
        port: headlessPort,
        method: "POST",
        path: "/desk-bridge/api/attachments/upload?name=clip.mp4&mimeType=video%2Fmp4",
        headers: {
          Host: `127.0.0.1:${headlessPort}`,
          "Content-Type": "video/mp4",
          "Content-Length": String(mp4Stub.length),
        },
        body: mp4Stub,
      });
      assert.equal(hRes.status, 200);
      assert.equal(
        (JSON.parse(hRes.body) as { id: string }).id,
        "pending-22222222-2222-4222-8222-222222222222-mp4",
      );
      const withOrigin = await rawRequest({
        port: headlessPort,
        method: "POST",
        path: "/desk-bridge/api/attachments/upload?name=clip.mp4&mimeType=video%2Fmp4",
        headers: {
          Host: `127.0.0.1:${headlessPort}`,
          Origin: "https://optimus.warmdevs.com",
          "Content-Type": "video/mp4",
          "Content-Length": String(mp4Stub.length),
        },
        body: mp4Stub,
      });
      assert.equal(withOrigin.status, 403);
    } finally {
      headless.close();
      headlessEvents.close();
      headlessServer.close();
    }
  });

  it("validates manifest.webmanifest share_target against Android Chrome WebAPK rules", async () => {
    const manifestPath = NodePath.resolve(
      import.meta.dirname,
      "../web/public/manifest.webmanifest",
    );
    const manifest = JSON.parse(await NodeFSP.readFile(manifestPath, "utf8")) as {
      share_target?: {
        action?: string;
        method?: string;
        enctype?: string;
        params?: {
          title?: string;
          text?: string;
          url?: string;
          files?: Array<{ name?: string; accept?: string[] }>;
        };
      };
    };

    const st = manifest.share_target;
    if (!st) assert.fail("share_target must be defined");
    assert.equal(st.action, "/share");
    assert.equal(st.method, "POST", "file share_target requires POST");
    assert.equal(
      st.enctype,
      "multipart/form-data",
      "file share_target requires multipart/form-data",
    );
    assert.equal(st.params?.title, "title");
    assert.equal(st.params?.text, "text");
    assert.equal(st.params?.url, "url");

    const files = st.params?.files;
    if (!Array.isArray(files) || files.length < 1 || files.length > 10) {
      assert.fail("share_target.params.files must contain 1..10 entries");
    }
    const media = files[0]!;
    assert.equal(media.name, "media");
    if (!Array.isArray(media.accept) || media.accept.length === 0) {
      assert.fail("share_target.params.files[0].accept must be non-empty");
    }

    const MIME_RE = /^[a-z0-9!#$&^_.+-]+\/(?:\*|[a-z0-9!#$&^_.+-]+)$/;
    const EXT_RE = /^\.[a-z0-9]{1,10}$/;
    const FORBIDDEN_EXTS = new Set([".exe", ".apk", ".sh", ".bat", ".cmd", ".msi", ".js"]);
    const seen = new Set<string>();

    for (const entry of media.accept) {
      assert.equal(typeof entry, "string");
      assert.equal(entry, entry.trim().toLowerCase(), `accept must be lowercase trimmed: ${entry}`);
      assert.notEqual(entry, "*/*", "WebAPK must not use bare */* wildcard");
      assert.ok(!seen.has(entry), `duplicate accept entry: ${entry}`);
      seen.add(entry);
      if (entry.startsWith(".")) {
        assert.match(entry, EXT_RE, `invalid file extension in accept: ${entry}`);
        assert.ok(!FORBIDDEN_EXTS.has(entry), `forbidden executable extension: ${entry}`);
      } else {
        assert.match(entry, MIME_RE, `invalid MIME type in accept: ${entry}`);
      }
    }

    for (const required of [
      "video/*",
      ".mp4",
      ".mov",
      ".webm",
      "image/*",
      ".png",
      ".jpg",
      "audio/*",
      ".mp3",
      ".m4a",
      "application/pdf",
      ".pdf",
      "text/*",
      ".txt",
      "application/octet-stream",
    ]) {
      assert.ok(seen.has(required), `manifest share_target.accept missing required ${required}`);
    }
  });
});
