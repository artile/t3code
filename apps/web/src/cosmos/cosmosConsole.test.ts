import type { CosmosConsoleConfig } from "@t3tools/contracts/cosmosConsole";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveCosmosProjectKeys,
  resolveEnvironmentCosmosConsoles,
  sameCosmosConsole,
} from "./cosmosConsole";

const target = (view?: { readonly grouping: "none" | "organization-project" }) => ({
  environmentId: "env" as EnvironmentId,
  config: {
    hqUrl: "https://hq.example.com",
    decisionsUrl: "https://hq.example.com/?tab=decisions",
    bindings: [],
    ...(view === undefined ? {} : { view: { filter: { kind: "all" as const }, ...view } }),
  },
});

describe("sameCosmosConsole", () => {
  it("sees a saved view that arrives after a snapshot without one", () => {
    expect(sameCosmosConsole(target(), target())).toBe(true);
    expect(sameCosmosConsole(target({ grouping: "organization-project" }), target())).toBe(false);
    expect(sameCosmosConsole(null, null)).toBe(true);
    expect(sameCosmosConsole(target(), null)).toBe(false);
  });
});

describe("resolveEnvironmentCosmosConsoles", () => {
  const primary = "macmax" as EnvironmentId;
  const remo = "env-remo" as EnvironmentId;
  const vps = "env-vps" as EnvironmentId;
  const console: CosmosConsoleConfig = {
    hqUrl: "https://hq.example.com",
    decisionsUrl: "https://hq.example.com/?tab=decisions",
    bindings: [
      {
        organization: "cosmos",
        project: "cosmos",
        box: "macmax",
        t3Project: "/Users/admin/cosmos-runs/cosmos",
      },
      {
        organization: "myremotely",
        project: "vhr",
        box: "remo-dev",
        t3Project: "/home/tao/cosmos-runs/vhr",
      },
      // An Organization's own folder holds the operator's own work, not a Cooperator's.
      { organization: "myremotely", box: "remo-dev", t3Project: "/home/tao/orgs/myremotely" },
    ],
    projects: [
      { slug: "cosmos", organization: "cosmos", t3Thread: "coop-cosmos", t3Title: "coop COSM" },
      { slug: "vhr", organization: "myremotely", t3Thread: "coop-vhr", t3Title: "coop VHR" },
    ],
    boxes: [{ id: "macmax" }, { id: "remo-dev", t3Environment: remo }],
    operator: { t3User: "tao", actorId: "founder-tao" },
  };
  const configs = new Map<EnvironmentId, { cosmosConsole?: CosmosConsoleConfig }>([
    [primary, { cosmosConsole: console }],
    [remo, {}],
    [vps, {}],
  ]);

  it("applies the primary console to a host that a Box names, and marks it borrowed", () => {
    const consoles = resolveEnvironmentCosmosConsoles(configs, primary);
    expect(consoles.get(primary)).toEqual({ config: console, borrowed: false });
    expect(consoles.get(remo)?.borrowed).toBe(true);
    expect(consoles.get(remo)?.config.bindings.map((binding) => binding.project)).toEqual([
      "vhr",
      undefined,
    ]);
    expect(consoles.get(remo)?.config.operator).toBeUndefined();
    expect(consoles.has(vps)).toBe(false);
  });

  it("puts the Cooperator projects of a borrowed host in the CosmOS keys, by its own Box paths", () => {
    const keys = resolveCosmosProjectKeys(
      [
        { environmentId: remo, id: "r1", workspaceRoot: "/home/tao/cosmos-runs/vhr" },
        { environmentId: remo, id: "r3", workspaceRoot: "/home/tao/orgs/myremotely" },
        { environmentId: remo, id: "r2", workspaceRoot: "/Users/admin/cosmos-runs/cosmos" },
        { environmentId: vps, id: "v1", workspaceRoot: "/home/tao/cosmos-runs/vhr" },
        { environmentId: primary, id: "m1", workspaceRoot: "/Users/admin/cosmos-runs/cosmos" },
      ],
      resolveEnvironmentCosmosConsoles(configs, primary),
    );
    expect([...keys].toSorted()).toEqual(["env-remo:r1", "macmax:m1"]);
  });

  it("leaves out a Project that shares its Organization's own folder", () => {
    const shared: CosmosConsoleConfig = {
      ...console,
      bindings: [
        { organization: "cosmos", project: "cosmos", box: "macmax", t3Project: "/root/cosmos" },
        { organization: "cosmos", box: "macmax", t3Project: "/root/cosmos" },
      ],
    };
    const keys = resolveCosmosProjectKeys(
      [{ environmentId: primary, id: "m1", workspaceRoot: "/root/cosmos" }],
      new Map([[primary, { config: shared }]]),
    );
    expect(keys.size).toBe(0);
  });

  it("lends nothing when no host has a console", () => {
    expect(resolveEnvironmentCosmosConsoles(new Map([[remo, {}]]), null).size).toBe(0);
  });
});
