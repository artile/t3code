// oxlint-disable effecttsgo/global-timers -- browser client helper
import { call } from "./net.ts";
import { createStore } from "./store.ts";

export type PushState = "unsupported" | "loading" | "off" | "on" | "denied" | "busy";

export const pushStateStore = createStore<PushState>("loading");

let registrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded =
    base64Url.replaceAll("-", "+").replaceAll("_", "/") +
    "=".repeat((4 - (base64Url.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/** Registers the Optimus Desk Service Worker once on HTTPS/localhost (skipped inside proto iframe if unsupported). */
export function ensureServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return Promise.resolve(null);
  }
  if (registrationPromise !== null) return registrationPromise;
  registrationPromise = navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then(async (reg) => {
      try {
        await navigator.serviceWorker.ready;
      } catch {
        // Registration succeeded; ready may wait if controlled later.
      }
      return reg;
    })
    .catch(() => {
      registrationPromise = null;
      return null;
    });
  return registrationPromise;
}

/** Updates both the page App Badging API and the active Service Worker badge/notifications. */
export function syncAppBadge(count: number): void {
  const normalized = Math.max(0, Math.floor(count));
  try {
    const p = normalized > 0 ? navigator.setAppBadge?.(normalized) : navigator.clearAppBadge?.();
    p?.catch(() => {});
  } catch {
    // Badging API is optional.
  }
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    void ensureServiceWorker().then((reg) => {
      const worker = reg?.active ?? navigator.serviceWorker.controller;
      worker?.postMessage({ type: "badge", count: normalized });
    });
  }
}

export async function refreshPushState(): Promise<PushState> {
  if (!isPushSupported()) {
    pushStateStore.set("unsupported");
    return "unsupported";
  }
  if (Notification.permission === "denied") {
    pushStateStore.set("denied");
    return "denied";
  }
  try {
    const reg = await ensureServiceWorker();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) {
      pushStateStore.set("off");
      return "off";
    }
    const config = await call<{ publicKey: string; count: number; hasEndpoint?: boolean }>(
      `/api/push/config?endpoint=${encodeURIComponent(sub.endpoint)}`,
    );
    const active = config.hasEndpoint !== false;
    const state: PushState = active ? "on" : "off";
    pushStateStore.set(state);
    return state;
  } catch {
    pushStateStore.set("off");
    return "off";
  }
}

export async function enablePush(): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!isPushSupported()) {
    pushStateStore.set("unsupported");
    return {
      ok: false,
      message: "Браузер не підтримує Web Push. Встанови Optimus на головний екран.",
    };
  }
  pushStateStore.set("busy");
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      pushStateStore.set(permission === "denied" ? "denied" : "off");
      return {
        ok: false,
        message:
          permission === "denied"
            ? "Сповіщення заблоковано в налаштуваннях браузера."
            : "Дозвіл на сповіщення не надано.",
      };
    }
    const reg = await ensureServiceWorker();
    if (!reg) {
      pushStateStore.set("off");
      return { ok: false, message: "Service Worker не запустився." };
    }
    const { publicKey } = await call<{ publicKey: string }>("/api/push/config");
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(publicKey),
      });
    }
    const json = sub.toJSON();
    await call<{ ok: true; count: number }>("/api/push/subscribe", {
      endpoint: sub.endpoint,
      keys: json.keys,
    });
    pushStateStore.set("on");
    return { ok: true };
  } catch (error) {
    pushStateStore.set("off");
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Не вдалося увімкнути сповіщення.",
    };
  }
}

export async function disablePush(): Promise<{ ok: true } | { ok: false; message: string }> {
  pushStateStore.set("busy");
  try {
    const reg = await ensureServiceWorker();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await call("/api/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
    pushStateStore.set("off");
    return { ok: true };
  } catch (error) {
    pushStateStore.set("on");
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Не вдалося вимкнути сповіщення.",
    };
  }
}

export async function sendTestPush(): Promise<
  { ok: true; sent: number } | { ok: false; message: string }
> {
  try {
    const reg = await ensureServiceWorker();
    const sub = await reg?.pushManager.getSubscription();
    const res = await call<{ sent: number; failed: number; pruned: number; error?: string }>(
      "/api/push/test",
      sub ? { endpoint: sub.endpoint } : {},
    );
    if (res.sent > 0) return { ok: true, sent: res.sent };
    return { ok: false, message: res.error ?? "Сповіщення не дійшло." };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Не вдалося надіслати тест.",
    };
  }
}
