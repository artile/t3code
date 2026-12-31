import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CardTier,
  findCosmosBinding,
  type CosmosWaitingCard,
  type SetCardTierOverride,
  type SyncCardState,
} from "@t3tools/contracts/cosmosConsole";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { hubCardVisible, type ProjectedCard } from "../orchestration-v2/CardProjection.ts";
import * as Sse from "effect/encoding/Sse";
import * as HttpClient from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import { parse } from "smol-toml";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CardEnrichment from "./CardEnrichment.ts";
import type { CardThread, Enrich } from "./CardEnrichment.ts";
import { forkParked } from "../serverActivation.ts";
import { readCosmosConsole } from "./CosmosConsole.ts";
import { makeProjectTierResolver } from "./projectTierResolver.ts";
import { isGateCard } from "./questionCard.ts";

const RemoteCard = Schema.Struct({
  card_id: Schema.String.check(Schema.isPattern(/^CRD-\d+$/)),
  source_key: Schema.optional(Schema.String),
  tier_override: Schema.optional(Schema.NullOr(Schema.Union([CardTier, Schema.Literal("")]))),
  status: Schema.Literals([
    "open",
    "aside",
    "answered",
    "dismissed",
    "superseded",
    "expired",
    "reopened",
  ]),
  seen_at: Schema.optional(Schema.Number),
  updated_at: Schema.optional(Schema.Number),
});
type RemoteCard = typeof RemoteCard.Type;
const decodeCard = Schema.decodeUnknownOption(
  Schema.Union([RemoteCard, Schema.Struct({ card: RemoteCard })]),
);
const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeConfig = Schema.decodeUnknownOption(
  Schema.Struct({
    hub_url: Schema.optional(Schema.String),
    token: Schema.optional(Schema.String),
    token_file: Schema.optional(Schema.String),
  }),
);
const readConfig = Effect.fn("CosmohubCardSync.readConfig")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const expand = (file: string) => (file.startsWith("~/") ? path.join(home, file.slice(2)) : file);
  const file = yield* Config.String("COSMOHUB_CONFIG").pipe(
    Effect.orElseSucceed(() => path.join(home, ".config", "cosmohub", "config.toml")),
  );
  const raw = yield* fs.readFileString(expand(file)).pipe(Effect.orElseSucceed(() => ""));
  const config = (() => {
    try {
      return Option.getOrUndefined(decodeConfig(parse(raw)));
    } catch {
      return undefined;
    }
  })();
  const url = yield* Config.String("COSMOHUB_URL").pipe(
    Effect.orElseSucceed(() => config?.hub_url ?? ""),
  );
  if (!/^https?:\/\//.test(url) || !URL.canParse(url)) return null;
  const token = yield* Config.Redacted("COSMOHUB_TOKEN").pipe(
    Effect.map(Redacted.value),
    Effect.orElseSucceed(() => config?.token ?? ""),
  );
  const bearer =
    token.trim() ||
    (config?.token_file
      ? (yield* fs
          .readFileString(expand(config.token_file))
          .pipe(Effect.orElseSucceed(() => ""))).trim()
      : "");
  return bearer
    ? { base: url.replace(/\/+$/, "") + "/api/v1/cards", bearer: Redacted.make(bearer) }
    : null;
});

export class CosmohubCardSync extends Context.Service<
  CosmohubCardSync,
  {
    readonly enabled: boolean;
    readonly start: Effect.Effect<
      void,
      never,
      Scope.Scope | Orchestrator.OrchestratorV2 | ProjectionStore.ProjectionStoreV2
    >;
    readonly forgetThread: (id: ThreadId) => void;
    readonly prepare: Effect.Effect<Enrich>;
    readonly subscribeChanges: Effect.Effect<PubSub.Subscription<ThreadId>, never, Scope.Scope>;
    readonly activeThreads: Effect.Effect<readonly ThreadId[]>;
    readonly syncCardState: (input: SyncCardState) => Effect.Effect<boolean>;
    readonly setCardTierOverride: (input: SetCardTierOverride) => Effect.Effect<boolean>;
  }
>()("t3/cosmos/CosmohubCardSync") {}

