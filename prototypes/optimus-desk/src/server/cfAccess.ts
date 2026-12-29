// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch -- a plain Node program, with no Effect runtime
import * as NodeCrypto from "node:crypto";
import type * as NodeHttp from "node:http";

import type { CloudflareAccessConfig } from "./config.ts";

const MAX_JWT_BYTES = 16_384;
const DEFAULT_CACHE_TTL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_MIN_REFRESH_INTERVAL_MS = 30_000;
const DEFAULT_FETCH_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_JWKS_BYTES = 256 * 1024;
const DEFAULT_NBF_LEEWAY_SEC = 0;
const MIN_RSA_MODULUS_BITS = 2048;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const CF_JWT_HEADER_RE = /^cf-access-jwt-assertion$/i;
const COOKIE_HEADER_RE = /^cookie$/i;
const CF_AUTH_COOKIE = "CF_Authorization";

export type CfAccessResult =
  | {
      readonly ok: true;
      readonly email: string;
      readonly source: "header" | "cookie";
      readonly expiresAtMs: number;
    }
  | { readonly ok: false; readonly reason: string };

export type CfAccessTokenResult =
  | { readonly ok: true; readonly email: string; readonly expiresAtMs: number }
  | { readonly ok: false; readonly reason: string };

export interface CfAccessVerifier {
  isProtectedHost(host: string): boolean;
  verifyRequest(req: NodeHttp.IncomingMessage): Promise<CfAccessResult>;
  verifyToken(token: string): Promise<CfAccessTokenResult>;
}

export interface CfAccessVerifierOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly cacheTtlMs?: number;
  readonly minRefreshIntervalMs?: number;
  readonly fetchTimeoutMs?: number;
  readonly maxJwksBytes?: number;
  readonly nbfLeewaySec?: number;
}

/** True only for IPv4 or IPv6 loopback (including IPv4-mapped IPv6 loopback). */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.replace(/^::ffff:/i, "");
  return normalized === "127.0.0.1" || normalized === "::1";
}

/** Tailscale Serve injects identity headers on tailnet requests; Cloudflare Access never does. */
export function hasTailscaleHeaders(req: NodeHttp.IncomingMessage): boolean {
  return (
    req.headers["tailscale-user-login"] !== undefined ||
    req.headers["tailscale-user-name"] !== undefined ||
    req.headers["tailscale-caps"] !== undefined
  );
}

/** Cloudflare edge injects these on tunneled requests; Tailscale Serve never does. */
export function hasCloudflareEdgeHeaders(req: NodeHttp.IncomingMessage): boolean {
  return req.headers["cf-connecting-ip"] !== undefined || req.headers["cf-ray"] !== undefined;
}

function rawHeaderValues(req: NodeHttp.IncomingMessage, pattern: RegExp): string[] {
  const values: string[] = [];
  if (Array.isArray(req.rawHeaders) && req.rawHeaders.length > 0) {
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      if (name !== undefined && pattern.test(name)) values.push(req.rawHeaders[i + 1] ?? "");
    }
    return values;
  }
  for (const [name, value] of Object.entries(req.headers)) {
    if (!pattern.test(name) || value === undefined) continue;
    if (Array.isArray(value)) values.push(...value);
    else values.push(value);
  }
  return values;
}

export function extractCfAccessToken(
  req: NodeHttp.IncomingMessage,
):
  | { readonly ok: true; readonly token: string; readonly source: "header" | "cookie" }
  | { readonly ok: false; readonly reason: string } {
  const assertionHeaders = rawHeaderValues(req, CF_JWT_HEADER_RE);
  if (assertionHeaders.length > 1) return { ok: false, reason: "duplicate-header" };
  if (assertionHeaders.length === 1) {
    const token = assertionHeaders[0]!.trim();
    // Never fall back to a cookie when the assertion header is present.
    return token === ""
      ? { ok: false, reason: "empty-header" }
      : { ok: true, token, source: "header" };
  }

  const cookieHeaders = rawHeaderValues(req, COOKIE_HEADER_RE);
  const matches: string[] = [];
  for (const header of cookieHeaders) {
    for (const part of header.split(";")) {
      const trimmed = part.trim();
      if (trimmed.startsWith(`${CF_AUTH_COOKIE}=`)) {
        matches.push(trimmed.slice(CF_AUTH_COOKIE.length + 1));
      }
    }
  }
  if (matches.length === 0) return { ok: false, reason: "missing-token" };
  if (matches.length > 1) return { ok: false, reason: "duplicate-cookie" };
  const token = matches[0]!.trim();
  return token === ""
    ? { ok: false, reason: "empty-cookie" }
    : { ok: true, token, source: "cookie" };
}

