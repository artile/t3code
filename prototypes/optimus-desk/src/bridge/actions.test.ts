// oxlint-disable t3code/no-manual-effect-runtime-in-tests, effecttsgo/any-unknown-in-error-context, effecttsgo/global-error-in-effect-failure, effecttsgo/node-builtin-import -- standalone node:test suite outside the workspace vitest runner
import * as NodeAssert from "node:assert/strict";
import * as NodeHttp from "node:http";
import * as NodeTest from "node:test";

import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { FRONT_THREAD_PIN_ORDER_KEY } from "@t3tools/shared/pinOrderKey";
import { selectNextCard } from "@t3tools/shared/cardPriority";
import type { CosmosWaitingCard } from "@t3tools/contracts/cosmosConsole";
import { answeredPageNames } from "@t3tools/shared/cardSignature";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "../../../../packages/client-runtime/src/connection/model.ts";
import * as EnvironmentSupervisor from "../../../../packages/client-runtime/src/connection/supervisor.ts";
import { RpcPermissionGuard } from "../../../../packages/client-runtime/src/rpc/client.ts";
import {
  dispatchedDecisionKeysAtom,
  doneCardKeysAtom,
  markCardDone,
  markDecisionDispatched,
} from "../../../../apps/web/src/cosmos/cosmosDecisions.ts";
import { makeActions } from "./actions.ts";
import {
  deskCard,
  hasRequest,
  listMachines,
  pruneConfirmedKeys,
  putShells,
  readSnoozedItems,
  readStack,
} from "./cards.ts";
import { readCardUpdate } from "../shared/protocol.ts";
import type { Host, Reach } from "./host.ts";
import { appAtomRegistry } from "./web-seam/atomRegistry.ts";

const ENV_ID = EnvironmentId.make("env-mac");
const THREAD_ID = ThreadId.make("mcp:test-thread");
const AT = DateTime.makeUnsafe("2026-12-29T15:43:13.000Z");

function makeSnapshot(
  waitingCards: readonly CosmosWaitingCard[],
  options?: {
    readonly settledOverride?: "settled" | "active" | null;
    readonly settledAt?: typeof AT | null;
    readonly snoozedUntil?: typeof AT | null;
    readonly pinOrderKey?: string | null;
  },
): OrchestrationV2ShellSnapshot {
  return {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [],
    archivedThreads: [],
    threads: [
      {
        createdBy: "agent",
        creationSource: "mcp",
        id: THREAD_ID,
        projectId: ProjectId.make("proj-1"),
        title: "Optimus Desk",
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "main",
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: THREAD_ID },
        forkedFrom: null,
        latestRunId: null,
        activeRunId: null,
        status: "completed",
        pendingRuntimeRequest: null,
        latestVisibleMessage: null,
        latestUserMessageAt: AT,
        hasActionableProposedPlan: false,
        itemCount: 1,
        visibleItemCount: 1,
        createdAt: AT,
        updatedAt: AT,
        archivedAt: null,
        settledOverride: options?.settledOverride ?? null,
        settledAt: options?.settledAt ?? null,
        ...(options?.snoozedUntil === undefined ? {} : { snoozedUntil: options.snoozedUntil }),
        ...(options?.pinOrderKey === undefined ? {} : { pinOrderKey: options.pinOrderKey }),
        lastVisitedAt: AT,
        deletedAt: null,
        waitingCards,
      },
    ],
  };
}

function makeFakeHost(
  snapshot: OrchestrationV2ShellSnapshot,
  options?: {
    readonly onSyncCardState?: (input: unknown) => Effect.Effect<boolean>;
    readonly onDispatchCommand?: (
      command: OrchestrationV2Command,
    ) => Effect.Effect<{ readonly sequence: number }, Error>;
  },
) {
  const mutations: unknown[] = [];
  const dispatched: OrchestrationV2Command[] = [];
  const target = new BearerConnectionTarget({
    environmentId: ENV_ID,
    label: "Mac",
    connectionId: ENV_ID,
  });
  const session = {
    client: {
      [WS_METHODS.syncCardState]: (input: unknown) => {
        mutations.push(input);
        return options?.onSyncCardState ? options.onSyncCardState(input) : Effect.succeed(true);
      },
      [WS_METHODS.setCardTierOverride]: (input: unknown) => {
        mutations.push(input);
        return Effect.succeed(true);
      },
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) => {
        dispatched.push(command);
        return options?.onDispatchCommand
          ? options.onDispatchCommand(command)
          : Effect.succeed({ sequence: dispatched.length });
      },
      [WS_METHODS.assetsPersistChatAttachments]: (input: {
        readonly attachments: ReadonlyArray<{
          readonly name: string;
          readonly mimeType: string;
          readonly sizeBytes: number;
        }>;
      }) =>
        Effect.succeed({
          attachments: input.attachments.map((att, index) => ({
            type: "image" as const,
            id: `att-${index}`,
            name: att.name,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
          })),
        }),
    },
  };
  type SupervisorSession =
    Parameters<
      typeof EnvironmentSupervisor.EnvironmentSupervisor.of
    >[0]["session"] extends SubscriptionRef.SubscriptionRef<infer Value>
      ? Value
      : never;
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state: Effect.runSync(
      SubscriptionRef.make<SupervisorConnectionState>({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
    ),
    session: Effect.runSync(SubscriptionRef.make<SupervisorSession>(Option.some(session as never))),
    prepared: Effect.runSync(SubscriptionRef.make(Option.none())),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const machine = {
    environmentId: ENV_ID,
    label: "Mac",
    httpBaseUrl: "http://127.0.0.1:3773",
    supervisor,
    prepared: supervisor.prepared,
    run: Effect.void,
  };
  const host: Host = { machine: machine as never, shells: snapshot, config: null, problem: null };
  const run: Reach["run"] = (_host, command) =>
    Effect.runPromise(
      command.pipe(
        Effect.provide(SecureRandom.layerWebCrypto),
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
      ) as Effect.Effect<Effect.Success<typeof command>, unknown>,
    );
  const reach: Reach = {
    run,
    readThread: async () => {
      throw new Error("not used");
    },
    readOlder: async () => {
      throw new Error("not used");
    },
    operate: async (_h, command) => {
      try {
        await run(_h, command);
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: "offline", message: String(error) };
      }
    },
  };
  listMachines([machine as never]);
  putShells(machine as never, snapshot, true);
  return { host, machine, reach, dispatched, mutations };
}

