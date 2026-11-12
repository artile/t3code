import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";

import { resolveShortcutCommand } from "../keybindings";
import { cn } from "../lib/utils";
import { useThreadShells } from "../state/entities";
import { primaryServerKeybindingsAtom } from "../state/server";

/**
 * Fork: Ctrl+Tab between threads, like the system app switcher. Hold the shortcut's modifier
 * (Ctrl by default) and press Tab to step back through recently opened threads (Shift+Tab
 * steps forward); release the modifier to open the picked thread, Esc to cancel. Threads never opened in this browser follow, newest first.
 */
const STORAGE_KEY = "t3code:fork:recent-threads";
const MAX_RECENT = 40;
const VISIBLE_ROWS = 9;

type RecentKey = `${string}|${string}`;

function readRecent(): RecentKey[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((key): key is RecentKey => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function writeRecent(keys: readonly RecentKey[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys.slice(0, MAX_RECENT)));
  } catch {
    // Storage can be off (private window); the list then lives for this page only.
  }
}

function currentThreadKey(router: ReturnType<typeof useRouter>): RecentKey | null {
  for (const match of [...router.state.matches].reverse()) {
    const params = match.params as { environmentId?: string; threadId?: string };
    if (params.environmentId && params.threadId) return `${params.environmentId}|${params.threadId}`;
  }
  return null;
}

interface Entry {
  readonly key: RecentKey;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
}

type Modifier = "Alt" | "Control" | "Meta";

interface Cycle {
  readonly entries: readonly Entry[];
  readonly index: number;
  /** The modifier held to open the switcher; releasing it opens the picked thread. */
  readonly modifier: Modifier;
}

function heldModifier(event: KeyboardEvent): Modifier | null {
  if (event.ctrlKey) return "Control";
  if (event.altKey) return "Alt";
  if (event.metaKey) return "Meta";
  return null;
}

function isHeld(event: KeyboardEvent, modifier: Modifier): boolean {
  return modifier === "Control" ? event.ctrlKey : modifier === "Alt" ? event.altKey : event.metaKey;
}

export function RecentThreadSwitcher() {
  const router = useRouter();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shells = useThreadShells();
  const recentRef = useRef<RecentKey[]>(readRecent());
  const [cycle, setCycle] = useState<Cycle | null>(null);
  const cycleRef = useRef<Cycle | null>(null);
  cycleRef.current = cycle;
  const shellsRef = useRef(shells);
  shellsRef.current = shells;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records each opened thread at the top of the recent list
  useEffect(() => {
    const record = () => {
      const key = currentThreadKey(router);
      if (key === null || recentRef.current[0] === key) return;
      recentRef.current = [key, ...recentRef.current.filter((item) => item !== key)].slice(
        0,
        MAX_RECENT,
      );
      writeRecent(recentRef.current);
    };
    record();
    return router.subscribe("onResolved", record);
  }, [router]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window key listeners for the Alt+Tab thread switcher
  useEffect(() => {
    const buildEntries = (): Entry[] => {
      const live = shellsRef.current.filter((shell) => shell.archivedAt === null);
      const byKey = new Map(live.map((shell) => [`${shell.environmentId}|${shell.id}`, shell]));
      const current = currentThreadKey(router);
      const ordered: RecentKey[] = [];
      if (current !== null) ordered.push(current);
      for (const key of recentRef.current) if (byKey.has(key) && !ordered.includes(key)) ordered.push(key);
      const rest = live
        .filter((shell) => !ordered.includes(`${shell.environmentId}|${shell.id}`))
        .toSorted((a, b) =>
          (b.latestUserMessageAt ?? b.updatedAt).localeCompare(a.latestUserMessageAt ?? a.updatedAt),
        );
      for (const shell of rest) ordered.push(`${shell.environmentId}|${shell.id}`);
      return ordered.slice(0, MAX_RECENT).flatMap((key) => {
        const [environmentId = "", threadId = ""] = key.split("|");
        const shell = byKey.get(key);
        return environmentId && threadId
          ? [{ key, environmentId, threadId, title: shell?.title ?? "Цей тред" }]
          : [];
      });
    };
    const commit = () => {
      const active = cycleRef.current;
      setCycle(null);
      const target = active?.entries[active.index];
      if (!active || !target || active.index === 0) return;
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: target.environmentId as EnvironmentId,
          threadId: target.threadId as ThreadId,
        },
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const active = cycleRef.current;
      if (active !== null) {
        if (event.key === "Tab" && isHeld(event, active.modifier)) {
          event.preventDefault();
          event.stopPropagation();
          const step = event.shiftKey ? -1 : 1;
          const count = active.entries.length;
          setCycle({ ...active, index: (active.index + step + count) % count });
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setCycle(null);
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          commit();
        }
        return;
      }
      if (event.defaultPrevented) return;
      if (resolveShortcutCommand(event, keybindings) !== "thread.switchRecent") return;
      event.preventDefault();
      event.stopPropagation();
      const entries = buildEntries();
      const modifier = heldModifier(event);
      if (entries.length < 2 || modifier === null) return;
      setCycle({ entries, index: 1, modifier });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const active = cycleRef.current;
      if (active !== null && (event.key === active.modifier || !isHeld(event, active.modifier)))
        commit();
    };
    const onBlur = () => setCycle(null);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [keybindings, router]);

  if (cycle === null) return null;
  const start = Math.max(
    0,
    Math.min(cycle.index - Math.floor(VISIBLE_ROWS / 2), cycle.entries.length - VISIBLE_ROWS),
  );
  const rows = cycle.entries.slice(start, start + VISIBLE_ROWS);
  return (
    <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center">
      <div
        role="listbox"
        aria-label="Нещодавні треди"
        data-recent-thread-switcher
        className="w-[min(32rem,calc(100vw-2rem))] rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
      >
        {rows.map((entry, offset) => {
          const index = start + offset;
          return (
            <div
              key={entry.key}
              role="option"
              aria-selected={index === cycle.index}
              className={cn(
                "truncate rounded-lg px-3 py-1.5 text-sm",
                index === cycle.index ? "bg-accent text-accent-foreground" : "text-muted-foreground",
              )}
            >
              {entry.title}
              {index === 0 ? <span className="ml-2 text-xs opacity-60">зараз</span> : null}
            </div>
          );
        })}
        <div className="px-3 pt-1 pb-0.5 text-[11px] text-muted-foreground">
          Tab — далі · Shift+Tab — назад · відпустіть {cycle.modifier === "Control" ? "Ctrl" : cycle.modifier === "Alt" ? "⌥" : "⌘"} — відкрити · Esc — скасувати
        </div>
      </div>
    </div>
  );
}
