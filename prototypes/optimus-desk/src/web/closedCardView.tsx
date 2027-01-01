import { t3ThreadHref } from "@t3tools/optimus-desk-ui/deeplink";
import {
  appendDictatedText,
  cancelDictation,
  dictationStore,
} from "@t3tools/optimus-desk-ui/dictation";
import { CheckIcon, ChevronLeftIcon, RotateCcwIcon } from "@t3tools/optimus-desk-ui/hugeicons";
import { DictationBar, MicButton } from "@t3tools/optimus-desk-ui/mic";
import {
  addPhotosToScope,
  clearScopePhotos,
  extractDroppedFiles,
  hasFailedScopePhotos,
  isScopePreparingPhotos,
  PhotoPickButton,
  PhotoStrip,
  readScopePhotos,
  removeScopePhotoAt,
  removeScopePhotoById,
  restoreScopePhotos,
  useScopePhotos,
} from "@t3tools/optimus-desk-ui/photos";
import { PlainCard } from "@t3tools/optimus-desk-ui/plain";
import { DeskButton } from "@t3tools/optimus-desk-ui/primitives";
import { SlashCommandMenu, useSlashCommandMenu } from "@t3tools/optimus-desk-ui/SlashCommandMenu";
import { ageOf, useStore } from "@t3tools/optimus-desk-ui/store";
import type { DeskCard as UiDeskCard } from "@t3tools/optimus-desk-ui/types";
import { cardBucketOf } from "@t3tools/shared/cardPriority";
import { useEffect, useRef, useState } from "react";

import type { DeskAttachment, DeskCard } from "../shared/protocol.ts";
import { CardFooterMeta, CardHeaderBar } from "./cardChrome.tsx";
import { cn } from "./cn.ts";
import { type ClosedCard, closedPhotosOf, effectivePageIdOf, skillsStore } from "./desk.ts";
import { getDraft, setDraft } from "./drafts.ts";
import { reopenCard, replyClosedCard } from "./outbox.ts";
import { PageFrame } from "./page.tsx";

function toUiCard(card: DeskCard): UiDeskCard {
  return {
    ...card,
    ...(card.cardId === undefined ? {} : { hubCardId: card.cardId }),
  };
}

const CLOSED_ACTION: Readonly<Record<ClosedCard["action"], string>> = {
  answered: "Відповів",
  done: "Виконано",
  seen: "Переглянуто",
  closed: "Закрито",
};

const stripPageFooter = (text: string) => text.replace(/\n+— зі сторінки \S+\s*$/, "").trim();