NodeTest.describe("optimus-desk bridge actions card-signature and sync parity", () => {
  NodeTest.it(
    "preserves exact page signature (answersPage: true), signs photo-only answers, refuses forged signatures, and prunes confirmed keys on reopen",
    async () => {
      const card = {
        cardId: "CRD-15",
        id: "reply-5-html",
        name: "reply-5",
        kind: "decision" as const,
        title: "Додати Web Share Target?",
        createdAt: "2026-12-29T15:43:13.000Z",
      };
      const otherCard = {
        id: "other-html",
        name: "gate--11223344",
        kind: "decision" as const,
        title: "Gate",
        createdAt: "2026-12-29T15:44:00.000Z",
      };
      const snap = makeSnapshot([card, otherCard]);
      const { host, machine, reach, dispatched, mutations } = makeFakeHost(snap);
      const hosts = new Map<string, Host>([[ENV_ID, host]]);
      const actions = makeActions({
        hosts,
        reach,
        optimus: { environmentId: ENV_ID, threadId: THREAD_ID },
        refresh: () => {},
        onChange: () => {},
        optimusThread: () => snap.threads[0],
      });
      const key = `${ENV_ID}:${THREAD_ID}:reply-5-html`;

      // 1. Forged signature for another card is refused before dispatching
      const forged = await actions.answer({
        requestId: "11111111-1111-4111-8111-111111111111",
        key,
        text: "✓ Так\n\n— зі сторінки gate--11223344",
      });
      NodeAssert.equal(forged.ok, false);
      NodeAssert.equal(dispatched.length, 0);

      // 2. Normal page answer keeps exact unquoted signature so the server closes the card
      const ok = await actions.answer({
        requestId: "22222222-2222-4222-8222-222222222222",
        key,
        text: "✓ Так, додай\n\n— зі сторінки reply-5",
      });
      NodeAssert.equal(ok.ok, true);
      NodeAssert.deepEqual(mutations, [{ cardId: "CRD-15", action: "answered" }]);
      NodeAssert.equal(dispatched.length, 1);
      const firstCmd = dispatched[0]!;
      NodeAssert.equal(firstCmd.type, "message.dispatch");
      NodeAssert.deepEqual(answeredPageNames(firstCmd.text), ["reply-5"]);
      NodeAssert.ok(!firstCmd.text.includes("> — зі сторінки reply-5"));

      // 3. Server confirms card left waitingCards -> pruneConfirmedKeys clears local hide so reopen works
      putShells(machine as never, makeSnapshot([otherCard]), true);
      pruneConfirmedKeys();
      putShells(machine as never, makeSnapshot([card, otherCard]), true);
      NodeAssert.ok(readStack().waiting.some((item) => item.key === key));

      // 4. Photo-only page answer still signs with the card's name so server closes it
      const photoOnly = await actions.answer({
        requestId: "33333333-3333-4333-8333-333333333333",
        key,
        text: "",
        attachments: [
          {
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 12,
            dataUrl: "data:image/png;base64,AAAA",
          },
        ],
      });
      NodeAssert.equal(photoOnly.ok, true);
      const photoCmd = dispatched.at(-1)!;
      NodeAssert.equal(photoCmd.type, "message.dispatch");
      NodeAssert.deepEqual(answeredPageNames(photoCmd.text), ["reply-5"]);

      // 5. Plain chat send still quotes signature-like lines (answersPage is NOT set)
      const chatRes = await actions.send({
        requestId: "44444444-4444-4444-8444-444444444444",
        text: "Ось цитата\n\n— зі сторінки gate--11223344",
      });
      NodeAssert.equal(chatRes.ok, true);
      const chatCmd = dispatched.at(-1)!;
      NodeAssert.equal(chatCmd.type, "message.dispatch");
      NodeAssert.deepEqual(answeredPageNames(chatCmd.text), []);
      NodeAssert.ok(chatCmd.text.includes("> — зі сторінки gate--11223344"));

      // Clean up local state
      putShells(machine as never, makeSnapshot([]), true);
      pruneConfirmedKeys();
    },
  );

  NodeTest.it(
    "reopens a closed card, clears local done/dispatched keys, unsettles settled threads, and exposes card name",
    async () => {
      const card = {
        id: "reply-9-html",
        name: "reply-9",
        kind: "decision" as const,
        title: "Повернути картку?",
        createdAt: "2026-12-29T15:43:13.000Z",
      };
      const snap = makeSnapshot([card], { settledOverride: "settled", settledAt: AT });
      const { host, machine, reach, dispatched } = makeFakeHost(snap);
      const hosts = new Map<string, Host>([[ENV_ID, host]]);
      const actions = makeActions({
        hosts,
        reach,
        optimus: { environmentId: ENV_ID, threadId: THREAD_ID },
        refresh: () => {},
        onChange: () => {},
        optimusThread: () => snap.threads[0],
      });
      const key = `${ENV_ID}:${THREAD_ID}:reply-9-html`;

      // Mark locally done + dispatched so the card is hidden
      markCardDone(key);
      markDecisionDispatched(key);
      NodeAssert.equal(appAtomRegistry.get(doneCardKeysAtom).has(key), true);
      NodeAssert.equal(appAtomRegistry.get(dispatchedDecisionKeysAtom).has(key), true);

      // Reopen dispatches thread.visit(reopenCards) + thread.unsettle(reason: "user") and clears local keys
      const res = await actions.reopen({
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        cardId: "reply-9-html",
        visitedAt: "2026-12-29T15:43:13.000Z",
      });
      NodeAssert.equal(res.ok, true);
      NodeAssert.equal(dispatched.length, 2);
      const visitCmd = dispatched[0]!;
      NodeAssert.equal(visitCmd.type, "thread.visit");
      NodeAssert.deepEqual(visitCmd.reopenCards, ["reply-9-html"]);
      NodeAssert.equal(visitCmd.visitedAt, "2026-12-29T15:43:13.000Z");
      const unsettleCmd = dispatched[1]!;
      NodeAssert.equal(unsettleCmd.type, "thread.unsettle");
      NodeAssert.equal(unsettleCmd.reason, "user");
      NodeAssert.equal(appAtomRegistry.get(doneCardKeysAtom).has(key), false);
      NodeAssert.equal(appAtomRegistry.get(dispatchedDecisionKeysAtom).has(key), false);

      // When unsettled thread reopens, it only dispatches thread.visit (no thread.unsettle)
      dispatched.length = 0;
      const activeSnap = makeSnapshot([card]);
      host.shells = activeSnap;
      putShells(machine as never, activeSnap, true);
      const activeItem = readStack().waiting.find((item) => item.key === key);
      NodeAssert.ok(activeItem !== undefined);
      const projected = deskCard(activeItem, "Mac", undefined);
      NodeAssert.equal(projected.name, "reply-9");
      NodeAssert.equal(projected.pageId, "reply-9-html");

      const activeRes = await actions.reopen({
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        cardId: "reply-9-html",
        visitedAt: "2026-12-29T15:43:13.000Z",
      });
      NodeAssert.equal(activeRes.ok, true);
      NodeAssert.equal(dispatched.length, 1);
      NodeAssert.equal(dispatched[0]!.type, "thread.visit");

      // Offline host returns offline reason
      host.problem = "unreachable";
      const offlineRes = await actions.reopen({
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        cardId: "reply-9-html",
        visitedAt: "2026-12-29T15:43:13.000Z",
      });
      NodeAssert.equal(offlineRes.ok, false);
      NodeAssert.equal(offlineRes.reason, "offline");

      // Unknown host returns refused
      const missingRes = await actions.reopen({
        environmentId: "env-missing",
        threadId: THREAD_ID,
        cardId: "reply-9-html",
        visitedAt: "2026-12-29T15:43:13.000Z",
      });
      NodeAssert.equal(missingRes.ok, false);
      NodeAssert.equal(missingRes.reason, "refused");

      // Clean up local state
      putShells(machine as never, makeSnapshot([]), true);
      pruneConfirmedKeys();
    },
  );

  NodeTest.it(
    "renders userOnly secret_request with no confirm options and refuses chat replies that would cancel it",
    async () => {
      const secretId = "turn-item:secret-request:coop-mr:booking-client-json-1";
      const baseSnap = makeSnapshot([]);
      const snap: OrchestrationV2ShellSnapshot = {
        ...baseSnap,
        threads: baseSnap.threads.map((thread) => ({
          ...thread,
          status: "running",
          activeRunId: "run-655" as never,
          pendingRuntimeRequest: {
            id: secretId as never,
            kind: "user_input",
            createdAt: DateTime.makeUnsafe("2026-12-30T10:05:00.000Z"),
            blocking: true,
            userOnly: true,
          },
          pendingDecision: {
            id: `req:${secretId}`,
            channel: "Secret",
            trigger: "Вставте Google client JSON.",
            details: ["Відкрий тред (⌘I), щоб безпечно ввести секрет."],
            question: "Ввести секрет у треді (⌘I): Google client JSON",
            options: [],
            createdAt: "2026-12-30T10:05:00.000Z",
          },
        })),
      };
      const { host, machine, reach, dispatched } = makeFakeHost(snap);
      const actions = makeActions({
        hosts: new Map([[ENV_ID, host]]),
        reach,
        optimus: { environmentId: ENV_ID, threadId: ThreadId.make("other-optimus") },
        refresh: () => {},
        onChange: () => {},
        optimusThread: () => snap.threads[0],
      });

      const stack = readStack();
      NodeAssert.equal(stack.waiting.length, 1);
      const item = stack.waiting[0]!;
      NodeAssert.equal(hasRequest(item), false);
      const card = deskCard(item, "local", undefined);
      NodeAssert.deepEqual(card.plain?.questions, []);

      const result = await actions.answer({
        requestId: "44444444-4444-4444-8444-444444444444",
        key: item.key,
        text: "✓ Підтвердити і продовжити",
      });
      NodeAssert.equal(result.ok, false);
      NodeAssert.equal(result.ok === false && result.reason, "refused");
      NodeAssert.equal(dispatched.length, 0);

      putShells(machine as never, makeSnapshot([]), true);
      pruneConfirmedKeys();
    },
  );
});

