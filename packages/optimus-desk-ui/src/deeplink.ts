const ANDROID_PACKAGE = "com.t3tools.t3code";
const SCHEME = "t3code";

export interface T3ThreadTarget {
  readonly environmentId: string;
  readonly threadId: string;
}

/**
 * Android Chrome/PWA needs an explicit `intent://` URI to launch the installed app without
 * opening a blank tab; macOS, iOS and other platforms handle `t3code://` directly.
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

export function parseT3ThreadTarget(raw: unknown): T3ThreadTarget | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const v2 = /^t3-thread:\/\/v2\/([^/?#]+)\/([^/?#]+)(?:[?#].*)?$/i.exec(trimmed);
  if (v2) {
    const environmentId = safeDecode(v2[1]!).trim();
    const threadId = safeDecode(v2[2]!).trim();
    return environmentId && threadId ? { environmentId, threadId } : null;
  }
  const v1 = /^t3-thread:\/\/([^/?#]+)\/([^/?#]+)(?:[?#].*)?$/i.exec(trimmed);
  if (v1 && v1[1]!.toLowerCase() !== "v2") {
    const environmentId = safeDecode(v1[1]!).trim();
    const threadId = safeDecode(v1[2]!).trim();
    return environmentId && threadId ? { environmentId, threadId } : null;
  }
  const app =
    /^(?:t3code(?:-dev|-preview)?:\/\/|https:\/\/app\.t3\.codes\/)threads\/([^/?#]+)\/([^/?#]+)(?:[?#].*)?$/i.exec(
      trimmed,
    );
  if (app) {
    const environmentId = safeDecode(app[1]!).trim();
    const threadId = safeDecode(app[2]!).trim();
    return environmentId && threadId ? { environmentId, threadId } : null;
  }
  return null;
}

export function parseT3ThreadHref(
  raw: unknown,
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): string | null {
  const target = parseT3ThreadTarget(raw);
  if (target === null) return null;
  return t3ThreadHref(target.environmentId, target.threadId, userAgent);
}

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
