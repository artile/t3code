/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Optimus screen is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { SendIcon } from "lucide-react";
import { useState } from "react";

import { cardImagesAtom } from "../../cosmos/cardImages";
import { useProject } from "../../state/entities";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { CardImageStrip } from "./CardImageStrip";

export const OPTIMUS_KEY = "optimus";

/** Said when no card waits; one of them at random each time. */
const EMPTY_LINES = [
  ["Черга порожня", "Я готовий. Куди рушаємо?"],
  ["Жодної картки", "Навіть я здивований. Є нова задача?"],
  ["Усе розібрано", "Двигун теплий, дорога вільна."],
  ["Тиша в ефірі", "Автоботи миють фари й чекають наказу."],
  ["Карток немає", "Це не збій. Це ти так швидко відповідаєш."],
  ["Стіл чистий", "Можеш випити кави. Я постережу дорогу."],
  ["Нуль питань до тебе", "Запам'ятай цей краєвид. Або дай мені роботу."],
] as const;

/** Highlight mode without a card in front: a message to Optimus, who routes the work. */
export function OptimusComposer(props: {
  /** Null when this app knows no Optimus thread. */
  readonly thread: EnvironmentThreadShell | null;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly sending: boolean;
  readonly sent: boolean;
  readonly onSend: () => void;
  /** Back to the cards, or out of Highlight mode when there are none. */
  readonly onLeave: () => void;
  readonly onOpenThread: () => void;
}) {
  const { thread, waitingCount } = props;
  const project = useProject(
    thread ? { environmentId: thread.environmentId, projectId: thread.projectId } : null,
  );
  const hasImages = (useAtomValue(cardImagesAtom).get(OPTIMUS_KEY)?.length ?? 0) > 0;
  const canSend = (props.text.trim() !== "" || hasImages) && !props.sending;
  const [line] = useState(() => EMPTY_LINES[Math.floor(Math.random() * EMPTY_LINES.length)]!);
  const [title, subtitle] = props.sent
    ? ["Прийняв. Веду.", "Повернуся з карткою, коли буде що вирішувати."]
    : waitingCount > 0
      ? ["Слухаю, Тао", `Картки почекають: ${waitingCount}.`]
      : line;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-160 flex-col items-center justify-center gap-5 pb-16">
      {project ? <ProjectFavicon project={project} className="size-16 rounded-2xl" /> : null}
      <div className="text-center">
        <h2 className="font-semibold text-xl">{title}</h2>
        <p className="mt-1 text-muted-foreground text-sm">{subtitle}</p>
        {props.workingCount > 0 ? (
          <p className="mt-1 text-muted-foreground text-xs">У роботі: {props.workingCount}</p>
        ) : null}
      </div>
      {thread ? (
        <div className="w-full rounded-2xl border border-border bg-card p-3 shadow-lg focus-within:border-primary/60">
          <textarea
            // The screen shows for this field alone.
            autoFocus
            data-optimus-input
            aria-label="Повідомлення для Optimus"
            placeholder="Нова справа для Optimus"
            rows={3}
            value={props.text}
            onChange={(event) => props.onText(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.altKey) return;
              if (event.key === "Enter" && !event.shiftKey) {
                if (canSend) props.onSend();
              } else if (event.key === "Escape") props.onLeave();
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
            className="field-sizing-content max-h-80 min-h-18 w-full resize-none bg-transparent px-1 text-sm leading-relaxed focus:outline-none"
          />
          <CardImageStrip cardKey={OPTIMUS_KEY} className="mt-2" />
          <div className="mt-2 flex items-center justify-between">
            <Button variant="ghost" size="xs" onClick={props.onOpenThread}>
              Відкрити тред
            </Button>
            <Button size="sm" disabled={!canSend} onClick={props.onSend}>
              <SendIcon className="size-3.5" /> {props.sending ? "Надсилаю…" : "Надіслати"}
            </Button>
          </div>
        </div>
      ) : null}
      <Button variant="ghost" size="xs" onClick={props.onLeave}>
        {waitingCount > 0 ? "До карток" : "До чату"} <Kbd>Esc</Kbd>
      </Button>
    </div>
  );
}