NodeTest.it(
  "keeps hub IDs separate from pages and routes edits, close and reopen to their own host",
  async () => {
    const page = (
      id: number,
      kind: CosmosWaitingCard["kind"],
      tier: CosmosWaitingCard["tier"],
      extra: Partial<CosmosWaitingCard> = {},
    ): CosmosWaitingCard => ({
      id: id + "-html",
      cardId: "CRD-" + id,
      kind,
      tier,
      title: String(id),
      createdAt: "2026-12-29T15:4" + id + ":00.000Z",
      status: "open",
      ...extra,
    });
    const snap = makeSnapshot([
      page(1, "result", "client"),
      page(2, "decision", "product"),
      page(5, "blocker", "personal", { tierOverride: "client", ticketId: "COSM-907" }),
      page(3, "alert", "internal"),
      page(4, "decision", "personal"),
      page(0, "urgent", "personal", { seenAt: 123 }),
      page(8, "decision", "client"),
      page(7, "decision", "client"),
      page(9, "decision", "client", { status: "aside" }),
    ]);
    const { host, reach, mutations, dispatched } = makeFakeHost(snap);
    const actions = makeActions({
      hosts: new Map([[ENV_ID, host]]),
      reach,
      optimus: { environmentId: ENV_ID, threadId: THREAD_ID },
      refresh: () => {},
      onChange: () => {},
      optimusThread: () => snap.threads[0],
    });
    const cards = readStack().waiting.map((item) => deskCard(item, "Mac", undefined));
    NodeAssert.deepEqual(
      cards.map((c) => c.bucket),
      [0, 1, 1, 1, 2, 3, 4, 5],
    );
    NodeAssert.deepEqual(
      cards.map((c) => c.title),
      ["0", "5", "7", "8", "2", "3", "4", "1"],
    );
    const blocker = cards[1]!;
    NodeAssert.equal(blocker.cardId, "CRD-5");
    NodeAssert.equal(blocker.pageId, "5-html");
    NodeAssert.equal(blocker.ticketId, "COSM-907");
    NodeAssert.equal(blocker.tierOverride, "client");
    NodeAssert.equal(cards[0]?.seenAt, 123);
    NodeAssert.equal(selectNextCard(cards, blocker), cards[2]);
    NodeAssert.equal(selectNextCard(cards.toSpliced(2, 2), blocker), cards[0]);
    const key = blocker.key;
    await actions.updateCard(key, { action: "seen" });
    NodeAssert.equal(dispatched.length, 0);
    await actions.updateCard(key, { action: "aside" });
    await actions.updateCard(readStack().aside[0]!.key, { action: "unaside" });
    await actions.updateCard(key, { tierOverride: "product" });
    await actions.updateCard(key, { tierOverride: null });
    await actions.done(key);
    await actions.updateCard(key, { action: "reopened" });
    NodeAssert.deepEqual(mutations, [
      { cardId: "CRD-5", action: "seen" },
      { cardId: "CRD-5", action: "aside" },
      { cardId: "CRD-9", action: "unaside" },
      { cardId: "CRD-5", tierOverride: "product" },
      { cardId: "CRD-5", tierOverride: null },
      { cardId: "CRD-5", action: "dismissed" },
      { cardId: "CRD-5", action: "reopened" },
    ]);
    NodeAssert.deepEqual(
      dispatched.map((c) => c.type === "thread.visit" && (c.closeCards ?? c.reopenCards)),
      [["5-html"], ["5-html"]],
    );
  },
);

