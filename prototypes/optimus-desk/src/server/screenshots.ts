// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- a plain Node program, with no Effect runtime
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";

import type { DeskImageMimeType } from "../shared/protocol.ts";
import { isLoopbackAddress } from "./cfAccess.ts";
import {
  detectImageMimeType,
  IMAGE_EXT_BY_MIME,
  ImageValidationError,
  sanitizeFileName,
} from "./images.ts";
import { API_HEADERS, brief, json, refuse } from "./replies.ts";

export const DEFAULT_SCREENSHOT_TTL_MS = 15 * 60 * 1000;
export const MIN_SCREENSHOT_TTL_MS = 10_000;
export const MAX_SCREENSHOT_TTL_MS = 60 * 60 * 1000;
export const MAX_SCREENSHOT_INGEST_BYTES = 12 * 1024 * 1024;
export const MIN_SCREENSHOT_TOKEN_LEN = 24;

const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const MAX_INFLIGHT_INGESTS = 2;
const AUTH_FAILURES_PER_MINUTE = 20;

export interface LatestScreenshot {
  readonly id: string;
  readonly name: string;
  readonly mimeType: DeskImageMimeType;
  readonly bytes: Buffer;
  readonly sizeBytes: number;
  readonly uploadedAtMs: number;
  readonly expiresAtMs: number;
  readonly arrivalOrder: number;
  readonly capturedAtMs?: number | undefined;
}

export interface PutScreenshotResult {
  readonly stored: boolean;
  readonly screenshot: LatestScreenshot;
}

export interface LatestScreenshotStore {
  nextArrivalOrder(): number;
  put(input: {
    readonly bytes: Buffer;
    readonly declaredMimeType?: string | undefined;
    readonly name?: string | undefined;
    readonly arrivalOrder?: number | undefined;
    readonly capturedAtMs?: number | undefined;
  }): PutScreenshotResult;
  get(): LatestScreenshot | null;
  clear(): void;
}

function normalizeDeclaredMime(raw: string | undefined): string {
  const bare = raw?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return bare === "image/jpg" ? "image/jpeg" : bare;
}

function parseCapturedAtMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  if (/^\d{10,16}$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isSafeInteger(num)) return undefined;
    // Accept both seconds (10 digits) and milliseconds (13+ digits).
    return trimmed.length <= 10 ? num * 1000 : num;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Keeps at most one recent screenshot in RAM and drops it once its TTL expires. */
export function createLatestScreenshotStore(options?: {
  readonly ttlMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}): LatestScreenshotStore {
  const ttlMs = options?.ttlMs ?? DEFAULT_SCREENSHOT_TTL_MS;
  const now = options?.now ?? (() => Date.now());
  let current: LatestScreenshot | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let sequence = 0;

  const clearTimer = () => {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
  };

  const clear = () => {
    clearTimer();
    current = null;
  };

  const get = (): LatestScreenshot | null => {
    if (current === null) return null;
    if (now() >= current.expiresAtMs) {
      clear();
      return null;
    }
    return current;
  };

  const nextArrivalOrder = () => {
    sequence += 1;
    return sequence;
  };

  const put: LatestScreenshotStore["put"] = ({
    bytes,
    declaredMimeType,
    name,
    arrivalOrder,
    capturedAtMs,
  }) => {
    if (bytes.length === 0) {
      throw new ImageValidationError(400, "Порожнє зображення.");
    }
    if (bytes.length > MAX_SCREENSHOT_INGEST_BYTES) {
      throw new ImageValidationError(413, "Скріншот завеликий (максимум 12 МБ).");
    }
    const detected = detectImageMimeType(bytes);
    if (detected === null) {
      throw new ImageValidationError(415, "Підтримуються лише зображення PNG, JPEG, GIF або WebP.");
    }
    const declared = normalizeDeclaredMime(declaredMimeType);
    if (
      declared !== "" &&
      declared !== "application/octet-stream" &&
      declared !== "binary/octet-stream" &&
      declared !== detected
    ) {
      throw new ImageValidationError(415, "Тип зображення не збігається з вмістом.");
    }

    const order = arrivalOrder ?? nextArrivalOrder();
    const existing = get();
    if (existing !== null) {
      if (capturedAtMs !== undefined && existing.capturedAtMs !== undefined) {
        if (
          capturedAtMs < existing.capturedAtMs ||
          (capturedAtMs === existing.capturedAtMs && order < existing.arrivalOrder)
        ) {
          return { stored: false, screenshot: existing };
        }
      } else if (order < existing.arrivalOrder) {
        return { stored: false, screenshot: existing };
      }
    }

    const uploadedAtMs = now();
    const expiresAtMs = uploadedAtMs + ttlMs;
    const fallbackName = `screenshot.${IMAGE_EXT_BY_MIME[detected]}`;
    const entry: LatestScreenshot = {
      id: NodeCrypto.randomUUID(),
      name: sanitizeFileName(name, fallbackName, 120),
      mimeType: detected,
      bytes: Buffer.from(bytes),
      sizeBytes: bytes.length,
      uploadedAtMs,
      expiresAtMs,
      arrivalOrder: order,
      ...(capturedAtMs !== undefined ? { capturedAtMs } : {}),
    };
    clearTimer();
    current = entry;
    expiryTimer = setTimeout(() => {
      if (current?.id === entry.id) clear();
    }, ttlMs);
    expiryTimer.unref();
    return { stored: true, screenshot: entry };
  };

  return { nextArrivalOrder, put, get, clear };
}

