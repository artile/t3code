import { XIcon } from "lucide-react";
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
        "mx-auto mt-auto mb-0 max-h-[80dvh] w-full max-w-none flex-col overflow-hidden rounded-t-2xl border border-border bg-background p-0 text-foreground shadow-lg outline-none backdrop:bg-black/50 open:flex md:my-auto md:max-w-lg md:rounded-2xl",
        props.className,
      )}
    >
      <header className="flex shrink-0 items-center justify-between border-border border-b py-1 pr-1 pl-4">
        <h2 className="font-semibold text-sm">{props.title}</h2>
        <button
          type="button"
          aria-label="Закрити"
          onClick={props.onClose}
          className="flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-accent"
        >
          <XIcon className="size-4.5" />
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-2 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
        {props.children}
      </div>
    </dialog>
  );
}
