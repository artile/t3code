import {
  type CosmosConsoleConfig,
  type CosmosThreadGroup,
  type CosmosViewSettings,
  cosmosViewKeeps,
  DEFAULT_COSMOS_VIEW_SETTINGS,
  type EnvironmentId,
  resolveCosmosThreadGroup,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { cosmosConsoleAtom } from "./cosmosConsole";
import { environmentProjects } from "../state/projects";
import { environmentServerConfigsAtom } from "../state/server";

/** The view the user picked on this page; it wins over the saved one until the page reloads. */
export const cosmosViewOverrideAtom = Atom.make<CosmosViewSettings | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-cosmos-view-override"),
);

let previousView: CosmosViewSettings = DEFAULT_COSMOS_VIEW_SETTINGS;

/** The CosmOS category view: the page's pick, else the T3 user's saved view. */
export const cosmosViewAtom = Atom.make((get): CosmosViewSettings => {
  const next = get(cosmosViewOverrideAtom) ?? get(cosmosConsoleAtom)?.config.view;
  const view = next ?? DEFAULT_COSMOS_VIEW_SETTINGS;
  // A config snapshot decodes to a new object; keep the identity while the view is the same.
  if (JSON.stringify(view) === JSON.stringify(previousView)) return previousView;
  previousView = view;
  return view;
}).pipe(Atom.withLabel("web-cosmos-view"));

export interface CosmosGroupResolver {
  readonly resolve: (thread: {
    readonly environmentId: EnvironmentId;
    readonly projectId: string;
    readonly worktreePath: string | null;
  }) => CosmosThreadGroup | null;
}

/** Resolves each CosmOS thread's Organization and Project from its host's console. */
export const cosmosGroupResolverAtom = Atom.make((get): CosmosGroupResolver => {
  const configs = get(environmentServerConfigsAtom);
  const projects = new Map(
    get(environmentProjects.projectsAtom).map((project) => [
      `${project.environmentId}:${project.id}`,
      project,
    ]),
  );
  return {
    resolve: (thread) => {
      const project = projects.get(`${thread.environmentId}:${thread.projectId}`);
      const config: CosmosConsoleConfig | undefined = configs.get(
        thread.environmentId,
      )?.cosmosConsole;
      return project === undefined ? null : resolveCosmosThreadGroup(config, project, thread);
    },
  };
}).pipe(Atom.withLabel("web-cosmos-group-resolver"));

/** The CosmOS threads the view keeps. The open thread always stays, so the user sees it. */
export function filterCosmosThreads<
  T extends {
    readonly environmentId: EnvironmentId;
    readonly projectId: string;
    readonly worktreePath: string | null;
  },
>(
  threads: readonly T[],
  view: CosmosViewSettings,
  resolver: CosmosGroupResolver,
  isRouteThread: (thread: T) => boolean,
): readonly T[] {
  if (view.filter.kind === "all") return threads;
  const filter = view.filter;
  const kept = threads.filter((thread) => {
    const group = resolver.resolve(thread);
    return isRouteThread(thread) || (group !== null && cosmosViewKeeps(filter, group));
  });
  return kept.length === threads.length ? threads : kept;
}
