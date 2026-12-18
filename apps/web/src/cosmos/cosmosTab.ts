import {
  type CosmosOrganization,
  type CosmosProject,
  type CosmosRole,
  type CosmosThreadFacts,
  cosmosRoleReach,
  type OrchestrationV2ShellThreadStatus,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

/** The Role the CosmOS shelf shows the threads of, as that Role sees them; null shows all. */
export const cosmosViewAsAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-cosmos-view-as"),
);

/** What the CosmOS tab shows for a T3 thread's latest Run. */
export type CosmosTabState = "running" | "waiting" | "done";

export interface CosmosTabThread {
  readonly key: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly source: {
    readonly status: OrchestrationV2ShellThreadStatus;
    readonly cosmos?: CosmosThreadFacts | undefined;
  };
}

const RUNNING: ReadonlySet<OrchestrationV2ShellThreadStatus> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
]);

export function cosmosTabState(thread: Pick<CosmosTabThread, "source">): CosmosTabState {
  // HQ knows the session's state; the T3 thread's status stands in when HQ has not answered.
  const known = thread.source.cosmos?.state;
  if (known !== undefined) return known;
  if (RUNNING.has(thread.source.status)) return "running";
  if (thread.source.status === "waiting") return "waiting";
  return "done";
}

/** The time of the latest Run: when it ended, else when it started. */
export function cosmosLastRunAt(thread: Pick<CosmosTabThread, "source" | "updatedAt">): string {
  const latest = thread.source.cosmos?.runs.at(-1);
  return latest?.endedAt ?? latest?.startedAt ?? thread.updatedAt;
}

export interface CosmosTabRoleGroup<T> {
  readonly role: string;
  readonly threads: readonly T[];
}
export interface CosmosTabProjectGroup<T> {
  readonly project: string;
  readonly roles: readonly CosmosTabRoleGroup<T>[];
}
export interface CosmosTabOrganizationGroup<T> {
  readonly organization: string;
  readonly projects: readonly CosmosTabProjectGroup<T>[];
}

const STATE_ORDER: Record<CosmosTabState, number> = { running: 0, waiting: 1, done: 2 };

const insertOrder = (order: string[], value: string) => {
  if (!order.includes(value)) order.push(value);
};

/**
 * Groups the CosmOS threads Organization › Project › Role. Live Runs lead each Role, then the
 * newest. With `viewAs`, only the threads that Role sees stay (its own and its supervised Roles').
 */
export function groupCosmosTab<T extends CosmosTabThread>(input: {
  readonly threads: readonly T[];
  readonly organizations: readonly CosmosOrganization[];
  /** The file's Projects: their order is the order of the Project groups. */
  readonly projects?: readonly CosmosProject[];
  readonly roles: readonly CosmosRole[];
  readonly viewAs: string | null;
}): readonly CosmosTabOrganizationGroup<T>[] {
  const reach = input.viewAs === null ? null : new Set(cosmosRoleReach(input.roles, input.viewAs));
  const organizations: string[] = input.organizations.map((entry) => entry.id);
  const tree = new Map<string, Map<string, Map<string, T[]>>>();
  for (const thread of input.threads) {
    const facts = thread.source.cosmos;
    if (facts === undefined) continue;
    if (reach !== null && !reach.has(facts.role)) continue;
    insertOrder(organizations, facts.organization);
    const projects = tree.get(facts.organization) ?? new Map<string, Map<string, T[]>>();
    tree.set(facts.organization, projects);
    const roles = projects.get(facts.project) ?? new Map<string, T[]>();
    projects.set(facts.project, roles);
    roles.set(facts.role, [...(roles.get(facts.role) ?? []), thread]);
  }
  const projectOrder = (input.projects ?? []).map((entry) => entry.slug);
  const projectRank = (slug: string) => {
    const rank = projectOrder.indexOf(slug);
    return rank === -1 ? projectOrder.length : rank;
  };
  const sortThreads = (threads: readonly T[]) =>
    [...threads].sort(
      (left, right) =>
        STATE_ORDER[cosmosTabState(left)] - STATE_ORDER[cosmosTabState(right)] ||
        cosmosLastRunAt(right).localeCompare(cosmosLastRunAt(left)),
    );
  return organizations.flatMap((organization) => {
    const projects = tree.get(organization);
    if (projects === undefined) return [];
    return [
      {
        organization,
        projects: [...projects]
          .sort(([left], [right]) => projectRank(left) - projectRank(right))
          .map(([project, roles]) => ({
            project,
            roles: [...roles].map(([role, threads]) => ({ role, threads: sortThreads(threads) })),
          })),
      },
    ];
  });
}

