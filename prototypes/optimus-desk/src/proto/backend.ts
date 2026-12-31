/// <reference types="node" />
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- plain Node dev proto backend, never bundled in production
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { withDeskCardStyle } from "../shared/cardHtml.ts";
import { readCardUpdate } from "../shared/protocol.ts";
import type { ActionResult, AnswerInput, Bridge, SendInput } from "../shared/protocol.ts";
import { openEvents, type Events } from "../server/events.ts";
import { startFakeBridge } from "../server/fakeBridge.ts";
import { ImageValidationError, MAX_ATTACH_BODY_BYTES, parseAttachments } from "../server/images.ts";
import { CARD_HEADERS } from "../server/replies.ts";
import { openSignIn, type SignIn } from "../server/signIn.ts";
import {
  appendCommentLog,
  newCommentId,
  parseCommentInput,
  saveCommentImages,
  threadMessage,
  type Comment,
  type DataMode,
} from "./comments.ts";
import { createDeliverer, type Deliverer } from "./deliver.ts";

const COOKIE = "__Host-optimus_desk";
const PROTO_BODY_MAX = 18 * 1024 * 1024;
const SMALL_BODY_MAX = 128 * 1024;

export interface LiveDeskTarget {
  readonly origin: string;
  readonly upstreamHost: string;
  readonly upstreamPort: number;
  readonly peers: readonly string[];
  readonly tailnetHost: string;
}

export interface DeskProtoOptions {
  readonly deskRoot: string;
  readonly repoRoot: string;
  readonly port: number;
  readonly tailnetPort?: number;
  readonly thread?: string;
  readonly initialDataMode?: DataMode;
  /** Explicit loopback-only open mode for isolated fake-data tests. Never allows live data. */
  readonly localOpenFake?: boolean;
  readonly scratchDir?: string;
  readonly stateDir?: string;
  readonly liveTarget?: LiveDeskTarget | null;
  readonly signIn?: SignIn;
  readonly deliverer?: Deliverer;
}

export function readLiveDeskTarget(stateDir: string): LiveDeskTarget | null {
  const file = NodePath.join(stateDir, "config.json");
  if (!NodeFS.existsSync(file)) return null;
  const raw = JSON.parse(NodeFS.readFileSync(file, "utf8")) as {
    origins?: string[];
    listen?: [string, number][];
    peers?: string[];
  };
  const origins = raw.origins ?? [];
  // A public origin (Cloudflare Access) may come first; the proto proxy is served on the tailnet
  // name by `tailscale serve`, so prefer the tailnet origin when one is configured.
  const origin =
    origins.find((candidate) => {
      try {
        return new URL(candidate).hostname.endsWith(".ts.net");
      } catch {
        return false;
      }
    }) ?? origins[0];
  if (!origin) return null;
  const parsedOrigin = new URL(origin);
  const loopback = raw.listen?.find(([host]) => host === "127.0.0.1") ?? raw.listen?.[0];
  if (!loopback) return null;
  return {
    origin: parsedOrigin.origin,
    upstreamHost: loopback[0],
    upstreamPort: loopback[1],
    peers: raw.peers ?? [],
    tailnetHost: parsedOrigin.hostname,
  };
}

export function tokenOf(req: NodeHttp.IncomingMessage): string | undefined {
  return req.headers.cookie
    ?.split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
}

export function peerOf(req: NodeHttp.IncomingMessage): string {
  const near = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  if (near !== "127.0.0.1" && near !== "::1") return near;
  const via = req.headers["x-forwarded-for"];
  return via === undefined ? near : String(via);
}

