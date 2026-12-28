/* oxlint-disable t3code/no-untranslated-copy -- Fork: OUI cards are authored in Ukrainian */
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { useRef } from "react";

import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { HtmlRenderFrame } from "./HtmlRenderFrame";

/** Fork: the thread's last card in front of its chat. OuiNavControl drives it from the keyboard. */
export function CardFocusOverlay(props: {
  readonly card: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef;
  readonly onLeave: () => void;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const focusInput = (input: HTMLTextAreaElement | null) => input?.focus({ preventScroll: true });
  return (
    <section
      data-oui-focus
      aria-label={props.card.title}
      className="absolute inset-0 z-30 scrollbar-gutter-both overflow-y-auto overscroll-contain bg-background"
      onClick={(event) => {
        if (event.target instanceof HTMLElement && !event.target.closest("button"))
          focusInput(inputRef.current);
      }}
    >
      {/* Holds focus while the reader uses card keys. Typed, pasted or dictated text goes from
          here to the card's comment field (see OuiNavControl). */}
      <textarea
        ref={(input) => {
          inputRef.current = input;
          focusInput(input);
        }}
        data-oui-focus-input
        aria-label="Коментар до картки"
        className="pointer-events-none fixed size-px resize-none opacity-0"
      />
      <div className="mx-auto w-full max-w-(--html-preview-max-width) px-3 pt-4 pb-6 sm:px-5">
        <HtmlRenderFrame
          environmentId={props.threadRef.environmentId}
          htmlRender={props.card}
          threadRef={props.threadRef}
        />
        <div className="mt-2 flex justify-end">
          <Button variant="ghost" size="xs" onClick={() => props.onLeave()}>
            Чат <Kbd>Esc</Kbd>
          </Button>
        </div>
      </div>
    </section>
  );
}
