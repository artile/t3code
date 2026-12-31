/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card stack is intentionally authored in Ukrainian */
import { DeskPill, DeskTierIcon, deskTierLabel } from "@t3tools/optimus-desk-ui";
import { effectiveTierOf, type CardTier } from "@t3tools/shared/cardPriority";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cn } from "../../lib/utils";

type Placement = "top-end" | "bottom-start" | "bottom-end";

interface PopoverCoords {
  readonly top?: number;
  readonly bottom?: number;
  readonly left?: number;
  readonly right?: number;
}

function measurePopover(rect: DOMRect, placement: Placement): PopoverCoords {
  const gap = 6;
  const edge = 8;
  if (placement === "top-end") {
    return {
      bottom: Math.max(edge, window.innerHeight - rect.top + gap),
      right: Math.max(edge, window.innerWidth - rect.right),
    };
  }
  if (placement === "bottom-end") {
    return {
      top: Math.max(edge, rect.bottom + gap),
      right: Math.max(edge, window.innerWidth - rect.right),
    };
  }
  return {
    top: Math.max(edge, rect.bottom + gap),
    left: Math.max(edge, rect.left),
  };
}

export function CardMetadata(props: {
  readonly cardId?: string | undefined;
  readonly ticketId?: string | undefined;
  readonly tier?: CardTier | undefined;
  readonly tierOverride?: CardTier | undefined;
  readonly placement?: Placement | undefined;
  readonly className?: string | undefined;
}) {
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const tier = effectiveTierOf(props);
  const label = deskTierLabel(tier);
  const hasDetails = Boolean(props.cardId || props.ticketId);
  const placement = props.placement ?? "bottom-start";
  const open = coords !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listeners dismiss the portaled details popover on outside click, Escape, scroll, or resize
  useEffect(() => {
    if (!open) return;
    const close = () => setCoords(null);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!buttonRef.current?.contains(target) && !popoverRef.current?.contains(target)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        buttonRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);

  if (!hasDetails) {
    return (
      <span
        className={cn("inline-flex shrink-0 items-center text-(--desk-ink-3)", props.className)}
      >
        <DeskTierIcon tier={tier} className="size-3.5" />
      </span>
    );
  }

  const summary = [label, props.cardId, props.ticketId].filter(Boolean).join(" · ");
  const toggle = () => {
    if (open) {
      setCoords(null);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setCoords(measurePopover(rect, placement));
  };

  return (
    <span className={cn("inline-flex shrink-0 items-center", props.className)}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Деталі картки · ${summary}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={toggle}
        className={cn(
          "inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-(--desk-ink-3) transition-colors hover:bg-(--desk-subtle) hover:text-(--desk-ink)",
          open && "bg-(--desk-subtle) text-(--desk-ink)",
        )}
      >
        <DeskTierIcon tier={tier} decorative className="size-3.5" />
      </button>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div data-desk-surface="">
              <div
                ref={popoverRef}
                role="dialog"
                aria-label="Деталі картки"
                data-card-metadata-open=""
                style={coords}
                className="fixed z-60 flex min-w-44 flex-col gap-2 rounded-2xl border border-(--desk-line) bg-(--desk-raised) p-2.5 text-(--desk-ink) text-xs shadow-(--desk-shadow-raised)"
              >
                <div className="flex items-center gap-1.5 text-(--desk-ink-2)">
                  <DeskTierIcon tier={tier} decorative className="size-3.5 text-(--desk-ink-3)" />
                  <span className="font-medium text-(--desk-ink)">{label}</span>
                </div>
                {props.cardId ? (
                  <div className="flex items-center justify-between gap-3 text-(--desk-ink-3)">
                    <span>Картка</span>
                    <span className="font-mono text-(--desk-ink-2) tabular-nums">
                      {props.cardId}
                    </span>
                  </div>
                ) : null}
                {props.ticketId ? (
                  <div className="flex items-center justify-between gap-3 text-(--desk-ink-3)">
                    <span>Задача</span>
                    <a
                      href={`https://cosmos.warmdevs.com/task/${encodeURIComponent(props.ticketId)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-full focus-visible:outline-2"
                    >
                      <DeskPill tone="info" className="hover:underline">
                        {props.ticketId}
                      </DeskPill>
                    </a>
                  </div>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
