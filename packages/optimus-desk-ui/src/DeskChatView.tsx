// oxlint-disable effecttsgo/global-date -- browser chat view date formatting without Effect runtime
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "./hugeicons.tsx";
import { memo, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn } from "./cn.ts";
import { DeskWorkRow } from "./DeskCardsSidebar.tsx";
import { appendDictatedText, cancelDictation, dictationStore } from "./dictation.ts";
import { Markdown } from "./markdown.tsx";
import { DictationBar, MicButton } from "./mic.tsx";
import {
  addPhotosToScope,
  AttachmentKindIcon,
  clearScopePhotos,
  extractClipboardFiles,
  extractDroppedFiles,
  formatFileSize,
  hasDeskFileUploader,
  hasFailedScopePhotos,
  isScopePreparingPhotos,
  LatestScreenshotButton,
  PastePhotoButton,
  PhotoPickButton,
  PhotoStrip,
  readScopePhotos,
  removeScopePhotoById,
  useHasDeskFileUploader,
  useHasDeskLatestScreenshotLoader,
  useScopePhotos,
} from "./photos.tsx";
import { DeskButton } from "./primitives.tsx";
import { SlashCommandMenu, useSlashCommandMenu } from "./SlashCommandMenu.tsx";
import { createKeptStore, deskStore, minuteStore, useStore } from "./store.ts";
import {
  type DeskAttachment,
  type DeskChatEntry,
  type DeskChatPage,
  type DeskChatState,
  type DeskOutgoingMessage,
  type DeskSlashCatalog,
  type DeskWork,
  isDeskFileAttachment,
} from "./types.ts";

