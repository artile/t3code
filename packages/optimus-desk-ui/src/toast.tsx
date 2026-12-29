// oxlint-disable effecttsgo/global-timers -- browser UI toast timers without Effect runtime
import { CheckIcon, XIcon } from "lucide-react";
import { useEffect } from "react";

import { cn } from "./cn.ts";
import { createStore, useStore, visibleStore } from "./store.ts";

export interface DeskToast {
  readonly id: number;
  readonly text: string;
  readonly detail?: string;
  readonly tone?: "error";
  readonly action?: { readonly label: string; readonly run: () => void };
}

const toastStore = createStore<DeskToast | null>(null);
let count = 0;

export const say = (text: string, more: Omit<DeskToast, "id" | "text"> = {}) =>
  toastStore.set({ id: ++count, text, ...more });

const sentStore = createStore<number | null>(null);
export const showSent = () => sentStore.set(++count);

const SENT_SHOWN_MS = 2_200;

export function SentBadge() {
  const sent = useStore(sentStore);
  const seen = useStore(visibleStore);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-dismisses the quiet sent badge after its visibility timer
  useEffect(() => {
    if (sent === null || !seen) return;
    const timer = setTimeout(() => sentStore.set(null), SENT_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [sent, seen]);
  if (sent === null) return null;
  return (
    <div
      role="status"
      data-sent-indicator
      className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+4.25rem)] z-50 flex justify-center md:bottom-12"
    >
      <span className="inline-flex items-center gap-1.5 rounded-full border border-success/35 bg-background/95 px-3 py-1 font-medium text-success-foreground text-xs shadow-sm backdrop-blur-sm">
        <CheckIcon className="size-3.5" strokeWidth={2.5} />
        Надіслано
      </span>
    </div>
  );
}

const SHOWN_MS = 9_000;

function Said() {
  const toast = useStore(toastStore);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-dismisses the toast notification timer
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => toastStore.set(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  if (toast === null) return null;
  return (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      className={cn(
        "fixed inset-x-3 top-[calc(env(safe-area-inset-top)+3.75rem)] z-60 mx-auto flex max-w-md items-start gap-2 rounded-xl border bg-popover py-2 pr-1 pl-3.5 text-sm shadow-lg md:top-auto md:right-4 md:bottom-14 md:left-auto md:w-md",
        toast.tone === "error" ? "border-destructive/50" : "border-border",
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
      <button
        type="button"
        aria-label="Закрити"
        onClick={() => toastStore.set(null)}
        className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent pointer-coarse:size-11"
      >
        <XIcon className="size-4" />
      </button>
    </div>
  );
}

export function Toaster() {
  return (
    <>
      <SentBadge />
      <Said />
    </>
  );
}
