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
} from "@t3tools/contracts/cosmosConsole";
import * as Schema from "effect/Schema";

import { hqReadHeaders, sparkKeyBindUrl, sparkKeyPair } from "./sparkSignature";

/** A note to a session's Role, signed like an operator input, plus the T3 user. */
export type CosmosSessionNote = CosmosOperatorInput & { readonly t3User: string };

/** HQ refused the read because this device's Spark key is not bound to the operator's Actor. */
export const COSMOS_UNBOUND = "unbound";
export type CosmosUnbound = typeof COSMOS_UNBOUND;

export interface CosmosSessionsSource {
  /** A stable name for this source; a new key restarts the poll. */
  readonly key: string;
  /**
   * The sessions the operator may see; null when the source cannot answer now;
   * COSMOS_UNBOUND when the source needs this device's key bound first.
   */
  readonly read: () => Promise<CosmosSessionsSnapshot | CosmosUnbound | null>;
  /** The Roles whose threads `role` sees (itself and every Role it supervises); null: unknown. */
  readonly reach: (role: string) => Promise<ReadonlyArray<string> | null>;
  /** Adds an operator note to the session's Project Record. */
  readonly note: (input: CosmosSessionNote) => Promise<CosmosOperatorInputResult>;
  /** The HQ page where the operator binds this device's Spark key (COSM-674). */
  readonly bindDeviceUrl?: (label: string) => Promise<string>;
}

const decodeResult = Schema.decodeUnknownOption(CosmosOperatorInputResultSchema);

