import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { HtmlRenderDocument } from "./files/BrowserDocumentFrame";
import { OuiNavControl } from "./OuiNavControl";

const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("thread"));

// Reports each host action back, passes its bare keys to the host as an OUI page does, and asks
// for the next thread when its answer is "sent".
const PAGE = `<!doctype html><html><body><p id="card">Card</p><script>
const post = (method, params) => parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
addEventListener("message", (event) => {
  if (event.data?.method !== "oui/nav") return;
  const { action } = event.data.params;
  parent.postMessage({ action }, "*");
  if (action === "submit-next") post("oui/nav-next-thread", {});
});
addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.key === "Shift") return;
  event.preventDefault();
  post("oui/nav-key", { key: event.key, code: event.code, shiftKey: event.shiftKey });
});
document.getElementById("card").addEventListener("click", () => post("oui/nav-picked", { picked: true }));
post("oui/nav-ready", {});
</script></body></html>`;

async function openCard() {
  const url = URL.createObjectURL(new Blob([PAGE], { type: "text/html" }));
  const actions: string[] = [];
  const onMessage = (event: MessageEvent) => {
    const action = (event.data as { action?: string } | null)?.action;
    if (action !== undefined) actions.push(action);
  };
  window.addEventListener("message", onMessage);
  const advance = vi.fn();
  const plan = vi.fn(() => advance);
  const unregister = registerAdvanceToNextThread(plan);
  const screen = await render(
    <>
      <div data-chat-column="">
        <HtmlRenderDocument src={url} title="Oui" threadRef={threadRef} />
      </div>
      <div data-chat-composer-overlay="">
        <div contentEditable suppressContentEditableWarning role="textbox" aria-label="Composer" />
      </div>
      <OuiNavControl />
    </>,
  );
  const composer = screen.getByRole("textbox", { name: "Composer" });
  await composer.click();
  await vi.waitFor(() => expect(actions).toContain("arm"));
  return {
    advance,
    plan,
    composer,
    card: page.frameLocator(screen.getByTitle("Oui")).getByText("Card"),
    /** Presses keys and waits until the page has received exactly these actions. */
    expectActions: async (keys: string, expected: readonly string[]) => {
      actions.length = 0;
      await userEvent.keyboard(keys);
      await vi.waitFor(() => expect(actions).toEqual(expected));
    },
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      unregister();
      window.removeEventListener("message", onMessage);
      URL.revokeObjectURL(url);
    },
  };
}

describe("OuiNavControl", () => {
  it("sends the answer and opens the next thread on Cmd+Enter in Card Mode", async () => {
    await using oui = await openCard();
    await oui.expectActions(" ", ["toggle"]);

    await oui.expectActions("{Meta>}{Enter}{/Meta}", ["submit-next"]);

    await vi.waitFor(() => expect(oui.advance).toHaveBeenCalledOnce());
    expect(oui.plan).toHaveBeenCalledExactlyOnceWith(threadRef);
  });

  it("sends a choice made with the mouse on Cmd+Enter from the empty composer", async () => {
    await using oui = await openCard();
    await oui.card.click();
    await oui.composer.click();

    await oui.expectActions("{Meta>}{Enter}{/Meta}", ["submit-next"]);

    await vi.waitFor(() => expect(oui.advance).toHaveBeenCalledOnce());
  });

  it("leaves Cmd+Enter to the composer when nothing is chosen", async () => {
    await using oui = await openCard();

    await oui.expectActions("{Meta>}{Enter}{/Meta}1", ["drawer-1"]);

    expect(oui.advance).not.toHaveBeenCalled();
  });

  it("stays in Card Mode through bare modifiers and other shortcuts", async () => {
    await using oui = await openCard();

    await oui.expectActions(" {Shift}{Meta}{Shift>}{Tab}{/Shift}{Tab}12", [
      "toggle",
      "shift-tab",
      "tab",
      "drawer-1",
      "drawer-2",
    ]);
    expect(oui.composer.element().textContent).toBe("");
  });

  it("keeps working after a click on the card, and moves focus to the composer", async () => {
    await using oui = await openCard();
    await oui.card.click();

    await oui.expectActions("1", ["resume", "drawer-1"]);

    expect(document.activeElement).toBe(oui.composer.element());
    await oui.expectActions("2{ArrowDown}", ["drawer-2", "down"]);
  });

  it("steps down to armed on Escape, where digits still open the drawers", async () => {
    await using oui = await openCard();
    await oui.expectActions(" {Escape}", ["toggle", "arm"]);

    await oui.expectActions("1", ["drawer-1"]);
  });

  it("types digits after a second Escape, and Up returns to the card", async () => {
    await using oui = await openCard();
    await oui.expectActions(" {Escape}{Escape}", ["toggle", "arm", "exit"]);

    await userEvent.keyboard("1");
    expect(oui.composer.element().textContent).toBe("1");
    await oui.expectActions("{ArrowUp}", ["enter"]);
  });

  it("gives text to the composer and is armed again once the draft is empty", async () => {
    await using oui = await openCard();
    await oui.expectActions(" x", ["toggle", "arm", "exit"]);
    expect(oui.composer.element().textContent).toBe("x");

    await oui.expectActions("{Backspace}", ["arm"]);
    await oui.expectActions("1", ["drawer-1"]);
  });
});
