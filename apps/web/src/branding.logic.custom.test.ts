import { describe, expect, it } from "vite-plus/test";
import { resolveCustomBrandName } from "./branding.logic";

describe("resolveCustomBrandName", () => {
  it("returns the fork name the installer set", () => {
    expect(resolveCustomBrandName({ baseName: "T3 Code", displayName: "Tao Code" })).toBe(
      "Tao Code",
    );
  });
  it("ignores the stock name", () => {
    expect(
      resolveCustomBrandName({ baseName: "T3 Code", displayName: "T3 Code (Nightly)" }),
    ).toBeNull();
    expect(resolveCustomBrandName({ baseName: "T3 Code", displayName: "T3 Code" })).toBeNull();
  });
  it("ignores missing branding", () => {
    expect(resolveCustomBrandName(null)).toBeNull();
    expect(resolveCustomBrandName({ baseName: "T3 Code", displayName: "  " })).toBeNull();
  });
});
