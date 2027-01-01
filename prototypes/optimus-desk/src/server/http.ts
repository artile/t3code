// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/extends-native-error -- a plain Node program, with no Effect runtime
import * as NodeFS from "node:fs";
import type * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import { withDeskCardStyle } from "../shared/cardHtml.ts";
import { readCardUpdate } from "../shared/protocol.ts";
import type {
  ActionResult,
  AnswerInput,
  Bridge,
  ReopenCardInput,
  ReplyThreadInput,
  SendInput,
} from "../shared/protocol.ts";
import { serveBridgeRead } from "./bridgeSocket.ts";
import {
  createCfAccessVerifier,
  hasCloudflareEdgeHeaders,
  isLoopbackAddress,
  type CfAccessVerifier,
} from "./cfAccess.ts";
import { FAKE, OPEN, type DeskConfig, type HeadlessBridgeConfig } from "./config.ts";
import type { Events } from "./events.ts";
import {
  acquireAttachBodySlot,
  acquireFileUploadSlot,
  ImageValidationError,
  MAX_ATTACH_BODY_BYTES,
  MAX_FILE_BYTES,
  normalizeUploadMimeType,
  parseAttachments,
  sanitizeFileName,
} from "./images.ts";
import { WEB } from "./paths.ts";
import type { PushService } from "./push.ts";
import {
  API_HEADERS,
  brief,
  CARD_HEADERS,
  json,
  LOGIN_HEADERS,
  PAGE_HEADERS,
  refuse,
} from "./replies.ts";
import { type LatestScreenshotStore, serveLatestScreenshot } from "./screenshots.ts";
import { SESSION_LIFE, type SignIn } from "./signIn.ts";
import {
  acquireTranscribeSlot,
  MAX_AUDIO_BYTES,
  parseAudioContentType,
  STT_BUSY_MESSAGE,
  SttError,
  transcribeAudio,
} from "./stt.ts";
import { toVoice } from "./voice.ts";

const COOKIE = "__Host-optimus_desk";
const BODY_LIMIT = 128_000;
const TEXT_LIMIT = 20_000;
const FAILURES_PER_MINUTE = 20;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};

const cookieOf = (token: string, seconds: number) =>
  `${COOKIE}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`;
const tokenOf = (req: NodeHttp.IncomingMessage) =>
  req.headers.cookie
    ?.split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);

/** Tailscale Serve comes from loopback and writes the peer itself, over what a client sent. */
function peerOf(req: NodeHttp.IncomingMessage): string {
  const near = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  if (near !== "127.0.0.1") return near;
  const via = req.headers["x-forwarded-for"];
  return via === undefined ? near : String(via);
}

/** Every file by its exact URL path, so that no request path ever reaches the disk. */
function filesOf(dir: string): ReadonlyMap<string, string> {
  try {
    return new Map(
      NodeFS.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.endsWith(".map"))
        .map((entry) => {
          const path = NodePath.join(entry.parentPath, entry.name);
          return ["/" + encodeURI(path.slice(dir.length + 1)), path];
        }),
    );
  } catch {
    return new Map();
  }
}

/** The sign-in page and what it names, and what that names: all that a stranger may load. */
function filesOfLogin(files: ReadonlyMap<string, string>): ReadonlySet<string> {
  const found = new Set(files.has("/login.html") ? ["/login.html"] : []);
  for (const url of found) {
    if (!/\.(html|js|css)$/.test(url)) continue;
    const content = NodeFS.readFileSync(files.get(url)!, "utf8");
    for (const other of files.keys())
      if (!other.endsWith(".html") && content.includes(NodePath.basename(other))) found.add(other);
  }
  return found;
}

class Refusal extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`refused ${status}`);
    this.status = status;
  }
}

