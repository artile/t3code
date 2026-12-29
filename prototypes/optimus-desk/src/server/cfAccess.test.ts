// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch -- plain Node test for optimus-desk Cloudflare Access JWT verification
import * as assert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { after, before, describe, it } from "node:test";

import type { Bridge, ChatState, DeskState } from "../shared/protocol.ts";
import { createCfAccessVerifier, type CfAccessVerifier } from "./cfAccess.ts";
import { readConfig, type CloudflareAccessConfig, type DeskConfig } from "./config.ts";
import { openEvents } from "./events.ts";
import { openDesk } from "./http.ts";
import { openSignIn } from "./signIn.ts";

const TEAM = "tao-zero-trust";
const ISSUER = `https://${TEAM}.cloudflareaccess.com`;
const JWKS_URL = `${ISSUER}/cdn-cgi/access/certs`;
const AUD = "ec3f75bd005b326e940e75283a6bff0b885d36ad150f749f7682b34b7168c653";
const CF_HOST = "optimus.warmdevs.com";
const TAILNET_HOST = "macmax.airplane-searobin.ts.net:4471";

interface KeyEntry {
  readonly kid: string;
  readonly privateKey: NodeCrypto.KeyObject;
  readonly publicKey: NodeCrypto.KeyObject;
  readonly jwk: Record<string, unknown>;
}

function makeRsaKey(kid: string, modulusLength = 2048): KeyEntry {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("rsa", { modulusLength });
  const exported = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  return {
    kid,
    privateKey,
    publicKey,
    jwk: {
      kid,
      kty: "RSA",
      alg: "RS256",
      use: "sig",
      n: exported.n,
      e: exported.e,
    },
  };
}

function b64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function signRs256(
  key: KeyEntry,
  payload: Record<string, unknown>,
  headerOverrides: Record<string, unknown> = {},
): string {
  const header = { alg: "RS256", typ: "JWT", kid: key.kid, ...headerOverrides };
  const input = `${b64urlJson(header)}.${b64urlJson(payload)}`;
  const sig = NodeCrypto.sign("RSA-SHA256", Buffer.from(input, "ascii"), key.privateKey);
  return `${input}.${sig.toString("base64url")}`;
}

function makeValidPayload(nowMs: number, overrides: Record<string, unknown> = {}) {
  const nowSec = Math.floor(nowMs / 1000);
  return {
    aud: [AUD],
    email: "dread9ko@gmail.com",
    iss: ISSUER,
    iat: nowSec - 10,
    nbf: nowSec - 10,
    exp: nowSec + 3600,
    type: "app",
    sub: "user-1",
    ...overrides,
  };
}

function makeJwksFetch(getKeys: () => readonly Record<string, unknown>[], onFetch?: () => void) {
  return async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    assert.equal(url, JWKS_URL);
    onFetch?.();
    return new Response(JSON.stringify({ keys: getKeys() }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
}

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
    subscribe: () => () => {},
    chatBefore: async () => emptyChat,
    cardPage: async () => null,
    answer: async () => ({ ok: true }),
    done: async () => ({ ok: true }),
    seen: async () => ({ ok: true }),
    send: async () => ({ ok: true }),
    findRemoteThreads: async () => [],
    readRemoteThread: async () => [],
    close: async () => {},
  };
}

/** Synthetic HTTP invocation for testing non-loopback peer/listener addresses directly. */
async function invokeDirect(
  handler: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => void,
  options: {
    method?: string;
    url?: string;
    rawHeaders: readonly string[];
    remoteAddress: string;
    localAddress?: string;
  },
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  const req = new NodeEvents.EventEmitter() as unknown as NodeHttp.IncomingMessage;
  req.method = options.method ?? "GET";
  req.url = options.url ?? "/api/chat";
  req.rawHeaders = [...options.rawHeaders];
  const headers: Record<string, string> = {};
  for (let i = 0; i < options.rawHeaders.length; i += 2) {
    const name = options.rawHeaders[i]!.toLowerCase();
    const val = options.rawHeaders[i + 1]!;
    headers[name] = headers[name] === undefined ? val : `${headers[name]}, ${val}`;
  }
  req.headers = headers;
  req.socket = {
    remoteAddress: options.remoteAddress,
    localAddress: options.localAddress,
    setNoDelay: () => {},
  } as unknown as NodeHttp.IncomingMessage["socket"];
  (req as unknown as { destroyed: boolean }).destroyed = false;
  (req as unknown as { destroy: () => void }).destroy = () => {};

  return await new Promise((resolve) => {
    let status = 200;
    const outHeaders: Record<string, string | string[] | undefined> = {};
    const chunks: Buffer[] = [];
    const res = new NodeEvents.EventEmitter() as unknown as NodeHttp.ServerResponse;
    (res as unknown as { headersSent: boolean }).headersSent = false;
    (res as unknown as { setHeader: (k: string, v: string | string[]) => void }).setHeader = (
      k,
      v,
    ) => {
      outHeaders[k.toLowerCase()] = v;
    };
    (
      res as unknown as { writeHead: (code: number, hdrs?: Record<string, unknown>) => unknown }
    ).writeHead = (code, hdrs) => {
      status = code;
      (res as unknown as { headersSent: boolean }).headersSent = true;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.map(String) : String(v);
        }
      }
      return res;
    };
    (res as unknown as { write: (chunk: string | Buffer) => boolean }).write = (chunk) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      return true;
    };
    (res as unknown as { end: (chunk?: string | Buffer) => void }).end = (chunk) => {
      if (chunk !== undefined) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      res.emit("close");
      resolve({ status, headers: outHeaders, body: Buffer.concat(chunks).toString("utf8") });
    };
    (res as unknown as { destroy: () => void }).destroy = () => {
      res.emit("close");
      resolve({ status, headers: outHeaders, body: Buffer.concat(chunks).toString("utf8") });
    };
    handler(req, res);
  });
}

