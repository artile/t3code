import { describe, expect, it } from "vite-plus/test";

import {
  createCollapsedGroupsStore,
  deskCollapsedGroupId,
  deskGroupKey,
  findCollapsedDeskGroupIdFor,
  groupDeskItems,
  isDeskGroupCollapsed,
  visibleDeskGroupItems,
} from "./groups.ts";

interface Item {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
}

const mk = (env: string, thread: string, card: string): Item => ({
  key: `${env}:${thread}:${card}`,
  environmentId: env,
  threadId: thread,
});

describe("groups", () => {
  it("groups items by thread key while preserving first-appearance order", () => {
    const items = [
      mk("env1", "t1", "c1"),
      mk("env1", "t2", "c2"),
      mk("env1", "t1", "c3"),
      mk("env2", "t1", "c4"),
    ];
    const groups = groupDeskItems(items, deskGroupKey);
    expect(groups.map((g) => g.groupKey)).toEqual(["env1:t1", "env1:t2", "env2:t1"]);
    expect(groups[0]!.items.map((i) => i.key)).toEqual(["env1:t1:c1", "env1:t1:c3"]);
    expect(groups[1]!.items.map((i) => i.key)).toEqual(["env1:t2:c2"]);
  });

  it("never collapses single-card groups and only hides multi-card collapsed groups", () => {
    const items = [mk("env1", "t1", "c1"), mk("env1", "t1", "c2"), mk("env1", "t2", "c3")];
    const groups = groupDeskItems(items, deskGroupKey);
    const collapsed = new Set([
      deskCollapsedGroupId("waiting", "env1:t1"),
      deskCollapsedGroupId("waiting", "env1:t2"),
    ]);

    expect(isDeskGroupCollapsed("waiting", groups[0]!, collapsed)).toBe(true);
    expect(isDeskGroupCollapsed("waiting", groups[1]!, collapsed)).toBe(false);
    expect(visibleDeskGroupItems(groups, "waiting", collapsed).map((i) => i.key)).toEqual([
      "env1:t2:c3",
    ]);
    expect(findCollapsedDeskGroupIdFor(groups, "waiting", "env1:t1", collapsed)).toBe(
      "waiting:env1:t1",
    );
    expect(findCollapsedDeskGroupIdFor(groups, "waiting", "env1:t2", collapsed)).toBeNull();
  });

  it("scopes collapse state independently across waiting, aside, and closed", () => {
    const store = createCollapsedGroupsStore("test:desk:groups");
    store.toggle("waiting", "env1:t1");
    store.toggle("closed", "env1:t1");
    expect(store.store.get().has("waiting:env1:t1")).toBe(true);
    expect(store.store.get().has("closed:env1:t1")).toBe(true);

    store.expandScope("waiting");
    expect(store.store.get().has("waiting:env1:t1")).toBe(false);
    expect(store.store.get().has("closed:env1:t1")).toBe(true);

    store.expandById("closed:env1:t1");
    expect(store.store.get().size).toBe(0);
  });
});
