import { MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon } from "@t3tools/optimus-desk-ui/hugeicons";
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
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto overscroll-contain scrollbar-gutter-both px-4 py-6 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
      <section
        aria-label="Дзвінок"
        className="flex w-full max-w-md flex-col items-center justify-center gap-3 md:gap-4"
      >
        <div className="aspect-[3/2.45] w-[min(13rem,52vw,26vh)] md:w-[min(22rem,75%,42vh)]">
          {visible ? <Head onHost={lendHead} /> : null}
        </div>
        <p
          role="status"
          className="text-center font-medium text-(--desk-ink) text-base tracking-[-0.01em] md:text-lg"
        >
          {words}
          {startedAt === null ? null : (
            <span className="font-normal text-(--desk-ink-2)">
              {" "}
              · <CallTime since={startedAt} />
            </span>
          )}
        </p>
        <div className="flex h-20 w-full flex-col gap-1 overflow-hidden text-center text-sm leading-normal md:text-base">
          {tao ? <p className="line-clamp-2 shrink-0 text-(--desk-ink-2)">Ти: {tao}</p> : null}
          {optimus ? <p className="line-clamp-2 shrink-0">{optimus}</p> : null}
        </div>
        <div className="flex items-center gap-3">
          {startedAt === null ? null : (
            <button
              type="button"
              aria-pressed={muted}
              onClick={toggleMute}
              className={cn(
                "desk-pressable flex h-13 cursor-pointer items-center gap-2 rounded-full border bg-(--desk-surface) px-5 font-medium text-sm hover:bg-(--desk-fill-hover)",
                muted
                  ? "border-(--desk-danger) text-(--desk-danger)"
                  : "border-(--desk-line) text-(--desk-ink)",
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
              "desk-pressable flex h-13 min-w-44 cursor-pointer items-center justify-center gap-2 rounded-full px-6 font-medium text-[0.9375rem] max-md:min-w-36",
              on
                ? "bg-(--desk-danger) text-(--desk-canvas)"
                : "bg-(--desk-accent) text-(--desk-on-accent) hover:bg-(--desk-accent-hover)",
            )}
          >
            {on ? <PhoneOffIcon className="size-4.5" /> : <PhoneIcon className="size-4.5" />}
            {on ? "Завершити" : "Подзвонити"}
          </button>
        </div>
        {news ? (
          <p role="status" className="text-center text-(--desk-ink-2) text-xs">
            {news}
          </p>
        ) : null}
        <label
          className={cn(
            "mt-3 w-full max-w-xs font-medium text-(--desk-ink-2) text-(length:--desk-text-ui)",
            on && "hidden",
          )}
        >
          Голос
          <select
            value={voice ?? ""}
            disabled={on || known === null}
            onChange={(event) => pickVoice(event.target.value)}
            className="mt-1.5 block h-10 w-full cursor-pointer rounded-(--desk-r-control) border border-(--desk-line-strong) bg-(--desk-surface) px-3 font-normal text-(--desk-ink) text-base transition-colors focus:border-(--desk-accent) disabled:opacity-50 sm:text-(length:--desk-text-ui) pointer-coarse:h-11"
          >
            {known === null ? <option value="">Голоси ще не прийшли</option> : null}
            {known?.voices.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <span className="mt-1.5 block text-center font-normal text-(--desk-ink-3) text-xs">
            {known?.voices.find(({ id }) => id === voice)?.note}
          </span>
        </label>
      </section>
    </div>
  );
}
