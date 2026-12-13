import { describe, expect, it } from "vite-plus/test";

import {
  checkForkDesktopVersion,
  ForkVersionError,
  resolveForkDesktopVersion,
  type ForkVersionSources,
} from "./fork-desktop-version.ts";

const TAG = "v0.1.17-nightly.20261213.6145";
const VERSION = "0.1.17-nightly.20261213.6145";
const fullAssets = [
  "SHA256SUMS",
  `t3-${VERSION}-linux-x64.tar.gz`,
  `t3-${VERSION}-linux-arm64.tar.gz`,
  `t3-${VERSION}-darwin-arm64.tar.gz`,
  "T3-Code-0.1.17-nightly.20261213.6145-arm64.dmg",
];
const sources = (
  tag: string | undefined,
  assets: ReadonlyArray<string> | "no release" = fullAssets,
): ForkVersionSources => ({
  nearestNightlyTag: () => tag,
  releaseAssets: () => (assets === "no release" ? undefined : assets),
});

describe("resolveForkDesktopVersion", () => {
  it("takes the version of the upstream nightly tag the fork sits on", () => {
    expect(resolveForkDesktopVersion(sources(TAG))).toEqual({ tag: TAG, version: VERSION });
  });

  it("fails clearly when upstream has no such release", () => {
    expect(() => resolveForkDesktopVersion(sources(TAG, "no release"))).toThrow(
      new ForkVersionError(
        `pingdotgg/t3code has no release ${TAG}. SSH routes download t3 ${VERSION} from it and would fail with 404. Rebase the fork onto a published nightly.`,
      ),
    );
  });

  it("fails when the release lacks an archive an SSH route downloads", () => {
    const assets = fullAssets.filter((name) => !name.includes("linux-arm64"));
    expect(() => resolveForkDesktopVersion(sources(TAG, assets))).toThrow(
      `lacks t3-${VERSION}-linux-arm64.tar.gz`,
    );
  });

  it("fails without a reachable nightly tag or with a tag of another shape", () => {
    expect(() => resolveForkDesktopVersion(sources(undefined))).toThrow(
      "No upstream nightly tag is reachable from HEAD",
    );
    expect(() => resolveForkDesktopVersion(sources("v0.1.17"))).toThrow(
      "v0.1.17 is not an upstream nightly tag.",
    );
  });
});

describe("checkForkDesktopVersion", () => {
  it("accepts the upstream version and refuses a fork's own nightly number", () => {
    expect(checkForkDesktopVersion(sources(TAG), VERSION)).toBe(VERSION);
    expect(() => checkForkDesktopVersion(sources(TAG), "0.1.17-nightly.20261213.6146")).toThrow(
      `The build is 0.1.17-nightly.20261213.6146, but the fork sits on upstream ${VERSION}.`,
    );
  });
});
