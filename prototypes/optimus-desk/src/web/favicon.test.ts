import * as assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { formatFaviconCount, resetFaviconMemoForTest, syncFavicon } from "./favicon.ts";

describe("optimus-desk dynamic favicon", () => {
  beforeEach(() => {
    resetFaviconMemoForTest();
  });

  it("formats unread card counts cleanly and caps above 99", () => {
    assert.equal(formatFaviconCount(0), "");
    assert.equal(formatFaviconCount(-3), "");
    assert.equal(formatFaviconCount(Number.NaN), "");
    assert.equal(formatFaviconCount(1), "1");
    assert.equal(formatFaviconCount(7.9), "7");
    assert.equal(formatFaviconCount(99), "99");
    assert.equal(formatFaviconCount(142), "99+");
  });

  it("updates link[rel=icon] to an inline 64x64 PNG data URI, removes competing links, and memoizes updates", () => {
    let removed = false;
    let renderCalls = 0;
    const svgLink = {
      rel: "icon",
      type: "image/svg+xml",
      sizes: "any",
      href: "/favicon.svg?v=2",
      remove() {},
    };
    const pngLink = {
      rel: "icon",
      type: "image/png",
      sizes: "192x192",
      href: "/icon-192.png?v=2",
      remove() {
        removed = true;
      },
    };
    const fakeDoc = {
      head: {
        querySelectorAll: () => (removed ? [svgLink] : [svgLink, pngLink]),
        appendChild: () => {},
      },
      createElement: () => svgLink,
    } as unknown as Document;

    const fakeRender = (count: number) => {
      renderCalls += 1;
      return `data:image/png;base64,FAKE_${count}`;
    };

    syncFavicon(4, fakeDoc, fakeRender);
    assert.equal(removed, true);
    assert.equal(svgLink.type, "image/png");
    assert.equal(svgLink.sizes, "64x64");
    assert.equal(svgLink.href, "data:image/png;base64,FAKE_4");
    assert.equal(renderCalls, 1);

    // Same count is a no-op.
    syncFavicon(4, fakeDoc, fakeRender);
    assert.equal(renderCalls, 1);

    // Clearing back to 0 renders the clean unbadged PNG data URI (still inline, bypassing CF Access).
    syncFavicon(0, fakeDoc, fakeRender);
    assert.equal(svgLink.type, "image/png");
    assert.equal(svgLink.href, "data:image/png;base64,FAKE_0");
    assert.equal(renderCalls, 2);
  });

  it("falls back to static /favicon.svg?v=2 when canvas rendering is unavailable", () => {
    const link = {
      rel: "icon",
      type: "image/svg+xml",
      sizes: "",
      href: "",
      remove() {},
    };
    const fakeDoc = {
      head: {
        querySelectorAll: () => [link],
        appendChild: () => {},
      },
      createElement: () => link,
    } as unknown as Document;

    syncFavicon(2, fakeDoc, () => null);
    assert.equal(link.type, "image/svg+xml");
    assert.equal(link.sizes, "any");
    assert.equal(link.href, "/favicon.svg?v=2");
  });
});