async function readBytes(req: NodeHttp.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Refusal(413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readBody(req: NodeHttp.IncomingMessage, limit: number) {
  const bytes = await readBytes(req, limit);
  try {
    const body: unknown = JSON.parse(bytes.toString("utf8"));
    if (typeof body === "object" && body !== null && !Array.isArray(body))
      return body as Record<string, unknown>;
  } catch {
    // Not JSON: refused below.
  }
  throw new Refusal(400);
}

const text = (value: unknown, limit: number): string => {
  if (typeof value !== "string" || value.trim() === "" || value.length > limit)
    throw new Refusal(400);
  return value;
};
const requestId = (value: unknown): string => {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value))
    throw new Refusal(400);
  return value;
};
function picksOf(value: unknown): AnswerInput["picks"] {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Refusal(400);
  const entries = Object.entries(value).map(([question, pick]) => {
    const { options, text: own } = (pick ?? {}) as Record<string, unknown>;
    if (!Array.isArray(options) || !options.every((option) => typeof option === "string"))
      throw new Refusal(400);
    if (typeof own !== "string" || own.length > TEXT_LIMIT) throw new Refusal(400);
    return [question, { options, text: own }] as const;
  });
  return Object.fromEntries(entries);
}
function answerOf(body: Record<string, unknown>): AnswerInput {
  const picks = picksOf(body.picks);
  const attachments = parseAttachments(body.attachments);
  // A plain card may carry its whole answer in the picks, and a page card may send only photos.
  const own =
    (picks || attachments !== undefined) && body.text === "" ? "" : text(body.text, TEXT_LIMIT);
  const input = { requestId: requestId(body.requestId), key: text(body.key, 500), text: own };
  return {
    ...input,
    ...(picks ? { picks } : {}),
    ...(attachments ? { attachments } : {}),
  };
}
function sendOf(body: Record<string, unknown>): SendInput {
  const attachments = parseAttachments(body.attachments);
  const own = attachments !== undefined && body.text === "" ? "" : text(body.text, TEXT_LIMIT);
  return {
    requestId: requestId(body.requestId),
    text: own,
    ...(attachments ? { attachments } : {}),
  };
}
function replyThreadOf(body: Record<string, unknown>): ReplyThreadInput {
  const attachments = parseAttachments(body.attachments);
  const own = attachments !== undefined && body.text === "" ? "" : text(body.text, TEXT_LIMIT);
  return {
    requestId: requestId(body.requestId),
    environmentId: text(body.environmentId, 200),
    threadId: text(body.threadId, 200),
    text: own,
    ...(attachments ? { attachments } : {}),
  };
}
function reopenCardOf(body: Record<string, unknown>): ReopenCardInput {
  const visitedAt = text(body.visitedAt, 100);
  if (Number.isNaN(Date.parse(visitedAt))) throw new Refusal(400);
  return {
    environmentId: text(body.environmentId, 200),
    threadId: text(body.threadId, 200),
    cardId: text(body.cardId, 300),
    visitedAt,
  };
}

export interface DeskOptions {
  readonly cfAccess?: CfAccessVerifier;
  readonly now?: () => number;
  readonly push?: PushService;
  readonly screenshots?: LatestScreenshotStore;
}

const BRIDGE_PREFIX = "/desk-bridge/";

function decodedSegment(part: string): string {
  try {
    const value = decodeURIComponent(part);
    if (/^[\w:.-]{1,300}$/.test(value) && !value.includes("..")) return value;
  } catch {
    // Refused below.
  }
  throw new Refusal(404);
}

function startEventsStream(res: NodeHttp.ServerResponse, events: Events) {
  res.writeHead(200, {
    ...API_HEADERS,
    "Content-Type": "text/event-stream; charset=utf-8",
    "X-Accel-Buffering": "no",
  });
  res.socket?.setNoDelay(true);
  return events.add(res);
}

async function serveChatResponse(res: NodeHttp.ServerResponse, bridge: Bridge, query: string) {
  const before = new URLSearchParams(query).get("before");
  if (before !== null && before.length > 1000) return refuse(res, 400);
  return json(res, 200, await (before ? bridge.chatBefore(before) : bridge.chat()));
}

async function serveCardResponse(
  res: NodeHttp.ServerResponse,
  bridge: Bridge,
  card: RegExpExecArray,
) {
  const [environment, page] = [card[1], card[2]].map((part) => decodedSegment(part!));
  const html = await bridge.cardPage(environment!, page!);
  if (html === null) return refuse(res, 404);
  res.writeHead(200, CARD_HEADERS);
  return res.end(withDeskCardStyle(html));
}

const PROJECT_ICON_ROUTE = /^\/api\/project-icon\/([^/]+)\/([^/]+)$/;