NodeTest.it(
  "done settles the thread immediately without waiting on a stalled hub sync",
  async () => {
    const snap = makeSnapshot([
      {
        id: "solo-html",
        cardId: "CRD-88",
        kind: "result",
        tier: "internal",
        title: "Solo report",
        createdAt: "2026-12-29T16:00:00.000Z",
        status: "open",
      },
    ]);
    let releaseSync: (() => void) | undefined;
    let markSyncStarted: (() => void) | undefined;
    const syncStarted = new Promise<void>((resolve) => {
      markSyncStarted = resolve;
    });
    const { host, machine, reach, dispatched } = makeFakeHost(snap, {
      onSyncCardState: () =>
        Effect.callback<boolean>((resume) => {
          markSyncStarted?.();
          releaseSync = () => resume(Effect.succeed(true));
        }),
    });
    const actions = makeActions({
      hosts: new Map([[ENV_ID, host]]),
      reach,
      optimus: { environmentId: ENV_ID, threadId: ThreadId.make("other-optimus") },
      refresh: () => {},
      onChange: () => {},
      optimusThread: () => snap.threads[0],
    });
    const key = `${ENV_ID}:${THREAD_ID}:solo-html`;
    const donePromise = actions.done(key);

    await syncStarted;
    // Settle is already dispatched while Cosmohub sync is still in flight.
    NodeAssert.deepEqual(
      dispatched.map((c) => c.type),
      ["thread.visit", "thread.settle"],
    );
    releaseSync?.();
    const result = await donePromise;
    NodeAssert.equal(result.ok, true);
    putShells(machine as never, makeSnapshot([]), true);
    pruneConfirmedKeys();
  },
);

