import { describe, expect, it } from "@effect/vitest";

import {
  cosmosViewKeeps,
  findCosmosBinding,
  resolveCosmosThreadGroup,
  type CosmosConsoleConfig,
} from "./cosmosConsole.ts";

const config: CosmosConsoleConfig = {
  hqUrl: "https://hq.example.com",
  decisionsUrl: "https://hq.example.com/?tab=decisions",
  bindings: [
    { organization: "citata", project: "fridman", t3Project: "/runs/citata/fridman" },
    { organization: "cosmos", t3Project: "/runs/cosmos/" },
    { organization: "warm", t3Project: "project-warm" },
  ],
  projects: [
    { slug: "fridman", organization: "citata" },
    { slug: "todoer", organization: "cosmos" },
  ],
};

const project = (id: string, workspaceRoot: string) => ({ id, workspaceRoot });

describe("findCosmosBinding", () => {
  it("matches by project id, or by a path in the workspace root", () => {
    expect(findCosmosBinding(config, project("p1", "/runs/cosmos"))?.organization).toBe("cosmos");
    expect(findCosmosBinding(config, project("p2", "/runs/citata"))?.project).toBe("fridman");
    expect(findCosmosBinding(config, project("project-warm", "/x"))?.organization).toBe("warm");
    expect(findCosmosBinding(config, project("p3", "/runs/cosmos-other"))).toBeNull();
    expect(findCosmosBinding(undefined, project("p1", "/runs/cosmos"))).toBeNull();
  });
});

describe("resolveCosmosThreadGroup", () => {
  it("names the Project by its own folder, else by the first folder under the Organization", () => {
    const cosmos = project("p1", "/runs/cosmos");
    expect(
      resolveCosmosThreadGroup(config, cosmos, { worktreePath: "/runs/cosmos/todoer/wt-1" }),
    ).toEqual({ organization: "cosmos", project: "todoer" });
    expect(resolveCosmosThreadGroup(config, cosmos, { worktreePath: null })).toEqual({
      organization: "cosmos",
      project: null,
    });
    expect(
      resolveCosmosThreadGroup(config, cosmos, { worktreePath: "/runs/cosmos/unknown" }),
    ).toEqual({ organization: "cosmos", project: null });
    expect(
      resolveCosmosThreadGroup(config, project("p2", "/runs/citata"), {
        worktreePath: "/runs/citata/fridman",
      }),
    ).toEqual({ organization: "citata", project: "fridman" });
    expect(
      resolveCosmosThreadGroup(config, project("p9", "/elsewhere"), { worktreePath: null }),
    ).toBeNull();
  });
});

describe("cosmosViewKeeps", () => {
  it("keeps threads of the chosen Organization or Project", () => {
    const group = { organization: "cosmos", project: "todoer" };
    expect(cosmosViewKeeps({ kind: "all" }, group)).toBe(true);
    expect(cosmosViewKeeps({ kind: "organization", id: "cosmos" }, group)).toBe(true);
    expect(cosmosViewKeeps({ kind: "organization", id: "citata" }, group)).toBe(false);
    expect(cosmosViewKeeps({ kind: "project", slug: "todoer" }, group)).toBe(true);
    expect(cosmosViewKeeps({ kind: "project", slug: "fridman" }, group)).toBe(false);
  });
});