const Iso = Schema.String;
/** HQ's answer to `GET /api/cosmos/sessions` (CosmOS COSM-673, `cosmos-threads.ts`). */
const HqThreadsAnswer = Schema.Struct({
  viewer: Schema.Struct({
    actorId: Schema.String,
    as: Schema.NullOr(Schema.String),
    roles: Schema.NullOr(Schema.Array(Schema.String)),
  }),
  threads: Schema.Array(
    Schema.Struct({
      t3ThreadId: Schema.String,
      organization: Schema.String,
      project: Schema.String,
      client: Schema.optionalKey(Schema.String),
      role: Schema.String,
      state: Schema.Literals(["running", "waiting", "done"]),
      waitingFor: Schema.optionalKey(Schema.Struct({ kind: Schema.String, text: Schema.String })),
      chatPost: Schema.optionalKey(
        Schema.Struct({
          channel: Schema.String,
          chatRoom: Schema.String,
          author: Schema.optionalKey(Schema.String),
          text: Schema.optionalKey(Schema.String),
          sealed: Schema.Boolean,
          at: Iso,
        }),
      ),
      reply: Schema.optionalKey(
        Schema.Struct({
          chatRoom: Schema.String,
          text: Schema.optionalKey(Schema.String),
          sealed: Schema.Boolean,
          at: Iso,
        }),
      ),
      runs: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          state: Schema.Literals(["running", "waiting", "done", "failed"]),
          startedAt: Iso,
          endedAt: Schema.optionalKey(Iso),
          summary: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
});
type HqThreadsAnswer = typeof HqThreadsAnswer.Type;
const decodeHqThreads = Schema.decodeUnknownOption(HqThreadsAnswer);
const decodeSnapshot = Schema.decodeUnknownOption(CosmosSessionsSnapshot);

/** HQ's refusal body: `{ refusal, reason? }`. */
const HqRefusal = Schema.Struct({
  refusal: Schema.String,
  reason: Schema.optionalKey(Schema.String),
});
const decodeRefusal = Schema.decodeUnknownOption(HqRefusal);

/** HQ's API origin: the origin of the console's `hq_url`. */
export function hqApiOrigin(hqUrl: string): string | null {
  try {
    return new URL(hqUrl).origin;
  } catch {
    return null;
  }
}

/** Reads a sessions snapshot; anything else counts as no answer. */
export function parseSessionsSnapshot(body: unknown): CosmosSessionsSnapshot | null {
  const decoded = decodeSnapshot(body);
  return decoded._tag === "Some" ? decoded.value : null;
}

/** The Client a Project serves: HQ's `client` field, a business name, not an RPC client. */
const clientServed = ({ client: served }: { readonly client?: string | undefined }) => served;

/** HQ's threads as the shelf's sessions; HQ's names stand as they are (no mapping here). */
export function sessionsFromHq(answer: HqThreadsAnswer): CosmosSessionsSnapshot {
  const projects = new Map<string, CosmosSessionsSnapshot["projects"][number]>();
  const roles = new Map<string, CosmosSessionsSnapshot["roles"][number]>();
  const sessions = answer.threads.map((thread) => {
    const served = clientServed(thread);
    if (!projects.has(thread.project)) {
      projects.set(thread.project, {
        slug: thread.project,
        organization: thread.organization,
        ...(served === undefined ? {} : { client: served }),
      });
    }
    if (!roles.has(thread.role)) {
      roles.set(thread.role, {
        address: thread.role,
        organization: thread.organization,
        project: thread.project,
      });
    }
    const { waitingFor, chatPost, reply, runs, ...rest } = thread;
    return {
      ...rest,
      ...(waitingFor === undefined ? {} : { waitingFor: waitingFor.text }),
      ...(chatPost === undefined ? {} : { chatPost }),
      ...(reply === undefined ? {} : { reply }),
      runs: runs.map(({ state, ...run }) => ({ ...run, status: state })),
    };
  });
  return { roles: [...roles.values()], projects: [...projects.values()], sessions };
}

/** Reads HQ's threads answer; anything else counts as no answer. */
export function parseHqThreads(body: unknown): HqThreadsAnswer | null {
  const decoded = decodeHqThreads(body);
  return decoded._tag === "Some" ? decoded.value : null;
}

/** HQ over HTTP: each read signed with this browser's Spark key (`cosmos.hq-read.v1`). */
export function hqSessionsSource(
  config: Pick<CosmosConsoleConfig, "hqUrl" | "operator">,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  signer: (path: string) => Promise<Record<string, string>> = async (path) => {
    const { privateKey } = await sparkKeyPair();
    return hqReadHeaders(privateKey, {
      actorId: config.operator?.actorId ?? "",
      method: "GET",
      path,
      at: Date.now(),
    });
  },
  keys: () => Promise<CryptoKeyPair> = sparkKeyPair,
): CosmosSessionsSource | null {
  const origin = hqApiOrigin(config.hqUrl);
  const operator = config.operator;
  if (origin === null || operator === undefined) return null;
  const get = async (path: string): Promise<HqThreadsAnswer | CosmosUnbound | null> => {
    try {
      const response = await fetcher(`${origin}${path}`, {
        headers: { accept: "application/json", ...(await signer(path)) },
      });
      if (response.ok) return parseHqThreads(await response.json());
      // HQ knows the operator but not this key: the operator binds this device in HQ.
      const refused = decodeRefusal(await response.json().catch(() => null));
      return response.status === 401 &&
        refused._tag === "Some" &&
        refused.value.refusal === "signature"
        ? COSMOS_UNBOUND
        : null;
    } catch {
      return null;
    }
  };
  return {
    key: `hq:${origin}:${operator.actorId}:${operator.t3User}`,
    read: async () => {
      const answer = await get("/api/cosmos/sessions");
      return answer === null || answer === COSMOS_UNBOUND ? answer : sessionsFromHq(answer);
    },
    reach: async (role) => {
      const answer = await get(`/api/cosmos/sessions?as=${encodeURIComponent(role)}`);
      return answer === null || answer === COSMOS_UNBOUND ? null : answer.viewer.roles;
    },
    bindDeviceUrl: async (label) =>
      sparkKeyBindUrl(config.hqUrl, operator.actorId, label, await keys()),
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
        const body: unknown = await response.json().catch(() => null);
        const decoded = decodeResult(body);
        if (decoded._tag === "Some") return decoded.value;
        const refused = decodeRefusal(body);
        if (refused._tag === "Some") {
          return {
            _tag: "refused",
            status: response.status,
            refusal: refused.value.refusal,
            reason: refused.value.reason ?? refused.value.refusal,
          };
        }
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
  let unbound = false;
  let source: CosmosSessionsSource | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  const listeners = new Set<Listener>();

  // Who sees whom: asked once per Role and source, as `?as=` costs a full read.
  let reachKey: string | null = null;
  const reachByRole = new Map<string, ReadonlyArray<string>>();

  const read = async (own: number) => {
    const current = source;
    if (current === null) return;
    const next = await current.read();
    if (own !== generation || next === null) return;
    if (next === COSMOS_UNBOUND) {
      if (!unbound) {
        unbound = true;
        for (const listener of listeners) listener();
      }
      return;
    }
    unbound = false;
    if (reachKey !== current.key) {
      reachKey = current.key;
      reachByRole.clear();
    }
    for (const role of next.roles) {
      if (reachByRole.has(role.address)) continue;
      const reach = await current.reach(role.address);
      if (own !== generation) return;
      if (reach !== null) reachByRole.set(role.address, reach);
    }
    snapshot = {
      ...next,
      roles: next.roles.map((role) => {
        const reach = reachByRole.get(role.address);
        const supervises = reach?.filter((address) => address !== role.address);
        return supervises === undefined || supervises.length === 0 ? role : { ...role, supervises };
      }),
    };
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

  // An unbound device is bound in HQ, in another window: read again when Tao Code gets focus back.
  if (typeof window !== "undefined") {
    window.addEventListener("focus", () => {
      if (unbound && timer !== undefined) restart();
    });
  }

  return {
    /** Polls `next` while anyone listens; a source with a new key restarts the poll. */
    subscribe(next: CosmosSessionsSource | null, listener: Listener) {
      listeners.add(listener);
      // A resubscribe with the same source keeps the running poll.
      if (next?.key !== source?.key || timer === undefined) {
        if (next?.key !== source?.key) {
          snapshot = null;
          unbound = false;
        }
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
    /** True while HQ refuses this device's key: the shelf offers to bind the device. */
    getUnbound: () => unbound,
    /** The source the store polls now. */
    getSource: () => source,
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