NodeTest.it(
  "does not settle the thread when closing an earlier card fails while closing a sibling card succeeds",
  async () => {
    const cardA: CosmosWaitingCard = {
      id: "race-a-html",
      cardId: "CRD-91",
      kind: "result",
      tier: "internal",
      title: "Card A",
      createdAt: "2026-12-29T16:00:00.000Z",
      status: "open",
    };
    const cardB: CosmosWaitingCard = {
      id: "race-b-html",
      cardId: "CRD-92",
      kind: "result",
      tier: "internal",
      title: "Card B",
      createdAt: "2026-12-29T16:01:00.000Z",
      status: "open",
    };
    const snap = makeSnapshot([cardA, cardB]);
    let releaseCardA: (() => void) | undefined;
    let markCardAStarted: (() => void) | undefined;
    const cardAStarted = new Promise<void>((resolve) => {
      markCardAStarted = resolve;
    });
    const { host, machine, reach, dispatched } = makeFakeHost(snap, {
      onDispatchCommand: (command) => {
        if (command.type === "thread.visit" && command.closeCards?.includes("race-a-html")) {
          return Effect.callback<{ readonly sequence: number }, Error>((resume) => {
            markCardAStarted?.();
            releaseCardA = () => resume(Effect.fail(new Error("card A failed")));
          });
        }
        if (command.type === "thread.visit" && command.closeCards?.includes("race-b-html")) {
          putShells(machine as never, makeSnapshot([cardA]), true);
        }
        return Effect.succeed({ sequence: dispatched.length });
      },
    });
    const actions = makeActions({
      hosts: new Map([[ENV_ID, host]]),
      reach,
      optimus: { environmentId: ENV_ID, threadId: ThreadId.make("other-optimus") },
      refresh: () => {},
      onChange: () => {},
      optimusThread: () => snap.threads[0],
    });
    const keyA = `${ENV_ID}:${THREAD_ID}:race-a-html`;
    const keyB = `${ENV_ID}:${THREAD_ID}:race-b-html`;

    const doneA = actions.done(keyA);
    await cardAStarted;
    const doneB = actions.done(keyB);
    releaseCardA?.();

    const [resA, resB] = await Promise.all([doneA, doneB]);
    NodeAssert.equal(resA.ok, false);
    NodeAssert.equal(resB.ok, true);
    NodeAssert.equal(
      dispatched.some((cmd) => cmd.type === "thread.settle"),
      false,
    );
    NodeAssert.ok(readStack().waiting.some((item) => item.key === keyA));

    putShells(machine as never, makeSnapshot([]), true);
    pruneConfirmedKeys();
  },
);

NodeTest.it(
  "does not settle the thread when close fails and a queued reopen runs while the card is still open",
  async () => {
    const card: CosmosWaitingCard = {
      id: "fail-reopen-html",
      cardId: "CRD-93",
      kind: "result",
      tier: "internal",
      title: "Solo card",
      createdAt: "2026-12-29T16:00:00.000Z",
      status: "open",
    };
    const snap = makeSnapshot([card]);
    let releaseClose: (() => void) | undefined;
    let markCloseStarted: (() => void) | undefined;
    const closeStarted = new Promise<void>((resolve) => {
      markCloseStarted = resolve;
    });
    const { host, machine, reach, dispatched } = makeFakeHost(snap, {
      onDispatchCommand: (command) => {
        if (command.type === "thread.visit" && command.closeCards?.includes("fail-reopen-html")) {
          return Effect.callback<{ readonly sequence: number }, Error>((resume) => {
            markCloseStarted?.();
            releaseClose = () => resume(Effect.fail(new Error("close failed")));
          });
        }
        if (command.type === "thread.visit" && command.reopenCards?.includes("fail-reopen-html")) {
          return Effect.fail(new Error("reopen would fail if called"));
        }
        return Effect.succeed({ sequence: dispatched.length });
      },
    });
    const actions = makeActions({
      hosts: new Map([[ENV_ID, host]]),
      reach,
      optimus: { environmentId: ENV_ID, threadId: ThreadId.make("other-optimus") },
      refresh: () => {},
      onChange: () => {},
      optimusThread: () => snap.threads[0],
    });
    const key = `${ENV_ID}:${THREAD_ID}:fail-reopen-html`;

    const donePromise = actions.done(key);
    await closeStarted;
    const reopenPromise = actions.updateCard(key, { action: "reopened" });
    releaseClose?.();

    const [doneRes, reopenRes] = await Promise.all([donePromise, reopenPromise]);
    NodeAssert.equal(doneRes.ok, false);
    NodeAssert.equal(reopenRes.ok, true);
    NodeAssert.equal(
      dispatched.some((cmd) => cmd.type === "thread.settle"),
      false,
    );
    NodeAssert.ok(readStack().waiting.some((item) => item.key === key));

    putShells(machine as never, makeSnapshot([]), true);
    pruneConfirmedKeys();
  },
);

