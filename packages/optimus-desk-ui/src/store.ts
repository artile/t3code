// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- browser UI store without Effect runtime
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

export const useStore = <T>(store: Store<T>) =>
  useSyncExternalStore(store.subscribe, store.get, store.get);

export function readKept<T>(name: string, fallback: T): T {
  try {
    if (typeof localStorage === "undefined") return fallback;
    const kept = localStorage.getItem(name);
    return kept === null ? fallback : (JSON.parse(kept) as T);
  } catch {
    return fallback;
  }
}

export function keep(name: string, value: unknown) {
  try {
    if (typeof localStorage === "undefined") return;
    if (value === undefined) localStorage.removeItem(name);
    else localStorage.setItem(name, JSON.stringify(value));
  } catch {}
}

export function createKeptStore<T>(name: string, fallback: T): Store<T> {
  const store = createStore(readKept(name, fallback));
  store.subscribe(() => keep(name, store.get()));
  return store;
}

function mediaStore(query: string, fallback: boolean): Store<boolean> {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return createStore(fallback);
  }
  const media = window.matchMedia(query);
  const store = createStore(media.matches);
  media.addEventListener("change", () => store.set(media.matches));
  return store;
}

export const darkStore = mediaStore("(prefers-color-scheme: dark)", false);
/** Fine pointer with hover indicates desktop where focusing inputs does not raise a soft keyboard. */
export const deskStore = mediaStore("(hover: hover) and (pointer: fine)", true);
export const wideStore = mediaStore("(min-width: 48rem)", true);

export const visibleStore = createStore(typeof document === "undefined" ? true : !document.hidden);
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => visibleStore.set(!document.hidden));
}

export const minuteStore = createStore(Date.now());
if (typeof document !== "undefined") {
  setInterval(() => {
    if (!document.hidden) minuteStore.set(Date.now());
  }, 30_000);
  visibleStore.subscribe(() => {
    if (visibleStore.get()) minuteStore.set(Date.now());
  });
}

const QUIET_MS = 2_500;
export function useLate(lost: boolean) {
  const [late, setLate] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- delays showing the disconnect banner until a brief reconnect window elapses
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

const AGE_STEPS = [
  [60, "хв"],
  [24, "год"],
] as const;

export function ageOf(iso: string, now: number): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "щойно";
  let value = Math.floor((now - parsed) / 60_000);
  if (!(value >= 1)) return "щойно";
  for (const [size, unit] of AGE_STEPS) {
    if (value < size) return `${value} ${unit}`;
    value = Math.floor(value / size);
  }
  return `${value} дн`;
}

export function formatClockTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  return new Date(parsed).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
