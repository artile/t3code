// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- a plain page, with no Effect runtime
import { MicIcon, MicOffIcon, PhoneOffIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../cn.ts";
import { goTo } from "../desk.ts";
import { useStore } from "../store.ts";
import { callStore, hangUp, toggleMute } from "./session.ts";

export function CallTime({ since }: { readonly since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => document.hidden || setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1_000));
  const minutes = Math.floor(seconds / 60);
  return (
    <span className="tabular-nums">
      {minutes}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

const ROUND =
  "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full pointer-coarse:size-11";

/** The running call while another view is open. */
export function CallBar() {
  const { phase, words, muted, startedAt } = useStore(callStore);
  if (phase === "idle") return null;
  return (
    <aside
      aria-label="Дзвінок триває"
      className="flex shrink-0 items-center gap-2 border-border border-b bg-card py-1 pr-2 pl-1"
    >
      <button
        type="button"
        onClick={() => goTo("call")}
        className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm hover:bg-accent pointer-coarse:min-h-11"
      >
        <span className="size-2 shrink-0 rounded-full bg-success" />
        <span className="min-w-0 truncate">
          <span className="font-medium">Optimus на лінії</span>
          <span className="text-muted-foreground"> · {words}</span>
        </span>
        <span className="flex-1" />
        {startedAt === null ? null : <CallTime since={startedAt} />}
      </button>
      {startedAt === null ? null : (
        <button
          type="button"
          aria-pressed={muted}
          aria-label={muted ? "Увімкнути звук" : "Без звуку"}
          onClick={toggleMute}
          className={cn(
            ROUND,
            "border",
            muted ? "border-destructive text-destructive-foreground" : "border-input",
          )}
        >
          {muted ? <MicOffIcon className="size-4.5" /> : <MicIcon className="size-4.5" />}
        </button>
      )}
      <button
        type="button"
        aria-label="Завершити дзвінок"
        onClick={hangUp}
        className={cn(ROUND, "bg-[#c63122] text-white")}
      >
        <PhoneOffIcon className="size-4.5" />
      </button>
    </aside>
  );
}
