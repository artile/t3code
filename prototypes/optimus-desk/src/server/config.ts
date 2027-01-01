// oxlint-disable effecttsgo/node-builtin-import -- a plain Node program, with no Effect runtime
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { BridgeConfig } from "../shared/protocol.ts";
import {
  DEFAULT_SCREENSHOT_TTL_MS,
  MAX_SCREENSHOT_TTL_MS,
  MIN_SCREENSHOT_TTL_MS,
} from "./screenshots.ts";

export interface CloudflareAccessConfig {
  /** Lowercase host(s) routed via cloudflared that require a valid CF Access JWT. */
  readonly hosts: readonly string[];
  /** Cloudflare Access team subdomain (for `<teamName>.cloudflareaccess.com`). */
  readonly teamName: string;
  /** Expected Application Audience (AUD) tag in the Access JWT. */
  readonly aud: string;
  /** Allowed email addresses, matched case-insensitively. */
  readonly allowedEmails: readonly string[];
  /** Optional HTTPS override for the JWKS certs endpoint. */
  readonly jwksUrl?: string;
  /** Optional HTTPS origin override for the expected `iss` claim. */
  readonly issuer?: string;
}

export interface ScreenshotIngestConfig {
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly tokenFile: string;
  readonly ttlMs: number;
}

export interface HeadlessBridgeConfig extends BridgeConfig {
  readonly listen: readonly (readonly [host: string, port: number])[];
  readonly fleetStatusPath?: string;
  readonly screenshotIngest?: ScreenshotIngestConfig;
}

export interface DeskConfig extends HeadlessBridgeConfig {
  readonly origins: readonly string[];
  /** Tailnet addresses of his own devices. Anybody else is refused before the sign-in page. */
  readonly peers: readonly string[];
  /** Optional Cloudflare Access JWT verification for public hosts behind cloudflared. */
  readonly cloudflareAccess?: CloudflareAccessConfig;
}

export const FAKE = process.env.OPTIMUS_DESK_FAKE === "1";
/** No sign-in at all: only with fake data, on loopback. */
export const OPEN = FAKE && process.env.OPTIMUS_DESK_OPEN === "1";
export const STATE =
  process.env.OPTIMUS_DESK_STATE ??
  (FAKE
    ? NodePath.join(NodeOS.tmpdir(), "optimus-desk-fake")
    : NodePath.join(NodeOS.homedir(), ".local/state/optimus-desk"));
export const VOICE_SOCKET = NodePath.join(STATE, "voice.sock");
export const BRIDGE_SOCKET = NodePath.join(STATE, "bridge.sock");

const TEAM_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateCloudflareAccess(
  value: unknown,
  originHosts: ReadonlySet<string>,
  listen: readonly (readonly [host: string, port: number])[],
): CloudflareAccessConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("config.json: cloudflareAccess must be an object");
  const cf = value as Record<string, unknown>;
  if (!Array.isArray(cf.hosts) || cf.hosts.length === 0)
    throw new Error("config.json: cloudflareAccess.hosts must be a non-empty array");
  const seenHosts = new Set<string>();
  const hosts: string[] = [];
  for (const host of cf.hosts) {
    if (typeof host !== "string" || host === "" || host !== host.toLowerCase())
      throw new Error("config.json: cloudflareAccess.hosts entries must be lowercase hostnames");
    if (!originHosts.has(host))
      throw new Error(`config.json: cloudflareAccess host ${host} is not in origins`);
    if (seenHosts.has(host))
      throw new Error(`config.json: duplicate cloudflareAccess host ${host}`);
    seenHosts.add(host);
    hosts.push(host);
  }
  if (typeof cf.teamName !== "string" || !TEAM_NAME_RE.test(cf.teamName))
    throw new Error("config.json: cloudflareAccess.teamName must be a valid Access team name");
  if (typeof cf.aud !== "string" || !/^\S+$/.test(cf.aud))
    throw new Error("config.json: cloudflareAccess.aud must be a non-empty string");
  if (
    !Array.isArray(cf.allowedEmails) ||
    cf.allowedEmails.length === 0 ||
    !cf.allowedEmails.every((email) => typeof email === "string" && EMAIL_RE.test(email))
  )
    throw new Error("config.json: cloudflareAccess.allowedEmails must list valid email addresses");

  let jwksUrl: string | undefined;
  if (cf.jwksUrl !== undefined) {
    if (typeof cf.jwksUrl !== "string")
      throw new Error("config.json: cloudflareAccess.jwksUrl must be an https URL");
    const parsed = new URL(cf.jwksUrl);
    if (parsed.protocol !== "https:")
      throw new Error("config.json: cloudflareAccess.jwksUrl must use https");
    jwksUrl = cf.jwksUrl;
  }

  let issuer: string | undefined;
  if (cf.issuer !== undefined) {
    if (
      typeof cf.issuer !== "string" ||
      new URL(cf.issuer).origin !== cf.issuer ||
      !cf.issuer.startsWith("https://")
    )
      throw new Error("config.json: cloudflareAccess.issuer must be a plain https origin");
    issuer = cf.issuer;
  }

  if (!listen.some(([host]) => host === "127.0.0.1" || host === "::1"))
    throw new Error("config.json: cloudflareAccess requires a 127.0.0.1 or ::1 listen entry");

  return {
    hosts,
    teamName: cf.teamName,
    aud: cf.aud,
    allowedEmails: cf.allowedEmails,
    ...(jwksUrl === undefined ? {} : { jwksUrl }),
    ...(issuer === undefined ? {} : { issuer }),
  };
}

