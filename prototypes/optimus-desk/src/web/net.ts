// oxlint-disable effecttsgo/extends-native-error, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- a plain page, with no Effect runtime
import { revokeBootstrapSnapshots } from "./snapshot.ts";
import { createStore } from "./store.ts";

export const AUTH_DENIED_EVENT = "desk:auth-denied";
export const authDeniedStore = createStore(false);

export const toLogin = () => {
  revokeBootstrapSnapshots();
  location.replace("/login");
};

export function isGlobalAuthDenied(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset?.authDenied === "1";
}

export function markAuthDenied() {
  revokeBootstrapSnapshots();
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.authDenied = "1";
  }
  if (!authDeniedStore.get()) {
    authDeniedStore.set(true);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(AUTH_DENIED_EVENT));
    }
  }
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function call<T>(
  path: string,
  body?: object,
  acceptError?: (data: unknown) => data is T,
): Promise<T> {
  const answer = await fetch(path, {
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  if (answer.type === "opaqueredirect" || answer.status === 401) {
    toLogin();
    throw new HttpError(401, "Потрібен вхід.");
  }
  if (answer.status === 403) {
    markAuthDenied();
    throw new HttpError(403, "Доступ заборонено.");
  }
  const data = (await answer.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!answer.ok && !acceptError?.(data))
    throw new HttpError(answer.status, data?.error ?? `HTTP ${answer.status}`);
  return data as T;
}

/** Longer than the server's quiet: it writes a comment line at least this often. */
const SILENT_MS = 45_000;
const MAX_WAIT_MS = 10_000;
const MAX_RETRY_MS = 4_000;

/**
 * Server-sent events over fetch: unlike EventSource it tells a 401/403 from a lost connection, and it
 * notices a socket that died without a word while the phone slept.
 */
export function listen(
  path: string,
  onEvent: (data: string) => void,
  options?: { readonly onAuthDenied?: () => void },
) {
  const online = createStore(false);
  let stopped = false;
  let tries = 0;
  let heardAt = 0;
  let current: AbortController | null = null;
  let wait: ReturnType<typeof setTimeout> | undefined;

  const stopAll = () => {
    stopped = true;
    clearInterval(watch);
    clearTimeout(wait);
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("online", wake);
    window.removeEventListener("offline", lost);
    current?.abort();
    current = null;
  };
  const again = () => {
    if (stopped) return;
    online.set(false);
    clearTimeout(wait);
    wait = setTimeout(() => void open(), Math.min(MAX_RETRY_MS, 500 * 2 ** tries++));
  };
  const open = async () => {
    clearTimeout(wait);
    current?.abort();
    const mine = new AbortController();
    current = mine;
    heardAt = Date.now();
    try {
      const answer = await fetch(path, {
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
        redirect: "manual",
        signal: mine.signal,
      });
      if (answer.type === "opaqueredirect" || answer.status === 401) {
        stopAll();
        return toLogin();
      }
      if (answer.status === 403) {
        online.set(false);
        stopAll();
        markAuthDenied();
        options?.onAuthDenied?.();
        return;
      }
      if (!answer.ok || !answer.body) throw new Error(`HTTP ${answer.status}`);
      const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done || current !== mine) break;
        heardAt = Date.now();
        tries = 0;
        online.set(true);
        const parts = (rest + value.replaceAll("\r", "")).split("\n\n");
        rest = parts.pop()!;
        for (const part of parts) {
          const data = part
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data) onEvent(data);
        }
      }
    } catch (error) {
      if (!mine.signal.aborted) console.warn(path, String(error));
    }
    if (current === mine && !stopped) again();
  };
  const check = () => {
    if (stopped || document.hidden) return;
    if (Date.now() - heardAt > (online.get() ? SILENT_MS : MAX_WAIT_MS)) void open();
  };
  const wake = () => {
    if (stopped || document.hidden) return;
    tries = 0;
    if (!online.get()) void open();
    else check();
  };
  const lost = () => {
    current?.abort();
    current = null;
    again();
  };
  const watch = setInterval(check, 5_000);
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  window.addEventListener("offline", lost);
  void open();
  return {
    online,
    stop: stopAll,
  };
}
