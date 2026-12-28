import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import { selectLastCardReply } from "./cardFocus";

const row = (item: object) => ({ item }) as unknown as ThreadStructureVisibleTurnItem;
const user = row({ id: "u", type: "user_message" });
const reply = row({ id: "r", type: "assistant_message" });
const checkpoint = row({ id: "c", type: "checkpoint" });
const card = row({
  id: "card",
  type: "dynamic_tool",
  status: "completed",
  toolName: "mcp__t3-code__html_render",
  output: JSON.stringify({ htmlRender: { attachmentId: "a1", title: "Card", height: 200 } }),
});

describe("selectLastCardReply", () => {
  it("finds the page and its closing message past later work rows", () => {
    expect(selectLastCardReply([user, card, reply, checkpoint])).toMatchObject({
      card: { attachmentId: "a1", title: "Card" },
      sentinelItemId: "r",
    });
  });

  it.each([
    ["the reader wrote after it", [card, reply, user]],
    ["more than one message follows it", [card, reply, reply]],
    ["no message closes the answer", [user, card]],
    ["there is no page", [user, reply]],
  ])("finds none when %s", (_name, rows) => {
    expect(selectLastCardReply(rows)).toBeNull();
  });
});
