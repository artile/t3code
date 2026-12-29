import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  assetUrl: "",
  threadState: null as unknown as Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState>>,
  threadShells: null as unknown as Atom.Writable<ReadonlyArray<EnvironmentThreadShell>>,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- supplies an in-memory data URL for the sandboxed HtmlRenderFrame iframe
vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success" as const,
    url: state.assetUrl,
    expiresAt: Number.MAX_SAFE_INTEGER,
  }),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- feeds real createEnvironmentThreadDetailAtoms from a test-controlled atom
vi.mock(import("../../state/threads"), async (importOriginal) => {
  const actual = await importOriginal();
  const { createEnvironmentThreadDetailAtoms, EMPTY_ENVIRONMENT_THREAD_STATE } =
    await import("@t3tools/client-runtime/state/threads");
  const { AsyncResult: AsyncResultMod, Atom: AtomMod } = await import("effect/reactivity");
  const OptionMod = await import("effect/Option");
  const { makeThreadProjectionFixture } = await import("../../test-fixtures");
  state.threadState = AtomMod.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
    AsyncResultMod.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: OptionMod.some(makeThreadProjectionFixture()),
    }),
  ).pipe(AtomMod.keepAlive);
  state.threadShells = AtomMod.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(
    AtomMod.keepAlive,
  );
  return {
    ...actual,
    environmentThreadDetails: createEnvironmentThreadDetailAtoms(() => state.threadState),
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      threadShellsAtom: state.threadShells,
    },
  };
});

import "~/index.css";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";

import { render } from "../../../test/render";
import {
  cardKey,
  failedAnswersAtom,
  recentClosedRecordsAtom,
  recordClosedCard,
  reopenClosedCard,
  reopenedCardRecordsAtom,
  seenStackKeysAtom,
  shownStackCardIdAtom,
  type StackItem,
} from "../../cosmos/cardStack";
import {
  dispatchedDecisionKeysAtom,
  doneCardKeysAtom,
  markCardDone,
} from "../../cosmos/cosmosDecisions";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { HtmlRenderTimelineRow } from "./TimelineAssistantRows";
import {
  TimelineRowCtx,
  type TimelineRow,
  type TimelineRowSharedState,
} from "./timelineRowContext";

const ENV_ID = EnvironmentId.make("local");
const THREAD_ID = ThreadId.make("thread-collapse-done");
const THREAD_REF = scopeThreadRef(ENV_ID, THREAD_ID);
const CARD_ID = "done-card-html";
const CARD_KEY = cardKey(ENV_ID, THREAD_ID, CARD_ID);

interface CardProbeState {
  readonly answered: boolean;
  readonly collapsed: boolean;
  readonly stamp: string | null;
  readonly animated: boolean;
  readonly bodyDisplay: string | null;
  readonly answerPreview?: string | null;
  readonly answerEntries?: readonly string[];
}

function makeCardHtml() {
  return injectHtmlRenderBootstrap(
    `<!doctype html><html><body style="margin:0"><div id="oui-shell" style="padding:16px"><div id="root"><div class="openui-card"><div class="openui-header"><div class="openui-header-top"><div class="openui-header-top-left">Картка задачі</div></div></div><div id="body-content" style="height:220px">Детальний вміст картки</div></div></div></div><script>
      const report = () => {
        const stamp = document.querySelector("[data-t3-answered-stamp]");
        const body = document.getElementById("body-content");
        const preview = document.querySelector("[data-t3-answer-preview-text]");
        const entries = Array.from(document.querySelectorAll("[data-t3-answer-text]")).map((el) => el.textContent ?? "");
        parent.postMessage({
          kind: "timeline-card-probe",
          state: {
            answered: document.documentElement.dataset.t3CardAnswered === "true",
            collapsed: document.documentElement.dataset.t3CardCollapsed === "true",
            stamp: stamp ? stamp.textContent : null,
            animated: stamp ? stamp.getAttribute("data-t3-stamp-animate") === "true" : false,
            bodyDisplay: body ? getComputedStyle(body).display : null,
            answerPreview: preview ? preview.textContent : null,
            answerEntries: entries,
          },
        }, "*");
      };
      new MutationObserver(report).observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-t3-card-answered", "data-t3-card-collapsed", "aria-expanded"],
      });
      window.addEventListener("load", report);
    </script></body></html><!--`,
  );
}

