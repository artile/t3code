import "~/index.css";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import { HTML_RENDER_THREAD_MESSAGE_EVENT } from "~/components/files/BrowserDocumentFrame";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { cardImagesAtom } from "~/cosmos/cardImages";
import {
  cardKey,
  closeCardStack,
  closedOverflowCountAtom,
  collapsedStackGroupsAtom,
  markStackKeySeen,
  openCardStack,
  openOptimus,
  optimusTextAtom,
  recentClosedRecordsAtom,
  reopenedCardRecordsAtom,
  seenStackKeysAtom,
  sessionClosedPlainAtom,
} from "~/cosmos/cardStack";
import {
  ackedNoteIdsAtom,
  dismissedDecisionKeysAtom,
  dispatchedDecisionKeysAtom,
  doneCardKeysAtom,
} from "~/cosmos/cosmosDecisions";
import {
  answerRpc,
  CODEX_PROVIDER,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  rejectPendingCommand,
  replaceFakeThreads,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- swaps only the browser test WebSocket driver
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- provides deterministic Mod+1..3 keybindings for browser tests
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1", when: "!modelPickerOpen" },
    { key: "mod+2", command: "thread.jump.2", when: "!modelPickerOpen" },
    { key: "mod+3", command: "thread.jump.3", when: "!modelPickerOpen" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});

class SimulatedRpcError extends Schema.TaggedError<SimulatedRpcError>()("SimulatedRpcError", {
  message: Schema.String,
}) {}

function resetCardState() {
  localStorage.clear();
  closeCardStack();
  appAtomRegistry.set(seenStackKeysAtom, new Set());
  appAtomRegistry.set(collapsedStackGroupsAtom, new Set());
  appAtomRegistry.set(ackedNoteIdsAtom, new Set());
  appAtomRegistry.set(dismissedDecisionKeysAtom, new Set());
  appAtomRegistry.set(dispatchedDecisionKeysAtom, new Set());
  appAtomRegistry.set(doneCardKeysAtom, new Set());
  appAtomRegistry.set(recentClosedRecordsAtom, []);
  appAtomRegistry.set(closedOverflowCountAtom, 0);
  appAtomRegistry.set(sessionClosedPlainAtom, []);
  appAtomRegistry.set(reopenedCardRecordsAtom, []);
  appAtomRegistry.set(cardImagesAtom, new Map());
  appAtomRegistry.set(optimusTextAtom, "");
}

