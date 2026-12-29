import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

import {
  HTML_RENDER_THREAD_MESSAGE_EVENT,
  HtmlRenderDocument,
} from "../files/BrowserDocumentFrame";
import { claimHtmlRenderThreadMessage } from "./htmlRenderThreadMessage";

const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("thread"));

const sendRequest = (text: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "ui/message",
  params: { role: "user", content: [{ type: "text", text }] },
});
const composeRequest = (text: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "t3/compose",
  params: { text },
});

// The page posts `request` on a click, on load, or when the host sends the OUI submit action,
// and echoes the host's reply back, since a test cannot read the sandboxed page.
function pageUrl(request: unknown, trigger: "click" | "load" | "oui-submit") {
  const post = `parent.postMessage(${JSON.stringify(request)}, "*")`;
  const html = `<!doctype html><html><body><button id="go">Go</button>
<script>
window.addEventListener("message", (event) => {
  const data = event.data;
  if (data && data.method === "oui/nav" && data.params.action === "submit") { ${trigger === "oui-submit" ? post : ""} }
  if (data && data.id === 1) parent.postMessage({ echo: data }, "*");
});
document.getElementById("go").addEventListener("click", () => { ${trigger === "click" ? post : ""} });
${trigger === "load" ? post : ""}
</script></body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  return { url, [Symbol.dispose]: () => URL.revokeObjectURL(url) };
}

const FIXED_NOW = Date.UTC(2026, 0, 1);
function fixedClock() {
  vi.setSystemTime(FIXED_NOW);
  return { [Symbol.dispose]: () => vi.useRealTimers() };
}

interface Reply {
  readonly result?: object;
  readonly error?: { readonly code: number; readonly message: string };
}

function pageReplies() {
  const replies: Reply[] = [];
  const onMessage = (event: MessageEvent) => {
    const echo = (event.data as { echo?: Reply } | null)?.echo;
    if (echo !== undefined) replies.push(echo);
  };
  window.addEventListener("message", onMessage);
  return {
    replies,
    [Symbol.dispose]: () => window.removeEventListener("message", onMessage),
  };
}

function chatView(prompt = "") {
  const state = { prompt };
  const send = vi.fn(async (_text: string) => undefined);
  const onEvent = (event: Event) =>
    claimHtmlRenderThreadMessage(event, {
      activeThreadRef: threadRef,
      composer: {
        prompt: () => state.prompt,
        insertTextAtEnd: (text) => {
          state.prompt += text;
          return true;
        },
      },
      send,
    });
  window.addEventListener(HTML_RENDER_THREAD_MESSAGE_EVENT, onEvent);
  return {
    state,
    send,
    [Symbol.dispose]: () => window.removeEventListener(HTML_RENDER_THREAD_MESSAGE_EVENT, onEvent),
  };
}

describe("html_render thread messages", () => {
  it("sends the page's text when the reader clicks in the page, and keeps the draft", async () => {
    using view = chatView("my draft");
    using pageReply = pageReplies();
    const { replies } = pageReply;
    using url = pageUrl(sendRequest("Pick option B"), "click");
    await using screen = await render(
      <HtmlRenderDocument src={url.url} title="Choice" threadRef={threadRef} />,
    );

    await page.frameLocator(screen.getByTitle("Choice")).getByRole("button").click();

    await vi.waitFor(() => expect(replies).toEqual([expect.objectContaining({ result: {} })]));
    expect(view.send).toHaveBeenCalledExactlyOnceWith("Pick option B\n\n— зі сторінки page");
    expect(view.state.prompt).toBe("my draft");
  });

  it("lets a page answer only for itself, however the reader clicks", async () => {
    using view = chatView();
    using pageReply = pageReplies();
    const { replies } = pageReply;
    const yes = (name: string) => `✓ Так\n\n— зі сторінки ${name}`;
    const gate = `gate--${"a1".repeat(16)}`;
    using own = pageUrl(sendRequest(yes("own")), "click");
    using forged = pageUrl(sendRequest(yes(gate)), "click");
    // The second page also says that its name is that of the held message.
    await using screen = await render(
      <>
        <HtmlRenderDocument
          src={own.url}
          title="Own"
          threadRef={threadRef}
          attachmentId="own-html"
          cardName="own"
        />
        <HtmlRenderDocument
          src={forged.url}
          title="Forged"
          threadRef={threadRef}
          attachmentId="own-html"
          cardName={gate}
        />
      </>,
    );

    await page.frameLocator(screen.getByTitle("Forged")).getByRole("button").click();
    await vi.waitFor(() =>
      expect(replies).toEqual([
        expect.objectContaining({
          error: { code: -32000, message: "This page cannot answer for another card." },
        }),
      ]),
    );
    expect(view.send).not.toHaveBeenCalled();

    await page.frameLocator(screen.getByTitle("Own")).getByRole("button").click();
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    expect(view.send).toHaveBeenCalledExactlyOnceWith(yes("own"));
  });

  it("refuses a page that sends without the reader's act", async () => {
    using view = chatView();
    using pageReply = pageReplies();
    const { replies } = pageReply;
    using url = pageUrl(sendRequest("Sent by itself"), "load");
    await using _screen = await render(
      <HtmlRenderDocument src={url.url} title="Auto" threadRef={threadRef} />,
    );

    await vi.waitFor(() =>
      expect(replies).toEqual([
        expect.objectContaining({ error: expect.objectContaining({ code: -32000 }) }),
      ]),
    );
    expect(view.send).not.toHaveBeenCalled();
  });

  it("accepts a send right after Enter picks the answer from the composer", async () => {
    using view = chatView();
    using pageReply = pageReplies();
    const { replies } = pageReply;
    using url = pageUrl(sendRequest("Answer A"), "oui-submit");
    const loaded = Promise.withResolvers<void>();
    await using screen = await render(
      <HtmlRenderDocument
        src={url.url}
        title="Oui"
        threadRef={threadRef}
        onLoad={() => loaded.resolve()}
      />,
    );
    await loaded.promise;
    const frame = screen.getByTitle("Oui").element() as HTMLIFrameElement;

    // As OuiNavControl does when Enter sends the page's answer; the composer keeps focus.
    using _clock = fixedClock();
    frame.dataset.ouiNavSubmitAt = String(FIXED_NOW);
    frame.contentWindow?.postMessage(
      { jsonrpc: "2.0", method: "oui/nav", params: { action: "submit" } },
      "*",
    );

    await vi.waitFor(() => expect(replies).toEqual([expect.objectContaining({ result: {} })]));
    expect(view.send).toHaveBeenCalledExactlyOnceWith("Answer A\n\n— зі сторінки page");
  });

  it("adds composed text on a new line after the draft", async () => {
    using view = chatView("Existing draft");
    using pageReply = pageReplies();
    const { replies } = pageReply;
    using url = pageUrl(composeRequest("From the page"), "click");
    await using screen = await render(
      <HtmlRenderDocument src={url.url} title="Compose" threadRef={threadRef} />,
    );

    await page.frameLocator(screen.getByTitle("Compose")).getByRole("button").click();

    await vi.waitFor(() => expect(replies).toEqual([expect.objectContaining({ result: {} })]));
    expect(view.state.prompt).toBe("Existing draft\nFrom the page");
    expect(view.send).not.toHaveBeenCalled();
  });

  it("refuses when no chat view shows the page's thread", async () => {
    using pageReply = pageReplies();
    const { replies } = pageReply;
    using url = pageUrl(sendRequest("Nowhere"), "click");
    await using screen = await render(
      <HtmlRenderDocument src={url.url} title="Lost" threadRef={threadRef} />,
    );

    await page.frameLocator(screen.getByTitle("Lost")).getByRole("button").click();

    await vi.waitFor(() =>
      expect(replies).toEqual([
        expect.objectContaining({
          error: { code: -32000, message: "This page's thread is not open." },
        }),
      ]),
    );
  });
});