function sendJson(res: NodeHttp.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendText(
  res: NodeHttp.ServerResponse,
  status: number,
  body: string,
  type = "text/plain; charset=utf-8",
): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function refuse(res: NodeHttp.ServerResponse, status: number, error?: string): void {
  res.setHeader("Connection", "close");
  if (error !== undefined) return sendJson(res, status, { error });
  res.writeHead(status, { "Cache-Control": "no-store", "Content-Length": 0 });
  res.end();
}

async function readBytes(req: NodeHttp.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("payload too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(
  req: NodeHttp.IncomingMessage,
  limit = SMALL_BODY_MAX,
): Promise<Record<string, unknown>> {
  const bytes = await readBytes(req, limit);
  try {
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Handled below.
  }
  throw Object.assign(new Error("invalid json"), { status: 400 });
}

const PROTO_ICON =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#18181b"/>` +
  `<circle cx="16" cy="16" r="7" fill="none" stroke="#5fd38d" stroke-width="3"/></svg>`;

function hostDocument(hostScriptUrl: string): string {
  return (
    `<!doctype html><html lang="uk"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">` +
    `<title>Optimus Desk · Proto</title>` +
    `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(PROTO_ICON)}">` +
    `<script type="module" src="${hostScriptUrl}"></script>` +
    `</head><body></body></html>`
  );
}

function proxyToLive(
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  live: LiveDeskTarget,
  peer: string,
): void {
  const liveUrl = new URL(live.origin);
  const headers: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === "host" || lower === "connection" || lower === "x-forwarded-for") continue;
    headers[lower] = value;
  }
  headers.host = liveUrl.host;
  if (headers.origin !== undefined) headers.origin = liveUrl.origin;
  headers["x-forwarded-for"] = peer;

  const upstream = NodeHttp.request(
    {
      host: live.upstreamHost,
      port: live.upstreamPort,
      method: req.method,
      path: req.url ?? "/",
      headers,
    },
    (answer) => {
      const outHeaders: Record<string, string | string[]> = {};
      for (const [key, value] of Object.entries(answer.headers)) {
        if (value === undefined) continue;
        if (key.toLowerCase() === "connection") continue;
        outHeaders[key] = value;
      }
      const isSse = String(answer.headers["content-type"] ?? "").includes("text/event-stream");
      const isCardHtml =
        (req.url ?? "").startsWith("/card/") &&
        String(answer.headers["content-type"] ?? "").includes("text/html");
      if (isSse) {
        outHeaders["x-accel-buffering"] = "no";
        res.socket?.setNoDelay(true);
      }
      if (isCardHtml) {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => {
          const html = withDeskCardStyle(Buffer.concat(chunks).toString("utf8"));
          delete outHeaders["content-length"];
          res.writeHead(answer.statusCode ?? 502, outHeaders);
          res.end(html);
        });
        answer.on("error", () => {
          if (!res.headersSent) refuse(res, 502);
          else if (!res.destroyed) res.destroy();
        });
        return;
      }
      res.writeHead(answer.statusCode ?? 502, outHeaders);
      if (isSse) res.flushHeaders();
      answer.pipe(res);
      answer.on("error", () => {
        if (!res.destroyed) res.destroy();
      });
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) refuse(res, 502, "Живий Optimus Desk (:4470) не відповідає.");
    else if (!res.destroyed) res.destroy();
  });
  res.on("close", () => {
    if (!res.writableFinished) upstream.destroy();
  });
  req.pipe(upstream);
}