const clock = new Intl.DateTimeFormat("uk", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("uk", { day: "numeric", month: "long" });
const dayOf = (iso: string) => new Date(iso).toDateString();

function dayName(iso: string) {
  const now = new Date();
  if (dayOf(iso) === now.toDateString()) return "Сьогодні";
  now.setDate(now.getDate() - 1);
  return dayOf(iso) === now.toDateString() ? "Учора" : day.format(new Date(iso));
}

export const deskChatTextStore = createKeptStore("desk:message", "");

function AgentEntry({
  entry,
  onOpenThread,
}: {
  readonly entry: DeskChatEntry;
  readonly onOpenThread?: ((environmentId: string, threadId: string) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const summary = entry.text.replace(/```\w*\n?|\*\*|`/g, "").trim();
  return (
    <div className="max-w-[92%] overflow-hidden rounded-[16px] border border-(--desk-line) bg-(--desk-surface) text-sm md:max-w-[80%]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="-outline-offset-2 flex w-full cursor-pointer items-start gap-2 rounded-[16px] px-3 py-2.5 text-left text-(length:--desk-text-ui) transition-colors hover:bg-(--desk-subtle) pointer-coarse:min-h-11"
      >
        <ChevronRightIcon
          className={cn("mt-0.5 size-3.5 shrink-0 text-(--desk-ink-3)", open && "rotate-90")}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{entry.name ?? "Агент"}</span>
          {open ? null : <span className="line-clamp-2 text-(--desk-ink-2)">{summary}</span>}
        </span>
        <time className="shrink-0 text-(--desk-ink-3) text-2xs tabular-nums">
          {clock.format(new Date(entry.at))}
        </time>
      </button>
      {open ? (
        <Markdown
          text={entry.text}
          onOpenThread={onOpenThread}
          className="px-4 pb-3.5 text-sm leading-relaxed"
        />
      ) : null}
    </div>
  );
}

const EntryRow = memo(function EntryRow(props: {
  readonly entry: DeskChatEntry;
  readonly newDay: boolean;
  readonly environmentId: string;
  readonly visible: boolean;
  readonly onOpenThread?: ((environmentId: string, threadId: string) => void) | undefined;
  readonly renderInlinePage?:
    | ((
        page: DeskChatPage,
        ctx: { readonly environmentId: string; readonly visible: boolean },
      ) => ReactNode)
    | undefined;
}) {
  const { entry } = props;
  const time = clock.format(new Date(entry.at));
  return (
    <li data-entry={entry.id} className="flex flex-col">
      {props.newDay ? (
        <p className="pt-2 pb-5 text-center font-medium text-(--desk-ink-3) text-xs">
          {dayName(entry.at)}
        </p>
      ) : null}
      {entry.from === "tao" ? (
        <div className="flex flex-col items-end gap-1">
          <div className="min-w-0 max-w-[86%] rounded-(--desk-r-panel) border border-(--desk-line) bg-(--desk-subtle) px-4 py-2.5 text-(--desk-ink) md:max-w-[80%]">
            <Markdown
              text={entry.text}
              onOpenThread={props.onOpenThread}
              className="user-message-markdown leading-relaxed"
            />
          </div>
          <time className="px-1 text-(--desk-ink-3) text-2xs tabular-nums">{time}</time>
        </div>
      ) : entry.from === "agent" ? (
        <AgentEntry entry={entry} onOpenThread={props.onOpenThread} />
      ) : (
        <div className="min-w-0 px-1">
          {entry.text ? (
            <Markdown
              text={entry.text}
              streaming={entry.streaming}
              onOpenThread={props.onOpenThread}
              className="text-[0.9375rem] leading-relaxed"
            />
          ) : null}
          {entry.streaming ? null : (
            <time className="mt-1 block text-(--desk-ink-3) text-2xs tabular-nums">{time}</time>
          )}
        </div>
      )}
      {props.renderInlinePage
        ? entry.pages.map((page) => (
            <div key={page.pageId}>
              {props.renderInlinePage!(page, {
                environmentId: props.environmentId,
                visible: props.visible,
              })}
            </div>
          ))
        : null}
    </li>
  );
});

function OutgoingRow(props: {
  readonly message: DeskOutgoingMessage;
  readonly online: boolean;
  readonly onResend?: ((message: DeskOutgoingMessage) => void) | undefined;
  readonly onEdit?: ((message: DeskOutgoingMessage) => void) | undefined;
}) {
  const { message, online } = props;
  const failed = message.failed !== undefined;
  const photos = message.attachments ?? [];
  const photoCount = message.attachmentCount ?? photos.length;
  return (
    <li className="flex flex-col items-end gap-1">
      <div
        className={cn(
          "min-w-0 max-w-[86%] whitespace-pre-wrap rounded-(--desk-r-panel) border bg-(--desk-subtle) px-4 py-2.5 text-(--desk-ink) leading-relaxed [overflow-wrap:anywhere] md:max-w-[80%]",
          failed
            ? "border-[color-mix(in_oklab,var(--desk-danger)_50%,var(--desk-line))]"
            : "border-(--desk-line) opacity-75",
        )}
      >
        {photos.length > 0 ? (
          <div className={cn("flex flex-wrap gap-1.5", message.text && "mb-2")}>
            {photos.map((attachment) =>
              isDeskFileAttachment(attachment) ? (
                <div
                  key={`${attachment.id}:${attachment.name}:${attachment.sizeBytes}`}
                  className="flex max-w-52 items-center gap-2 rounded-[12px] border border-(--desk-line) bg-(--desk-surface) px-2.5 py-1.5 text-xs"
                >
                  <AttachmentKindIcon
                    mimeType={attachment.mimeType}
                    name={attachment.name}
                    className="size-4 shrink-0 text-(--desk-ink-2)"
                  />
                  <span className="min-w-0 flex-1 truncate">{attachment.name}</span>
                  <span className="shrink-0 text-(--desk-ink-3) text-2xs tabular-nums">
                    {formatFileSize(attachment.sizeBytes)}
                  </span>
                </div>
              ) : (
                <img
                  key={`${attachment.name}:${attachment.sizeBytes}:${attachment.dataUrl.slice(-24)}`}
                  src={attachment.dataUrl}
                  alt={attachment.name}
                  className="size-16 rounded-[12px] object-cover"
                />
              ),
            )}
          </div>
        ) : photoCount > 0 ? (
          <p className={cn("text-xs opacity-80", message.text && "mb-1")}>Вкладень: {photoCount}</p>
        ) : null}
        {message.text}
      </div>
      {failed ? (
        <div role="alert" className="flex max-w-[86%] flex-wrap items-center justify-end gap-2">
          <p className="text-(--desk-danger) text-(length:--desk-text-ui)">
            Не дійшло. {message.failed}
          </p>
          {message.missingAttachments || !props.onResend ? null : (
            <DeskButton variant="outline" size="xs" onClick={() => props.onResend!(message)}>
              Ще раз
            </DeskButton>
          )}
          {props.onEdit ? (
            <DeskButton variant="ghost" size="xs" onClick={() => props.onEdit!(message)}>
              Виправити
            </DeskButton>
          ) : null}
        </div>
      ) : message.arrivedAt !== undefined ? (
        <p className="inline-flex items-center gap-1 px-1 text-(--desk-ok) text-2xs">
          <CheckIcon className="size-3" strokeWidth={2.5} /> Надіслано
        </p>
      ) : (
        <p className="px-1 text-(--desk-ink-3) text-2xs">
          {online ? "Надсилаю…" : "Чекає на зв'язок, дійде саме"}
        </p>
      )}
    </li>
  );
}

export function DeskWorkTray(props: {
  readonly work: readonly DeskWork[];
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onOpenWork?: ((work: DeskWork) => void) | undefined;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = props.open ?? localOpen;
  const setOpen = (next: boolean) => {
    if (props.onOpenChange) props.onOpenChange(next);
    else setLocalOpen(next);
  };
  const now = useStore(minuteStore);
  const { work } = props;
  if (work.length === 0) return null;
  const working = work.filter((item) => item.state !== "later");
  const later = work.filter((item) => item.state === "later");
  const hasRunning = working.some((item) => item.state === "running");
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;

  return (
    <div className="shrink-0 border-(--desk-line-subtle) border-b bg-(--desk-surface)">
      <div className="mx-auto w-full max-w-(--chat-content-max-width)">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-outline-offset-2 flex h-10 w-full cursor-pointer items-center gap-3 px-3 text-left text-(--desk-ink-2) text-xs transition-colors hover:text-(--desk-ink) md:px-6 pointer-coarse:h-11"
        >
          {working.length > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  hasRunning ? "bg-(--desk-info)" : "border border-(--desk-ink-3)",
                )}
              />
              <span className={cn(hasRunning && "font-medium text-(--desk-ink)")}>
                У роботі {working.length}
              </span>
            </span>
          ) : null}
          {later.length > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-1.5 shrink-0 rounded-full border border-(--desk-ink-3)" />
              <span>Повернуться пізніше {later.length}</span>
            </span>
          ) : null}
          <span className="flex-1" />
          <Chevron className="size-3.5 shrink-0" />
        </button>
        {open ? (
          <div className="max-h-[min(40dvh,max(4.5rem,calc(var(--desk-chat-root-h,100dvh)-18.5rem)))] overflow-y-auto border-(--desk-line-subtle) border-t px-2 pt-1.5 pb-2.5 md:px-4">
            {working.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                {later.length > 0 ? (
                  <p className="px-2.5 pt-0.5 pb-0.5 font-medium text-(--desk-ink-3) text-xs">
                    У роботі
                  </p>
                ) : null}
                {working.map((item) => (
                  <DeskWorkRow key={item.key} work={item} now={now} onOpen={props.onOpenWork} />
                ))}
              </div>
            ) : null}
            {later.length > 0 ? (
              <div className={cn("flex flex-col gap-0.5", working.length > 0 && "mt-2")}>
                <p className="px-2.5 pt-0.5 pb-0.5 font-medium text-(--desk-ink-3) text-xs">
                  Повернуться пізніше
                </p>
                {later.map((item) => (
                  <DeskWorkRow key={item.key} work={item} now={now} onOpen={props.onOpenWork} />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function focusTextareaAtEnd(field: HTMLTextAreaElement) {
  field.focus({ preventScroll: true });
  const end = field.value.length;
  field.setSelectionRange(end, end);
  field.scrollTop = field.scrollHeight;
}

/** Scrolls a focused textarea just enough to keep the caret line visible after a height shrink. */
function keepTextareaCaretInView(field: HTMLTextAreaElement) {
  const caret =
    (field.selectionDirection === "backward" ? field.selectionStart : field.selectionEnd) ??
    field.selectionStart ??
    field.value.length;
  if (caret >= field.value.length) {
    field.scrollTop = field.scrollHeight;
    return;
  }
  const style = getComputedStyle(field);
  const mirror = document.createElement("div");
  mirror.style.position = "fixed";
  mirror.style.visibility = "hidden";
  mirror.style.pointerEvents = "none";
  mirror.style.top = "-9999px";
  mirror.style.left = "-9999px";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  mirror.style.wordBreak = style.wordBreak;
  mirror.style.boxSizing = "border-box";
  mirror.style.width = `${field.clientWidth}px`;
  mirror.style.font = style.font;
  mirror.style.letterSpacing = style.letterSpacing;
  mirror.style.lineHeight = style.lineHeight;
  mirror.style.padding = style.padding;
  mirror.style.border = "0";
  mirror.textContent = field.value.slice(0, caret);
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  try {
    const lineHeight = Number.parseFloat(style.lineHeight) || 24;
    const padTop = Number.parseFloat(style.paddingTop) || 0;
    const padBottom = Number.parseFloat(style.paddingBottom) || 0;
    const caretTop = marker.offsetTop;
    const caretBottom = caretTop + Math.max(marker.offsetHeight, lineHeight);
    if (caretTop < field.scrollTop + padTop) {
      field.scrollTop = Math.max(0, caretTop - padTop);
    } else if (caretBottom > field.scrollTop + field.clientHeight - padBottom) {
      field.scrollTop = Math.max(0, caretBottom - field.clientHeight + padBottom);
    }
  } finally {
    mirror.remove();
  }
}

function DeskComposer(props: {
  readonly visible: boolean;
  readonly photoScope: string;
  readonly environmentId?: string | undefined;
  readonly dragging?: boolean | undefined;
  readonly text: string;
  readonly onTextChange: (next: string) => void;
  readonly slashCatalog?: DeskSlashCatalog | null | undefined;
  readonly pendingShareFocus?: boolean | undefined;
  readonly onShareFocusHandled?: (() => void) | undefined;
  readonly onFocusEnter?: (() => void) | undefined;
  readonly onFocusLeave?: (() => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly onSend: (text: string, attachments: readonly DeskAttachment[]) => void;
  readonly onAfterSend: () => void;
}) {
  const {
    visible,
    photoScope,
    environmentId,
    text,
    onTextChange,
    pendingShareFocus,
    onShareFocusHandled,
  } = props;
  const onDesk = useStore(deskStore);
  const dictation = useStore(dictationStore);
  const supportsFiles = useHasDeskFileUploader();
  const supportsLatestScreenshot = useHasDeskLatestScreenshotLoader();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const pinnedBottomRef = useRef(true);
  const [cursor, setCursor] = useState(text.length);
  const { photos, preparing, hasFailed } = useScopePhotos(photoScope);
  const dictating = dictation.owner === photoScope && dictation.phase !== "idle";
  const canSend =
    !dictating && !preparing && !hasFailed && (text.trim() !== "" || photos.length > 0);

  const syncPinnedBottom = (field: HTMLTextAreaElement) => {
    const caretAtEnd = (field.selectionStart ?? field.value.length) >= field.value.length;
    if (document.activeElement === field) {
      pinnedBottomRef.current = caretAtEnd;
      return;
    }
    const atVisualBottom = field.scrollHeight - field.scrollTop - field.clientHeight <= 8;
    pinnedBottomRef.current = atVisualBottom;
  };

  const slashMenu = useSlashCommandMenu({
    text,
    cursor,
    catalog: props.slashCatalog,
    enabled: visible && !dictating,
    onApply: (next) => {
      onTextChange(next.text);
      setCursor(next.cursor);
      requestAnimationFrame(() => {
        const field = fieldRef.current;
        if (!field) return;
        field.focus({ preventScroll: true });
        field.setSelectionRange(next.cursor, next.cursor);
        if (next.cursor >= next.text.length) field.scrollTop = field.scrollHeight;
      });
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active microphone capture when the composer tab hides
  useEffect(() => {
    if (!visible) cancelDictation(photoScope);
  }, [visible, photoScope]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases microphone capture on unmount
  useEffect(() => () => cancelDictation(photoScope), [photoScope]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the desktop textarea when switching to the chat tab
  useEffect(() => {
    if (visible && onDesk) fieldRef.current?.focus({ preventScroll: true });
  }, [visible, onDesk]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM caret to the end of a Web Share Target draft after mount
  useEffect(() => {
    if (!visible || !pendingShareFocus || dictating) return;
    let cancelled = false;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      if (cancelled) return;
      const field = fieldRef.current;
      if (!field) return;
      focusTextareaAtEnd(field);
      onShareFocusHandled?.();
      raf2 = requestAnimationFrame(() => {
        if (cancelled || document.activeElement !== field) return;
        const end = field.value.length;
        field.setSelectionRange(end, end);
        field.scrollTop = field.scrollHeight;
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [visible, pendingShareFocus, dictating, onShareFocusHandled]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the bottom/caret visible when keyboard resize or attachment strip shrinks the textarea
  useEffect(() => {
    const field = fieldRef.current;
    if (!field || typeof ResizeObserver === "undefined") return;
    let lastHeight = field.clientHeight;
    const watch = new ResizeObserver(() => {
      const nextHeight = field.clientHeight;
      if (nextHeight === lastHeight) return;
      lastHeight = nextHeight;
      if (document.activeElement === field) {
        keepTextareaCaretInView(field);
      } else if (pinnedBottomRef.current) {
        field.scrollTop = field.scrollHeight;
      }
    });
    watch.observe(field);
    return () => watch.disconnect();
  }, []);

  const submit = () => {
    if (
      dictating ||
      !canSend ||
      isScopePreparingPhotos(photoScope) ||
      hasFailedScopePhotos(photoScope)
    )
      return;
    const attached = readScopePhotos(photoScope);
    props.onSend(text.trim(), attached);
    onTextChange("");
    setCursor(0);
    pinnedBottomRef.current = true;
    clearScopePhotos(photoScope);
    props.onAfterSend();
    if (onDesk) fieldRef.current?.focus({ preventScroll: true });
  };

  return (
    <div
      data-desk-composer=""
      className={cn(
        "relative flex flex-col rounded-(--desk-r-composer) border bg-(--desk-raised) px-2.5 pt-2.5 pb-1.5 shadow-(--desk-shadow-raised) transition-[border-color] focus-within:border-(--desk-accent)",
        props.dragging ? "border-(--desk-accent)" : "border-(--desk-line)",
      )}
    >
      <SlashCommandMenu controller={slashMenu} />
      <PhotoStrip
        photos={photos}
        singleRow
        scope={photoScope}
        onRemove={(id) => removeScopePhotoById(photoScope, id)}
        className="px-1 pb-1.5"
      />
      <textarea
        ref={fieldRef}
        data-optimus-input
        aria-label="Повідомлення для Optimus"
        aria-controls={slashMenu.open ? slashMenu.listboxId : undefined}
        aria-expanded={slashMenu.open || undefined}
        placeholder={props.placeholder ?? "Напиши Optimus"}
        rows={1}
        readOnly={dictating}
        enterKeyHint={onDesk ? "send" : "enter"}
        value={text}
        onFocus={props.onFocusEnter}
        onBlur={props.onFocusLeave}
        onScroll={(event) => {
          const field = event.currentTarget;
          if (document.activeElement === field) {
            pinnedBottomRef.current =
              (field.selectionStart ?? field.value.length) >= field.value.length &&
              field.scrollHeight - field.scrollTop - field.clientHeight <= 8;
            return;
          }
          pinnedBottomRef.current = field.scrollHeight - field.scrollTop - field.clientHeight <= 8;
        }}
        onPaste={(event) => {
          if (dictating) {
            event.preventDefault();
            return;
          }
          const files = extractClipboardFiles(event.clipboardData, hasDeskFileUploader());
          if (files.length === 0) return;
          event.preventDefault();
          void addPhotosToScope(photoScope, files, { environmentId });
        }}
        onChange={(event) => {
          if (dictating) return;
          const field = event.currentTarget;
          const caret = field.selectionStart ?? field.value.length;
          onTextChange(field.value);
          setCursor(caret);
          syncPinnedBottom(field);
          if (caret >= field.value.length) {
            requestAnimationFrame(() => {
              if (fieldRef.current === field && field.scrollHeight > field.clientHeight) {
                field.scrollTop = field.scrollHeight;
              }
            });
          }
        }}
        onClick={(event) => {
          setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
          syncPinnedBottom(event.currentTarget);
        }}
        onKeyUp={(event) => {
          setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
          syncPinnedBottom(event.currentTarget);
        }}
        onSelect={(event) => {
          setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
          syncPinnedBottom(event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (dictating) {
            if (event.key === "Enter") event.preventDefault();
            return;
          }
          if (slashMenu.onKeyDown(event)) return;
          if (event.nativeEvent.isComposing || !onDesk) return;
          if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
          event.preventDefault();
          submit();
        }}
        className={cn(
          "field-sizing-content block min-h-10 w-full min-w-0 resize-none overflow-y-auto overscroll-contain touch-pan-y bg-transparent px-1.5 py-1 text-(--desk-ink) text-base leading-6 placeholder:text-(--desk-ink-3) focus:outline-none md:text-[0.9375rem]",
          dictating && "opacity-75",
          photos.length > 0
            ? "max-h-[clamp(3rem,min(14rem,calc(var(--desk-chat-avail,55dvh)-14.5rem)),14rem)]"
            : "max-h-[clamp(3rem,min(17rem,calc(var(--desk-chat-avail,55dvh)-10rem)),17rem)]",
        )}
      />
      <div className="mt-0.5 flex items-center justify-between gap-1">
        {dictating ? (
          <DictationBar owner={photoScope} className="min-h-9 pointer-coarse:min-h-10" />
        ) : (
          <>
            <div className="flex items-center gap-0.5">
              {supportsLatestScreenshot ? (
                <LatestScreenshotButton
                  scope={photoScope}
                  environmentId={environmentId}
                  className="pointer-coarse:size-10"
                  onAttached={() => {
                    if (deskStore.get()) fieldRef.current?.focus({ preventScroll: true });
                  }}
                />
              ) : null}
              <PhotoPickButton
                scope={photoScope}
                environmentId={environmentId}
                mode="images"
                icon="photo"
                label={
                  supportsLatestScreenshot ? "Додати фото з галереї" : "Додати фото або скріншот"
                }
                className="pointer-coarse:size-10"
              />
              {!supportsLatestScreenshot ? (
                <PastePhotoButton
                  scope={photoScope}
                  environmentId={environmentId}
                  className="pointer-coarse:size-10"
                  onPasted={() => {
                    if (deskStore.get()) fieldRef.current?.focus({ preventScroll: true });
                  }}
                />
              ) : null}
              {supportsFiles ? (
                <PhotoPickButton
                  scope={photoScope}
                  environmentId={environmentId}
                  mode="files"
                  icon="attach"
                  label="Додати файл"
                  className="pointer-coarse:size-10"
                />
              ) : null}
            </div>
            <div className="flex items-center gap-1">
              <MicButton
                owner={photoScope}
                label="Голосове повідомлення"
                className="pointer-coarse:size-10"
                onText={(spoken) => {
                  const base = fieldRef.current?.value ?? text;
                  const next = appendDictatedText(base, spoken);
                  onTextChange(next);
                  setCursor(next.length);
                  pinnedBottomRef.current = true;
                  requestAnimationFrame(() => {
                    const field = fieldRef.current;
                    if (!field) return;
                    if (deskStore.get()) field.focus({ preventScroll: true });
                    field.scrollTop = field.scrollHeight;
                  });
                }}
              />
              <button
                type="button"
                aria-label="Надіслати"
                disabled={!canSend}
                onPointerDown={(event) => event.preventDefault()}
                onClick={submit}
                className={cn(
                  "desk-pressable flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full disabled:cursor-default pointer-coarse:size-10",
                  canSend
                    ? "bg-(--desk-accent) text-(--desk-on-accent) hover:bg-(--desk-accent-hover)"
                    : "bg-(--desk-subtle) text-(--desk-ink-3)",
                )}
              >
                <ArrowUpIcon className="size-4.5" strokeWidth={2.25} />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const END_PX = 48;
const LOAD_PX = 900;

export interface DeskChatViewProps {
  readonly visible: boolean;
  readonly chat: DeskChatState | null;
  readonly work?: readonly DeskWork[] | undefined;
  readonly online?: boolean | undefined;
  readonly olderProblem?: boolean | undefined;
  readonly onLoadOlder?: (() => void | Promise<void>) | undefined;
  readonly outgoing?: readonly DeskOutgoingMessage[] | undefined;
  readonly onResendOutgoing?: ((message: DeskOutgoingMessage) => void) | undefined;
  readonly onEditOutgoing?: ((message: DeskOutgoingMessage) => void) | undefined;
  readonly draft?: string | undefined;
  readonly onDraftChange?: ((next: string) => void) | undefined;
  readonly photoScope?: string | undefined;
  readonly slashCatalog?: DeskSlashCatalog | null | undefined;
  readonly onSend: (text: string, attachments: readonly DeskAttachment[]) => void;
  readonly renderInlinePage?:
    | ((
        page: DeskChatPage,
        ctx: { readonly environmentId: string; readonly visible: boolean },
      ) => ReactNode)
    | undefined;
  readonly onOpenThread?: ((environmentId: string, threadId: string) => void) | undefined;
  readonly onOpenWork?: ((work: DeskWork) => void) | undefined;
  readonly pendingShareFocus?: boolean | undefined;
  readonly onShareFocusHandled?: (() => void) | undefined;
  readonly onFocusEnter?: (() => void) | undefined;
  readonly onFocusLeave?: (() => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly emptyState?: ReactNode | undefined;
}

export function DeskChatView(props: DeskChatViewProps) {
  const { visible, chat, online = true, olderProblem = false, onLoadOlder } = props;
  const storedText = useStore(deskChatTextStore);
  const text = props.draft ?? storedText;
  const setText = props.onDraftChange ?? ((next: string) => deskChatTextStore.set(next));
  const photoScope = props.photoScope ?? "chat:composer";

  const rootRef = useRef<HTMLDivElement>(null);
  const trayWrapRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const atEnd = useRef(true);
  const size = useRef("");
  const [away, setAway] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [workTrayOpen, setWorkTrayOpen] = useState(false);
  const anchor = useRef<{ id: string; top: number } | null>(null);

  const entries = chat?.entries ?? [];
  const outgoing = props.outgoing ?? [];
  const firstId = entries[0]?.id;

  const toEnd = () => {
    atEnd.current = true;
    setAway(false);
    scrollerRef.current?.scrollTo({ top: scrollerRef.current.scrollHeight });
  };

  const askOlder = () => {
    const scroller = scrollerRef.current;
    if (
      !visible ||
      scroller === null ||
      !chat?.earlier ||
      !onLoadOlder ||
      scroller.scrollTop > LOAD_PX
    ) {
      return;
    }
    void onLoadOlder();
  };

  const onScroll = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const nowSize = `${scroller.scrollHeight}:${scroller.clientHeight}`;
    const grown = nowSize !== size.current;
    size.current = nowSize;
    if (grown && atEnd.current) scroller.scrollTop = scroller.scrollHeight;
    const rest = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    atEnd.current = rest <= END_PX;
    setAway(rest > scroller.clientHeight);
    const top = scroller.getBoundingClientRect().top;
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])].find(
      (it) => it.getBoundingClientRect().bottom > top,
    );
    anchor.current = row
      ? { id: row.dataset.entry!, top: row.getBoundingClientRect().top - top }
      : null;
    askOlder();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preserves DOM scroll anchor when older history prepends above the viewport
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const kept = anchor.current;
    if (!firstId || scroller === null || kept === null || atEnd.current) return;
    const row = listRef.current?.querySelector(`[data-entry="${CSS.escape(kept.id)}"]`);
    if (!row) return;
    const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (Math.abs(top - kept.top) > 1) scroller.scrollTop += top - kept.top;
  }, [firstId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests older history when the scroll container starts near the top
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (
      !visible ||
      scroller === null ||
      !chat?.earlier ||
      !onLoadOlder ||
      scroller.scrollTop > LOAD_PX
    ) {
      return;
    }
    void onLoadOlder();
  }, [visible, chat?.earlier, onLoadOlder]);

  const hasChat = chat !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes chat list resizes to keep the scroller pinned to the latest message
  useEffect(() => {
    const scroller = scrollerRef.current;
    const list = listRef.current;
    if (!hasChat || scroller === null || list === null) return;
    const watch = new ResizeObserver(() => {
      if (!atEnd.current) return;
      scroller.scrollTop = scroller.scrollHeight;
      size.current = `${scroller.scrollHeight}:${scroller.clientHeight}`;
    });
    watch.observe(scroller);
    watch.observe(list);
    return () => watch.disconnect();
  }, [hasChat]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks available height below WorkTray across ResizeObserver and visualViewport so composer and Send never clip off-screen
  useEffect(() => {
    const root = rootRef.current;
    if (!hasChat || !root) return;
    const vv = window.visualViewport;
    const sync = () => {
      const rect = root.getBoundingClientRect();
      const vvBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const visibleHeight = Math.max(0, Math.min(rect.height, vvBottom - rect.top));
      const roundedRoot = Math.max(0, Math.round(visibleHeight));
      if (roundedRoot > 0) root.style.setProperty("--desk-chat-root-h", `${roundedRoot}px`);
      if (
        roundedRoot > 0 &&
        roundedRoot < 460 &&
        document.activeElement?.hasAttribute("data-optimus-input")
      ) {
        setWorkTrayOpen(false);
      }
      const trayHeight = trayWrapRef.current?.offsetHeight ?? 0;
      const avail = Math.max(0, Math.round(visibleHeight - trayHeight));
      if (avail > 0) root.style.setProperty("--desk-chat-avail", `${avail}px`);
    };
    sync();
    const watch = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    watch?.observe(root);
    if (trayWrapRef.current) watch?.observe(trayWrapRef.current);
    vv?.addEventListener("resize", sync);
    window.addEventListener("resize", sync);
    return () => {
      watch?.disconnect();
      vv?.removeEventListener("resize", sync);
      window.removeEventListener("resize", sync);
    };
  }, [hasChat]);

  if (chat === null) {
    if (props.emptyState) return <>{props.emptyState}</>;
    return (
      <p role="status" className="m-auto p-6 text-(--desk-ink-2) text-(length:--desk-text-ui)">
        {online ? "Завантажую розмову…" : "З'єднуюся…"}
      </p>
    );
  }

  return (
    <div
      ref={rootRef}
      data-desk-chat-drop-target="true"
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        setDragging(false);
        const dropped = extractDroppedFiles(event.dataTransfer);
        const files = hasDeskFileUploader()
          ? dropped
          : dropped.filter((file) => file.type.startsWith("image/"));
        if (files.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        void addPhotosToScope(photoScope, files, { environmentId: chat.environmentId });
      }}
      className="relative flex min-h-0 flex-1 flex-col"
    >
      {dragging && visible ? (
        <div
          aria-hidden="true"
          data-desk-file-drop-overlay="true"
          className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-(--desk-r-surface) border-(--desk-accent) border-2 border-dashed bg-(--desk-canvas)/80"
        >
          <span className="rounded-full border border-(--desk-line) bg-(--desk-raised) px-4 py-2 font-medium text-(--desk-ink) text-(length:--desk-text-ui) shadow-(--desk-shadow-raised)">
            Відпусти файли, щоб прикріпити
          </span>
        </div>
      ) : null}
      <div ref={trayWrapRef} className="shrink-0">
        <DeskWorkTray
          work={props.work ?? []}
          open={workTrayOpen}
          onOpenChange={setWorkTrayOpen}
          onOpenWork={props.onOpenWork}
        />
      </div>
      <div
        ref={scrollerRef}
        data-chat-scroller
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-4 pb-3 scrollbar-gutter-both md:px-6"
      >
        <ol
          ref={listRef}
          aria-label="Розмова з Optimus"
          className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-5"
        >
          <li className="min-h-6 text-center text-(--desk-ink-3) text-xs">
            {chat.earlier === null ? (
              "Початок розмови"
            ) : olderProblem ? (
              <button
                type="button"
                className="min-h-11 cursor-pointer px-3 underline underline-offset-2"
                onClick={() => void onLoadOlder?.()}
              >
                Старіші повідомлення не завантажились. Ще раз
              </button>
            ) : (
              "Завантажую старіші…"
            )}
          </li>
          {entries.map((entry, index) => (
            <EntryRow
              key={entry.id}
              entry={entry}
              newDay={index === 0 || dayOf(entries[index - 1]!.at) !== dayOf(entry.at)}
              environmentId={chat.environmentId}
              visible={visible}
              onOpenThread={props.onOpenThread}
              renderInlinePage={props.renderInlinePage}
            />
          ))}
          {outgoing.map((message) => (
            <OutgoingRow
              key={message.requestId}
              message={message}
              online={online}
              onResend={props.onResendOutgoing}
              onEdit={props.onEditOutgoing}
            />
          ))}
          {chat.running ? (
            <li
              role="status"
              className="flex items-center gap-2 px-1 text-(--desk-ink-2) text-(length:--desk-text-ui)"
            >
              <span className="size-1.5 shrink-0 rounded-full bg-(--desk-info)" />
              <span className="min-w-0 truncate">{chat.activity ?? "Працює"}</span>
            </li>
          ) : null}
        </ol>
      </div>
      <div className="relative shrink-0 px-2 pt-1 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] md:px-6 md:pb-4">
        {away ? (
          <button
            type="button"
            aria-label="До останнього повідомлення"
            onClick={toEnd}
            className="desk-pressable -top-13 absolute right-4 flex size-9 cursor-pointer items-center justify-center rounded-full border border-(--desk-line) bg-(--desk-raised) text-(--desk-ink) shadow-(--desk-shadow-raised) hover:bg-(--desk-fill-hover) md:right-8 pointer-coarse:size-11"
          >
            <ArrowDownIcon className="size-4" />
          </button>
        ) : null}
        <div className="mx-auto w-full max-w-(--chat-content-max-width)">
          <DeskComposer
            visible={visible}
            photoScope={photoScope}
            environmentId={chat.environmentId}
            dragging={dragging}
            text={text}
            onTextChange={setText}
            slashCatalog={props.slashCatalog}
            pendingShareFocus={props.pendingShareFocus}
            onShareFocusHandled={props.onShareFocusHandled}
            onFocusEnter={() => {
              const rootHeight =
                rootRef.current?.getBoundingClientRect().height ?? window.innerHeight;
              if (rootHeight < 520) setWorkTrayOpen(false);
            }}
            onFocusLeave={props.onFocusLeave}
            placeholder={props.placeholder}
            onSend={props.onSend}
            onAfterSend={toEnd}
          />
        </div>
      </div>
    </div>
  );
}
