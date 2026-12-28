import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { latestCardReply } from "./cardFocus";

const card = {
  id: "card",
  kind: "html-render",
  htmlRender: { attachmentId: "a1", title: "Card", height: 200 },
} as unknown as TimelineEntry;
const message = (role: "user" | "assistant", text: string) =>
  ({ id: text, kind: "message", message: { role, text } }) as unknown as TimelineEntry;

describe("latestCardReply", () => {
  it("finds the card that is the whole last answer", () => {
    expect(latestCardReply([message("user", "go"), card, message("assistant", "↑")])).toMatchObject(
      {
        attachmentId: "a1",
      },
    );
  });

  it.each([
    ["the reader wrote after it", [card, message("assistant", "↑"), message("user", "next")]],
    ["the answer goes on in text", [card, message("assistant", "And also this.")]],
    ["the page is part of an answer that never closed with the arrow", [card]],
    ["there is no page", [message("user", "go"), message("assistant", "Done")]],
  ])("finds none when %s", (_name, entries) => {
    expect(latestCardReply(entries)).toBeNull();
  });
});