function setThreadClosedCards(closedCards?: ReadonlyArray<string>) {
  const base = makeThreadProjectionFixture();
  const projection = {
    ...base,
    thread: {
      ...base.thread,
      id: THREAD_ID,
      ...(closedCards === undefined ? {} : { closedCards }),
    },
  };
  appAtomRegistry.set(
    state.threadState,
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(projection),
    }),
  );
}

function makeThreadShell(waiting = false): EnvironmentThreadShell {
  return {
    id: THREAD_ID,
    environmentId: ENV_ID,
    projectId: "proj-1",
    title: "Optimus",
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:01:00.000Z",
    archivedAt: null,
    deletedAt: null,
    lineage: {},
    latestRun: null,
    runtime: null,
    settledOverride: null,
    snoozedUntil: null,
    source: {
      waitingCards: waiting
        ? [
            {
              id: CARD_ID,
              name: "why-closed-card",
              kind: "decision",
              title: "Картка задачі",
              createdAt: "2026-12-29T00:01:00.000Z",
            },
          ]
        : [],
    },
  } as unknown as EnvironmentThreadShell;
}

function makeStackItem(waiting = false): StackItem {
  return {
    key: CARD_KEY,
    cardId: CARD_ID,
    environmentId: ENV_ID,
    threadId: THREAD_ID,
    label: "Optimus",
    summary: "Картка задачі",
    name: "why-closed-card",
    createdAt: "2026-12-29T00:01:00.000Z",
    thread: makeThreadShell(waiting),
    kind: "decision",
  };
}

function makeRow(
  cardAnswer?: Extract<TimelineRow, { kind: "html-render" }>["cardAnswer"],
): Extract<TimelineRow, { kind: "html-render" }> {
  return {
    id: `html-render:${CARD_ID}`,
    kind: "html-render",
    createdAt: "2026-12-29T00:01:00.000Z",
    runId: RunId.make("run-1"),
    htmlRender: {
      attachmentId: CARD_ID,
      title: "Картка задачі",
      height: 360,
      card: { name: "why-closed-card", asks: "decision" },
    },
    ...(cardAnswer === undefined ? {} : { cardAnswer }),
  };
}

function makeContext(): TimelineRowSharedState {
  return {
    threadRef: THREAD_REF,
    activeThreadEnvironmentId: ENV_ID,
    routeThreadKey: `${ENV_ID}:${THREAD_ID}`,
    renderHtmlRender: undefined,
    onAppFullscreenChange: () => {},
    onCiteAssistantText: undefined,
    onAskAssistantTextInSideChat: undefined,
    citationRequest: null,
    listRef: { current: null },
  } as unknown as TimelineRowSharedState;
}

function resetState() {
  localStorage.clear();
  appAtomRegistry.set(seenStackKeysAtom, new Set());
  appAtomRegistry.set(shownStackCardIdAtom, null);
  appAtomRegistry.set(dispatchedDecisionKeysAtom, new Set());
  appAtomRegistry.set(doneCardKeysAtom, new Set());
  appAtomRegistry.set(recentClosedRecordsAtom, []);
  appAtomRegistry.set(reopenedCardRecordsAtom, []);
  appAtomRegistry.set(failedAnswersAtom, new Map());
  appAtomRegistry.set(state.threadShells, []);
  setThreadClosedCards(undefined);
}

