import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import { LinkApproval } from "../mcp/LinkApproval.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadImport from "../orchestration-v2/ThreadImportService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as LinkApprovals from "./LinkApprovals.ts";
import { approvalKeyLine, NO, YES } from "./linkedCallCard.ts";
import { saveApprovalThread } from "./linkApprovalSettings.ts";
import * as QuestionCards from "./QuestionCards.ts";

const cardsThread = ThreadId.make("thread:cards");
const boxId = EnvironmentId.make("environment:box");
const instanceId = ProviderInstanceId.make("codex");
const model = "gpt-5";
const EPOCH = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const setup = Effect.gen(function* () {
  /** What the machines that call hear afterwards. */
  const heard = yield* Queue.unbounded<string>();
  const noBrowser = new PreviewBrowser.PreviewBrowserUnsupportedError({
    platform: "test",
    arch: "test",
  });
  const layerPageHost = Layer.mergeAll(
    ThreadViewers.layer,
    McpProviderSessions.layer,
    Layer.succeed(PreviewBrowser.PreviewBrowser, {
      installed: Effect.succeedNone,
      executable: Effect.fail(noBrowser),
    }),
  );
  // No other machine runs here: what goes over a link ends in `heard`.
  const layerPeers = Layer.merge(
    Layer.effect(
      PeerForwarding.PeerForwarding,
      Effect.map(PeerForwarding.PeerForwarding, (real) =>
        PeerForwarding.PeerForwarding.of({
          ...real,
          call: (_scope, _tool, environmentId, params) =>
            Queue.offer(
              heard,
              `${environmentId}: ${(params as { readonly message: string }).message}`,
            ).pipe(Effect.as({} as never)),
        }),
      ),
    ).pipe(Layer.provide(PeerForwarding.layer)),
    Layer.effect(
      PeerLinks.PeerLinks,
      Effect.map(PeerLinks.PeerLinks, (real) =>
        PeerLinks.PeerLinks.of({
          ...real,
          get: (environmentId) =>
            Effect.succeedSome({
              environmentId,
              label: environmentId === boxId ? "box" : "third",
              urls: [],
              access: "full-access",
              linkedAt: EPOCH,
              expiresAt: EPOCH,
              lastReachedAt: null,
              lastError: null,
            }),
        }),
      ),
    ),
  );
  const layer = LinkApprovals.layer.pipe(
    Layer.provide(
      Layer.succeed(LinkApprovals.CallWait, { call: Duration.zero, move: Duration.zero }),
    ),
    Layer.provide(QuestionCards.layer),
    Layer.provide(HtmlRender.layer.pipe(Layer.provide(layerPageHost))),
    Layer.provide(layerPeers),
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        name: "link-approvals",
        adapterRegistry: ProviderAdapterRegistry.layerSingle(
          McpToolkitSupport.makeScriptedProviderAdapter({
            instanceId,
            driver: ProviderDriverKind.make("codex"),
            model,
            cwd: process.cwd(),
            capabilities: CodexProviderCapabilities,
            turns: [],
          }),
        ),
      }),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
  return { heard, layer };
});

const cardsHere = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  yield* threads.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:cards"),
    threadId: cardsThread,
    projectId: ProjectId.make("project:cards"),
    title: "Optimus",
    modelSelection: { instanceId, model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* saveApprovalThread(cardsThread);
});

const waiting = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  return (yield* threads.getThreadShell(cardsThread))?.waitingCards ?? [];
});

/** The newest card that waits, with the key that only its page holds. */
const card = Effect.gen(function* () {
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const { id, name } = (yield* waiting).at(-1)!;
  const html = yield* fileSystem.readFileString(
    resolveAttachmentPathById({ attachmentsDir, attachmentId: id })!,
  );
  const { key } = JSON.parse(/const CFG = (.*);\n/.exec(html)![1]!) as { readonly key: string };
  return { id, name, key };
});

const scope = (sender = boxId): McpInvocationScope => ({
  environmentId: EnvironmentId.make("env-local"),
  requestNamespace: "client:box",
  thread: undefined,
  client: {
    sessionId: "box",
    label: "T3 Code · whatever it says now",
    pairedLabel: "T3 Code · box",
    access: "full-access",
    linked: true,
    senderThread: { environmentId: sender, threadId: ThreadId.make("coop"), title: "coop" },
  },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});
const launch = (changed: Record<string, unknown> = {}, from = scope()) =>
  Effect.gen(function* () {
    const approval = yield* LinkApproval;
    return yield* approval
      .require(from, "t3_thread_launch", { title: "Fix", message: "Do it", ...changed })
      .pipe(
        Effect.as("passed"),
        Effect.catch((error) => Effect.succeed(error.message)),
      );
  });
