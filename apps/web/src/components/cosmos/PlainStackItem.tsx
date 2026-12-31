/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card stack is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import type { CosmosDecisionOption, CosmosStatusLine } from "@t3tools/contracts/cosmosConsole";
import * as Option from "effect/Option";
import {
  ArrowRightCircleIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  ClockIcon,
  OctagonAlertIcon,
  SendIcon,
} from "@t3tools/optimus-desk-ui/hugeicons";
import {
  appendDictatedText,
  cancelDictation,
  DeskButton,
  DeskKbd,
  DeskNotice,
  type DeskSlashCatalog,
  DictationBar,
  dictationStore,
  MicButton,
  SlashCommandMenu,
  useSlashCommandMenu,
  useStore,
} from "@t3tools/optimus-desk-ui";
import { useEffect, useRef, useState } from "react";

import {
  attachmentFallbackText,
  cardImagesAtom,
  hasFailedCardAttachments,
  isCardAttachmentsPreparing,
  readCardImages,
} from "../../cosmos/cardImages";
import type { StackItem } from "../../cosmos/cardStack";
import {
  decisionDraftsAtom,
  formatDecisionReplyText,
  hydrateDecisionFromProjection,
  isDraftReady,
  isUserOnlyRuntimeRequest,
  type LiveDecisionItem,
  updateDecisionDraft,
} from "../../cosmos/cosmosDecisions";
import { cn } from "../../lib/utils";
import { useEnvironmentThread } from "../../state/threads";
import { CardFilePickButton, CardImageStrip } from "./CardImageStrip";
import { useImageTokens } from "./useImageTokens";

