import { XIcon } from "./hugeicons.tsx";
import { type ReactNode, useEffect, useRef } from "react";

import { cn } from "./cn.ts";

export function Sheet(props: {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { open } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes the native modal <dialog> open state
  useEffect(() => {
    const dialog = ref.current;
    if (!open || dialog === null) return;
    dialog.showModal();
    dialog.focus();
    return () => dialog.close();
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label={props.title}
      onClose={props.onClose}
      onClick={(event) => {
        if (event.target === ref.current) props.onClose();
      }}
      className={cn(
        "desk-sheet mx-auto mt-auto mb-0 max-h-[80dvh] w-full max-w-none flex-col overflow-hidden rounded-t-(--desk-r-surface) border border-(--desk-line) bg-(--desk-raised) p-0 text-(--desk-ink) shadow-(--desk-shadow-floating) outline-none backdrop:bg-[var(--desk-scrim,rgb(0_0_0/0.4))] open:flex max-md:border-b-0 md:my-auto md:max-w-lg md:rounded-(--desk-r-surface)",
        props.className,
      )}
    >
      <span
        aria-hidden="true"
        className="mx-auto mt-2 h-[5px] w-9 shrink-0 rounded-full bg-(--desk-line-strong) md:hidden"
      />
      <header className="flex shrink-0 items-center justify-between py-1.5 pr-2 pl-5 md:py-2.5 md:pr-3">
        <h2 className="font-medium text-[0.9375rem] leading-5 tracking-[-0.01em]">{props.title}</h2>
        <button
          type="button"
          aria-label="Закрити"
          onClick={props.onClose}
          className="desk-pressable flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-(--desk-ink-2) hover:bg-(--desk-fill-hover) hover:text-(--desk-ink) pointer-coarse:size-11"
        >
          <XIcon className="size-4" />
        </button>
      </header>
      <div
        data-desk-scroller
        className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain px-3 pt-1 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]"
      >
        {props.children}
      </div>
    </dialog>
  );
}