const answer = (to: { readonly name?: string | undefined; readonly key: string }, option: string) =>
  Effect.flatMap(LinkApproval, (approval) =>
    approval.answer(cardsThread, `✓ ${option}\n\n${to.key}\n\n— зі сторінки ${to.name}`),
  );
const WAITS = "WAITS FOR THE USER";

it.effect("a yes from the card's own page lets one equal call pass, once", () =>
  Effect.gen(function* () {
    const { heard, layer } = yield* setup;
    yield* Effect.gen(function* () {
      const { isOn } = yield* LinkApproval;
      assert.isFalse(yield* isOn);
      yield* cardsHere;
      assert.isTrue(yield* isOn);

      assert.include(yield* launch(), WAITS);
      const first = yield* card;
      // An agent can learn the card's name, but not the key.
      yield* answer({ ...first, key: approvalKeyLine("0".repeat(32)) }, YES);
      assert.include(yield* launch(), WAITS);
      assert.lengthOf(yield* waiting, 1);

      yield* answer(first, YES);
      assert.include(yield* Queue.take(heard), "environment:box: The user said YES");
      assert.lengthOf(yield* waiting, 0);
      // Another task is another question, and leaves the yes alone.
      assert.include(yield* launch({ message: "Do it, and more" }), WAITS);
      assert.equal(yield* launch({ clientRequestId: "again", title: "Renamed since" }), "passed");
      assert.include(yield* launch(), WAITS);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a no, a closed card and a wait without an answer each end the call", () =>
  Effect.gen(function* () {
    const { heard, layer } = yield* setup;
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      yield* cardsHere;
      yield* launch();
      yield* answer(yield* card, NO);
      assert.include(yield* Queue.take(heard), "said NO");
      assert.include(yield* launch(), "said NO");

      yield* launch({ message: "closed" });
      yield* threads.dispatch({
        type: "thread.visit",
        commandId: CommandId.make("close"),
        threadId: cardsThread,
        visitedAt: "2026-01-01T00:00:00.000Z",
        closeCards: [(yield* card).id],
      });
      assert.include(yield* launch({ message: "closed" }), WAITS);
      assert.include(yield* Queue.take(heard), "closed the card");
      yield* answer(yield* card, NO);
      assert.include(yield* Queue.take(heard), "said NO");

      yield* launch({ message: "late" });
      const late = yield* card;
      yield* TestClock.adjust("12 hours");
      yield* answer(late, YES);
      assert.include(yield* Queue.take(heard), "did not answer in 12 hours");
      assert.lengthOf(yield* waiting, 0);
      assert.include(yield* launch({ message: "late" }), WAITS);

      // The answer goes to no machine that the caller only names.
      yield* launch({ message: "third" }, scope(EnvironmentId.make("environment:third")));
      yield* answer(yield* card, NO);
      yield* answer(yield* card, NO);
      assert.include(yield* Queue.take(heard), "environment:box: The user said NO");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a move that landed is confirmed without a card, but not with another model", () =>
  Effect.gen(function* () {
    const { layer } = yield* setup;
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const { require } = yield* LinkApproval;
      yield* cardsHere;
      const source = {
        environmentId: boxId,
        threadId: ThreadId.make("thread:moved"),
        handoffId: "move-1",
      };
      const repeat = (changed: string) =>
        require(scope(), "t3_thread_import", {
          source,
          title: "Moved",
          modelSelection: { instanceId, model: changed },
        }).pipe(
          Effect.as("passed"),
          Effect.catch((error) => Effect.succeed(error.message)),
        );
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:moved"),
        threadId: yield* ThreadImport.importedThreadId(yield* Digest.Digest, source),
        projectId: ProjectId.make("project:cards"),
        title: "Moved",
        modelSelection: { instanceId, model },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        linkOrigin: { sessionId: "box", label: "T3 Code · box", access: "full-access" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.equal(yield* repeat(model), "passed");
      assert.lengthOf(yield* waiting, 0);
      assert.include(yield* repeat("another-model"), WAITS);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("holds calls while the setting cannot be read", () =>
  Effect.gen(function* () {
    const { layer } = yield* setup;
    yield* Effect.gen(function* () {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      yield* secrets.set("link-approval", new TextEncoder().encode("{"));
      assert.isTrue(yield* (yield* LinkApproval).isOn);
      assert.include(yield* launch(), "cannot be asked now");
    }).pipe(Effect.provide(layer));
  }),
);
