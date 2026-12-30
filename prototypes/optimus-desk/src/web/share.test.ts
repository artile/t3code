/// <reference types="node" />
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  extractShareToken,
  focusTextareaAtEnd,
  formatSharedDraft,
  hasShareError,
  inferSharedMimeType,
  mergeSharedDraft,
} from "./share.ts";

const { describe, it } = NodeTest;

describe("optimus-desk Web Share Target helpers", () => {
  it("deduplicates URL when Android apps (X, YouTube, Telegram) include it inside text and leaves a trailing space", () => {
    NodeAssert.equal(
      formatSharedDraft({
        title: "",
        text: "Цікавий тред https://x.com/user/status/123456",
        url: "https://x.com/user/status/123456",
      }),
      "Цікавий тред https://x.com/user/status/123456 ",
    );
    NodeAssert.equal(
      formatSharedDraft({
        title: "https://example.com/page/",
        text: "https://example.com/page",
        url: "https://example.com/page/",
      }),
      "https://example.com/page ",
    );
  });

  it("formats Chrome page share (title + url) cleanly with trailing space for immediate comment", () => {
    NodeAssert.equal(
      formatSharedDraft({
        title: "Cloudflare Access Docs",
        text: "",
        url: "https://developers.cloudflare.com/cloudflare-one/",
      }),
      "Cloudflare Access Docs\nhttps://developers.cloudflare.com/cloudflare-one/ ",
    );
  });

  it("drops title when text already starts with or contains title", () => {
    NodeAssert.equal(
      formatSharedDraft({
        title: "Breaking News",
        text: "Breaking News — full details here",
        url: "https://news.example.com/1",
      }),
      "Breaking News — full details here\nhttps://news.example.com/1 ",
    );
  });

  it("returns empty string for image-only shares and preserves existing unsent drafts", () => {
    NodeAssert.equal(formatSharedDraft({ title: "", text: "", url: "" }), "");
    NodeAssert.equal(mergeSharedDraft("Мій чернетка", ""), "Мій чернетка");
    NodeAssert.equal(
      mergeSharedDraft("Перевір ось це:", "https://example.com "),
      "Перевір ось це:\n\nhttps://example.com ",
    );
    NodeAssert.equal(mergeSharedDraft("   ", "https://example.com "), "https://example.com ");
  });

  it("focuses the composer field and places caret at the very end after the trailing space", () => {
    const calls: string[] = [];
    let range: [number, number] | null = null;
    const value = "https://x.com/tao/status/12345 ";
    const field = {
      value,
      scrollHeight: 180,
      scrollTop: 0,
      focus() {
        calls.push("focus");
      },
      setSelectionRange(start: number, end: number) {
        calls.push(`select:${start}:${end}`);
        range = [start, end];
      },
    };
    focusTextareaAtEnd(field);
    NodeAssert.deepEqual(calls, ["focus", `select:${value.length}:${value.length}`]);
    NodeAssert.deepEqual(range, [value.length, value.length]);
    NodeAssert.equal(field.scrollTop, 180);
  });

  it("extracts share tokens and share_error from both #chat? and ? URLs", () => {
    NodeAssert.equal(extractShareToken({ hash: "#chat?share=tok-123", search: "" }), "tok-123");
    NodeAssert.equal(extractShareToken({ hash: "#chat", search: "?share=tok-456" }), "tok-456");
    NodeAssert.equal(extractShareToken({ hash: "#cards", search: "" }), null);
    NodeAssert.equal(hasShareError({ hash: "#chat", search: "?share_error=1" }), true);
    NodeAssert.equal(hasShareError({ hash: "#chat?share_error=1", search: "" }), true);
    NodeAssert.equal(hasShareError({ hash: "#chat", search: "" }), false);
  });

  it("infers MIME types for shared files without mislabeling videos or docs as JPEG", () => {
    NodeAssert.equal(inferSharedMimeType("screen-20261230-174721.mp4", ""), "video/mp4");
    NodeAssert.equal(
      inferSharedMimeType("screen-20261230-174721.mp4", "application/octet-stream"),
      "video/mp4",
    );
    NodeAssert.equal(inferSharedMimeType("contract.pdf", ""), "application/pdf");
    NodeAssert.equal(inferSharedMimeType("unknown.xyz", ""), "application/octet-stream");
    NodeAssert.equal(
      inferSharedMimeType("clip.mov", "video/quicktime; codecs=h264"),
      "video/quicktime",
    );
  });
});
