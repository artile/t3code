import * as assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import {
  buildFaviconSvg,
  formatFaviconCount,
  resetFaviconMemoForTest,
  syncFavicon,
} from "./favicon.ts";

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

  it("builds unbadged SVG at 0 and scales pill geometry cleanly for 1, 2, and 3+ digits", () => {
    const empty = buildFaviconSvg(0);
    assert.ok(empty.includes('viewBox="0 0 100 100"'));
    assert.ok(!empty.includes("<text"));

    const one = buildFaviconSvg(3);
    assert.ok(one.includes(">3</text>"));
    assert.ok(one.includes('fill="#2563eb"'));

    const two = buildFaviconSvg(18);
    assert.ok(two.includes(">18</text>"));

    const cap = buildFaviconSvg(120);
    assert.ok(cap.includes(">99+</text>"));
  });

  it("updates the primary SVG icon link, removes competing PNG links, and resets cleanly at 0", () => {
    let removed = false;
    const svgLink = {
      rel: "icon",
      type: "image/svg+xml",
      sizes: "",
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
    const links = [svgLink, pngLink];
    const fakeDoc = {
      head: {
        querySelectorAll: () => (removed ? [svgLink] : links),
        appendChild: () => {},
      },
      createElement: () => svgLink,
    } as unknown as Document;

    syncFavicon(4, fakeDoc);
    assert.equal(removed, true);
    assert.equal(svgLink.type, "image/svg+xml");
    assert.equal(svgLink.sizes, "any");
    assert.ok(svgLink.href.startsWith("data:image/svg+xml,"));
    assert.ok(decodeURIComponent(svgLink.href).includes(">4</text>"));

    // Reset back to static SVG when queue clears.
    syncFavicon(0, fakeDoc);
    assert.equal(svgLink.href, "/favicon.svg?v=2");
  });
});