/** Loopback (IPv4 or ::1) or the tailnet range. Never a wildcard, a LAN address or a name. */
function mayListen(host: string): boolean {
  if (host === "::1") return true;
  if (!NodeNet.isIPv4(host)) return false;
  const [a, b] = host.split(".").map(Number) as [number, number];
  return a === 127 || (a === 100 && b >= 64 && b < 128);
}

function validateAbsolutePath(label: string, path: string | undefined) {
  if (path !== undefined && (!NodePath.isAbsolute(path) || path.split(/[\\/]/).includes("..")))
    throw new Error(`${label} must be an absolute path without '..' segments`);
}

function parseScreenshotIngestConfig(
  env: NodeJS.ProcessEnv,
  bridgePort: number,
): ScreenshotIngestConfig | undefined {
  const tokenFile = env.OPTIMUS_DESK_SCREENSHOT_TOKEN_FILE?.trim() || undefined;
  if (!tokenFile) return undefined;
  validateAbsolutePath("OPTIMUS_DESK_SCREENSHOT_TOKEN_FILE", tokenFile);

  const rawPort = env.OPTIMUS_DESK_SCREENSHOT_INGEST_PORT?.trim();
  const port = rawPort ? Number(rawPort) : 4471;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("OPTIMUS_DESK_SCREENSHOT_INGEST_PORT must be a valid TCP port (1..65535)");
  }
  if (port === bridgePort) {
    throw new Error("OPTIMUS_DESK_SCREENSHOT_INGEST_PORT must differ from the bridge port");
  }

  const rawTtl = env.OPTIMUS_DESK_SCREENSHOT_TTL_MS?.trim();
  const ttlMs = rawTtl ? Number(rawTtl) : DEFAULT_SCREENSHOT_TTL_MS;
  if (!Number.isInteger(ttlMs) || ttlMs < MIN_SCREENSHOT_TTL_MS || ttlMs > MAX_SCREENSHOT_TTL_MS) {
    throw new Error(
      `OPTIMUS_DESK_SCREENSHOT_TTL_MS must be an integer between ${MIN_SCREENSHOT_TTL_MS} and ${MAX_SCREENSHOT_TTL_MS}`,
    );
  }

  return { host: "127.0.0.1", port, tokenFile, ttlMs };
}

export function readConfig(state = STATE): DeskConfig {
  NodeFS.mkdirSync(state, { recursive: true, mode: 0o700 });
  const port = Number(process.env.OPTIMUS_DESK_PORT) || undefined;
  const file = NodePath.join(state, "config.json");
  if (FAKE && (OPEN || !NodeFS.existsSync(file))) {
    const own = port ?? 4475;
    const more = process.env.OPTIMUS_DESK_ORIGINS?.split(",") ?? [];
    return {
      origins: [`http://localhost:${own}`, `http://127.0.0.1:${own}`, ...more],
      listen: [["127.0.0.1", own]],
      peers: [],
      environments: [],
      optimus: { environmentId: "", threadId: "" },
    };
  }
  const config = JSON.parse(NodeFS.readFileSync(file, "utf8")) as DeskConfig;
  validateAbsolutePath("fleetStatusPath", config.fleetStatusPath);
  const listen = config.listen.map(([host, own]) => [host, port ?? own] as const);
  const wrong = listen.find(([host]) => !mayListen(host));
  if (wrong) throw new Error(`config.json: the desk may not listen on ${wrong[0]}`);
  if (listen.length === 0 || config.origins.length === 0)
    throw new Error("config.json: listen and origins must not be empty");
  if (!Array.isArray(config.peers) || !config.peers.every((peer) => NodeNet.isIP(peer) !== 0))
    throw new Error("config.json: peers must list the addresses of his devices");
  const originHosts = new Set<string>();
  const nonTailnetHosts: string[] = [];
  for (const origin of config.origins) {
    const parsed = new URL(origin);
    if (parsed.origin !== origin || !origin.startsWith("https://"))
      throw new Error(`config.json: ${origin} is not a plain https origin`);
    originHosts.add(parsed.host);
    if (!parsed.hostname.endsWith(".ts.net")) nonTailnetHosts.push(parsed.host);
  }
  const cloudflareAccess =
    config.cloudflareAccess === undefined
      ? undefined
      : validateCloudflareAccess(config.cloudflareAccess, originHosts, listen);
  if (nonTailnetHosts.length > 0) {
    const protectedHosts = new Set(cloudflareAccess?.hosts ?? []);
    const unprotected = nonTailnetHosts.find((host) => !protectedHosts.has(host));
    if (unprotected !== undefined)
      throw new Error(
        `config.json: non-tailnet origin host ${unprotected} requires cloudflareAccess`,
      );
  }
  return {
    ...config,
    listen,
    ...(cloudflareAccess === undefined ? {} : { cloudflareAccess }),
  };
}

