import { describe, expect, it } from "vite-plus/test";

import { addMissingTokens, dropToken, editWithTokens } from "./imageTokens";

/** `|` marks the caret. */
const at = (marked: string) => ({ text: marked.replace("|", ""), caret: marked.indexOf("|") });
const mark = ({ text, caret }: { text: string; caret: number }) =>
  `${text.slice(0, caret)}|${text.slice(caret)}`;

describe("editWithTokens", () => {
  it.each([
    ["Backspace after the token", "a [IMG1] b", "a [IMG1| b", "a | b", [1]],
    ["Delete before the token", "a [IMG1] b", "a |IMG1] b", "a | b", [1]],
    ["a character lost in the middle", "a [IMG1] b", "a [IM|1] b", "a | b", [1]],
    ["a letter typed inside", "a [IMG1] b", "a [IMx|G1] b", "a x| b", [1]],
    [
      "the first of two, so the second takes its number",
      "[IMG1] [IMG2]",
      "[IMG1| [IMG2]",
      "| [IMG1]",
      [1],
    ],
    ["two side by side", "[IMG1][IMG2]", "[IMG1][IMG2|", "[IMG1]|", [2]],
    ["all the text", "a [IMG1] [IMG2]", "|", "|", [1, 2]],
    ["a selection over half of a token", "one [IMG1] two", "one [I|wo", "one |wo", [1]],
  ])("takes the whole token on %s", (_name, before, after, expected, removed) => {
    const result = editWithTokens(before, at(after), 2);

    expect(mark(result)).toBe(expected);
    expect(result.removed).toEqual(removed);
  });

  it("leaves tokens alone when the edit is beside them", () => {
    expect(mark(editWithTokens("a [IMG1] b", at("ab| [IMG1] b"), 1))).toBe("ab| [IMG1] b");
    expect(mark(editWithTokens("[IMG1]", at("[IMG1]!|"), 1))).toBe("[IMG1]!|");
    expect(editWithTokens("[IMG1]", at("x|[IMG1]"), 1).removed).toEqual([]);
  });

  it("leaves text that only looks like a token", () => {
    expect(mark(editWithTokens("[IMG7]", at("[IMG7|"), 1))).toBe("[IMG7|");
  });
});

describe("addMissingTokens", () => {
  it.each([
    ["|", 1, "[IMG1] |"],
    ["look|", 1, "look [IMG1] |"],
    ["look | here", 2, "look [IMG1] [IMG2] |here"],
    ["[IMG1] and |", 2, "[IMG1] and [IMG2] |"],
  ])("puts a token at the caret of %s", (before, count, expected) => {
    expect(mark(addMissingTokens(at(before), count))).toBe(expected);
  });
});

describe("dropToken", () => {
  it("cuts the token of an image removed from the strip", () => {
    expect(mark(dropToken(at("a [IMG1] b [IMG2]|"), 2, 1))).toBe("a  b [IMG1]|");
  });
});