async function serveProjectIconResponse(
  res: NodeHttp.ServerResponse,
  bridge: Bridge,
  match: RegExpExecArray,
) {
  if (!bridge.projectIcon) return refuse(res, 404);
  const [environment, projectId] = [match[1], match[2]].map((part) => decodedSegment(part!));
  const asset = await bridge.projectIcon(environment!, projectId!);
  if (asset === null) return refuse(res, 404);
  const isSvg = asset.contentType.toLowerCase().includes("svg");
  res.writeHead(200, {
    "Content-Type": asset.contentType,
    "Content-Length": asset.bytes.byteLength,
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...(isSvg ? { "Content-Security-Policy": "default-src 'none'; sandbox" } : {}),
  });
  return res.end(asset.bytes);
}

async function uploadFileAttachment(
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  query: string,
  bridge: Bridge,
  isLive: () => boolean,
) {
  if (!bridge.uploadFile) {
    return refuse(res, 501, "Завантаження файлів не підтримується на цьому сервері.");
  }
  const rawLength = req.headers["content-length"];
  if (rawLength === undefined || !/^\d+$/.test(rawLength.trim())) {
    return refuse(res, 400, "Потрібен точний розмір файлу (Content-Length).");
  }
  const sizeBytes = Number(rawLength.trim());
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    return refuse(res, 400, "Файл порожній.");
  }
  if (sizeBytes > MAX_FILE_BYTES) {
    return refuse(res, 413, "Файл завеликий (максимум 50 МБ).");
  }
  const releaseSlot = acquireFileUploadSlot();
  if (releaseSlot === null) {
    return refuse(res, 429, "Забагато одночасних завантажень. Зачекай кілька секунд.");
  }
  try {
    if (!isLive()) return refuse(res, 401);
    const params = new URLSearchParams(query);
    const name = sanitizeFileName(params.get("name"), "file.bin");
    const mimeType = normalizeUploadMimeType(params.get("mimeType") ?? req.headers["content-type"]);
    const rawEnv = params.get("environmentId")?.trim();
    const environmentId = rawEnv && /^[\w.-]{1,128}$/.test(rawEnv) ? rawEnv : undefined;
    req.setTimeout(300_000);
    const result = await bridge.uploadFile({
      ...(environmentId ? { environmentId } : {}),
      name,
      mimeType,
      sizeBytes,
      body: req,
    });
    if (!isLive()) return refuse(res, 401);
    if (result.ok) return json(res, 200, result.attachment);
    return json(res, result.reason === "offline" ? 503 : 400, { error: result.message });
  } catch (error) {
    if (error instanceof Refusal || error instanceof ImageValidationError) throw error;
    console.error("file upload failed:", brief(error));
    return json(res, 502, { error: "Не вдалося завантажити файл у T3." });
  } finally {
    releaseSlot();
  }
}

async function postBridgeJson(
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  path: string,
  bridge: Bridge,
  isLive: () => boolean,
  local?: (body: Record<string, unknown>) => Promise<void>,
) {
  const act = async (run: () => Promise<ActionResult>) => {
    try {
      json(res, 200, await run());
    } catch (error) {
      if (error instanceof Refusal || error instanceof ImageValidationError) throw error;
      console.error("the bridge failed:", brief(error));
      json(res, 500, {
        ok: false,
        reason: "offline",
        message: "Збій на сервері. Перевір у T3, чи дійшла відповідь.",
      } satisfies ActionResult);
    }
  };

  const allowsAttachments =
    path === "/api/chat/send" || path === "/api/cards/answer" || path === "/api/threads/reply";
  const bodyLimit = allowsAttachments ? MAX_ATTACH_BODY_BYTES : BODY_LIMIT;
  const rawLength = req.headers["content-length"];
  if (rawLength !== undefined) {
    if (!/^\d+$/.test(rawLength.trim())) return refuse(res, 400);
    if (Number(rawLength) > bodyLimit) return refuse(res, 413);
  }
  const needsLargeSlot =
    allowsAttachments && (rawLength === undefined || Number(rawLength) > BODY_LIMIT);
  const releaseLargeSlot = needsLargeSlot ? acquireAttachBodySlot() : () => {};
  if (releaseLargeSlot === null)
    return refuse(res, 429, "Забагато одночасних завантажень. Зачекай кілька секунд.");
  try {
    const body = await readBody(req, bodyLimit);
    if (!isLive()) return refuse(res, 401);
    if (path === "/api/cards/answer") return await act(() => bridge.answer(answerOf(body)));
    if (path === "/api/cards/done") return await act(() => bridge.done(text(body.key, 500)));
    if (path === "/api/cards/seen")
      return await act(() => bridge.updateCard(text(body.key, 500), { action: "seen" }));
    if (path === "/api/cards/state") {
      const update = readCardUpdate(body);
      if (!update) throw new Refusal(400);
      return await act(() => bridge.updateCard(text(body.key, 500), update));
    }
    if (path === "/api/cards/reopen") return await act(() => bridge.reopen(reopenCardOf(body)));
    if (path === "/api/chat/send") return await act(() => bridge.send(sendOf(body)));
    if (path === "/api/threads/reply")
      return await act(() => bridge.replyThread(replyThreadOf(body)));
    if (local) return await local(body);
    return refuse(res, 404);
  } finally {
    releaseLargeSlot();
  }
}