function sha256(value: string): Buffer {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest();
}

interface ExtractedScreenshotBody {
  readonly bytes: Buffer;
  readonly declaredMimeType?: string | undefined;
  readonly name?: string | undefined;
  readonly capturedAtMs?: number | undefined;
}

const CRLF2 = Buffer.from("\r\n\r\n");
const LF2 = Buffer.from("\n\n");

function parseMultipartBoundary(contentType: string): string | null {
  const match = /;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2] ?? "").trim();
  return boundary.length > 0 && boundary.length <= 200 ? boundary : null;
}

function decodeDispositionFilename(header: string): string | undefined {
  const star = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      // Fall through to plain filename.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;\r\n]+))/i.exec(header);
  return (plain?.[1] ?? plain?.[2])?.trim() || undefined;
}

function isLineEndOrClosing(body: Buffer, at: number): "crlf" | "lf" | "close" | null {
  if (body[at] === 0x0d && body[at + 1] === 0x0a) return "crlf";
  if (body[at] === 0x0a) return "lf";
  if (body[at] === 0x2d && body[at + 1] === 0x2d) {
    let end = at + 2;
    while (end < body.length && (body[end] === 0x20 || body[end] === 0x09)) end += 1;
    if (
      end === body.length ||
      body[end] === 0x0a ||
      (body[end] === 0x0d && body[end + 1] === 0x0a)
    ) {
      return "close";
    }
  }
  return null;
}

/** Finds the next RFC 2046 boundary line starting at a line boundary and ending with CRLF/LF/`--`. */
function findNextBoundaryLine(
  body: Buffer,
  marker: Buffer,
  from: number,
  allowAtStart: boolean,
): {
  readonly lineStart: number;
  readonly contentEnd: number;
  readonly afterMarker: number;
  readonly kind: "crlf" | "lf" | "close";
} | null {
  let pos = from;
  while (pos <= body.length - marker.length) {
    const idx = body.indexOf(marker, pos);
    if (idx < 0) return null;
    let contentEnd = idx;
    let validStart = false;
    if (allowAtStart && idx === 0) {
      validStart = true;
    } else if (idx >= 2 && body[idx - 2] === 0x0d && body[idx - 1] === 0x0a) {
      validStart = true;
      contentEnd = idx - 2;
    } else if (idx >= 1 && body[idx - 1] === 0x0a) {
      validStart = true;
      contentEnd = idx - 1;
    }
    const afterMarker = idx + marker.length;
    const kind = validStart ? isLineEndOrClosing(body, afterMarker) : null;
    if (kind !== null) {
      return { lineStart: idx, contentEnd, afterMarker, kind };
    }
    pos = idx + 1;
  }
  return null;
}

