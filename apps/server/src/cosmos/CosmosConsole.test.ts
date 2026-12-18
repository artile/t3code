import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { parseCosmosConsole } from "./CosmosConsole.ts";

const FILE = `
hq_url = "https://hq.example.com/"
category = "CosmOS"
auto_compact = "off"

[run]
mcp_servers = ["cosmos"]

[box.macmax]
t3_server = "t3-code-server"

[box.remo-dev]
t3_server = "t3-code-server-remo"
t3_environment = "env-remo"

[organization.vhr]
t3 = true
box = "remo-dev"
t3_project = "/home/tao/cosmos-runs/vhr"

[organization.cosmos]
t3 = true
box = "macmax"
t3_project = "/runs/cosmos"

[organization.citata]
t3 = false
box = "macmax"
t3_project = "/runs/citata"

[project.fridman]
organization = "citata"
t3 = true
t3_project = "/runs/citata/fridman"
t3_thread = "mcp:coop-fp"
t3_title = "coop FP"

[project.todoer]
organization = "cosmos"

[project.stable]
organization = "cosmos"
t3 = false

[operator.tao]
actor = "founder-tao"
`;

describe("parseCosmosConsole", () => {
  it("compiles the console file into bindings, lists and operators", () => {
    const console = Option.getOrThrow(parseCosmosConsole(FILE));
    expect(console.config).toEqual({
      hqUrl: "https://hq.example.com",
      decisionsUrl: "https://hq.example.com/?tab=decisions",
      category: "CosmOS",
      autoCompact: "off",
      bindings: [
        {
          organization: "citata",
          project: "fridman",
          t3Project: "/runs/citata/fridman",
          box: "macmax",
        },
        { organization: "vhr", t3Project: "/home/tao/cosmos-runs/vhr", box: "remo-dev" },
        { organization: "cosmos", t3Project: "/runs/cosmos", box: "macmax" },
      ],
      boxes: [{ id: "macmax" }, { id: "remo-dev", t3Environment: "env-remo" }],
      organizations: [{ id: "vhr" }, { id: "cosmos" }, { id: "citata" }],
      projects: [
        {
          slug: "fridman",
          organization: "citata",
          t3Thread: "mcp:coop-fp",
          t3Title: "coop FP",
        },
        { slug: "todoer", organization: "cosmos" },
      ],
    });
    expect([...console.operators]).toEqual([["tao", "founder-tao"]]);
  });

  it("gives nothing for a file without an HQ url or with bad TOML", () => {
    expect(Option.isNone(parseCosmosConsole(`[organization.a]\nt3 = true`))).toBe(true);
    expect(Option.isNone(parseCosmosConsole("not = [toml"))).toBe(true);
  });
});
