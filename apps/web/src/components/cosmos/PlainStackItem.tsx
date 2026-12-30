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
} from "lucide-react";
import {
  appendDictatedText,
  cancelDictation,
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
  type LiveDecisionItem,
  updateDecisionDraft,
} from "../../cosmos/cosmosDecisions";
import { cn } from "../../lib/utils";
import { useEnvironmentThread } from "../../state/threads";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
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
            className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground"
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
    <div className="rounded-lg border border-border bg-card/50 p-4">
      <h4 className="mb-2.5 text-base font-semibold leading-snug text-foreground">{title}</h4>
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
                  <CheckCircle2Icon className="size-4 text-success" />
                ) : line.state === ">" ? (
                  <ArrowRightCircleIcon className="size-4 text-warning" />
                ) : line.state === "~" ? (
                  <ClockIcon className="size-4 text-destructive" />
                ) : line.state === "!" ? (
                  <OctagonAlertIcon className="size-4 text-destructive" />
                ) : (
                  <CircleIcon className="size-4 text-muted-foreground" />
                )}
              </span>
              <span
                className={cn(
                  isBlocked
                    ? "text-destructive"
                    : isTodo
                      ? "text-muted-foreground"
                      : "text-foreground/90",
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
    <details className="group rounded-lg border border-border bg-card/40 px-3.5 py-2.5 text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground">
        <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
        <span>Файли ({files.length})</span>
      </summary>
      <ul className="mt-2.5 flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
        {files.map((filePath) => (
          <li key={filePath} className="flex min-w-0 items-center justify-between gap-2">
            <span className="truncate font-mono text-xs text-primary">{filePath}</span>
            <button
              type="button"
              onClick={() => copy(filePath)}
              className={cn(
                "shrink-0 rounded-full border px-2 py-0.5 text-2xs transition-colors",
                copiedPath === filePath
                  ? "border-success/60 text-success"
                  : "border-border text-muted-foreground hover:text-foreground",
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
  onToggle,
}: {
  readonly index: number;
  readonly option: CosmosDecisionOption;
  readonly checked: boolean;
  readonly onToggle: () => void;
}) {
  const [whyOpen, setWhyOpen] = useState(false);
  return (
    <div
      className={cn(
        "rounded-md px-2.5 py-2 transition-colors",
        checked ? "bg-info/10" : "hover:bg-muted/60",
      )}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
        >
          <div className="flex h-5.5 shrink-0 items-center gap-2">
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded border text-3xs font-bold transition-colors",
                checked
                  ? "border-primary bg-primary text-primary-foreground"
                  : option.recommended
                    ? "border-success bg-success/20"
                    : "border-muted-foreground/50 bg-transparent",
              )}
            >
              {checked ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
            </span>
            <Kbd className="shrink-0">{index + 1}</Kbd>
          </div>
          <span className="min-w-0 flex-1 text-sm leading-relaxed text-foreground">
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
              "mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-full border text-2xs font-semibold transition-colors",
              whyOpen
                ? "border-primary text-foreground"
                : "border-border text-muted-foreground hover:border-foreground/50 hover:text-foreground",
            )}
          >
            ?
          </button>
        ) : null}
      </div>

      {whyOpen && option.why ? (
        <div className="mt-1.5 ml-13 rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs leading-relaxed text-muted-foreground shadow-xs">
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
  readonly onSend: (text: string) => void;
}) {
  const { item } = props;
  const draft = useAtomValue(decisionDraftsAtom).get(item.key);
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
  const canSend = !preparing && !hasFailed && (ready || shown.options.length > 0);
  const submit = () => {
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
      setCursor(Math.min(cursor + 1, Math.max(0, shown.options.length - 1)));
    else if (event.key === "ArrowUp") setCursor(Math.max(cursor - 1, 0));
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
      className="flex flex-col gap-3.5 p-2 focus:outline-none"
    >
      {isPlan ? null : (
        <div className="rounded-lg border border-border/80 bg-secondary/35 p-4 text-sm leading-relaxed text-foreground/90">
          {shown.author ? (
            <div className="mb-1 text-muted-foreground text-xs">{shown.author}</div>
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
        <p className="whitespace-pre-wrap rounded-lg border border-info/30 bg-info/10 p-4 text-sm leading-relaxed">
          <InlineCodeText text={shown.proposal} />
        </p>
      ) : null}
      <OuiStatusBlock lines={shown.statusLines} />
      <OuiFilesDisclosure files={shown.files} />
      <div className="rounded-lg border border-border bg-card/50 p-4">
        <h3 className="mb-2 font-semibold text-sm">{shown.question}</h3>
        {shown.options.map((option, index) => (
          <div
            key={option.id}
            className={cn("rounded-md", index === cursor && "ring-2 ring-ring/60")}
          >
            <OuiOptionRow
              index={index}
              option={option}
              checked={draft?.selectedOptionIds.includes(option.id) ?? false}
              onToggle={() => toggle(option.id)}
            />
          </div>
        ))}
        <div className="relative mt-3 flex flex-col gap-2">
          <SlashCommandMenu controller={slashMenu} />
          <div className="flex items-end gap-2">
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
                setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
              }}
              onKeyUp={(event) => {
                setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
              }}
              onSelect={(event) => {
                setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
              }}
              className="min-w-0 flex-1 resize-y rounded-md border border-border bg-transparent px-2.5 py-1.5 text-sm focus:border-primary/70 focus:outline-none"
            />
            {recordingHere ? null : (
              <>
                <CardFilePickButton
                  cardKey={item.key}
                  environmentId={item.environmentId}
                  className="size-8"
                />
                <MicButton
                  owner={dictationOwner}
                  label="Надиктувати коментар"
                  className="size-8"
                  onText={(spoken) => {
                    const next = appendDictatedText(commentText, spoken);
                    setText(next);
                    setCaret(next.length);
                  }}
                />
              </>
            )}
            <Button size="sm" disabled={!canSend} onClick={submit}>
              <SendIcon className="size-3.5" />
              {ready ? "Надіслати" : "Прийняти рекомендоване"}
            </Button>
          </div>
          {recordingHere ? (
            <div className="flex items-center rounded-xl border border-border bg-muted/40 px-1.5 py-1">
              <DictationBar owner={dictationOwner} />
            </div>
          ) : null}
        </div>
        <CardImageStrip cardKey={item.key} environmentId={item.environmentId} className="mt-3" />
      </div>
    </div>
  );
}
