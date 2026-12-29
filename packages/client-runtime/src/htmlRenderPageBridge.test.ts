import { describe, expect, it } from "vite-plus/test";

import { type HtmlRenderPageHost, receiveHtmlRenderPageRequest } from "./htmlRenderPageBridge.ts";

const answer = {
  jsonrpc: "2.0",
  id: "oui-1",
  method: "ui/message",
  params: { role: "user", content: [{ type: "text", text: "✓ Так" }] },
};

function page(overrides: Partial<HtmlRenderPageHost>) {
  const replies: unknown[] = [];
  const host: HtmlRenderPageHost = {
    draftScope: "env:thread",
    page: { attachmentId: "own-html", cardName: "own" },
    cards: () => ({ waiting: [{ id: "other-html", name: "other" }], shown: [] }),
    touchedAt: { current: 1_000 },
    now: 1_500,
    send: async () => {},
    compose: undefined,
    openLink: () => {},
    reply: (message) => void replies.push(message),
    ...overrides,
  };
  return { replies, post: (data: unknown) => receiveHtmlRenderPageRequest(data, host) };
}

describe("receiveHtmlRenderPageRequest", () => {
  it("tells the page its answer is sent only once the send is safe", async () => {
    const saved = Promise.withResolvers<void>();
    const sent: string[] = [];
    const { post, replies } = page({
      send: (text) => {
        sent.push(text);
        return saved.promise;
      },
    });

    expect(post(answer)).toBe(true);
    expect(sent).toEqual(["✓ Так\n\n— зі сторінки own"]);
    expect(replies).toEqual([]);

    saved.resolve();
    await saved.promise;
    expect(replies).toEqual([{ jsonrpc: "2.0", id: "oui-1", result: {} }]);
  });

  it("answers with an error when it cannot send, so the page can use its server", async () => {
    const failed = page({ send: () => Promise.reject(new Error("Disk full")) });
    failed.post(answer);
    await Promise.resolve();
    await Promise.resolve();
    expect(failed.replies).toMatchObject([{ id: "oui-1", error: { message: "Disk full" } }]);

    const outside = page({ send: null });
    outside.post(answer);
    expect(outside.replies).toMatchObject([{ id: "oui-1", error: {} }]);
  });

  it("sends one message per touch, and none that signs for another card", () => {
    const sent: string[] = [];
    const send = async (text: string) => void sent.push(text);
    const touched = page({ send });
    touched.post(answer);
    touched.post(answer);
    expect(sent).toHaveLength(1);
    expect(touched.replies).toMatchObject([{ error: {} }]);

    const signed = {
      role: "user",
      content: [{ type: "text", text: "✓ Так\n\n— зі сторінки other" }],
    };
    const forged = page({ send });
    forged.post({ ...answer, params: signed });
    expect(sent).toHaveLength(1);
    expect(forged.replies).toMatchObject([{ error: {} }]);
  });

  it("does not let an untouched page write into the composer", () => {
    const written: string[] = [];
    const compose = (text: string) => written.push(text) > 0;
    const note = { jsonrpc: "2.0", id: 2, method: "t3/compose", params: { text: "note" } };
    page({ compose, touchedAt: { current: null } }).post(note);
    expect(written).toEqual([]);
    page({ compose }).post(note);
    expect(written).toEqual(["note"]);
  });

  it("gives a draft back only to pages of the same thread", () => {
    const draft = (method: string, value?: string) => ({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: { key: "card", value },
    });
    page({}).post(draft("oui/draft-set", "half an answer"));

    const same = page({});
    same.post(draft("oui/draft-get"));
    expect(same.replies).toMatchObject([{ result: { value: "half an answer" } }]);

    const other = page({ draftScope: "env:other" });
    other.post(draft("oui/draft-get"));
    expect(other.replies).toMatchObject([{ result: { value: null } }]);
  });

  it("leaves the WebView's other messages alone", () => {
    expect(page({}).post({ type: "t3-html-render-overflow", x: false, y: false })).toBe(false);
  });
});