export function createDeskProtoController(options: DeskProtoOptions) {
  const stateDir =
    options.stateDir ??
    process.env.OPTIMUS_DESK_STATE ??
    NodePath.join(NodeOS.homedir(), ".local/state/optimus-desk");
  const live = options.liveTarget !== undefined ? options.liveTarget : readLiveDeskTarget(stateDir);
  const signIn = options.signIn ?? openSignIn(stateDir);
  const scratchDir =
    options.scratchDir ?? NodePath.join(options.repoRoot, ".scratch", "optimus-desk-proto");
  const logFile = NodePath.join(scratchDir, "comments.toml");
  const hostScriptUrl = `/@fs${NodePath.join(options.deskRoot, "src/proto/ui/host.ts")}`;
  const pickScriptUrl = `/@fs${NodePath.join(options.deskRoot, "src/proto/ui/pick.ts")}`;

  const allowedOrigins = new Map<string, string>([
    [`localhost:${options.port}`, `http://localhost:${options.port}`],
    [`127.0.0.1:${options.port}`, `http://127.0.0.1:${options.port}`],
  ]);
  if (live && options.tailnetPort) {
    allowedOrigins.set(
      `${live.tailnetHost}:${options.tailnetPort}`,
      `https://${live.tailnetHost}:${options.tailnetPort}`,
    );
  }
  const peers = new Set<string>(["127.0.0.1", "::1", ...(live?.peers ?? [])]);

  const deliverer = options.deliverer ?? createDeliverer({ thread: options.thread });

  let dataMode: DataMode = options.initialDataMode ?? (live ? "live" : "fake");
  if (dataMode === "live" && !live) dataMode = "fake";
  // localOpenFake is strictly limited to fake data on direct loopback.
  const localOpenFake = options.localOpenFake === true && dataMode === "fake";

  let fakeBridge: Bridge | null = null;
  let fakeEvents: Events | null = null;
  let fakePromise: Promise<{ bridge: Bridge; events: Events }> | null = null;

  async function ensureFake(): Promise<{ bridge: Bridge; events: Events }> {
    if (fakeBridge && fakeEvents) return { bridge: fakeBridge, events: fakeEvents };
    fakePromise ??= startFakeBridge().then((bridge) => {
      const events = openEvents(bridge);
      fakeBridge = bridge;
      fakeEvents = events;
      return { bridge, events };
    });
    return fakePromise;
  }

  async function resetFake(): Promise<void> {
    if (fakeEvents) fakeEvents.close();
    if (fakeBridge) await fakeBridge.close();
    fakeEvents = null;
    fakeBridge = null;
    fakePromise = null;
    await ensureFake();
  }

  const sseClients = new Set<NodeHttp.ServerResponse>();
  let todoText = "";
  const trackedComments: Array<{
    readonly id: string;
    readonly message: string;
    delivered: boolean;
  }> = [];

  function broadcast(event: string, data: unknown): void {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) client.write(chunk);
  }

  function validateAccess(req: NodeHttp.IncomingMessage) {
    const hosts = req.rawHeaders.filter((name, i) => i % 2 === 0 && /^host$/i.test(name));
    const host = hosts.length === 1 ? (req.headers.host ?? "") : "";
    const expectedOrigin = allowedOrigins.get(host);
    if (!expectedOrigin) return { ok: false as const, status: 421 };

    const near = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    const peer = peerOf(req);
    if (!peers.has(peer)) return { ok: false as const, status: 403 };

    const isDirectLoopback =
      (near === "127.0.0.1" || near === "::1") &&
      req.headers["x-forwarded-for"] === undefined &&
      (host === `localhost:${options.port}` || host === `127.0.0.1:${options.port}`);

    return { ok: true as const, expectedOrigin, peer, isDirectLoopback };
  }

  function authorizeUpgrade(req: NodeHttp.IncomingMessage): boolean {
    const access = validateAccess(req);
    if (!access.ok) return false;
    if (localOpenFake && access.isDirectLoopback) return true;
    return signIn.find(tokenOf(req)) !== null;
  }

  async function handleFakeApi(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    url: URL,
  ): Promise<void> {
    const { bridge, events } = await ensureFake();
    const path = url.pathname;
    if (req.method === "GET") {
      if (path === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Accel-Buffering": "no",
        });
        res.socket?.setNoDelay(true);
        res.flushHeaders();
        const close = events.add(res);
        res.on("close", close);
        return;
      }
      if (path === "/api/chat") {
        const before = url.searchParams.get("before");
        return sendJson(res, 200, await (before ? bridge.chatBefore(before) : bridge.chat()));
      }
      const icon = /^\/api\/project-icon\/([^/]+)\/([^/]+)$/.exec(path);
      if (icon) {
        if (!bridge.projectIcon) return refuse(res, 404);
        const asset = await bridge.projectIcon(
          decodeURIComponent(icon[1]!),
          decodeURIComponent(icon[2]!),
        );
        if (asset === null) return refuse(res, 404);
        res.writeHead(200, {
          "Content-Type": asset.contentType,
          "Content-Length": asset.bytes.byteLength,
          "Cache-Control": "private, max-age=86400",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(asset.bytes);
        return;
      }
      const card = /^\/card\/([^/]+)\/([^/]+)$/.exec(path);
      if (card) {
        const html = await bridge.cardPage(
          decodeURIComponent(card[1]!),
          decodeURIComponent(card[2]!),
        );
        if (html === null) return refuse(res, 404);
        res.writeHead(200, CARD_HEADERS);
        res.end(withDeskCardStyle(html));
        return;
      }
      return refuse(res, 404);
    }

    const allowsAttachments = path === "/api/chat/send" || path === "/api/cards/answer";
    const body = await readJson(req, allowsAttachments ? MAX_ATTACH_BODY_BYTES : SMALL_BODY_MAX);
    let result: ActionResult;
    if (path === "/api/cards/answer") {
      const attachments = parseAttachments(body.attachments);
      result = await bridge.answer({
        requestId: String(body.requestId ?? ""),
        key: String(body.key ?? ""),
        text: String(body.text ?? ""),
        ...(body.picks && typeof body.picks === "object"
          ? { picks: body.picks as NonNullable<AnswerInput["picks"]> }
          : {}),
        ...(attachments ? { attachments } : {}),
      });
      return sendJson(res, 200, result);
    }
    if (path === "/api/cards/done")
      return sendJson(res, 200, await bridge.done(String(body.key ?? "")));
    if (path === "/api/cards/seen")
      return sendJson(
        res,
        200,
        await bridge.updateCard(String(body.key ?? ""), { action: "seen" }),
      );
    if (path === "/api/cards/state") {
      const update = readCardUpdate(body);
      if (!update) return sendJson(res, 400, { error: "Invalid card update" });
      return sendJson(res, 200, await bridge.updateCard(String(body.key ?? ""), update));
    }
    if (path === "/api/chat/send") {
      const attachments = parseAttachments(body.attachments);
      result = await bridge.send({
        requestId: String(body.requestId ?? ""),
        text: String(body.text ?? ""),
        ...(attachments ? { attachments } : {}),
      } satisfies SendInput);
      return sendJson(res, 200, result);
    }
    return refuse(res, 404);
  }

  async function handleProtoEndpoint(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    url: URL,
  ): Promise<void> {
    const post = req.method === "POST";
    if (url.pathname === "/__proto/state" && req.method === "GET") {
      return sendJson(res, 200, {
        ok: true,
        thread: deliverer.thread,
        dataMode,
        canLive: live !== null && !localOpenFake,
        todoCount: todoText.split("\n").filter((line) => line.trim() !== "").length,
      });
    }
    if (url.pathname === "/__proto/events" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.socket?.setNoDelay(true);
      res.flushHeaders();
      res.write(`event: todo\ndata: ${JSON.stringify({ text: todoText })}\n\n`);
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }
    if (url.pathname === "/__proto/todo" && post) {
      todoText = (await readBytes(req, SMALL_BODY_MAX)).toString("utf8");
      broadcast("todo", { text: todoText });
      return sendText(res, 200, "ok\n");
    }
    if (url.pathname === "/__proto/notice" && post) {
      const text = (await readBytes(req, SMALL_BODY_MAX)).toString("utf8");
      const reload = url.searchParams.get("reload");
      broadcast("notice", {
        text,
        reload: reload === "1",
        host: reload === "host",
      });
      return sendText(res, 200, "ok\n");
    }
    if (url.pathname === "/__proto/data" && post) {
      const body = await readJson(req);
      const wanted = body.mode;
      if (wanted !== "live" && wanted !== "fake") {
        return sendJson(res, 400, { ok: false, error: "mode must be live or fake" });
      }
      if (wanted === "live" && (!live || localOpenFake)) {
        return sendJson(res, 400, { ok: false, error: "live desk is unavailable in this mode" });
      }
      dataMode = wanted;
      if (dataMode === "fake") await ensureFake();
      return sendJson(res, 200, { ok: true, dataMode });
    }
    if (url.pathname === "/__proto/data/reset" && post) {
      if (dataMode !== "fake") {
        return sendJson(res, 400, { ok: false, error: "reset is only available in fake mode" });
      }
      await resetFake();
      return sendJson(res, 200, { ok: true, dataMode });
    }
    if (url.pathname === "/__proto/comment" && post) {
      const raw = await readJson(req, PROTO_BODY_MAX);
      const parsed = parseCommentInput(raw);
      if (typeof parsed === "string") return sendJson(res, 400, { ok: false, error: parsed });
      const now = Date.now();
      const id = newCommentId(now);
      const imageFiles = await saveCommentImages(scratchDir, id, parsed.images ?? []);
      const { images: _dropped, ...rest } = parsed;
      const comment: Comment = {
        ...rest,
        id,
        at: new Date(now).toISOString(),
        ...(imageFiles.length > 0 ? { imageFiles } : {}),
      };
      const relativeLog = NodePath.relative(options.repoRoot, logFile);
      const message = threadMessage(comment, relativeLog);
      const delivery = await deliverer.deliver(message);
      trackedComments.push({ id, message, delivered: delivery.delivered });
      if (trackedComments.length > 200) trackedComments.shift();
      await appendCommentLog(logFile, comment, delivery);
      console.info(
        `[desk-proto] ${id} ${delivery.delivered ? "sent to thread" : `log only (${delivery.error ?? "no thread"})`}`,
      );
      return sendJson(res, 200, {
        ok: true,
        id,
        commentId: id,
        delivered: delivery.delivered,
        thread: delivery.thread,
        ...(delivery.error ? { error: delivery.error } : {}),
      });
    }
    if (url.pathname === "/__proto/comment/retry" && post) {
      const body: Record<string, unknown> = await readJson(req).catch(() => ({}));
      const wantedId = typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined;
      const target = wantedId
        ? trackedComments.find((entry) => entry.id === wantedId)
        : [...trackedComments].reverse().find((entry) => !entry.delivered);
      if (!target) {
        return sendJson(res, 404, {
          ok: false,
          delivered: false,
          thread: deliverer.thread,
          error: wantedId ? `comment ${wantedId} not found` : "no undelivered comment to retry",
        });
      }
      const delivery = await deliverer.deliver(target.message);
      if (delivery.delivered) target.delivered = true;
      return sendJson(res, 200, {
        ok: true,
        id: target.id,
        commentId: target.id,
        delivered: delivery.delivered,
        thread: delivery.thread,
        ...(delivery.error ? { error: delivery.error } : {}),
      });
    }
    return refuse(res, 404);
  }

  /** Connect middleware mounted BEFORE Vite transforms. */
  async function middleware(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    next: (err?: unknown) => void,
  ): Promise<void> {
    const url = new URL(req.url ?? "/", "http://proto.local");
    const path = url.pathname;
    const isGet = req.method === "GET" || req.method === "HEAD";

    if (path === "/healthz" && isGet) {
      return sendText(res, 200, "ok");
    }

    const access = validateAccess(req);
    if (!access.ok) return refuse(res, access.status);
    const { expectedOrigin, peer, isDirectLoopback } = access;

    // Direct loopback CLI shortcuts for agent workflow (`curl localhost:4472/__proto/todo` & `/notice`).
    const isLoopbackCli =
      isDirectLoopback &&
      (path === "/__proto/todo" ||
        path === "/__proto/notice" ||
        path === "/__proto/state" ||
        path === "/__proto/events");

    if (req.method === "POST" && !isLoopbackCli) {
      const site = req.headers["sec-fetch-site"];
      if (req.headers.origin !== expectedOrigin) return refuse(res, 403);
      if (site !== undefined && site !== "same-origin") return refuse(res, 403);
    }

    // Unauthenticated login endpoints proxy straight to live :4470 (which owns login + login assets).
    if (live && !localOpenFake && (path === "/login" || path === "/api/login")) {
      return proxyToLive(req, res, live, peer);
    }

    // Session auth check (never bypassed on tailnet, and never bypassed for live data).
    const authenticated =
      isLoopbackCli || (localOpenFake && isDirectLoopback) || signIn.find(tokenOf(req)) !== null;

    if (!authenticated) {
      // Allow live :4470 to serve ONLY its login page static assets (/theme.js, /favicon.svg, /icon-192.png, /assets/*)
      // while :4470 itself refuses every non-login asset with 401/302!
      if (
        live &&
        isGet &&
        (path === "/theme.js" ||
          path === "/favicon.svg" ||
          path === "/icon-192.png" ||
          path.startsWith("/assets/"))
      ) {
        return proxyToLive(req, res, live, peer);
      }
      if (
        !isGet ||
        path.startsWith("/api/") ||
        path.startsWith("/card/") ||
        path.startsWith("/__proto/")
      ) {
        return refuse(res, 401);
      }
      if (
        path === "/" &&
        req.headers["sec-fetch-site"] === "cross-site" &&
        url.search !== "?again"
      ) {
        return sendText(
          res,
          200,
          '<!doctype html><meta http-equiv="refresh" content="0;url=/?again">',
          "text/html; charset=utf-8",
        );
      }
      res.writeHead(302, { Location: "/login", "Cache-Control": "no-store", "Content-Length": 0 });
      res.end();
      return;
    }

    if (path.startsWith("/__proto/")) {
      return await handleProtoEndpoint(req, res, url);
    }

    if (path.startsWith("/api/") || path.startsWith("/card/")) {
      if (dataMode === "fake") return await handleFakeApi(req, res, url);
      if (!live) return refuse(res, 502, "Живий Optimus Desk не налаштовано.");
      return proxyToLive(req, res, live, peer);
    }

    if (path === "/" && isGet && url.search === "?again") {
      res.writeHead(302, { Location: "/", "Cache-Control": "no-store", "Content-Length": 0 });
      res.end();
      return;
    }

    // Top-level document request gets the Proto Host Shell (frame + feedback bar), unless ?proto=app|bare.
    const protoParam = url.searchParams.get("proto");
    const isDocument =
      isGet &&
      path === "/" &&
      protoParam !== "app" &&
      protoParam !== "bare" &&
      (req.headers["sec-fetch-dest"] === "document" ||
        (req.headers["sec-fetch-dest"] === undefined &&
          String(req.headers.accept ?? "").includes("text/html")));
    if (isDocument) {
      return sendText(res, 200, hostDocument(hostScriptUrl), "text/html; charset=utf-8");
    }

    next();
  }

  function handleRequest(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    next: (err?: unknown) => void,
  ): void {
    middleware(req, res, next).catch((error: unknown) => {
      if (res.headersSent) {
        if (!res.destroyed) res.destroy();
        return;
      }
      if (error instanceof ImageValidationError) {
        return sendJson(res, error.status, { error: error.publicMessage });
      }
      const status =
        typeof error === "object" && error !== null && "status" in error
          ? Number((error as { status: unknown }).status)
          : 500;
      if (status >= 500) console.error("[desk-proto] request error:", error);
      refuse(res, Number.isInteger(status) ? status : 500);
    });
  }

  async function close(): Promise<void> {
    deliverer.kill();
    for (const client of sseClients) client.end();
    sseClients.clear();
    if (fakeEvents) fakeEvents.close();
    if (fakeBridge) await fakeBridge.close();
  }

  return {
    pickScriptUrl,
    authorizeUpgrade,
    handleRequest,
    close,
    plugin() {
      return {
        name: "optimus-desk:proto",
        enforce: "pre" as const,
        apply: "serve" as const,
        configureServer(server: {
          middlewares: { use: (fn: typeof handleRequest) => void };
          httpServer: NodeHttp.Server | null;
        }) {
          server.middlewares.use(handleRequest);
          server.httpServer?.once("close", () => {
            void close();
          });
        },
        transformIndexHtml(html: string) {
          return html.replace(
            "</head>",
            `  <script type="module" src="${pickScriptUrl}"></script>\n  </head>`,
          );
        },
      };
    },
  };
}
