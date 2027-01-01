export const CARD_KIND_RANK = {
  urgent: 0,
  blocker: 1,
  decision: 2,
  alert: 3,
  result: 4,
  current: 5,
} as const;
export const CARD_TIER_RANK = { client: 0, product: 1, internal: 2, personal: 3 } as const;
export type CardPriorityKind = keyof typeof CARD_KIND_RANK;
export type CardTier = keyof typeof CARD_TIER_RANK;

interface Tiered {
  readonly tier?: CardTier | undefined;
  readonly tierOverride?: CardTier | undefined;
}
interface Priority extends Tiered {
  readonly kind: CardPriorityKind;
}
export interface QueueCard extends Priority {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly createdAt: string | number;
}

export const effectiveTierOf = (item: Tiered) => item.tierOverride ?? item.tier ?? "internal";

export function cardBucketOf(item: Priority) {
  switch (item.kind) {
    case "urgent":
      return 0;
    case "result":
      return 5;
    case "current":
      return 6;
    default:
      return 1 + CARD_TIER_RANK[effectiveTierOf(item)];
  }
}

const compare = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
const group = (item: QueueCard) =>
  JSON.stringify([cardBucketOf(item), item.environmentId, item.threadId]);

export function sortCardsCanonical<T extends QueueCard>(items: readonly T[]): T[] {
  const sorted = [...items].sort(
    (a, b) =>
      cardBucketOf(a) - cardBucketOf(b) ||
      CARD_KIND_RANK[a.kind] - CARD_KIND_RANK[b.kind] ||
      CARD_TIER_RANK[effectiveTierOf(a)] - CARD_TIER_RANK[effectiveTierOf(b)] ||
      compare(a.createdAt, b.createdAt) ||
      compare(a.key, b.key),
  );
  const groups = new Map<string, T[]>();
  for (const item of sorted) {
    const key = group(item);
    const siblings = groups.get(key);
    if (siblings) siblings.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()].flat();
}

export function selectNextCard<T extends QueueCard>(
  waiting: readonly T[],
  left?: QueueCard | null,
): T | undefined {
  if (!left) return waiting[0];
  const siblings = group(left);
  const rest = waiting.filter((item) => item.key !== left.key);
  return rest.find((item) => group(item) === siblings) ?? rest[0];
}

export function compareClosedAtDesc(
  a: { readonly closedAt: string },
  b: { readonly closedAt: string },
): number {
  const aMs = Date.parse(a.closedAt);
  const bMs = Date.parse(b.closedAt);
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (aValid && bValid) return bMs - aMs;
  if (aValid !== bValid) return aValid ? -1 : 1;
  return b.closedAt.localeCompare(a.closedAt);
}

export function sortClosedCardsDesc<T extends { readonly closedAt: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort(compareClosedAtDesc);
}

export const extractTicketId = (text: string) =>
  /\b(?:MR|COSM|VHR|MAL|FP|INT|TODO|OPTI|LAND|MK|CTT)-\d+\b/.exec(text)?.[0];
