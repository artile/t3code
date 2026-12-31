import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CardTier,
  findCosmosBinding,
  type CosmosWaitingCard,
  type SetCardTierOverride,
  type SyncCardState,
} from "@t3tools/contracts/cosmosConsole";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Equal from "effect/Equal";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Sse from "effect/encoding/Sse";
import * as HttpClient from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import { parse } from "smol-toml";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { forkParked } from "../serverActivation.ts";
import { readCosmosConsole } from "./CosmosConsole.ts";
import { makeProjectTierResolver } from "./projectTierResolver.ts";
import { isGateCard } from "./questionCard.ts";

const RemoteCard = Schema.Struct({
  card_id: Schema.String.check(Schema.isPattern(/^CRD-\d+$/)),
  source_key: Schema.optional(Schema.String),
  tier_override: Schema.optional(Schema.NullOr(Schema.Union([CardTier, Schema.Literal("")]))),
  status: Schema.Literals(["open", "aside", "answered", "dismissed", "superseded", "expired"]),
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

interface CardThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId?: string;
  readonly workspaceRoot?: string | undefined;
  readonly projectSlug?: string | undefined;
  readonly client?: string | undefined;
}

type Enrich = (thread: CardThread, cards: readonly CosmosWaitingCard[]) => CosmosWaitingCard[];
export const CloseGraceMs = Context.Reference("t3/cosmos/CosmohubCardSync/CloseGraceMs", {
  defaultValue: () => 2500,
});

export class CosmohubCardSync extends Context.Service<
  CosmohubCardSync,
  {
    readonly enabled: boolean;
    readonly forgetThread: (id: ThreadId, closeActive?: boolean) => void;
    readonly prepare: Effect.Effect<Enrich>;
    readonly subscribeChanges: Effect.Effect<PubSub.Subscription<ThreadId>, never, Scope.Scope>;
    readonly activeThreads: Effect.Effect<readonly ThreadId[]>;
    readonly syncCardState: (input: SyncCardState) => Effect.Effect<boolean>;
    readonly setCardTierOverride: (input: SetCardTierOverride) => Effect.Effect<boolean>;
  }
>()("t3/cosmos/CosmohubCardSync") {}

function metadata(env: string, thread: CardThread, card: CosmosWaitingCard, tier: CardTier) {
  const name = card.name ?? "";
  const sensitive = isGateCard(name) || /^outbound(?:-failure)?~/.test(name);
  return {
    source_key: `t3:${env}:${thread.id}:${card.id}`,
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

interface Entry {
  payload: ReturnType<typeof metadata>;
  remote?: RemoteCard;
}

const make = Effect.gen(function* () {
  const config = yield* readConfig();
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const env = yield* environment.getEnvironmentId;
  const readTiers = yield* makeProjectTierResolver();
  const consoleConfig = Option.getOrUndefined(yield* readCosmosConsole())?.config;
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const changes = yield* Effect.acquireRelease(PubSub.sliding<ThreadId>(1024), PubSub.shutdown);
  const closeGraceMs = yield* CloseGraceMs;
  const entries = new Map<string, Entry>();
  const byId = new Map<string, Entry>();
  const pending = new Set<Entry>();
  const active = new Map<ThreadId, Set<Entry>>();
  // A close RPC can arrive just after the local projection drops its page.
  const recent = new Map<string, Entry>();
  const evictedForClose = new Set<Entry>();
  const queuedCloses = new Map<string, Entry>();
  const pendingClose = new Map<
    string,
    { readonly entry: Entry; readonly dueAt: number; readonly attempts: number }
  >();
  const closingInFlight = new Set<string>();
  const closeCancelled = new Set<string>();
  const MAX_CLOSE_ATTEMPTS = 4;
  const closeWake = yield* Queue.sliding<void>(1);
  const enqueueClose = (cardId: string, entry: Entry) => {
    closeCancelled.delete(cardId);
    if (!pendingClose.has(cardId)) {
      queuedCloses.set(cardId, entry);
      Queue.offerUnsafe(closeWake, undefined);
    }
  };
  const cancelClose = (cardId: string) => {
    queuedCloses.delete(cardId);
    pendingClose.delete(cardId);
    if (closingInFlight.has(cardId)) closeCancelled.add(cardId);
  };
  const retain = (id: ThreadId, current?: Set<Entry>, closeActive = true) => {
    for (const entry of active.get(id) ?? []) {
      if (current?.has(entry)) continue;
      pending.delete(entry);
      entries.delete(entry.payload.source_key);
      if (entry.remote) {
        byId.delete(entry.remote.card_id);
        recent.set(entry.remote.card_id, entry);
        if (recent.size > 512) recent.delete(recent.keys().next().value!);
        if (closeActive && (entry.remote.status === "open" || entry.remote.status === "aside")) {
          enqueueClose(entry.remote.card_id, entry);
        }
      } else if (closeActive) {
        evictedForClose.add(entry);
        if (evictedForClose.size > 512)
          evictedForClose.delete(evictedForClose.values().next().value!);
      }
    }
    if (current?.size) active.set(id, current);
    else active.delete(id);
  };
  const wake = yield* Queue.sliding<void>(1);

  const prepare = Effect.fn("CosmohubCardSync.prepare")(function* () {
    const resolve = yield* readTiers;
    const enrich: Enrich = (source, cards) => {
      const projectSlug =
        source.projectSlug ??
        consoleConfig?.projects?.find((project) => project.t3Thread === source.id)?.slug ??
        findCosmosBinding(consoleConfig, {
          id: source.projectId ?? "",
          workspaceRoot: source.workspaceRoot ?? "",
        })?.project;
      const thread = { ...source, projectSlug };
      const tier = resolve(thread);
      if (!config) return cards.map((card) => ({ ...card, tier }));
      const current = new Set<Entry>();
      const visible = cards.flatMap((card): CosmosWaitingCard[] => {
        const body = metadata(env, thread, card, tier);
        let entry = entries.get(body.source_key);
        if (!entry || !Equal.equals(entry.payload, body)) {
          if (!entry) {
            entry = { payload: body };
            entries.set(body.source_key, entry);
          }
          entry.payload = body;
          pending.add(entry);
          Queue.offerUnsafe(wake, undefined);
        }
        evictedForClose.delete(entry);
        if (entry.remote) cancelClose(entry.remote.card_id);
        current.add(entry);
        const remote = entry.remote;
        if (!remote) return [{ ...card, tier }];
        if (remote.status !== "open" && remote.status !== "aside") return [];
        return [
          {
            ...card,
            tier,
            cardId: remote.card_id,
            status: remote.status,
            ...(remote.seen_at ? { seenAt: remote.seen_at } : {}),
            ...(remote.tier_override ? { tierOverride: remote.tier_override } : {}),
          },
        ];
      });
      retain(thread.id, current);
      return visible;
    };
    return enrich;
  });

  const apply = Effect.fn("CosmohubCardSync.apply")(function* (data: unknown, expected?: Entry) {
    const value = Option.getOrUndefined(decodeCard(data));
    if (!value) return false;
    const row = "card" in value ? value.card : value;
    const entry =
      expected ??
      (row.source_key ? entries.get(row.source_key) : undefined) ??
      byId.get(row.card_id) ??
      recent.get(row.card_id);
    if (!entry || (row.source_key && row.source_key !== entry.payload.source_key)) return false;
    const prev = entry.remote;
    if (prev && prev.card_id !== row.card_id) return false;
    if ((prev?.updated_at ?? 0) > (row.updated_at ?? Infinity)) return true;
    if (entries.get(entry.payload.source_key) !== entry) {
      entry.remote = row;
      if (row.status !== "open" && row.status !== "aside") cancelClose(row.card_id);
      if (evictedForClose.delete(entry)) {
        recent.set(row.card_id, entry);
        if (recent.size > 512) recent.delete(recent.keys().next().value!);
        if (row.status === "open" || row.status === "aside") enqueueClose(row.card_id, entry);
      }
      return true;
    }
    entry.remote = row;
    if (row.status !== "open" && row.status !== "aside") cancelClose(row.card_id);
    recent.delete(row.card_id);
    byId.set(row.card_id, entry);
    if (
      prev?.status !== row.status ||
      prev?.tier_override !== row.tier_override ||
      prev?.seen_at !== row.seen_at
    )
      yield* PubSub.publish(changes, entry.payload.thread_id);
    return true;
  });

  const send = Effect.fn("CosmohubCardSync.send")(
    function* (request: Request.HttpClientRequest, entry: Entry) {
      if (!config) return false;
      const response = yield* client.execute(Request.bearerToken(request, config.bearer));
      return yield* apply(yield* response.json, entry);
    },
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.timeout("4 seconds"),
    Effect.orElseSucceed(() => false),
  );

  if (config) {
    let retryMs = 1000;
    const flush = Effect.fn("CosmohubCardSync.flush")(function* () {
      yield* Queue.take(wake);
      yield* Effect.sleep("100 millis");
      const batch = [...pending].slice(0, 16);
      const results = yield* Effect.forEach(
        batch,
        (entry) =>
          Effect.gen(function* () {
            if (!pending.delete(entry)) return true;
            const ok = yield* send(
              Request.put(config.base + "/upsert").pipe(Request.bodyJsonUnsafe(entry.payload)),
              entry,
            );
            if (!ok && entries.get(entry.payload.source_key) === entry) pending.add(entry);
            return ok;
          }),
        { concurrency: 4 },
      );
      if (results.some(Boolean)) retryMs = 1000;
      else {
        yield* Effect.sleep(retryMs);
        retryMs = Math.min(60_000, retryMs * 2);
      }
      if (pending.size) yield* Queue.offer(wake, undefined);
    });
    yield* forkParked(flush().pipe(Effect.forever));

    // Close cards in Cosmohub when they leave T3's waitingCards outside explicit client RPCs
    // (e.g. settled threads, Telegram/Optimus Desk answers, --closes, or LinkApprovals).
    // Each card keeps its own deadline so a newly dropped card never piggybacks on an older timer.
    const flushClosures = Effect.fn("CosmohubCardSync.flushClosures")(function* () {
      if (queuedCloses.size === 0 && pendingClose.size === 0) {
        yield* Queue.take(closeWake);
      }
      const now = yield* Clock.currentTimeMillis;
      for (const [cardId, entry] of queuedCloses) {
        queuedCloses.delete(cardId);
        if (!pendingClose.has(cardId)) {
          pendingClose.set(cardId, { entry, dueAt: now + closeGraceMs, attempts: 0 });
        }
      }
      let nextDue = Infinity;
      const ready: Array<readonly [string, Entry, number]> = [];
      for (const [cardId, item] of pendingClose) {
        if (item.dueAt <= now) {
          ready.push([cardId, item.entry, item.attempts]);
        } else if (item.dueAt < nextDue) {
          nextDue = item.dueAt;
        }
      }
      if (ready.length > 0) {
        yield* Effect.forEach(
          ready.slice(0, 16),
          ([cardId, entry, attempts]) =>
            Effect.gen(function* () {
              if (!pendingClose.delete(cardId)) return;
              if (entries.has(entry.payload.source_key)) return;
              if (entry.remote?.status !== "open" && entry.remote?.status !== "aside") return;
              closingInFlight.add(cardId);
              const ok = yield* send(
                Request.post(`${config.base}/${cardId}/state`).pipe(
                  Request.bodyJsonUnsafe({ action: "dismissed", surface: "t3" }),
                ),
                entry,
              ).pipe(Effect.ensuring(Effect.sync(() => closingInFlight.delete(cardId))));
              const cancelled = closeCancelled.delete(cardId);
              if (
                !ok &&
                !cancelled &&
                attempts + 1 < MAX_CLOSE_ATTEMPTS &&
                !entries.has(entry.payload.source_key) &&
                !pendingClose.has(cardId) &&
                (entry.remote?.status === "open" || entry.remote?.status === "aside")
              ) {
                const retryAt =
                  (yield* Clock.currentTimeMillis) +
                  Math.min(60_000, Math.max(10, closeGraceMs) * 2 ** attempts);
                pendingClose.set(cardId, { entry, dueAt: retryAt, attempts: attempts + 1 });
              }
            }),
          { concurrency: 4, discard: true },
        );
        return;
      }
      if (nextDue < Infinity) {
        const waitMs = Math.max(1, nextDue - now);
        yield* Effect.race(Effect.sleep(waitMs), Queue.take(closeWake));
      }
    });
    yield* forkParked(flushClosures().pipe(Effect.forever));

    // The hub has no replay cursor. Read state after subscribing so events missed while
    // disconnected are covered, without repeating writes or creating more audit events.
    const reconcile = Effect.fn("CosmohubCardSync.reconcile")(function* () {
      yield* Effect.forEach(
        [...byId],
        ([id, entry]) => send(Request.get(`${config.base}/${id}`), entry),
        { concurrency: 4, discard: true },
      );
    });
    let delay = 1000;
    const listen = Effect.fn("CosmohubCardSync.listen")(
      function* () {
        const response = yield* HttpClient.withScope(client)
          .execute(
            Request.get(config.base + "/stream").pipe(
              Request.bearerToken(config.bearer),
              Request.accept("text/event-stream"),
            ),
          )
          .pipe(Effect.timeout("5 seconds"));
        yield* Effect.forkChild(reconcile());
        yield* response.stream.pipe(
          Stream.decodeText,
          Stream.pipeThroughChannel(Sse.decode({ maxEventSize: 512 * 1024 })),
          Stream.runForEach((event) => {
            if (event.event === "ready") return Effect.void;
            delay = 1000;
            return apply(Option.getOrUndefined(decodeEvent(event.data)));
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
  }

  const post = Effect.fn("CosmohubCardSync.post")(function* (
    id: string,
    route: string,
    body: Readonly<{ readonly action?: string } & Record<string, unknown>>,
  ) {
    if (route === "state" && body.action !== "seen") cancelClose(id);
    const entry = byId.get(id) ?? recent.get(id);
    if (!config || !entry) return false;
    return yield* send(
      Request.post(`${config.base}/${id}/${route}`).pipe(
        Request.bodyJsonUnsafe({ ...body, surface: "t3" }),
      ),
      entry,
    );
  });
  return CosmohubCardSync.of({
    enabled: !!config,
    prepare: prepare(),
    subscribeChanges: PubSub.subscribe(changes),
    activeThreads: Effect.sync(() => [...active.keys()]),
    forgetThread: (id, closeActive = true) => retain(id, undefined, closeActive),
    syncCardState: Effect.fn("CosmohubCardSync.syncCardState")(function* ({ cardId, action }) {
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
export const layer = Layer.effect(CosmohubCardSync, make);