/** Raw HTTP request over loopback so we can set exact Host and duplicate headers. */
function rawHttpRequest(
  port: number,
  options: {
    host?: string;
    method?: string;
    path?: string;
    headers?: readonly (readonly [string, string])[];
    body?: string;
    connectHost?: string;
  },
): Promise<{ status: number; headers: NodeHttp.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const rawHeaders: string[] = [];
    if (options.host !== undefined) rawHeaders.push("Host", options.host);
    for (const [name, value] of options.headers ?? []) rawHeaders.push(name, value);
    if (options.body !== undefined) {
      rawHeaders.push("Content-Length", String(Buffer.byteLength(options.body, "utf8")));
    }
    const req = NodeHttp.request(
      {
        host: options.connectHost ?? "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path ?? "/",
        headers: rawHeaders,
        setHost: false,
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

const key1 = makeRsaKey("kid-1");
const key2 = makeRsaKey("kid-2");
const rogueKey = makeRsaKey("kid-1"); // Same kid, different RSA keypair.

const baseCfConfig: CloudflareAccessConfig = {
  hosts: [CF_HOST],
  teamName: TEAM,
  aud: AUD,
  allowedEmails: ["dread9ko@gmail.com"],
};

describe("createCfAccessVerifier (unit)", () => {
  it("accepts a valid RS256 JWT with array aud and case-insensitive email", async () => {
    let clock = 1_800_000_000_000;
    const expectedExp = (Math.floor(clock / 1000) + 3600) * 1000;
    let fetches = 0;
    const verifier = createCfAccessVerifier(baseCfConfig, {
      fetch: makeJwksFetch(
        () => [key1.jwk],
        () => {
          fetches += 1;
        },
      ),
      now: () => clock,
    });
    const token = signRs256(key1, makeValidPayload(clock, { email: "Dread9ko@GMAIL.com" }));
    const result = await verifier.verifyToken(token);
    assert.deepEqual(result, { ok: true, email: "dread9ko@gmail.com", expiresAtMs: expectedExp });
    assert.equal(fetches, 1);

    // Second call uses cached JWKS without re-fetching.
    const second = await verifier.verifyToken(token);
    assert.deepEqual(second, { ok: true, email: "dread9ko@gmail.com", expiresAtMs: expectedExp });
    assert.equal(fetches, 1);
  });

  it("accepts aud as a plain string and supports multiple configured emails", async () => {
    const clock = 1_800_000_000_000;
    const expectedExp = (Math.floor(clock / 1000) + 3600) * 1000;
    const verifier = createCfAccessVerifier(
      { ...baseCfConfig, allowedEmails: ["dread9ko@gmail.com", "taras@myremotely.ai"] },
      { fetch: makeJwksFetch(() => [key1.jwk]), now: () => clock },
    );
    const token = signRs256(
      key1,
      makeValidPayload(clock, { aud: AUD, email: "Taras@MyRemotely.AI" }),
    );
    assert.deepEqual(await verifier.verifyToken(token), {
      ok: true,
      email: "taras@myremotely.ai",
      expiresAtMs: expectedExp,
    });
  });

  it("enforces strict exp and mandatory nbf with zero default leeway", async () => {
    const clock = 1_800_000_000_000;
    const nowSec = Math.floor(clock / 1000);
    const verifier = createCfAccessVerifier(baseCfConfig, {
      fetch: makeJwksFetch(() => [key1.jwk]),
      now: () => clock,
    });

    const expired = signRs256(key1, makeValidPayload(clock, { exp: nowSec - 1 }));
    assert.deepEqual(await verifier.verifyToken(expired), { ok: false, reason: "expired" });

    const boundary = signRs256(key1, makeValidPayload(clock, { exp: nowSec }));
    assert.deepEqual(await verifier.verifyToken(boundary), { ok: false, reason: "expired" });

    // Strict nbf: even +1s in the future is rejected; nbf === nowSec is accepted; missing nbf is rejected.
    const oneSecFutureNbf = signRs256(key1, makeValidPayload(clock, { nbf: nowSec + 1 }));
    assert.deepEqual(await verifier.verifyToken(oneSecFutureNbf), {
      ok: false,
      reason: "not-before",
    });

    const exactNowNbf = signRs256(key1, makeValidPayload(clock, { nbf: nowSec }));
    assert.equal((await verifier.verifyToken(exactNowNbf)).ok, true);

    const missingNbf = signRs256(key1, makeValidPayload(clock, { nbf: undefined }));
    assert.deepEqual(await verifier.verifyToken(missingNbf), {
      ok: false,
      reason: "missing-nbf",
    });

    const badNbfType = signRs256(key1, makeValidPayload(clock, { nbf: "soon" }));
    assert.deepEqual(await verifier.verifyToken(badNbfType), {
      ok: false,
      reason: "invalid-nbf",
    });

    const missingExp = signRs256(key1, makeValidPayload(clock, { exp: undefined }));
    assert.deepEqual(await verifier.verifyToken(missingExp), {
      ok: false,
      reason: "missing-exp",
    });
  });

  it("rejects wrong aud, wrong iss, wrong email, and missing email (service token)", async () => {
    const clock = 1_800_000_000_000;
    const verifier = createCfAccessVerifier(baseCfConfig, {
      fetch: makeJwksFetch(() => [key1.jwk]),
      now: () => clock,
    });

    for (const [label, overrides, reason] of [
      ["wrong aud string", { aud: "wrong-aud" }, "bad-aud"],
      ["wrong aud array", { aud: ["other-aud"] }, "bad-aud"],
      ["empty aud array", { aud: [] }, "bad-aud"],
      ["wrong iss", { iss: "https://other-team.cloudflareaccess.com" }, "bad-iss"],
      ["trailing slash iss", { iss: `${ISSUER}/` }, "bad-iss"],
      ["wrong email", { email: "intruder@gmail.com" }, "email-not-allowed"],
      ["missing email", { email: undefined }, "missing-email"],
    ] as const) {
      const token = signRs256(key1, makeValidPayload(clock, overrides));
      assert.deepEqual(await verifier.verifyToken(token), { ok: false, reason }, label);
    }
  });

  it("rejects forged alg: none, HS256 downgrade, wrong RSA key, tampered payload, and crit", async () => {
    const clock = 1_800_000_000_000;
    const verifier = createCfAccessVerifier(baseCfConfig, {
      fetch: makeJwksFetch(() => [key1.jwk]),
      now: () => clock,
    });
    const payload = makeValidPayload(clock);

    // alg: none (empty signature & dummy signature)
    const algNoneEmpty = `${b64urlJson({ alg: "none", typ: "JWT", kid: key1.kid })}.${b64urlJson(payload)}.`;
    assert.equal((await verifier.verifyToken(algNoneEmpty)).ok, false);

    const algNoneSig = `${b64urlJson({ alg: "none", typ: "JWT", kid: key1.kid })}.${b64urlJson(payload)}.AAAA`;
    assert.deepEqual(await verifier.verifyToken(algNoneSig), { ok: false, reason: "invalid-alg" });

    // HS256 algorithm confusion signed with RSA public key PEM
    const hsHeader = b64urlJson({ alg: "HS256", typ: "JWT", kid: key1.kid });
    const hsBody = b64urlJson(payload);
    const pem = key1.publicKey.export({ format: "pem", type: "spki" });
    const hmacSig = NodeCrypto.createHmac("sha256", pem)
      .update(`${hsHeader}.${hsBody}`)
      .digest("base64url");
    assert.deepEqual(await verifier.verifyToken(`${hsHeader}.${hsBody}.${hmacSig}`), {
      ok: false,
      reason: "invalid-alg",
    });

    // Different RSA private key claiming the same kid
    const wrongKeyToken = signRs256(rogueKey, payload);
    assert.deepEqual(await verifier.verifyToken(wrongKeyToken), {
      ok: false,
      reason: "bad-signature",
    });

    // Tampered payload
    const valid = signRs256(key1, payload);
    const [h, , s] = valid.split(".");
    const tampered = `${h}.${b64urlJson({ ...payload, email: "other@example.com" })}.${s}`;
    assert.deepEqual(await verifier.verifyToken(tampered), { ok: false, reason: "bad-signature" });

    // Unsupported crit header
    const withCrit = signRs256(key1, payload, { crit: ["exp"] });
    assert.deepEqual(await verifier.verifyToken(withCrit), {
      ok: false,
      reason: "unsupported-crit",
    });
  });

  it("auto-refreshes JWKS on unknown kid with rate limiting and fails closed on fetch errors", async () => {
    let clock = 1_800_000_000_000;
    let activeKeys: Record<string, unknown>[] = [key1.jwk];
    let fetches = 0;
    let failNext = false;

    const verifier = createCfAccessVerifier(baseCfConfig, {
      now: () => clock,
      cacheTtlMs: 600_000,
      minRefreshIntervalMs: 30_000,
      fetch: async () => {
        fetches += 1;
        if (failNext) throw new Error("network down");
        return new Response(JSON.stringify({ keys: activeKeys }), { status: 200 });
      },
    });

    // Initial load fetches kid-1.
    const t1 = signRs256(key1, makeValidPayload(clock));
    assert.equal((await verifier.verifyToken(t1)).ok, true);
    assert.equal(fetches, 1);

    // Rotate to kid-2, but within minRefreshIntervalMs (only +5s): rate-limited -> fails closed!
    activeKeys = [key1.jwk, key2.jwk];
    clock += 5_000;
    const t2 = signRs256(key2, makeValidPayload(clock));
    assert.deepEqual(await verifier.verifyToken(t2), { ok: false, reason: "unknown-kid" });
    assert.equal(fetches, 1);

    // Advance past minRefreshIntervalMs (+30s): auto-refreshes and accepts kid-2!
    clock += 30_000;
    const rotated = await verifier.verifyToken(t2);
    assert.equal(rotated.ok, true);
    assert.equal(rotated.email, "dread9ko@gmail.com");
    assert.equal(fetches, 2);

    // Attacker sends unknown kid while network is down: fails closed for unknown kid,
    // but warm cache still serves known valid kid-2 without DoS.
    clock += 35_000;
    failNext = true;
    const unknown = signRs256(key1, makeValidPayload(clock), { kid: "kid-unknown" });
    assert.deepEqual(await verifier.verifyToken(unknown), { ok: false, reason: "unknown-kid" });
    assert.equal(fetches, 3);
    assert.equal((await verifier.verifyToken(t2)).ok, true);

    // Once cache TTL expires and fetch still fails: fails closed even for previously known key!
    clock += 700_000;
    assert.deepEqual(await verifier.verifyToken(t2), {
      ok: false,
      reason: "jwks-unavailable",
    });
    assert.equal(fetches, 4);
  });

  it("rejects weak (<2048-bit) RSA keys and non-200 JWKS responses (fail closed)", async () => {
    const clock = 1_800_000_000_000;
    const weakKey = makeRsaKey("weak-kid", 1024);
    const weakVerifier = createCfAccessVerifier(baseCfConfig, {
      fetch: makeJwksFetch(() => [weakKey.jwk]),
      now: () => clock,
    });
    const weakToken = signRs256(weakKey, makeValidPayload(clock));
    assert.deepEqual(await weakVerifier.verifyToken(weakToken), {
      ok: false,
      reason: "jwks-unavailable",
    });

    const errVerifier = createCfAccessVerifier(baseCfConfig, {
      fetch: async () => new Response("error", { status: 503 }),
      now: () => clock,
    });
    assert.deepEqual(await errVerifier.verifyToken(signRs256(key1, makeValidPayload(clock))), {
      ok: false,
      reason: "jwks-unavailable",
    });
  });

  it("coalesces concurrent JWKS refreshes and enforces timeout, redirect: error, and size limits", async () => {
    const clock = 1_800_000_000_000;
    const token = signRs256(key1, makeValidPayload(clock));

    // Concurrent cold-start calls share a single in-flight fetch.
    let fetches = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const coalesced = createCfAccessVerifier(baseCfConfig, {
      now: () => clock,
      fetch: async (_input, init) => {
        fetches += 1;
        assert.equal(init?.redirect, "error");
        await gate;
        return new Response(JSON.stringify({ keys: [key1.jwk] }), { status: 200 });
      },
    });
    const pending = Promise.all([
      coalesced.verifyToken(token),
      coalesced.verifyToken(token),
      coalesced.verifyToken(token),
      coalesced.verifyToken(token),
    ]);
    release();
    const results = await pending;
    assert.equal(fetches, 1);
    assert.ok(results.every((r) => r.ok));

    // Timeout aborts hanging JWKS fetch and fails closed.
    const slowVerifier = createCfAccessVerifier(baseCfConfig, {
      now: () => clock,
      fetchTimeoutMs: 30,
      fetch: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
        }),
    });
    assert.deepEqual(await slowVerifier.verifyToken(token), {
      ok: false,
      reason: "jwks-unavailable",
    });

    // Redirect rejection fails closed.
    const redirectVerifier = createCfAccessVerifier(baseCfConfig, {
      now: () => clock,
      fetch: async (_input, init) => {
        assert.equal(init?.redirect, "error");
        throw new TypeError("redirect mode is set to error");
      },
    });
    assert.deepEqual(await redirectVerifier.verifyToken(token), {
      ok: false,
      reason: "jwks-unavailable",
    });

    // Declared Content-Length exceeding maxJwksBytes fails closed.
    const bigHeaderVerifier = createCfAccessVerifier(baseCfConfig, {
      now: () => clock,
      maxJwksBytes: 64,
      fetch: async () =>
        new Response(JSON.stringify({ keys: [key1.jwk] }), {
          status: 200,
          headers: { "Content-Length": "1024" },
        }),
    });
    assert.deepEqual(await bigHeaderVerifier.verifyToken(token), {
      ok: false,
      reason: "jwks-unavailable",
    });

    // Streamed response without Content-Length exceeding maxJwksBytes fails closed.
    const bigStreamVerifier = createCfAccessVerifier(baseCfConfig, {
      now: () => clock,
      maxJwksBytes: 64,
      fetch: async () => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("x".repeat(128)));
            controller.close();
          },
        });
        return new Response(body, { status: 200 });
      },
    });
    assert.deepEqual(await bigStreamVerifier.verifyToken(token), {
      ok: false,
      reason: "jwks-unavailable",
    });
  });
});

