import { CheckIcon, XIcon } from "./hugeicons.tsx";
import { useId, useState } from "react";

import {
  DESK_APPROVAL_SCOPE_LABEL,
  type DeskApprovalBatch,
  type DeskApprovalOutcome,
  type DeskApprovalScope,
} from "./batchApprovals.ts";
import { cn } from "./cn.ts";
import { DESK_KIND, DeskBadge } from "./icons.tsx";
import { DeskButton } from "./primitives.tsx";
import { ageOf } from "./store.ts";
import type { DeskCard } from "./types.ts";

export interface BatchResolution {
  readonly cards: readonly DeskCard[];
  readonly outcome: DeskApprovalOutcome;
  readonly scope: DeskApprovalScope;
  readonly note?: string | undefined;
}

export interface BatchApprovalCardProps {
  readonly batch: DeskApprovalBatch;
  readonly now: number;
  /** Gets the ticked cards only; the others stay open. */
  readonly onResolveBatch: (resolution: BatchResolution) => void;
  readonly className?: string | undefined;
}

const FIELD =
  "h-9.5 min-w-0 rounded-(--desk-r-control) border border-(--desk-line-strong) bg-(--desk-surface) px-3 text-(--desk-ink) text-base transition-colors placeholder:text-(--desk-ink-3) focus:border-(--desk-accent) focus:outline-none md:text-sm pointer-coarse:h-11";

/** Render it with `key={batch.batchKey}`: the ticks belong to one batch. */
export function BatchApprovalCard({
  batch,
  now,
  onResolveBatch,
  className,
}: BatchApprovalCardProps) {
  const { cards, availableScopes } = batch;
  const headingId = useId();
  // A card that comes later starts without a tick: he may press before he sees it.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(cards.map((card) => card.key)),
  );
  const [wantedScope, setScope] = useState<DeskApprovalScope>("once");
  const [note, setNote] = useState("");
  const scope = availableScopes.includes(wantedScope) ? wantedScope : "once";
  const selected = cards.filter((card) => ticked.has(card.key));
  const allTicked = selected.length === cards.length;
  const noteBlocksApprove = !batch.approveTakesNote && note.trim() !== "";

  const toggle = (key: string) =>
    setTicked((before) => {
      const after = new Set(before);
      if (!after.delete(key)) after.add(key);
      return after;
    });
  const resolve = (outcome: DeskApprovalOutcome) => {
    if (selected.length === 0) return;
    onResolveBatch({ cards: selected, outcome, scope, note: note.trim() || undefined });
  };

  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "flex flex-col gap-3 rounded-(--desk-r-surface) border border-(--desk-line) bg-(--desk-surface) p-3.5 md:p-4",
        className,
      )}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-48">
          <h3
            id={headingId}
            className="wrap-anywhere font-medium text-(--desk-ink) text-[0.9375rem] leading-5 tracking-[-0.01em]"
          >
            {batch.label}
          </h3>
          <p className="mt-0.5 text-(--desk-ink-2) text-(length:--desk-text-ui) tabular-nums">
            {cards.length} однотипних схвалень · обрано {selected.length}
          </p>
        </div>
        <DeskButton
          variant="ghost"
          size="xs"
          onClick={() => setTicked(new Set(allTicked ? [] : cards.map((card) => card.key)))}
        >
          {allTicked ? "Зняти всі" : "Обрати всі"}
        </DeskButton>
      </header>

      <ul className="flex max-h-80 flex-col overflow-y-auto overscroll-contain rounded-[16px] border border-(--desk-line-subtle) bg-(--desk-subtle)/50 p-1">
        {cards.map((card) => (
          <li key={card.key}>
            <label className="flex min-h-9 cursor-pointer items-start gap-2.5 rounded-[12px] px-2.5 py-2 transition-colors hover:bg-(--desk-fill-hover) pointer-coarse:min-h-11">
              <input
                type="checkbox"
                checked={ticked.has(card.key)}
                onChange={() => toggle(card.key)}
                className="mt-0.5 size-4 shrink-0 accent-(--desk-accent)"
              />
              <span className="min-w-0 flex-1">
                <span className="wrap-anywhere block text-(--desk-ink) text-sm leading-snug">
                  {card.title}
                </span>
                {card.summary && card.summary !== card.title ? (
                  <span className="wrap-anywhere line-clamp-2 text-(--desk-ink-2) text-xs">
                    {card.summary}
                  </span>
                ) : null}
                <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-(--desk-ink-3) text-2xs">
                  <DeskBadge {...DESK_KIND[card.kind]} />
                  <span className="min-w-0 truncate">{card.threadTitle || card.label}</span>
                  <span className="shrink-0 tabular-nums">· {ageOf(card.createdAt, now)}</span>
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>

      <input
        type="text"
        aria-label="Коментар до всіх обраних"
        placeholder="Короткий коментар"
        value={note}
        maxLength={500}
        onChange={(event) => setNote(event.target.value)}
        className={cn(FIELD, "w-full")}
      />
      {noteBlocksApprove ? (
        <p role="status" className="text-(--desk-warn) text-(length:--desk-text-ui)">
          Дозвіл тут діє лише без коментаря. Прибери коментар або відхили.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <DeskButton
          variant="outline"
          disabled={selected.length === 0}
          onClick={() => resolve("reject")}
        >
          <XIcon /> Відхилити
        </DeskButton>
        <select
          aria-label="Межі дозволу"
          value={scope}
          disabled={availableScopes.length < 2}
          onChange={(event) => setScope(event.target.value as DeskApprovalScope)}
          className={cn(
            FIELD,
            "cursor-pointer disabled:cursor-default disabled:text-(--desk-ink-3) max-md:flex-1",
          )}
        >
          {availableScopes.map((option) => (
            <option key={option} value={option} className="bg-popover text-popover-foreground">
              {DESK_APPROVAL_SCOPE_LABEL[option]}
            </option>
          ))}
        </select>
        <DeskButton
          className="max-md:w-full"
          disabled={selected.length === 0 || noteBlocksApprove}
          onClick={() => resolve("approve")}
        >
          <CheckIcon /> Дозволити {selected.length}
        </DeskButton>
      </div>
    </section>
  );
}
