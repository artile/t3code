import { cardBucketOf } from "@t3tools/shared/cardPriority";

import { createStore, keep, readKept, type Store } from "./store.ts";
import type { DeskCardKind, DeskTier } from "./types.ts";

export type DeskGroupScope = "waiting" | "aside" | "closed";

export interface DeskGroup<T> {
  readonly groupKey: string;
  readonly items: readonly T[];
}

export const deskGroupKey = (item: {
  readonly environmentId: string;
  readonly threadId: string;
}): string => `${item.environmentId}:${item.threadId}`;

/** Bucket-aware group key matching T3's COSM-907 `stackGroupKey` (`bucket:env:thread`). */
export const deskBucketGroupKey = (item: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly kind: DeskCardKind;
  readonly tier?: DeskTier | undefined;
  readonly tierOverride?: DeskTier | undefined;
}): string => `${cardBucketOf(item)}:${deskGroupKey(item)}`;

export const deskCollapsedGroupId = (scope: DeskGroupScope, groupKey: string): string =>
  `${scope}:${groupKey}`;

/** Preserves the order of each group's first appearance. */
export function groupDeskItems<T>(items: readonly T[], keyOf: (item: T) => string): DeskGroup<T>[] {
  const byKey = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const bucket = byKey.get(key);
    if (bucket) {
      bucket.push(item);
    } else {
      byKey.set(key, [item]);
    }
  }
  return [...byKey.entries()].map(([groupKey, grouped]) => ({ groupKey, items: grouped }));
}

/** Single-card groups have no collapsible header and always remain visible. */
export function isDeskGroupCollapsed(
  scope: DeskGroupScope,
  group: Pick<DeskGroup<unknown>, "groupKey" | "items">,
  collapsed: ReadonlySet<string>,
): boolean {
  return group.items.length > 1 && collapsed.has(deskCollapsedGroupId(scope, group.groupKey));
}

export function visibleDeskGroupItems<T>(
  groups: readonly DeskGroup<T>[],
  scope: DeskGroupScope,
  collapsed: ReadonlySet<string>,
): T[] {
  return groups.flatMap((group) =>
    isDeskGroupCollapsed(scope, group, collapsed) ? [] : group.items,
  );
}

export function findCollapsedDeskGroupIdFor<T>(
  groups: readonly DeskGroup<T>[],
  scope: DeskGroupScope,
  groupKey: string,
  collapsed: ReadonlySet<string>,
): string | null {
  const group = groups.find((candidate) => candidate.groupKey === groupKey);
  if (!group || !isDeskGroupCollapsed(scope, group, collapsed)) return null;
  return deskCollapsedGroupId(scope, groupKey);
}

export interface CollapsedGroupsStore {
  readonly store: Store<ReadonlySet<string>>;
  readonly toggle: (scope: DeskGroupScope, groupKey: string) => void;
  readonly expand: (scope: DeskGroupScope, groupKey: string) => void;
  readonly expandById: (id: string) => void;
  readonly collapse: (scope: DeskGroupScope, groupKey: string) => void;
  readonly expandScope: (scope: DeskGroupScope) => void;
  readonly clear: () => void;
}

export function createCollapsedGroupsStore(storageKey: string): CollapsedGroupsStore {
  const initial = readKept<readonly string[]>(storageKey, []);
  const initialSet = new Set(
    Array.isArray(initial) ? initial.filter((x) => typeof x === "string") : [],
  );
  const store = createStore<ReadonlySet<string>>(initialSet);

  const persist = (next: ReadonlySet<string>) => {
    store.set(next);
    keep(storageKey, [...next]);
  };

  return {
    store,
    toggle(scope, groupKey) {
      const id = deskCollapsedGroupId(scope, groupKey);
      const next = new Set(store.get());
      if (next.has(id)) next.delete(id);
      else next.add(id);
      persist(next);
    },
    expand(scope, groupKey) {
      const id = deskCollapsedGroupId(scope, groupKey);
      if (!store.get().has(id)) return;
      const next = new Set(store.get());
      next.delete(id);
      persist(next);
    },
    expandById(id) {
      if (!store.get().has(id)) return;
      const next = new Set(store.get());
      next.delete(id);
      persist(next);
    },
    collapse(scope, groupKey) {
      const id = deskCollapsedGroupId(scope, groupKey);
      if (store.get().has(id)) return;
      const next = new Set(store.get());
      next.add(id);
      persist(next);
    },
    expandScope(scope) {
      const prefix = `${scope}:`;
      const current = store.get();
      let changed = false;
      const next = new Set<string>();
      for (const id of current) {
        if (id.startsWith(prefix)) {
          changed = true;
        } else {
          next.add(id);
        }
      }
      if (changed) persist(next);
    },
    clear() {
      if (store.get().size === 0) return;
      persist(new Set());
    },
  };
}
