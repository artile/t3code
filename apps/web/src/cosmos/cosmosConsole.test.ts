import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { sameCosmosConsole } from "./cosmosConsole";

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