NodeTest.it(
  "does not settle when a reopened sibling card is confirmed open before the next snapshot arrives",
  async () => {
    const cardA: CosmosWaitingCard = {
      id: "reopen-a-html",
      cardId: "CRD-94",
      kind: "result",
      tier: "internal",
      title: "Card A",
      createdAt: "2026-12-29T16:00:00.000Z",
      status: "open",
    };
    const cardB: CosmosWaitingCard = {
      id: "reopen-b-html",
      cardId: "CRD-95",
      kind: "result",
      tier: "internal",
      title: "Card B",
      createdAt: "2026-12-29T16:01:00.000Z",
      status: "open",
    };
    const snap = makeSnapshot([cardA, cardB]);
    const { host, machine, reach, dispatched } = makeFakeHost(snap);
    const actions = makeActions({
      hosts: new Map([[ENV_ID, host]]),
      reach,
      optimus: { environmentId: ENV_ID, threadId: ThreadId.make("other-optimus") },
      refresh: () => {},
      onChange: () => {},
      optimusThread: () => snap.threads[0],
    });
    const keyA = `${ENV_ID}:${THREAD_ID}:reopen-a-html`;
    const keyB = `${ENV_ID}:${THREAD_ID}:reopen-b-html`;

    // Close A and let the server drop A from waitingCards.
    NodeAssert.equal((await actions.done(keyA)).ok, true);
    putShells(machine as never, makeSnapshot([cardB]), true);
    pruneConfirmedKeys();

    // Reopen A, then deliver a stale snapshot without A before closing B -> must NOT settle.
    const reopenA = await actions.updateCard(keyA, { action: "reopened" });
    NodeAssert.equal(reopenA.ok, true);
    putShells(machine as never, makeSnapshot([cardB]), true);
    const doneB = await actions.done(keyB);
    NodeAssert.equal(doneB.ok, true);
    NodeAssert.equal(
      dispatched.some((cmd) => cmd.type === "thread.settle"),
      false,
    );

    putShells(machine as never, makeSnapshot([]), true);
    pruneConfirmedKeys();
  },
);

NodeTest.it(
  "does not settle when the thread transitions to running while closing the last card",
  async () => {
    const card: CosmosWaitingCard = {
      id: "running-last-html",
      cardId: "CRD-96",
      kind: "result",
      tier: "internal",
      title: "Last card",
      createdAt: "2026-12-29T16:00:00.000Z",
      status: "open",
    };
    const snap = makeSnapshot([card]);
    let releaseClose: (() => void) | undefined;
    let markCloseStarted: (() => void) | undefined;
    const closeStarted = new Promise<void>((resolve) => {
      markCloseStarted = resolve;
    });
    const { host, machine, reach, dispatched } = makeFakeHost(snap, {
      onDispatchCommand: (command) => {
        if (command.type === "thread.visit" && command.closeCards?.includes("running-last-html")) {
          return Effect.callback<{ readonly sequence: number }, Error>((resume) => {
            markCloseStarted?.();
            releaseClose = () => resume(Effect.succeed({ sequence: dispatched.length }));
          });
        }
        return Effect.succeed({ sequence: dispatched.length });
      },
    });
    const actions = makeActions({
      hosts: new Map([[ENV_ID, host]]),
      reach,
      optimus: { environmentId: ENV_ID, threadId: ThreadId.make("other-optimus") },
      refresh: () => {},
      onChange: () => {},
      optimusThread: () => snap.threads[0],
    });
    const key = `${ENV_ID}:${THREAD_ID}:running-last-html`;

    const donePromise = actions.done(key);
    await closeStarted;
    // Thread begins running before visitThread finishes.
    const runningSnap: OrchestrationV2ShellSnapshot = {
      ...snap,
      threads: snap.threads.map((t) => ({ ...t, status: "running", waitingCards: [] })),
    };
    host.shells = runningSnap;
    putShells(machine as never, runningSnap, true);
    releaseClose?.();

    const result = await donePromise;
    NodeAssert.equal(result.ok, true);
    NodeAssert.equal(
      dispatched.some((cmd) => cmd.type === "thread.settle"),
      false,
    );

    putShells(machine as never, makeSnapshot([]), true);
    pruneConfirmedKeys();
  },
);