describe("CardStackOverlay Cmd+1..9, card retention, closed tab, and decision revision", () => {
  it("keeps seen report and question cards on Cmd+1..3, dismisses only on Cmd+W, and can reopen dismissed cards from Закриті", async () => {
    resetCardState();
    const reportA: FakeThread = {
      ...threadWithHistory("thread-report-a", 1),
      title: "Report A",
      waitingCards: [
        {
          id: "report-a-html",
          cardId: "CRD-41",
          tier: "internal",
          ticketId: "COSM-907",
          status: "open",
          seenAt: 1,
          name: "report-a",
          kind: "result",
          title: "First report card",
          createdAt: "2026-12-29T00:01:00.000Z",
        },
      ],
    };
    const reportB: FakeThread = {
      ...threadWithHistory("thread-report-b", 1),
      title: "Report B",
      waitingCards: [
        {
          id: "report-b-html",
          name: "report-b",
          kind: "result",
          title: "Second report card",
          createdAt: "2026-12-29T00:02:00.000Z",
        },
      ],
    };
    const questionC: FakeThread = {
      ...threadWithHistory("thread-question-c", 1),
      title: "Question C",
      waitingCards: [
        {
          id: "question-c-html",
          name: "question-c",
          kind: "decision",
          title: "Question card",
          createdAt: "2026-12-29T00:03:00.000Z",
        },
      ],
    };

    const writes: unknown[] = [];
    const recordWrite = (input: unknown) => {
      writes.push(input);
      return Effect.succeed(true);
    };
    using _sync = answerRpc(WS_METHODS.syncCardState, recordWrite);
    using _tier = answerRpc(WS_METHODS.setCardTierOverride, recordWrite);
    using _env = installFakeEnvironment([reportA, reportB, questionC], {
      acceptCommands: true,
      applyCommand: (command, current) => {
        if (command.type !== "thread.visit") return undefined;
        return {
          threads: current.map((thread) => {
            if (thread.id !== command.threadId) return thread;
            const closed = new Set(command.closeCards ?? []);
            const reopened = new Set(command.reopenCards ?? []);
            let nextCards = (thread.waitingCards ?? []).filter((c) => !closed.has(c.id));
            if (reopened.has("report-a-html") && !nextCards.some((c) => c.id === "report-a-html")) {
              nextCards = [...nextCards, reportA.waitingCards![0]!];
            }
            return { ...thread, waitingCards: nextCards };
          }),
        };
      },
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using app = await openApp(`/${ENVIRONMENT_ID}/${reportA.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    // Order: Question card (⌘1), First report card (⌘2), Second report card (⌘3)
    await expect.element(nav.getByText("Question card")).toBeVisible();
    await expect.element(nav.getByText("First report card")).toBeVisible();
    await expect.element(nav.getByText("Second report card")).toBeVisible();

    // Jump to Report A (⌘2), mark it seen, then jump to Report B (⌘3)
    await userEvent.keyboard("{Meta>}2{/Meta}");
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /First report card/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );

    await userEvent.click(page.getByRole("button", { name: /Деталі картки · Внутр\. · CRD-41/ }));
    await expect.element(page.getByText("CRD-41")).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "COSM-907" }))
      .toHaveAttribute("href", "https://cosmos.warmdevs.com/task/COSM-907");
    await userEvent.keyboard("{Escape}");
    markStackKeySeen(cardKey(ENVIRONMENT_ID, reportA.id, "report-a-html"));

    await userEvent.keyboard("{Meta>}3{/Meta}");
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /Second report card/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );

    // Jumping away never drops Report A or reports it closed to the server
    await expect.element(nav.getByText("First report card")).toBeVisible();
    expect(
      dispatchedCommands().some(
        (cmd) => cmd.type === "thread.visit" && cmd.closeCards?.includes("report-a-html"),
      ),
    ).toBe(false);
    expect(app.router.history.location.pathname).toBe(`/${ENVIRONMENT_ID}/${reportA.id}`);

    // Jump back to Report A (⌘2) and explicitly dismiss it with Cmd+W
    await userEvent.keyboard("{Meta>}2{/Meta}");
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /First report card/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
    await userEvent.keyboard("{Meta>}w{/Meta}");

    await vi.waitFor(() =>
      expect(
        dispatchedCommands().some(
          (cmd) => cmd.type === "thread.visit" && cmd.closeCards?.includes("report-a-html"),
        ),
      ).toBe(true),
    );

    // Switch to "Закриті" tab, inspect Report A, and click "Повернути в чергу"
    const closedTab = nav.getByRole("tab", { name: /Закриті 1/ });
    await expect.element(closedTab).toBeVisible();
    await userEvent.click(closedTab);

    const dialog = page.getByRole("dialog", { name: "Optimus Desk" });
    await expect.element(nav.getByRole("button", { name: /First report card/ })).toBeVisible();
    await expect.element(dialog.getByRole("status").getByText("Закрито")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /Повернути в чергу/ }));

    // Report A is back in waiting, selected, and reopenCards was sent to server
    await vi.waitFor(() =>
      expect(
        dispatchedCommands().some(
          (cmd) => cmd.type === "thread.visit" && cmd.reopenCards?.includes("report-a-html"),
        ),
      ).toBe(true),
    );
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /First report card/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
    await expect.element(nav.getByRole("tab", { name: /Закриті 0/ })).toBeVisible();
    await vi.waitFor(() => expect(appAtomRegistry.get(reopenedCardRecordsAtom)).toEqual([]));
    await vi.waitFor(() =>
      expect(writes.slice(-2)).toEqual([
        { cardId: "CRD-41", action: "dismissed" },
        { cardId: "CRD-41", action: "reopened" },
      ]),
    );
  });

  it("lists answered cards in Закриті with recorded answer and sends a superseding PolicyGate-valid revision to the same thread", async () => {
    resetCardState();
    const approvalThread: FakeThread = {
      ...threadWithHistory("thread-approval", 1),
      title: "Linked approval",
      waitingCards: [
        {
          id: "approval-html",
          name: "link-approval--a1b2c3",
          kind: "decision",
          title: "Дозволити запуск на Mac?",
          createdAt: "2026-12-29T01:00:00.000Z",
        },
      ],
    };

    using _env = installFakeEnvironment([approvalThread], {
      acceptCommands: true,
      applyCommand: (command, current) => {
        if (command.type !== "message.dispatch") return undefined;
        return {
          threads: current.map((thread) =>
            thread.id === command.threadId ? { ...thread, waitingCards: [] } : thread,
          ),
        };
      },
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${approvalThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByText("Дозволити запуск на Mac?")).toBeVisible();

    // Simulate the OUI card frame sending Tao's initial answer
    const focusArea = document.querySelector("[data-oui-focus]")!;
    const fakeFrame = document.createElement("iframe");
    focusArea.append(fakeFrame);
    using _frame = { [Symbol.dispose]: () => fakeFrame.remove() };

    const firstReply = vi.fn();
    window.dispatchEvent(
      new CustomEvent(HTML_RENDER_THREAD_MESSAGE_EVENT, {
        cancelable: true,
        detail: {
          frame: fakeFrame,
          threadRef: { environmentId: ENVIRONMENT_ID, threadId: approvalThread.id },
          kind: "send",
          text: "✓ Так\nКоментар: запускай\n\n— зі сторінки link-approval--a1b2c3",
          reply: firstReply,
        },
      }),
    );
    expect(firstReply).toHaveBeenCalledOnce();

    // Open the Закриті tab: thread title, recorded answer, and previous decision banner appear
    const closedTab = nav.getByRole("tab", { name: /Закриті 1/ });
    await expect.element(closedTab).toBeVisible();
    await userEvent.click(closedTab);

    await expect.element(nav.getByText("Linked approval")).toBeVisible();
    await expect.element(nav.getByText(/✓ Так/)).toBeVisible();

    const banner = page.getByRole("region", { name: "Попереднє рішення" });
    await expect.element(banner).toBeVisible();
    await expect.element(banner.getByText(/Коментар: запускай/)).toBeVisible();

    // Submit a changed decision from the same closed card page
    const secondReply = vi.fn();
    window.dispatchEvent(
      new CustomEvent(HTML_RENDER_THREAD_MESSAGE_EVENT, {
        cancelable: true,
        detail: {
          frame: fakeFrame,
          threadRef: { environmentId: ENVIRONMENT_ID, threadId: approvalThread.id },
          kind: "send",
          text: "✓ Ні\nКоментар: передумав, зупини\n\n— зі сторінки link-approval--a1b2c3",
          reply: secondReply,
        },
      }),
    );
    expect(secondReply).toHaveBeenCalledOnce();

    // Verify a brand-new user message from web client goes to the same source thread with exact footer
    await vi.waitFor(() => {
      const starts = dispatchedCommands().filter((cmd) => cmd.type === "message.dispatch");
      expect(starts).toHaveLength(2);
    });
    const starts = dispatchedCommands().filter((cmd) => cmd.type === "message.dispatch");
    const revisedCmd = starts[1]!;
    expect(revisedCmd.threadId).toBe(approvalThread.id);
    expect(revisedCmd.creationSource).toBe("web");
    expect(revisedCmd.createdBy).toBe("user");
    const sentText = revisedCmd.text;
    expect(sentText).toContain("link-approval--a1b2c3");
    expect(sentText).toContain("Нове рішення:\n✓ Ні\nКоментар: передумав, зупини");
    expect(sentText).toContain("Попереднє рішення:\n✓ Так\nКоментар: запускай");
    expect(sentText).toContain("що вже виконано");
    expect(sentText.endsWith("\n\n— зі сторінки link-approval--a1b2c3")).toBe(true);
    expect(sentText.match(/^[ \t]*— зі сторінки \S+[ \t]*$/gm)).toEqual([
      "— зі сторінки link-approval--a1b2c3",
    ]);

    // Banner updates immediately to reflect the revised decision
    await expect.element(banner.getByText(/передумав, зупини/)).toBeVisible();
  });

  it("uses signForEarlier when revising an older closed card whose name now belongs to a newer waiting card", async () => {
    resetCardState();
    const threadWithNewer: FakeThread = {
      ...threadWithHistory("thread-reused-name", 1),
      title: "Reused name",
      waitingCards: [
        {
          id: "reply-1-new-html",
          name: "reply-1",
          kind: "decision",
          title: "Нове питання reply-1",
          createdAt: "2026-12-29T02:00:00.000Z",
        },
      ],
    };
    appAtomRegistry.set(recentClosedRecordsAtom, [
      {
        key: `${ENVIRONMENT_ID}:${threadWithNewer.id}:reply-1-old-html`,
        cardId: "reply-1-old-html",
        environmentId: ENVIRONMENT_ID,
        threadId: threadWithNewer.id,
        label: "Reused name",
        summary: "Старе питання reply-1",
        kind: "decision",
        name: "reply-1",
        createdAt: "2026-12-29T01:00:00.000Z",
        closedAt: "2026-12-29T01:05:00.000Z",
        reason: "answered",
        answerText: "✓ Старий варіант",
        signature: "— зі сторінки reply-1",
        serverVerified: true,
      },
    ]);

    using _env = installFakeEnvironment([threadWithNewer], { acceptCommands: true });
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${threadWithNewer.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await userEvent.click(nav.getByRole("tab", { name: /Закриті 1/ }));
    await expect.element(nav.getByText("Старе питання reply-1")).toBeVisible();

    const focusArea = document.querySelector("[data-oui-focus]")!;
    const fakeFrame = document.createElement("iframe");
    focusArea.append(fakeFrame);
    using _frame = { [Symbol.dispose]: () => fakeFrame.remove() };

    const reply = vi.fn();
    window.dispatchEvent(
      new CustomEvent(HTML_RENDER_THREAD_MESSAGE_EVENT, {
        cancelable: true,
        detail: {
          frame: fakeFrame,
          threadRef: { environmentId: ENVIRONMENT_ID, threadId: threadWithNewer.id },
          kind: "send",
          text: "✓ Новий варіант\n\n— зі сторінки reply-1",
          reply,
        },
      }),
    );
    expect(reply).toHaveBeenCalledOnce();

    await vi.waitFor(() => {
      const starts = dispatchedCommands().filter((cmd) => cmd.type === "message.dispatch");
      expect(starts).toHaveLength(1);
    });
    const revised = dispatchedCommands().find((cmd) => cmd.type === "message.dispatch")!;
    expect(revised.text).toContain(
      "— зі сторінки reply-1 (попередня версія: «Старе питання reply-1»)",
    );
    // Newer waiting card with the same name stays open in queue
    await expect.element(nav.getByRole("tab", { name: /Черга 1/ })).toBeVisible();

    // Put the newer reply-1 aside and revise the old closed card again -> still protected
    await userEvent.click(nav.getByRole("tab", { name: /Черга 1/ }));
    await userEvent.click(page.getByRole("button", { name: /Відкласти/ }));
    await userEvent.click(page.getByRole("menuitem", { name: /Безкінечно/ }));
    await expect.element(nav.getByRole("button", { name: /Відкладені 1/ })).toBeVisible();

    await userEvent.click(nav.getByRole("tab", { name: /Закриті 1/ }));
    const replyAside = vi.fn();
    window.dispatchEvent(
      new CustomEvent(HTML_RENDER_THREAD_MESSAGE_EVENT, {
        cancelable: true,
        detail: {
          frame: fakeFrame,
          threadRef: { environmentId: ENVIRONMENT_ID, threadId: threadWithNewer.id },
          kind: "send",
          text: "✓ Ще один варіант\n\n— зі сторінки reply-1",
          reply: replyAside,
        },
      }),
    );
    expect(replyAside).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      const starts = dispatchedCommands().filter((cmd) => cmd.type === "message.dispatch");
      expect(starts).toHaveLength(2);
    });
    const revisedWhileAside = dispatchedCommands().filter(
      (cmd) => cmd.type === "message.dispatch",
    )[1]!;
    expect(revisedWhileAside.text).toContain(
      "— зі сторінки reply-1 (попередня версія: «Старе питання reply-1»)",
    );
  });

  it("Cmd+2 from Optimus composer inside Highlight selects card #2 instead of jumping sidebar thread #2", async () => {
    resetCardState();
    const threadA: FakeThread = {
      ...threadWithHistory("thread-a", 1),
      title: "Thread A",
      waitingCards: [
        {
          id: "q1-html",
          kind: "decision",
          title: "Card One",
          createdAt: "2026-12-29T00:01:00.000Z",
        },
      ],
    };
    const threadB: FakeThread = {
      ...threadWithHistory("thread-b", 1),
      title: "Thread B",
      waitingCards: [
        {
          id: "q2-html",
          kind: "decision",
          title: "Card Two",
          createdAt: "2026-12-29T00:02:00.000Z",
        },
      ],
    };

    using _env = installFakeEnvironment([threadA, threadB]);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using app = await openApp(`/${ENVIRONMENT_ID}/${threadA.id}`);

    openOptimus();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByText("Card Two")).toBeVisible();

    const dialog = page.getByRole("dialog", { name: "Optimus Desk" }).element();
    const ta = document.createElement("textarea");
    dialog.append(ta);
    using _ta = { [Symbol.dispose]: () => ta.remove() };
    ta.focus();

    await userEvent.keyboard("{Meta>}2{/Meta}");

    expect(app.router.history.location.pathname).toBe(`/${ENVIRONMENT_ID}/${threadA.id}`);
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /Card Two/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );

    // Closing Highlight restores normal sidebar Cmd+2 thread jump
    closeCardStack();
    await userEvent.keyboard("{Meta>}2{/Meta}");
    await vi.waitFor(() =>
      expect(app.router.history.location.pathname).toBe(`/${ENVIRONMENT_ID}/${threadB.id}`),
    );
  });

  it("collapses and persists multi-card groups in Черга, shows Закриті as a flat newest-first list, aligns Cmd+1..9 and arrows with visible cards, and hides the queue scrollbar", async () => {
    resetCardState();
    const malThread: FakeThread = {
      ...threadWithHistory("thread-mal", 1),
      title: "coop MAL",
      waitingCards: [
        {
          id: "mal-1-html",
          kind: "urgent",
          title: "MAL urgent question",
          createdAt: "2026-12-29T00:01:00.000Z",
        },
        {
          id: "mal-2-html",
          kind: "urgent",
          title: "MAL second question",
          createdAt: "2026-12-29T00:02:00.000Z",
        },
      ],
    };
    const optimusThread: FakeThread = {
      ...threadWithHistory("thread-optimus", 1),
      title: "Optimus",
      waitingCards: [
        {
          id: "opt-1-html",
          kind: "decision",
          title: "Optimus first card",
          createdAt: "2026-12-29T00:03:00.000Z",
        },
        {
          id: "opt-2-html",
          kind: "alert",
          title: "Optimus second card",
          createdAt: "2026-12-29T00:04:00.000Z",
        },
      ],
    };
    appAtomRegistry.set(recentClosedRecordsAtom, [
      {
        key: `${ENVIRONMENT_ID}:${malThread.id}:mal-closed-1-html`,
        cardId: "mal-closed-1-html",
        environmentId: ENVIRONMENT_ID,
        threadId: malThread.id,
        label: "coop MAL",
        summary: "Closed MAL old",
        kind: "decision",
        createdAt: "2026-12-28T20:00:00.000Z",
        closedAt: "2026-12-28T20:05:00.000Z",
        reason: "answered",
        answerText: "✓ Так",
      },
      {
        key: `${ENVIRONMENT_ID}:${optimusThread.id}:opt-closed-1-html`,
        cardId: "opt-closed-1-html",
        environmentId: ENVIRONMENT_ID,
        threadId: optimusThread.id,
        label: "Optimus",
        summary: "Closed Optimus middle",
        kind: "decision",
        createdAt: "2026-12-28T20:30:00.000Z",
        closedAt: "2026-12-28T20:45:00.000Z",
        reason: "answered",
        answerText: "✓ Добре",
      },
      {
        key: `${ENVIRONMENT_ID}:${malThread.id}:mal-closed-2-html`,
        cardId: "mal-closed-2-html",
        environmentId: ENVIRONMENT_ID,
        threadId: malThread.id,
        label: "coop MAL",
        summary: "Closed MAL newest",
        kind: "result",
        createdAt: "2026-12-28T21:00:00.000Z",
        closedAt: "2026-12-28T21:05:00.000Z",
        reason: "dismissed",
      },
    ]);

    using _env = installFakeEnvironment([malThread, optimusThread]);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${malThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    const malToggle = nav.getByRole("button", { name: /coop MAL/ });
    const optimusToggle = nav.getByRole("button", { name: /^Optimus\s*2$/ });
    await expect.element(malToggle).toBeVisible();
    await expect.element(optimusToggle).toBeVisible();
    expect(malToggle.element().getAttribute("aria-expanded")).toBe("true");
    expect(getComputedStyle(nav.element()).scrollbarWidth).toBe("none");

    // Collapse coop MAL: cards hide, collapsed header surfaces unread dot + urgent pill, active card advances to Optimus
    await userEvent.click(malToggle);
    expect(malToggle.element().getAttribute("aria-expanded")).toBe("false");
    await expect.element(nav.getByText("MAL urgent question")).not.toBeInTheDocument();
    await expect.element(malToggle.getByText("Терміново")).toBeVisible();
    await expect.element(malToggle.getByLabelText("Є непрочитані")).toBeVisible();
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /Optimus first card/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );

    // Cmd+2 jumps to Optimus second card (visible #2), never into collapsed coop MAL
    await expect.element(nav.getByRole("button", { name: /Optimus first card.*⌘1/ })).toBeVisible();
    await expect
      .element(nav.getByRole("button", { name: /Optimus second card.*⌘2/ }))
      .toBeVisible();
    await userEvent.keyboard("{Meta>}2{/Meta}");
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /Optimus second card/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );

    // Footer next-card navigation wraps across visible Optimus cards and skips collapsed coop MAL
    const footer = page.getByRole("contentinfo");
    await expect.element(footer.getByText("2 / 2")).toBeVisible();
    await userEvent.click(footer.getByRole("button", { name: "→" }));
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /Optimus first card/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );

    // Closing and reopening Highlight keeps coop MAL collapsed (persisted in localStorage)
    expect(localStorage.getItem("t3:oui-collapsed-groups")).toContain(
      `waiting:0:${ENVIRONMENT_ID}:${malThread.id}`,
    );
    closeCardStack();
    openCardStack();
    await expect.element(malToggle).toBeVisible();
    expect(malToggle.element().getAttribute("aria-expanded")).toBe("false");
    await expect.element(nav.getByText("MAL urgent question")).not.toBeInTheDocument();

    // Direct jump to a card inside a collapsed group auto-expands that group
    openCardStack(cardKey(ENVIRONMENT_ID, malThread.id, "mal-2-html"));
    await vi.waitFor(() => expect(malToggle.element().getAttribute("aria-expanded")).toBe("true"));
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /MAL second question/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );

    // Collapse both groups -> clear hint + expand-all button
    await userEvent.click(malToggle);
    await userEvent.click(optimusToggle);
    await expect.element(page.getByText("Усі групи в черзі згорнуто")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Розгорнути всі" }));
    await expect.element(nav.getByText("MAL urgent question")).toBeVisible();
    expect(malToggle.element().getAttribute("aria-expanded")).toBe("true");
    expect(optimusToggle.element().getAttribute("aria-expanded")).toBe("true");

    // Закриті is always a flat ungrouped list sorted strictly newest-first across threads
    await userEvent.click(nav.getByRole("tab", { name: /Закриті 3/ }));
    expect(nav.element().querySelectorAll("[data-stack-group]")).toHaveLength(0);
    const closedRows = Array.from(nav.element().querySelectorAll("button[aria-current]"));
    expect(closedRows).toHaveLength(3);
    expect(closedRows[0]!.textContent).toContain("coop MAL");
    expect(closedRows[0]!.textContent).toContain("Closed MAL newest");
    expect(closedRows[1]!.textContent).toContain("Optimus");
    expect(closedRows[1]!.textContent).toContain("Closed Optimus middle");
    expect(closedRows[2]!.textContent).toContain("coop MAL");
    expect(closedRows[2]!.textContent).toContain("Closed MAL old");
    expect(closedRows[0]!.getAttribute("aria-current")).toBe("true");
    await userEvent.click(footer.getByRole("button", { name: "→" }));
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /Closed Optimus middle/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
  });

  it("middle-click closes the clicked card in Черга and Відкладені, preserves active card for inactive clicks, advances on active click, and ignores group headers and Закриті", async () => {
    resetCardState();
    const malThread: FakeThread = {
      ...threadWithHistory("thread-mal-mid", 1),
      title: "coop MAL",
      waitingCards: [
        {
          id: "mal-1-html",
          kind: "decision",
          title: "MAL card one",
          createdAt: "2026-12-29T00:01:00.000Z",
        },
        {
          id: "mal-2-html",
          kind: "decision",
          title: "MAL card two",
          createdAt: "2026-12-29T00:02:00.000Z",
        },
      ],
    };
    const fpThread: FakeThread = {
      ...threadWithHistory("thread-fp-mid", 1),
      title: "coop FP",
      waitingCards: [
        {
          id: "fp-1-html",
          kind: "alert",
          title: "FP inactive card",
          createdAt: "2026-12-29T00:03:00.000Z",
        },
      ],
    };
    const asideThread: FakeThread = {
      ...threadWithHistory("thread-aside-mid", 1),
      title: "Aside thread",
      waitingCards: [
        {
          id: "aside-1-html",
          kind: "result",
          title: "Aside card",
          createdAt: "2026-12-29T00:04:00.000Z",
        },
      ],
    };
    appAtomRegistry.set(
      ackedNoteIdsAtom,
      new Set([cardKey(ENVIRONMENT_ID, asideThread.id, "aside-1-html")]),
    );

    using _env = installFakeEnvironment([malThread, fpThread, asideThread], {
      acceptCommands: true,
      applyCommand: (command, current) => {
        if (command.type !== "thread.visit") return undefined;
        return {
          threads: current.map((thread) => {
            if (thread.id !== command.threadId) return thread;
            const closed = new Set(command.closeCards ?? []);
            return {
              ...thread,
              waitingCards: (thread.waitingCards ?? []).filter((c) => !closed.has(c.id)),
            };
          }),
        };
      },
    });
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${malThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    const mal1Row = nav.getByRole("button", { name: /MAL card one/ });
    const mal2Row = nav.getByRole("button", { name: /MAL card two/ });
    const fpRow = nav.getByRole("button", { name: /FP inactive card/ });
    const malHeader = nav.getByRole("button", { name: /coop MAL/ });
    await expect.element(mal1Row).toBeVisible();
    await expect.element(fpRow).toBeVisible();
    expect(mal1Row.element().getAttribute("aria-current")).toBe("true");

    const middleClick = (element: Element) => {
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1 });
      element.dispatchEvent(down);
      const aux = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
      element.dispatchEvent(aux);
      return { down, aux };
    };

    // 1. Middle-click on group header does NOT close any cards
    middleClick(malHeader.element());
    await expect.element(mal1Row).toBeVisible();
    await expect.element(mal2Row).toBeVisible();
    expect(
      dispatchedCommands().some(
        (cmd) => cmd.type === "thread.visit" && (cmd.closeCards?.length ?? 0) > 0,
      ),
    ).toBe(false);

    // 2. Middle-click on INACTIVE card closes only that card; active card stays shown
    const inactiveClick = middleClick(fpRow.element());
    expect(inactiveClick.down.defaultPrevented).toBe(true);
    expect(inactiveClick.aux.defaultPrevented).toBe(true);
    await expect.element(nav.getByText("FP inactive card")).not.toBeInTheDocument();
    expect(mal1Row.element().getAttribute("aria-current")).toBe("true");
    await vi.waitFor(() =>
      expect(
        dispatchedCommands().some(
          (cmd) => cmd.type === "thread.visit" && cmd.closeCards?.includes("fp-1-html"),
        ),
      ).toBe(true),
    );
    await expect.element(nav.getByRole("tab", { name: /Закриті 1/ })).toBeVisible();

    // 3. Middle-click on card in Відкладені closes it while active card stays shown
    await userEvent.click(nav.getByRole("button", { name: /Відкладені 1/ }));
    const asideRow = nav.getByRole("button", { name: /Aside card/ });
    await expect.element(asideRow).toBeVisible();
    const asideClick = middleClick(asideRow.element());
    expect(asideClick.down.defaultPrevented).toBe(true);
    await expect.element(nav.getByText("Aside card")).not.toBeInTheDocument();
    expect(mal1Row.element().getAttribute("aria-current")).toBe("true");
    await vi.waitFor(() =>
      expect(
        dispatchedCommands().some(
          (cmd) => cmd.type === "thread.visit" && cmd.closeCards?.includes("aside-1-html"),
        ),
      ).toBe(true),
    );

    // 4. Middle-click on ACTIVE card closes it and advances focus to next visible card
    const activeClick = middleClick(mal1Row.element());
    expect(activeClick.down.defaultPrevented).toBe(true);
    await expect.element(nav.getByText("MAL card one")).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /MAL card two/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
    await vi.waitFor(() =>
      expect(
        dispatchedCommands().some(
          (cmd) => cmd.type === "thread.visit" && cmd.closeCards?.includes("mal-1-html"),
        ),
      ).toBe(true),
    );

    // 5. Middle-click in Закриті tab is a safe no-op
    await userEvent.click(nav.getByRole("tab", { name: /Закриті 3/ }));
    const closedRow = nav.getByRole("button", { name: /MAL card one/ });
    await expect.element(closedRow).toBeVisible();
    const beforeCount = dispatchedCommands().length;
    middleClick(closedRow.element());
    await expect.element(closedRow).toBeVisible();
    expect(dispatchedCommands().length).toBe(beforeCount);
  });

  it("drops a front card answered on another device from Черга immediately and moves it into Закриті without staying stuck", async () => {
    resetCardState();
    const optimusThread: FakeThread = {
      ...threadWithHistory("thread-optimus-sync", 1),
      title: "Optimus",
      latestUserAuthoredMessageAt: "2026-12-29T09:00:00.000Z",
      waitingCards: [
        {
          id: "share-target-html",
          name: "share-target",
          kind: "decision",
          title: "Додати Web Share Target у PWA T3 Answer?",
          createdAt: "2026-12-29T10:00:00.000Z",
        },
      ],
    };
    const otherThread: FakeThread = {
      ...threadWithHistory("thread-other-sync", 1),
      title: "Other",
      waitingCards: [
        {
          id: "other-card-html",
          name: "other-card",
          kind: "result",
          title: "Друга картка в черзі",
          createdAt: "2026-12-29T10:01:00.000Z",
        },
      ],
    };

    using _env = installFakeEnvironment([optimusThread, otherThread], { acceptCommands: true });
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${optimusThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByRole("tab", { name: /Черга 2/ })).toBeVisible();
    await expect.element(nav.getByText("Додати Web Share Target у PWA T3 Answer?")).toBeVisible();

    // Another client (e.g. phone PWA) answers the front card while desktop has no local input
    replaceFakeThreads((current) =>
      current.map((thread) =>
        thread.id === optimusThread.id
          ? {
              ...thread,
              waitingCards: [],
              latestUserAuthoredMessageAt: "2026-12-29T10:02:00.000Z",
            }
          : thread,
      ),
    );

    // Card leaves Черга immediately, no stale "Картку вже закрито" warning, advances to card #2
    await expect.element(nav.getByRole("tab", { name: /Черга 1/ })).toBeVisible();
    await expect
      .element(nav.getByText("Додати Web Share Target у PWA T3 Answer?"))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Картку вже закрито")).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(
        nav
          .getByRole("button", { name: /Друга картка в черзі/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true"),
    );

    // And the answered card is now in Закриті as Вирішено without yanking the user off Черга
    const closedTab = nav.getByRole("tab", { name: /Закриті 1/ });
    await expect.element(closedTab).toBeVisible();
    expect(
      nav
        .getByRole("tab", { name: /Черга 1/ })
        .element()
        .getAttribute("aria-selected"),
    ).toBe("true");

    // Now the last card is also dismissed from another device -> Черга becomes 0 immediately
    replaceFakeThreads((current) =>
      current.map((thread) =>
        thread.id === otherThread.id ? { ...thread, waitingCards: [] } : thread,
      ),
    );
    await expect.element(nav.getByRole("tab", { name: /Черга 0/ })).toBeVisible();
    await expect.element(nav.getByRole("tab", { name: /Закриті 2/ })).toBeVisible();
    await expect.element(page.getByText("Картку вже закрито")).not.toBeInTheDocument();

    // Switching to Закриті shows both synced cards with their resolved/closed status
    await userEvent.click(nav.getByRole("tab", { name: /Закриті 2/ }));
    await expect.element(nav.getByText("Додати Web Share Target у PWA T3 Answer?")).toBeVisible();
    await expect.element(nav.getByText("Друга картка в черзі")).toBeVisible();
  });

  it("holds a remotely closed front card only while the reader has unsent local picks, then drops it once picks clear", async () => {
    resetCardState();
    const optimusThread: FakeThread = {
      ...threadWithHistory("thread-optimus-draft", 1),
      title: "Optimus",
      latestUserAuthoredMessageAt: "2026-12-29T09:00:00.000Z",
      waitingCards: [
        {
          id: "draft-card-html",
          name: "draft-card",
          kind: "decision",
          title: "Картка з локальним чернетковим вибором",
          createdAt: "2026-12-29T10:00:00.000Z",
        },
      ],
    };

    using _env = installFakeEnvironment([optimusThread], { acceptCommands: true });
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${optimusThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByText("Картка з локальним чернетковим вибором")).toBeVisible();

    // Simulate unsent local pick inside the card frame
    const wrapper = document.querySelector<HTMLElement>('[data-html-render-id="draft-card-html"]')!;
    const fakeFrame = document.createElement("iframe");
    wrapper.append(fakeFrame);
    using _frame = { [Symbol.dispose]: () => fakeFrame.remove() };

    const emitPicked = (picked: boolean) => {
      window.dispatchEvent(
        new CustomEvent("t3-fork:oui-nav", {
          detail: {
            frame: fakeFrame,
            method: "oui/nav-picked",
            params: { picked },
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: optimusThread.id },
          },
        }),
      );
    };
    emitPicked(true);

    // Server closes the card elsewhere while user has unsent local picks -> held with warning
    replaceFakeThreads((current) =>
      current.map((thread) =>
        thread.id === optimusThread.id
          ? {
              ...thread,
              waitingCards: [],
              latestUserAuthoredMessageAt: "2026-12-29T10:02:00.000Z",
            }
          : thread,
      ),
    );
    await expect.element(page.getByText("Картку вже закрито")).toBeVisible();

    // Clearing the local pick drops the held card immediately and surfaces it in Закриті
    emitPicked(false);
    await expect.element(page.getByText("Картку вже закрито")).not.toBeInTheDocument();
    await expect.element(nav.getByRole("tab", { name: /Черга 0/ })).toBeVisible();
    await expect.element(nav.getByRole("tab", { name: /Закриті 1/ })).toBeVisible();
  });

  it("renders unified DeskChatView with Optimus history, WorkTray, and live slash-command & skill autocomplete on Enter", async () => {
    resetCardState();
    const optimusThread: FakeThread = {
      ...threadWithHistory("thread-optimus-chat", 1),
      title: "Optimus",
    };
    const workerThread: FakeThread = {
      ...threadWithHistory("thread-worker-running", 1),
      title: "Worker lane",
      status: "running",
    };

    const providerWithCatalog = {
      ...CODEX_PROVIDER,
      slashCommands: [
        { name: "ff", description: "Run full-force end-to-end" },
        { name: "compact", description: "Compact conversation" },
      ],
      skills: [
        {
          name: "deep-research",
          displayName: "Deep Research",
          description: "Run multi-source research",
          path: "/skills/deep-research/SKILL.md",
          scope: "user",
          enabled: true,
        },
      ],
    };

    using _env = installFakeEnvironment([optimusThread, workerThread], {
      acceptCommands: true,
      project: { title: "Optimus" },
      providers: [providerWithCatalog],
    });
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${optimusThread.id}`);

    openOptimus();

    // Unified DeskChatView shows full Optimus chat history and WorkTray
    const chatRegion = page.getByRole("region", { name: "Чат Optimus" });
    const chatList = chatRegion.getByRole("list", { name: "Розмова з Optimus" });
    await expect.element(chatList).toBeVisible();
    await expect.element(chatList.getByText("thread-optimus-chat: question 0")).toBeVisible();
    await expect.element(chatList.getByText(/Answer 0 for thread-optimus-chat/)).toBeVisible();
    await expect.element(chatRegion.getByRole("button", { name: /У роботі 1/ })).toBeVisible();

    // Typing /ff opens SlashCommandMenu listbox and inserts /ff on Enter
    const composer = page.getByRole("textbox", { name: "Повідомлення для Optimus" });
    await expect.element(composer).toBeVisible();
    await userEvent.click(composer);
    await userEvent.type(composer, "/ff");

    const listbox = page.getByRole("listbox", { name: "Команди та скіли" });
    await expect.element(listbox).toBeVisible();
    await expect.element(listbox.getByRole("option", { name: /\/ff/ })).toBeVisible();

    await userEvent.keyboard("{Enter}");
    await expect.element(composer).toHaveValue("/ff ");

    // Typing /deep finds provider skill and inserts $deep-research on Enter
    await userEvent.type(composer, "/deep");
    await expect.element(listbox).toBeVisible();
    await expect.element(listbox.getByRole("option", { name: /\$deep-research/ })).toBeVisible();

    await userEvent.keyboard("{Enter}");
    await expect.element(composer).toHaveValue("/ff $deep-research ");
  });

  it("persists closeCards before hub dismissal and settles the thread on the last card", async () => {
    resetCardState();
    const lastCardThread: FakeThread = {
      ...threadWithHistory("thread-last-card-settle", 1),
      title: "Worker task",
      waitingCards: [
        {
          id: "last-card-html",
          cardId: "CRD-99",
          name: "reply-last",
          kind: "result",
          tier: "internal",
          title: "Фінальний звіт",
          createdAt: "2026-12-29T10:00:00.000Z",
          status: "open",
        },
      ],
    };

    const order: string[] = [];
    using _sync = answerRpc(WS_METHODS.syncCardState, (input: unknown) => {
      if (
        typeof input === "object" &&
        input !== null &&
        "action" in input &&
        input.action === "dismissed"
      ) {
        order.push("hub:dismissed");
        // Simulate Cosmohub SSE dropping waitingCards immediately on dismissal
        replaceFakeThreads((current) =>
          current.map((thread) =>
            thread.id === lastCardThread.id ? { ...thread, waitingCards: [] } : thread,
          ),
        );
      }
      return Effect.succeed(true);
    });
    using _env = installFakeEnvironment([lastCardThread], {
      acceptCommands: true,
      applyCommand: (command, current) => {
        if (command.type === "thread.visit" && command.closeCards?.includes("last-card-html")) {
          order.push("t3:closeCards");
          return {
            threads: current.map((thread) =>
              thread.id === command.threadId ? { ...thread, waitingCards: [] } : thread,
            ),
          };
        }
        if (command.type === "thread.settle" && command.threadId === lastCardThread.id) {
          order.push("t3:settle");
          return {
            threads: current.map((thread) =>
              thread.id === command.threadId
                ? { ...thread, settledOverride: "settled", settledAt: "2026-12-29T10:01:00.000Z" }
                : thread,
            ),
          };
        }
        return undefined;
      },
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${lastCardThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByText("Фінальний звіт")).toBeVisible();

    await userEvent.keyboard("{Meta>}w{/Meta}");

    await vi.waitFor(() => {
      expect(order).toEqual(["t3:closeCards", "hub:dismissed", "t3:settle"]);
    });
    await expect.element(nav.getByRole("tab", { name: /Черга 0/ })).toBeVisible();
  });

  it("does not settle the thread when closing an earlier card fails while closing the next card succeeds", async () => {
    resetCardState();
    const twoCardThread: FakeThread = {
      ...threadWithHistory("thread-two-cards-race", 1),
      title: "Two card worker",
      waitingCards: [
        {
          id: "card-a-html",
          name: "card-a",
          kind: "result",
          title: "Картка А",
          createdAt: "2026-12-29T10:00:00.000Z",
        },
        {
          id: "card-b-html",
          name: "card-b",
          kind: "result",
          title: "Картка Б",
          createdAt: "2026-12-29T10:01:00.000Z",
        },
      ],
    };

    let failCardA = true;
    using _env = installFakeEnvironment([twoCardThread], {
      acceptCommands: true,
      applyCommand: (command, current) => {
        if (command.type === "thread.visit" && command.closeCards?.includes("card-a-html")) {
          if (failCardA) {
            failCardA = false;
            throw new Error("transient visit failure for card A");
          }
        }
        if (command.type === "thread.visit" && command.closeCards?.length) {
          const closed = new Set(command.closeCards);
          return {
            threads: current.map((thread) =>
              thread.id === command.threadId
                ? {
                    ...thread,
                    waitingCards: (thread.waitingCards ?? []).filter((c) => !closed.has(c.id)),
                  }
                : thread,
            ),
          };
        }
        return undefined;
      },
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${twoCardThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByText("Картка А")).toBeVisible();
    await expect.element(nav.getByText("Картка Б")).toBeVisible();

    // Dismiss A (will fail and roll back) then immediately dismiss B (succeeds).
    await userEvent.keyboard("{Meta>}w{/Meta}");
    await userEvent.keyboard("{Meta>}w{/Meta}");

    await vi.waitFor(() => {
      expect(
        dispatchedCommands().some(
          (cmd) => cmd.type === "thread.visit" && cmd.closeCards?.includes("card-b-html"),
        ),
      ).toBe(true);
    });
    // Card A rolled back to open, so the thread must NOT settle.
    await expect.element(nav.getByText("Картка А")).toBeVisible();
    await expect.element(nav.getByText("Картка Б")).not.toBeInTheDocument();
    expect(
      dispatchedCommands().some(
        (cmd) => cmd.type === "thread.settle" && cmd.threadId === twoCardThread.id,
      ),
    ).toBe(false);
  });

  it("still settles the thread when a queued reopen fails after closing the last card", async () => {
    resetCardState();
    const soloThread: FakeThread = {
      ...threadWithHistory("thread-reopen-fail-settle", 1),
      title: "Solo worker",
      waitingCards: [
        {
          id: "solo-reopen-html",
          name: "solo-reopen",
          kind: "result",
          title: "Єдина картка",
          createdAt: "2026-12-29T10:00:00.000Z",
        },
      ],
    };

    const order: string[] = [];
    let releaseClose: (() => void) | undefined;
    let markCloseStarted: (() => void) | undefined;
    const closeStarted = new Promise<void>((resolve) => {
      markCloseStarted = resolve;
    });
    using _env = installFakeEnvironment([soloThread], { acceptCommands: true });
    using _rpc = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      (command: OrchestrationV2Command) => {
        if (command.type === "thread.visit" && command.closeCards?.includes("solo-reopen-html")) {
          order.push("close");
          return Effect.callback<{ readonly sequence: number }>((resume) => {
            markCloseStarted?.();
            releaseClose = () => {
              replaceFakeThreads((current) =>
                current.map((thread) =>
                  thread.id === soloThread.id ? { ...thread, waitingCards: [] } : thread,
                ),
              );
              resume(Effect.succeed({ sequence: 1 }));
            };
          });
        }
        if (command.type === "thread.visit" && command.reopenCards?.includes("solo-reopen-html")) {
          order.push("reopen:fail");
          return Effect.fail(new SimulatedRpcError({ message: "reopen failed" }));
        }
        if (command.type === "thread.settle" && command.threadId === soloThread.id) {
          order.push("settle");
          replaceFakeThreads((current) =>
            current.map((thread) =>
              thread.id === soloThread.id
                ? { ...thread, settledOverride: "settled", settledAt: "2026-12-29T10:01:00.000Z" }
                : thread,
            ),
          );
          return Effect.succeed({ sequence: 2 });
        }
        return Effect.succeed({ sequence: 3 });
      },
    );
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${soloThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByText("Єдина картка")).toBeVisible();

    // Hold close in flight while reopen is queued behind it so close skips settle (!isTail()),
    // then let close finish and reopen fail: reopen rollback must settle the thread.
    await userEvent.keyboard("{Meta>}w{/Meta}");
    await closeStarted;
    await userEvent.click(nav.getByRole("tab", { name: /Закриті 1/ }));
    await userEvent.click(page.getByRole("button", { name: /Повернути в чергу/ }));
    releaseClose?.();

    await vi.waitFor(() => {
      expect(order).toEqual(["close", "reopen:fail", "settle"]);
    });
    await expect.element(nav.getByRole("tab", { name: /Черга 0/ })).toBeVisible();
  });

  it("still closes and settles after close -> reopen -> close even when the first close fails", async () => {
    resetCardState();
    const flipThread: FakeThread = {
      ...threadWithHistory("thread-close-reopen-close", 1),
      title: "Flip worker",
      waitingCards: [
        {
          id: "flip-card-html",
          name: "flip-card",
          kind: "result",
          title: "Картка фліп",
          createdAt: "2026-12-29T10:00:00.000Z",
        },
      ],
    };

    let heldCommandId: string | null = null;
    using _env = installFakeEnvironment([flipThread], {
      acceptCommands: true,
      holdCommand: (command) => {
        if (command.type === "thread.visit" && command.closeCards?.includes("flip-card-html")) {
          if (heldCommandId === null) heldCommandId = command.commandId;
          return command.commandId === heldCommandId;
        }
        return false;
      },
      applyCommand: (command, current) => {
        if (command.type === "thread.visit" && command.closeCards?.includes("flip-card-html")) {
          return {
            threads: current.map((thread) =>
              thread.id === command.threadId ? { ...thread, waitingCards: [] } : thread,
            ),
          };
        }
        if (command.type === "thread.settle" && command.threadId === flipThread.id) {
          return {
            threads: current.map((thread) =>
              thread.id === command.threadId
                ? { ...thread, settledOverride: "settled", settledAt: "2026-12-29T10:01:00.000Z" }
                : thread,
            ),
          };
        }
        return undefined;
      },
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${flipThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByText("Картка фліп")).toBeVisible();

    // Close #1 stays in flight while user clicks reopen #2 and close #3, then close #1 rejects.
    await userEvent.keyboard("{Meta>}w{/Meta}");
    await vi.waitFor(() => {
      expect(heldCommandId).not.toBeNull();
    });
    await userEvent.click(nav.getByRole("tab", { name: /Закриті 1/ }));
    await userEvent.click(page.getByRole("button", { name: /Повернути в чергу/ }));
    await expect.element(nav.getByText("Картка фліп")).toBeVisible();
    await userEvent.keyboard("{Meta>}w{/Meta}");
    await rejectPendingCommand("first close failed");

    await vi.waitFor(() => {
      expect(
        dispatchedCommands().some(
          (cmd) => cmd.type === "thread.settle" && cmd.threadId === flipThread.id,
        ),
      ).toBe(true);
    });
    await expect.element(nav.getByRole("tab", { name: /Черга 0/ })).toBeVisible();
  });

  it("does not settle when close fails and a queued reopen keeps the card open", async () => {
    resetCardState();
    const soloThread: FakeThread = {
      ...threadWithHistory("thread-close-fail-reopen-open", 1),
      title: "Close fail reopen worker",
      waitingCards: [
        {
          id: "close-fail-reopen-html",
          name: "close-fail-reopen",
          kind: "result",
          title: "Картка лишається відкритою",
          createdAt: "2026-12-29T10:00:00.000Z",
        },
      ],
    };

    const seenCommands: string[] = [];
    let releaseClose: (() => void) | undefined;
    let markCloseStarted: (() => void) | undefined;
    const closeStarted = new Promise<void>((resolve) => {
      markCloseStarted = resolve;
    });
    using _env = installFakeEnvironment([soloThread], { acceptCommands: true });
    using _rpc = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      (command: OrchestrationV2Command) => {
        if (
          command.type === "thread.visit" &&
          command.closeCards?.includes("close-fail-reopen-html")
        ) {
          seenCommands.push("close:fail");
          return Effect.callback<{ readonly sequence: number }, SimulatedRpcError>((resume) => {
            markCloseStarted?.();
            releaseClose = () =>
              resume(Effect.fail(new SimulatedRpcError({ message: "close failed" })));
          });
        }
        if (
          command.type === "thread.visit" &&
          command.reopenCards?.includes("close-fail-reopen-html")
        ) {
          seenCommands.push("reopen:unexpected");
          return Effect.fail(
            new SimulatedRpcError({ message: "reopen should not run when close failed" }),
          );
        }
        if (command.type === "thread.settle" && command.threadId === soloThread.id) {
          seenCommands.push("settle:unexpected");
        }
        return Effect.succeed({ sequence: 1 });
      },
    );
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${soloThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByText("Картка лишається відкритою")).toBeVisible();

    await userEvent.keyboard("{Meta>}w{/Meta}");
    await closeStarted;
    await userEvent.click(nav.getByRole("tab", { name: /Закриті 1/ }));
    await userEvent.click(page.getByRole("button", { name: /Повернути в чергу/ }));
    releaseClose?.();

    await expect.element(nav.getByText("Картка лишається відкритою")).toBeVisible();
    expect(seenCommands).toEqual(["close:fail"]);
  });

  it("still settles when close #1 succeeds, reopen #2 is skipped by epoch, and a second close would fail", async () => {
    resetCardState();
    const flipThread: FakeThread = {
      ...threadWithHistory("thread-close-ok-reopen-skip-close", 1),
      title: "Confirmed closed worker",
      waitingCards: [
        {
          id: "confirmed-closed-html",
          name: "confirmed-closed",
          kind: "result",
          title: "Картка вже закрита на сервері",
          createdAt: "2026-12-29T10:00:00.000Z",
        },
      ],
    };

    const order: string[] = [];
    let closeCalls = 0;
    let releaseFirstClose: (() => void) | undefined;
    let markFirstCloseStarted: (() => void) | undefined;
    const firstCloseStarted = new Promise<void>((resolve) => {
      markFirstCloseStarted = resolve;
    });
    using _env = installFakeEnvironment([flipThread], { acceptCommands: true });
    using _rpc = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      (command: OrchestrationV2Command) => {
        if (
          command.type === "thread.visit" &&
          command.closeCards?.includes("confirmed-closed-html")
        ) {
          closeCalls += 1;
          if (closeCalls === 1) {
            order.push("close1:ok");
            return Effect.callback<{ readonly sequence: number }>((resume) => {
              markFirstCloseStarted?.();
              releaseFirstClose = () => {
                replaceFakeThreads((current) =>
                  current.map((thread) =>
                    thread.id === flipThread.id ? { ...thread, waitingCards: [] } : thread,
                  ),
                );
                resume(Effect.succeed({ sequence: 1 }));
              };
            });
          }
          order.push("close2:unexpected");
          return Effect.fail(new SimulatedRpcError({ message: "second close would fail" }));
        }
        if (command.type === "thread.settle" && command.threadId === flipThread.id) {
          order.push("settle");
          replaceFakeThreads((current) =>
            current.map((thread) =>
              thread.id === flipThread.id
                ? { ...thread, settledOverride: "settled", settledAt: "2026-12-29T10:01:00.000Z" }
                : thread,
            ),
          );
          return Effect.succeed({ sequence: 2 });
        }
        return Effect.succeed({ sequence: 3 });
      },
    );
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${flipThread.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    await expect.element(nav.getByText("Картка вже закрита на сервері")).toBeVisible();

    await userEvent.keyboard("{Meta>}w{/Meta}");
    await firstCloseStarted;
    await userEvent.click(nav.getByRole("tab", { name: /Закриті 1/ }));
    await userEvent.click(page.getByRole("button", { name: /Повернути в чергу/ }));
    await expect.element(nav.getByText("Картка вже закрита на сервері")).toBeVisible();
    await userEvent.keyboard("{Meta>}w{/Meta}");
    releaseFirstClose?.();

    await vi.waitFor(() => {
      expect(order).toEqual(["close1:ok", "settle"]);
    });
    await expect.element(nav.getByRole("tab", { name: /Черга 0/ })).toBeVisible();
  });
});

describe("CardStackOverlay drag-and-drop file uploads", () => {
  const PNG_BYTES = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    ),
    (char) => char.charCodeAt(0),
  );

  it("uploads dropped mp4, pdf, zip, and png files in Optimus Desk chat and sends them in a turn", async () => {
    resetCardState();
    const optimusThread: FakeThread = {
      ...threadWithHistory("thread-optimus-drop", 1),
      title: "Optimus",
    };
    const minted: Array<{ type?: string; name: string; mimeType: string; sizeBytes: number }> = [];
    let counter = 0;
    using _mint = answerRpc(
      WS_METHODS.attachmentsCreateUploadUrl,
      (input: { type?: string; name: string; mimeType: string; sizeBytes: number }) => {
        minted.push(input);
        counter += 1;
        const ext = input.name.split(".").at(-1)?.toLowerCase() ?? "bin";
        const attachmentId = `pending-00000000-0000-4000-8000-${String(counter).padStart(12, "0")}-${ext}`;
        return Effect.succeed({
          attachmentId,
          relativeUrl: `/api/attachments/upload/${attachmentId}`,
          expiresAt: Number.MAX_SAFE_INTEGER,
        });
      },
    );
    using _persist = answerRpc(
      WS_METHODS.assetsPersistChatAttachments,
      (input: {
        attachments: ReadonlyArray<{
          name: string;
          mimeType: string;
          sizeBytes: number;
        }>;
      }) =>
        Effect.succeed({
          attachments: input.attachments.map((att, index) => ({
            type: "image" as const,
            id: `img-persisted-${index + 1}`,
            name: att.name,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
          })),
        }),
    );
    using _status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(204);
    using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
      this: XMLHttpRequest,
    ) {
      queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
    });
    using _env = installFakeEnvironment([optimusThread], {
      acceptCommands: true,
      project: { title: "Optimus" },
    });
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${optimusThread.id}`);

    openOptimus();
    const dropTarget = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-desk-chat-drop-target="true"]');
      expect(el).not.toBeNull();
      return el!;
    });

    const imageInput = dropTarget.querySelector<HTMLInputElement>(
      'input[type="file"][accept="image/*"]',
    );
    expect(imageInput).not.toBeNull();
    const fileInput = dropTarget.querySelector<HTMLInputElement>(
      'input[type="file"]:not([accept])',
    );
    expect(fileInput).not.toBeNull();

    const files = [
      new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], "clip.mp4", {
        type: "video/mp4",
      }),
      new File(["%PDF-1.4\n"], "spec.pdf", { type: "application/pdf" }),
      new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "archive.zip", {
        type: "application/zip",
      }),
      new File([PNG_BYTES], "shot.png", { type: "image/png" }),
    ];
    const dataTransfer = new DataTransfer();
    for (const file of files) dataTransfer.items.add(file);

    dropTarget.dispatchEvent(
      new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }),
    );
    dropTarget.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }),
    );

    await vi.waitFor(() => {
      for (const name of ["clip.mp4", "spec.pdf", "archive.zip"]) {
        const chip = dropTarget.querySelector(`[data-file-attachment="${name}"]`);
        expect(chip?.getAttribute("data-upload-state")).toBe("ready");
      }
      expect(dropTarget.querySelector('img[alt="shot.png"]')).not.toBeNull();
    });

    expect(minted.map((item) => [item.type, item.name, item.mimeType])).toEqual([
      ["file", "clip.mp4", "video/mp4"],
      ["file", "spec.pdf", "application/pdf"],
      ["file", "archive.zip", "application/zip"],
    ]);

    await userEvent.click(page.getByRole("button", { name: "Надіслати" }));

    await vi.waitFor(
      () =>
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: optimusThread.id,
            text: "Дивись вкладення.",
            attachments: expect.arrayContaining([
              expect.objectContaining({ type: "file", name: "clip.mp4", mimeType: "video/mp4" }),
              expect.objectContaining({
                type: "file",
                name: "spec.pdf",
                mimeType: "application/pdf",
              }),
              expect.objectContaining({
                type: "file",
                name: "archive.zip",
                mimeType: "application/zip",
              }),
              expect.objectContaining({ type: "image", name: "shot.png", mimeType: "image/png" }),
            ]),
          }),
        ),
      { timeout: 5_000 },
    );
  });

  it("uploads dropped mp4, pdf, zip, and png files onto a waiting card and shows file chips", async () => {
    resetCardState();
    const cardThread: FakeThread = {
      ...threadWithHistory("thread-card-drop", 1),
      title: "Card drop worker",
      waitingCards: [
        {
          id: "card-drop-html",
          name: "card-drop",
          kind: "decision",
          title: "Картка для файлів",
          createdAt: "2026-12-29T11:00:00.000Z",
        },
      ],
    };
    const minted: Array<{ type?: string; name: string; mimeType: string }> = [];
    let counter = 0;
    using _mint = answerRpc(
      WS_METHODS.attachmentsCreateUploadUrl,
      (input: { type?: string; name: string; mimeType: string }) => {
        minted.push(input);
        counter += 1;
        const ext = input.name.split(".").at(-1)?.toLowerCase() ?? "bin";
        const attachmentId = `pending-00000000-0000-4000-8000-${String(counter).padStart(12, "0")}-${ext}`;
        return Effect.succeed({
          attachmentId,
          relativeUrl: `/api/attachments/upload/${attachmentId}`,
          expiresAt: Number.MAX_SAFE_INTEGER,
        });
      },
    );
    using _status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(204);
    using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
      this: XMLHttpRequest,
    ) {
      queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
    });
    using _env = installFakeEnvironment([cardThread], { acceptCommands: true });
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${cardThread.id}`);

    openCardStack();
    const stack = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-card-stack]");
      expect(el).not.toBeNull();
      return el!;
    });

    const files = [
      new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], "clip.mp4", {
        type: "video/mp4",
      }),
      new File(["%PDF-1.4\n"], "spec.pdf", { type: "application/pdf" }),
      new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "archive.zip", {
        type: "application/zip",
      }),
      new File([PNG_BYTES], "shot.png", { type: "image/png" }),
    ];
    const dataTransfer = new DataTransfer();
    for (const file of files) dataTransfer.items.add(file);

    stack.dispatchEvent(
      new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }),
    );
    stack.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));

    await vi.waitFor(() => {
      for (const name of ["clip.mp4", "spec.pdf", "archive.zip"]) {
        const chip = stack.querySelector(`[data-file-attachment="${name}"]`);
        expect(chip?.getAttribute("data-upload-state")).toBe("ready");
      }
      expect(stack.querySelector('img[alt="shot.png"]')).not.toBeNull();
    });

    expect(minted.map((item) => [item.type, item.name, item.mimeType])).toEqual([
      ["file", "clip.mp4", "video/mp4"],
      ["file", "spec.pdf", "application/pdf"],
      ["file", "archive.zip", "application/zip"],
    ]);
  });

  it("shows the real closed count past 80 and increments immediately when closing another card", async () => {
    resetCardState();
    const worker: FakeThread = {
      ...threadWithHistory("thread-closed-over-80", 1),
      title: "Over-80 Worker",
      waitingCards: [
        {
          id: "card-81-html",
          name: "card-81",
          kind: "result",
          title: "Card 81 to close",
          createdAt: "2026-12-29T12:00:00.000Z",
        },
      ],
    };
    const cappedClosedRecords = Array.from({ length: 80 }, (_, index) => ({
      key: cardKey(ENVIRONMENT_ID, worker.id, `old-closed-${index}-html`),
      cardId: `old-closed-${index}-html`,
      environmentId: ENVIRONMENT_ID,
      threadId: worker.id,
      label: "Over-80 Worker",
      summary: `Old closed card ${index + 1}`,
      kind: "result" as const,
      createdAt: "2026-12-29T10:00:00.000Z",
      closedAt: `2026-12-29T11:${String(Math.floor(index / 2)).padStart(2, "0")}:${String((index % 2) * 30).padStart(2, "0")}.000Z`,
      reason: "dismissed" as const,
    }));
    appAtomRegistry.set(recentClosedRecordsAtom, cappedClosedRecords);

    using _env = installFakeEnvironment([worker], {
      acceptCommands: true,
      closedCardCount: 125,
    });
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${worker.id}`);

    openCardStack();
    const nav = page.getByRole("navigation", { name: "Черга карток" });
    // Shows true server total (125), not capped at the 80 stored local records.
    await expect.element(nav.getByRole("tab", { name: /Закриті 125/ })).toBeVisible();

    // Closing card-81 increments immediately to 126 without waiting for reload.
    await userEvent.click(page.getByRole("button", { name: /Виконано/ }));
    await expect.element(nav.getByRole("tab", { name: /Закриті 126/ })).toBeVisible();

    // Server shell confirmation keeps the exact count at 126 without double-counting.
    replaceFakeThreads(
      (current) =>
        current.map((thread) =>
          thread.id === worker.id ? { ...thread, waitingCards: [] } : thread,
        ),
      { closedCardCount: 126 },
    );
    await expect.element(nav.getByRole("tab", { name: /Закриті 126/ })).toBeVisible();
  });
});
