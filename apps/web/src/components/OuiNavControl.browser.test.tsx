import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { CARD_STACK_EVENT, type CardStackRequest, composingAtom } from "../cosmos/cardStack";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { HtmlRenderDocument } from "./files/BrowserDocumentFrame";
import { OuiNavControl } from "./OuiNavControl";

const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("thread"));

// Reports each host action back, passes its bare keys to the host as an OUI page does, and asks
// for the next thread when its answer is "sent".
const PAGE = `<!doctype html><html><body><p id="card">Card</p><script>
const post = (method, params) => parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
addEventListener("message", (event) => {
  if (event.data?.method !== "oui/nav") return;
  const { action, text } = event.data.params;
  parent.postMessage({ action: text ? action + ":" + text : action }, "*");
  if (action === "submit-next") post("oui/nav-next-thread", {});
});
addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.key === "Shift") return;
  event.preventDefault();
  post("oui/nav-key", { key: event.key, code: event.code, shiftKey: event.shiftKey });
});
document.getElementById("card").addEventListener("click", () => post("oui/nav-picked", { picked: true }));
post("oui/nav-ready", { commentText: __TEXT__ });
</script></body></html>`;

async function openCard() {
  const url = URL.createObjectURL(
    new Blob([PAGE.replace("__TEXT__", "true")], { type: "text/html" }),
  );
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

async function openFrontCard(commentText = true) {
  const url = URL.createObjectURL(
    new Blob([PAGE.replace("__TEXT__", String(commentText))], { type: "text/html" }),
  );
  const actions: string[] = [];
  const onMessage = (event: MessageEvent) => {
    const action = (event.data as { action?: string } | null)?.action;
    if (action !== undefined) actions.push(action);
  };
  window.addEventListener("message", onMessage);
  const requests: CardStackRequest[] = [];
  const onRequest = (event: Event) => {
    event.preventDefault();
    requests.push((event as CustomEvent<CardStackRequest>).detail);
  };
  window.addEventListener(CARD_STACK_EVENT, onRequest);
  const screen = await render(
    <>
      <div data-chat-column="">
        <section data-oui-focus="">
          <textarea data-oui-focus-input="" aria-label="Card input" ref={(el) => el?.focus()} />
          <HtmlRenderDocument src={url} title="Front" threadRef={threadRef} />
        </section>
      </div>
      <div data-chat-composer-overlay="" inert>
        <div contentEditable suppressContentEditableWarning aria-label="Composer" />
      </div>
      <OuiNavControl />
    </>,
  );
  await vi.waitFor(() => expect(actions).toContain("arm"));
  return {
    actions,
    requests,
    input: screen.getByRole("textbox", { name: "Card input" }),
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      window.removeEventListener("message", onMessage);
      window.removeEventListener(CARD_STACK_EVENT, onRequest);
      URL.revokeObjectURL(url);
    },
  };
}

describe("OuiNavControl with a card in front of the chat", () => {
  it.each([
    ["{ArrowRight}", 1],
    ["{Shift>}{ArrowDown}{/Shift}", 1],
    ["{ArrowLeft}", -1],
    ["{Shift>}{ArrowUp}{/Shift}", -1],
  ])("goes to another card on %s", async (keys, step) => {
    await using oui = await openFrontCard();

    await userEvent.keyboard(keys);

    expect(oui.requests).toEqual([{ type: "step", step }]);
  });

  it.each(["{ArrowDown}", "{ArrowUp}", "{Tab}"])(
    "lights an option on the first %s, with no Space before it",
    async (keys) => {
      await using oui = await openFrontCard();
      oui.actions.length = 0;

      await userEvent.keyboard(`${keys}{ArrowDown}`);

      await vi.waitFor(() => expect(oui.actions).toEqual(["enter", "down"]));
    },
  );

  it("opens the comment on c, with no Space before it and no letter in the field", async () => {
    await using oui = await openFrontCard();
    oui.actions.length = 0;

    await userEvent.keyboard("c");

    // The page may still be told that it is armed.
    await vi.waitFor(() =>
      expect(oui.actions.filter((action) => action !== "arm")).toEqual(["comment"]),
    );
  });

  it("opens the message to Optimus on Cmd+` and on n", async () => {
    await using _oui = await openFrontCard();
    appAtomRegistry.set(composingAtom, false);

    await userEvent.keyboard("{Meta>}`{/Meta}");
    expect(appAtomRegistry.get(composingAtom)).toBe(true);

    await userEvent.keyboard("n");
    expect(appAtomRegistry.get(composingAtom)).toBe(false);
  });

  it("marks the card done on the settle keys, which must not reach the thread behind it", async () => {
    await using oui = await openFrontCard();

    await userEvent.keyboard("{Meta>}w{/Meta}{Meta>}{Shift>}s{/Shift}{/Meta}");

    expect(oui.requests).toEqual([{ type: "done" }, { type: "done" }]);
  });

  it("shows the card at a place on Cmd with a digit", async () => {
    await using oui = await openFrontCard();

    await userEvent.keyboard("{Meta>}3{/Meta}");

    expect(oui.requests).toEqual([{ type: "jump", index: 2 }]);
  });

  it("does not send on Enter before the reader chose", async () => {
    await using oui = await openFrontCard();
    oui.actions.length = 0;

    await userEvent.keyboard("{Enter}1");

    await vi.waitFor(() => expect(oui.actions).toEqual(["drawer-1"]));
  });

  it("puts the card aside on Backspace and opens its thread on Cmd+I", async () => {
    await using oui = await openFrontCard();

    await userEvent.keyboard("{Backspace}{Meta>}i{/Meta}");

    expect(oui.requests).toEqual([{ type: "aside" }, { type: "open-thread" }]);
  });

  it("sends a chosen answer on Enter and on Cmd+Enter alike", async () => {
    await using oui = await openFrontCard();
    oui.actions.length = 0;

    await userEvent.keyboard(" {Enter}");
    await vi.waitFor(() => expect(oui.actions).toEqual(["toggle", "submit"]));

    await userEvent.keyboard(" {Meta>}{Enter}{/Meta}");
    await vi.waitFor(() => expect(oui.actions).toEqual(["toggle", "submit", "toggle", "submit"]));
  });

  it("drives the card with bare keys and leaves for the chat on one Escape", async () => {
    await using oui = await openFrontCard();
    oui.actions.length = 0;

    await userEvent.keyboard("1 {ArrowDown}");
    await vi.waitFor(() => expect(oui.actions).toEqual(["drawer-1", "toggle", "down"]));
    expect(oui.requests).toEqual([]);

    await userEvent.keyboard("{Escape}");
    expect(oui.requests).toEqual([{ type: "close" }]);
  });

  it("puts dictated text into the card's comment", async () => {
    await using oui = await openFrontCard();
    oui.actions.length = 0;

    await oui.input.fill("dictated answer 12");

    await vi.waitFor(() => expect(oui.actions).toContain("comment:dictated answer 12"));
    expect(oui.requests).toEqual([]);
  });

  it("gives the text to the composer when an older card cannot take it", async () => {
    await using oui = await openFrontCard(false);

    await oui.input.fill("dictated");

    expect(oui.requests).toEqual([{ type: "open-thread", text: "dictated" }]);
  });
});