NodeTest.it(
  "uploads generic files via attachmentsCreateUploadUrl + HTTP stream and dispatches type=file attachments",
  async () => {
    const mp4Bytes = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
    let uploadedPath = "";
    let uploadedBody = Buffer.alloc(0);
    let uploadedContentType = "";
    const mockT3 = NodeHttp.createServer((req, res) => {
      uploadedPath = req.url ?? "";
      uploadedContentType = String(req.headers["content-type"] ?? "");
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        uploadedBody = Buffer.concat(chunks);
        res.writeHead(204).end();
      });
    });
    await new Promise<void>((resolve) => mockT3.listen(0, "127.0.0.1", resolve));
    const t3Port = (mockT3.address() as { port: number }).port;

    try {
      const snap = makeSnapshot([]);
      const { host, machine, reach, dispatched } = makeFakeHost(snap);
      (machine as { httpBaseUrl: string }).httpBaseUrl = `http://127.0.0.1:${t3Port}`;
      const sessionOpt = Effect.runSync(SubscriptionRef.get(machine.supervisor.session));
      const client = Option.getOrThrow(sessionOpt).client as Record<string, unknown>;
      client[WS_METHODS.attachmentsCreateUploadUrl] = (input: {
        readonly type: string;
        readonly name: string;
        readonly mimeType: string;
        readonly sizeBytes: number;
      }) =>
        Effect.succeed({
          attachmentId: "pending-33333333-3333-4333-8333-333333333333-mp4",
          relativeUrl: `/api/attachments/upload/mock-token-${input.type}`,
          expiresAt: 1_800_000_000_000,
        });
      client[WS_METHODS.attachmentsDelete] = () => Effect.void;

      const actions = makeActions({
        hosts: new Map([[ENV_ID, host]]),
        reach,
        optimus: { environmentId: ENV_ID, threadId: THREAD_ID },
        refresh: () => {},
        onChange: () => {},
        optimusThread: () => snap.threads[0],
      });

      const uploaded = await actions.uploadFile({
        name: "screen-20261230-174721.mp4",
        mimeType: "video/mp4",
        sizeBytes: mp4Bytes.length,
        body: (async function* () {
          yield mp4Bytes.subarray(0, 6);
          yield mp4Bytes.subarray(6);
        })(),
      });
      NodeAssert.equal(uploaded.ok, true);
      if (!uploaded.ok) throw new Error("expected upload ok");
      NodeAssert.equal(uploadedPath, "/api/attachments/upload/mock-token-file");
      NodeAssert.equal(uploadedContentType, "video/mp4");
      NodeAssert.deepEqual(uploadedBody, mp4Bytes);
      NodeAssert.deepEqual(uploaded.attachment, {
        type: "file",
        id: "pending-33333333-3333-4333-8333-333333333333-mp4",
        name: "screen-20261230-174721.mp4",
        mimeType: "video/mp4",
        sizeBytes: mp4Bytes.length,
      });

      const sent = await actions.send({
        requestId: "55555555-5555-4555-8555-555555555555",
        text: "",
        attachments: [uploaded.attachment],
      });
      NodeAssert.equal(sent.ok, true);
      const cmd = dispatched.at(-1)!;
      NodeAssert.equal(cmd.type, "message.dispatch");
      NodeAssert.equal(cmd.text, "Дивись вкладення.");
      NodeAssert.deepEqual(cmd.attachments, [
        {
          type: "file",
          id: "pending-33333333-3333-4333-8333-333333333333-mp4",
          name: "screen-20261230-174721.mp4",
          mimeType: "video/mp4",
          sizeBytes: mp4Bytes.length,
        },
      ]);

      putShells(machine as never, makeSnapshot([]), true);
      pruneConfirmedKeys();
    } finally {
      mockT3.close();
    }
  },
);

