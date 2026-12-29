import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  cardKey,
  closeCardStack,
  markStackKeySeen,
  openCardStack,
  openOptimus,
  recentDismissedRecordsAtom,
  reopenedCardRecordsAtom,
  seenStackKeysAtom,
  sessionDismissedPlainAtom,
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
  appAtomRegistry.set(recentDismissedRecordsAtom, []);
  appAtomRegistry.set(sessionDismissedPlainAtom, []);
  appAtomRegistry.set(reopenedCardRecordsAtom, []);
}

describe("CardStackOverlay Cmd+1..9, card retention, and reopen", () => {
  it("keeps seen report and question cards on Cmd+1..3, dismisses only on Cmd+W, and can reopen dismissed cards", async () => {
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

    // Jump to Report A (⌘2), mark it seen, then jump to Report B (⌘3) and back to Question C (⌘1)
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

    // Report A leaves waiting, reports closeCards to server, and appears under "Нещодавно закриті"
    await vi.waitFor(() =>
      expect(
        dispatchedCommands().some(
          (cmd) => cmd.type === "thread.visit" && cmd.closeCards?.includes("report-a-html"),
        ),
      ).toBe(true),
    );
    const dismissedToggle = nav.getByRole("button", { name: /Нещодавно закриті 1/ });
    await expect.element(dismissedToggle).toBeVisible();

    // Expand recently dismissed, inspect Report A, and click "Повернути" to reopen it
    await userEvent.click(dismissedToggle);
    const dismissedRow = nav.getByRole("button", { name: /First report card/ });
    await expect.element(dismissedRow).toBeVisible();
    await userEvent.click(dismissedRow);

    const dialog = page.getByRole("dialog", { name: "Highlight mode" });
    await expect.element(dialog.getByRole("status").getByText("Закрито")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /Повернути/ }));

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
    await expect
      .element(nav.getByRole("button", { name: /Нещодавно закриті/ }))
      .not.toBeInTheDocument();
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
