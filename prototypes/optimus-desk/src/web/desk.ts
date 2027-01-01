// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- plain browser stores outside an Effect runtime
import { createCollapsedGroupsStore } from "@t3tools/optimus-desk-ui/groups";
import { isIndefiniteSnooze } from "@t3tools/optimus-desk-ui/snooze";
import {
  ageOf,
  createKeptStore,
  createStore,
  keep,
  readKept,
} from "@t3tools/optimus-desk-ui/store";
import { say } from "@t3tools/optimus-desk-ui/toast";
import type { DeskSlashCatalog } from "@t3tools/optimus-desk-ui/types";
import { cardBucketOf, sortClosedCardsDesc } from "@t3tools/shared/cardPriority";

import {
  type CardEdit,
  type CardEdits,
  confirmCardEdits,
  editCard,
  orderedCardWrites,
  readCardEdits,
  replayCardEdits,
  withCardEdits,
} from "../../../../packages/client-runtime/src/cardEdits.ts";
import type {
  ActionResult,
  CardUpdate,
  ChatEntry,
  ChatState,
  DeskAttachment,
  DeskCard,
  DeskEvent,
  DeskState,
} from "../shared/protocol.ts";
import type { Drafts } from "./drafts.ts";
import { AUTH_DENIED_EVENT, authDeniedStore, call, listen, markAuthDenied } from "./net.ts";
import { readBootstrapSnapshot, writeBootstrapSnapshot } from "./snapshot.ts";

export { ageOf };

export type View = "cards" | "chat" | "call";
const readView = (): View => {
  const name = location.hash.slice(1).split("?", 1)[0];
  return name === "chat" || name === "call" ? name : "cards";
};
export const viewStore = createStore<View>(readView());
window.addEventListener("hashchange", () => viewStore.set(readView()));
export const goTo = (view: View) => {
  if (viewStore.get() !== view) location.hash = view;
};

const initialSnapshot = readBootstrapSnapshot();
/** Null until cached snapshot or first live SSE event arrives. */
export const deskStateStore = createStore<DeskState | null>(null);
export const chatStore = createStore<ChatState | null>(initialSnapshot?.chat ?? null);
/** True once the first live SSE `state` event has reconciled over any cached bootstrap snapshot. */
export const liveStateStore = createStore(false);
export const skillsStore = createStore<DeskSlashCatalog | null>(null);
export const collapsedGroupsStore = createCollapsedGroupsStore("desk:collapsed-groups");

/** The card in front, and the way it came there. */
export interface Front {
  readonly key: string | null;
  readonly move: "open" | "next" | "previous" | "advance";
  readonly fromCache?: boolean;
}
export const frontStore = createStore<Front>({ key: null, move: "open" });
export const showCard = (key: string | null, move: Front["move"], fromCache = false) =>
  frontStore.set(fromCache ? { key, move, fromCache: true } : { key, move });

export interface ClosedCard extends Partial<
  Pick<
    DeskCard,
    "cardId" | "tier" | "tierOverride" | "ticketId" | "bucket" | "model" | "projectIcon"
  >
> {
  readonly key: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly threadId: string;
  readonly threadTitle: string;
  readonly label?: string | undefined;
  readonly title: string;
  readonly kind: DeskCard["kind"];
  readonly createdAt?: string | undefined;
  readonly pageId?: string | null | undefined;
  readonly plain?: DeskCard["plain"] | undefined;
  readonly sentText?: string | undefined;
  readonly drafts?: Drafts | undefined;
  readonly closedAt: string;
  readonly action: "answered" | "done" | "seen" | "closed";
  readonly canReopen?: boolean | undefined;
}

/** Recovers the page attachment ID from ClosedCard.pageId or legacy `env:thread:pageId` keys. */
export function effectivePageIdOf(card: Pick<ClosedCard, "pageId" | "key">): string | null {
  if (card.pageId === null) return null;
  if (typeof card.pageId === "string" && card.pageId.trim() !== "") return card.pageId;
  const parts = card.key.split(":");
  const tail = parts.at(-1);
  return parts.length >= 3 && tail && tail.endsWith("-html") ? tail : null;
}

/** In-memory snapshot of attachments sent with reviewed cards (avoids blowing localStorage quota). */
const closedPhotos = new Map<string, readonly DeskAttachment[]>();
export const closedPhotosOf = (key: string): readonly DeskAttachment[] =>
  closedPhotos.get(key) ?? [];

