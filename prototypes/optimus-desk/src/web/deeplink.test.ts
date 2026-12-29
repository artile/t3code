import * as assert from "node:assert/strict";
import { describe, it } from "node:test";

import { promptLinkAppPath } from "../../../../packages/shared/src/promptLinks.ts";
import { t3ThreadHref } from "./deeplink.ts";

const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PIXEL_UA =
  "Mozilla/5.0 (Linux; Android 15; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.200 Mobile Safari/537.36";

describe("optimus-desk T3 deep links", () => {
  it("builds t3code:// links on macOS/desktop for both macmax and linked cosmobox threads", () => {
    const macLink = t3ThreadHref(
      "e7431f1f-45fb-4985-891f-d97d152fa9c1",
      "mcp:4afe8bbb-ee3e-4b59-903d-56cb91c929eb",
      MAC_UA,
    );
    assert.equal(
      macLink,
      "t3code://threads/e7431f1f-45fb-4985-891f-d97d152fa9c1/mcp%3A4afe8bbb-ee3e-4b59-903d-56cb91c929eb",
    );
    assert.equal(
      promptLinkAppPath(macLink!),
      "/e7431f1f-45fb-4985-891f-d97d152fa9c1/mcp%3A4afe8bbb-ee3e-4b59-903d-56cb91c929eb",
    );

    const boxLink = t3ThreadHref(
      "92e69d66-cdae-4e47-a04d-77514ecbcc79",
      "mcp:3c80fcc7-8b6c-48ba-a472-cc06161a1931",
      MAC_UA,
    );
    assert.equal(
      boxLink,
      "t3code://threads/92e69d66-cdae-4e47-a04d-77514ecbcc79/mcp%3A3c80fcc7-8b6c-48ba-a472-cc06161a1931",
    );
    assert.equal(
      promptLinkAppPath(boxLink!),
      "/92e69d66-cdae-4e47-a04d-77514ecbcc79/mcp%3A3c80fcc7-8b6c-48ba-a472-cc06161a1931",
    );
  });

  it("builds Android intent:// URI targeting com.t3tools.t3code on Pixel 6", () => {
    const androidLink = t3ThreadHref(
      "92e69d66-cdae-4e47-a04d-77514ecbcc79",
      "mcp:3c80fcc7-8b6c-48ba-a472-cc06161a1931",
      PIXEL_UA,
    );
    assert.equal(
      androidLink,
      "intent://threads/92e69d66-cdae-4e47-a04d-77514ecbcc79/mcp%3A3c80fcc7-8b6c-48ba-a472-cc06161a1931#Intent;scheme=t3code;package=com.t3tools.t3code;end",
    );
  });

  it("percent-encodes special characters and rejects empty ids", () => {
    assert.equal(t3ThreadHref("", "mcp:1", PIXEL_UA), null);
    assert.equal(t3ThreadHref("env-1", "   ", MAC_UA), null);
    const encoded = t3ThreadHref("env/1#x", "thread;end", PIXEL_UA);
    assert.equal(
      encoded,
      "intent://threads/env%2F1%23x/thread%3Bend#Intent;scheme=t3code;package=com.t3tools.t3code;end",
    );
  });
});