function extractMultipartFile(body: Buffer, contentType: string): ExtractedScreenshotBody {
  const boundary = parseMultipartBoundary(contentType);
  if (boundary === null) {
    throw new ImageValidationError(400, "Відсутній boundary для multipart.");
  }
  const marker = Buffer.from(`--${boundary}`);
  const first = findNextBoundaryLine(body, marker, 0, true);
  if (first === null || first.kind === "close") {
    throw new ImageValidationError(400, "Некоректний multipart-запит.");
  }

  let current = first;
  let sawClosing = false;
  let capturedAtMs: number | undefined;
  let chosen: ExtractedScreenshotBody | null = null;
  let fallback: ExtractedScreenshotBody | null = null;

  while (current.kind !== "close") {
    const partStart = current.afterMarker + (current.kind === "crlf" ? 2 : 1);
    const next = findNextBoundaryLine(body, marker, partStart, false);
    if (next === null) break;
    if (next.kind === "close") sawClosing = true;

    const partEnd = next.contentEnd;
    const crlfSplit = body.indexOf(CRLF2, partStart);
    const lfSplit = body.indexOf(LF2, partStart);
    let headerSplit = -1;
    let sepLen = 0;
    if (crlfSplit >= 0 && crlfSplit < partEnd && (lfSplit < 0 || crlfSplit < lfSplit)) {
      headerSplit = crlfSplit;
      sepLen = 4;
    } else if (lfSplit >= 0 && lfSplit < partEnd) {
      headerSplit = lfSplit;
      sepLen = 2;
    }

    if (headerSplit >= 0) {
      const headerText = body.subarray(partStart, headerSplit).toString("utf8");
      const content = body.subarray(headerSplit + sepLen, partEnd);
      let disposition = "";
      let partType: string | undefined;
      for (const line of headerText.split(/\r?\n/)) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        const key = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (key === "content-disposition") disposition = value;
        else if (key === "content-type") partType = value;
      }
      const fieldMatch = /\bname\s*=\s*(?:"([^"]*)"|([^;\r\n]+))/i.exec(disposition);
      const fieldName = (fieldMatch?.[1] ?? fieldMatch?.[2])?.trim();
      const filename = decodeDispositionFilename(disposition);
      if (filename !== undefined && content.length > 0 && chosen === null) {
        chosen = { bytes: content, declaredMimeType: partType, name: filename };
      } else if (
        filename === undefined &&
        (fieldName === "capturedAt" || fieldName === "captured_at" || fieldName === "timestamp")
      ) {
        capturedAtMs ??= parseCapturedAtMs(content.toString("utf8"));
      } else if (
        chosen === null &&
        fallback === null &&
        content.length > 0 &&
        detectImageMimeType(content) !== null
      ) {
        fallback = { bytes: content, declaredMimeType: partType };
      }
    }
    current = next;
  }

  if (!sawClosing) {
    throw new ImageValidationError(400, "Некоректний або обрізаний multipart-запит.");
  }
  const picked = chosen ?? fallback;
  if (picked === null) {
    throw new ImageValidationError(400, "У multipart-запиті немає файлу зображення.");
  }
  return {
    ...picked,
    ...(capturedAtMs !== undefined ? { capturedAtMs } : {}),
  };
}