/** Cards closed on this device or seen disappearing from the live stack (latest 30). */
export const closedCardsStore = createKeptStore<readonly ClosedCard[]>("desk:closed", []);
/** Closed cards evicted past KEPT_CLOSED (fallback when server count is absent). */
export const closedOverflowStore = createKeptStore<number>("desk:closed-overflow", 0);
const KEPT_CLOSED = 30;
export function recordClosedCard(
  card: DeskCard,
  action: ClosedCard["action"],
  extra?: {
    readonly sentText?: string;
    readonly drafts?: Drafts;
    readonly attachments?: readonly DeskAttachment[];
  },
) {
  if (extra?.attachments && extra.attachments.length > 0) {
    closedPhotos.set(card.key, extra.attachments);
  }
  closedCardsStore.set((items) => {
    const deduped = sortClosedCardsDesc([
      {
        key: card.key,
        environmentId: card.environmentId,
        environmentLabel: card.environmentLabel,
        threadId: card.threadId,
        threadTitle: card.threadTitle,
        label: card.label,
        ...(card.model === undefined ? {} : { model: card.model }),
        ...(card.projectIcon === undefined ? {} : { projectIcon: card.projectIcon }),
        title: card.title,
        kind: card.kind,
        cardId: card.cardId,
        ticketId: card.ticketId,
        tier: card.tier,
        tierOverride: card.tierOverride,
        bucket: card.bucket,
        createdAt: card.createdAt,
        pageId: card.pageId,
        plain: card.plain,
        ...(extra?.sentText ? { sentText: extra.sentText } : {}),
        ...(extra?.drafts && Object.keys(extra.drafts).length > 0 ? { drafts: extra.drafts } : {}),
        closedAt: new Date().toISOString(),
        action,
      },
      ...items.filter((other) => other.key !== card.key),
    ]);
    const evicted = Math.max(0, deduped.length - KEPT_CLOSED);
    if (evicted > 0) {
      closedOverflowStore.set((count) => Math.max(0, count) + evicted);
    }
    return deduped.slice(0, KEPT_CLOSED);
  });
}

const EDITS_KEY = "desk:card-edits";
let edits = readCardEdits(JSON.stringify(readKept(EDITS_KEY, [])));
const pendingSnooze = new Map<string, string | null>();
function saveEdits(next: CardEdits) {
  if (next === edits) return;
  edits = next;
  keep(EDITS_KEY, [...edits]);
}
function project(state: DeskState) {
  if (!edits.size && !pendingSnooze.size) return state;
  return {
    ...state,
    cards: state.cards.map((card) => {
      let next = edits.size ? withCardEdits(card, edits) : card;
      if (pendingSnooze.has(card.key)) {
        const target = pendingSnooze.get(card.key) ?? null;
        next =
          target === null
            ? { ...next, status: "open", snoozedUntil: null }
            : { ...next, status: "aside", snoozedUntil: target };
      }
      return next === card ? card : { ...next, bucket: cardBucketOf(next) };
    }),
  };
}
if (initialSnapshot?.state) {
  deskStateStore.set(project(initialSnapshot.state));
}

let latestLiveState: DeskState | null = null;
let latestLiveChat: ChatState | null = null;
let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
let snapshotIdleHandle: number | null = null;

function cancelPendingSnapshotSave() {
  if (snapshotTimer !== null) {
    clearTimeout(snapshotTimer);
    snapshotTimer = null;
  }
  if (
    snapshotIdleHandle !== null &&
    typeof window !== "undefined" &&
    typeof window.cancelIdleCallback === "function"
  ) {
    window.cancelIdleCallback(snapshotIdleHandle);
    snapshotIdleHandle = null;
  }
}

function scheduleSnapshotSave() {
  if (authDeniedStore.get() || snapshotTimer !== null) return;
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null;
    if (authDeniedStore.get()) return;
    const persist = () => {
      snapshotIdleHandle = null;
      if (authDeniedStore.get()) return;
      writeBootstrapSnapshot({ state: latestLiveState, chat: latestLiveChat });
    };
    if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
      snapshotIdleHandle = window.requestIdleCallback(persist, { timeout: 1000 });
    } else {
      persist();
    }
  }, 350);
}

const write = orderedCardWrites();
const missed = new Set<string>();
const update = (key: string, change: CardUpdate) =>
  call<ActionResult>("/api/cards/state", { key, ...change });
