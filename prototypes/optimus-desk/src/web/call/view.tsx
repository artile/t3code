import { MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon } from "lucide-react";
import { useEffect } from "react";

import { cn } from "../cn.ts";
import Head from "../head.tsx";
import { useLate, useStore } from "../store.ts";
import { CallTime } from "./bar.tsx";
import {
  callStore,
  follow,
  hangUp,
  lendHead,
  noteStore,
  pickVoice,
  startCall,
  toggleMute,
  voiceOnlineStore,
  voicesStore,
  voiceStore,
} from "./session.ts";

export default function CallView({ visible }: { readonly visible: boolean }) {
  const { phase, words, tao, optimus, muted, startedAt } = useStore(callStore);
  const known = useStore(voicesStore);
  const note = useStore(noteStore);
  const online = useStore(voiceOnlineStore);
  const voice = useStore(voiceStore);
  const on = phase !== "idle";
  useEffect(() => {
    if (!visible) return;
    follow("view", true);
    return () => follow("view", false);
  }, [visible]);
  const late = useLate(visible && !online);
  const news = late ? "Немає зв'язку з голосовим сервером, пробую ще." : note;

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto overscroll-contain px-4 py-6 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
      <section
        aria-label="Дзвінок"
        className="flex w-full max-w-md flex-col items-center justify-center gap-3 md:gap-4"
      >
        <div className="aspect-[3/2.45] w-[min(13rem,52vw,26vh)] md:w-[min(22rem,75%,42vh)]">
          {visible ? <Head onHost={lendHead} /> : null}
        </div>
        <p role="status" className="text-center font-semibold text-base md:text-lg">
          {words}
          {startedAt === null ? null : (
            <span className="font-normal text-muted-foreground">
              {" "}
              · <CallTime since={startedAt} />
            </span>
          )}
        </p>
        <div className="flex h-20 w-full flex-col gap-1 overflow-hidden text-center text-sm leading-normal md:text-base">
          {tao ? <p className="line-clamp-2 shrink-0 text-muted-foreground">Ти: {tao}</p> : null}
          {optimus ? <p className="line-clamp-2 shrink-0">{optimus}</p> : null}
        </div>
        <div className="flex items-center gap-3">
          {startedAt === null ? null : (
            <button
              type="button"
              aria-pressed={muted}
              onClick={toggleMute}
              className={cn(
                "flex h-13 cursor-pointer items-center gap-2 rounded-full border bg-card px-5 text-sm hover:bg-accent",
                muted ? "border-destructive text-destructive-foreground" : "border-input",
              )}
            >
              {muted ? <MicOffIcon className="size-4.5" /> : <MicIcon className="size-4.5" />}
              {muted ? "Увімкнути звук" : "Без звуку"}
            </button>
          )}
          <button
            type="button"
            onClick={() => (on ? hangUp() : void startCall())}
            className={cn(
              "flex h-13 min-w-44 cursor-pointer items-center justify-center gap-2 rounded-full px-6 font-semibold text-base max-md:min-w-36",
              on ? "bg-[#c63122] text-white" : "bg-foreground text-background",
            )}
          >
            {on ? <PhoneOffIcon className="size-4.5" /> : <PhoneIcon className="size-4.5" />}
            {on ? "Завершити" : "Подзвонити"}
          </button>
        </div>
        {news ? (
          <p role="status" className="text-center text-muted-foreground text-xs">
            {news}
          </p>
        ) : null}
        <label className={cn("mt-3 w-full max-w-xs text-muted-foreground text-xs", on && "hidden")}>
          Голос
          <select
            value={voice ?? ""}
            disabled={on || known === null}
            onChange={(event) => pickVoice(event.target.value)}
            className="mt-1.5 block h-10 w-full rounded-lg border border-input bg-popover px-2.5 text-foreground text-sm focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 dark:bg-[#171717]"
          >
            {known === null ? <option value="">Голоси ще не прийшли</option> : null}
            {known?.voices.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-center">
            {known?.voices.find(({ id }) => id === voice)?.note}
          </span>
        </label>
      </section>
    </div>
  );
}
