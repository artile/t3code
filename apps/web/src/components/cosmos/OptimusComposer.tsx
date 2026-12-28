/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Optimus screen is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import { ArrowUpIcon, ExternalLinkIcon } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";

import { cardImagesAtom } from "../../cosmos/cardImages";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CardImageStrip } from "./CardImageStrip";
import { OPTIMUS_SCENES, OptimusArt, type OptimusScene } from "./OptimusArt";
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

const SCENE_KEY = "t3:optimus-scene";
function storedScene(): OptimusScene {
  try {
    const stored = window.localStorage.getItem(SCENE_KEY);
    return OPTIMUS_SCENES.find((scene) => scene === stored) ?? OPTIMUS_SCENES[0];
  } catch {
    return OPTIMUS_SCENES[0];
  }
}

const TYPING_REST_MS = 1_200;
const LINE_LENGTH = 70;

/** He blinks now and then. A timer, since an endless CSS animation would keep the page drawing. */
function useBlink(artRef: React.RefObject<HTMLElement | null>) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer that touches only the picture's DOM
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer: ReturnType<typeof setTimeout>;
    const later = () => {
      timer = setTimeout(
        () => {
          const art = artRef.current?.querySelector("svg");
          art?.setAttribute("data-blink", "");
          timer = setTimeout(() => {
            art?.removeAttribute("data-blink");
            later();
          }, 130);
        },
        3_500 + Math.random() * 4_000,
      );
    };
    later();
    return () => clearTimeout(timer);
  }, [artRef]);
}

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
  readonly onOpenThread: () => void;
}) {
  const { text, sending, sent, waitingCount } = props;
  const [scene, setScene] = useState(storedScene);
  const [typing, setTyping] = useState(false);
  const [rising, setRising] = useState<string | null>(null);
  const [emptyLine] = useState(() => EMPTY_LINES[Math.floor(Math.random() * EMPTY_LINES.length)]!);
  const artRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const restTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useBlink(artRef);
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
  const column = (text.length - text.lastIndexOf("\n") - 1) % LINE_LENGTH;
  const mood = sending ? "sending" : sent ? "sent" : typing ? "typing" : "listening";

  return (
    <div
      data-optimus="meeting"
      className="mx-auto flex min-h-full w-full max-w-160 flex-col justify-center pb-10"
      data-mood={mood}
      style={{ "--look": (column / LINE_LENGTH) * 2 - 1 } as CSSProperties}
    >
      <button
        ref={artRef}
        type="button"
        tabIndex={-1}
        aria-label={`Змінити малюнок. Карток чекає: ${waitingCount}, у роботі: ${props.workingCount}`}
        // The caret stays in the field.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const next = OPTIMUS_SCENES[(OPTIMUS_SCENES.indexOf(scene) + 1) % OPTIMUS_SCENES.length]!;
          setScene(next);
          try {
            window.localStorage.setItem(SCENE_KEY, next);
          } catch {}
        }}
        data-optimus="picture"
        className="relative z-1 block w-full outline-none"
      >
        <OptimusArt scene={scene} cards={waitingCount} work={props.workingCount} />
      </button>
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
          <CardImageStrip cardKey={OPTIMUS_KEY} className="px-5 pt-3" />
          <div className="flex items-center justify-between p-3">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm-pill"
                    aria-label="Відкрити тред Optimus"
                    onClick={props.onOpenThread}
                  >
                    <ExternalLinkIcon />
                  </Button>
                }
              />
              <TooltipPopup>Відкрити тред</TooltipPopup>
            </Tooltip>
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
        </div>
      ) : null}
    </div>
  );
}
