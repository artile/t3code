/* oxlint-disable t3code/no-untranslated-copy -- Fork: OUI cards are authored in Ukrainian */
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { useRef } from "react";

import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { requestCardFocus } from "./cardFocus";
import { useCardPosition } from "./cardQueue";
import { HtmlRenderFrame } from "./HtmlRenderFrame";

/**
 * Fork: the thread's last card in a popup over its chat. OuiNavControl drives it from the keyboard.
 * Without a card yet, it holds the place while the next thread loads.
 */
export function CardFocusOverlay(props: {
  readonly card: HtmlRenderReference | null;
  readonly threadRef: ScopedThreadRef;
  readonly threadKey: string;
  readonly threadTitle: string;
  readonly onLeave: () => void;
}) {
  const { place, total } = useCardPosition(props.threadKey);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const focusInput = (input: HTMLTextAreaElement | null) => input?.focus({ preventScroll: true });
  const otherCards = total > (place > 0 ? 1 : 0);
  return (
    <section
      data-oui-focus
      aria-label={props.card?.title ?? props.threadTitle}
      className="absolute inset-0 z-50 scrollbar-gutter-both overflow-y-auto overscroll-contain bg-background/70 backdrop-blur-xs"
      onClick={(event) => {
        if (!(event.target instanceof HTMLElement)) return;
        if (event.target.closest("[data-oui-focus-panel]") === null) props.onLeave();
        else if (!event.target.closest("button")) focusInput(inputRef.current);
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
      <div className="mx-auto flex min-h-full w-full max-w-[calc(var(--html-preview-max-width)+3.5rem)] flex-col px-3 py-8 sm:px-5">
        <div
          data-oui-focus-panel
          className="my-auto rounded-2xl border border-border bg-background p-3 shadow-2xl"
        >
          <div className="flex items-center gap-2 px-1 pb-2 text-muted-foreground text-xs">
            <span className="min-w-0 flex-1 truncate">{props.threadTitle}</span>
            {place > 0 ? (
              <span className="shrink-0 tabular-nums">
                {place} з {total}
              </span>
            ) : null}
          </div>
          {props.card ? (
            <HtmlRenderFrame
              key={props.card.attachmentId}
              environmentId={props.threadRef.environmentId}
              htmlRender={props.card}
              threadRef={props.threadRef}
            />
          ) : (
            <div className="h-72" aria-busy />
          )}
          <div className="flex items-center gap-1 pt-2">
            {otherCards ? (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => requestCardFocus({ type: "step", step: -1 })}
                >
                  <Kbd>←</Kbd> Попередня
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => requestCardFocus({ type: "step", step: 1 })}
                >
                  Наступна <Kbd>→</Kbd>
                </Button>
              </>
            ) : null}
            <Button variant="ghost" size="xs" className="ms-auto" onClick={props.onLeave}>
              Вийти в чат <Kbd>Esc</Kbd>
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