describe("openDesk Cloudflare Access HTTP integration", () => {
  let stateDir: string;
  let server: NodeHttp.Server;
  let port: number;
  let desk: ReturnType<typeof openDesk>;
  let signIn: ReturnType<typeof openSignIn>;
  let events: ReturnType<typeof openEvents>;
  let cfVerifier: CfAccessVerifier;
  let deskClockMs = Date.now();

  before(async () => {
    stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "optimus-desk-cf-test-"));
    const config: DeskConfig = {
      origins: [`https://${CF_HOST}`, `https://${TAILNET_HOST}`],
      listen: [["127.0.0.1", 0]],
      peers: ["100.111.0.2"],
      cloudflareAccess: baseCfConfig,
      environments: [],
      optimus: { environmentId: "", threadId: "" },
    };
    cfVerifier = createCfAccessVerifier(baseCfConfig, {
      fetch: makeJwksFetch(() => [key1.jwk]),
      now: () => deskClockMs,
    });
    const bridge = stubBridge();
    signIn = openSignIn(stateDir);
    events = openEvents(bridge);
    desk = openDesk(config, bridge, signIn, events, {
      cfAccess: cfVerifier,
      now: () => deskClockMs,
    });
    server = NodeHttp.createServer((req, res) => desk.handle(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });

  after(async () => {
    desk.close();
    events.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    NodeFS.rmSync(stateDir, { recursive: true, force: true });
  });

  it("blocks missing/invalid CF JWT with 403 and supports full 2nd-factor login + SSE on optimus.warmdevs.com", async () => {
    const validJwt = signRs256(key1, makeValidPayload(deskClockMs));

    // /healthz on public CF host requires a valid CF JWT (403 without, 200 with);
    // port variants on the public host return 421, while local loopback healthz returns 200.
    const cfHealthzNoJwt = await rawHttpRequest(port, { host: CF_HOST, path: "/healthz" });
    assert.equal(cfHealthzNoJwt.status, 403);
    const cfHealthzPort443 = await rawHttpRequest(port, {
      host: `${CF_HOST}:443`,
      path: "/healthz",
    });
    assert.equal(cfHealthzPort443.status, 421);
    const cfHealthzPort4471 = await rawHttpRequest(port, {
      host: `${CF_HOST}:4471`,
      path: "/healthz",
    });
    assert.equal(cfHealthzPort4471.status, 421);
    const cfHealthzWithJwt = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/healthz",
      headers: [["Cf-Access-Jwt-Assertion", validJwt]],
    });
    assert.equal(cfHealthzWithJwt.status, 200);
    assert.equal(cfHealthzWithJwt.body, "ok");
    const localHealthz = await rawHttpRequest(port, {
      host: `127.0.0.1:${port}`,
      path: "/healthz",
    });
    assert.equal(localHealthz.status, 200);
    assert.equal(localHealthz.body, "ok");
    const localHealthzFromCf = await rawHttpRequest(port, {
      host: `127.0.0.1:${port}`,
      path: "/healthz",
      headers: [["Cf-Ray", "abc123-WAW"]],
    });
    assert.equal(localHealthzFromCf.status, 421);
    const ipv6Healthz = await invokeDirect(desk.handle, {
      url: "/healthz",
      remoteAddress: "::1",
      localAddress: "::1",
      rawHeaders: ["Host", "[::1]:4470"],
    });
    assert.equal(ipv6Healthz.status, 200);
    assert.equal(ipv6Healthz.body, "ok");

    // Missing CF JWT -> 403 even before login.
    const noJwt = await rawHttpRequest(port, { host: CF_HOST, path: "/login" });
    assert.equal(noJwt.status, 403);

    // Uppercase host without JWT -> 403 (no case-bypass!).
    const upperNoJwt = await rawHttpRequest(port, { host: CF_HOST.toUpperCase(), path: "/login" });
    assert.equal(upperNoJwt.status, 403);

    // Unknown host -> 421.
    const unknownHost = await rawHttpRequest(port, { host: "evil.example.com", path: "/" });
    assert.equal(unknownHost.status, 421);

    // Valid CF JWT + public X-Forwarded-For (NOT in tailnet peers) + no desk session -> 302 to /login.
    const unauthedRoot = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/",
      headers: [
        ["X-Forwarded-For", "203.0.113.42"],
        ["Cf-Connecting-Ip", "203.0.113.42"],
        ["Cf-Access-Jwt-Assertion", validJwt],
      ],
    });
    assert.equal(unauthedRoot.status, 302);
    assert.equal(unauthedRoot.headers.location, "/login");

    // Cross-site redirect from CF Access login -> meta-refresh bounce to /?again.
    const crossSiteRoot = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/",
      headers: [
        ["Sec-Fetch-Site", "cross-site"],
        ["Cf-Access-Jwt-Assertion", validJwt],
      ],
    });
    assert.equal(crossSiteRoot.status, 200);
    assert.match(crossSiteRoot.body, /url=\/\?again/);

    // Valid CF JWT + no desk cookie on /api/chat -> 401 (2nd factor still required!).
    const apiNoCookie = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/api/chat",
      headers: [["Cf-Access-Jwt-Assertion", validJwt]],
    });
    assert.equal(apiNoCookie.status, 401);

    // Complete 2nd-factor login via /api/login with one-time code.
    const code = signIn.newCode();
    const loginRes = await rawHttpRequest(port, {
      host: CF_HOST,
      method: "POST",
      path: "/api/login",
      headers: [
        ["Origin", `https://${CF_HOST}`],
        ["Sec-Fetch-Site", "same-origin"],
        ["Content-Type", "application/json"],
        ["Cf-Access-Jwt-Assertion", validJwt],
      ],
      body: JSON.stringify({ code }),
    });
    assert.equal(loginRes.status, 204);
    const setCookie = loginRes.headers["set-cookie"]?.[0] ?? "";
    assert.match(
      setCookie,
      /^__Host-optimus_desk=[\w-]+; Path=\/; .*HttpOnly; Secure; SameSite=Strict$/,
    );
    const deskCookie = setCookie.split(";")[0]!;

    // Both factors valid -> /api/chat returns 200.
    const chatOk = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/api/chat",
      headers: [
        ["Sec-Fetch-Site", "same-origin"],
        ["Cookie", deskCookie],
        ["Cf-Access-Jwt-Assertion", validJwt],
      ],
    });
    assert.equal(chatOk.status, 200);

    // Valid desk session cookie WITHOUT CF JWT -> 403 (fail closed!).
    const cookieOnly = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/api/chat",
      headers: [
        ["Sec-Fetch-Site", "same-origin"],
        ["Cookie", deskCookie],
      ],
    });
    assert.equal(cookieOnly.status, 403);

    // CF_Authorization cookie fallback (when assertion header is absent) -> 200!
    const cookieFallback = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/api/chat",
      headers: [
        ["Sec-Fetch-Site", "same-origin"],
        ["Cookie", `${deskCookie}; CF_Authorization=${validJwt}`],
      ],
    });
    assert.equal(cookieFallback.status, 200);

    // Invalid Cf-Access-Jwt-Assertion header MUST NOT fall back to a valid CF_Authorization cookie!
    const badHeaderGoodCookie = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/api/chat",
      headers: [
        ["Sec-Fetch-Site", "same-origin"],
        ["Cookie", `${deskCookie}; CF_Authorization=${validJwt}`],
        ["Cf-Access-Jwt-Assertion", signRs256(rogueKey, makeValidPayload(deskClockMs))],
      ],
    });
    assert.equal(badHeaderGoodCookie.status, 403);

    // Duplicate Cf-Access-Jwt-Assertion headers -> 403.
    const dupHeader = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/api/chat",
      headers: [
        ["Sec-Fetch-Site", "same-origin"],
        ["Cookie", deskCookie],
        ["Cf-Access-Jwt-Assertion", validJwt],
        ["Cf-Access-Jwt-Assertion", validJwt],
      ],
    });
    assert.equal(dupHeader.status, 403);

    // Duplicate CF_Authorization cookies -> 403.
    const dupCookie = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/api/chat",
      headers: [
        ["Sec-Fetch-Site", "same-origin"],
        ["Cookie", `${deskCookie}; CF_Authorization=${validJwt}; CF_Authorization=${validJwt}`],
      ],
    });
    assert.equal(dupCookie.status, 403);

    // SSE /api/events opens cleanly with CF JWT + desk session cookie.
    const sseResult = await new Promise<{
      status: number;
      contentType: string;
      firstChunk: string;
    }>((resolve, reject) => {
      const req = NodeHttp.request(
        {
          host: "127.0.0.1",
          port,
          method: "GET",
          path: "/api/events",
          setHost: false,
          headers: [
            "Host",
            CF_HOST,
            "Sec-Fetch-Site",
            "same-origin",
            "Cookie",
            `${deskCookie}; CF_Authorization=${validJwt}`,
          ],
        },
        (res) => {
          res.once("data", (chunk: Buffer) => {
            resolve({
              status: res.statusCode ?? 0,
              contentType: String(res.headers["content-type"] ?? ""),
              firstChunk: chunk.toString("utf8"),
            });
            req.destroy();
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(sseResult.status, 200);
    assert.match(sseResult.contentType, /^text\/event-stream/);
    assert.match(sseResult.firstChunk, /^data: /);
  });

  it("closes long-lived CF Access SSE streams when the JWT expires while tailnet SSE stays open", async () => {
    const nowSec = Math.floor(deskClockMs / 1000);
    const shortJwt = signRs256(key1, makeValidPayload(deskClockMs, { exp: nowSec + 60 }));
    const code = signIn.newCode();
    const loginRes = await rawHttpRequest(port, {
      host: CF_HOST,
      method: "POST",
      path: "/api/login",
      headers: [
        ["Origin", `https://${CF_HOST}`],
        ["Sec-Fetch-Site", "same-origin"],
        ["Content-Type", "application/json"],
        ["Cf-Access-Jwt-Assertion", shortJwt],
      ],
      body: JSON.stringify({ code }),
    });
    assert.equal(loginRes.status, 204);
    const deskCookie = (loginRes.headers["set-cookie"]?.[0] ?? "").split(";")[0]!;

    let cfClosed = false;
    let cfBody = "";
    let tailnetClosed = false;

    const cfStreamReady = new Promise<NodeHttp.ClientRequest>((resolve, reject) => {
      const req = NodeHttp.request(
        {
          host: "127.0.0.1",
          port,
          method: "GET",
          path: "/api/events",
          setHost: false,
          headers: [
            "Host",
            CF_HOST,
            "Sec-Fetch-Site",
            "same-origin",
            "Cookie",
            deskCookie,
            "Cf-Access-Jwt-Assertion",
            shortJwt,
          ],
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.on("data", (chunk: Buffer) => {
            cfBody += chunk.toString("utf8");
          });
          res.once("data", () => resolve(req));
          res.on("end", () => {
            cfClosed = true;
          });
        },
      );
      req.on("error", reject);
      req.end();
    });

    const tailnetStreamReady = new Promise<NodeHttp.ClientRequest>((resolve, reject) => {
      const req = NodeHttp.request(
        {
          host: "127.0.0.1",
          port,
          method: "GET",
          path: "/api/events",
          setHost: false,
          headers: [
            "Host",
            TAILNET_HOST,
            "Sec-Fetch-Site",
            "same-origin",
            "X-Forwarded-For",
            "100.111.0.2",
            "Cookie",
            deskCookie,
          ],
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.once("data", () => resolve(req));
          res.on("end", () => {
            tailnetClosed = true;
          });
        },
      );
      req.on("error", reject);
      req.end();
    });

    const [cfReq, tailnetReq] = await Promise.all([cfStreamReady, tailnetStreamReady]);
    try {
      // Advance clock past CF JWT exp (+61s): closeDead watchdog must terminate CF SSE only.
      deskClockMs += 61_000;
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 2000;
        const poll = () => {
          if (cfClosed) return resolve();
          if (Date.now() > deadline) return reject(new Error("CF SSE did not close after JWT exp"));
          setTimeout(poll, 25);
        };
        poll();
      });
      assert.equal(cfClosed, true);
      assert.match(cfBody, /"type":"signed-out"/);
      assert.equal(tailnetClosed, false);
    } finally {
      cfReq.destroy();
      tailnetReq.destroy();
      // Restore clock for subsequent tests in this suite.
      deskClockMs = Date.now();
    }
  });

  it("never lets optimus.warmdevs.com bypass CF Access via non-loopback peer IPs or Tailscale Serve", async () => {
    const validJwt = signRs256(key1, makeValidPayload(deskClockMs));

    // Non-loopback remoteAddress (even an allowed tailnet peer WITH a valid CF JWT!) -> 403.
    const nonLoopback = await invokeDirect(desk.handle, {
      url: "/api/chat",
      remoteAddress: "100.111.0.2",
      localAddress: "100.111.0.1",
      rawHeaders: ["Host", CF_HOST, "Cf-Access-Jwt-Assertion", validJwt],
    });
    assert.equal(nonLoopback.status, 403);

    // Loopback remoteAddress on non-loopback localAddress -> 403.
    const nonLoopbackListener = await invokeDirect(desk.handle, {
      url: "/api/chat",
      remoteAddress: "127.0.0.1",
      localAddress: "100.111.0.1",
      rawHeaders: ["Host", CF_HOST, "Cf-Access-Jwt-Assertion", validJwt],
    });
    assert.equal(nonLoopbackListener.status, 403);

    // Tailscale Serve (:4471) forwarding Host: optimus.warmdevs.com from allowed peer without JWT -> 403.
    const tailscaleNoJwt = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/api/chat",
      headers: [
        ["X-Forwarded-For", "100.111.0.2"],
        ["Tailscale-User-Login", "dread9ko@gmail.com"],
      ],
    });
    assert.equal(tailscaleNoJwt.status, 403);

    // Tailscale Serve (:4471) forwarding Host: optimus.warmdevs.com even WITH a valid JWT -> 403.
    const tailscaleWithJwt = await rawHttpRequest(port, {
      host: CF_HOST,
      path: "/api/chat",
      headers: [
        ["X-Forwarded-For", "100.111.0.2"],
        ["Tailscale-User-Login", "dread9ko@gmail.com"],
        ["Cf-Access-Jwt-Assertion", validJwt],
      ],
    });
    assert.equal(tailscaleWithJwt.status, 403);

    // IPv6 loopback (::1) with valid CF JWT -> passes CF gate (reaches 401 desk session gate).
    const ipv6Loopback = await invokeDirect(desk.handle, {
      url: "/api/chat",
      remoteAddress: "::1",
      localAddress: "::1",
      rawHeaders: ["Host", CF_HOST, "Cf-Access-Jwt-Assertion", validJwt],
    });
    assert.equal(ipv6Loopback.status, 401);
  });

  it("keeps tailnet :4471 working without CF Access header and rejects Cloudflare-proxied requests to it", async () => {
    // Allowed tailnet peer on :4471 with NO CF Access header -> 302 to /login.
    const tailnetOk = await rawHttpRequest(port, {
      host: TAILNET_HOST,
      path: "/",
      headers: [
        ["X-Forwarded-For", "100.111.0.2"],
        ["Tailscale-User-Login", "dread9ko@gmail.com"],
      ],
    });
    assert.equal(tailnetOk.status, 302);
    assert.equal(tailnetOk.headers.location, "/login");

    // Non-peer on :4471 -> 403.
    const stranger = await rawHttpRequest(port, {
      host: TAILNET_HOST,
      path: "/",
      headers: [["X-Forwarded-For", "100.111.0.99"]],
    });
    assert.equal(stranger.status, 403);

    // Cloudflare edge headers sent to tailnet origin -> 403.
    const cfOnTailnet = await rawHttpRequest(port, {
      host: TAILNET_HOST,
      path: "/",
      headers: [
        ["X-Forwarded-For", "100.111.0.2"],
        ["Cf-Ray", "abc123-WAW"],
      ],
    });
    assert.equal(cfOnTailnet.status, 403);
  });
});

