// oxlint-disable effecttsgo/global-timers -- a plain page, with no Effect runtime
import { XIcon } from "lucide-react";
import { useEffect } from "react";

import { cn } from "./cn.ts";
import { createStore, useStore } from "./store.ts";

interface Toast {
  readonly id: number;
  readonly text: string;
  readonly detail?: string;
  readonly tone?: "error";
  readonly action?: { readonly label: string; readonly run: () => void };
  /** A short word that never stands in the way of a tap. */
  readonly passing?: boolean;
}
const toastStore = createStore<Toast | null>(null);
let count = 0;
export const say = (text: string, more: Omit<Toast, "id" | "text"> = {}) =>
  toastStore.set({ id: ++count, text, ...more });

/** A page writes its own answer, so he sees the words that left in his name. */
export function showSent(card: { readonly threadTitle: string }, text: string) {
  if (toastStore.get()?.tone === "error") return;
  say(`Надіслано у «${card.threadTitle}»`, { detail: text, passing: true });
}

const SHOWN_MS = 9_000;
const PASSING_MS = 4_000;

export function Toaster() {
  const toast = useStore(toastStore);
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => toastStore.set(null), toast.passing ? PASSING_MS : SHOWN_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  if (toast === null) return null;
  return (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      className={cn(
        "fixed inset-x-3 top-[calc(env(safe-area-inset-top)+3.75rem)] z-60 mx-auto flex max-w-md items-start md:top-auto md:right-4 md:bottom-14 md:left-auto md:w-md gap-2 rounded-xl border bg-popover py-2 pr-1 pl-3.5 text-sm shadow-lg",
        toast.tone === "error" ? "border-destructive/50" : "border-border",
        toast.passing && "pointer-events-none pr-3.5",
      )}
    >
      <div className="min-w-0 flex-1 py-1">
        <p className="leading-snug">{toast.text}</p>
        {toast.detail ? (
          <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-muted-foreground text-xs">
            {toast.detail}
          </p>
        ) : null}
        {toast.action ? (
          <button
            type="button"
            onClick={() => {
              toastStore.set(null);
              toast.action!.run();
            }}
            className="mt-1.5 h-8 cursor-pointer rounded-md border border-input px-2.5 font-medium hover:bg-accent pointer-coarse:h-11"
          >
            {toast.action.label}
          </button>
        ) : null}
      </div>
      {toast.passing ? null : (
        <button
          type="button"
          aria-label="Закрити"
          onClick={() => toastStore.set(null)}
          className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent pointer-coarse:size-11"
        >
          <XIcon className="size-4" />
        </button>
      )}
    </div>
  );
}