function withErrorHandling(
  handler: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => Promise<void>,
) {
  return (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => {
    handler(req, res).catch((error: unknown) => {
      if (!(error instanceof Refusal) && !(error instanceof ImageValidationError) && !req.destroyed)
        console.error("a request failed:", brief(error));
      if (res.headersSent) return void res.destroy();
      if (error instanceof ImageValidationError)
        return json(res, error.status, { error: error.publicMessage });
      refuse(res, error instanceof Refusal ? error.status : 500);
    });
  };
}

const MAX_SNAPSHOT_CHARS = 256 * 1024;

async function serveFleet(res: NodeHttp.ServerResponse, path?: string) {
  const disabled = () => json(res, 404, { ok: false, reason: "bridge-fleet-not-enabled" });
  const invalid = () => json(res, 502, { ok: false, reason: "snapshot-invalid" });
  if (!path) return disabled();
  try {
    // The inclusive end reads one extra byte to detect overflow even if the file grows.
    const chunks: Buffer[] = [];
    for await (const chunk of NodeFS.createReadStream(path, { end: MAX_SNAPSHOT_CHARS })) {
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length > MAX_SNAPSHOT_CHARS) return invalid();
    const snapshot: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (
      snapshot === null ||
      typeof snapshot !== "object" ||
      Array.isArray(snapshot) ||
      !("machines" in snapshot) ||
      !Array.isArray(snapshot.machines)
    )
      return invalid();
    return json(res, 200, snapshot);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? disabled() : invalid();
  }
}

/** Loopback-only headless bridge behind the Cloudflare Tunnel (`/desk-bridge/*`). */
export function openHeadlessBridge(
  bridge: Bridge,
  events: Events,
  options: Pick<HeadlessBridgeConfig, "fleetStatusPath"> & {
    readonly screenshots?: LatestScreenshotStore;
  } = {},
) {
  const handle = withErrorHandling(async (req, res) => {
    if (!isLoopbackAddress(req.socket.remoteAddress) || !isLoopbackAddress(req.socket.localAddress))
      return refuse(res, 403);
    const [raw = "", query = ""] = (req.url ?? "").split(/\?(.*)/s, 2);
    if (!raw.startsWith(BRIDGE_PREFIX)) return refuse(res, 404);
    const path = raw.slice(BRIDGE_PREFIX.length - 1);
    if (req.method === "POST") {
      if (req.headers.origin !== undefined) return refuse(res, 403);
      if (path === "/api/attachments/upload") {
        await uploadFileAttachment(req, res, query, bridge, () => true);
        return;
      }
      if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? ""))
        return refuse(res, 415);
      await postBridgeJson(req, res, path, bridge, () => true);
      return;
    }
    if (req.method !== "GET") return refuse(res, 405);
    if (path === "/health") return json(res, 200, { ok: true });
    if (path === "/api/fleet") return await serveFleet(res, options.fleetStatusPath);
    if (path === "/api/events") {
      startEventsStream(res, events);
      return;
    }
    if (path === "/api/chat") {
      await serveChatResponse(res, bridge, query);
      return;
    }
    if (path === "/api/skills") return json(res, 200, bridge.skills());
    if (path === "/api/screenshots/latest") return serveLatestScreenshot(res, options.screenshots);
    const icon = PROJECT_ICON_ROUTE.exec(path);
    if (icon) {
      await serveProjectIconResponse(res, bridge, icon);
      return;
    }
    const card = /^\/card\/([^/]+)\/([^/]+)$/.exec(path);
    if (card) {
      await serveCardResponse(res, bridge, card);
      return;
    }
    serveBridgeRead(bridge, res, path, query);
  });
  return {
    handle,
    close() {},
  };
}

