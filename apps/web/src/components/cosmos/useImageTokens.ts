import { useAtomValue } from "@effect/atom-react";
import { type RefObject, useEffectEvent, useLayoutEffect, useRef } from "react";

import { cardImagesAtom, dropCardImages, readCardImages } from "../../cosmos/cardImages";
import {
  addMissingTokens,
  dropToken,
  editWithTokens,
  type TokenText,
} from "../../cosmos/imageTokens";

const NONE: readonly { readonly id: string }[] = [];

/** Keeps the [IMG1] tokens of a text field and the images of its card in step, both ways. */
export function useImageTokens(input: {
  readonly cardKey: string;
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly fieldRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { cardKey, text, fieldRef } = input;
  const images = useAtomValue(cardImagesAtom).get(cardKey) ?? NONE;
  const known = useRef<readonly string[]>([]);
  const nextCaret = useRef<number | null>(null);

  const write = (next: TokenText) => {
    nextCaret.current = next.caret;
    input.onText(next.text);
  };
  const follow = useEffectEvent((ids: readonly string[]) => {
    const field = fieldRef.current;
    let next: TokenText = { text, caret: field?.selectionStart ?? text.length };
    let count = known.current.length;
    for (let index = count - 1; index >= 0; index -= 1) {
      if (ids.includes(known.current[index]!)) continue;
      next = dropToken(next, count, index + 1);
      count -= 1;
    }
    next = addMissingTokens(next, ids.length);
    known.current = ids;
    if (next.text !== text) write(next);
  });
  const ids = images.map((image) => image.id).join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- images come from pastes and drops outside this field
  useLayoutEffect(() => follow(ids === "" ? [] : ids.split("\n")), [ids]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the caret of the DOM field back after a rewritten value
  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    fieldRef.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });

  return (field: HTMLTextAreaElement) => {
    const after = { text: field.value, caret: field.selectionStart };
    const { removed, ...edited } = editWithTokens(text, after, known.current.length);
    if (edited.text === after.text) {
      input.onText(after.text);
      return;
    }
    write(edited);
    const gone = readCardImages(cardKey).filter((_, index) => removed.includes(index + 1));
    known.current = known.current.filter((_, index) => !removed.includes(index + 1));
    dropCardImages(cardKey, gone);
  };
}
