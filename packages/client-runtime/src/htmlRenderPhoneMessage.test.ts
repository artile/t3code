import { HTML_RENDER_THREAD_MESSAGE_ERRORS } from "@t3tools/shared/htmlRender";
import { expect, it } from "vite-plus/test";

import { refusePhonePageMessage } from "./htmlRenderPhoneMessage.ts";

const { noReaderAction, otherCard } = HTML_RENDER_THREAD_MESSAGE_ERRORS;
const GATE = `gate--${"a1".repeat(16)}`;

it("takes a page's message only right after a touch, and only for the page itself", () => {
  const refuse = (touchedAt: number | null, name: string, now = 200_000) =>
    refusePhonePageMessage({
      text: `✓ Так\n\n— зі сторінки ${name}`,
      page: { attachmentId: "own-html", cardName: "own" },
      cards: { waiting: [{ id: "gate-html", name: GATE }], shown: [] },
      touchedAt,
      now,
    });
  expect(refuse(null, "own")).toBe(noReaderAction);
  expect(refuse(79_999, "own")).toBe(noReaderAction);
  expect(refuse(80_000, "own")).toBeUndefined();
  expect(refuse(199_000, GATE)).toBe(otherCard);
});
