import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { parseCosmosConsole } from "./CosmosConsole.ts";

describe("parseCosmosConsole", () => {
  it("maps the TOML file to the console config", () => {
    const config = parseCosmosConsole(`
[hq]
url = "https://hq.example.com/"

[[binding]]
organization = "warmdevs"
project = "cosmos"
t3_project = "/Users/tao/Projects/cosmos"
`);
    expect(Option.getOrNull(config)).toEqual({
      hqUrl: "https://hq.example.com",
      decisionsUrl: "https://hq.example.com/decisions",
      bindings: [
        { organization: "warmdevs", project: "cosmos", t3Project: "/Users/tao/Projects/cosmos" },
      ],
    });
  });

  it("gives nothing for a file without an HQ url", () => {
    expect(Option.isNone(parseCosmosConsole(`[[binding]]\norganization = "a"`))).toBe(true);
    expect(Option.isNone(parseCosmosConsole("not = [toml"))).toBe(true);
  });
});