export default function ClosedCardView(props: {
  readonly card: ClosedCard;
  readonly now: number;
  readonly visible: boolean;
  readonly onBack: () => void;
  readonly onReopened: () => void;
}) {
  const { card } = props;
  const skills = useStore(skillsStore);
  const dictation = useStore(dictationStore);
  const href = t3ThreadHref(card.environmentId, card.threadId);
  const photoScope = `closed:${card.key}`;
  const dictationOwner = `closed-reply:${card.key}`;
  const { photos } = useScopePhotos(photoScope);
  const commentRef = useRef<((spoken: string) => void) | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [, setCanComment] = useState(false);
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [sending, setSending] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);

  const recordingFallback = dictation.owner === dictationOwner && dictation.phase !== "idle";

  const slashMenu = useSlashCommandMenu({
    text,
    cursor,
    catalog: skills,
    enabled: props.visible && !recordingFallback,
    onApply: (next) => {
      setText(next.text);
      setCursor(next.cursor);
      requestAnimationFrame(() => {
        const field = textareaRef.current;
        if (!field) return;
        field.focus({ preventScroll: true });
        field.setSelectionRange(next.cursor, next.cursor);
      });
    },
  });

  useEffect(() => {
    const saved = closedPhotosOf(card.key);
    if (saved.length > 0 && readScopePhotos(photoScope).length === 0) {
      restoreScopePhotos(photoScope, saved);
    }
  }, [card.key, photoScope]);

  useEffect(() => {
    if (!props.visible) cancelDictation(dictationOwner);
  }, [props.visible, dictationOwner]);
  useEffect(() => () => cancelDictation(dictationOwner), [dictationOwner]);

  const sendAgain = async (bodyText: string, attachments?: readonly DeskAttachment[]) => {
    setSending(true);
    setProblem(null);
    try {
      const result = await replyClosedCard(card, bodyText, attachments);
      if (result.ok) return undefined;
      setProblem(result.message);
      return result.message;
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Не вдалося надіслати.";
      setProblem(msg);
      return msg;
    } finally {
      setSending(false);
    }
  };

  const handleReopen = async () => {
    if (reopening) return;
    setReopening(true);
    setProblem(null);
    try {
      const result = await reopenCard(card);
      if (result.ok) {
        props.onReopened();
        return;
      }
      setProblem(result.message);
    } finally {
      setReopening(false);
    }
  };

  const effectivePageId = effectivePageIdOf(card);
  const canReopen =
    effectivePageId !== null && card.action !== "answered" && card.canReopen !== false;
  const deskCardShape: DeskCard = {
    ...card,
    bucket: card.bucket ?? cardBucketOf(card),
    label: card.label ?? card.threadTitle,
    createdAt: card.createdAt ?? card.closedAt,
    pageId: effectivePageId,
    plain: card.plain ?? null,
  };

  const recordedAnswer = card.sentText ? stripPageFooter(card.sentText) : "";
  const canSendFollowUp =
    !sending &&
    !isScopePreparingPhotos(photoScope) &&
    !hasFailedScopePhotos(photoScope) &&
    (text.trim() !== "" || photos.length > 0);
  const submitFollowUp = async () => {
    if (!canSendFollowUp) return;
    const attachments = readScopePhotos(photoScope);
    const body =
      text.trim() || (attachments.length > 0 ? `Додано вкладень: ${attachments.length}` : "");
    const err = await sendAgain(body, attachments);
    if (err === undefined) {
      setText("");
      setCursor(0);
      clearScopePhotos(photoScope);
    }
  };

  return (
    <div className="my-auto mx-auto flex w-full max-w-240 flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <DeskButton variant="ghost" size="xs" onClick={props.onBack}>
          <ChevronLeftIcon className="size-3.5" />
          До черги
        </DeskButton>
        <div className="flex items-center gap-2">
          <span data-tone="result" className="desk-pill">
            <CheckIcon className="size-3.5" strokeWidth={2.5} />
            {CLOSED_ACTION[card.action]}
          </span>
          <span className="text-(--desk-ink-3) text-xs tabular-nums">
            {ageOf(card.closedAt, props.now)}
          </span>
        </div>
      </div>
      {problem ? (
        <p
          role="alert"
          data-tone="danger"
          className="desk-notice px-4 py-2.5 text-(--desk-danger) text-(length:--desk-text-ui)"
        >
          {problem}
        </p>
      ) : null}
      <div
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          if (!draggingFiles) setDraggingFiles(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDraggingFiles(false);
          }
        }}
        onDrop={(event) => {
          setDraggingFiles(false);
          const files = extractDroppedFiles(event.dataTransfer);
          if (files.length === 0) return;
          event.preventDefault();
          void addPhotosToScope(photoScope, files, { environmentId: card.environmentId });
        }}
        className={cn(
          "overflow-hidden rounded-(--desk-r-surface) border bg-(--desk-surface) transition-[border-color]",
          draggingFiles
            ? "border-(--desk-accent) ring-(--desk-focus) ring-2"
            : "border-(--desk-line)",
        )}
      >
        <CardHeaderBar card={deskCardShape} failed={false} />
        {effectivePageId ? (
          <PageFrame
            key={`closed:${card.key}`}
            environmentId={card.environmentId}
            pageId={effectivePageId}
            title={card.title}
            front={props.visible}
            keys={false}
            imageIds={photos.map((photo) => photo.id)}
            onAddImages={(files) =>
              void addPhotosToScope(photoScope, files, { environmentId: card.environmentId })
            }
            onRemoveImage={(index) => removeScopePhotoAt(photoScope, index)}
            onCanComment={setCanComment}
            commentRef={commentRef}
            onAnswer={(replyText) => {
              if (sending) return "Надсилаю…";
              if (isScopePreparingPhotos(photoScope))
                return "Зачекай, вкладення ще завантажуються.";
              if (hasFailedScopePhotos(photoScope))
                return "Прибери або перезавантаж файл із помилкою.";
              const attachments = readScopePhotos(photoScope);
              void sendAgain(replyText, attachments);
              return undefined;
            }}
          />
        ) : card.plain ? (
          <div className="p-4">
            <PlainCard
              card={toUiCard(deskCardShape)}
              front={props.visible}
              closed={false}
              slashCatalog={skills}
              readDraft={getDraft}
              writeDraft={setDraft}
              onSend={(replyText) => {
                if (!sending) void sendAgain(replyText);
              }}
              onDone={props.onBack}
            />
          </div>
        ) : (
          <div className="p-4">
            <h3 className="font-medium text-(--desk-ink) text-base leading-snug tracking-[-0.01em]">
              {card.title}
            </h3>
          </div>
        )}
        <div className="flex min-h-12 items-center justify-end border-(--desk-line-subtle) border-t px-4 py-1">
          <CardFooterMeta card={deskCardShape} now={props.now} />
        </div>
      </div>

      <section
        aria-label="Деталі рішення"
        className="flex flex-col gap-2.5 rounded-(--desk-r-panel) border border-(--desk-line) bg-(--desk-surface) p-3.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-(--desk-ink-2) text-xs">
            {recordedAnswer ? "Що ти вказав" : "Закрито без відповіді"}
          </span>
          <div className="flex items-center gap-1.5">
            {canReopen ? (
              <DeskButton
                variant="outline"
                size="xs"
                disabled={reopening}
                onClick={() => void handleReopen()}
              >
                <RotateCcwIcon className="size-3.5" />
                {reopening ? "Повертаю…" : "Повернути"}
              </DeskButton>
            ) : null}
            {href ? (
              <a
                href={href}
                target="_top"
                rel="noreferrer"
                className="desk-pressable inline-flex h-7 items-center justify-center rounded-[10px] px-2 font-medium text-(--desk-ink-2) text-xs hover:bg-(--desk-fill-hover) hover:text-(--desk-ink)"
              >
                У T3
              </a>
            ) : null}
          </div>
        </div>
        {recordedAnswer ? (
          <p className="whitespace-pre-wrap rounded-[14px] border border-(--desk-line-subtle) bg-(--desk-subtle) px-3.5 py-2.5 text-(--desk-ink) text-(length:--desk-text-ui) leading-relaxed">
            {recordedAnswer}
          </p>
        ) : null}
        {photos.length > 0 ? (
          <PhotoStrip
            photos={photos}
            scope={photoScope}
            numbered
            onRemove={(id) => removeScopePhotoById(photoScope, id)}
          />
        ) : null}
        <div className="relative flex flex-col gap-2">
          <SlashCommandMenu controller={slashMenu} />
          <div className="flex items-end gap-1.5">
            <PhotoPickButton
              scope={photoScope}
              environmentId={card.environmentId}
              icon="attach"
              className="size-9 shrink-0 rounded-[12px]"
            />
            <textarea
              ref={textareaRef}
              aria-label="Додати уточнення або файл"
              aria-controls={slashMenu.open ? slashMenu.listboxId : undefined}
              aria-expanded={slashMenu.open || undefined}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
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
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void submitFollowUp();
                }
              }}
              placeholder="Додати уточнення або файл…"
              rows={2}
              className="min-w-0 flex-1 resize-none rounded-(--desk-r-control) border border-(--desk-line-strong) bg-(--desk-subtle) px-3 py-2 text-(--desk-ink) text-base transition-colors placeholder:text-(--desk-ink-3) focus:border-(--desk-accent) focus:bg-(--desk-surface) focus:outline-none md:text-sm"
            />
            {recordingFallback ? null : (
              <MicButton
                owner={dictationOwner}
                label="Надиктувати уточнення"
                onText={(spoken) => {
                  setText((prev) => {
                    const next = appendDictatedText(prev, spoken);
                    setCursor(next.length);
                    return next;
                  });
                }}
              />
            )}
          </div>
          {recordingFallback ? (
            <div className="flex items-center rounded-(--desk-r-control) border border-(--desk-line) bg-(--desk-subtle) p-1">
              <DictationBar owner={dictationOwner} />
            </div>
          ) : null}
          {canSendFollowUp || sending ? (
            <div className="flex justify-end">
              <DeskButton
                size="xs"
                disabled={!canSendFollowUp}
                onClick={() => void submitFollowUp()}
              >
                {sending ? "Надсилаю…" : "Доповнити"}
              </DeskButton>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
