import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { filterCosmosThreads } from "./cosmosView";

const env = "env" as EnvironmentId;
const thread = (id: string, worktreePath: string) => ({
  id,
  environmentId: env,
  projectId: "p1",
  worktreePath,
});
const resolver = {
  resolve: (input: { readonly worktreePath: string | null }) => ({
    organization: "cosmos",
    project: input.worktreePath?.split("/").at(-1) ?? null,
  }),
};

describe("filterCosmosThreads", () => {
  const threads = [thread("a", "/runs/todoer"), thread("b", "/runs/fridman")];
  it("keeps one Project's threads and the open thread, and passes all through unchanged", () => {
    const view = { filter: { kind: "project", slug: "todoer" }, grouping: "none" } as const;
    expect(filterCosmosThreads(threads, view, resolver, () => false).map((t) => t.id)).toEqual([
      "a",
    ]);
    expect(
      filterCosmosThreads(threads, view, resolver, (t) => t.id === "b").map((t) => t.id),
    ).toEqual(["a", "b"]);
    const all = { filter: { kind: "all" }, grouping: "none" } as const;
    expect(filterCosmosThreads(threads, all, resolver, () => false)).toBe(threads);
  });
});
