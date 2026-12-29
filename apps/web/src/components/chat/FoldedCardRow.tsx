/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card rows are intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HtmlRenderCardAnswer, HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { CheckIcon, ChevronRightIcon } from "lucide-react";

import { cardStackAtom, cardStateIn, openCardStackAt } from "../../cosmos/cardStack";
import { cn } from "../../lib/utils";

/**
 * Fork: one of several cards of a turn. The first card of the turn shows its page; each further
 * question is one line here, and opens in Highlight mode while it waits.
 */
export function FoldedCardRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly htmlRender: HtmlRenderReference;
  readonly cardAnswer?: HtmlRenderCardAnswer | undefined;
  readonly onUnfold: () => void;
}) {
  const { threadRef, htmlRender, cardAnswer } = props;
  const state = useAtomValue(cardStackAtom, (stack) =>
    cardStateIn(stack, threadRef, htmlRender.attachmentId),
  );
  const closed = state === "closed";
  const urgent = htmlRender.card?.asks === "urgent";
  const answerPreview = closed ? cardAnswer?.preview : undefined;
  return (
    <button
      type="button"
      data-folded-card={state}
      data-thread-find-text
      data-thread-find-visual
      onClick={() =>
        closed ? props.onUnfold() : openCardStackAt(threadRef, htmlRender.attachmentId)
      }
      className="mx-1 flex w-[calc(100%-0.5rem)] min-w-0 flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted"
    >
      <span className="flex w-full min-w-0 items-center gap-2.5">
        {closed ? (
          <CheckIcon className="size-3.5 shrink-0 text-success" />
        ) : (
          <span
            className={cn(
              "mx-1 size-1.5 shrink-0 rounded-full",
              urgent ? "bg-destructive" : "bg-info",
            )}
          />
        )}
        <span className={cn("min-w-0 flex-1 truncate", closed && "text-muted-foreground")}>
          {htmlRender.title}
        </span>
        {urgent && !closed ? (
          <span className="shrink-0 text-destructive text-xs">Терміново</span>
        ) : null}
        <span className="flex shrink-0 items-center gap-0.5 text-muted-foreground text-xs">
          {closed ? "закрито" : state === "aside" ? "відкладено" : "відкрити"}
          <ChevronRightIcon className="size-3.5" />
        </span>
      </span>
      {answerPreview ? (
        <span
          data-folded-card-answer=""
          className="flex w-full min-w-0 items-baseline gap-1.5 ps-6 text-xs text-muted-foreground"
        >
          <span aria-hidden className="shrink-0 font-semibold text-success">
            ↳
          </span>
          <span className="min-w-0 flex-1 truncate">{answerPreview}</span>
        </span>
      ) : null}
    </button>
  );
}
