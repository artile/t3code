// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- a plain page, with no Effect runtime
import { useEffect, useState, useSyncExternalStore } from "react";

export interface Store<T> {
  readonly get: () => T;
  readonly set: (next: T | ((current: T) => T)) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createStore<T>(value: T): Store<T> {
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      const after = typeof next === "function" ? (next as (current: T) => T)(value) : next;
      if (Object.is(after, value)) return;
      value = after;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
export const useStore = <T>(store: Store<T>) => useSyncExternalStore(store.subscribe, store.get);

export function readKept<T>(name: string, fallback: T): T {
  try {
    const kept = localStorage.getItem(name);
    return kept === null ? fallback : (JSON.parse(kept) as T);
  } catch {
    return fallback;
  }
}
export function keep(name: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(name);
    else localStorage.setItem(name, JSON.stringify(value));
  } catch {}
}
/** A store that lives on this device. */
export function createKeptStore<T>(name: string, fallback: T): Store<T> {
  const store = createStore(readKept(name, fallback));
  store.subscribe(() => keep(name, store.get()));
  return store;
}

function mediaStore(query: string) {
  const media = matchMedia(query);
  const store = createStore(media.matches);
  media.addEventListener("change", () => store.set(media.matches));
  return store;
}
export const darkStore = mediaStore("(prefers-color-scheme: dark)");
/** A mouse or trackpad, so a keyboard is likely and focus opens no on-screen one. */
export const deskStore = mediaStore("(hover: hover) and (pointer: fine)");
export const wideStore = mediaStore("(min-width: 48rem)");

export const visibleStore = createStore(!document.hidden);
document.addEventListener("visibilitychange", () => visibleStore.set(!document.hidden));

/** The time to the minute; it stands still while the page is hidden. */
export const minuteStore = createStore(Date.now());
setInterval(() => document.hidden || minuteStore.set(Date.now()), 30_000);
visibleStore.subscribe(() => visibleStore.get() && minuteStore.set(Date.now()));

/** A short loss heals before anybody needs to know. */
const QUIET_MS = 2_500;
export function useLate(lost: boolean) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(() => setLate(true), QUIET_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [lost]);
  return lost && late;
}