interface HeldConnection {
  readonly close: () => void;
  readonly expiresAtMs?: number;
}

export function openDesk(
  config: DeskConfig,
  bridge: Bridge,
  signIn: SignIn,
  events: Events,
  options?: DeskOptions,
) {
  const originOf = new Map(config.origins.map((origin) => [new URL(origin).host, origin]));
  const peers = new Set(["127.0.0.1", ...config.peers]);
  const listenIps = new Set(["127.0.0.1", "::1", ...config.listen.map(([ip]) => ip)]);
  const isDirectHealthHost = (host: string): boolean => {
    if (host === "") return false;
    try {
      const hostname = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "");
      return listenIps.has(hostname);
    } catch {
      return false;
    }
  };
  const cfAccess =
    options?.cfAccess ??
    (config.cloudflareAccess ? createCfAccessVerifier(config.cloudflareAccess) : null);
  const now = options?.now ?? (() => Date.now());
  const push = options?.push ?? null;
  let web = filesOf(WEB);
  let open = filesOfLogin(web);
  /** What stays open for a session: event streams and calls to the voice. */
  const held = new Map<string, Set<HeldConnection>>();
  const cfExpiry = new WeakMap<NodeHttp.ServerResponse, number>();
  const failures: number[] = [];

  const hold = (session: string, res: NodeHttp.ServerResponse, close: () => void) => {
    const expiresAtMs = cfExpiry.get(res);
    const entry: HeldConnection = expiresAtMs === undefined ? { close } : { close, expiresAtMs };
    const mine = held.get(session) ?? new Set<HeldConnection>();
    held.set(session, mine.add(entry));
    res.on("close", () => {
      mine.delete(entry);
      if (mine.size === 0 && held.get(session) === mine) held.delete(session);
    });
  };
  /** Asked again after a body has come in: he may have signed that device out meanwhile. */
  const isLive = (session: string) => OPEN || session.startsWith("cf:") || signIn.isLive(session);
  const closeDead = () => {
    const current = now();
    for (const [session, entries] of held) {
      if (!isLive(session)) {
        held.delete(session);
        entries.forEach((entry) => entry.close());
        continue;
      }
      for (const entry of entries) {
        if (entry.expiresAtMs !== undefined && current >= entry.expiresAtMs) {
          entries.delete(entry);
          entry.close();
        }
      }
      if (entries.size === 0 && held.get(session) === entries) held.delete(session);
    }
  };
  const watch = setInterval(closeDead, 250);
  const renewal = setInterval(() => held.forEach((_, session) => signIn.renew(session)), 600_000);

  const file = (
    res: NodeHttp.ServerResponse,
    path: string | undefined,
    headers: Readonly<Record<string, string>>,
  ) => {
    if (path === undefined) return refuse(res, 404);
    const data = NodeFS.readFileSync(path);
    res.writeHead(200, {
      ...headers,
      "Content-Type": TYPES[NodePath.extname(path)] ?? "application/octet-stream",
      "Content-Length": data.length,
    });
    res.end(data);
  };

  /** Names under /assets carry a hash of the content, so a phone loads them once. */
  const asset = (res: NodeHttp.ServerResponse, path: string) =>
    file(res, path.endsWith(".html") ? undefined : web.get(path), {
      ...PAGE_HEADERS,
      ...(path === "/sw.js" ? { "Service-Worker-Allowed": "/" } : {}),
      ...(path.startsWith("/assets/") && web.has(path)
        ? { "Cache-Control": "private, max-age=31536000, immutable" }
        : {}),
    });

  const postLogin = async (
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    origin: string,
  ) => {
    const { code } = await readBody(req, 1000);
    // A right code always passes: the limit slows guessing and cannot lock its owner out.
    const session = signIn.signIn(code, origin, req.headers["user-agent"] ?? "");
    if (session === null) {
      const now = Date.now();
      while (failures[0] !== undefined && now - failures[0] > 60_000) failures.shift();
      if (failures.length >= FAILURES_PER_MINUTE) return refuse(res, 429);
      failures.push(now);
      console.error(new Date(now).toISOString(), "a sign-in was refused, from", peerOf(req));
      return refuse(res, 403);
    }
    res.writeHead(204, {
      ...API_HEADERS,
      "Set-Cookie": cookieOf(session.token, SESSION_LIFE / 1000),
    });
    res.end();
  };

  const handle = async (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => {
    const [path = "", query = ""] = (req.url ?? "").split(/\?(.*)/s, 2);
    const get = req.method === "GET";
    const hosts = req.rawHeaders.filter((name, at) => at % 2 === 0 && /^host$/i.test(name));
    const host = hosts.length === 1 ? (req.headers.host ?? "").toLowerCase() : "";
    if (
      path === "/healthz" &&
      get &&
      isDirectHealthHost(host) &&
      !hasCloudflareEdgeHeaders(req) &&
      ((req.headers["x-forwarded-for"] === undefined &&
        isLoopbackAddress(req.socket.remoteAddress)) ||
        peers.has(peerOf(req)))
    ) {
      res.writeHead(200, { ...API_HEADERS, "Content-Type": "text/plain" });
      return res.end("ok");
    }
    const origin = host !== "" ? originOf.get(host) : undefined;
    if (origin === undefined) return refuse(res, 421);
    let cfSessionId: string | null = null;
    if (cfAccess?.isProtectedHost(host)) {
      const verified = await cfAccess.verifyRequest(req);
      if (!verified.ok) {
        console.error(new Date().toISOString(), "cf-access refused:", verified.reason);
        return refuse(res, 403);
      }
      cfExpiry.set(res, verified.expiresAtMs);
      cfSessionId = `cf:${verified.email}`;
    } else {
      if (cfAccess !== null && hasCloudflareEdgeHeaders(req)) return refuse(res, 403);
      if (!peers.has(peerOf(req))) return refuse(res, 403);
    }
    if (path === "/healthz" && get) {
      res.writeHead(200, { ...API_HEADERS, "Content-Type": "text/plain" });
      return res.end("ok");
    }
    if (!path.startsWith("/")) return refuse(res, 400);
    if (!get && req.method !== "POST") return refuse(res, 405);

    if (path === "/share" && (get || req.method === "POST")) {
      res.writeHead(get ? 302 : 303, { ...API_HEADERS, Location: "/#chat", "Content-Length": 0 });
      return res.end();
    }

    const site = req.headers["sec-fetch-site"];
    if (!get) {
      if (req.headers.origin !== origin) return refuse(res, 403);
      if (site !== undefined && site !== "same-origin") return refuse(res, 403);
      const ctype = req.headers["content-type"] ?? "";
      const allowedType =
        path === "/api/transcribe"
          ? parseAudioContentType(ctype) !== null
          : path === "/api/attachments/upload"
            ? true
            : /^application\/json(; ?charset=utf-8)?$/i.test(ctype);
      if (!allowedType) return refuse(res, 415);
      if (path === "/api/login") return await postLogin(req, res, origin);
    }
    if (FAKE) {
      web = filesOf(WEB);
      open = filesOfLogin(web);
    }
    if (get && path === "/login") {
      if (cfSessionId !== null) {
        res.writeHead(302, { ...API_HEADERS, Location: "/", "Content-Length": 0 });
        return res.end();
      }
      return file(res, web.get("/login.html"), LOGIN_HEADERS);
    }
    if (get && open.has(path)) return asset(res, path);

    const token = tokenOf(req);
    const session =
      cfSessionId !== null ? { id: cfSessionId } : OPEN ? { id: "open" } : signIn.find(token);
    if (session === null) {
      if (!get || /^\/(api|card)(\/|$)/.test(path)) return refuse(res, 401);
      // A link from another site comes without the strict cookie; the page's own next step has it.
      if (path === "/" && site === "cross-site" && query !== "again") {
        res.writeHead(200, { ...LOGIN_HEADERS, "Content-Type": "text/html; charset=utf-8" });
        return res.end('<!doctype html><meta http-equiv="refresh" content="0;url=/?again">');
      }
      res.writeHead(302, { ...API_HEADERS, Location: "/login", "Content-Length": 0 });
      return res.end();
    }
    if (!OPEN && cfSessionId === null) signIn.renew(session.id);

    if (!get) {
      if (path === "/api/transcribe") return await transcribe(req, res, session.id);
      if (path === "/api/attachments/upload")
        return await uploadFileAttachment(req, res, query, bridge, () => isLive(session.id));
      if (path.startsWith("/api/voice/")) return await voice(req, res, path, query, session.id);
      return await postBridgeJson(
        req,
        res,
        path,
        bridge,
        () => isLive(session.id),
        async (body) => {
          if (path === "/api/push/subscribe") {
            if (!push) return refuse(res, 503);
            const result = push.subscribe(body, req.headers["user-agent"] ?? "");
            if (!result.ok) return refuse(res, 400, "Некоректна push-підписка.");
            return json(res, 200, result);
          }
          if (path === "/api/push/unsubscribe") {
            if (!push) return refuse(res, 503);
            return json(res, 200, push.unsubscribe(body.endpoint));
          }
          if (path === "/api/push/test") {
            if (!push) return refuse(res, 503);
            return json(res, 200, await push.sendTest(body.endpoint));
          }
          if (path === "/api/logout") {
            if (cfSessionId === null) signIn.revoke(session.id);
            res.writeHead(204, { ...API_HEADERS, "Set-Cookie": cookieOf("", 0) });
            res.end();
            return closeDead();
          }
          return refuse(res, 404);
        },
      );
    }

    if (path.startsWith("/api/")) {
      // A card's frame is same-site, so its requests may carry the cookie. Its origin is opaque.
      if (site !== undefined && site !== "same-origin") return refuse(res, 403);
      if (path === "/api/events") {
        res.writeHead(200, {
          ...API_HEADERS,
          "Content-Type": "text/event-stream; charset=utf-8",
          "X-Accel-Buffering": "no",
        });
        res.socket?.setNoDelay(true);
        return hold(session.id, res, events.add(res));
      }
      if (path === "/api/chat") {
        const before = new URLSearchParams(query).get("before");
        if (before !== null && before.length > 1000) return refuse(res, 400);
        return json(res, 200, await (before ? bridge.chatBefore(before) : bridge.chat()));
      }
      if (path === "/api/skills") return json(res, 200, bridge.skills());
      if (path === "/api/screenshots/latest")
        return serveLatestScreenshot(res, options?.screenshots);
      const icon = PROJECT_ICON_ROUTE.exec(path);
      if (icon) return await serveProjectIconResponse(res, bridge, icon);
      if (path === "/api/push/config") {
        if (!push) return refuse(res, 503);
        const endpoint = new URLSearchParams(query).get("endpoint");
        return json(res, 200, {
          publicKey: push.publicKey(),
          count: push.count(),
          ...(endpoint ? { hasEndpoint: push.hasEndpoint(endpoint) } : {}),
        });
      }
      if (path.startsWith("/api/voice/")) return await voice(req, res, path, query, session.id);
      return refuse(res, 404);
    }

    const card = /^\/card\/([^/]+)\/([^/]+)$/.exec(path);
    if (card) {
      const framed = site === "same-origin" && req.headers["sec-fetch-dest"] === "iframe";
      const opened = site === "none" && req.headers["sec-fetch-dest"] === "document";
      if (!framed && !opened) return refuse(res, 403);
      return await serveCardResponse(res, bridge, card);
    }

    if (path === "/proto/splash" || path === "/proto/splash/") {
      return file(res, web.get("/proto/splash/index.html"), PAGE_HEADERS);
    }
    if (path !== "/") return asset(res, path);
    if (query === "again") {
      res.writeHead(302, { ...API_HEADERS, Location: "/", "Content-Length": 0 });
      return res.end();
    }
    // The page load is what keeps the cookie of a used session young.
    if (token !== undefined && !OPEN && cfSessionId === null)
      res.setHeader("Set-Cookie", cookieOf(token, SESSION_LIFE / 1000));
    if (process.env.OPTIMUS_DESK_BATCH_APPROVALS === "1") {
      const indexPath = web.get("/index.html");
      if (indexPath === undefined) return refuse(res, 404);
      const html = NodeFS.readFileSync(indexPath, "utf8").replace(
        "</head>",
        '<meta name="desk-batch-approvals" content="1"></head>',
      );
      const bytes = Buffer.from(html, "utf8");
      res.writeHead(200, {
        ...PAGE_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": bytes.length,
      });
      return res.end(bytes);
    }
    return file(res, web.get("/index.html"), PAGE_HEADERS);
  };

  const transcribe = async (
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    session: string,
  ) => {
    const rawLength = req.headers["content-length"];
    if (rawLength !== undefined) {
      if (!/^\d+$/.test(rawLength.trim())) return refuse(res, 400);
      const declared = Number(rawLength);
      if (declared === 0) return refuse(res, 400, "Запис порожній. Спробуй записати ще раз.");
      if (declared > MAX_AUDIO_BYTES) return refuse(res, 413, "Аудіофайл завеликий.");
    }
    const releaseSlot = acquireTranscribeSlot();
    if (releaseSlot === null) return refuse(res, 429, STT_BUSY_MESSAGE);

    let revoked = false;
    const controller = new AbortController();
    hold(session, res, () => {
      revoked = true;
      controller.abort();
      if (!res.writableEnded && !res.destroyed) {
        if (!res.headersSent) refuse(res, 401);
        else res.destroy();
      }
      req.destroy();
    });
    res.on("close", () => {
      if (!res.writableFinished) controller.abort();
    });
    try {
      const bytes = await readBytes(req, MAX_AUDIO_BYTES);
      if (revoked || !isLive(session)) {
        if (!res.headersSent && !res.destroyed) refuse(res, 401);
        return;
      }
      const result = await transcribeAudio(bytes, req.headers["content-type"], controller.signal, {
        slotReserved: true,
      });
      if (revoked || !isLive(session)) {
        if (!res.headersSent && !res.destroyed) refuse(res, 401);
        return;
      }
      if (!res.writableEnded && !res.destroyed) json(res, 200, result);
    } catch (error) {
      if (res.writableEnded || res.destroyed) return;
      if (revoked || !isLive(session)) {
        if (!res.headersSent) refuse(res, 401);
        else res.destroy();
        return;
      }
      if (error instanceof Refusal) throw error;
      if (error instanceof SttError) {
        if (error.status === 499) {
          res.destroy();
          return;
        }
        if (error.status >= 500) console.error("transcription failed:", brief(error));
        return json(res, error.status, { error: error.publicMessage });
      }
      console.error("transcription failed:", brief(error));
      return json(res, 502, { error: "Сервіс розпізнавання на MacBook зараз недоступний." });
    } finally {
      releaseSlot();
    }
  };

  const voice = async (
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    path: string,
    query: string,
    session: string,
  ) => {
    const own = path.slice("/api/voice".length);
    if (!/^(\/[\w-][\w.-]*)+$/.test(own)) return refuse(res, 404);
    hold(session, res, () => res.destroy());
    const body = req.method === "POST" ? await readBytes(req, BODY_LIMIT) : null;
    if (!isLive(session)) return refuse(res, 401);
    toVoice(res, query === "" ? own : `${own}?${query}`, body);
  };

  return {
    handle(req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) {
      handle(req, res).catch((error: unknown) => {
        if (
          !(error instanceof Refusal) &&
          !(error instanceof ImageValidationError) &&
          !req.destroyed
        )
          console.error("a request failed:", brief(error));
        if (res.headersSent) return void res.destroy();
        if (error instanceof ImageValidationError)
          return json(res, error.status, { error: error.publicMessage });
        refuse(res, error instanceof Refusal ? error.status : 500);
      });
    },
    close() {
      clearInterval(watch);
      clearInterval(renewal);
      held.forEach((entries) => entries.forEach((entry) => entry.close()));
    },
  };
}
