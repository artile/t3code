const ANDROID_PACKAGE = "com.t3tools.t3code";
const SCHEME = "t3code";

/**
 * Deep link to a thread in the installed T3 Code app (works for both local and linked environments).
 * Android Chrome/PWA uses an explicit `intent://` URI so tapping launches the app without a blank tab;
 * macOS, iOS and other platforms use the registered `t3code://` custom scheme directly.
 */
export function t3ThreadHref(
  environmentId: string,
  threadId: string,
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): string | null {
  const env = environmentId.trim();
  const thread = threadId.trim();
  if (!env || !thread) return null;
  const path = `threads/${encodeURIComponent(env)}/${encodeURIComponent(thread)}`;
  if (/Android/i.test(userAgent)) {
    return `intent://${path}#Intent;scheme=${SCHEME};package=${ANDROID_PACKAGE};end`;
  }
  return `${SCHEME}://${path}`;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Converts `t3-thread://v2/<env>/<thread>`, `t3code://threads/<env>/<thread>`, or
 * `https://app.t3.codes/threads/<env>/<thread>` into a platform-appropriate T3 deep link.
 */
export function parseT3ThreadHref(
  raw: unknown,
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const v2 = /^t3-thread:\/\/v2\/([^/?#]+)\/([^/?#]+)(?:[?#].*)?$/i.exec(trimmed);
  if (v2) return t3ThreadHref(safeDecode(v2[1]!), safeDecode(v2[2]!), userAgent);
  const v1 = /^t3-thread:\/\/([^/?#]+)\/([^/?#]+)(?:[?#].*)?$/i.exec(trimmed);
  if (v1 && v1[1]!.toLowerCase() !== "v2") {
    return t3ThreadHref(safeDecode(v1[1]!), safeDecode(v1[2]!), userAgent);
  }
  const app =
    /^(?:t3code(?:-dev|-preview)?:\/\/|https:\/\/app\.t3\.codes\/)threads\/([^/?#]+)\/([^/?#]+)(?:[?#].*)?$/i.exec(
      trimmed,
    );
  if (app) return t3ThreadHref(safeDecode(app[1]!), safeDecode(app[2]!), userAgent);
  return null;
}

/** Resolves a `DeskWork` row's T3 deep link, safely handling legacy `env:thread:work` keys. */
export function workThreadHref(
  work: {
    readonly key: string;
    readonly environmentId?: string | undefined;
    readonly threadId?: string | undefined;
  },
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): string | null {
  if (work.environmentId && work.threadId) {
    return t3ThreadHref(work.environmentId, work.threadId, userAgent);
  }
  const sep = work.key.indexOf(":");
  if (sep <= 0) return null;
  const envId = work.key.slice(0, sep);
  let rest = work.key.slice(sep + 1);
  if (rest.endsWith(":work")) rest = rest.slice(0, -":work".length);
  return t3ThreadHref(envId, rest, userAgent);
}