function renderCardRow(cardAnswer?: Extract<TimelineRow, { kind: "html-render" }>["cardAnswer"]) {
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <TimelineRowCtx value={makeContext()}>
        <div style={{ width: 640 }}>
          <HtmlRenderTimelineRow row={makeRow(cardAnswer)} />
        </div>
      </TimelineRowCtx>
    </RegistryContext.Provider>,
  );
}

function collectProbes() {
  const states: CardProbeState[] = [];
  const listener = new AbortController();
  window.addEventListener(
    "message",
    ({ data }) => {
      if (data?.kind === "timeline-card-probe") states.push(data.state);
    },
    { signal: listener.signal },
  );
  return {
    states,
    [Symbol.dispose]: () => listener.abort(),
  };
}

function createDataPage() {
  state.assetUrl = `data:text/html;charset=utf-8,${encodeURIComponent(makeCardHtml())}`;
  return {
    [Symbol.dispose]: () => {
      state.assetUrl = "";
    },
  };
}

describe("HtmlRenderTimelineRow closed-card collapse", () => {
  it("collapses a card dismissed via Виконано / Cmd+W and expands it on click and on reopen", async () => {
    resetState();
    using _page = createDataPage();
    using probe = collectProbes();
    const item = makeStackItem(true);
    appAtomRegistry.set(state.threadShells, [item.thread]);

    await using screen = await renderCardRow();
    await vi.waitFor(() =>
      expect(probe.states.at(-1)).toMatchObject({
        answered: false,
        collapsed: false,
        stamp: null,
        animated: false,
        bodyDisplay: "block",
      }),
    );

    recordClosedCard(item, { reason: "dismissed" });
    markCardDone(item.key);

    await vi.waitFor(() =>
      expect(probe.states.at(-1)).toMatchObject({
        answered: true,
        collapsed: true,
        stamp: "Файно",
        animated: true,
        bodyDisplay: "none",
      }),
    );

    const frame = page.frameLocator(screen.getByTitle("Картка задачі"));
    await frame.getByRole("button", { name: "Розгорнути картку" }).click();
    await vi.waitFor(() =>
      expect(probe.states.at(-1)).toMatchObject({
        answered: true,
        collapsed: false,
        stamp: "Файно",
        animated: true,
        bodyDisplay: "block",
      }),
    );

    await frame.getByRole("button", { name: "Згорнути картку" }).click();
    await vi.waitFor(() => expect(probe.states.at(-1)?.collapsed).toBe(true));

    reopenClosedCard(item);
    await vi.waitFor(() =>
      expect(probe.states.at(-1)).toMatchObject({
        answered: false,
        collapsed: false,
        stamp: null,
        animated: false,
        bodyDisplay: "block",
      }),
    );
  });

  it("merges a reader answer into the collapsed ✓ ФАЙНО row and shows full answer text when expanded", async () => {
    resetState();
    using _page = createDataPage();
    using probe = collectProbes();
    setThreadClosedCards([CARD_ID]);

    await using screen = await renderCardRow({
      preview: "✓ Залишити один контур",
      entries: [{ text: "✓ Залишити один контур\nБез подвійної рамки" }],
    });

    await vi.waitFor(() =>
      expect(probe.states.at(-1)).toMatchObject({
        answered: true,
        collapsed: true,
        stamp: "Файно",
        bodyDisplay: "none",
        answerPreview: "✓ Залишити один контур",
        answerEntries: ["✓ Залишити один контур\nБез подвійної рамки"],
      }),
    );

    const frame = page.frameLocator(screen.getByTitle("Картка задачі"));
    await frame.getByRole("button", { name: "Розгорнути картку" }).click();
    await vi.waitFor(() =>
      expect(probe.states.at(-1)).toMatchObject({
        answered: true,
        collapsed: false,
        bodyDisplay: "block",
        answerEntries: ["✓ Залишити один контур\nБез подвійної рамки"],
      }),
    );
  });

  it("collapses from server closedCards (e.g. phone sync and after reload) and respects reopen, failedAnswer, and inFront", async () => {
    resetState();
    using _page = createDataPage();
    using probe = collectProbes();

    {
      await using _screen = await renderCardRow();
      await vi.waitFor(() => expect(probe.states.at(-1)?.answered).toBe(false));

      // Server updates thread.closedCards (e.g. closed from Optimus Desk PWA on phone).
      setThreadClosedCards([CARD_ID]);
      await vi.waitFor(() =>
        expect(probe.states.at(-1)).toMatchObject({
          answered: true,
          collapsed: true,
          stamp: "Файно",
          animated: true,
          bodyDisplay: "none",
        }),
      );
    }

    // Simulated reload: empty local atoms, only server thread.closedCards remains.
    probe.states.length = 0;
    appAtomRegistry.set(recentClosedRecordsAtom, []);
    appAtomRegistry.set(doneCardKeysAtom, new Set());
    {
      await using screen = await renderCardRow();
      await vi.waitFor(() =>
        expect(probe.states.at(-1)).toMatchObject({
          answered: true,
          collapsed: true,
          stamp: "Файно",
          animated: false,
          bodyDisplay: "none",
        }),
      );

      // Click expands on demand after reload too.
      const frame = page.frameLocator(screen.getByTitle("Картка задачі"));
      await frame.getByRole("button", { name: "Розгорнути картку" }).click();
      await vi.waitFor(() => expect(probe.states.at(-1)?.collapsed).toBe(false));

      // Reopen expands and removes the stamp even before server clears closedCards.
      reopenClosedCard(makeStackItem());
      await vi.waitFor(() =>
        expect(probe.states.at(-1)).toMatchObject({
          answered: false,
          collapsed: false,
          stamp: null,
          animated: false,
          bodyDisplay: "block",
        }),
      );

      // Clearing reopen while failedAnswersAtom holds the key keeps the card expanded.
      appAtomRegistry.set(reopenedCardRecordsAtom, []);
      appAtomRegistry.set(
        failedAnswersAtom,
        new Map([
          [
            CARD_KEY,
            {
              key: CARD_KEY,
              environmentId: ENV_ID,
              threadId: THREAD_ID,
              label: "Optimus",
              imagesKey: CARD_ID,
              imageCount: 0,
              text: "✓ Так",
              turn: {
                runtimeMode: "full-access",
                interactionMode: "default",
              },
              commandId: CommandId.make("cmd-1"),
              messageId: MessageId.make("msg-fail"),
              answeredAt: 0,
              pageDrafts: {},
              failed: "refused",
            },
          ],
        ]),
      );
      await vi.waitFor(() => expect(probe.states.at(-1)?.answered).toBe(false));

      // Clearing failedAnswer lets server closedCards collapse it again.
      appAtomRegistry.set(failedAnswersAtom, new Map());
      await vi.waitFor(() => expect(probe.states.at(-1)?.collapsed).toBe(true));

      // Remote reopen on another device (server drops closedCards and re-lists in waitingCards)
      // expands even when local recentClosedRecordsAtom still holds a stale dismissed record.
      recordClosedCard(makeStackItem(), { reason: "dismissed" });
      setThreadClosedCards([]);
      appAtomRegistry.set(state.threadShells, [makeThreadShell(true)]);
      await vi.waitFor(() => expect(probe.states.at(-1)?.answered).toBe(false));

      // Highlight inFront suspends the timeline frame; clearing inFront after done mounts collapsed.
      appAtomRegistry.set(shownStackCardIdAtom, CARD_ID);
      await vi.waitFor(() => expect(screen.container.querySelector("iframe")).toBeNull());
      markCardDone(CARD_KEY);
      appAtomRegistry.set(shownStackCardIdAtom, null);
      await vi.waitFor(() =>
        expect(probe.states.at(-1)).toMatchObject({
          answered: true,
          collapsed: true,
          stamp: "Файно",
          animated: false,
          bodyDisplay: "none",
        }),
      );
    }
  });
});
