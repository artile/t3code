// oxlint-disable effecttsgo/global-timers -- a plain page, with no Effect runtime
import { XIcon } from "lucide-react";
import { useEffect } from "react";

import { cn } from "./cn.ts";
import { createStore, useStore, visibleStore } from "./store.ts";

interface Toast {
  readonly id: number;
  readonly text: string;
  readonly detail?: string;
  readonly tone?: "error";
  readonly action?: { readonly label: string; readonly run: () => void };
}
const toastStore = createStore<Toast | null>(null);
let count = 0;
export const say = (text: string, more: Omit<Toast, "id" | "text"> = {}) =>
  toastStore.set({ id: ++count, text, ...more });

const HEAD = 420;
const TAIL = 280;
/** In one run of text and without unseen signs, so that nothing can push the rest out of sight. */
function wordsOf(text: string) {
  const plain = text
    .replace(
      /[\p{Cf}\p{Co}\p{Cn}\u115F\u1160\u3164\uFFA0\u2800\u034F\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]/gu,
      "",
    )
    .replace(/[\s\p{Cc}\p{Z}]+/gu, " ")
    .trim();
  const left = plain.length - HEAD - TAIL;
  return left <= 40
    ? plain
    : `${plain.slice(0, HEAD)} [… ще ${left} знаків …] ${plain.slice(-TAIL)}`;
}
const sentStore = createStore<Toast | null>(null);
/**
 * A page writes its own answer, so he sees the words that left in his name. No other notice takes
 * their place, for a page can call one up.
 */
export const showSent = (card: { readonly threadTitle: string }, text: string) =>
  sentStore.set({ id: ++count, text: `Надіслано у «${card.threadTitle}»`, detail: wordsOf(text) });

function SentNotice() {
  const sent = useStore(sentStore);
  const seen = useStore(visibleStore);
  useEffect(() => {
    // A page can open a tab over it, so it waits for his eyes.
    if (sent === null || !seen) return;
    const shown = Math.min(12_000, 4_000 + 25 * sent.detail!.length);
    const timer = setTimeout(() => sentStore.set(null), shown);
    return () => clearTimeout(timer);
  }, [sent, seen]);
  if (sent === null) return null;
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-3 top-[calc(env(safe-area-inset-top)+3.75rem)] z-61 mx-auto max-w-md rounded-xl border border-border bg-popover px-3.5 py-2.5 text-sm shadow-lg md:top-14 md:right-4 md:left-auto md:w-md"
    >
      <p className="line-clamp-2 font-medium leading-snug">{sent.text}</p>
      <p className="mt-1 whitespace-pre-wrap text-muted-foreground text-xs wrap-anywhere">
        {sent.detail}
      </p>
    </div>
  );
}

const SHOWN_MS = 9_000;

export const Toaster = () => (
  <>
    <SentNotice />
    <Said />
  </>
);

function Said() {
  const toast = useStore(toastStore);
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
        "fixed inset-x-3 top-[calc(env(safe-area-inset-top)+3.75rem)] z-60 mx-auto flex max-w-md items-start md:top-auto md:right-4 md:bottom-14 md:left-auto md:w-md gap-2 rounded-xl border bg-popover py-2 pr-1 pl-3.5 text-sm shadow-lg",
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
