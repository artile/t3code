import {
  borrowCosmosConsole,
  type CosmosConsoleConfig,
  findCosmosBinding,
} from "@t3tools/contracts/cosmosConsole";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Atom from "effect/reactivity/Atom";

import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { environmentProjects } from "../state/projects";
import { environmentServerConfigsAtom } from "../state/server";

/** The CosmOS console a client applies to one T3 environment. */
export interface EnvironmentCosmosConsole {
  readonly config: CosmosConsoleConfig;
  /**
   * True when the host sends no console and the client applies the primary host's console
   * (COSM-632). Such a host has no CosmOS RPCs: note and Stop open HQ instead.
   */
  readonly borrowed: boolean;
}

/**
 * The console of each environment: its own, else the primary host's console narrowed to the
 * Boxes whose `t3_environment` is that environment. A host that no Box names has none.
 */
export function resolveEnvironmentCosmosConsoles(
  configs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "cosmosConsole">>,
  primary: EnvironmentId | null,
): ReadonlyMap<EnvironmentId, EnvironmentCosmosConsole> {
  const lender = resolveCosmosConsole(configs, primary);
  const consoles = new Map<EnvironmentId, EnvironmentCosmosConsole>();
  for (const [environmentId, serverConfig] of configs) {
    if (serverConfig.cosmosConsole !== undefined) {
      consoles.set(environmentId, { config: serverConfig.cosmosConsole, borrowed: false });
      continue;
    }
    const borrowed = lender === null ? null : borrowCosmosConsole(lender.config, environmentId);
    if (borrowed !== null) consoles.set(environmentId, { config: borrowed, borrowed: true });
  }
  return consoles;
}

const EMPTY_CONSOLES: ReadonlyMap<EnvironmentId, EnvironmentCosmosConsole> = new Map();
let previousConsoles = EMPTY_CONSOLES;
let previousConsolesJson = "[]";

export const environmentCosmosConsolesAtom = Atom.make(
  (get): ReadonlyMap<EnvironmentId, EnvironmentCosmosConsole> => {
    const next = resolveEnvironmentCosmosConsoles(
      get(environmentServerConfigsAtom),
      get(primaryEnvironmentIdAtom),
    );
    // A config snapshot decodes to new objects, so keep the identity while nothing changed.
    const json = JSON.stringify([...next]);
    if (json === previousConsolesJson) return previousConsoles;
    previousConsolesJson = json;
    previousConsoles = next.size === 0 ? EMPTY_CONSOLES : next;
    return previousConsoles;
  },
).pipe(Atom.withLabel("web-cosmos-environment-consoles"));

/**
 * Fork: `environmentId:projectId` of every T3 project bound to a CosmOS Project that has a
 * Cooperator (`t3_thread`). The CosmOS category holds the Cooperators and the sessions they run in
 * their Projects; an Organization's own folder (such as the CosmOS repo) stays in the plain list.
 */
export function resolveCosmosProjectKeys(
  projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly workspaceRoot: string;
  }>,
  consoles: ReadonlyMap<EnvironmentId, Pick<EnvironmentCosmosConsole, "config">>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const project of projects) {
    const console = consoles.get(project.environmentId)?.config;
    const binding = findCosmosBinding(console, project);
    const coop =
      binding?.project === undefined
        ? undefined
        : console?.projects?.find(
            (entry) => entry.slug === binding.project && entry.t3Thread !== undefined,
          );
    // A Project in its Organization's own folder (`/root/cosmos`) shares it with the operator's
    // threads, so only its Cooperator belongs to the category.
    const sharesOrganizationFolder = console?.bindings.some(
      (entry) => entry.project === undefined && entry.t3Project === binding?.t3Project,
    );
    if (coop !== undefined && sharesOrganizationFolder !== true) {
      keys.add(`${project.environmentId}:${project.id}`);
    }
  }
  return keys;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();
let previousKeys = EMPTY_KEYS;

export const cosmosProjectKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const next = resolveCosmosProjectKeys(
    get(environmentProjects.projectsAtom),
    get(environmentCosmosConsolesAtom),
  );
  // Keep the identity while the set is unchanged, so the sidebar list stays memoized.
  if (next.size === previousKeys.size && [...next].every((key) => previousKeys.has(key))) {
    return previousKeys;
  }
  previousKeys = next.size === 0 ? EMPTY_KEYS : next;
  return previousKeys;
}).pipe(Atom.withLabel("web-cosmos-project-keys"));

export interface CosmosConsoleTarget {
  readonly environmentId: EnvironmentId;
  readonly config: CosmosConsoleConfig;
}

function resolveCosmosConsole(
  configs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "cosmosConsole">>,
  primary: EnvironmentId | null,
): CosmosConsoleTarget | null {
  const primaryConsole = primary === null ? undefined : configs.get(primary)?.cosmosConsole;
  if (primary !== null && primaryConsole !== undefined) {
    return { environmentId: primary, config: primaryConsole };
  }
  for (const [environmentId, config] of configs) {
    if (config.cosmosConsole !== undefined) {
      return { environmentId, config: config.cosmosConsole };
    }
  }
  return null;
}

let previousConsole: CosmosConsoleTarget | null = null;

/**
 * True when two console targets carry the same config. The whole config counts: a later snapshot
 * brings this session's operator and saved view, which a cached one may lack.
 */
export function sameCosmosConsole(
  next: CosmosConsoleTarget | null,
  previous: CosmosConsoleTarget | null,
): boolean {
  if (next === null || previous === null) return next === previous;
  return (
    next.environmentId === previous.environmentId &&
    JSON.stringify(next.config) === JSON.stringify(previous.config)
  );
}

/** The HQ console to open: the primary host's, else the first host that has one. */
export const cosmosConsoleAtom = Atom.make((get): CosmosConsoleTarget | null => {
  const next = resolveCosmosConsole(
    get(environmentServerConfigsAtom),
    get(primaryEnvironmentIdAtom),
  );
  // A config snapshot decodes to a new object, so keep the identity while nothing changed.
  if (sameCosmosConsole(next, previousConsole)) return previousConsole;
  previousConsole = next;
  return next;
}).pipe(Atom.withLabel("web-cosmos-console"));

export function isCosmosThread(
  keys: ReadonlySet<string>,
  thread: { readonly environmentId: EnvironmentId; readonly projectId: string },
): boolean {
  return keys.has(`${thread.environmentId}:${thread.projectId}`);
}

const EMPTY_COOPS: readonly { readonly project: string; readonly threadId: string }[] = [];
let previousCoops = EMPTY_COOPS;

/** Fork: each `[project.*]` Cooperator (`t3_thread`) of every console, in console order. */
export const cosmosCoopsAtom = Atom.make((get) => {
  const coops = new Map<string, { readonly project: string; readonly threadId: string }>();
  for (const { config } of get(environmentCosmosConsolesAtom).values()) {
    for (const project of config.projects ?? []) {
      if (project.t3Thread !== undefined && !coops.has(project.t3Thread)) {
        coops.set(project.t3Thread, { project: project.slug, threadId: project.t3Thread });
      }
    }
  }
  const next = [...coops.values()];
  if (JSON.stringify(next) === JSON.stringify(previousCoops)) return previousCoops;
  previousCoops = next.length === 0 ? EMPTY_COOPS : next;
  return previousCoops;
}).pipe(Atom.withLabel("web-cosmos-coops"));
