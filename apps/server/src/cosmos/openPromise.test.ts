import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { openPromise } from "./openPromise.ts";

const at = (minute: number) => `2026-12-28T10:${String(minute).padStart(2, "0")}:00.000Z`;
const closing = (text: string, minute: number) => ({
  runId: `run-${minute}`,
  text,
  sentAt: at(minute),
});
const promise = (input: Partial<Parameters<typeof openPromise>[0]>) =>
  openPromise({
    closingMessages: [],
    lastPageAt: null,
    readerMessages: [],
    followed: false,
    zone: DateTime.zoneMakeNamedUnsafe("Europe/Kyiv"),
    ...input,
  });
const line = "⏳ Запустив 7 напрямів, повернуся з висновком.";

describe("openPromise", () => {
  it("is due 15 minutes later in an idle thread, and 3 hours later while T3 follows the work", () => {
    const closingMessages = [closing(line, 0)];

    expect(promise({ closingMessages })).toEqual({
      text: "Запустив 7 напрямів, повернуся з висновком.",
      createdAt: at(0),
      dueAt: at(15),
    });
    expect(promise({ closingMessages, followed: true })?.dueAt).toBe("2026-12-28T13:00:00.000Z");
  });

  it("takes the time the agent names, also on the next day", () => {
    // 10:00Z is noon in Kyiv.
    const due = (named: string) =>
      promise({ closingMessages: [closing(`⏳ до ${named} · Рахую витрати`, 0)] });

    expect(due("12:30")).toMatchObject({ text: "Рахую витрати", dueAt: at(30) });
    expect(due("07:00")?.dueAt).toBe("2026-12-29T05:00:00.000Z");
  });

  it("holds through a later run that ended with nothing, and through an answer to a card", () => {
    const open = promise({
      closingMessages: [closing("Задача завершилась.", 20), closing(line, 5)],
      readerMessages: [{ text: "✓ Так\n\n— зі сторінки door", sentAt: at(10) }],
    });

    expect(open?.createdAt).toBe(at(5));
  });

  it("ends with a page, or with a message the reader types", () => {
    const closingMessages = [closing(line, 5)];

    expect(promise({ closingMessages, lastPageAt: at(9) })).toBeNull();
    expect(promise({ closingMessages, lastPageAt: at(4) })).not.toBeNull();
    expect(
      promise({ closingMessages, readerMessages: [{ text: "Ну що?", sentAt: at(9) }] }),
    ).toBeNull();
  });

  it("does not take other closing messages for a promise", () => {
    expect(promise({ closingMessages: [closing("↑", 1), closing("⏳", 0)] })).toBeNull();
    expect(promise({ closingMessages: [closing("Готово. ⏳ не чекай", 1)] })).toBeNull();
  });
});
