// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/extends-native-error -- Plain Node CLI run by fork:build and omp-fork-app.sh; no Effect channel.
import * as NodeChildProcess from "node:child_process";

/**
 * Fork: the desktop build's version is the upstream nightly tag the fork sits on. SSH routes start
 * t3 of the desktop's own version on the remote host and download it from the upstream releases,
 * so a version upstream never published fails there with a 404.
 */
export const UPSTREAM_REPOSITORY = "pingdotgg/t3code";
const NIGHTLY_TAG_PATTERN = "v[0-9]*-nightly.*";
const NIGHTLY_TAG = /^v(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)$/;
/** The archives an SSH route downloads (packages/ssh/src/tunnel.ts). */
const requiredAssets = (version: string) => [
  "SHA256SUMS",
  `t3-${version}-linux-x64.tar.gz`,
  `t3-${version}-linux-arm64.tar.gz`,
  `t3-${version}-darwin-arm64.tar.gz`,
];

export class ForkVersionError extends Error {}

export interface ForkVersionSources {
  /** The nearest upstream nightly tag reachable from HEAD, or undefined. */
  readonly nearestNightlyTag: () => string | undefined;
  /** Asset names of that upstream release, or undefined when upstream has no such release. */
  readonly releaseAssets: (tag: string) => ReadonlyArray<string> | undefined;
}

export function resolveForkDesktopVersion(sources: ForkVersionSources): {
  readonly tag: string;
  readonly version: string;
} {
  const tag = sources.nearestNightlyTag();
  if (!tag) {
    throw new ForkVersionError(
      "No upstream nightly tag is reachable from HEAD. Fetch the tags (git fetch upstream --tags) and rebase the fork onto a nightly tag.",
    );
  }
  const version = NIGHTLY_TAG.exec(tag)?.[1];
  if (!version) throw new ForkVersionError(`${tag} is not an upstream nightly tag.`);
  const assets = sources.releaseAssets(tag);
  if (!assets) {
    throw new ForkVersionError(
      `${UPSTREAM_REPOSITORY} has no release ${tag}. SSH routes download t3 ${version} from it and would fail with 404. Rebase the fork onto a published nightly.`,
    );
  }
  const missing = requiredAssets(version).filter((name) => !assets.includes(name));
  if (missing.length > 0) {
    throw new ForkVersionError(
      `Release ${tag} of ${UPSTREAM_REPOSITORY} lacks ${missing.join(", ")}. SSH routes need them; wait for the release to finish or use the previous nightly.`,
    );
  }
  return { tag, version };
}

/** A build version is valid only when it equals the version resolved from upstream. */
export function checkForkDesktopVersion(sources: ForkVersionSources, buildVersion: string): string {
  const { version } = resolveForkDesktopVersion(sources);
  if (buildVersion !== version) {
    throw new ForkVersionError(
      `The build is ${buildVersion}, but the fork sits on upstream ${version}. Fork builds keep the upstream nightly version; build with pnpm fork:build.`,
    );
  }
  return version;
}

const run = (command: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

export const liveSources = (cwd: string): ForkVersionSources => ({
  nearestNightlyTag: () => {
    try {
      return run("git", [
        "-C",
        cwd,
        "describe",
        "--tags",
        "--abbrev=0",
        "--match",
        NIGHTLY_TAG_PATTERN,
        "HEAD",
      ]);
    } catch {
      return undefined;
    }
  },
  releaseAssets: (tag) => {
    let output: string;
    try {
      output = run("gh", [
        "api",
        `repos/${UPSTREAM_REPOSITORY}/releases/tags/${tag}`,
        "--jq",
        ".assets[].name",
      ]);
    } catch (error) {
      const stderr = String((error as { stderr?: unknown }).stderr ?? "");
      if (/HTTP 404|Not Found/.test(stderr)) return undefined;
      throw new ForkVersionError(
        `Could not ask GitHub for release ${tag}: ${stderr.trim() || error}`,
      );
    }
    return output.split("\n").filter(Boolean);
  },
});

if (import.meta.main) {
  const [command = "resolve", value] = process.argv.slice(2);
  const sources = liveSources(new URL("../", import.meta.url).pathname);
  try {
    if (command === "resolve") console.log(resolveForkDesktopVersion(sources).version);
    else if (command === "check" && value) console.log(checkForkDesktopVersion(sources, value));
    else throw new ForkVersionError("Use: fork-desktop-version.ts resolve | check <version>");
  } catch (error) {
    console.error(error instanceof ForkVersionError ? error.message : error);
    process.exit(1);
  }
}