async function readLimitedBytes(req: NodeHttp.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      throw new ImageValidationError(413, "Скріншот завеликий (максимум 12 МБ).");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function serveLatestScreenshot(
  res: NodeHttp.ServerResponse,
  store?: LatestScreenshotStore,
): void {
  const latest = store?.get() ?? null;
  if (latest === null) {
    res.writeHead(204, { ...API_HEADERS, "Content-Length": 0 });
    res.end();
    return;
  }
  res.writeHead(200, {
    ...API_HEADERS,
    "Content-Type": latest.mimeType,
    "Content-Length": latest.sizeBytes,
    "X-Screenshot-Id": latest.id,
    "X-Screenshot-Name": encodeURIComponent(latest.name.toWellFormed()),
    "X-Screenshot-Uploaded-At": new Date(latest.uploadedAtMs).toISOString(),
    "X-Screenshot-Expires-At": new Date(latest.expiresAtMs).toISOString(),
  });
  res.end(latest.bytes);
}

export interface ScreenshotIngestOptions {
  readonly token: string;
  readonly now?: (() => number) | undefined;
}

/**
 * Isolated loopback-only HTTP handler (behind `tailscale serve`) for Pixel auto-push.
 * Only exposes `GET /health` and bearer-authenticated `POST /screenshot`; never reaches `/desk-bridge/*`.
 */
export function openScreenshotIngest(
  store: LatestScreenshotStore,
  options: ScreenshotIngestOptions,
) {
  const trimmed = options.token.trim();
  if (trimmed.length < MIN_SCREENSHOT_TOKEN_LEN) {
    throw new Error(`screenshot ingest token must be at least ${MIN_SCREENSHOT_TOKEN_LEN} chars`);
  }
  const expectedHash = sha256(trimmed);
  const now = options.now ?? (() => Date.now());
  const failures: number[] = [];
  let inflight = 0;

  const isAuthorized = (req: NodeHttp.IncomingMessage): boolean => {
    const raw = req.headers.authorization;
    if (typeof raw !== "string") return false;
    const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
    if (!match?.[1]) return false;
    const candidate = match[1].trim();
    if (candidate === "") return false;
    return NodeCrypto.timingSafeEqual(sha256(candidate), expectedHash);
  };

  const handle = (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => {
    void (async () => {
      if (
        !isLoopbackAddress(req.socket.remoteAddress) ||
        !isLoopbackAddress(req.socket.localAddress)
      ) {
        return refuse(res, 403);
      }
      if (req.headers.origin !== undefined) return refuse(res, 403);

      const [path = "", query = ""] = (req.url ?? "").split(/\?(.*)/s, 2);
      if (path === "/health" && req.method === "GET") {
        return json(res, 200, { ok: true });
      }
      if (path !== "/screenshot") return refuse(res, 404);
      if (req.method !== "POST") return refuse(res, 405);

      if (!isAuthorized(req)) {
        const currentMs = now();
        while (failures[0] !== undefined && currentMs - failures[0] > 60_000) failures.shift();
        if (failures.length >= AUTH_FAILURES_PER_MINUTE) {
          return refuse(res, 429, "Забагато невдалих спроб авторизації.");
        }
        failures.push(currentMs);
        res.setHeader("WWW-Authenticate", 'Bearer realm="optimus-desk-screenshot"');
        return refuse(res, 401, "Потрібен дійсний Bearer-токен.");
      }

      if (inflight >= MAX_INFLIGHT_INGESTS) {
        return refuse(res, 429, "Забагато одночасних завантажень.");
      }

      const contentType = (req.headers["content-type"] ?? "").trim();
      const lowerType = contentType.toLowerCase();
      const isMultipart = lowerType.startsWith("multipart/form-data");
      const bareType = normalizeDeclaredMime(contentType);
      const allowedRawType =
        bareType === "" ||
        bareType === "application/octet-stream" ||
        bareType === "binary/octet-stream" ||
        bareType === "image/png" ||
        bareType === "image/jpeg" ||
        bareType === "image/webp" ||
        bareType === "image/gif";
      if (!isMultipart && !allowedRawType) {
        return refuse(
          res,
          415,
          "Підтримуються лише зображення PNG, JPEG, GIF, WebP або multipart.",
        );
      }

      const bodyLimit = isMultipart
        ? MAX_SCREENSHOT_INGEST_BYTES + MULTIPART_OVERHEAD_BYTES
        : MAX_SCREENSHOT_INGEST_BYTES;
      const rawLength = req.headers["content-length"];
      if (rawLength !== undefined) {
        if (!/^\d+$/.test(rawLength.trim())) return refuse(res, 400);
        if (Number(rawLength.trim()) > bodyLimit) {
          return refuse(res, 413, "Скріншот завеликий (максимум 12 МБ).");
        }
      }

      // Fix arrival order before reading the body so an older slow upload cannot overwrite a newer fast upload.
      const arrivalOrder = store.nextArrivalOrder();
      inflight += 1;
      try {
        const rawBody = await readLimitedBytes(req, bodyLimit);
        const params = new URLSearchParams(query);
        const headerName =
          typeof req.headers["x-filename"] === "string" ? req.headers["x-filename"] : undefined;
        const queryName = params.get("name") ?? undefined;
        const headerCapturedAt =
          typeof req.headers["x-screenshot-captured-at"] === "string"
            ? req.headers["x-screenshot-captured-at"]
            : undefined;
        const queryCapturedAt = params.get("capturedAt") ?? undefined;
        const parsedCapturedAt = parseCapturedAtMs(queryCapturedAt ?? headerCapturedAt);

        let extracted: ExtractedScreenshotBody;
        if (isMultipart) {
          extracted = extractMultipartFile(rawBody, contentType);
          if (!extracted.name && (queryName || headerName)) {
            extracted = { ...extracted, name: queryName ?? headerName };
          }
          if (extracted.capturedAtMs === undefined && parsedCapturedAt !== undefined) {
            extracted = { ...extracted, capturedAtMs: parsedCapturedAt };
          }
        } else {
          extracted = {
            bytes: rawBody,
            declaredMimeType: bareType || undefined,
            name: queryName ?? headerName,
            ...(parsedCapturedAt !== undefined ? { capturedAtMs: parsedCapturedAt } : {}),
          };
        }
        const { stored, screenshot: saved } = store.put({
          ...extracted,
          arrivalOrder,
        });
        return json(res, 200, {
          ok: true,
          ...(stored ? {} : { stale: true }),
          id: saved.id,
          name: saved.name,
          mimeType: saved.mimeType,
          sizeBytes: saved.sizeBytes,
          uploadedAt: new Date(saved.uploadedAtMs).toISOString(),
          expiresAt: new Date(saved.expiresAtMs).toISOString(),
        });
      } finally {
        inflight -= 1;
      }
    })().catch((error: unknown) => {
      if (!(error instanceof ImageValidationError) && !req.destroyed) {
        console.error("screenshot ingest failed:", brief(error));
      }
      if (res.headersSent) return void res.destroy();
      if (error instanceof ImageValidationError) {
        return json(res, error.status, { error: error.publicMessage });
      }
      return refuse(res, 500);
    });
  };

  return {
    handle,
    close() {
      store.clear();
    },
  };
}

export interface StartedScreenshotIngest {
  readonly server: NodeHttp.Server;
  readonly close: () => void;
}

/**
 * Starts the optional loopback screenshot ingest server without ever crashing the main bridge
 * if the token file is missing/unreadable or the ingest port is occupied.
 */
export async function startScreenshotIngestServer(
  store: LatestScreenshotStore,
  config: { readonly host: "127.0.0.1"; readonly port: number; readonly tokenFile: string },
  log: Pick<Console, "log" | "error"> = console,
): Promise<StartedScreenshotIngest | null> {
  let token: string;
  try {
    token = NodeFS.readFileSync(config.tokenFile, "utf8").trim();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      log.log(`screenshot ingest disabled: token file missing (${config.tokenFile})`);
    } else {
      log.error(
        `screenshot ingest disabled: cannot read token file (${config.tokenFile}): ${brief(error)}`,
      );
    }
    return null;
  }
  if (token.length < MIN_SCREENSHOT_TOKEN_LEN) {
    log.error(
      `screenshot ingest disabled: token in ${config.tokenFile} is shorter than ${MIN_SCREENSHOT_TOKEN_LEN} chars`,
    );
    return null;
  }

  const ingest = openScreenshotIngest(store, { token });
  const server = NodeHttp.createServer((req, res) => ingest.handle(req, res));
  server.headersTimeout = 10_000;
  server.maxConnections = 20;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 15_000;

  return await new Promise<StartedScreenshotIngest | null>((resolve) => {
    let settled = false;
    const onStartupError = (error: NodeJS.ErrnoException) => {
      if (settled) {
        log.error(`screenshot ingest server error: ${error.code ?? error.message}`);
        return;
      }
      settled = true;
      log.error(
        `screenshot ingest disabled: cannot listen on ${config.host}:${config.port}: ${error.code ?? error.message}`,
      );
      ingest.close();
      try {
        server.close();
      } catch {
        // Ignore close errors after listen failure.
      }
      resolve(null);
    };
    server.on("error", onStartupError);
    server.listen(config.port, config.host, () => {
      if (settled) return;
      settled = true;
      log.log(`screenshot ingest listens on ${config.host}:${config.port}`);
      resolve({
        server,
        close() {
          ingest.close();
          server.close();
          server.closeAllConnections();
        },
      });
    });
  });
}
