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
