import type { ComponentProps } from "react";

import { cn } from "./cn.ts";

export type DeskButtonVariant = "default" | "outline" | "ghost" | "secondary";
export type DeskButtonSize = "default" | "sm" | "xs";

const VARIANT_CLASSES: Readonly<Record<DeskButtonVariant, string>> = {
  default: "bg-primary text-primary-foreground shadow-xs hover:bg-primary/90",
  outline: "border border-input bg-transparent text-foreground hover:bg-accent",
  ghost: "bg-transparent text-foreground hover:bg-accent",
  secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
};

const SIZE_CLASSES: Readonly<Record<DeskButtonSize, string>> = {
  default: "h-9 px-3.5 text-sm gap-1.5 [&_svg]:size-4",
  sm: "h-8 px-3 text-xs gap-1.5 [&_svg]:size-3.5",
  xs: "h-7 px-2 text-xs gap-1 [&_svg]:size-3.5",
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
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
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
        "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded border border-border bg-muted px-1 font-mono text-2xs text-muted-foreground leading-none",
        className,
      )}
      {...rest}
    />
  );
}
