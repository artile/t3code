import {
  type CosmosConsoleConfig,
  type EnvironmentId,
  findCosmosBinding,
  type ServerConfig,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { environmentProjects } from "../state/projects";
import { environmentServerConfigsAtom } from "../state/server";

/** `environmentId:projectId` of every project whose host binds it to a CosmOS Organization/Project. */
export function resolveCosmosProjectKeys(
  projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly workspaceRoot: string;
  }>,
  serverConfigs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "cosmosConsole">>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const project of projects) {
    const console = serverConfigs.get(project.environmentId)?.cosmosConsole;
    if (findCosmosBinding(console, project) !== null) {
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
    get(environmentServerConfigsAtom),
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
