import type {
  ChatEntry,
  ChatState,
  DeskCard,
  DeskEvent,
  DeskImageAttachment,
  DeskState,
} from "../shared/protocol.ts";
import type { Drafts } from "./drafts.ts";
import { call, listen } from "./net.ts";
import { createKeptStore, createStore } from "./store.ts";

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

/** Null until the first event: the page must not say "no cards" before it knows. */
export const deskStateStore = createStore<DeskState | null>(null);
export const chatStore = createStore<ChatState | null>(null);

/** The card in front, and the way it came there. */
export interface Front {
  readonly key: string | null;
  readonly move: "open" | "next" | "previous" | "advance";
}
export const frontStore = createStore<Front>({ key: null, move: "open" });
export const showCard = (key: string | null, move: Front["move"]) => frontStore.set({ key, move });

export interface ClosedCard {
  readonly key: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly threadId: string;
  readonly threadTitle: string;
  readonly label?: string;
  readonly title: string;
  readonly kind: DeskCard["kind"];
  readonly createdAt?: string;
  readonly pageId?: string | null;
  readonly plain?: DeskCard["plain"];
  readonly sentText?: string;
  readonly drafts?: Drafts;
  readonly closedAt: string;
  readonly action: "answered" | "done" | "seen" | "closed";
}

/** In-memory snapshot of photos sent with reviewed cards (avoids blowing localStorage quota). */
const closedPhotos = new Map<string, readonly DeskImageAttachment[]>();
export const closedPhotosOf = (key: string): readonly DeskImageAttachment[] =>
  closedPhotos.get(key) ?? [];

/** Cards closed on this device or seen disappearing from the live stack (latest 30). */
export const closedCardsStore = createKeptStore<readonly ClosedCard[]>("desk:closed", []);
const KEPT_CLOSED = 30;
export function recordClosedCard(
  card: DeskCard,
  action: ClosedCard["action"],
  extra?: {
    readonly sentText?: string;
    readonly drafts?: Drafts;
    readonly attachments?: readonly DeskImageAttachment[];
  },
) {
  if (extra?.attachments && extra.attachments.length > 0) {
    closedPhotos.set(card.key, extra.attachments);
  }
  closedCardsStore.set((items) =>
    [
      {
        key: card.key,
        environmentId: card.environmentId,
        environmentLabel: card.environmentLabel,
        threadId: card.threadId,
        threadTitle: card.threadTitle,
        label: card.label,
        title: card.title,
        kind: card.kind,
        createdAt: card.createdAt,
        pageId: card.pageId,
        plain: card.plain,
        ...(extra?.sentText ? { sentText: extra.sentText } : {}),
        ...(extra?.drafts && Object.keys(extra.drafts).length > 0 ? { drafts: extra.drafts } : {}),
        closedAt: new Date().toISOString(),
        action,
      },
      ...items.filter((other) => other.key !== card.key),
    ].slice(0, KEPT_CLOSED),
  );
}

/** Cards put aside live on this device alone. */
export const asideStore = createKeptStore<readonly string[]>("desk:aside", []);
export const seenStore = createKeptStore<readonly string[]>("desk:seen", []);
const KEPT_KEYS = 300;
export const markSeen = (key: string) =>
  seenStore.set((seen) => (seen.includes(key) ? seen : [...seen, key].slice(-KEPT_KEYS)));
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

const stream = listen("/api/events", (data) => {
  const event = JSON.parse(data) as DeskEvent;
  if (event.type === "state") {
    const prev = deskStateStore.get();
    if (prev !== null) {
      const nextKeys = new Set(event.state.cards.map((card) => card.key));
      const existingClosed = new Set(closedCardsStore.get().map((item) => item.key));
      for (const card of prev.cards) {
        if (!nextKeys.has(card.key) && !existingClosed.has(card.key)) {
          recordClosedCard(card, "closed");
        }
      }
      if (closedCardsStore.get().some((item) => nextKeys.has(item.key))) {
        closedCardsStore.set((items) => items.filter((item) => !nextKeys.has(item.key)));
      }
    }
    deskStateStore.set(event.state);
  } else if (event.type === "chat") chatStore.set((before) => mergeChat(before, event.chat));
  // `signed-out` also comes when the server stops. The next try tells: only a 401 leads to /login.
});
export const onlineStore = stream.online;

export const isMachineOff = (state: DeskState, card: Pick<DeskCard, "environmentId">) =>
  state.environments.some((it) => it.id === card.environmentId && !it.online);

/** The card that comes up when `left` leaves: the next of its thread, else the nearest in the list. */
export function successorOf(
  waiting: readonly DeskCard[],
  order: readonly DeskCard[],
  left: DeskCard,
): DeskCard | null {
  const at = order.findIndex((card) => card.key === left.key);
  const nearest = [...order.slice(at + 1), ...order.slice(0, Math.max(0, at)).toReversed()].filter(
    (card) => card.key !== left.key && waiting.some((other) => other.key === card.key),
  );
  const seen = new Set(seenStore.get());
  return (
    nearest.find(
      (card) => card.threadId === left.threadId && card.environmentId === left.environmentId,
    ) ??
    waiting.find((card) => card.key !== left.key && !seen.has(card.key)) ??
    nearest[0] ??
    waiting.find((card) => card.key !== left.key) ??
    null
  );
}

const KIND_AGE = [
  [60, "хв"],
  [24, "год"],
] as const;
export function ageOf(iso: string, now: number) {
  let value = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(value >= 1)) return "щойно";
  for (const [size, unit] of KIND_AGE) {
    if (value < size) return `${value} ${unit}`;
    value = Math.floor(value / size);
  }
  return `${value} дн`;
}
