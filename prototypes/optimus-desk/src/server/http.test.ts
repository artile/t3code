// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- exercise the standalone Node bridge over HTTP
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import type { Bridge } from "../shared/protocol.ts";
import { headlessConfig } from "./config.ts";
import type { Events } from "./events.ts";
import { openHeadlessBridge } from "./http.ts";
import {
  createLatestScreenshotStore,
  openScreenshotIngest,
  startScreenshotIngestServer,
} from "./screenshots.ts";

const env = { OPTIMUS_ENVIRONMENT_ID: "box", OPTIMUS_THREAD_ID: "t", T3_AUTH_TOKEN_FILE: "/token" };

it("only accepts absolute fleet paths without parent segments", () => {
  const config = (path: string) => headlessConfig({ ...env, OPTIMUS_DESK_FLEET_STATUS_PATH: path });
  expect(headlessConfig(env).fleetStatusPath).toBeUndefined();
  expect(config("  ").fleetStatusPath).toBeUndefined();
  expect(config(" /run/fleet.json ").fleetStatusPath).toBe("/run/fleet.json");
  expect(() => config("fleet.json")).toThrow(/absolute/);
  expect(() => config("/run/../fleet.json")).toThrow(/segments/);
});

async function request(options: { fleetStatusPath?: string; remote?: string; path?: string } = {}) {
  const desk = openHeadlessBridge({} as Bridge, {} as Events, options);
  const server = NodeHttp.createServer((req, res) => {
    if (options.remote)
      Object.defineProperty(req.socket, "remoteAddress", { value: options.remote });
    desk.handle(req, res);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as { port: number };
    const response = await fetch(
      `http://127.0.0.1:${port}/desk-bridge/api/${options.path ?? "fleet"}`,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    return { status: response.status, body: await response.json().catch(() => null) };
  } finally {
    await server[Symbol.asyncDispose]();
    desk.close();
  }
}

describe("GET /desk-bridge/api/fleet", () => {
  it("rejects non-loopback requests before disclosing whether fleet is enabled", async () => {
    expect((await request({ remote: "192.0.2.10" })).status).toBe(403);
  });

  it("distinguishes missing, valid, oversized and invalid snapshots on disk", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "desk-fleet-"));
    const fleetStatusPath = NodePath.join(dir, "fleet.json");
    const read = () => request({ fleetStatusPath });
    const disabled = { status: 404, body: { ok: false, reason: "bridge-fleet-not-enabled" } };
    const invalid = { status: 502, body: { ok: false, reason: "snapshot-invalid" } };
    try {
      expect(await request()).toEqual(disabled);
      expect(await read()).toEqual(disabled);
      expect(await request({ fleetStatusPath: dir })).toEqual(invalid);
      const snapshot = { machines: [{ name: "Київ" }], updated: 42 };
      const json = JSON.stringify(snapshot);
      await NodeFSP.writeFile(
        fleetStatusPath,
        json + " ".repeat(256 * 1024 - Buffer.byteLength(json)),
      );
      expect(await read()).toEqual({ status: 200, body: snapshot });
      await NodeFSP.appendFile(fleetStatusPath, " ");
      expect(await read()).toEqual(invalid);
      for (const body of ["{", "null", "[]", "{}", '{"machines":{}}']) {
        await NodeFSP.writeFile(fleetStatusPath, body);
        expect(await read()).toEqual(invalid);
      }
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});

it("does not advertise an unimplemented /api/features or /api/decisions route on the headless bridge", async () => {
  expect((await request({ path: "features" })).status).toBe(404);
});

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const TINY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const VALID_TOKEN = "pixel-screenshot-test-token-1234567890";

describe("latest screenshot ingest & headless bridge read", () => {
  it("validates screenshot ingest env config in headlessConfig", () => {
    expect(headlessConfig(env).screenshotIngest).toBeUndefined();
    expect(
      headlessConfig({
        ...env,
        OPTIMUS_DESK_SCREENSHOT_TOKEN_FILE: " /run/fleet-secrets/screenshot.token ",
      }).screenshotIngest,
    ).toEqual({
      host: "127.0.0.1",
      port: 4471,
      tokenFile: "/run/fleet-secrets/screenshot.token",
      ttlMs: 15 * 60 * 1000,
    });
    expect(() =>
      headlessConfig({ ...env, OPTIMUS_DESK_SCREENSHOT_TOKEN_FILE: "relative.token" }),
    ).toThrow(/absolute/);
    expect(() =>
      headlessConfig({
        ...env,
        OPTIMUS_DESK_SCREENSHOT_TOKEN_FILE: "/run/token",
        OPTIMUS_DESK_SCREENSHOT_INGEST_PORT: "4470",
      }),
    ).toThrow(/differ/);
    expect(() =>
      headlessConfig({
        ...env,
        OPTIMUS_DESK_SCREENSHOT_TOKEN_FILE: "/run/token",
        OPTIMUS_DESK_SCREENSHOT_TTL_MS: "100",
      }),
    ).toThrow(/OPTIMUS_DESK_SCREENSHOT_TTL_MS/);
  });

  it("ingests raw and multipart screenshots with bearer auth, replaces previous, and expires after TTL", async () => {
    let nowMs = 1_700_000_000_000;
    const store = createLatestScreenshotStore({ ttlMs: 15_000, now: () => nowMs });
    const ingest = openScreenshotIngest(store, { token: VALID_TOKEN, now: () => nowMs });
    const desk = openHeadlessBridge({} as Bridge, {} as Events, { screenshots: store });

    const ingestServer = NodeHttp.createServer(ingest.handle);
    const bridgeServer = NodeHttp.createServer(desk.handle);
    try {
      await Promise.all([
        new Promise<void>((resolve, reject) => {
          ingestServer.once("error", reject);
          ingestServer.listen(0, "127.0.0.1", resolve);
        }),
        new Promise<void>((resolve, reject) => {
          bridgeServer.once("error", reject);
          bridgeServer.listen(0, "127.0.0.1", resolve);
        }),
      ]);
      const ingestPort = (ingestServer.address() as { port: number }).port;
      const bridgePort = (bridgeServer.address() as { port: number }).port;
      const ingestUrl = `http://127.0.0.1:${ingestPort}`;
      const bridgeUrl = `http://127.0.0.1:${bridgePort}/desk-bridge/api/screenshots/latest`;

      // Empty before first push.
      expect((await fetch(bridgeUrl)).status).toBe(204);

      // Ingest never exposes desk-bridge routes and requires bearer auth.
      expect((await fetch(`${ingestUrl}/health`)).status).toBe(200);
      expect((await fetch(`${ingestUrl}/desk-bridge/api/chat`)).status).toBe(404);
      expect(
        (
          await fetch(`${ingestUrl}/screenshot`, {
            method: "POST",
            headers: { "content-type": "image/png" },
            body: TINY_PNG,
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await fetch(`${ingestUrl}/screenshot`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${VALID_TOKEN}`,
              origin: "https://evil.example.com",
              "content-type": "image/png",
            },
            body: TINY_PNG,
          })
        ).status,
      ).toBe(403);

      // Rejects spoofed/non-image payloads.
      expect(
        (
          await fetch(`${ingestUrl}/screenshot`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${VALID_TOKEN}`,
              "content-type": "image/png",
            },
            body: Buffer.from("<svg></svg>"),
          })
        ).status,
      ).toBe(415);

      // Raw binary upload works (MacroDroid/Termux/curl --data-binary).
      const firstUpload = await fetch(`${ingestUrl}/screenshot?name=Screenshot_1.png`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${VALID_TOKEN}`,
          "content-type": "application/octet-stream",
        },
        body: TINY_PNG,
      });
      expect(firstUpload.status).toBe(200);
      const firstMeta = (await firstUpload.json()) as {
        id: string;
        mimeType: string;
        name: string;
      };
      expect(firstMeta.mimeType).toBe("image/png");
      expect(firstMeta.name).toBe("Screenshot_1.png");

      const firstRead = await fetch(bridgeUrl);
      expect(firstRead.status).toBe(200);
      expect(firstRead.headers.get("content-type")).toBe("image/png");
      expect(firstRead.headers.get("cache-control")).toBe("no-store");
      expect(firstRead.headers.get("x-screenshot-id")).toBe(firstMeta.id);
      expect(firstRead.headers.get("x-screenshot-name")).toBe("Screenshot_1.png");
      expect(Buffer.from(await firstRead.arrayBuffer()).equals(TINY_PNG)).toBe(true);

      // Multipart upload replaces the previous screenshot.
      const boundary = "----deskTestBoundary";
      const multipartBody = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Pixel Shot 2.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
        ),
        TINY_JPEG,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      const secondUpload = await fetch(`${ingestUrl}/screenshot`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${VALID_TOKEN}`,
          "content-type": `multipart/form-data; boundary=${boundary}`,
        },
        body: multipartBody,
      });
      expect(secondUpload.status).toBe(200);
      const secondMeta = (await secondUpload.json()) as { id: string; name: string };
      expect(secondMeta.id).not.toBe(firstMeta.id);
      expect(secondMeta.name).toBe("Pixel Shot 2.jpg");

      const secondRead = await fetch(bridgeUrl);
      expect(secondRead.status).toBe(200);
      expect(secondRead.headers.get("content-type")).toBe("image/jpeg");
      expect(decodeURIComponent(secondRead.headers.get("x-screenshot-name") ?? "")).toBe(
        "Pixel Shot 2.jpg",
      );
      expect(Buffer.from(await secondRead.arrayBuffer()).equals(TINY_JPEG)).toBe(true);

      // Expires cleanly once TTL elapses.
      nowMs += 15_001;
      expect((await fetch(bridgeUrl)).status).toBe(204);
    } finally {
      await Promise.all([ingestServer[Symbol.asyncDispose](), bridgeServer[Symbol.asyncDispose]()]);
      ingest.close();
      desk.close();
    }
  });

  it("keeps the newer frame when an earlier upload finishes last, and respects capturedAt", async () => {
    const store = createLatestScreenshotStore({ ttlMs: 60_000 });
    const ingest = openScreenshotIngest(store, { token: VALID_TOKEN });
    const desk = openHeadlessBridge({} as Bridge, {} as Events, { screenshots: store });
    const ingestServer = NodeHttp.createServer(ingest.handle);
    const bridgeServer = NodeHttp.createServer(desk.handle);
    try {
      await Promise.all([
        new Promise<void>((resolve, reject) => {
          ingestServer.once("error", reject);
          ingestServer.listen(0, "127.0.0.1", resolve);
        }),
        new Promise<void>((resolve, reject) => {
          bridgeServer.once("error", reject);
          bridgeServer.listen(0, "127.0.0.1", resolve);
        }),
      ]);
      const ingestPort = (ingestServer.address() as { port: number }).port;
      const bridgePort = (bridgeServer.address() as { port: number }).port;
      const bridgeUrl = `http://127.0.0.1:${bridgePort}/desk-bridge/api/screenshots/latest`;

      // Request #1 opens first and streams slowly; Request #2 arrives second and finishes first.
      const firstRequestArrived = new Promise<void>((resolve) => {
        ingestServer.once("request", () => resolve());
      });
      const req1 = NodeHttp.request({
        host: "127.0.0.1",
        port: ingestPort,
        path: "/screenshot?name=old-frame.png",
        method: "POST",
        headers: {
          authorization: `Bearer ${VALID_TOKEN}`,
          "content-type": "image/png",
          "content-length": String(TINY_PNG.length),
        },
      });
      const req1Response = new Promise<{ status: number; body: Record<string, unknown> }>(
        (resolve, reject) => {
          req1.on("error", reject);
          req1.on("response", async (res) => {
            const chunks: Buffer[] = [];
            for await (const c of res) chunks.push(c as Buffer);
            resolve({
              status: res.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
            });
          });
        },
      );
      req1.write(TINY_PNG.subarray(0, 8));
      await firstRequestArrived;

      const req2 = await fetch(`http://127.0.0.1:${ingestPort}/screenshot?name=new-frame.jpg`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${VALID_TOKEN}`,
          "content-type": "image/jpeg",
        },
        body: TINY_JPEG,
      });
      expect(req2.status).toBe(200);

      // Now let slow request #1 finish after request #2.
      req1.end(TINY_PNG.subarray(8));
      const res1 = await req1Response;
      expect(res1.status).toBe(200);
      expect(res1.body.stale).toBe(true);

      // Bridge must still serve request #2 (the newer frame).
      const latest = await fetch(bridgeUrl);
      expect(latest.status).toBe(200);
      expect(latest.headers.get("x-screenshot-name")).toBe("new-frame.jpg");
      expect(Buffer.from(await latest.arrayBuffer()).equals(TINY_JPEG)).toBe(true);

      // Explicit capturedAt timestamp also rejects an older capture arriving later.
      const newer = await fetch(
        `http://127.0.0.1:${ingestPort}/screenshot?name=t2.png&capturedAt=1700000002000`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${VALID_TOKEN}`, "content-type": "image/png" },
          body: TINY_PNG,
        },
      );
      expect(newer.status).toBe(200);
      const older = await fetch(
        `http://127.0.0.1:${ingestPort}/screenshot?name=t1.jpg&capturedAt=1700000001000`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${VALID_TOKEN}`, "content-type": "image/jpeg" },
          body: TINY_JPEG,
        },
      );
      expect(older.status).toBe(200);
      expect(((await older.json()) as { stale?: boolean }).stale).toBe(true);
      expect((await fetch(bridgeUrl)).headers.get("x-screenshot-name")).toBe("t2.png");
    } finally {
      await Promise.all([ingestServer[Symbol.asyncDispose](), bridgeServer[Symbol.asyncDispose]()]);
      ingest.close();
      desk.close();
    }
  });

  it("preserves multipart binary bytes containing boundary-like data and handles emoji-truncated filenames", async () => {
    const store = createLatestScreenshotStore({ ttlMs: 60_000 });
    const ingest = openScreenshotIngest(store, { token: VALID_TOKEN });
    const desk = openHeadlessBridge({} as Bridge, {} as Events, { screenshots: store });
    const ingestServer = NodeHttp.createServer(ingest.handle);
    const bridgeServer = NodeHttp.createServer(desk.handle);
    try {
      await Promise.all([
        new Promise<void>((resolve, reject) => {
          ingestServer.once("error", reject);
          ingestServer.listen(0, "127.0.0.1", resolve);
        }),
        new Promise<void>((resolve, reject) => {
          bridgeServer.once("error", reject);
          bridgeServer.listen(0, "127.0.0.1", resolve);
        }),
      ]);
      const ingestPort = (ingestServer.address() as { port: number }).port;
      const bridgePort = (bridgeServer.address() as { port: number }).port;
      const bridgeUrl = `http://127.0.0.1:${bridgePort}/desk-bridge/api/screenshots/latest`;

      // Binary PNG payload containing a substring matching the multipart boundary mid-line.
      const boundary = "----deskBoundaryInner";
      const pngWithMarker = Buffer.concat([TINY_PNG, Buffer.from(`inner--${boundary}tail`)]);
      const emojiName = `${"a".repeat(119)}📸extra.png`;
      const multipartBody = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename*=UTF-8''${encodeURIComponent(emojiName)}\r\nContent-Type: image/png\r\n\r\n`,
        ),
        pngWithMarker,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);

      const uploaded = await fetch(`http://127.0.0.1:${ingestPort}/screenshot`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${VALID_TOKEN}`,
          "content-type": `multipart/form-data; boundary=${boundary}`,
        },
        body: multipartBody,
      });
      expect(uploaded.status).toBe(200);

      const latest = await fetch(bridgeUrl);
      expect(latest.status).toBe(200);
      expect(Buffer.from(await latest.arrayBuffer()).equals(pngWithMarker)).toBe(true);
      const decodedName = decodeURIComponent(latest.headers.get("x-screenshot-name") ?? "");
      expect(decodedName).toBe(`${"a".repeat(119)}📸`);
    } finally {
      await Promise.all([ingestServer[Symbol.asyncDispose](), bridgeServer[Symbol.asyncDispose]()]);
      ingest.close();
      desk.close();
    }
  });

  it("disables only screenshot ingest on unreadable token or occupied port while bridge keeps serving", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "desk-shot-resilience-"));
    const tokenFile = NodePath.join(dir, "screenshot.token");
    await NodeFSP.writeFile(tokenFile, VALID_TOKEN, { mode: 0o600 });

    const store = createLatestScreenshotStore({ ttlMs: 60_000 });
    const desk = openHeadlessBridge({} as Bridge, {} as Events, { screenshots: store });
    const bridgeServer = NodeHttp.createServer(desk.handle);
    const blockerServer = NodeHttp.createServer((_req, res) => res.end());
    const quietLog = { log() {}, error() {} };
    try {
      await Promise.all([
        new Promise<void>((resolve, reject) => {
          bridgeServer.once("error", reject);
          bridgeServer.listen(0, "127.0.0.1", resolve);
        }),
        new Promise<void>((resolve, reject) => {
          blockerServer.once("error", reject);
          blockerServer.listen(0, "127.0.0.1", resolve);
        }),
      ]);
      const bridgePort = (bridgeServer.address() as { port: number }).port;
      const occupiedPort = (blockerServer.address() as { port: number }).port;

      // Unreadable token path (directory instead of file) does not throw.
      expect(
        await startScreenshotIngestServer(
          store,
          { host: "127.0.0.1", port: occupiedPort, tokenFile: dir },
          quietLog,
        ),
      ).toBeNull();

      // Occupied ingest port returns null instead of crashing the bridge.
      expect(
        await startScreenshotIngestServer(
          store,
          { host: "127.0.0.1", port: occupiedPort, tokenFile },
          quietLog,
        ),
      ).toBeNull();

      // Bridge stays healthy and serves 204 for latest screenshot.
      expect((await fetch(`http://127.0.0.1:${bridgePort}/desk-bridge/health`)).status).toBe(200);
      expect(
        (await fetch(`http://127.0.0.1:${bridgePort}/desk-bridge/api/screenshots/latest`)).status,
      ).toBe(204);
    } finally {
      await Promise.all([
        bridgeServer[Symbol.asyncDispose](),
        blockerServer[Symbol.asyncDispose](),
      ]);
      desk.close();
      store.clear();
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});
