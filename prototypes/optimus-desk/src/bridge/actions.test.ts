// oxlint-disable t3code/no-manual-effect-runtime-in-tests, effecttsgo/any-unknown-in-error-context -- standalone node:test suite outside the workspace vitest runner
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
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
import { makeActions } from "./actions.ts";
import { deskCard, listMachines, pruneConfirmedKeys, putShells, readStack } from "./cards.ts";
import type { Host, Reach } from "./host.ts";

const ENV_ID = EnvironmentId.make("env-mac");
const THREAD_ID = ThreadId.make("mcp:test-thread");
const AT = DateTime.makeUnsafe("2026-12-29T15:43:13.000Z");

function makeSnapshot(waitingCards: readonly CosmosWaitingCard[]): OrchestrationV2ShellSnapshot {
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
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: AT,
        deletedAt: null,
        waitingCards,
      },
    ],
  };
}

function makeFakeHost(snapshot: OrchestrationV2ShellSnapshot) {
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
        return Effect.succeed(true);
      },
      [WS_METHODS.setCardTierOverride]: (input: unknown) => {
        mutations.push(input);
        return Effect.succeed(true);
      },
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) => {
        dispatched.push(command);
        return Effect.succeed({ sequence: dispatched.length });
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
  const host: Host = { machine: machine as never, shells: snapshot, problem: null };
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
      await run(_h, command);
      return { ok: true };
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
