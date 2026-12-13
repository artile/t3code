import { describe, expect, it } from "@effect/vitest";

import { findCosmosBinding, type CosmosConsoleConfig } from "./cosmosConsole.ts";

const config: CosmosConsoleConfig = {
  hqUrl: "https://hq.example.com",
  decisionsUrl: "https://hq.example.com/decisions",
  bindings: [
    { organization: "warmdevs", project: "cosmos", t3Project: "/work/cosmos/" },
    { organization: "warmdevs", project: "todoer", t3Project: "Todoer" },
  ],
};

describe("findCosmosBinding", () => {
  it("matches by workspace root, then by title", () => {
    expect(findCosmosBinding(config, { workspaceRoot: "/work/cosmos", title: "x" })?.project).toBe(
      "cosmos",
    );
    expect(findCosmosBinding(config, { workspaceRoot: "/a", title: "Todoer" })?.project).toBe(
      "todoer",
    );
    expect(findCosmosBinding(config, { workspaceRoot: "/work/other", title: "x" })).toBeNull();
    expect(findCosmosBinding(undefined, { workspaceRoot: "/work/cosmos", title: "x" })).toBeNull();
  });
});
