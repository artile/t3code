import type { ScopedThreadRef } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { toastManager } from "../components/ui/toast";

/** Within the 10 s the Decision deck promises for a new card. */
export const DECISION_COUNT_POLL_MS = 5_000;

/** Reads `{ "open": <number> }` from the HQ count endpoint. Anything else counts as unknown. */
export function parseDecisionCount(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const open = (body as { readonly open?: unknown }).open;
  return typeof open === "number" && Number.isInteger(open) && open >= 0 ? open : null;
}

/**
 * The thread whose browser panel shows the deck: the open thread, else the CosmOS thread used
 * last. The deck is a page of HQ, so any thread's panel can host it.
 */
export function pickDecisionDeckHost(input: {
  readonly routeThread: ScopedThreadRef | null;
  readonly cosmosThreads: ReadonlyArray<
    ScopedThreadRef & { readonly updatedAt: string; readonly archivedAt: string | null }
  >;
}): ScopedThreadRef | null {
  if (input.routeThread !== null) return input.routeThread;
  let latest: (typeof input.cosmosThreads)[number] | null = null;
  for (const thread of input.cosmosThreads) {
    if (thread.archivedAt !== null) continue;
    if (latest === null || thread.updatedAt > latest.updatedAt) latest = thread;
  }
  return latest === null
    ? null
    : { environmentId: latest.environmentId, threadId: latest.threadId };
}

type Listener = () => void;

/**
 * One poller for the open Decision card count, shared by every Decisions entry. A rise after the
 * first read raises one notification; the card itself is signed in HQ only.
 */
function createDecisionCountStore() {
  let count: number | null = null;
  let url: string | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  const listeners = new Set<Listener>();

  const announce = (added: number) => {
    const title = m(msg("New Decision card"));
    const body =
      added === 1 ? m(msg("One card waits in HQ.")) : m(msg`${{ added }} cards wait in HQ.`);
    if (document.visibilityState === "visible" && document.hasFocus()) {
      toastManager.add({ type: "info", title, description: body });
      return;
    }
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      const notification = new Notification(title, { body, tag: "t3code-cosmos-decisions" });
      notification.addEventListener("click", () => window.focus());
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const read = async (target: string, own: number) => {
    let next: number | null = null;
    try {
      const response = await fetch(target, { headers: { accept: "application/json" } });
      if (response.ok) next = parseDecisionCount(await response.json());
    } catch {
      next = null;
    }
    if (own !== generation) return;
    if (next !== null && count !== null && next > count) announce(next - count);
    if (next === count) return;
    count = next;
    for (const listener of listeners) listener();
  };

  const restart = () => {
    clearInterval(timer);
    timer = undefined;
    generation += 1;
    if (count !== null) {
      count = null;
      for (const listener of listeners) listener();
    }
    if (url === null || listeners.size === 0) return;
    const target = url;
    const own = generation;
    void read(target, own);
    timer = setInterval(() => void read(target, own), DECISION_COUNT_POLL_MS);
  };

  return {
    /** Polls `target` while anyone listens; the latest subscriber's URL wins. */
    subscribe(target: string, listener: Listener) {
      listeners.add(listener);
      if (target !== url || listeners.size === 1) {
        url = target;
        restart();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) restart();
      };
    },
    getSnapshot: () => count,
  };
}

export const decisionCountStore = createDecisionCountStore();
