// oxlint-disable effecttsgo/node-builtin-import -- a plain Node program, with no Effect runtime
import type * as NodeHttp from "node:http";

const COMMON = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};
export const API_HEADERS = {
  ...COMMON,
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
};
const PAGE_ONLY = {
  ...COMMON,
  "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};
export const LOGIN_HEADERS = {
  ...PAGE_ONLY,
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
/** The call runs LiveKit: worklets from blobs, wasm, and ElevenLabs over https and wss. */
export const PAGE_HEADERS = {
  ...PAGE_ONLY,
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self' blob: data: 'wasm-unsafe-eval'; worker-src 'self' blob:; " +
    "style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; " +
    "media-src 'self' blob: mediastream:; manifest-src 'self'; frame-src 'self'; " +
    "connect-src 'self' https://*.elevenlabs.io wss://*.elevenlabs.io; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
/**
 * HTML that an agent wrote. The sandbox gives it an opaque origin also outside our frame. The
 * same allowances as in T3 Code (HTML_CONTENT_SECURITY_POLICY in apps/server/src/http.ts).
 */
export const CARD_HEADERS = {
  ...COMMON,
  "Content-Type": "text/html; charset=utf-8",
  "Permissions-Policy": "microphone=(), camera=(), geolocation=(), display-capture=()",
  "Content-Security-Policy":
    "sandbox allow-scripts allow-forms allow-popups allow-downloads; frame-ancestors 'self'",
};

export function json(res: NodeHttp.ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...API_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}
/** The body of a refused request may still be on its way, so the connection closes. */
export function refuse(res: NodeHttp.ServerResponse, status: number, error?: string) {
  res.setHeader("Connection", "close");
  if (error !== undefined) return json(res, status, { error });
  res.writeHead(status, { ...API_HEADERS, "Content-Length": 0 });
  res.end();
}

/** For the log: what failed, without the request or the texts that a whole error may carry. */
export function brief(error: unknown): string {
  const { _tag, name, reason, message } = (error ?? {}) as Record<string, unknown>;
  return [_tag ?? name, reason, message]
    .filter((part) => typeof part === "string" && part !== "")
    .join(": ")
    .slice(0, 300);
}
