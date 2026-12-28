import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { answerCard, type CardAnswer, isCardAnswered } from "./cardAnswers";
import { failedAnswersAtom } from "./cardStack";

const card = (cardId: string) => ({
  key: `local:thread:${cardId}`,
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("thread"),
  label: "Thread",
  cardId,
});
const turn = { runtimeMode: "full-access", interactionMode: "default" } as const;
const kept = () => Object.keys(localStorage).filter((key) => key.startsWith("t3:card-answer:"));

describe("answerCard", () => {
  it("sends again under the same command id when the connection was lost", async () => {
    const item = card("door-html");
    const commandIds: string[] = [];
    answerCard(item, "✓ Yes", turn, async (answer: CardAnswer) => {
      commandIds.push(answer.commandId);
      return commandIds.length === 1 ? "again" : "sent";
    });
    expect(isCardAnswered(item.key)).toBe(true);
    expect(kept()).toHaveLength(1);

    await vi.waitFor(() => expect(kept()).toHaveLength(0), 3_000);
    expect(commandIds).toHaveLength(2);
    expect(new Set(commandIds).size).toBe(1);
    expect(isCardAnswered(item.key)).toBe(true);
  });

  it("brings the card back with its picks when the server refuses the answer", async () => {
    const item = card("bot-html");
    const draft = "t3:oui-draft:local:thread:oui-draft:x:bot.oui";
    localStorage.setItem(draft, "picks");
    answerCard(item, "✓ Yes\n\n— зі сторінки bot", turn, async () => "refused");
    expect(localStorage.getItem(draft)).toBeNull();

    await vi.waitFor(() => expect(isCardAnswered(item.key)).toBe(false), 3_000);
    expect(localStorage.getItem(draft)).toBe("picks");
    expect(appAtomRegistry.get(failedAnswersAtom).get(item.key)?.text).toContain("✓ Yes");
  });
});
