// oxlint-disable effecttsgo/node-builtin-import -- plain Node test for optimus-desk STT endpoint
import * as NodeAssert from "node:assert";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeUtil from "node:util";

import type { Bridge, ChatState, DeskState } from "../shared/protocol.ts";
import type { DeskConfig } from "./config.ts";
import { openEvents } from "./events.ts";
import { openDesk } from "./http.ts";
import { openSignIn } from "./signIn.ts";
import { MAX_AUDIO_BYTES, parseAudioContentType, wavPcmLength } from "./stt.ts";

const assert: typeof NodeAssert.strict = NodeAssert.strict;
const { after, before, describe, it } = NodeTest;

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const FFMPEG = NodeFS.existsSync("/opt/homebrew/bin/ffmpeg")
  ? "/opt/homebrew/bin/ffmpeg"
  : "ffmpeg";

function stubBridge(): Bridge {
  const emptyState: DeskState = { environments: [], cards: [], work: [] };
  const emptyChat: ChatState = {
    threadId: "t",
    environmentId: "e",
    running: false,
    activity: null,
    entries: [],
    earlier: null,
  };
  return {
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
    findRemoteThreads: async () => [],
    readRemoteThread: async () => [],
    close: async () => {},
  };
}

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

describe("optimus-desk /api/transcribe", () => {
  let stateDir: string;
  let server: NodeHttp.Server;
  let port: number;
  let origin: string;
  let hostHeader: string;
  let cookie: string;
  let signIn: ReturnType<typeof openSignIn>;
  let desk: ReturnType<typeof openDesk>;
  let events: ReturnType<typeof openEvents>;
  let mockStt: NodeHttp.Server;
  let mockSttUrl: string;
  let lastSttFilename = "";
  let lastSttWavLen = 0;
  let mockMode: "ok" | "redirect" | "hold" = "ok";
  const heldResponses: (() => void)[] = [];
  let onMockHit: (() => void) | null = null;

  before(async () => {
    stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "optimus-desk-stt-test-"));
    mockStt = NodeHttp.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const text = body.toString("latin1");
        const fn = /filename="([^"]+)"/.exec(text);
        lastSttFilename = fn?.[1] ?? "";
        lastSttWavLen = body.length;
        onMockHit?.();
        if (mockMode === "redirect") {
          res.writeHead(302, { Location: "https://evil.example/steal" });
          res.end();
          return;
        }
        if (mockMode === "hold") {
          const finish = () => {
            if (!res.writableEnded) {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ text: "Після паузи", language: "uk", duration: 1.0 }));
            }
          };
          heldResponses.push(finish);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ text: "Тестова транскрипція з MacBook", language: "uk", duration: 1.0 }),
        );
      });
    });
    await new Promise<void>((resolve) => mockStt.listen(0, "127.0.0.1", resolve));
    const mockAddr = mockStt.address() as { port: number };
    mockSttUrl = `http://127.0.0.1:${mockAddr.port}/v1/audio/transcriptions`;
    process.env.OPTIMUS_DESK_STT_URL = mockSttUrl;

    signIn = openSignIn(stateDir);
    const bridge = stubBridge();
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
    const loginRes = await rawRequest({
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
    assert.equal(loginRes.status, 204);
    const setCookie = loginRes.headers["set-cookie"]?.[0] ?? "";
    cookie = setCookie.split(";")[0]!;
    assert.ok(cookie.startsWith("__Host-optimus_desk="));
  });

  after(async () => {
    delete process.env.OPTIMUS_DESK_STT_URL;
    desk?.close();
    events?.close();
    server?.close();
    mockStt?.close();
    if (stateDir) await NodeFSP.rm(stateDir, { recursive: true, force: true });
  });

  it("validates audio content types strictly", () => {
    assert.deepEqual(parseAudioContentType("audio/webm;codecs=opus"), {
      subtype: "webm",
      ext: "webm",
      demuxer: "matroska",
    });
    assert.deepEqual(parseAudioContentType('audio/mp4; codecs="mp4a.40.2"'), {
      subtype: "mp4",
      ext: "m4a",
      demuxer: "mov",
    });
    assert.deepEqual(parseAudioContentType("audio/ogg"), {
      subtype: "ogg",
      ext: "ogg",
      demuxer: "ogg",
    });
    assert.equal(parseAudioContentType("application/json"), null);
    assert.equal(parseAudioContentType("audio/webm; codecs=opus; foo=bar"), null);
    assert.equal(parseAudioContentType("video/webm"), null);
  });

  it("rejects unauthenticated requests with 401", async () => {
    const res = await rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/webm;codecs=opus",
      },
      body: Buffer.from([1, 2, 3, 4]),
    });
    assert.equal(res.status, 401);
  });

  it("rejects untrusted tailnet peer and bad origin with 403", async () => {
    const badPeer = await rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "X-Forwarded-For": "100.64.99.99",
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/webm",
        Cookie: cookie,
      },
      body: Buffer.from([1, 2, 3, 4]),
    });
    assert.equal(badPeer.status, 403);

    const badOrigin = await rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: "https://evil.example",
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/webm",
        Cookie: cookie,
      },
      body: Buffer.from([1, 2, 3, 4]),
    });
    assert.equal(badOrigin.status, 403);
  });

  it("rejects non-audio content type with 415", async () => {
    const res = await rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: Buffer.from("{}"),
    });
    assert.equal(res.status, 415);
  });

  it("rejects empty payload (400) and oversized payload (413)", async () => {
    const emptyRes = await rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/webm",
        "Content-Length": "0",
        Cookie: cookie,
      },
    });
    assert.equal(emptyRes.status, 400);

    const bigRes = await rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/webm",
        "Content-Length": String(MAX_AUDIO_BYTES + 1),
        Cookie: cookie,
      },
    });
    assert.equal(bigRes.status, 413);
  });

  it("rejects invalid/corrupt audio with 400 and cleans temp dirs", async () => {
    const beforeTmp = NodeFS.readdirSync(NodeOS.tmpdir()).filter((n) =>
      n.startsWith("optimus-stt-"),
    );
    const res = await rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/webm;codecs=opus",
        Cookie: cookie,
      },
      body: Buffer.from("definitely not valid webm audio bytes"),
    });
    assert.equal(res.status, 400);
    const afterTmp = NodeFS.readdirSync(NodeOS.tmpdir()).filter((n) =>
      n.startsWith("optimus-stt-"),
    );
    assert.deepEqual(afterTmp, beforeTmp);
  });

  it("rejects audio exceeding 300 s duration cap with 413", async () => {
    const longPath = NodePath.join(stateDir, "long.ogg");
    await execFile(FFMPEG, [
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=16000:cl=mono",
      "-t",
      "305",
      "-c:a",
      "libopus",
      "-b:a",
      "16k",
      longPath,
    ]);
    const longBytes = await NodeFSP.readFile(longPath);
    assert.ok(longBytes.length < MAX_AUDIO_BYTES, "compressed 305s audio fits under byte cap");
    const res = await rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/ogg;codecs=opus",
        Cookie: cookie,
      },
      body: longBytes,
    });
    assert.equal(res.status, 413);
  });

  it("transcodes Android Chrome webm/opus and mp4 to 16 kHz mono WAV and returns transcript", async () => {
    const webmPath = NodePath.join(stateDir, "clip.webm");
    const mp4Path = NodePath.join(stateDir, "clip.m4a");
    await execFile(FFMPEG, [
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1",
      "-c:a",
      "libopus",
      webmPath,
    ]);
    await execFile(FFMPEG, [
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1",
      "-c:a",
      "aac",
      mp4Path,
    ]);

    for (const [file, ctype] of [
      [webmPath, "audio/webm;codecs=opus"],
      [mp4Path, "audio/mp4"],
    ] as const) {
      const bytes = await NodeFSP.readFile(file);
      const res = await rawRequest({
        port,
        method: "POST",
        path: "/api/transcribe",
        headers: {
          Host: hostHeader,
          Origin: origin,
          "X-Forwarded-For": "100.111.0.2",
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": ctype,
          Cookie: cookie,
        },
        body: bytes,
      });
      assert.equal(res.status, 200, `${ctype}: ${res.body}`);
      const parsed = JSON.parse(res.body) as { text: string; language: string; duration: number };
      assert.equal(parsed.text, "Тестова транскрипція з MacBook");
      assert.equal(parsed.language, "uk");
      assert.equal(lastSttFilename, "dictation.wav");
      assert.ok(lastSttWavLen > 30_000);
    }
  });

  it("rejects mismatched container format (e.g. FLAC labeled audio/webm) with 400", async () => {
    const flacPath = NodePath.join(stateDir, "clip.flac");
    await execFile(FFMPEG, [
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=0.3",
      "-c:a",
      "flac",
      flacPath,
    ]);
    const flacBytes = await NodeFSP.readFile(flacPath);
    const res = await rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/webm",
        Cookie: cookie,
      },
      body: flacBytes,
    });
    assert.equal(res.status, 400);
  });

  it("refuses non-loopback OPTIMUS_DESK_STT_URL", async () => {
    process.env.OPTIMUS_DESK_STT_URL = "https://example.com/v1/audio/transcriptions";
    try {
      const wavPath = NodePath.join(stateDir, "tiny.wav");
      await execFile(FFMPEG, [
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=0.3",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        wavPath,
      ]);
      const wav = await NodeFSP.readFile(wavPath);
      assert.ok((wavPcmLength(wav) ?? 0) > 8000);
      const res = await rawRequest({
        port,
        method: "POST",
        path: "/api/transcribe",
        headers: {
          Host: hostHeader,
          Origin: origin,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": "audio/wav",
          Cookie: cookie,
        },
        body: wav,
      });
      assert.equal(res.status, 500);
    } finally {
      process.env.OPTIMUS_DESK_STT_URL = mockSttUrl;
    }
  });

  it("refuses upstream HTTP redirects from STT endpoint with 502", async () => {
    const wavPath = NodePath.join(stateDir, "redir.wav");
    await execFile(FFMPEG, [
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=0.3",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      wavPath,
    ]);
    const wav = await NodeFSP.readFile(wavPath);
    mockMode = "redirect";
    try {
      const res = await rawRequest({
        port,
        method: "POST",
        path: "/api/transcribe",
        headers: {
          Host: hostHeader,
          Origin: origin,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": "audio/wav",
          Cookie: cookie,
        },
        body: wav,
      });
      assert.equal(res.status, 502);
    } finally {
      mockMode = "ok";
    }
  });

  it("enforces concurrency cap (429) and terminates promptly on session revocation (401)", async () => {
    const wavPath = NodePath.join(stateDir, "hold.wav");
    await execFile(FFMPEG, [
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=0.3",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      wavPath,
    ]);
    const wav = await NodeFSP.readFile(wavPath);

    mockMode = "hold";
    let hits = 0;
    const bothInFlight = new Promise<void>((resolve) => {
      onMockHit = () => {
        hits += 1;
        if (hits >= 2) resolve();
      };
    });
    const req1 = rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/wav",
        Cookie: cookie,
      },
      body: wav,
    });
    const req2 = rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/wav",
        Cookie: cookie,
      },
      body: wav,
    });
    try {
      await bothInFlight;
      const req3 = await rawRequest({
        port,
        method: "POST",
        path: "/api/transcribe",
        headers: {
          Host: hostHeader,
          Origin: origin,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": "audio/wav",
          Cookie: cookie,
        },
        body: wav,
      });
      assert.equal(req3.status, 429);
    } finally {
      onMockHit = null;
      for (const finish of heldResponses.splice(0)) finish();
      const [r1, r2] = await Promise.all([req1, req2]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      mockMode = "ok";
    }

    const extraCode = signIn.newCode();
    const extraLogin = await rawRequest({
      port,
      method: "POST",
      path: "/api/login",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      },
      body: Buffer.from(JSON.stringify({ code: extraCode })),
    });
    assert.equal(extraLogin.status, 204);
    const extraCookie = (extraLogin.headers["set-cookie"]?.[0] ?? "").split(";")[0]!;
    const extraSession = signIn.find(extraCookie.slice("__Host-optimus_desk=".length));
    assert.ok(extraSession);

    mockMode = "hold";
    const started = new Promise<void>((resolve) => {
      onMockHit = () => resolve();
    });
    const inFlight = rawRequest({
      port,
      method: "POST",
      path: "/api/transcribe",
      headers: {
        Host: hostHeader,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "audio/wav",
        Cookie: extraCookie,
      },
      body: wav,
    });
    try {
      await started;
      signIn.revoke(extraSession.id);
      const res = await inFlight;
      assert.equal(res.status, 401);
    } finally {
      onMockHit = null;
      for (const finish of heldResponses.splice(0)) finish();
      mockMode = "ok";
    }
  });
});
