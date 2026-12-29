import {
  CARD_TIER_RANK,
  sortCardsCanonical,
  type QueueCard,
  type CardTier,
} from "@t3tools/shared/cardPriority";

export type CardEdit =
  | { readonly status: "open" | "aside" }
  | { readonly tierOverride: CardTier | null };
type Editable = {
  readonly seenAt?: number | undefined;
  readonly key: string;
  readonly status?: "open" | "aside" | undefined;
  readonly tierOverride?: CardTier | undefined;
};
interface PendingEdit {
  readonly status?: "open" | "aside";
  readonly tierOverride?: CardTier | null;
}
export type CardEdits = ReadonlyMap<string, PendingEdit>;

export function isCardAside(card: Editable, local: ReadonlySet<string>) {
  return card.status === "aside" || (card.status === undefined && local.has(card.key));
}

export function splitCardQueue<T extends Editable & QueueCard>(
  cards: readonly T[],
  local: ReadonlySet<string>,
) {
  const waiting: T[] = [];
  const aside: T[] = [];
  for (const card of cards) (isCardAside(card, local) ? aside : waiting).push(card);
  return { waiting: sortCardsCanonical(waiting), aside: sortCardsCanonical(aside) };
}

export function readCardEdits(raw: string | null): CardEdits {
  const edits = new Map<string, PendingEdit>();
  if (!raw) return edits;
  try {
    for (const [key, { status, tierOverride }] of JSON.parse(raw)) {
      if (typeof key !== "string") continue;
      edits.set(key, {
        ...(status === "open" || status === "aside" ? { status } : {}),
        ...(tierOverride === null ||
        (typeof tierOverride === "string" && Object.hasOwn(CARD_TIER_RANK, tierOverride))
          ? { tierOverride }
          : {}),
      });
    }
  } catch {
    return new Map();
  }
  return edits;
}

export function editCard(edits: CardEdits, key: string, change: CardEdit): CardEdits {
  const next = new Map(edits);
  next.delete(key);
  next.set(key, { ...edits.get(key), ...change });
  if (next.size > 300) next.delete(next.keys().next().value!);
  return next;
}

export function withCardEdits<T extends Editable>(item: T, edits: CardEdits): T {
  const edit = edits.get(item.key);
  if (!edit) return item;
  return {
    ...item,
    status: edit.status ?? item.status,
    tierOverride:
      edit.tierOverride === undefined ? item.tierOverride : (edit.tierOverride ?? undefined),
  };
}

// A successful RPC can precede the shell delta. Keep each field local until its echo,
// then let subsequent changes from other devices through.
export function confirmCardEdits(edits: CardEdits, cards: readonly Editable[]): CardEdits {
  if (!edits.size) return edits;
  let next: Map<string, PendingEdit> | undefined;
  for (const card of cards) {
    const edit = edits.get(card.key);
    if (!edit) continue;
    const status = edit.status === card.status ? undefined : edit.status;
    const tierOverride =
      edit.tierOverride === (card.tierOverride ?? null) ? undefined : edit.tierOverride;
    if (status === edit.status && tierOverride === edit.tierOverride) continue;
    next ??= new Map(edits);
    if (status === undefined && tierOverride === undefined) next.delete(card.key);
    else
      next.set(card.key, {
        ...(status ? { status } : {}),
        ...(tierOverride !== undefined ? { tierOverride } : {}),
      });
  }
  return next ?? edits;
}

/** Reapply unconfirmed fields when a hub ID first arrives or a connection returns. */
export function replayCardEdits<T extends Editable>(
  cards: readonly T[],
  edits: CardEdits,
  seen: ReadonlySet<string>,
  send: (item: T, change: CardEdit | "seen") => void,
) {
  for (const card of cards) {
    const edit = edits.get(card.key);
    if (card.seenAt === undefined && seen.has(card.key)) send(card, "seen");
    if (edit?.status !== undefined && edit.status !== card.status)
      send(card, { status: edit.status });
    if (edit?.tierOverride !== undefined && edit.tierOverride !== (card.tierOverride ?? null))
      send(card, { tierOverride: edit.tierOverride });
  }
}

/** Apply rapid consecutive edits to the same card in the order the reader made them. */
export function orderedCardWrites() {
  const writing = new Map<string, Promise<void>>();
  return (key: string, send: () => Promise<unknown>) => {
    const done = (writing.get(key) ?? Promise.resolve()).then(send).then(
      () => {},
      () => {},
    );
    writing.set(key, done);
    void done.then(() => {
      if (writing.get(key) === done) writing.delete(key);
    });
    return done;
  };
}
