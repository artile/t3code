import type { ComponentProps } from "react";

import { cn } from "./cn.ts";
import type { DeskCardKind } from "./types.ts";

export type DeskButtonVariant = "default" | "outline" | "ghost" | "secondary" | "destructive";
export type DeskButtonSize = "default" | "sm" | "xs";

const QUIET =
  "border-(--desk-line) bg-(--desk-surface) hover:border-(--desk-line-strong) hover:bg-(--desk-fill-hover)";

const VARIANT_CLASSES: Readonly<Record<DeskButtonVariant, string>> = {
  default:
    "border-(--desk-accent) bg-(--desk-accent) text-(--desk-on-accent) hover:border-(--desk-accent-hover) hover:bg-(--desk-accent-hover)",
  outline: `${QUIET} text-(--desk-ink)`,
  secondary: `${QUIET} text-(--desk-ink)`,
  ghost:
    "border-transparent bg-transparent text-(--desk-ink-2) hover:bg-(--desk-fill-hover) hover:text-(--desk-ink)",
  destructive: `${QUIET} text-(--desk-danger)`,
};

const SIZE_CLASSES: Readonly<Record<DeskButtonSize, string>> = {
  default: "h-9.5 rounded-[14px] px-4 text-(length:--desk-text-ui) gap-2 [&_svg]:size-4",
  sm: "h-8 rounded-[13px] px-3 text-(length:--desk-text-ui) gap-1.5 [&_svg]:size-3.5",
  xs: "h-7 rounded-[11px] px-2.5 text-xs gap-1.5 [&_svg]:size-3.5",
};

export interface DeskButtonProps extends ComponentProps<"button"> {
  readonly variant?: DeskButtonVariant;
  readonly size?: DeskButtonSize;
}

export function DeskButton({
  variant = "default",
  size = "default",
  type = "button",
  className,
  ...rest
}: DeskButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "desk-pressable inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap border font-medium disabled:pointer-events-none disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      )}
      {...rest}
    />
  );
}

export function DeskKbd({ className, ...rest }: ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[6px] border border-(--desk-line) bg-(--desk-subtle) px-1.5 font-medium font-mono text-(--desk-ink-3) text-2xs leading-none",
        className,
      )}
      {...rest}
    />
  );
}

export type DeskTone = DeskCardKind | "info";

/** A status in one or two words. Its colours come from `.desk-pill` in uiArc.css. */
export function DeskPill({
  tone,
  className,
  ...rest
}: ComponentProps<"span"> & { readonly tone?: DeskTone | undefined }) {
  return <span data-tone={tone} className={cn("desk-pill", className)} {...rest} />;
}

/** A tinted hairline panel over the card: a failed answer, an earlier decision. */
export function DeskNotice({
  tone,
  className,
  ...rest
}: ComponentProps<"div"> & {
  readonly tone?: "danger" | "warn" | "ok" | "info" | undefined;
}) {
  return <div data-tone={tone} className={cn("desk-notice", className)} {...rest} />;
}

/** Holds the front card; with `stacked` the next cards look out from under it. */
export function DeskCardDeck({
  stacked,
  className,
  ...rest
}: ComponentProps<"div"> & { readonly stacked: boolean }) {
  return <div data-stacked={stacked} className={cn("desk-card-deck", className)} {...rest} />;
}

export function DeskIconButton({ type = "button", className, ...rest }: ComponentProps<"button">) {
  return (
    <button
      type={type}
      className={cn(
        "desk-pressable flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-(--desk-r-control) text-(--desk-ink-2) hover:bg-(--desk-fill-hover) hover:text-(--desk-ink) disabled:cursor-default disabled:opacity-40 pointer-coarse:size-11",
        className,
      )}
      {...rest}
    />
  );
}
