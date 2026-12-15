// Fork: where the CosmOS shelf reads its sessions (COSM-674). The T3 server knows only threads;
// HQ knows the Role, Chat Post, Runs, waiting reason and access tree of each, so the shelf asks a
// source: HQ over HTTP in the app, the World in proto.
import {
  type CosmosConsoleConfig,
  type CosmosOperatorInput,
  type CosmosOperatorInputResult,
  CosmosOperatorInputResult as CosmosOperatorInputResultSchema,
  type CosmosProject,
  type CosmosRole,
  CosmosSessionsSnapshot,
  type CosmosThreadFacts,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { signSessionsRead, sparkKeyPair } from "./sparkSignature";

/** A note to a session's Role, signed like an operator input, plus the T3 user. */
export type CosmosSessionNote = CosmosOperatorInput & { readonly t3User: string };

export interface CosmosSessionsSource {
  /** A stable name for this source; a new key restarts the poll. */
  readonly key: string;
  /** The sessions the operator may see; null when the source cannot answer now. */
  readonly read: () => Promise<CosmosSessionsSnapshot | null>;
  /** Adds an operator note to the session's Project Record. */
  readonly note: (input: CosmosSessionNote) => Promise<CosmosOperatorInputResult>;
}

const decodeSnapshot = Schema.decodeUnknownOption(CosmosSessionsSnapshot);
const decodeResult = Schema.decodeUnknownOption(CosmosOperatorInputResultSchema);

/** HQ's API origin: the origin of the console's `hq_url`. */
export function hqApiOrigin(hqUrl: string): string | null {
  try {
    return new URL(hqUrl).origin;
  } catch {
    return null;
  }
}

/** Reads a sessions answer; anything that is not a snapshot counts as no answer. */
export function parseSessionsSnapshot(body: unknown): CosmosSessionsSnapshot | null {
  const decoded = decodeSnapshot(body);
  return decoded._tag === "Some" ? decoded.value : null;
}

/** HQ over HTTP, each read signed with this browser's Spark key. */
export function hqSessionsSource(
  config: Pick<CosmosConsoleConfig, "hqUrl" | "operator">,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): CosmosSessionsSource | null {
  const origin = hqApiOrigin(config.hqUrl);
  const operator = config.operator;
  if (origin === null || operator === undefined) return null;
  return {
    key: `hq:${origin}:${operator.actorId}:${operator.t3User}`,
    read: async () => {
      try {
        const at = Date.now();
        const { privateKey } = await sparkKeyPair();
        const signature = await signSessionsRead(privateKey, {
          actorId: operator.actorId,
          t3User: operator.t3User,
          at,
        });
        const response = await fetcher(`${origin}/api/cosmos/sessions`, {
          headers: {
            accept: "application/json",
            "x-spark-actor": operator.actorId,
            "x-spark-t3-user": operator.t3User,
            "x-spark-at": String(at),
            "x-spark-signature": signature,
          },
        });
        return response.ok ? parseSessionsSnapshot(await response.json()) : null;
      } catch {
        return null;
      }
    },
    note: async (input) => {
      try {
        const response = await fetcher(
          `${origin}/api/cosmos/sessions/${encodeURIComponent(input.t3ThreadId)}/note`,
          {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify(input),
          },
        );
        const decoded = decodeResult(await response.json().catch(() => null));
        if (decoded._tag === "Some") return decoded.value;
        return { _tag: "unreachable", reason: `HQ answered ${response.status}` };
      } catch (error) {
        return { _tag: "unreachable", reason: String(error) };
      }
    },
  };
}

let installed: CosmosSessionsSource | null = null;

/** Replaces HQ as the source, as the proto World does. */
export function installCosmosSessionsSource(source: CosmosSessionsSource | null): void {
  installed = source;
  sessionsStore.refresh();
}

let lastHq: CosmosSessionsSource | null = null;

/** The source for this console: an installed one, else HQ; the same object while its key holds. */
export function resolveCosmosSessionsSource(
  config: CosmosConsoleConfig | undefined,
): CosmosSessionsSource | null {
  if (installed !== null) return installed;
  const next = config === undefined ? null : hqSessionsSource(config);
  if (next === null) return null;
  if (lastHq?.key !== next.key) lastHq = next;
  return lastHq;
}

export const COSMOS_SESSIONS_POLL_MS = 10_000;

type Listener = () => void;

function createSessionsStore() {
  let snapshot: CosmosSessionsSnapshot | null = null;
  let source: CosmosSessionsSource | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  const listeners = new Set<Listener>();

  const read = async (own: number) => {
    const current = source;
    if (current === null) return;
    const next = await current.read();
    if (own !== generation || next === null) return;
    snapshot = next;
    for (const listener of listeners) listener();
  };

  const restart = () => {
    clearInterval(timer);
    timer = undefined;
    generation += 1;
    if (source === null || listeners.size === 0) return;
    const own = generation;
    void read(own);
    timer = setInterval(() => void read(own), COSMOS_SESSIONS_POLL_MS);
  };

  return {
    /** Polls `next` while anyone listens; a source with a new key restarts the poll. */
    subscribe(next: CosmosSessionsSource | null, listener: Listener) {
      listeners.add(listener);
      // A resubscribe with the same source keeps the running poll.
      if (next?.key !== source?.key || timer === undefined) {
        if (next?.key !== source?.key) snapshot = null;
        source = next;
        restart();
      }
      return () => {
        listeners.delete(listener);
        // Stop only when nobody comes back within this task, as React resubscribes at once.
        setTimeout(() => {
          if (listeners.size === 0 && timer !== undefined) restart();
        }, 0);
      };
    },
    /** Reads again now, as after a note or a new source. */
    refresh() {
      if (installed !== null && installed.key !== source?.key) {
        snapshot = null;
        source = installed;
      }
      restart();
    },
    getSnapshot: () => snapshot,
  };
}

export const sessionsStore = createSessionsStore();

export interface CosmosTree {
  readonly roles: readonly CosmosRole[];
  readonly projects: readonly CosmosProject[];
  /** The facts of a T3 thread: HQ's session, else what the T3 server sent with the thread. */
  readonly factsOf: (thread: {
    readonly id: string;
    readonly source: { readonly cosmos?: CosmosThreadFacts | undefined };
  }) => CosmosThreadFacts | undefined;
}

/** Joins HQ's snapshot with the console: HQ's tree wins, the console fills what HQ lacks. */
export function cosmosTree(
  snapshot: CosmosSessionsSnapshot | null,
  config: Pick<CosmosConsoleConfig, "roles" | "projects"> | undefined,
): CosmosTree {
  const sessions = new Map(
    (snapshot?.sessions ?? []).map(({ t3ThreadId, ...facts }) => [t3ThreadId, facts] as const),
  );
  return {
    roles: snapshot !== null && snapshot.roles.length > 0 ? snapshot.roles : (config?.roles ?? []),
    projects:
      snapshot !== null && snapshot.projects.length > 0
        ? snapshot.projects
        : (config?.projects ?? []),
    factsOf: (thread) => sessions.get(thread.id) ?? thread.source.cosmos,
  };
}
