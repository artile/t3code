/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Optimus screen is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import {
  appendDictatedText,
  cancelDictation,
  DeskIconButton,
  DeskNotice,
  type DeskSlashCatalog,
  DictationBar,
  dictationStore,
  MicButton,
  SlashCommandMenu,
  useSlashCommandMenu,
  useStore,
} from "@t3tools/optimus-desk-ui";
import { ArrowUpIcon } from "@t3tools/optimus-desk-ui/hugeicons";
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
  readonly slashCatalog?: DeskSlashCatalog | null | undefined;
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
  const [cursor, setCursor] = useState(text.length);
  const dictationOwner = "optimus:fallback-composer";
  const dictation = useStore(dictationStore);
  const recordingHere = dictation.owner === dictationOwner && dictation.phase !== "idle";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- he looks up again once the reader pauses
  useEffect(() => () => clearTimeout(restTimer.current), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active dictation when fallback composer unmounts
  useEffect(() => () => cancelDictation(dictationOwner), []);

  const onEdit = useImageTokens({
    cardKey: OPTIMUS_KEY,
    text,
    onText: props.onText,
    fieldRef,
  });
  const slashMenu = useSlashCommandMenu({
    text,
    cursor,
    catalog: props.slashCatalog,
    enabled: props.reachable && !recordingHere,
    onApply: (next) => {
      props.onText(next.text);
      setCursor(next.cursor);
      requestAnimationFrame(() => {
        const field = fieldRef.current;
        if (!field) return;
        field.focus({ preventScroll: true });
        field.setSelectionRange(next.cursor, next.cursor);
      });
    },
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
        <DeskNotice role="alert" tone="danger" className="mb-3 px-4 py-3 text-sm">
          <span className="font-medium text-(--desk-danger)">Повідомлення не дійшло.</span>{" "}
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
        </DeskNotice>
      ) : null}
      {props.reachable ? (
        <div
          data-optimus="box"
          className="relative flex items-end gap-1 rounded-(--desk-r-composer) border border-(--desk-line) bg-(--desk-raised) p-2 shadow-(--desk-shadow-raised) transition-[border-color] focus-within:border-(--desk-accent)"
        >
          <SlashCommandMenu controller={slashMenu} />
          {rising !== null ? (
            <p aria-hidden data-optimus="rising" onAnimationEnd={() => setRising(null)}>
              {rising}
            </p>
          ) : null}
          {recordingHere ? (
            <DictationBar owner={dictationOwner} className="min-h-10" />
          ) : (
            <>
              <textarea
                ref={fieldRef}
                // The screen shows for this field alone.
                autoFocus
                data-optimus-input
                aria-label="Повідомлення для Optimus"
                aria-controls={slashMenu.open ? slashMenu.listboxId : undefined}
                aria-expanded={slashMenu.open || undefined}
                placeholder={placeholder}
                rows={1}
                value={text}
                onChange={(event) => {
                  moodFor("typing", TYPING_REST_MS, listen);
                  onEdit(event.target);
                  setCursor(event.target.selectionStart ?? event.target.value.length);
                }}
                onClick={(event) => {
                  setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
                }}
                onKeyUp={(event) => {
                  setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
                }}
                onSelect={(event) => {
                  setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
                }}
                onKeyDown={(event) => {
                  if (slashMenu.onKeyDown(event)) {
                    event.stopPropagation();
                    return;
                  }
                  if (event.nativeEvent.isComposing || event.altKey) return;
                  if (event.key === "Enter" && !event.shiftKey) submit();
                  else if (event.key === "Escape") props.onLeave();
                  else return;
                  event.preventDefault();
                  event.stopPropagation();
                }}
                className="field-sizing-content block max-h-60 min-w-0 flex-1 resize-none self-center bg-transparent px-2.5 py-1.5 text-(--desk-ink) text-base leading-6 placeholder:text-(--desk-ink-3) focus:outline-none"
              />
              <MicButton
                owner={dictationOwner}
                label="Голосове повідомлення"
                onText={(spoken) => {
                  const next = appendDictatedText(text, spoken);
                  props.onText(next);
                  setCursor(next.length);
                  fieldRef.current?.focus({ preventScroll: true });
                }}
              />
              <DeskIconButton
                aria-label="Надіслати"
                data-optimus="send"
                data-charged={mood === "sending" || undefined}
                disabled={!canSend}
                onClick={submit}
                className={cn(
                  "relative overflow-hidden rounded-full disabled:opacity-100",
                  canSend || mood === "sending"
                    ? "bg-(--desk-accent) text-(--desk-on-accent) hover:bg-(--desk-accent-hover) hover:text-(--desk-on-accent)"
                    : "bg-(--desk-subtle) text-(--desk-ink-3)",
                )}
              >
                <ArrowUpIcon className="relative size-4.5" strokeWidth={2.25} />
              </DeskIconButton>
            </>
          )}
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