NodeTest.describe("optimus-desk snooze end-to-end", () => {
  NodeTest.it(
    "validates snooze/unsnooze payloads, dispatches thread.snooze/thread.unsnooze, surfaces snoozed cards, and guards front-thread",
    async () => {
      const tomorrow = "2099-01-02T07:00:00.000Z";
      const indefinite = "9999-12-31T23:59:59.000Z";

      NodeAssert.deepEqual(readCardUpdate({ action: "snooze", snoozedUntil: tomorrow }), {
        action: "snooze",
        snoozedUntil: tomorrow,
      });
      NodeAssert.deepEqual(readCardUpdate({ action: "unsnooze" }), { action: "unsnooze" });
      NodeAssert.equal(readCardUpdate({ action: "snooze" }), null);
      NodeAssert.equal(readCardUpdate({ action: "snooze", snoozedUntil: "not-a-date" }), null);

      const card: CosmosWaitingCard = {
        id: "snooze-1-html",
        cardId: "CRD-201",
        kind: "decision",
        tier: "internal",
        title: "Відкласти рішення?",
        createdAt: "2026-12-29T16:00:00.000Z",
        status: "aside",
      };
      const snap = makeSnapshot([card]);
      const { host, machine, reach, dispatched, mutations } = makeFakeHost(snap);
      const actions = makeActions({
        hosts: new Map([[ENV_ID, host]]),
        reach,
        optimus: { environmentId: ENV_ID, threadId: ThreadId.make("other-optimus") },
        refresh: () => {},
        onChange: () => {},
        optimusThread: () => snap.threads[0],
      });
      const key = `${ENV_ID}:${THREAD_ID}:snooze-1-html`;

      const past = await actions.updateCard(key, {
        action: "snooze",
        snoozedUntil: "2020-01-01T00:00:00.000Z",
      });
      NodeAssert.equal(past.ok, false);
      NodeAssert.equal(past.ok === false && past.reason, "refused");
      NodeAssert.equal(dispatched.length, 0);

      const snoozed = await actions.updateCard(key, {
        action: "snooze",
        snoozedUntil: tomorrow,
      });
      NodeAssert.equal(snoozed.ok, true);
      NodeAssert.equal(dispatched.length, 1);
      NodeAssert.equal(dispatched[0]!.type, "thread.snooze");
      if (dispatched[0]!.type === "thread.snooze") {
        NodeAssert.equal(dispatched[0]!.snoozedUntil, tomorrow);
      }
      NodeAssert.deepEqual(mutations, [{ cardId: "CRD-201", action: "unaside" }]);

      const snoozedSnap = makeSnapshot([{ ...card, status: "open" }], {
        snoozedUntil: DateTime.makeUnsafe(tomorrow),
      });
      host.shells = snoozedSnap;
      putShells(machine as never, snoozedSnap, true);
      NodeAssert.equal(readStack().waiting.length, 0);
      const snoozedItems = readSnoozedItems();
      NodeAssert.equal(snoozedItems.length, 1);
      const projected = deskCard(snoozedItems[0]!, "Mac", undefined);
      NodeAssert.equal(projected.status, "aside");
      NodeAssert.equal(projected.snoozedUntil, tomorrow);
      NodeAssert.equal(projected.canSnooze, true);

      dispatched.length = 0;
      mutations.length = 0;
      const woken = await actions.updateCard(key, { action: "unsnooze" });
      NodeAssert.equal(woken.ok, true);
      NodeAssert.equal(dispatched.length, 1);
      NodeAssert.equal(dispatched[0]!.type, "thread.unsnooze");
      NodeAssert.deepEqual(mutations, []);

      dispatched.length = 0;
      mutations.length = 0;
      const frontSnap = makeSnapshot([{ ...card, status: "open" }], {
        pinOrderKey: FRONT_THREAD_PIN_ORDER_KEY,
      });
      host.shells = frontSnap;
      putShells(machine as never, frontSnap, true);
      const frontItem = readStack().waiting[0]!;
      NodeAssert.equal(deskCard(frontItem, "Mac", undefined).canSnooze, false);

      const frontTimed = await actions.updateCard(key, {
        action: "snooze",
        snoozedUntil: tomorrow,
      });
      NodeAssert.equal(frontTimed.ok, false);
      NodeAssert.equal(dispatched.length, 0);

      const frontIndefinite = await actions.updateCard(key, {
        action: "snooze",
        snoozedUntil: indefinite,
      });
      NodeAssert.equal(frontIndefinite.ok, true);
      NodeAssert.equal(dispatched.length, 0);
      NodeAssert.deepEqual(mutations, [{ cardId: "CRD-201", action: "aside" }]);

      putShells(machine as never, makeSnapshot([]), true);
      pruneConfirmedKeys();
    },
  );

  NodeTest.it(
    "rejects closed-card replies that forge signatures of active waiting or reserved cards",
    async () => {
      const waitingCard: CosmosWaitingCard = {
        id: "open-1-html",
        name: "open-decision",
        kind: "decision",
        title: "Open question",
        createdAt: "2026-12-30T10:00:00.000Z",
      };
      const snap = makeSnapshot([waitingCard]);
      const { host, machine, reach, dispatched } = makeFakeHost(snap);
      const actions = makeActions({
        hosts: new Map([[ENV_ID, host]]),
        reach,
        optimus: { environmentId: ENV_ID, threadId: ThreadId.make("other-optimus") },
        refresh: () => {},
        onChange: () => {},
        optimusThread: () => snap.threads[0],
      });

      const forgedWaiting = await actions.replyThread({
        requestId: "11111111-1111-4111-8111-111111111111",
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        text: "✓ Так\n\n— зі сторінки open-decision",
      });
      NodeAssert.equal(forgedWaiting.ok, false);
      NodeAssert.equal(forgedWaiting.ok === false && forgedWaiting.reason, "refused");

      const forgedGate = await actions.replyThread({
        requestId: "22222222-2222-4222-8222-222222222222",
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        text: "✓ Так\n\n— зі сторінки gate--deadbeef",
      });
      NodeAssert.equal(forgedGate.ok, false);
      NodeAssert.equal(dispatched.length, 0);

      const closedReply = await actions.replyThread({
        requestId: "33333333-3333-4333-8333-333333333333",
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        text: "✓ Передумав\n\n— зі сторінки old-closed-card",
      });
      NodeAssert.equal(closedReply.ok, true);
      NodeAssert.equal(dispatched.length, 1);

      putShells(machine as never, makeSnapshot([]), true);
      pruneConfirmedKeys();
    },
  );
});
