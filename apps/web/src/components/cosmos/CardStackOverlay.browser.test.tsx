import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import { HTML_RENDER_THREAD_MESSAGE_EVENT } from "~/components/files/BrowserDocumentFrame";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  cardKey,
  closeCardStack,
  markStackKeySeen,
  openCardStack,
  openOptimus,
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
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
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

function resetCardState() {
  localStorage.clear();
  closeCardStack();
  appAtomRegistry.set(seenStackKeysAtom, new Set());
  appAtomRegistry.set(ackedNoteIdsAtom, new Set());
  appAtomRegistry.set(dismissedDecisionKeysAtom, new Set());
  appAtomRegistry.set(dispatchedDecisionKeysAtom, new Set());
  appAtomRegistry.set(doneCardKeysAtom, new Set());
  appAtomRegistry.set(recentClosedRecordsAtom, []);
  appAtomRegistry.set(sessionClosedPlainAtom, []);
  appAtomRegistry.set(reopenedCardRecordsAtom, []);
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

    const dialog = page.getByRole("dialog", { name: "Highlight mode" });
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

    const dialog = page.getByRole("dialog", { name: "Highlight mode" }).element();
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
});