describe("readConfig cloudflareAccess validation", () => {
  const baseConfig = {
    origins: [`https://${CF_HOST}`, `https://${TAILNET_HOST}`],
    listen: [
      ["100.111.0.1", 4470],
      ["127.0.0.1", 4470],
    ],
    peers: ["100.111.0.1"],
    environments: [],
    optimus: { environmentId: "", threadId: "" },
  };

  function withConfig(data: unknown, run: (dir: string) => void) {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "optimus-desk-cfg-"));
    try {
      NodeFS.writeFileSync(NodePath.join(dir, "config.json"), JSON.stringify(data));
      run(dir);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }

  it("accepts a valid cloudflareAccess block, IPv6 ::1 listen, and tailnet-only configs", () => {
    withConfig({ ...baseConfig, cloudflareAccess: baseCfConfig }, (dir) => {
      const cfg = readConfig(dir);
      assert.deepEqual(cfg.cloudflareAccess, baseCfConfig);
    });
    withConfig(
      {
        ...baseConfig,
        listen: [
          ["127.0.0.1", 4470],
          ["::1", 4470],
        ],
        cloudflareAccess: baseCfConfig,
      },
      (dir) => {
        const cfg = readConfig(dir);
        assert.deepEqual(cfg.listen, [
          ["127.0.0.1", 4470],
          ["::1", 4470],
        ]);
      },
    );
    withConfig(
      {
        ...baseConfig,
        listen: [["::1", 4470]],
        cloudflareAccess: baseCfConfig,
      },
      (dir) => {
        const cfg = readConfig(dir);
        assert.deepEqual(cfg.listen, [["::1", 4470]]);
      },
    );
    withConfig(
      {
        ...baseConfig,
        origins: [`https://${TAILNET_HOST}`],
      },
      (dir) => {
        const cfg = readConfig(dir);
        assert.equal(cfg.cloudflareAccess, undefined);
      },
    );
  });

  it("rejects misconfigured or missing cloudflareAccess blocks for non-tailnet origins", () => {
    const badCases: readonly [string, unknown][] = [
      ["non-tailnet origin without cloudflareAccess", baseConfig],
      [
        "second non-tailnet origin missing from cloudflareAccess.hosts",
        {
          ...baseConfig,
          origins: [`https://${CF_HOST}`, "https://other.warmdevs.com", `https://${TAILNET_HOST}`],
          cloudflareAccess: baseCfConfig,
        },
      ],
      [
        "empty allowedEmails",
        { ...baseConfig, cloudflareAccess: { ...baseCfConfig, allowedEmails: [] } },
      ],
      [
        "invalid email",
        { ...baseConfig, cloudflareAccess: { ...baseCfConfig, allowedEmails: ["not-an-email"] } },
      ],
      [
        "host not in origins",
        { ...baseConfig, cloudflareAccess: { ...baseCfConfig, hosts: ["other.warmdevs.com"] } },
      ],
      [
        "uppercase host",
        { ...baseConfig, cloudflareAccess: { ...baseCfConfig, hosts: ["OPTIMUS.warmdevs.com"] } },
      ],
      [
        "invalid teamName",
        { ...baseConfig, cloudflareAccess: { ...baseCfConfig, teamName: "bad/team" } },
      ],
      ["empty aud", { ...baseConfig, cloudflareAccess: { ...baseCfConfig, aud: "" } }],
      [
        "non-https jwksUrl",
        {
          ...baseConfig,
          cloudflareAccess: { ...baseCfConfig, jwksUrl: "http://example.com/certs" },
        },
      ],
      [
        "no loopback listen",
        { ...baseConfig, listen: [["100.111.0.1", 4470]], cloudflareAccess: baseCfConfig },
      ],
    ];
    for (const [label, data] of badCases) {
      withConfig(data, (dir) => {
        assert.throws(() => readConfig(dir), /config\.json:/, label);
      });
    }
  });
});
