import { MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "~/components/ui/button";

import { cn } from "../cn.ts";
import Head from "../head.tsx";
import { useLate, useStore } from "../store.ts";
import { CallTime } from "./bar.tsx";
import {
  type Action,
  actionsStore,
  callStore,
  follow,
  hangUp,
  langStore,
  lendHead,
  modeStore,
  noteStore,
  pickVoice,
  pressAction,
  startCall,
  targetStore,
  toggleMute,
  voiceOnlineStore,
  voicesStore,
  voiceStore,
} from "./session.ts";

function Choice<T extends string>(props: {
  readonly legend: string;
  readonly name: string;
  readonly value: T;
  readonly options: readonly (readonly [T, string])[];
  readonly danger?: T;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onChange: (value: T) => void;
}) {
  return (
    <fieldset
      disabled={props.disabled}
      className={cn("min-w-0 disabled:opacity-50", props.className)}
    >
      <legend className="mb-1.5 text-muted-foreground text-xs">{props.legend}</legend>
      <div className="flex rounded-lg border border-input bg-popover p-0.5 dark:bg-input/32">
        {props.options.map(([value, label]) => (
          <label key={value} className="min-w-0 flex-1 cursor-pointer">
            <input
              type="radio"
              autoComplete="off"
              name={props.name}
              value={value}
              checked={props.value === value}
              onChange={() => props.onChange(value)}
              className="peer sr-only"
            />
            <span
              className={cn(
                "flex h-10 items-center justify-center rounded-md px-2 text-center text-sm leading-tight transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring",
                props.value !== value
                  ? "text-muted-foreground hover:text-foreground"
                  : props.danger === value
                    ? "bg-destructive font-medium text-white"
                    : "bg-foreground font-medium text-background",
              )}
            >
              {label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const LABELS: Record<Action["status"], readonly [string, string]> = {
  draft: ["Чернетка", "text-muted-foreground"],
  sending: ["Надсилаю", "text-info-foreground"],
  sent: ["Надіслано, чекає черги", "text-info-foreground"],
  running: ["У роботі", "text-info-foreground"],
  done: ["Тред відповів", "text-success-foreground"],
  failed: ["Не вдалося", "text-destructive-foreground"],
  cancelled: ["Прибрано", "text-muted-foreground"],
};

function ActionRow({ action }: { readonly action: Action }) {
  const [busy, setBusy] = useState(false);
  const [label, tone] = LABELS[action.status];
  const draft = action.status === "draft";
  const press = async (path: "/confirm" | "/cancel") => {
    setBusy(true);
    if (!(await pressAction(action.id, path))) setBusy(false);
  };
  return (
    <li
      className={cn(
        "rounded-xl border bg-card px-3.5 py-3 text-sm [overflow-wrap:anywhere]",
        draft ? "border-muted-foreground/60 border-dashed" : "border-border",
      )}
    >
      <div className={cn("font-medium text-xs", tone)}>
        {label}
        {draft && action.idea ? " · ідея" : ""}
        {action.target === null
          ? ""
          : action.target === "live"
            ? " · Живий Optimus"
            : " · Тестовий тред"}
      </div>
      <p className="mt-0.5 whitespace-pre-wrap leading-relaxed">{action.text}</p>
      {action.reply ? (
        <p className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap border-border border-t pt-2 text-muted-foreground leading-relaxed">
          {action.reply}
        </p>
      ) : null}
      {draft ? (
        <div className="mt-2.5 flex gap-2">
          <Button
            className="pointer-coarse:h-11"
            disabled={busy}
            onClick={() => void press("/confirm")}
          >
            Роби
          </Button>
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            disabled={busy}
            onClick={() => void press("/cancel")}
          >
            Прибрати
          </Button>
        </div>
      ) : null}
    </li>
  );
}

const Panel = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cn("flex min-h-0 flex-col", className)}>{children}</div>
);

export default function CallView({ visible }: { readonly visible: boolean }) {
  const { phase, words, tao, optimus, muted, startedAt } = useStore(callStore);
  const target = useStore(targetStore);
  const mode = useStore(modeStore);
  const lang = useStore(langStore);
  const known = useStore(voicesStore);
  const actions = useStore(actionsStore);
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

  const rows = actions
    .filter((action) => action.status !== "cancelled")
    .toReversed()
    .toSorted((a, b) => Number(b.status === "draft") - Number(a.status === "draft"));
  const news = late ? "Немає зв'язку з голосовим сервером, пробую ще." : note;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain md:grid md:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] md:overflow-hidden">
      <section
        aria-label="Дзвінок"
        className="flex flex-col items-center justify-center gap-3 px-4 pt-3 pb-4 max-md:sticky max-md:top-0 max-md:z-10 max-md:border-border max-md:border-b max-md:bg-background md:gap-4 md:p-6"
      >
        <div className="aspect-[3/2.45] w-[min(11.5rem,45vw,24vh)] md:w-[min(27rem,80%,48vh)]">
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
        <div className="flex h-24 w-full max-w-152 flex-col gap-1 overflow-hidden text-center text-sm leading-normal md:text-base">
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
      </section>
      <Panel className="gap-5 border-border p-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] md:overflow-y-auto md:border-l md:bg-card/50 md:p-5">
        <div className="flex flex-col gap-3.5">
          <Choice
            legend="Куди йдуть дії"
            name="target"
            value={target}
            danger="live"
            options={[
              ["test", "Тестовий тред"],
              ["live", "Живий Optimus"],
            ]}
            onChange={targetStore.set}
          />
          <Choice
            legend="Коли йдуть"
            name="mode"
            value={mode}
            options={[
              ["now", "Одразу"],
              ["confirm", "З підтвердженням"],
            ]}
            onChange={modeStore.set}
          />
          {/* During a call the actions come first on a phone; language and voice cannot change then. */}
          <Choice
            legend="Мова"
            name="lang"
            value={lang}
            disabled={on}
            className={on ? "max-md:hidden" : ""}
            options={[
              ["uk", "Українська"],
              ["en", "English"],
            ]}
            onChange={langStore.set}
          />
          <label className={cn("text-muted-foreground text-xs", on && "max-md:hidden")}>
            Голос
            <select
              value={voice ?? ""}
              disabled={on || known === null}
              onChange={(event) => pickVoice(event.target.value)}
              className="mt-1.5 block h-11 w-full rounded-lg border border-input bg-popover px-2.5 text-base text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 md:text-sm dark:bg-[#171717]"
            >
              {known === null ? <option value="">Голоси ще не прийшли</option> : null}
              {known?.voices.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            <span className="mt-1 block">{known?.voices.find(({ id }) => id === voice)?.note}</span>
          </label>
        </div>
        <div>
          <h2 className="mb-2 font-semibold text-base">Дії</h2>
          {news ? (
            <p role="status" className="mb-2.5 text-muted-foreground text-sm">
              {news}
            </p>
          ) : null}
          <ol className="flex flex-col gap-2.5">
            {rows.length === 0 ? (
              <li className="rounded-xl border border-border border-dashed px-3.5 py-3 text-muted-foreground text-sm">
                Тут з'являться дії, які ти назвеш у розмові.
              </li>
            ) : (
              rows.map((action) => <ActionRow key={action.id} action={action} />)
            )}
          </ol>
        </div>
      </Panel>
    </div>
  );
}
