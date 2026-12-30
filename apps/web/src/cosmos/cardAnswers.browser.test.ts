import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { describe, expect, it, vi } from "vite-plus/test";

import { ouiDraftFor, signOuiDraft } from "../lib/ouiDrafts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  answerCard,
  type CardAnswer,
  isCardAnswered,
  sendToOptimus,
  writeOptimusText,
} from "./cardAnswers";
import { addCardImages, putCardImages, readCardImages } from "./cardImages";
import { failedAnswersAtom, failedMessagesAtom, OPTIMUS_KEY, optimusTextAtom } from "./cardStack";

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

  it("says whether a page wrote the answer", () => {
    const fromPage: unknown[] = [];
    const send = async (answer: CardAnswer) => {
      fromPage.push(answer.fromPage);
      return "sent" as const;
    };
    answerCard(card("own-html"), "✓ Yes\n\n— зі сторінки own", turn, send);
    answerCard({ ...card("req:1"), cardId: null }, "✓ Yes", turn, send);
    return vi.waitFor(() => expect(fromPage).toEqual([true, false]));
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

describe("a card shown again under its name", () => {
  it("is not answered by an answer to the question before it", async () => {
    localStorage.clear();
    const draft = "t3:oui-draft:local:thread:oui-draft:x:plan.oui";
    const other = "t3:oui-draft:local:thread:oui-draft:x:other.oui";
    localStorage.setItem(draft, "picks");
    localStorage.setItem(other, "picks");
    const sent: string[] = [];
    const send = async ({ text }: CardAnswer) => (sent.push(text), "sent" as const);
    answerCard(card("v1-html"), "✓ Yes\n\n— зі сторінки plan", turn, send, "Costs $& a\nday?");

    await vi.waitFor(() => expect(kept()).toHaveLength(0));
    expect(sent).toEqual(["✓ Yes\n\n— зі сторінки plan (попередня версія: «Costs $& a day?»)"]);
    expect(localStorage.getItem(draft)).toBeNull();
    expect(localStorage.getItem(other)).toBe("picks");
  });

  it("takes the words of the draft, and its ticks only on the page they were made on", () => {
    const saved = signOuiDraft(JSON.stringify({ cb: [1], rb: [], free: "half" }), "v1-html");
    expect(JSON.parse(ouiDraftFor(saved, "v1-html"))).toMatchObject({ cb: [1], free: "half" });
    expect(JSON.parse(ouiDraftFor(saved, "v2-html"))).toMatchObject({ cb: [], free: "half" });
  });
});

describe("sendToOptimus", () => {
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("optimus") };

  it("empties the field at once and keeps the order when the first message has to try again", async () => {
    localStorage.clear();
    const arrived: string[] = [];
    let attempts = 0;
    const send = async ({ text }: CardAnswer) => {
      if (text === "first" && ++attempts === 1) return "again" as const;
      arrived.push(text);
      return "sent" as const;
    };
    for (const text of ["first", "second"]) {
      writeOptimusText(text);
      sendToOptimus(thread, turn, send);
      expect(appAtomRegistry.get(optimusTextAtom)).toBe("");
    }
    expect(kept()).toHaveLength(2);

    await vi.waitFor(() => expect(kept()).toHaveLength(0), 3_000);
    expect(arrived).toEqual(["first", "second"]);
  });

  it("brings a refused message back with its images, once the field is free", async () => {
    localStorage.clear();
    const png = await (
      await fetch(
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      )
    ).blob();
    writeOptimusText("look [IMG1]");
    await addCardImages(OPTIMUS_KEY, [new File([png], "a.png", { type: "image/png" })]);
    sendToOptimus(thread, turn, async () => "refused");
    expect(readCardImages(OPTIMUS_KEY)).toHaveLength(0);
    writeOptimusText("something new");

    await vi.waitFor(() => expect(appAtomRegistry.get(failedMessagesAtom).next).toHaveLength(1));
    expect(appAtomRegistry.get(optimusTextAtom)).toBe("something new");
    writeOptimusText("");
    await vi.waitFor(() => expect(readCardImages(OPTIMUS_KEY)).toHaveLength(1));
    expect(appAtomRegistry.get(optimusTextAtom)).toBe("look [IMG1]");

    sendToOptimus(thread, turn, async () => "sent");
    await vi.waitFor(() => expect(kept()).toHaveLength(0));
    expect(appAtomRegistry.get(failedMessagesAtom).inField).toBeNull();
  });

  it("sends uploaded file attachments to Optimus with a file fallback text when no caption is typed", async () => {
    localStorage.clear();
    const sent: Array<{ text: string; attachments: readonly unknown[] }> = [];
    putCardImages(OPTIMUS_KEY, [
      {
        type: "file",
        id: ChatAttachmentId.make("pending-00000000-0000-4000-8000-000000000001-mp4"),
        name: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1234,
      },
    ]);
    writeOptimusText("");
    sendToOptimus(thread, turn, async (answer, attachments) => {
      sent.push({ text: answer.text, attachments });
      return "sent";
    });
    await vi.waitFor(() => expect(kept()).toHaveLength(0), 3_000);
    expect(sent).toEqual([
      {
        text: "Дивись вкладення.",
        attachments: [
          {
            type: "file",
            id: "pending-00000000-0000-4000-8000-000000000001-mp4",
            name: "demo.mp4",
            mimeType: "video/mp4",
            sizeBytes: 1234,
          },
        ],
      },
    ]);
  });
});