export interface CosmosRoleAccess {
  readonly role: CosmosRole;
  /** Every Role, in file order, and why this Role sees it or not. */
  readonly sees: readonly {
    readonly address: string;
    readonly reason: "own" | "supervises" | "none";
    readonly threadCount: number;
  }[];
}

/** Which Roles' threads each Role sees: its own, and those of the Roles it supervises. */
export function cosmosAccess(
  roles: readonly CosmosRole[],
  threads: readonly Pick<CosmosTabThread, "source">[],
): readonly CosmosRoleAccess[] {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    const role = thread.source.cosmos?.role;
    if (role !== undefined) counts.set(role, (counts.get(role) ?? 0) + 1);
  }
  return roles.map((role) => {
    const reach = new Set(cosmosRoleReach(roles, role.address));
    return {
      role,
      sees: roles.map((other) => ({
        address: other.address,
        reason:
          other.address === role.address ? "own" : reach.has(other.address) ? "supervises" : "none",
        threadCount: counts.get(other.address) ?? 0,
      })),
    };
  });
}

/** Fork: a Cooperator of the console: its Project and its T3 thread. */
export interface CosmosCoop {
  readonly project: string;
  readonly threadId: string;
}

/**
 * Fork: the CosmOS category as one plain list. Each Cooperator leads its sessions; the groups
 * go newest activity first, like every other section. Threads of no Cooperator's Project come
 * last.
 */
export function orderCosmosCoopList<T extends CosmosTabThread>(input: {
  readonly threads: readonly T[];
  readonly coops: readonly CosmosCoop[];
  readonly threadIdOf: (thread: T) => string;
  readonly projectOf: (thread: T) => string | null;
  /** When the thread last moved, as its row shows it. */
  readonly activityOf: (thread: T) => string;
}): readonly { readonly thread: T; readonly coop: boolean }[] {
  const newest = (left: T, right: T) =>
    input.activityOf(right).localeCompare(input.activityOf(left));
  const coopIds = new Set(input.coops.map((coop) => coop.threadId));
  const listed = new Set<T>();
  const groups: { rows: { thread: T; coop: boolean }[]; latest: string }[] = [];
  for (const coop of input.coops) {
    const own = input.threads.find((thread) => input.threadIdOf(thread) === coop.threadId);
    const sessions = input.threads
      .filter(
        (thread) =>
          thread !== own &&
          !listed.has(thread) &&
          !coopIds.has(input.threadIdOf(thread)) &&
          input.projectOf(thread) === coop.project,
      )
      .toSorted(newest);
    const rows = [
      ...(own === undefined ? [] : [{ thread: own, coop: true }]),
      ...sessions.map((thread) => ({ thread, coop: false })),
    ];
    if (rows.length === 0) continue;
    for (const row of rows) listed.add(row.thread);
    const latest = rows
      .map((row) => input.activityOf(row.thread))
      .reduce((max, at) => (at > max ? at : max), "");
    groups.push({ rows, latest });
  }
  const rest = input.threads
    .filter((thread) => !listed.has(thread))
    .toSorted(newest)
    .map((thread) => ({ thread, coop: coopIds.has(input.threadIdOf(thread)) }));
  return [
    ...groups
      .toSorted((left, right) => right.latest.localeCompare(left.latest))
      .flatMap((group) => group.rows),
    ...rest,
  ];
}
