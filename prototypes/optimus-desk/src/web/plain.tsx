import { CheckIcon, SendIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";

import type { DeskCard, PlainOption, PlainQuestion } from "../shared/protocol.ts";
import { cn } from "./cn.ts";
import { appendDictatedText, cancelDictation, dictationStore } from "./dictation.ts";
import { getDraft, setDraft } from "./drafts.ts";
import { Markdown } from "./markdown.tsx";
import { DictationBar, MicButton } from "./mic.tsx";
import { type Picks, plainScope } from "./outbox.ts";
import { deskStore, useStore } from "./store.ts";

const EMPTY = { options: [], text: "" } as const;
const DRAFT = "picks";
function readPicks(key: string): Picks {
  try {
    return JSON.parse(getDraft(plainScope(key), DRAFT) ?? "{}") as Picks;
  } catch {
    return {};
  }
}
const isEmpty = (picks: Picks) =>
  Object.values(picks).every((pick) => pick.options.length === 0 && pick.text.trim() === "");
export const hasPlainPicks = (key: string) => !isEmpty(readPicks(key));

const recommendedOf = (question: PlainQuestion) =>
  question.options.find((option) => option.recommended);

/** What the thread reads: the same lines T3 writes for a card without a page. */
function wordsOf(questions: readonly PlainQuestion[], picks: Picks) {
  const lines = questions.flatMap((question) => {
    const { options, text } = picks[question.id] ?? EMPTY;
    const chosen = question.options.filter((option) => options.includes(option.id));
    const words = text.trim();
    const answers = [
      ...chosen.map((option) => `✓ ${option.label}`),
      ...(words ? [chosen.length > 0 ? `Коментар: ${words}` : words] : []),
    ];
    return questions.length > 1 && answers.length > 0 ? [question.text, ...answers, ""] : answers;
  });
  return lines.join("\n").trim();
}

function OptionRow(props: {
  readonly option: PlainOption;
  readonly digit: number | null;
  readonly multiple: boolean;
  readonly checked: boolean;
  readonly lit: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
}) {
  const { option, checked, multiple } = props;
  return (
    <button
      type="button"
      role={multiple ? "checkbox" : "radio"}
      aria-checked={checked}
      disabled={props.disabled}
      onClick={props.onToggle}
      className={cn(
        "flex min-h-9 w-full cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors disabled:cursor-default pointer-coarse:min-h-11 pointer-coarse:items-center",
        checked ? "bg-info/10" : "hover:bg-muted",
        props.lit && "ring-2 ring-ring/60",
      )}
    >
      <span className="flex h-5.5 shrink-0 items-center gap-2">
        <span
          className={cn(
            "flex size-4 items-center justify-center border transition-colors",
            multiple ? "rounded" : "rounded-full",
            checked
              ? "border-primary bg-primary text-primary-foreground"
              : option.recommended
                ? "border-success bg-success/20"
                : "border-muted-foreground/50",
          )}
        >
          {checked ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
        </span>
        {props.digit === null ? null : <Kbd className="max-md:hidden">{props.digit}</Kbd>}
      </span>
      <span className="min-w-0 flex-1 text-sm leading-relaxed">
        {option.label}
        {option.hint ? (
          <span className="block text-muted-foreground text-xs leading-relaxed">{option.hint}</span>
        ) : null}
      </span>
    </button>
  );
}

function PlainFreeText(props: {
  readonly cardKey: string;
  readonly question: PlainQuestion;
  readonly text: string;
  readonly closed: boolean;
  readonly active: boolean;
  readonly onChange: (text: string) => void;
  readonly onDictated: (spoken: string) => void;
}) {
  const { question, text, closed, active } = props;
  const owner = `plain:${props.cardKey}:${question.id}`;
  const dictation = useStore(dictationStore);
  const recordingHere = dictation.owner === owner && dictation.phase !== "idle";

  useEffect(() => {
    if (closed || !active) cancelDictation(owner);
  }, [closed, active, owner]);
  useEffect(() => () => cancelDictation(owner), [owner]);

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex items-end gap-1.5">
        <textarea
          aria-label={question.options.length > 0 ? "Коментар" : question.text}
          placeholder={question.options.length > 0 ? "Своє або коментар" : "Відповідь"}
          rows={1}
          value={text}
          readOnly={closed}
          onChange={(event) => props.onChange(event.target.value)}
          className="field-sizing-content block max-h-60 min-h-9 min-w-0 flex-1 resize-none rounded-md border border-input bg-transparent px-2.5 py-1.5 text-base focus:border-primary/70 focus:outline-none md:text-sm pointer-coarse:min-h-11 pointer-coarse:py-2.5"
        />
        {closed || recordingHere ? null : (
          <MicButton owner={owner} label="Надиктувати коментар" onText={props.onDictated} />
        )}
      </div>
      {recordingHere ? (
        <div className="flex items-center rounded-xl border border-border bg-muted/40 px-1.5 py-1">
          <DictationBar owner={owner} />
        </div>
      ) : null}
    </div>
  );
}

/** A question, a permission, a plan or a failure: a waiting card that has no page of its own. */
export function PlainCard(props: {
  readonly card: DeskCard;
  readonly front: boolean;
  readonly closed: boolean;
  readonly onSend: (text: string, picks: Picks) => void;
  readonly onDone: () => void;
}) {
  const { card, front, closed } = props;
  const { body, questions } = card.plain ?? { body: "", questions: [] };
  const [picks, setPicks] = useState(() => readPicks(card.key));
  const [cursor, setCursor] = useState(-1);
  const onDesk = useStore(deskStore);
  const boxRef = useRef<HTMLDivElement>(null);

  const change = (
    question: PlainQuestion,
    update: Partial<Picks[string]> | ((current: Picks[string]) => Partial<Picks[string]>),
  ) => {
    setPicks((prev) => {
      const current = prev[question.id] ?? EMPTY;
      const patch = typeof update === "function" ? update(current) : update;
      const after = { ...prev, [question.id]: { ...current, ...patch } };
      setDraft(plainScope(card.key), DRAFT, isEmpty(after) ? null : JSON.stringify(after));
      return after;
    });
  };
  const toggle = (question: PlainQuestion, id: string) => {
    const { options } = picks[question.id] ?? EMPTY;
    const has = options.includes(id);
    change(question, {
      options: question.multiple
        ? has
          ? options.filter((other) => other !== id)
          : [...options, id]
        : has
          ? []
          : [id],
    });
  };

  const slots = questions.flatMap((question) =>
    question.options.map((option) => ({ question, option })),
  );
  const answered = (question: PlainQuestion) => {
    const pick = picks[question.id] ?? EMPTY;
    return pick.options.length > 0 || pick.text.trim() !== "";
  };
  const touched = !isEmpty(picks);
  // As in T3, one press takes what the agent recommends while he has picked nothing.
  const advice =
    !touched && questions.length > 0 && questions.every((question) => recommendedOf(question));
  const ready = questions.length > 0 && (advice || questions.every(answered));
  const send = () => {
    if (!ready || closed) return;
    const all: Picks = Object.fromEntries(
      questions.map((question) => [
        question.id,
        advice ? { options: [recommendedOf(question)!.id], text: "" } : picks[question.id]!,
      ]),
    );
    props.onSend(wordsOf(questions, all), all);
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
    if (document.querySelector("dialog[open]")) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const typing = target?.matches("textarea, input") === true;
    const { key, code } = event;
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(code)?.[1];
    if (key === "Enter") {
      if (event.repeat || target?.closest("button:not([role])")) return;
      send();
    } else if (typing && key === "Escape") boxRef.current?.focus();
    else if (typing || event.metaKey || event.ctrlKey) return;
    else if (key === "ArrowDown") setCursor(Math.min(cursor + 1, slots.length - 1));
    else if (key === "ArrowUp") setCursor(Math.max(cursor - 1, 0));
    else if (key === "Tab" && questions.length > 1) {
      const now = questions.indexOf(slots[cursor]?.question as PlainQuestion);
      const next = questions[(now + 1) % questions.length]!;
      const at = slots.findIndex((slot) => slot.question === next);
      if (at < 0) return;
      setCursor(at);
    } else if (key === " " && slots[cursor])
      toggle(slots[cursor].question, slots[cursor].option.id);
    else if (digit && slots.length > 0) {
      const question = slots[Math.max(0, cursor)]!.question;
      const option = question.options[Number(digit) - 1];
      if (!option) return;
      toggle(question, option.id);
      setCursor(slots.findIndex((slot) => slot.question === question && slot.option === option));
    } else if (code === "KeyC") boxRef.current?.querySelector("textarea")?.focus();
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    if (!front) return;
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    boxRef.current?.focus({ preventScroll: true });
    return () => window.removeEventListener("keydown", listener);
  }, [front]);

  return (
    <div ref={boxRef} tabIndex={-1} className="flex flex-col gap-3 p-1 focus:outline-none md:p-2">
      <div className="rounded-lg border border-border/80 bg-secondary p-4">
        <h3 className="mb-2 font-semibold text-base leading-snug">{card.title}</h3>
        {body ? (
          <Markdown
            text={body}
            // He must see all of a command before he allows it.
            className="text-sm leading-relaxed [&_pre]:whitespace-pre-wrap [&_pre]:pr-11"
          />
        ) : null}
      </div>
      {questions.map((question) => {
        const { options, text } = picks[question.id] ?? EMPTY;
        return (
          <section key={question.id} className="rounded-lg border border-border bg-card/50 p-4">
            <h4 className="mb-2 font-semibold text-sm">{question.text}</h4>
            <div role={question.multiple ? "group" : "radiogroup"} aria-label={question.text}>
              {question.options.map((option, index) => (
                <OptionRow
                  key={option.id}
                  option={option}
                  digit={onDesk && index < 9 ? index + 1 : null}
                  multiple={question.multiple}
                  checked={options.includes(option.id)}
                  lit={slots[cursor]?.question === question && slots[cursor]?.option === option}
                  disabled={closed}
                  onToggle={() => toggle(question, option.id)}
                />
              ))}
            </div>
            {question.freeText ? (
              <PlainFreeText
                cardKey={card.key}
                question={question}
                text={text}
                closed={closed}
                active={front}
                onChange={(nextText) => change(question, { text: nextText })}
                onDictated={(spoken) =>
                  change(question, (current) => ({
                    text: appendDictatedText(current.text, spoken),
                  }))
                }
              />
            ) : null}
          </section>
        );
      })}
      {closed ? null : questions.length === 0 ? (
        <div className="flex justify-end">
          <Button className="pointer-coarse:h-11 max-md:w-full" onClick={props.onDone}>
            <CheckIcon /> Зрозуміло, закрити
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {ready ? null : (
            <span className="text-muted-foreground text-xs">Дай відповідь на кожне питання.</span>
          )}
          <Button className="pointer-coarse:h-11 max-md:w-full" disabled={!ready} onClick={send}>
            <SendIcon className="size-3.5" />
            {advice ? "Прийняти рекомендоване" : "Надіслати"}
          </Button>
        </div>
      )}
    </div>
  );
}