export function changeCard(card: DeskCard, change: CardEdit) {
  if (!card.cardId && !card.tier) {
    if ("status" in change) setAside(card.key, change.status === "aside");
    return;
  }
  saveEdits(editCard(edits, card.key, change));
  deskStateStore.set((state) => state && project(state));
  sendCardEdit(card, change);
}
export function snoozeCard(card: DeskCard, snoozedUntil: string) {
  const { key } = card;
  const localOnlyAside =
    !card.cardId && card.canSnooze === false && isIndefiniteSnooze(snoozedUntil);
  if (localOnlyAside) {
    setAside(key, true);
    return;
  }
  pendingSnooze.set(key, snoozedUntil);
  deskStateStore.set((state) => state && project(state));
  void write(key, async () => {
    const result = await update(key, { action: "snooze", snoozedUntil }).catch(() => null);
    if (!result) {
      pendingSnooze.delete(key);
      deskStateStore.set((state) => state && project(state));
      say("Не вдалося відкласти картку: немає зв'язку з сервером.", { tone: "error" });
      return;
    }
    if (!result.ok) {
      pendingSnooze.delete(key);
      deskStateStore.set((state) => state && project(state));
      if (result.reason !== "gone") say(result.message, { tone: "error" });
    }
  });
}
export function unsnoozeCard(card: DeskCard) {
  const { key } = card;
  setAside(key, false);
  clearCardAsideEdit(key);
  pendingSnooze.set(key, null);
  deskStateStore.set((state) => state && project(state));
  void write(key, async () => {
    const result = await update(key, { action: "unsnooze" }).catch(() => null);
    if (!result) {
      pendingSnooze.delete(key);
      deskStateStore.set((state) => state && project(state));
      say("Не вдалося повернути картку: немає зв'язку з сервером.", { tone: "error" });
      return;
    }
    if (!result.ok && result.reason !== "gone") {
      pendingSnooze.delete(key);
      deskStateStore.set((state) => state && project(state));
      say(result.message, { tone: "error" });
    }
  });
}
function sendCardEdit(card: DeskCard, change: CardEdit | "seen") {
  const { key } = card;
  if (!card.cardId) return;
  const body: CardUpdate =
    change === "seen"
      ? { action: "seen" }
      : "status" in change
        ? { action: change.status === "aside" ? "aside" : "unaside" }
        : change;
  void write(key, async () => {
    const result = await update(key, body).catch(() => null);
    if (!result || (!result.ok && result.reason === "offline")) missed.add(key);
  });
}
export function clearCardAsideEdit(key: string) {
  if (edits.get(key)?.status) saveEdits(editCard(edits, key, { status: "open" }));
}

export const asideStore = createKeptStore<readonly string[]>("desk:aside", []);
export const seenStore = createKeptStore<readonly string[]>("desk:seen", []);
const KEPT_KEYS = 300;
export function markSeen(card: DeskCard) {
  const { key } = card;
  if (card.seenAt !== undefined || seenStore.get().includes(key)) return;
  seenStore.set((seen) => [...seen, key].slice(-KEPT_KEYS));
  sendCardEdit(card, "seen");
}
/** Cards that hold picks he has not sent. Kept, so that a reload closes none of them. */
export const pickedStore = createKeptStore<readonly string[]>("desk:picked", []);
export const setPicked = (key: string, on: boolean) =>
  pickedStore.set((keys) => {
    if (keys.includes(key) === on) return keys;
    return on ? [...keys, key].slice(-KEPT_KEYS) : keys.filter((other) => other !== key);
  });
export const setAside = (key: string, on: boolean) =>
  asideStore.set((keys) => {
    const others = keys.filter((other) => other !== key);
    return on ? [...others, key].slice(-KEPT_KEYS) : others;
  });

/** The stream has the newest part whole each time; the older part, loaded on scroll, stays above it. */
export function mergeChat(before: ChatState | null, next: ChatState): ChatState {
  const first = next.entries[0];
  if (before === null || before.threadId !== next.threadId || first === undefined) return next;
  const at = before.entries.findIndex((entry) => entry.id === first.id);
  if (at < 0) return next;
  const known = new Map(before.entries.map((entry) => [entry.id, entry]));
  return {
    ...next,
    entries: [
      ...before.entries.slice(0, at),
      ...next.entries.map((entry) => {
        const old = known.get(entry.id);
        return old && sameEntry(old, entry) ? old : entry;
      }),
    ],
    earlier: at === 0 ? next.earlier : before.earlier,
  };
}
/** Pages of waiting cards that the talk shows: one page is never live twice, with two sets of picks. */
export const talkPagesStore = createStore("");
chatStore.subscribe(() =>
  talkPagesStore.set(
    (chatStore.get()?.entries ?? [])
      .flatMap((entry) => entry.pages.flatMap((page) => (page.cardKey ? [page.pageId] : [])))
      .join("\n"),
  ),
);

const sameEntry = (a: ChatEntry, b: ChatEntry) =>
  a.text === b.text &&
  a.streaming === b.streaming &&
  a.at === b.at &&
  a.name === b.name &&
  a.pages.length === b.pages.length &&
  a.pages.every(
    (page, index) =>
      page.pageId === b.pages[index]!.pageId && page.cardKey === b.pages[index]!.cardKey,
  );

let loading = false;
export const olderProblemStore = createStore(false);
export async function loadOlder() {
  const cursor = chatStore.get()?.earlier;
  if (loading || !cursor) return;
  loading = true;
  olderProblemStore.set(false);
  try {
    const older = await call<ChatState>(`/api/chat?before=${encodeURIComponent(cursor)}`);
    chatStore.set((now) => {
      if (now === null || now.earlier !== cursor) return now;
      const known = new Set(now.entries.map((entry) => entry.id));
      return {
        ...now,
        entries: [...older.entries.filter((entry) => !known.has(entry.id)), ...now.entries],
        earlier: older.earlier,
      };
    });
  } catch {
    olderProblemStore.set(true);
  } finally {
    loading = false;
  }
}

