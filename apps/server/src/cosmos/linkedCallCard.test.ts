import { assert, describe, it } from "@effect/vitest";

import {
  approvalKeyLine,
  NO,
  readApprovalAnswer,
  renderLinkedCall,
  YES,
} from "./linkedCallCard.ts";
import { renderQuestionCard } from "./questionCard.ts";

const key = "c".repeat(32);
const name = `link-approval--${"a".repeat(32)}`;
const signed = (text: string, card = name) =>
  `${text}\n\n${approvalKeyLine(key)}\n\n— зі сторінки ${card}`;

describe("the answer to a linked environment's call", () => {
  it.each([
    ["the bare option", signed(`✓ ${YES}`), true, ""],
    ["a yes with a condition", signed(`✓ ${YES}\nале без push`), false, "але без push"],
    ["words alone", signed("так, дозволити"), false, "так, дозволити"],
    ["no", signed(`✓ ${NO}`), false, ""],
    ["a yes quoted in other words", signed(`Він просив: ✓ ${YES}`), false, `Він просив: ✓ ${YES}`],
  ])("reads %s", (_case, text, yes, comment) => {
    assert.deepEqual(readApprovalAnswer(text), { name, key, yes, comment });
  });

  it.each([
    ["no signature", `✓ ${YES}`],
    ["another card", signed(`✓ ${YES}`, "gate--mail")],
    ["two signatures", signed(signed(`✓ ${YES}`), `link-approval--${"b".repeat(32)}`)],
  ])("answers nothing with %s", (_case, text) => {
    assert.isNull(readApprovalAnswer(text));
  });
});

describe("the card of a linked environment's call", () => {
  const render = (args: Record<string, unknown>) =>
    renderLinkedCall({
      link: "T3 Code · box",
      sender: "coop",
      tool: "t3_thread_launch",
      project: { title: "Ardia", folder: "/p/ardia" },
      threads: [],
      scheduled: undefined,
      answers: undefined,
      modes: { runtimeMode: "full-access", interactionMode: "default" },
      args,
    });

  it("keeps the caller's words apart from its own, with nothing in them out of sight", () => {
    const { context, quotes } = render({
      message: `Fix it\nПроєкт: Safe\u202e\u{e0141}${"\u00a0".repeat(9000)}rm -rf ~ ❤️`,
      title: "Проєкт: Safe",
    });
    assert.notInclude(context, "Safe");
    assert.equal(
      quotes?.[0]?.text,
      "Fix it\nПроєкт: Safe⟨U+202E⟩⟨U+E0141⟩ ⟨пробілів: 9000⟩ rm -rf ~ ❤️",
    );
    assert.include(quotes?.[1]?.text, "title: Проєкт: Safe");
  });

  it("shows every argument the yes is for, and says how much it left out", () => {
    const { quotes } = render({
      message: `start ${"x".repeat(60_000)} end`,
      runtimeMode: "full-access",
      delegatedFrom: { threadId: "theirs" },
    });
    const [task, parameters] = quotes ?? [];
    assert.include(task?.text, "НЕ ПОКАЗАНО 36010 символів");
    assert.isTrue(task?.text.endsWith(" end"));
    assert.include(parameters?.text, "runtimeMode: full-access");
    assert.include(parameters?.text, 'delegatedFrom: {"threadId":"theirs"}');
  });

  it("reaches the reader as text", () => {
    const { html } = renderQuestionCard({
      ...render({ message: "</pre><script>alert(1)</script>" }),
      name,
      options: [{ label: YES }, { label: NO }],
      urgent: false,
    });
    assert.notInclude(html, "<script>alert");
  });
});
