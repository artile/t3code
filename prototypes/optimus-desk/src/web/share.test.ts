import * as assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractShareToken, formatSharedDraft, mergeSharedDraft } from "./share.ts";

describe("optimus-desk Web Share Target helpers", () => {
  it("deduplicates URL when Android apps (X, YouTube, Telegram) include it inside text", () => {
    assert.equal(
      formatSharedDraft({
        title: "",
        text: "Цікавий тред https://x.com/user/status/123456",
        url: "https://x.com/user/status/123456",
      }),
      "Цікавий тред https://x.com/user/status/123456\n",
    );
    assert.equal(
      formatSharedDraft({
        title: "https://example.com/page/",
        text: "https://example.com/page",
        url: "https://example.com/page/",
      }),
      "https://example.com/page\n",
    );
  });

  it("formats Chrome page share (title + url) cleanly with trailing newline for comment", () => {
    assert.equal(
      formatSharedDraft({
        title: "Cloudflare Access Docs",
        text: "",
        url: "https://developers.cloudflare.com/cloudflare-one/",
      }),
      "Cloudflare Access Docs\nhttps://developers.cloudflare.com/cloudflare-one/\n",
    );
  });

  it("drops title when text already starts with or contains title", () => {
    assert.equal(
      formatSharedDraft({
        title: "Breaking News",
        text: "Breaking News — full details here",
        url: "https://news.example.com/1",
      }),
      "Breaking News — full details here\nhttps://news.example.com/1\n",
    );
  });

  it("returns empty string for image-only shares and preserves existing unsent drafts", () => {
    assert.equal(formatSharedDraft({ title: "", text: "", url: "" }), "");
    assert.equal(mergeSharedDraft("Мій чернетка", ""), "Мій чернетка");
    assert.equal(
      mergeSharedDraft("Перевір ось це:", "https://example.com\n"),
      "Перевір ось це:\n\nhttps://example.com\n",
    );
    assert.equal(mergeSharedDraft("   ", "https://example.com\n"), "https://example.com\n");
  });

  it("extracts share tokens from both #chat?share= and ?share=#chat URLs", () => {
    assert.equal(extractShareToken({ hash: "#chat?share=tok-123", search: "" }), "tok-123");
    assert.equal(extractShareToken({ hash: "#chat", search: "?share=tok-456" }), "tok-456");
    assert.equal(extractShareToken({ hash: "#cards", search: "" }), null);
  });
});
