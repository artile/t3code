/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Optimus screen is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import { ArrowUpIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { CardAnswer } from "../../cosmos/cardAnswers";
import { cardImagesAtom } from "../../cosmos/cardImages";
import { OPTIMUS_KEY } from "../../cosmos/cardStack";
import { cn } from "../../lib/utils";
import { CardImageStrip } from "./CardImageStrip";
import type { BlobMood } from "./optimusBlobs/motion";
import { OptimusHead } from "./OptimusHead";
import "./optimusScreen.css";
import { useImageTokens } from "./useImageTokens";

/** What he says in the empty field when no card waits; one of them at random each time. */
const EMPTY_LINES = [
  "Карток нуль. Куди рушаємо?",
  "Усе розібрано. Двигун ще теплий.",
  "Тихо. Аж фари чути.",
  "Стіл чистий. Кава моя, справа твоя.",
  "Жодної картки. Навіть я здивований.",
  "Це не збій. Це ти так швидко відповідаєш.",
] as const;

const TYPING_REST_MS = 1_200;
/** The act after a send. It runs beside the reader, who can type the next message at once. */
const TAKES_MS = 450;
const GLAD_MS = 2_600;

/** Highlight mode without a card in front: a message to Optimus, who routes the work. */
export function OptimusComposer(props: {
  /** False when this app knows no Optimus thread. */
  readonly reachable: boolean;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly text: string;
  readonly onText: (text: string) => void;
  /** Messages that did not arrive. */
  readonly failed: { readonly inField: CardAnswer | null; readonly next: readonly CardAnswer[] };
  readonly onSend: () => void;
  /** Back to the cards, or out of Highlight mode when there are none. */
  readonly onLeave: () => void;
}) {
  const { text, failed, waitingCount } = props;
  const [mood, setMood] = useState<BlobMood>("listening");
  const [rising, setRising] = useState<string | null>(null);
  const [emptyLine] = useState(() => EMPTY_LINES[Math.floor(Math.random() * EMPTY_LINES.length)]!);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const restTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- he looks up again once the reader pauses
  useEffect(() => () => clearTimeout(restTimer.current), []);

  const onEdit = useImageTokens({
    cardKey: OPTIMUS_KEY,
    text,
    onText: props.onText,
    fieldRef,
  });
  const hasImages = (useAtomValue(cardImagesAtom).get(OPTIMUS_KEY)?.length ?? 0) > 0;
  const canSend = text.trim() !== "" || hasImages;
  const moodFor = (next: BlobMood, ms: number, after: () => void) => {
    setMood(next);
    clearTimeout(restTimer.current);
    restTimer.current = setTimeout(after, ms);
  };
  const listen = () => setMood("listening");
  const submit = () => {
    if (!canSend) return;
    setRising(text);
    moodFor("sending", TAKES_MS, () => moodFor("sent", GLAD_MS, listen));
    props.onSend();
  };
  const placeholder =
    mood === "sent" ? "Прийняв. Веду." : waitingCount > 0 ? "Слухаю, Тао" : emptyLine;

  return (
    <div data-optimus="meeting" className="mx-auto flex min-h-full w-full max-w-220 flex-col pb-32">
      {/* He has the middle of the screen; the field keeps its place under him. */}
      <div className="flex min-h-0 flex-1 items-center justify-center py-6">
        <OptimusHead
          mood={mood}
          text={text}
          waitingCount={waitingCount}
          workingCount={props.workingCount}
          fieldRef={fieldRef}
        />
      </div>
      {failed.inField !== null || failed.next.length > 0 ? (
        <p
          role="alert"
          className="mb-3 rounded-lg border border-destructive/40 bg-background px-3 py-2 text-sm"
        >
          <span className="font-medium text-destructive">Повідомлення не дійшло.</span>{" "}
          {failed.inField === null
            ? "Воно повернеться в поле, щойно поле звільниться."
            : failed.inField.failed === "images-lost"
              ? "Текст знову в полі. Зображення не збереглися: додай їх ще раз."
              : failed.inField.imageCount > 0
                ? "Текст і зображення знову в полі."
                : "Текст знову в полі."}
          {failed.inField !== null && failed.next.length > 0
            ? ` Після нього чекає ще ${failed.next.length}.`
            : null}
        </p>
      ) : null}
      {props.reachable ? (
        <div
          data-optimus="box"
          className="relative flex items-end gap-2 rounded-3xl border border-foreground/8 bg-card py-2 pr-3 pl-3 transition-[border-color] focus-within:border-foreground/16"
        >
          {rising !== null ? (
            <p aria-hidden data-optimus="rising" onAnimationEnd={() => setRising(null)}>
              {rising}
            </p>
          ) : null}
          <textarea
            ref={fieldRef}
            // The screen shows for this field alone.
            autoFocus
            data-optimus-input
            aria-label="Повідомлення для Optimus"
            placeholder={placeholder}
            rows={1}
            value={text}
            onChange={(event) => {
              moodFor("typing", TYPING_REST_MS, listen);
              onEdit(event.target);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.altKey) return;
              if (event.key === "Enter" && !event.shiftKey) submit();
              else if (event.key === "Escape") props.onLeave();
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
            className="field-sizing-content block max-h-60 min-w-0 flex-1 resize-none self-center bg-transparent px-3 py-3 text-base leading-6 placeholder:text-muted-foreground focus:outline-none"
          />
          <button
            type="button"
            aria-label="Надіслати"
            data-optimus="send"
            data-charged={mood === "sending" || undefined}
            disabled={!canSend}
            onClick={submit}
            className={cn(
              "relative mb-1.5 flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full transition-colors duration-200",
              canSend || mood === "sending"
                ? "bg-foreground text-background"
                : "bg-foreground/8 text-muted-foreground",
            )}
          >
            <ArrowUpIcon className="relative size-4.5" strokeWidth={2.25} />
          </button>
          {/* Out of the flow, so the field stays where it is when an image arrives. */}
          <CardImageStrip
            cardKey={OPTIMUS_KEY}
            className="absolute inset-x-0 top-full px-3 pt-4 pb-8"
          />
        </div>
      ) : null}
    </div>
  );
}