function parseOptionalEnvironments(
  raw: string | undefined,
  primaryId: string,
): readonly BridgeConfig["environments"][number][] {
  if (!raw?.trim()) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("DESK_OPTIONAL_ENVIRONMENTS must be a JSON array");
  const seen = new Set([primaryId]);
  const out: BridgeConfig["environments"][number][] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error("DESK_OPTIONAL_ENVIRONMENTS entries must be objects");
    }
    const { id, label, origin, tokenFile } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !/^[\w.-]{1,128}$/.test(id.trim())) {
      throw new Error(
        "DESK_OPTIONAL_ENVIRONMENTS: each entry requires an id of 1..128 safe chars (no ':')",
      );
    }
    if (seen.has(id.trim())) {
      throw new Error(`DESK_OPTIONAL_ENVIRONMENTS: duplicate environment id ${id.trim()}`);
    }
    if (typeof label !== "string" || label.trim() === "") {
      throw new Error("DESK_OPTIONAL_ENVIRONMENTS: each entry requires a non-empty label");
    }
    if (typeof origin !== "string" || origin.trim() === "") {
      throw new Error("DESK_OPTIONAL_ENVIRONMENTS: each entry requires an origin");
    }
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error("DESK_OPTIONAL_ENVIRONMENTS: invalid origin URL");
    }
    const loopback =
      url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "[::1]");
    if (url.origin !== origin || (url.protocol !== "https:" && !loopback)) {
      throw new Error(
        "DESK_OPTIONAL_ENVIRONMENTS: origin must be a plain https origin or loopback http origin",
      );
    }
    if (typeof tokenFile !== "string" || !NodePath.isAbsolute(tokenFile)) {
      throw new Error("DESK_OPTIONAL_ENVIRONMENTS: tokenFile must be an absolute path");
    }
    seen.add(id.trim());
    out.push({
      id: id.trim(),
      label: label.trim(),
      origin,
      tokenFile,
      optional: true,
    });
  }
  return out;
}

/** The tunnel terminates on this host. Never inherit the full Desk's listeners or origins. */
export function headlessConfig(env: NodeJS.ProcessEnv = process.env): HeadlessBridgeConfig {
  const required = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`--headless-bridge requires ${name}`);
    return value;
  };
  const id = required("OPTIMUS_ENVIRONMENT_ID");
  const port = Number(env.OPTIMUS_DESK_BRIDGE_PORT) || 4470;
  const optional = parseOptionalEnvironments(env.DESK_OPTIONAL_ENVIRONMENTS, id);
  const fleetStatusPath = env.OPTIMUS_DESK_FLEET_STATUS_PATH?.trim() || undefined;
  validateAbsolutePath("fleetStatusPath", fleetStatusPath);
  const screenshotIngest = parseScreenshotIngestConfig(env, port);
  return {
    ...(fleetStatusPath === undefined ? {} : { fleetStatusPath }),
    ...(screenshotIngest === undefined ? {} : { screenshotIngest }),
    listen: [["127.0.0.1", port]],
    environments: [
      {
        id,
        label: "cosmobox",
        origin: "http://127.0.0.1:3773",
        tokenFile: required("T3_AUTH_TOKEN_FILE"),
      },
      ...optional,
    ],
    optimus: {
      environmentId: id,
      threadId: required("OPTIMUS_THREAD_ID"),
    },
    includeLocalThreads: true,
  };
}