function InlineCodeText({ text }: { readonly text: string }) {
  const tokens: Array<{ readonly key: string; readonly code: boolean; readonly value: string }> =
    [];
  let cursor = 0;
  for (const part of text.split(/(`[^`]+`)/g)) {
    const isCode = part.startsWith("`") && part.endsWith("`");
    tokens.push({
      key: `${cursor}:${part.length}`,
      code: isCode,
      value: isCode ? part.slice(1, -1) : part,
    });
    cursor += part.length;
  }
  return (
    <>
      {tokens.map((token) =>
        token.code ? (
          <code
            key={token.key}
            className="rounded-md border border-(--desk-line) bg-(--desk-subtle) px-1.5 py-px font-mono text-(--desk-ink) text-xs"
          >
            {token.value}
          </code>
        ) : (
          <span key={token.key}>{token.value}</span>
        ),
      )}
    </>
  );
}

/** 1:1 OpenUI `@status` block: nested items with green ✓, orange →, red clock/alert, grey ○. */
function OuiStatusBlock({
  title = "Прогрес",
  lines,
}: {
  readonly title?: string;
  readonly lines: ReadonlyArray<CosmosStatusLine>;
}) {
  if (lines.length === 0) return null;
  const seen = new Map<string, number>();
  const keyedLines = lines.map((line) => {
    const base = `${line.state}:${line.indent ?? 0}:${line.text}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: `${base}#${count}`, line };
  });
  return (
    <div className="border-(--desk-line-subtle) border-t pt-4">
      <h4 className="mb-2.5 font-medium text-(--desk-ink) text-sm">{title}</h4>
      <ul className="flex flex-col gap-1.5">
        {keyedLines.map(({ key, line }) => {
          const indentPx = (line.indent ?? 0) * 20;
          const isBlocked = line.state === "!";
          const isTodo = line.state === "-";
          return (
            <li
              key={key}
              style={indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined}
              className="flex items-start gap-2.5 text-sm leading-relaxed"
            >
              <span className="mt-0.5 flex size-4.5 shrink-0 items-center justify-center">
                {line.state === "+" ? (
                  <CheckCircle2Icon className="size-4 text-(--desk-ok)" />
                ) : line.state === ">" ? (
                  <ArrowRightCircleIcon className="size-4 text-(--desk-warn)" />
                ) : line.state === "~" ? (
                  <ClockIcon className="size-4 text-(--desk-danger)" />
                ) : line.state === "!" ? (
                  <OctagonAlertIcon className="size-4 text-(--desk-danger)" />
                ) : (
                  <CircleIcon className="size-4 text-(--desk-ink-3)" />
                )}
              </span>
              <span
                className={cn(
                  isBlocked
                    ? "text-(--desk-danger)"
                    : isTodo
                      ? "text-(--desk-ink-2)"
                      : "text-(--desk-ink)",
                )}
              >
                <InlineCodeText text={line.text} />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 1:1 OpenUI folded `@files` disclosure with per-file copy buttons. */
function OuiFilesDisclosure({ files }: { readonly files: ReadonlyArray<string> }) {
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  if (files.length === 0) return null;
  const copy = (path: string) => {
    void navigator.clipboard?.writeText(path);
    setCopiedPath(path);
    setTimeout(() => setCopiedPath((curr) => (curr === path ? null : curr)), 1400);
  };
  return (
    <details className="group border-(--desk-line-subtle) border-t pt-3 text-sm">
      <summary className="-mx-2 flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-xl px-2 font-medium text-(--desk-ink-2) text-(length:--desk-text-ui) transition-colors hover:bg-(--desk-subtle) hover:text-(--desk-ink) pointer-coarse:min-h-11">
        <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
        <span>Файли ({files.length})</span>
      </summary>
      <ul className="mt-1.5 flex flex-col gap-1.5 rounded-2xl border border-(--desk-line-subtle) p-3">
        {files.map((filePath) => (
          <li key={filePath} className="flex min-w-0 items-center justify-between gap-2">
            <span className="truncate font-mono text-(--desk-info) text-xs">{filePath}</span>
            <button
              type="button"
              onClick={() => copy(filePath)}
              className={cn(
                "shrink-0 cursor-pointer transition-colors rounded-full border border-(--desk-line) px-2.5 py-0.5 font-medium text-2xs pointer-coarse:min-h-11 pointer-coarse:min-w-11",
                copiedPath === filePath
                  ? "text-(--desk-ok)"
                  : "text-(--desk-ink-2) hover:bg-(--desk-fill-hover) hover:text-(--desk-ink)",
              )}
            >
              {copiedPath === filePath ? "copied" : "copy"}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** 1:1 OpenUI checkbox option row: green recommended checkbox, aligned Kbd, and circular `?` why popover. */
function OuiOptionRow({
  index,
  option,
  checked,
  lit,
  keyed,
  onToggle,
}: {
  readonly index: number;
  readonly option: CosmosDecisionOption;
  readonly checked: boolean;
  /** Space acts on this row. */
  readonly lit: boolean;
  /** The arrow keys brought the reader here. */
  readonly keyed: boolean;
  readonly onToggle: () => void;
}) {
  const [whyOpen, setWhyOpen] = useState(false);
  return (
    <div
      className={cn(
        "rounded-xl border px-2.5 py-2 transition-colors",
        checked
          ? "border-(--desk-selected-line) bg-(--desk-selected)"
          : lit
            ? "border-(--desk-line) bg-(--desk-subtle)"
            : "border-transparent hover:bg-(--desk-subtle)",
        keyed && "outline-(--desk-focus) outline-2 -outline-offset-1",
      )}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-lg text-left pointer-coarse:min-h-7"
        >
          <div className="flex h-5.5 shrink-0 items-center gap-2">
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
                checked
                  ? "border-(--desk-accent) bg-(--desk-accent) text-(--desk-on-accent)"
                  : option.recommended
                    ? "border-(--desk-ok) bg-(--desk-ok)/18"
                    : "border-(--desk-ink-3)",
              )}
            >
              {checked ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
            </span>
            <DeskKbd>{index + 1}</DeskKbd>
          </div>
          <span className="min-w-0 flex-1 text-(--desk-ink) text-sm leading-relaxed">
            {option.label}
          </span>
        </button>

        {option.why ? (
          <button
            type="button"
            aria-label="Пояснення"
            aria-expanded={whyOpen}
            onClick={(event) => {
              event.stopPropagation();
              setWhyOpen((prev) => !prev);
            }}
            className={cn(
              "relative mt-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full border font-medium text-2xs transition-colors pointer-coarse:after:absolute pointer-coarse:after:size-11",
              whyOpen
                ? "border-(--desk-info) text-(--desk-info)"
                : "border-(--desk-line-strong) text-(--desk-ink-2) hover:bg-(--desk-fill-hover) hover:text-(--desk-ink)",
            )}
          >
            ?
          </button>
        ) : null}
      </div>

      {whyOpen && option.why ? (
        <div className="mt-1.5 ml-13 text-(--desk-ink-2) text-(length:--desk-text-ui) leading-relaxed">
          {option.why}
        </div>
      ) : null}
    </div>
  );
}

type PlainItem = Extract<StackItem, { readonly cardId: null }>;

/** A note reads like a decision whose question is what to do next. */
function decisionOf(item: PlainItem): Omit<LiveDecisionItem, "source" | "decisionId" | "channel"> {
  if (item.kind === "decision") return item.decision;
  const { note } = item;
  return {
    ...note,
    author: null,
    trigger: note.body === note.title ? note.title : `${note.title}\n${note.body}`,
    proposal: null,
    question: "Наступні кроки",
    options: note.nextActions,
  };
}

/** A waiting plan, permission or note that has no page of its own. */
export function PlainStackItem(props: {
  readonly item: PlainItem;
  readonly slashCatalog?: DeskSlashCatalog | null | undefined;
  readonly onOpenThread?: (() => void) | undefined;
  readonly onSend: (text: string) => void;
}) {
  const { item } = props;
  const draft = useAtomValue(decisionDraftsAtom).get(item.key);
  const userOnlyRequest =
    item.kind === "decision" && isUserOnlyRuntimeRequest(item.thread, item.decision.decisionId);
  const needsThread = item.kind === "decision" && item.decision.source !== "cosmos";
  const threadState = useEnvironmentThread(
    needsThread ? item.environmentId : null,
    needsThread ? item.threadId : null,
  );
  const shown =
    needsThread && item.kind === "decision"
      ? hydrateDecisionFromProjection(item.decision, Option.getOrNull(threadState.data))
      : decisionOf(item);
  // The plan is the whole text; its lead and steps would repeat it.
  const isPlan =
    item.kind === "decision" && item.decision.source === "proposed-plan" && shown.proposal !== null;
  const [cursor, setCursor] = useState(0);
  const [cursorMoved, setCursorMoved] = useState(false);
  const moveCursor = (next: number) => {
    setCursor(next);
    setCursorMoved(true);
  };
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const commentText = draft?.customText ?? "";
  const [caret, setCaret] = useState(commentText.length);
  const dictationOwner = `plain:${item.key}`;
  const dictation = useStore(dictationStore);
  const recordingHere = dictation.owner === dictationOwner && dictation.phase !== "idle";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active dictation when this plain card unmounts
  useEffect(() => () => cancelDictation(dictationOwner), [dictationOwner]);
  const setText = (customText: string) =>
    updateDecisionDraft(item.key, (current) => ({ ...current, customText }));
  const onEdit = useImageTokens({
    cardKey: item.key,
    text: commentText,
    onText: setText,
    fieldRef: inputRef,
  });
  const slashMenu = useSlashCommandMenu({
    text: commentText,
    cursor: caret,
    catalog: props.slashCatalog,
    enabled: !recordingHere,
    onApply: (next) => {
      setText(next.text);
      setCaret(next.cursor);
      requestAnimationFrame(() => {
        const field = inputRef.current;
        if (!field) return;
        field.focus({ preventScroll: true });
        field.setSelectionRange(next.cursor, next.cursor);
      });
    },
  });
  const toggle = (optionId: string) =>
    updateDecisionDraft(item.key, (current) => ({
      ...current,
      selectedOptionIds: current.selectedOptionIds.includes(optionId)
        ? current.selectedOptionIds.filter((id) => id !== optionId)
        : [...current.selectedOptionIds, optionId],
    }));
  const attachments = useAtomValue(cardImagesAtom).get(item.key) ?? [];
  const hasImages = attachments.length > 0;
  const preparing = isCardAttachmentsPreparing(item.key);
  const hasFailed = hasFailedCardAttachments(item.key);
  const chosen = isDraftReady(draft);
  const ready = chosen || hasImages;
  const canSend =
    !userOnlyRequest && !preparing && !hasFailed && (ready || shown.options.length > 0);
  const submit = () => {
    if (userOnlyRequest) {
      props.onOpenThread?.();
      return;
    }
    if (canSend) {
      props.onSend(
        !chosen && hasImages
          ? attachmentFallbackText(readCardImages(item.key))
          : formatDecisionReplyText(shown, draft),
      );
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.altKey) return;
    const typing = event.target === inputRef.current;
    if (typing && slashMenu.onKeyDown(event as React.KeyboardEvent<HTMLElement>)) {
      event.stopPropagation();
      return;
    }
    const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
    if (event.key === "Enter" && !event.shiftKey) submit();
    else if (typing && event.key === "Escape") boxRef.current?.focus();
    else if (typing || event.metaKey || event.ctrlKey || event.shiftKey) return;
    else if (event.key === "ArrowDown")
      moveCursor(Math.min(cursor + 1, Math.max(0, shown.options.length - 1)));
    else if (event.key === "ArrowUp") moveCursor(Math.max(cursor - 1, 0));
    else if (event.key === " " && shown.options[cursor]) toggle(shown.options[cursor].id);
    else if (digit && shown.options[Number(digit) - 1])
      toggle(shown.options[Number(digit) - 1]!.id);
    else if (event.code === "KeyC") inputRef.current?.focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      ref={(box) => {
        boxRef.current = box;
        box?.focus({ preventScroll: true });
      }}
      tabIndex={-1}
      data-oui-plain
      onKeyDown={onKeyDown}
      className="flex flex-col gap-4 focus:outline-none"
    >
      {isPlan ? null : (
        <div className="rounded-2xl border border-(--desk-line-subtle) bg-(--desk-subtle)/70 p-4 text-(--desk-ink) text-sm leading-relaxed">
          {shown.author ? (
            <div className="mb-1 font-medium text-(--desk-ink-3) text-xs">{shown.author}</div>
          ) : null}
          <p className="whitespace-pre-wrap">
            <InlineCodeText text={shown.trigger} />
          </p>
          {[...shown.facts.map((fact) => `${fact.label}: ${fact.value}`), ...shown.details].map(
            (line) => (
              <p key={line} className="mt-1.5">
                <InlineCodeText text={line} />
              </p>
            ),
          )}
        </div>
      )}
      {shown.proposal ? (
        <DeskNotice
          tone="info"
          className="whitespace-pre-wrap p-4 text-(--desk-ink) text-sm leading-relaxed"
        >
          <InlineCodeText text={shown.proposal} />
        </DeskNotice>
      ) : null}
      <OuiStatusBlock lines={shown.statusLines} />
      <OuiFilesDisclosure files={shown.files} />
      <div className="border-(--desk-line-subtle) border-t pt-4 first:border-t-0 first:pt-0">
        <h3 className="mb-2 font-medium text-(--desk-ink) text-sm">{shown.question}</h3>
        {userOnlyRequest ? (
          props.onOpenThread ? (
            <div className="mt-3 flex items-center justify-end">
              <DeskButton onClick={props.onOpenThread}>Відкрити тред (⌘I)</DeskButton>
            </div>
          ) : null
        ) : (
          <>
            <div className="flex flex-col gap-1">
              {shown.options.map((option, index) => (
                <OuiOptionRow
                  key={option.id}
                  index={index}
                  option={option}
                  checked={draft?.selectedOptionIds.includes(option.id) ?? false}
                  lit={index === cursor}
                  keyed={cursorMoved && index === cursor}
                  onToggle={() => toggle(option.id)}
                />
              ))}
            </div>
            <div className="relative mt-3 flex flex-col gap-2">
              <SlashCommandMenu controller={slashMenu} />
              <div className="flex items-end gap-1.5">
                <textarea
                  ref={inputRef}
                  aria-label="Коментар"
                  aria-controls={slashMenu.open ? slashMenu.listboxId : undefined}
                  aria-expanded={slashMenu.open || undefined}
                  placeholder="Коментар"
                  rows={1}
                  value={commentText}
                  onChange={(event) => {
                    onEdit(event.target);
                    setCaret(event.target.selectionStart ?? event.target.value.length);
                  }}
                  onClick={(event) => {
                    setCaret(
                      event.currentTarget.selectionStart ?? event.currentTarget.value.length,
                    );
                  }}
                  onKeyUp={(event) => {
                    setCaret(
                      event.currentTarget.selectionStart ?? event.currentTarget.value.length,
                    );
                  }}
                  onSelect={(event) => {
                    setCaret(
                      event.currentTarget.selectionStart ?? event.currentTarget.value.length,
                    );
                  }}
                  className="min-h-9.5 min-w-0 flex-1 resize-y rounded-(--desk-r-control) border border-(--desk-line-strong) bg-(--desk-surface) px-3 py-2 text-(--desk-ink) text-sm leading-5 transition-colors placeholder:text-(--desk-ink-3) focus:border-(--desk-accent) focus:outline-none pointer-coarse:min-h-11 pointer-coarse:text-base"
                />
                {recordingHere ? null : (
                  <>
                    <CardFilePickButton
                      cardKey={item.key}
                      environmentId={item.environmentId}
                      className="size-9.5"
                    />
                    <MicButton
                      owner={dictationOwner}
                      label="Надиктувати коментар"
                      className="size-9.5"
                      onText={(spoken) => {
                        const next = appendDictatedText(commentText, spoken);
                        setText(next);
                        setCaret(next.length);
                      }}
                    />
                  </>
                )}
                <DeskButton disabled={!canSend} onClick={submit}>
                  <SendIcon />
                  {ready ? "Надіслати" : "Прийняти рекомендоване"}
                </DeskButton>
              </div>
              {recordingHere ? (
                <div className="flex items-center rounded-(--desk-r-control) border border-(--desk-line) bg-(--desk-subtle) p-1">
                  <DictationBar owner={dictationOwner} />
                </div>
              ) : null}
            </div>
            <CardImageStrip
              cardKey={item.key}
              environmentId={item.environmentId}
              className="mt-3"
            />
          </>
        )}
      </div>
    </div>
  );
}