function parseJsonObject(encoded: string): Record<string, unknown> | null {
  try {
    const decoded = Buffer.from(encoded, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(decoded);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Malformed base64url or JSON.
  }
  return null;
}

function parseJwks(data: unknown): Map<string, NodeCrypto.KeyObject> | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const rawKeys = (data as Record<string, unknown>).keys;
  if (!Array.isArray(rawKeys)) return null;

  const keys = new Map<string, NodeCrypto.KeyObject>();
  for (const entry of rawKeys) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const jwk = entry as Record<string, unknown>;
    if (typeof jwk.kid !== "string" || jwk.kid.length === 0 || jwk.kid.length > 256) continue;
    if (jwk.kty !== "RSA") continue;
    if (jwk.use !== undefined && jwk.use !== "sig") continue;
    if (jwk.alg !== undefined && jwk.alg !== "RS256") continue;
    if (typeof jwk.n !== "string" || typeof jwk.e !== "string") continue;

    try {
      const publicKey = NodeCrypto.createPublicKey({
        key: { kty: "RSA", n: jwk.n, e: jwk.e },
        format: "jwk",
      });
      if (publicKey.asymmetricKeyType !== "rsa") continue;
      const bits = publicKey.asymmetricKeyDetails?.modulusLength ?? 0;
      if (bits < MIN_RSA_MODULUS_BITS) continue;
      keys.set(jwk.kid, publicKey);
    } catch {
      // Skip invalid JWK entry; valid keys remain usable unless none exist.
    }
  }
  return keys.size > 0 ? keys : null;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0 || length > maxBytes) return null;
  }
  if (!response.body) {
    const text = await response.text();
    return Buffer.byteLength(text, "utf8") <= maxBytes ? text : null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function matchesAud(aud: unknown, expected: string): boolean {
  if (typeof aud === "string") return aud === expected;
  if (Array.isArray(aud) && aud.length > 0 && aud.every((entry) => typeof entry === "string")) {
    return aud.includes(expected);
  }
  return false;
}

export function createCfAccessVerifier(
  config: CloudflareAccessConfig,
  options: CfAccessVerifierOptions = {},
): CfAccessVerifier {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const minRefreshIntervalMs = options.minRefreshIntervalMs ?? DEFAULT_MIN_REFRESH_INTERVAL_MS;
  const fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxJwksBytes = options.maxJwksBytes ?? DEFAULT_MAX_JWKS_BYTES;
  const nbfLeewaySec = options.nbfLeewaySec ?? DEFAULT_NBF_LEEWAY_SEC;

  const protectedHosts = new Set(config.hosts.map((host) => host.toLowerCase()));
  const allowedEmails = new Set(config.allowedEmails.map((email) => email.toLowerCase()));
  const issuer = config.issuer ?? `https://${config.teamName}.cloudflareaccess.com`;
  const jwksUrl = config.jwksUrl ?? `${issuer}/cdn-cgi/access/certs`;

  let cache: {
    readonly keys: ReadonlyMap<string, NodeCrypto.KeyObject>;
    readonly fetchedAt: number;
  } | null = null;
  let lastRefreshAttemptAt = -Infinity;
  let inFlight: Promise<ReadonlyMap<string, NodeCrypto.KeyObject> | null> | null = null;

  const isCacheFresh = () => cache !== null && now() - cache.fetchedAt < cacheTtlMs;

  const refreshJwks = async (): Promise<ReadonlyMap<string, NodeCrypto.KeyObject> | null> => {
    if (inFlight !== null) return inFlight;
    const current = now();
    if (current - lastRefreshAttemptAt < minRefreshIntervalMs) return null;
    lastRefreshAttemptAt = current;

    const task = (async () => {
      try {
        const response = await fetchImpl(jwksUrl, {
          method: "GET",
          headers: { Accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(fetchTimeoutMs),
        });
        if (!response.ok) return null;
        const body = await readBoundedText(response, maxJwksBytes);
        if (body === null) return null;
        const parsed = parseJwks(JSON.parse(body));
        if (parsed === null) return null;
        cache = { keys: parsed, fetchedAt: now() };
        return parsed;
      } catch {
        return null;
      } finally {
        inFlight = null;
      }
    })();

    inFlight = task;
    return task;
  };

  const resolveKey = async (
    kid: string,
  ): Promise<
    | { readonly ok: true; readonly key: NodeCrypto.KeyObject }
    | { readonly ok: false; readonly reason: string }
  > => {
    if (!isCacheFresh()) {
      const refreshed = await refreshJwks();
      if (refreshed === null) return { ok: false, reason: "jwks-unavailable" };
      const key = refreshed.get(kid);
      return key ? { ok: true, key } : { ok: false, reason: "unknown-kid" };
    }

    const existing = cache!.keys.get(kid);
    if (existing !== undefined) return { ok: true, key: existing };

    // Unknown kid with a warm cache: attempt one rate-limited refresh for key rotation.
    // On refresh failure, keep the still-fresh cache intact for known kids while failing closed here.
    const refreshed = await refreshJwks();
    if (refreshed === null) return { ok: false, reason: "unknown-kid" };
    const rotated = refreshed.get(kid);
    return rotated ? { ok: true, key: rotated } : { ok: false, reason: "unknown-kid" };
  };

  const verifyToken = async (token: string): Promise<CfAccessTokenResult> => {
    if (token.length === 0 || token.length > MAX_JWT_BYTES) {
      return { ok: false, reason: "malformed-jwt" };
    }
    const parts = token.split(".");
    if (parts.length !== 3) return { ok: false, reason: "malformed-jwt" };
    const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
    if (
      !BASE64URL_RE.test(encodedHeader) ||
      !BASE64URL_RE.test(encodedPayload) ||
      !BASE64URL_RE.test(encodedSignature)
    ) {
      return { ok: false, reason: "malformed-jwt" };
    }

    const header = parseJsonObject(encodedHeader);
    if (header === null) return { ok: false, reason: "malformed-header" };
    if (header.alg !== "RS256") return { ok: false, reason: "invalid-alg" };
    if (header.crit !== undefined) return { ok: false, reason: "unsupported-crit" };
    if (
      header.typ !== undefined &&
      (typeof header.typ !== "string" || header.typ.toUpperCase() !== "JWT")
    ) {
      return { ok: false, reason: "invalid-typ" };
    }
    if (typeof header.kid !== "string" || header.kid.length === 0 || header.kid.length > 256) {
      return { ok: false, reason: "missing-kid" };
    }

    const payload = parseJsonObject(encodedPayload);
    if (payload === null) return { ok: false, reason: "malformed-payload" };

    const signature = Buffer.from(encodedSignature, "base64url");
    if (signature.byteLength === 0) return { ok: false, reason: "malformed-signature" };

    const resolved = await resolveKey(header.kid);
    if (!resolved.ok) return resolved;

    const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, "ascii");
    let validSignature = false;
    try {
      validSignature = NodeCrypto.verify("RSA-SHA256", signingInput, resolved.key, signature);
    } catch {
      validSignature = false;
    }
    if (!validSignature) return { ok: false, reason: "bad-signature" };

    // Claims are checked strictly after RS256 signature verification.
    if (typeof payload.iss !== "string" || payload.iss !== issuer) {
      return { ok: false, reason: "bad-iss" };
    }
    if (!matchesAud(payload.aud, config.aud)) {
      return { ok: false, reason: "bad-aud" };
    }

    const nowSec = Math.floor(now() / 1000);
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
      return { ok: false, reason: "missing-exp" };
    }
    if (nowSec >= payload.exp) return { ok: false, reason: "expired" };

    if (payload.nbf === undefined) return { ok: false, reason: "missing-nbf" };
    if (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf)) {
      return { ok: false, reason: "invalid-nbf" };
    }
    if (payload.nbf > nowSec + nbfLeewaySec) return { ok: false, reason: "not-before" };
    if (
      payload.iat !== undefined &&
      (typeof payload.iat !== "number" || !Number.isFinite(payload.iat))
    ) {
      return { ok: false, reason: "invalid-iat" };
    }

    if (typeof payload.email !== "string" || payload.email.length === 0) {
      return { ok: false, reason: "missing-email" };
    }
    const email = payload.email.toLowerCase();
    if (!allowedEmails.has(email)) return { ok: false, reason: "email-not-allowed" };

    return { ok: true, email, expiresAtMs: payload.exp * 1000 };
  };

  return {
    isProtectedHost: (host: string) => protectedHosts.has(host.toLowerCase()),
    verifyToken,
    async verifyRequest(req: NodeHttp.IncomingMessage): Promise<CfAccessResult> {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        return { ok: false, reason: "non-loopback" };
      }
      if (req.socket.localAddress !== undefined && !isLoopbackAddress(req.socket.localAddress)) {
        return { ok: false, reason: "non-loopback-listener" };
      }
      if (hasTailscaleHeaders(req)) {
        return { ok: false, reason: "tailscale-header" };
      }
      const extracted = extractCfAccessToken(req);
      if (!extracted.ok) return extracted;
      const verified = await verifyToken(extracted.token);
      if (!verified.ok) return verified;
      return {
        ok: true,
        email: verified.email,
        source: extracted.source,
        expiresAtMs: verified.expiresAtMs,
      };
    },
  };
}
