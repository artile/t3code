/** Stands in the text for a pasted image: the first one is [IMG1]. */
export const imageToken = (number: number) => `[IMG${number}]`;
const TOKEN = /\[IMG(\d+)\]/g;

export interface TokenText {
  readonly text: string;
  readonly caret: number;
}

const tokensOf = (text: string, count: number) =>
  [...text.matchAll(TOKEN)]
    .map((match) => ({
      number: Number(match[1]),
      start: match.index,
      end: match.index + match[0].length,
    }))
    .filter(({ number }) => number >= 1 && number <= count);

/** Cuts pieces out of a text and keeps the caret at its place. */
function cut({ text, caret }: TokenText, pieces: ReadonlyArray<{ start: number; end: number }>) {
  let result = { text, caret };
  for (const { start, end } of [...pieces].sort((a, b) => b.start - a.start)) {
    result = {
      text: result.text.slice(0, start) + result.text.slice(end),
      caret: result.caret >= end ? result.caret - (end - start) : Math.min(result.caret, start),
    };
  }
  return result;
}

/** Gives the tokens after the removed images their new numbers. */
function renumber(input: TokenText, count: number, removed: ReadonlyArray<number>): TokenText {
  let { text, caret } = input;
  for (const { number, start, end } of tokensOf(text, count).toReversed()) {
    const next = imageToken(number - removed.filter((gone) => gone < number).length);
    text = text.slice(0, start) + next + text.slice(end);
    if (caret >= end) caret += next.length - (end - start);
  }
  return { text, caret };
}

/**
 * An edit that touches a token takes the whole token and its image. `before` had `count` images;
 * `removed` holds the numbers of those that go.
 */
export function editWithTokens(
  before: string,
  after: TokenText,
  count: number,
): TokenText & { readonly removed: ReadonlyArray<number> } {
  const max = Math.min(before.length, after.text.length);
  let start = 0;
  // The caret stands after the edit, so equal characters around it cannot shift the place.
  while (start < max && start < after.caret && before[start] === after.text[start]) start += 1;
  let tail = 0;
  while (
    tail < max - start &&
    before[before.length - 1 - tail] === after.text[after.text.length - 1 - tail]
  )
    tail += 1;
  const end = before.length - tail;
  const inserted = after.text.slice(start, after.text.length - tail);
  const touched = tokensOf(before, count).filter((token) =>
    start === end
      ? token.start < start && start < token.end
      : token.start < end && start < token.end,
  );
  if (touched.length === 0) return { ...after, removed: [] };
  const from = Math.min(start, ...touched.map((token) => token.start));
  const to = Math.max(end, ...touched.map((token) => token.end));
  const text = before.slice(0, from) + inserted + before.slice(to);
  const left = new Set(tokensOf(text, count).map(({ number }) => number));
  const removed = [...new Set(touched.map(({ number }) => number))].filter(
    (number) => !left.has(number),
  );
  return { ...renumber({ text, caret: from + inserted.length }, count, removed), removed };
}

/** The text without the token of an image that went another way. */
export function dropToken(input: TokenText, count: number, number: number): TokenText {
  const own = tokensOf(input.text, count).filter((token) => token.number === number);
  return renumber(cut(input, own), count, [number]);
}

/** A token at the caret for each image that has none yet. */
export function addMissingTokens({ text, caret }: TokenText, count: number): TokenText {
  const present = new Set(tokensOf(text, count).map(({ number }) => number));
  let result = { text, caret };
  for (let number = 1; number <= count; number += 1) {
    if (present.has(number)) continue;
    const before = result.text.slice(0, result.caret);
    const piece = `${before === "" || /\s$/.test(before) ? "" : " "}${imageToken(number)} `;
    result = {
      text: before + piece + result.text.slice(result.caret).replace(/^ /, ""),
      caret: result.caret + piece.length,
    };
  }
  return result;
}
