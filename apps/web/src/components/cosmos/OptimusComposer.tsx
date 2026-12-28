/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Optimus screen is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import { ArrowUpIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cardImagesAtom } from "../../cosmos/cardImages";
import { cn } from "../../lib/utils";
import { CardImageStrip } from "./CardImageStrip";
import { OptimusHead } from "./OptimusHead";
import "./optimusScreen.css";
import { useImageTokens } from "./useImageTokens";

export const OPTIMUS_KEY = "optimus";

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

/** Highlight mode without a card in front: a message to Optimus, who routes the work. */
export function OptimusComposer(props: {
  /** False when this app knows no Optimus thread. */
  readonly reachable: boolean;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly sending: boolean;
  readonly sent: boolean;
  readonly onSend: () => void;
  /** Back to the cards, or out of Highlight mode when there are none. */
  readonly onLeave: () => void;
}) {
  const { text, sending, sent, waitingCount } = props;
  const [typing, setTyping] = useState(false);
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
  const canSend = (text.trim() !== "" || hasImages) && !sending;
  const submit = () => {
    if (!canSend) return;
    setTyping(false);
    setRising(text);
    props.onSend();
  };
  const placeholder = sent ? "Прийняв. Веду." : waitingCount > 0 ? "Слухаю, Тао" : emptyLine;
  const mood = sending ? "sending" : sent ? "sent" : typing ? "typing" : "listening";

  return (
    <div
      data-optimus="meeting"
      className="mx-auto flex min-h-full w-full max-w-220 flex-col justify-center pb-10"
    >
      <OptimusHead
        mood={mood}
        text={text}
        waitingCount={waitingCount}
        workingCount={props.workingCount}
        fieldRef={fieldRef}
      />
      {props.reachable ? (
        <div
          data-optimus="box"
          className="relative rounded-3xl border border-foreground/8 bg-card transition-[border-color] focus-within:border-foreground/16"
        >
          {sending || sent ? (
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
            value={sending ? "" : text}
            onChange={(event) => {
              setTyping(true);
              clearTimeout(restTimer.current);
              restTimer.current = setTimeout(() => setTyping(false), TYPING_REST_MS);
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
            className="field-sizing-content block max-h-60 min-h-14 w-full resize-none bg-transparent px-5 pt-8 text-base leading-6 placeholder:text-muted-foreground focus:outline-none"
          />
          <div className="flex items-center justify-end p-3">
            <button
              type="button"
              aria-label="Надіслати"
              data-optimus="send"
              data-charged={sending || undefined}
              disabled={!canSend}
              onClick={submit}
              className={cn(
                "relative flex size-9 items-center justify-center overflow-hidden rounded-full transition-colors duration-200",
                canSend || sending
                  ? "bg-foreground text-background"
                  : "bg-foreground/8 text-muted-foreground",
              )}
            >
              <ArrowUpIcon className="relative size-4.5" strokeWidth={2.25} />
            </button>
          </div>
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