let isCardInFlight: (key: string) => boolean = () => false;
export function registerInFlightCardCheck(fn: (key: string) => boolean) {
  isCardInFlight = fn;
}

const stream = listen(
  "/api/events",
  (data) => {
    const event = JSON.parse(data) as DeskEvent;
    if (event.type === "state") {
      const hadLiveState = liveStateStore.get();
      const prev = hadLiveState ? deskStateStore.get() : null;
      if (
        event.state.demoClosed &&
        event.state.demoClosed.length > 0 &&
        closedCardsStore.get().length === 0
      ) {
        closedCardsStore.set(sortClosedCardsDesc(event.state.demoClosed));
      }
      const nextKeys = new Set(event.state.cards.map((card) => card.key));
      if (prev !== null) {
        const existingClosed = new Set(closedCardsStore.get().map((item) => item.key));
        for (const card of prev.cards) {
          if (
            !nextKeys.has(card.key) &&
            !existingClosed.has(card.key) &&
            !isMachineOff(event.state, card)
          ) {
            recordClosedCard(card, "closed");
          }
        }
        // Only drop closed entries that genuinely reopened on server and are not mid-send in outbox.
        if (
          closedCardsStore.get().some((item) => nextKeys.has(item.key) && !isCardInFlight(item.key))
        ) {
          closedCardsStore.set((items) =>
            items.filter((item) => !nextKeys.has(item.key) || isCardInFlight(item.key)),
          );
        }
      }
      const synced = event.state.cards.filter((card) => card.cardId);
      saveEdits(confirmCardEdits(edits, synced));
      if (pendingSnooze.size > 0) {
        const byKey = new Map(event.state.cards.map((card) => [card.key, card] as const));
        for (const [key, target] of pendingSnooze) {
          const live = byKey.get(key);
          if (!live) {
            pendingSnooze.delete(key);
          } else if (target === null) {
            if (!live.snoozedUntil && live.status !== "aside") pendingSnooze.delete(key);
          } else if (
            live.snoozedUntil === target ||
            (live.status === "aside" && isIndefiniteSnooze(target))
          ) {
            pendingSnooze.delete(key);
          }
        }
      }
      const known = new Set(
        prev?.cards
          .filter((card) => card.cardId && !isMachineOff(prev, card))
          .map((card) => card.key),
      );
      const retry = synced.filter(
        (card) =>
          !isMachineOff(event.state, card) && (!known.has(card.key) || missed.has(card.key)),
      );
      for (const card of retry) missed.delete(card.key);
      replayCardEdits(retry, edits, new Set(seenStore.get()), sendCardEdit);
      latestLiveState = event.state;
      liveStateStore.set(true);
      deskStateStore.set(project(event.state));
      scheduleSnapshotSave();
    } else if (event.type === "chat") {
      chatStore.set((before) => {
        const merged = mergeChat(before, event.chat);
        latestLiveChat = merged;
        return merged;
      });
      scheduleSnapshotSave();
    } else if (event.type === "skills") {
      skillsStore.set(event.skills);
    }
    // `signed-out` also comes when the server stops. The next try tells: only a 401 leads to /login.
  },
  {
    onAuthDenied: () => {
      clearLiveStateOnAuthDenied();
    },
  },
);

function clearLiveStateOnAuthDenied() {
  cancelPendingSnapshotSave();
  latestLiveState = null;
  latestLiveChat = null;
  deskStateStore.set(null);
  chatStore.set(null);
  stream.stop();
}

authDeniedStore.subscribe(() => {
  if (authDeniedStore.get()) clearLiveStateOnAuthDenied();
});
window.addEventListener(AUTH_DENIED_EVENT, () => {
  if (!authDeniedStore.get()) markAuthDenied();
  clearLiveStateOnAuthDenied();
});
export const onlineStore = stream.online;

let skillsFallbackRequested = false;
onlineStore.subscribe(() => {
  if (onlineStore.get() && skillsStore.get() === null && !skillsFallbackRequested) {
    skillsFallbackRequested = true;
    void call<DeskSlashCatalog>("/api/skills")
      .then((catalog) => {
        if (skillsStore.get() === null) skillsStore.set(catalog);
      })
      .catch(() => {
        skillsFallbackRequested = false;
      });
  }
});

export const isMachineOff = (state: DeskState, card: Pick<DeskCard, "environmentId">) => {
  const env = state.environments.find((it) => it.id === card.environmentId);
  return env === undefined || !env.online;
};
