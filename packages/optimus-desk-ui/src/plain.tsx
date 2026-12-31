// oxlint-disable effecttsgo/global-date -- localStorage draft timestamps without Effect runtime
import { CheckIcon, SendIcon } from "./hugeicons.tsx";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "./cn.ts";
import { appendDictatedText, cancelDictation, dictationStore } from "./dictation.ts";
import { Markdown } from "./markdown.tsx";
import { DictationBar, MicButton } from "./mic.tsx";
import { DeskButton, DeskKbd } from "./primitives.tsx";
import { SlashCommandMenu, useSlashCommandMenu } from "./SlashCommandMenu.tsx";
import { deskStore, useStore } from "./store.ts";
import type {
  DeskCard,
  DeskPlainOption,
  DeskPlainPicks,
  DeskPlainQuestion,
  DeskSlashCatalog,
} from "./types.ts";

const EMPTY = { options: [], text: "" } as const;
const DRAFT_KEY = "picks";
const DRAFT_PREFIX = "desk:draft:";
const MAX_DRAFT_LENGTH = 16_384;

export const plainScope = (key: string) => `plain:${key}`;

function defaultReadDraft(scope: string, key: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${scope}:${key}`);
    return raw === null ? null : (JSON.parse(raw) as { value: string }).value;
  } catch {
    return null;
  }
}

function defaultWriteDraft(scope: string, key: string, value: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    const storageKey = `${DRAFT_PREFIX}${scope}:${key}`;
    if (value === null) localStorage.removeItem(storageKey);
    else if (value.length <= MAX_DRAFT_LENGTH) {
      localStorage.setItem(storageKey, JSON.stringify({ value, at: Date.now() }));
    }
  } catch {}
}

function readPicks(
  key: string,
  readDraft: (scope: string, draftKey: string) => string | null = defaultReadDraft,
): DeskPlainPicks {
  try {
    return JSON.parse(readDraft(plainScope(key), DRAFT_KEY) ?? "{}") as DeskPlainPicks;
  } catch {
    return {};
  }
}

const isEmptyPicks = (picks: DeskPlainPicks) =>
  Object.values(picks).every((pick) => pick.options.length === 0 && pick.text.trim() === "");

export function hasPlainPicks(
  key: string,
  readDraft: (scope: string, draftKey: string) => string | null = defaultReadDraft,
): boolean {
  return !isEmptyPicks(readPicks(key, readDraft));
}

const recommendedOf = (question: DeskPlainQuestion) =>
  question.options.find((option) => option.recommended);

export function formatPlainAnswer(
  questions: readonly DeskPlainQuestion[],
  picks: DeskPlainPicks,
): string {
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
  readonly option: DeskPlainOption;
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
        "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-[10px] border px-2.5 py-1.5 text-left transition-colors disabled:cursor-default",
        checked
          ? "border-(--desk-selected-line) bg-(--desk-selected)"
          : "border-transparent hover:bg-(--desk-subtle)",
        props.lit && "outline-(--desk-focus) outline-2 -outline-offset-1",
      )}
    >
      <span className="flex h-5.5 shrink-0 items-center gap-2">
        <span
          className={cn(
            "flex size-4 items-center justify-center border transition-colors",
            multiple ? "rounded-[5px]" : "rounded-full",
            checked
              ? "border-(--desk-accent) bg-(--desk-accent) text-(--desk-on-accent)"
              : option.recommended
                ? "border-(--desk-ok) bg-(--desk-ok)/18"
                : "border-(--desk-ink-3)",
          )}
        >
          {checked ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
        </span>
        {props.digit === null ? null : <DeskKbd className="max-md:hidden">{props.digit}</DeskKbd>}
      </span>
      <span className="min-w-0 flex-1 text-sm leading-relaxed">
        {option.label}
        {option.hint ? (
          <span className="block text-(--desk-ink-2) text-xs leading-relaxed">{option.hint}</span>
        ) : null}
      </span>
    </button>
  );
}

function PlainFreeText(props: {
  readonly cardKey: string;
  readonly question: DeskPlainQuestion;
  readonly text: string;
  readonly closed: boolean;
  readonly active: boolean;
  readonly slashCatalog?: DeskSlashCatalog | null | undefined;
  readonly onChange: (text: string) => void;
  readonly onDictated: (spoken: string) => void;
}) {
  const { question, text, closed, active, slashCatalog } = props;
  const owner = `plain:${props.cardKey}:${question.id}`;
  const dictation = useStore(dictationStore);
  const recordingHere = dictation.owner === owner && dictation.phase !== "idle";
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(text.length);

  const slashMenu = useSlashCommandMenu({
    text,
    cursor,
    catalog: slashCatalog,
    enabled: !closed && active && !recordingHere,
    onApply: (next) => {
      props.onChange(next.text);
      setCursor(next.cursor);
      requestAnimationFrame(() => {
        const field = fieldRef.current;
        if (!field) return;
        field.focus({ preventScroll: true });
        field.setSelectionRange(next.cursor, next.cursor);
      });
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active microphone dictation when the field becomes inactive or closed
  useEffect(() => {
    if (closed || !active) cancelDictation(owner);
  }, [closed, active, owner]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases microphone capture on unmount
  useEffect(() => () => cancelDictation(owner), [owner]);

  return (
    <div className="relative mt-3 flex flex-col gap-2">
      <SlashCommandMenu controller={slashMenu} />
      <div className="flex items-end gap-1.5">
        <textarea
          ref={fieldRef}
          aria-label={question.options.length > 0 ? "Коментар" : question.text}
          aria-controls={slashMenu.open ? slashMenu.listboxId : undefined}
          aria-expanded={slashMenu.open || undefined}
          placeholder={question.options.length > 0 ? "Своє або коментар" : "Відповідь"}
          rows={1}
          value={text}
          readOnly={closed}
          onChange={(event) => {
            props.onChange(event.target.value);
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
            slashMenu.onKeyDown(event);
          }}
          className="field-sizing-content block max-h-60 min-h-9.5 min-w-0 flex-1 resize-none rounded-(--desk-r-control) border border-(--desk-line-strong) bg-(--desk-surface) px-3 py-2 text-(--desk-ink) text-base leading-5 transition-colors placeholder:text-(--desk-ink-3) focus:border-(--desk-accent) focus:outline-none md:text-sm pointer-coarse:min-h-11 pointer-coarse:py-[11px]"
        />
        {closed || recordingHere ? null : (
          <MicButton owner={owner} label="Надиктувати коментар" onText={props.onDictated} />
        )}
      </div>
      {recordingHere ? (
        <div className="flex items-center rounded-(--desk-r-control) border border-(--desk-line) bg-(--desk-subtle) p-1">
          <DictationBar owner={owner} />
        </div>
      ) : null}
    </div>
  );
}

export interface PlainCardProps {
  readonly card: DeskCard;
  readonly front: boolean;
  readonly closed: boolean;
  readonly slashCatalog?: DeskSlashCatalog | null | undefined;
  readonly onOpenThread?: ((environmentId: string, threadId: string) => void) | undefined;
  readonly readDraft?: ((scope: string, key: string) => string | null) | undefined;
  readonly writeDraft?: ((scope: string, key: string, value: string | null) => void) | undefined;
  readonly onSend: (text: string, picks: DeskPlainPicks) => void;
  readonly onDone: () => void;
}

export function PlainCard(props: PlainCardProps) {
  const { card, front, closed } = props;
  const readDraft = props.readDraft ?? defaultReadDraft;
  const writeDraft = props.writeDraft ?? defaultWriteDraft;
  const { body, questions } = card.plain ?? { body: "", questions: [] };
  const [picks, setPicks] = useState(() => readPicks(card.key, readDraft));
  const [cursor, setCursor] = useState(-1);
  const onDesk = useStore(deskStore);
  const boxRef = useRef<HTMLDivElement>(null);

  const change = (
    question: DeskPlainQuestion,
    update:
      | Partial<DeskPlainPicks[string]>
      | ((current: DeskPlainPicks[string]) => Partial<DeskPlainPicks[string]>),
  ) => {
    setPicks((prev) => {
      const current = prev[question.id] ?? EMPTY;
      const patch = typeof update === "function" ? update(current) : update;
      const after: DeskPlainPicks = { ...prev, [question.id]: { ...current, ...patch } };
      writeDraft(
        plainScope(card.key),
        DRAFT_KEY,
        isEmptyPicks(after) ? null : JSON.stringify(after),
      );
      return after;
    });
  };

  const toggle = (question: DeskPlainQuestion, id: string) => {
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
  const answered = (question: DeskPlainQuestion) => {
    const pick = picks[question.id] ?? EMPTY;
    return pick.options.length > 0 || pick.text.trim() !== "";
  };
  const touched = !isEmptyPicks(picks);
  const advice =
    !touched && questions.length > 0 && questions.every((question) => recommendedOf(question));
  const ready = questions.length > 0 && (advice || questions.every(answered));
  const send = () => {
    if (!ready || closed) return;
    const all: DeskPlainPicks = Object.fromEntries(
      questions.map((question) => [
        question.id,
        advice ? { options: [recommendedOf(question)!.id], text: "" } : picks[question.id]!,
      ]),
    );
    props.onSend(formatPlainAnswer(questions, all), all);
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
    if (document.querySelector("dialog[open], [data-snooze-menu-open]")) return;
    if (location.hash === "#fleet" || document.documentElement.hasAttribute("data-fleet")) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (
      target?.closest(
        '[role="menu"], [role="listbox"], [role="dialog"], nav[role="tablist"], .fleet-panel',
      )
    ) {
      return;
    }
    const box = boxRef.current;
    if (
      box &&
      target &&
      target !== document.body &&
      target !== document.documentElement &&
      !box.contains(target)
    ) {
      return;
    }
    const typing = target?.matches("textarea, input") === true;
    const interactiveControl =
      target?.closest(
        'button:not([role="checkbox"]):not([role="radio"]), a, select, summary, [role="tab"], [role="menuitem"], [role="option"], [role="combobox"], [role="switch"]',
      ) !== null;
    const { key, code } = event;
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(code)?.[1];
    if (key === "Enter") {
      if (event.repeat || interactiveControl) return;
      send();
    } else if (typing && key === "Escape") {
      boxRef.current?.focus();
    } else if (typing || event.metaKey || event.ctrlKey) {
      return;
    } else if (key === "ArrowDown") {
      setCursor(Math.min(cursor + 1, slots.length - 1));
    } else if (key === "ArrowUp") {
      setCursor(Math.max(cursor - 1, 0));
    } else if (key === "Tab" && questions.length > 1) {
      const now = questions.indexOf(slots[cursor]?.question as DeskPlainQuestion);
      const next = questions[(now + 1) % questions.length]!;
      const at = slots.findIndex((slot) => slot.question === next);
      if (at < 0) return;
      setCursor(at);
    } else if (key === " " && slots[cursor]) {
      if (interactiveControl) return;
      toggle(slots[cursor].question, slots[cursor].option.id);
    } else if (digit && slots.length > 0) {
      const question = slots[Math.max(0, cursor)]!.question;
      const option = question.options[Number(digit) - 1];
      if (!option) return;
      toggle(question, option.id);
      setCursor(slots.findIndex((slot) => slot.question === question && slot.option === option));
    } else if (code === "KeyC") {
      boxRef.current?.querySelector("textarea")?.focus();
    } else {
      return;
    }
    event.preventDefault();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown and focuses the active plain card container
  useEffect(() => {
    if (!front) return;
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    boxRef.current?.focus({ preventScroll: true });
    return () => window.removeEventListener("keydown", listener);
  }, [front]);

  return (
    <div
      ref={boxRef}
      tabIndex={-1}
      data-oui-plain
      className="flex flex-col gap-3 focus:outline-none"
    >
      <div className="flex flex-col gap-1.5">
        <h3 className="font-semibold text-(--desk-ink) text-base leading-snug tracking-[-0.01em]">
          {card.title}
        </h3>
        {body ? (
          <Markdown
            text={body}
            onOpenThread={props.onOpenThread}
            className="text-sm leading-relaxed [&_pre]:whitespace-pre-wrap [&_pre]:pr-11"
          />
        ) : null}
      </div>
      {questions.map((question) => {
        const { options, text } = picks[question.id] ?? EMPTY;
        return (
          <section key={question.id} className="border-(--desk-line-subtle) border-t pt-3">
            <h4 className="mb-1.5 px-0.5 font-medium text-(--desk-ink-2) text-xs uppercase tracking-wide">
              {question.text}
            </h4>
            <div
              role={question.multiple ? "group" : "radiogroup"}
              aria-label={question.text}
              className="flex flex-col gap-0.5"
            >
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
                slashCatalog={props.slashCatalog}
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
          <DeskButton className="max-md:w-full" onClick={props.onDone}>
            <CheckIcon /> Зрозуміло, закрити
          </DeskButton>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {ready ? null : (
            <span className="text-(--desk-ink-2) text-(length:--desk-text-ui)">
              Дай відповідь на кожне питання.
            </span>
          )}
          <DeskButton className="max-md:w-full" disabled={!ready} onClick={send}>
            <SendIcon className="size-3.5" />
            {advice ? "Прийняти рекомендоване" : "Надіслати"}
          </DeskButton>
        </div>
      )}
    </div>
  );
}
