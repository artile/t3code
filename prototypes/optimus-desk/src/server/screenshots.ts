// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- a plain Node program, with no Effect runtime
import * as NodeCrypto from "node:crypto";
import type * as NodeHttp from "node:http";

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
const CRLF2 = Buffer.from("\r\n\r\n");

export interface LatestScreenshot {
  readonly id: string;
  readonly name: string;
  readonly mimeType: DeskImageMimeType;
  readonly bytes: Buffer;
  readonly sizeBytes: number;
  readonly uploadedAtMs: number;
  readonly expiresAtMs: number;
}

export interface LatestScreenshotStore {
  put(input: {
    readonly bytes: Buffer;
    readonly declaredMimeType?: string | undefined;
    readonly name?: string | undefined;
  }): LatestScreenshot;
  get(): LatestScreenshot | null;
  clear(): void;
}

function normalizeDeclaredMime(raw: string | undefined): string {
  const bare = raw?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return bare === "image/jpg" ? "image/jpeg" : bare;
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

  const put: LatestScreenshotStore["put"] = ({ bytes, declaredMimeType, name }) => {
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
    };
    clearTimer();
    current = entry;
    expiryTimer = setTimeout(() => {
      if (current?.id === entry.id) clear();
    }, ttlMs);
    expiryTimer.unref();
    return entry;
  };

  return { put, get, clear };
}

function sha256(value: string): Buffer {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest();
}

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

interface ExtractedScreenshotBody {
  readonly bytes: Buffer;
  readonly declaredMimeType?: string | undefined;
  readonly name?: string | undefined;
}

function extractMultipartFile(body: Buffer, boundary: string): ExtractedScreenshotBody {
  const marker = Buffer.from(`--${boundary}`);
  let cursor = body.indexOf(marker);
  if (cursor < 0) {
    throw new ImageValidationError(400, "Некоректний multipart-запит.");
  }

  let fallbackPart: ExtractedScreenshotBody | null = null;
  while (cursor >= 0) {
    const afterMarker = cursor + marker.length;
    if (body[afterMarker] === 0x2d && body[afterMarker + 1] === 0x2d) break;
    const partStart =
      body[afterMarker] === 0x0d && body[afterMarker + 1] === 0x0a
        ? afterMarker + 2
        : body[afterMarker] === 0x0a
          ? afterMarker + 1
          : -1;
    if (partStart < 0) break;

    const nextCursor = body.indexOf(marker, partStart);
    if (nextCursor < 0) break;
    let partEnd = nextCursor;
    if (partEnd >= 2 && body[partEnd - 2] === 0x0d && body[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    } else if (partEnd >= 1 && body[partEnd - 1] === 0x0a) {
      partEnd -= 1;
    }

    const headerSplit = body.indexOf(CRLF2, partStart);
    if (headerSplit >= 0 && headerSplit < partEnd) {
      const headerText = body.subarray(partStart, headerSplit).toString("utf8");
      const content = body.subarray(headerSplit + CRLF2.length, partEnd);
      let disposition = "";
      let partType: string | undefined;
      for (const line of headerText.split("\r\n")) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        const key = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (key === "content-disposition") disposition = value;
        else if (key === "content-type") partType = value;
      }
      const filename = decodeDispositionFilename(disposition);
      if (filename !== undefined && content.length > 0) {
        return { bytes: content, declaredMimeType: partType, name: filename };
      }
      if (fallbackPart === null && content.length > 0 && detectImageMimeType(content) !== null) {
        fallbackPart = { bytes: content, declaredMimeType: partType };
      }
    }
    cursor = nextCursor;
  }

  if (fallbackPart !== null) return fallbackPart;
  throw new ImageValidationError(400, "У multipart-запиті немає файлу зображення.");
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
    "X-Screenshot-Name": encodeURIComponent(latest.name),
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

      inflight += 1;
      try {
        const rawBody = await readLimitedBytes(req, bodyLimit);
        const params = new URLSearchParams(query);
        const headerName =
          typeof req.headers["x-filename"] === "string" ? req.headers["x-filename"] : undefined;
        const queryName = params.get("name") ?? undefined;
        let extracted: ExtractedScreenshotBody;
        if (isMultipart) {
          const boundary = parseMultipartBoundary(contentType);
          if (boundary === null) return refuse(res, 400, "Відсутній boundary для multipart.");
          extracted = extractMultipartFile(rawBody, boundary);
          if (!extracted.name && (queryName || headerName)) {
            extracted = { ...extracted, name: queryName ?? headerName };
          }
        } else {
          extracted = {
            bytes: rawBody,
            declaredMimeType: bareType || undefined,
            name: queryName ?? headerName,
          };
        }
        const saved = store.put(extracted);
        return json(res, 200, {
          ok: true,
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