function metadata(env: string, thread: CardThread, card: CosmosWaitingCard, tier: CardTier) {
  const name = card.name ?? "";
  const sensitive =
    isGateCard(name.toLowerCase()) ||
    /^(?:outbound|policygate)/i.test(name) ||
    /^PolicyGate\b/i.test(card.title);
  return {
    source_key: sourceKey(env, thread.id, card.id),
    source: "t3_page",
    kind: card.kind,
    tier,
    env_id: env,
    thread_id: thread.id,
    thread_title: sensitive ? "" : thread.title,
    project_slug: thread.projectSlug ?? "",
    page_name: name,
    attachment_id: card.id,
    ticket_id: card.ticketId ?? "",
    title: sensitive ? "PolicyGate" : card.title,
    created_at: Date.parse(card.createdAt),
  };
}

const unpack = (value: unknown) => {
  const data = Option.getOrUndefined(decodeCard(value));
  return data && ("card" in data ? data.card : data);
};
const statusOf = (status: ProjectedCard["status"]) => (status === "closed" ? "dismissed" : status);
const sourceKey = (env: string, threadId: ThreadId, attachmentId: string) =>
  `t3:${env}:${threadId}:${attachmentId}`;

const make = Effect.gen(function* () {
  const config = yield* readConfig();
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const env = yield* environment.getEnvironmentId;
  const readTiers = yield* makeProjectTierResolver();
  const consoleConfig = Option.getOrUndefined(yield* readCosmosConsole())?.config;
  const client = yield* HttpClient.HttpClient;
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* Effect.acquireRelease(PubSub.sliding<ThreadId>(1024), PubSub.shutdown);
  // Only hub-owned presentation data lives in memory. Visibility always comes from SQLite.
  const active = new Map<ThreadId, Map<string, RemoteCard>>();
  const bind = (source: CardThread) => ({
    ...source,
    projectSlug:
      source.projectSlug ??
      consoleConfig?.projects?.find((project) => project.t3Thread === source.id)?.slug ??
      findCosmosBinding(consoleConfig, {
        id: source.projectId ?? "",
        workspaceRoot: source.workspaceRoot ?? "",
      })?.project,
  });
  const prepare = Effect.fn("CosmohubCardSync.prepare")(function* () {
    const resolve = yield* readTiers;
    const enrich: Enrich = (source, cards) => {
      const tier = resolve(bind(source));
      return cards.map((card) => {
        const remote = active.get(source.id)?.get(card.id);
        if (!remote) return { ...card, tier };
        return {
          ...card,
          tier,
          cardId: remote.card_id,
          status: remote.status === "aside" ? "aside" : "open",
          ...(remote.seen_at ? { seenAt: remote.seen_at } : {}),
          ...(remote.tier_override ? { tierOverride: remote.tier_override } : {}),
        };
      });
    };
    return enrich;
  });
  const remember = Effect.fn("CosmohubCardSync.remember")(function* (
    card: ProjectedCard,
    row: RemoteCard,
  ) {
    const id = card.attachmentId ?? card.cardId;
    const entries = active.get(card.threadId) ?? new Map<string, RemoteCard>();
    const prev = entries.get(id);
    if ((prev?.updated_at ?? 0) > (row.updated_at ?? Infinity)) return;
    if (row.status === "open" || row.status === "aside" || row.status === "reopened") {
      entries.set(id, row);
      active.set(card.threadId, entries);
    } else {
      entries.delete(id);
      if (!entries.size) active.delete(card.threadId);
    }
    if (
      prev?.status !== row.status ||
      prev?.tier_override !== row.tier_override ||
      prev?.seen_at !== row.seen_at
    )
      yield* PubSub.publish(changes, card.threadId);
  });

  const send = Effect.fn("CosmohubCardSync.send")(
    function* (request: Request.HttpClientRequest) {
      if (!config) return;
      const response = yield* HttpClient.withScope(client).execute(
        Request.bearerToken(request, config.bearer),
      );
      if (response.status === 401 || response.status >= 500) return;
      if (response.status === 404) return "not_found" as const;
      if (response.status === 409) return "conflict" as const;
      if (response.status < 200 || response.status >= 300) return "rejected" as const;
      return unpack(yield* response.json) ?? ("rejected" as const);
    },
    Effect.scoped,
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.timeout("4 seconds"),
    Effect.orElseSucceed(() => undefined),
  );
  const post = Effect.fn("CosmohubCardSync.post")(function* (
    id: string,
    route: string,
    body: Record<string, unknown>,
  ) {
    if (!config) return false;
    for (const [threadId, entries] of active) {
      for (const [attachmentId, prev] of entries) {
        if (prev.card_id !== id) continue;
        const result = yield* send(
          Request.post(`${config.base}/${id}/${route}`).pipe(
            Request.bodyJsonUnsafe({ ...body, surface: "t3" }),
          ),
        );
        if (!result || typeof result === "string" || result.card_id !== id) return false;
        if (entries.get(attachmentId) === prev) {
          entries.set(attachmentId, result);
          yield* PubSub.publish(changes, threadId);
        }
        return true;
      }
    }
    return false;
  });

  const start = Effect.gen(function* () {
    if (!config) return;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;

    const incoming = Effect.fn("CosmohubCardSync.incoming")(function* (
      row: RemoteCard,
      expected?: { card_id: string; revision: number },
    ) {
      const ref =
        expected ??
        (yield* sql<{ card_id: string; revision: number }>`
        SELECT c.card_id, c.revision FROM orchestration_v2_projection_cards c
        JOIN orchestration_v2_projection_threads t ON t.thread_id=c.thread_id
        WHERE c.hub_card_id=${row.card_id} AND ${hubCardVisible(sql)}
          AND c.recipient='user' AND c.kind <> 'handoff' AND c.revision=c.hub_synced_revision`)[0];
      if (!ref) return;
      const card = yield* store.getCardById(ref.card_id);
      if (
        !card ||
        card.revision !== ref.revision ||
        card.hubSyncedRevision !== ref.revision ||
        card.hubCardId !== row.card_id ||
        card.recipient !== "user" ||
        card.kind === "handoff" ||
        (row.source_key &&
          row.source_key !== sourceKey(env, card.threadId, card.attachmentId ?? card.cardId)) ||
        (row.updated_at ?? Infinity) < (card.hubUpdatedAt ?? 0) ||
        (row.status === "open" &&
          card.status !== "open" &&
          row.updated_at !== undefined &&
          row.updated_at === card.hubUpdatedAt)
      )
        return;
      const status = row.status === "reopened" ? "open" : row.status;
      if (status !== "aside" && status !== "expired" && status !== statusOf(card.status)) {
        yield* orchestrator.dispatch({
          type: "card.state.change",
          threadId: card.threadId,
          cardId: card.cardId,
          commandId: CommandId.make(`server:hub:${card.cardId}:${card.revision}:${status}`),
          hubRevision: card.revision,
          hubUpdatedAt: row.updated_at,
          status,
        });
      }
      yield* remember(card, row);
    });

    const sync = Effect.fn("CosmohubCardSync.sync")(function* (
      card: ProjectedCard,
      resolve: Effect.Success<typeof readTiers>,
    ) {
      if (card.recipient !== "user" || card.kind === "handoff" || card.status === "delivered")
        return "rejected" as const;
      const [source] = yield* sql<{
        title: string;
        projectId: string;
        workspaceRoot: string;
        projectSlug: string | null;
        client: string | null;
      }>`
        SELECT t.title, t.project_id AS projectId, coalesce(p.workspace_root,json_extract(t.payload_json,'$.worktreePath'),'') AS workspaceRoot,
          json_extract(t.payload_json,'$.cosmos.project') AS projectSlug, json_extract(t.payload_json,'$.cosmos.client') AS client
        FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON p.project_id=t.project_id
        WHERE t.thread_id=${card.threadId}`;
      if (!source) return "rejected" as const;
      const thread = bind({
        ...source,
        id: card.threadId,
        projectSlug: source.projectSlug ?? undefined,
        client: source.client ?? undefined,
      });
      const payload = metadata(
        env,
        thread,
        {
          id: card.attachmentId ?? card.cardId,
          name: card.pageName,
          title: card.title,
          kind: card.kind,
          createdAt: card.createdAt,
          ...(card.ticketId ? { ticketId: card.ticketId } : {}),
        },
        resolve(thread),
      );
      // A delete can race the first PUT, even if its response never reaches this process.
      if (!card.hubSyncedRevision && !card.hubStatus) {
        const claimed = yield* sql`UPDATE orchestration_v2_projection_cards SET hub_status='pending'
          WHERE card_id=${card.cardId} AND revision=${card.revision} RETURNING card_id`;
        if (!claimed.length) return true;
      }
      const isClosed = (value: string) =>
        value !== "open" && value !== "aside" && value !== "reopened";
      const removeLocal = () =>
        sql`DELETE FROM orchestration_v2_projection_cards WHERE card_id=${card.cardId}
          AND revision=${card.revision} AND hub_status='removing'`;
      const remote =
        card.hubStatus === "removing" && card.hubCardId
          ? yield* send(Request.get(`${config.base}/${card.hubCardId}`))
          : yield* send(Request.put(config.base + "/upsert").pipe(Request.bodyJsonUnsafe(payload)));
      if (!remote) return false;
      if (remote === "not_found" && card.hubStatus === "removing") {
        yield* removeLocal();
        return true;
      }
      if (
        typeof remote === "string" ||
        (card.hubStatus === "removing" && card.hubCardId && remote.card_id !== card.hubCardId) ||
        (remote.source_key && remote.source_key !== payload.source_key)
      )
        return "rejected" as const;
      const status = card.status === "closed" ? "dismissed" : card.status;
      const converged = (remoteStatus: string) =>
        remoteStatus === status || (isClosed(status) && isClosed(remoteStatus));
      const action =
        status !== "open"
          ? status
          : card.hubStatus && !["pending", "open", "aside"].includes(card.hubStatus)
            ? "reopened"
            : undefined;
      let row = remote;
      if (action && !converged(remote.status)) {
        const result = yield* send(
          Request.post(`${config.base}/${remote.card_id}/state`).pipe(
            Request.bodyJsonUnsafe({ action, surface: "t3" }),
          ),
        );
        if (!result) return false;
        if (result === "not_found" && card.hubStatus === "removing") {
          yield* removeLocal();
          return true;
        }
        if (result === "conflict") {
          const refreshed = yield* send(Request.get(`${config.base}/${remote.card_id}`));
          if (!refreshed) return false;
          if (refreshed === "not_found" && card.hubStatus === "removing") {
            yield* removeLocal();
            return true;
          }
          if (
            typeof refreshed === "string" ||
            refreshed.card_id !== remote.card_id ||
            !converged(refreshed.status)
          )
            return "rejected" as const;
          row = refreshed;
        } else if (typeof result === "string" || result.card_id !== remote.card_id) {
          return "rejected" as const;
        } else {
          row = result;
        }
      }
      if (card.hubStatus === "removing") {
        yield* removeLocal();
      } else
        yield* store.markCardHubSynced(card.cardId, card.revision, {
          id: remote.card_id,
          status: row.status === "reopened" ? "open" : row.status,
          updatedAt: row.updated_at,
        });
      // A backfilled page can already have been answered on the hub before the first sync.
      if (!action && row.status !== "open" && row.status !== "aside")
        yield* incoming(row, { card_id: card.cardId, revision: card.revision });
      else yield* remember(card, row);
      return true;
    });

    const retryAfter = new Map<string, number>();
    const flush = Effect.fn("CosmohubCardSync.flush")(function* () {
      const now = yield* Clock.currentTimeMillis;
      for (const [id, until] of retryAfter) if (until <= now) retryAfter.delete(id);
      const batch = yield* store.listUnsyncedCardsForHub(64, [...retryAfter.keys()]);
      if (!batch.length) return "idle";
      const resolve = yield* readTiers;
      for (const card of batch) {
        const result = yield* sync(card, resolve);
        if (!result) return "failed";
        if (result === "rejected")
          retryAfter.set(card.cardId, (yield* Clock.currentTimeMillis) + 60_000);
      }
      return "more";
    });
    yield* forkParked(
      Effect.gen(function* () {
        let retryMs = 1000;
        while (true) {
          const result = yield* flush().pipe(Effect.orElseSucceed(() => "failed" as const));
          if (result !== "more") yield* Effect.sleep(result === "idle" ? 1000 : retryMs);
          retryMs = result === "failed" ? Math.min(60_000, retryMs * 2) : 1000;
        }
      }),
    );

    // The stream has no replay cursor. Pin each GET to the revision read before the request.
    const reconcile = Effect.fn("CosmohubCardSync.reconcile")(function* () {
      const cards = yield* sql<{ card_id: string; hub_card_id: string; revision: number }>`
        SELECT c.card_id,c.hub_card_id,c.revision FROM orchestration_v2_projection_cards c
        JOIN orchestration_v2_projection_threads t ON t.thread_id=c.thread_id
        WHERE c.recipient='user' AND c.kind <> 'handoff'
          AND (c.status='open' OR c.hub_updated_at >= ${(yield* Clock.currentTimeMillis) - 86_400_000})
          AND c.hub_synced_revision=c.revision AND c.hub_card_id IS NOT NULL AND ${hubCardVisible(sql)}`;
      yield* Effect.forEach(
        cards,
        (card) =>
          Effect.gen(function* () {
            const row = yield* send(Request.get(`${config.base}/${card.hub_card_id}`));
            if (row && typeof row !== "string") yield* incoming(row, card);
          }),
        { concurrency: 4, discard: true },
      );
    });
    let delay = 1000;
    const listen = Effect.fn("CosmohubCardSync.listen")(
      function* () {
        const response = yield* HttpClient.withScope(client.pipe(HttpClient.filterStatusOk))
          .execute(
            Request.get(config.base + "/stream").pipe(
              Request.bearerToken(config.bearer),
              Request.accept("text/event-stream"),
            ),
          )
          .pipe(Effect.timeout("5 seconds"));
        yield* Effect.forkChild(reconcile().pipe(Effect.ignore({ log: true })));
        yield* response.stream.pipe(
          Stream.decodeText,
          Stream.pipeThroughChannel(Sse.decode({ maxEventSize: 512 * 1024 })),
          Stream.runForEach((event) => {
            if (event.event === "ready") return Effect.void;
            delay = 1000;
            const row = unpack(Option.getOrUndefined(decodeEvent(event.data)));
            return row ? incoming(row) : Effect.void;
          }),
        );
      },
      Effect.scoped,
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    );
    yield* forkParked(
      Effect.gen(function* () {
        while (true) {
          yield* listen().pipe(Effect.ignore);
          yield* Effect.sleep(delay);
          delay = Math.min(60_000, delay * 2);
        }
      }),
    );
  });

  return CosmohubCardSync.of({
    enabled: !!config,
    start,
    prepare: prepare(),
    subscribeChanges: PubSub.subscribe(changes),
    activeThreads: Effect.sync(() => [...active.keys()]),
    forgetThread: (id) => active.delete(id),
    syncCardState: Effect.fn("CosmohubCardSync.syncCardState")(function* ({ cardId, action }) {
      // The web client sends these after recording the visit or the signed answer.
      if (action === "answered" || action === "dismissed" || action === "reopened") {
        if (!config) return false;
        const expected = action === "reopened" ? "open" : action;
        const [card] = yield* sql<{ status: ProjectedCard["status"] }>`
          SELECT status FROM orchestration_v2_projection_cards WHERE hub_card_id = ${cardId}
          AND recipient = 'user' AND kind <> 'handoff'`.pipe(Effect.orElseSucceed(() => []));
        return card !== undefined && statusOf(card.status) === expected;
      }
      return yield* post(cardId, "state", { action });
    }),
    setCardTierOverride: Effect.fn("CosmohubCardSync.setCardTierOverride")(function* ({
      cardId,
      tierOverride,
    }) {
      return yield* post(cardId, "tier", { tier_override: tierOverride ?? "" });
    }),
  });
});
export const layer = Layer.effect(CardEnrichment.CardEnrichment, CosmohubCardSync).pipe(
  Layer.provideMerge(Layer.effect(CosmohubCardSync, make)),
);
export const worker = Layer.effectDiscard(
  Effect.flatMap(CosmohubCardSync, (service) => service.start),
);
