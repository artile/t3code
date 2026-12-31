// oxlint-disable effecttsgo/global-timers -- plain browser page without Effect runtime
import {
  addPhotosToScope,
  ageOf,
  appendDictatedText,
  cancelDictation,
  CardVoiceBar,
  clearScopePhotos,
  CollapsedQueueHint,
  DESK_KIND,
  DeskBadge,
  DeskButton,
  type DeskCard as UiDeskCard,
  DeskCardsSidebar,
  type DeskClosedCard,
  DeskEnvIcon,
  type DeskGroupScope,
  DeskKbd,
  DeskModelIcon,
  DeskProjectIcon,
  type DeskSidebarTab,
  DeskSnoozeMenu,
  deskBucketGroupKey,
  deskGroupKey,
  deskStore,
  DictationBar,
  dictationStore,
  extractDroppedFiles,
  findCollapsedDeskGroupIdFor,
  formatDeskSnoozeDetail,
  groupDeskItems,
  hasFailedScopePhotos,
  hasPlainPicks,
  isScopePreparingPhotos,
  MicButton,
  minuteStore,
  NOT_SENT,
  PhotoPickButton,
  PhotoStrip,
  PlainCard,
  readScopePhotos,
  removeScopePhotoAt,
  removeScopePhotoById,
  restoreScopePhotos,
  say,
  Sheet,
  SlashCommandMenu,
  t3ThreadHref,
  useScopePhotos,
  useSlashCommandMenu,
  useStore,
  visibleDeskGroupItems,
  visibleStore,
  wideStore,
} from "@t3tools/optimus-desk-ui";
import { cardBucketOf, selectNextCard } from "@t3tools/shared/cardPriority";
import {
  ArchiveRestoreIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  ClockIcon,
  ListIcon,
  RotateCcwIcon,
} from "@t3tools/optimus-desk-ui/hugeicons";
import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { CardMetadata } from "~/components/cosmos/CardMetadata";
import { splitCardQueue } from "../../../../packages/client-runtime/src/cardEdits.ts";
import type { DeskAttachment, DeskCard, DeskState } from "../shared/protocol.ts";
import { DeskBatchApproval } from "./batchApproval.tsx";
import { cn } from "./cn.ts";
import { DECISION_HINT, DecisionButtons } from "./decisionButtons.tsx";
import {
  asideStore,
  type ClosedCard,
  closedCardsStore,
  closedOverflowStore,
  closedPhotosOf,
  collapsedGroupsStore,
  deskStateStore,
  effectivePageIdOf,
  frontStore,
  goTo,
  isMachineOff,
  markSeen,
  onlineStore,
  pickedStore,
  seenStore,
  setPicked,
  showCard,
  skillsStore,
  snoozeCard,
  talkPagesStore,
  unsnoozeCard,
} from "./desk.ts";
import { getDraft, putDrafts, setDraft } from "./drafts.ts";
import { helpStore } from "./help.tsx";
import { driveCards, isResting, noteAdvance, noteSwap, setFront } from "./keys.ts";
import { hasDecisionOptions, isOutboundDecisionCard } from "./outboundDecision.ts";
import {
  answerCard,
  failedOf,
  leftKeys,
  markDone,
  outboundDecisionsStore,
  parcelsStore,
  reopenCard,
  replyClosedCard,
} from "./outbox.ts";
import { PageFrame } from "./page.tsx";

const EmptyHead = lazy(() => import("./head.tsx"));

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

function ClosedCardView(props: {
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
  const [text, setText] = useState(() => (card.sentText ? stripPageFooter(card.sentText) : ""));
  const [cursor, setCursor] = useState(() =>
    card.sentText ? stripPageFooter(card.sentText).length : 0,
  );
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

      {/* Extension below the closed card: shows what was decided + follow-up / file upload + reopen */}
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

const OffMachines = ({ state }: { readonly state: DeskState }) =>
  state.environments
    .filter((machine) => !machine.online)
    .map((machine) => (
      <p
        key={machine.id}
        role="status"
        data-tone="warn"
        className="desk-notice px-4 py-2.5 text-(--desk-ink) text-(length:--desk-text-ui)"
      >
        <span className="font-medium text-(--desk-warn)">{machine.label} не на зв'язку.</span>{" "}
        {machine.problem ?? "Його карток зараз тут не видно."}
      </p>
    ));

/** A step slides from its side; after an answer the next card comes forward from the stack. */
function playArrival(card: HTMLElement) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const { move } = frontStore.get();
  if (move === "open") return;
  const from =
    move === "advance"
      ? "translateY(-10px) scale(0.97)"
      : `translateX(${move === "next" ? 28 : -28}px)`;
  card.animate(
    [
      { opacity: move === "advance" ? 0.5 : 0, transform: from },
      { opacity: 1, transform: "none" },
    ],
    { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
}

const PAGE_KEYS = [
  [["↑", "↓"], "вибір"],
  [["Space"], "позначити"],
  [["Enter"], "надіслати"],
  [["c"], "коментар"],
  [["⌥↑", "⌥↓"], "гортати"],
] as const;

const BAR_BUTTON =
  "desk-pressable -outline-offset-2 flex h-14 min-w-11 flex-1 cursor-pointer items-center justify-center rounded-(--desk-r-control) text-(--desk-ink-2) active:bg-(--desk-subtle) hover:text-(--desk-ink) disabled:opacity-40 [&_svg]:size-5";

function CardHeaderBar(props: {
  readonly card: DeskCard;
  readonly failed: boolean;
  readonly className?: string;
}) {
  const { card } = props;
  const href = t3ThreadHref(card.environmentId, card.threadId);
  const badge = props.failed ? NOT_SENT : DESK_KIND[card.kind];
  return (
    <div
      className={cn(
        "flex min-h-12 min-w-0 items-center gap-2 border-(--desk-line-subtle) border-b px-4 py-1 text-(--desk-ink-2) text-sm",
        props.className,
      )}
    >
      <DeskProjectIcon label={card.label} icon={card.projectIcon} className="size-5 shrink-0" />
      <DeskModelIcon model={card.model} className="size-4 shrink-0" />
      <DeskEnvIcon
        label={card.environmentLabel}
        className="size-3.5 shrink-0 text-(--desk-ink-3)"
      />
      {href ? (
        <a
          href={href}
          target="_top"
          rel="noreferrer"
          aria-label={`Відкрити в T3: ${card.threadTitle}`}
          className="min-w-0 flex-1 truncate font-medium text-(--desk-ink) underline-offset-2 hover:underline"
        >
          {card.threadTitle}
        </a>
      ) : (
        <span className="min-w-0 flex-1 truncate font-medium text-(--desk-ink)">
          {card.threadTitle}
        </span>
      )}
      <DeskBadge {...badge} />
    </div>
  );
}

function CardFooterMeta(props: {
  readonly card: DeskCard;
  readonly now: number;
  readonly className?: string;
}) {
  const { card } = props;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-end gap-1.5 text-(--desk-ink-3) text-2xs",
        props.className,
      )}
    >
      <CardMetadata
        cardId={card.cardId}
        ticketId={card.ticketId}
        tier={card.tier}
        tierOverride={card.tierOverride}
        placement="top-end"
      />
      <span className="tabular-nums">{ageOf(card.createdAt, props.now)}</span>
    </div>
  );
}

const SWIPE_REVEAL = 40;
const SWIPE_ARM = 92;

/** Progressive rubber-band damping so the card clings gently until committed past SWIPE_ARM. */
function rubberBand(rawDx: number): number {
  const abs = Math.abs(rawDx);
  if (abs === 0) return 0;
  const damped = abs <= SWIPE_ARM ? abs * 0.62 : SWIPE_ARM * 0.62 + (abs - SWIPE_ARM) * 0.32;
  return Math.sign(rawDx) * Math.min(130, damped);
}

function swipeCardStyle(rawDx: number, exit: "left" | "right" | null) {
  if (exit !== null) {
    const sign = exit === "right" ? 1 : -1;
    return {
      transform: `translate3d(${sign * 115}%, 0, 0) rotate(${sign * 6}deg)`,
      opacity: 0,
      transition:
        "transform var(--desk-t-std) var(--desk-ease-exit), opacity var(--desk-t-std) var(--desk-ease)",
    } as const;
  }
  const offset = rubberBand(rawDx);
  if (offset !== 0) {
    return {
      transform: `translate3d(${offset}px, 0, 0) rotate(${offset * 0.025}deg)`,
      transition: "none",
    } as const;
  }
  return {
    transform: "translate3d(0, 0, 0) rotate(0deg)",
    transition: "transform var(--desk-t-slow) var(--desk-ease)",
  } as const;
}

function SwipeHint({
  dx,
  aside,
  exit,
}: {
  readonly dx: number;
  readonly aside: boolean;
  readonly exit: "left" | "right" | null;
}) {
  const abs = exit ? SWIPE_ARM : Math.abs(dx);
  if (abs < SWIPE_REVEAL) return null;
  const right = exit ? exit === "right" : dx > 0;
  const armed = abs >= SWIPE_ARM;
  const progress = Math.min(1, (abs - SWIPE_REVEAL) / (SWIPE_ARM - SWIPE_REVEAL));
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 flex items-center px-4 md:hidden",
        right ? "justify-start" : "justify-end",
      )}
    >
      <span
        style={{
          opacity: armed ? 1 : progress * 0.85,
          transform: `scale(${armed ? 1.04 : 0.84 + progress * 0.14})`,
        }}
        data-tone={armed ? (right ? "result" : aside ? "info" : "alert") : "current"}
        className="desk-pill h-8 px-3 text-(length:--desk-text-ui)"
      >
        {right ? (
          <>
            <CheckIcon className="size-3.5" /> Виконано
          </>
        ) : aside ? (
          <>
            <ArchiveRestoreIcon className="size-3.5" /> Повернути
          </>
        ) : (
          <>
            <ClockIcon className="size-3.5" /> Відкласти
          </>
        )}
      </span>
    </div>
  );
}

function CardPageBox(props: {
  readonly card: DeskCard;
  readonly isShown: boolean;
  readonly visible: boolean;
  readonly closed: boolean;
  readonly failed: boolean;
  readonly now: number;
  readonly shownIsAside: boolean;
  /** Other cards wait behind this one. */
  readonly stacked: boolean;
  readonly swipeDx: number;
  readonly swipeExit: "left" | "right" | null;
  readonly cardRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollerRef: React.RefObject<HTMLDivElement | null>;
  readonly onAnswer: (text: string, attachments?: readonly DeskAttachment[]) => string | undefined;
  readonly onPicked: (picked: boolean) => void;
  readonly onSwipe: (direction: "left" | "right") => void;
  readonly onSwipeMove: (dx: number) => void;
  readonly onSwipeEnd: () => void;
}) {
  const { card, isShown, visible, closed } = props;
  const outbound = useStore(outboundDecisionsStore) && isOutboundDecisionCard(card);
  const commentRef = useRef<((text: string) => void) | null>(null);
  const [canComment, setCanComment] = useState(false);
  const [pageReady, setPageReady] = useState(false);
  const [showPending, setShowPending] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const { photos } = useScopePhotos(card.key);

  useEffect(() => {
    if (pageReady || !isShown) return;
    const timer = window.setTimeout(() => setShowPending(true), 2_500);
    return () => {
      window.clearTimeout(timer);
      setShowPending(false);
    };
  }, [pageReady, isShown]);
  const effectiveShowPending = showPending && isShown && !pageReady;

  const addFiles = (files: readonly File[]) => {
    void addPhotosToScope(card.key, files, { environmentId: card.environmentId });
  };
  const removePhoto = (index: number) => removeScopePhotoAt(card.key, index);
  const dx = isShown ? props.swipeDx : 0;
  const exit = isShown ? props.swipeExit : null;

  return (
    <div
      ref={isShown ? props.cardRef : undefined}
      inert={!isShown}
      data-stacked={isShown && props.stacked}
      className={cn(
        "mx-auto w-full max-w-240",
        isShown
          ? cn(
              "desk-card-deck transition-opacity duration-150",
              pageReady || effectiveShowPending ? "opacity-100" : "opacity-0",
            )
          : "invisible absolute inset-x-3.5 top-0 h-0 overflow-hidden md:inset-x-6",
      )}
    >
      {isShown && !closed ? <SwipeHint dx={dx} aside={props.shownIsAside} exit={exit} /> : null}
      <div
        onDragOver={
          !closed && !outbound
            ? (event) => {
                if (!event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
                if (!draggingFiles) setDraggingFiles(true);
              }
            : undefined
        }
        onDragLeave={
          !closed && !outbound
            ? (event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setDraggingFiles(false);
                }
              }
            : undefined
        }
        onDrop={
          !closed && !outbound
            ? (event) => {
                setDraggingFiles(false);
                const files = extractDroppedFiles(event.dataTransfer);
                if (files.length === 0) return;
                event.preventDefault();
                addFiles(files);
              }
            : undefined
        }
        className={cn(
          "overflow-hidden rounded-(--desk-r-surface) border bg-(--desk-surface) will-change-transform",
          (dx !== 0 || exit !== null) && "shadow-(--desk-shadow-floating)",
          draggingFiles
            ? "border-(--desk-accent) ring-(--desk-focus) ring-2"
            : "border-(--desk-line)",
        )}
        style={swipeCardStyle(dx, exit)}
      >
        {isShown ? <CardHeaderBar card={card} failed={props.failed} className="md:hidden" /> : null}
        <PageFrame
          environmentId={card.environmentId}
          pageId={card.pageId!}
          title={card.title}
          front={isShown && visible}
          keys
          imageIds={photos.map((photo) => photo.id)}
          onAddImages={closed || outbound ? undefined : addFiles}
          onRemoveImage={closed ? undefined : removePhoto}
          onSwipe={closed ? undefined : props.onSwipe}
          onSwipeMove={closed ? undefined : props.onSwipeMove}
          onSwipeEnd={props.onSwipeEnd}
          onAnswer={(text) => {
            if (outbound) return DECISION_HINT;
            if (isScopePreparingPhotos(card.key)) return "Зачекай, вкладення ще завантажуються.";
            if (hasFailedScopePhotos(card.key)) return "Прибери або перезавантаж файл із помилкою.";
            const attached = readScopePhotos(card.key);
            const err = props.onAnswer(text, attached);
            if (err === undefined) clearScopePhotos(card.key);
            return err;
          }}
          onPicked={props.onPicked}
          onCanComment={setCanComment}
          onReady={setPageReady}
          commentRef={commentRef}
        />
        {isShown && !closed && photos.length > 0 ? (
          <PhotoStrip
            photos={photos}
            scope={card.key}
            numbered
            onRemove={(_id, index) => removePhoto(index)}
            className="border-(--desk-line-subtle) border-t px-3 py-3"
          />
        ) : null}
        {isShown && !closed && canComment && !outbound ? (
          <CardVoiceBar
            owner={`card:${card.key}`}
            active={isShown && visible && !closed}
            leading={
              <PhotoPickButton
                scope={card.key}
                environmentId={card.environmentId}
                icon="attach"
                className="size-8 rounded-[13px]"
              />
            }
            trailing={<CardFooterMeta card={card} now={props.now} className="md:hidden" />}
            onText={(spoken) => {
              commentRef.current?.(spoken);
              const scroller = props.scrollerRef.current;
              if (scroller) scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
            }}
          />
        ) : isShown ? (
          <div className="flex min-h-12 items-center justify-end border-(--desk-line-subtle) border-t px-4 py-1 md:hidden">
            <CardFooterMeta card={card} now={props.now} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function isFleetPanelActive(): boolean {
  return location.hash === "#fleet" || document.documentElement.hasAttribute("data-fleet");
}

/** One card at a time in the server's order, as in T3's Highlight mode. */
export function Cards(props: { readonly visible: boolean }) {
  const decisionsEnabled = useStore(outboundDecisionsStore);
  const [fleetOpen, setFleetOpen] = useState(isFleetPanelActive);
  useEffect(() => {
    const sync = () => setFleetOpen(isFleetPanelActive());
    window.addEventListener("hashchange", sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-fleet"],
    });
    sync();
    return () => {
      window.removeEventListener("hashchange", sync);
      observer.disconnect();
    };
  }, []);
  const visible = props.visible && !fleetOpen && !isFleetPanelActive();
  const state = useStore(deskStateStore);
  const skills = useStore(skillsStore);
  const parcels = useStore(parcelsStore);
  const asideKeys = useStore(asideStore);
  const seenKeys = useStore(seenStore);
  const closedCards = useStore(closedCardsStore);
  const closedOverflow = useStore(closedOverflowStore);
  const collapsedGroups = useStore(collapsedGroupsStore.store);
  const front = useStore(frontStore);
  const talkPages = useStore(talkPagesStore);
  const now = useStore(minuteStore);
  const online = useStore(onlineStore);
  const onDesk = useStore(deskStore);
  const wide = useStore(wideStore);
  const inSight = useStore(visibleStore) && visible;
  const [listOpen, setListOpen] = useState(false);
  const [snoozeOpenForKey, setSnoozeOpenForKey] = useState<string | null>(null);
  const [sidebarTab, setSidebarTab] = useState<DeskSidebarTab>("waiting");
  const [viewingClosedKey, setViewingClosedKey] = useState<string | null>(null);
  const [swipe, setSwipe] = useState<{
    readonly key: string | null;
    readonly dx: number;
    readonly exit: "left" | "right" | null;
  }>({ key: null, dx: 0, exit: null });
  const swipeTouchRef = useRef<{ x: number; y: number; locked: boolean } | null>(null);
  const swipeArmedRef = useRef(false);
  const swipeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pickedKeys = useStore(pickedStore);
  const cardRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [last, setLast] = useState<DeskCard | null>(null);

  const left = leftKeys(parcels);
  const listed = (state?.cards ?? []).filter((card) => !left.has(card.key));
  const { waiting, aside } = splitCardQueue(listed, new Set(asideKeys));
  const seen = new Set([
    ...seenKeys,
    ...listed.filter((card) => card.seenAt !== undefined).map((card) => card.key),
  ]);
  const failedKeys = new Set(
    parcels
      .filter((parcel) => parcel.kind !== "chat" && parcel.failed !== undefined)
      .map((p) => p.key),
  );

  const waitingGroups = groupDeskItems(waiting, deskBucketGroupKey);
  const visibleWaiting = visibleDeskGroupItems(waitingGroups, "waiting", collapsedGroups);
  const allWaitingCollapsed = waiting.length > 0 && visibleWaiting.length === 0;

  const activeKeys = new Set(listed.map((card) => card.key));
  const closedList = closedCards.filter((card) => !activeKeys.has(card.key));
  const optimisticClosedPages = (state?.cards ?? []).filter(
    (card) => card.pageId !== null && left.has(card.key),
  ).length;
  const activePlainClosed = closedList.filter((card) => card.pageId === null).length;
  const closedCount =
    state?.closedCardCount !== undefined
      ? Math.max(
          closedList.length,
          state.closedCardCount + optimisticClosedPages + activePlainClosed,
        )
      : closedList.length + Math.max(0, closedOverflow);
  const closedGroups = groupDeskItems(closedList, deskGroupKey);
  const visibleClosed = visibleDeskGroupItems(closedGroups, "closed", collapsedGroups);
  const allClosedCollapsed = closedList.length > 0 && visibleClosed.length === 0;

  const viewingClosed =
    sidebarTab === "closed"
      ? (visibleClosed.find((card) => card.key === viewingClosedKey) ?? visibleClosed[0] ?? null)
      : viewingClosedKey === null
        ? null
        : (closedList.find((card) => card.key === viewingClosedKey) ?? null);

  const foundInListed = listed.find((card) => card.key === front.key) ?? null;
  const foundInAside =
    foundInListed !== null && aside.some((card) => card.key === foundInListed.key);
  const foundVisible =
    foundInListed !== null &&
    (foundInAside || visibleWaiting.some((card) => card.key === foundInListed.key))
      ? foundInListed
      : null;

  // An explicit open jump targeting a card in a collapsed waiting group expands that group.
  useEffect(() => {
    if (front.move !== "open" || foundInListed === null || foundInAside) return;
    const collapsedId = findCollapsedDeskGroupIdFor(
      waitingGroups,
      "waiting",
      deskBucketGroupKey(foundInListed),
      collapsedGroups,
    );
    if (collapsedId !== null) collapsedGroupsStore.expandById(collapsedId);
  }, [front.move, foundInListed, foundInAside, waitingGroups, collapsedGroups]);

  const hasPicks = (card: DeskCard) =>
    card.pageId === null ? hasPlainPicks(card.key) : pickedKeys.includes(card.key);
  // Closed elsewhere with his picks in it: it stays until he has read that.
  const closed =
    foundInListed === null &&
    last !== null &&
    last.key === front.key &&
    !left.has(last.key) &&
    hasPicks(last);
  const shown =
    foundVisible ??
    (closed
      ? last
      : last !== null && last.key === front.key
        ? (selectNextCard(visibleWaiting, last) ?? null)
        : (visibleWaiting[0] ?? null));
  const shownIndex = visibleWaiting.findIndex((card) => card.key === shown?.key);
  const showDecisionButtons =
    decisionsEnabled &&
    shown !== null &&
    isOutboundDecisionCard(shown) &&
    !hasDecisionOptions(shown);
  const shownIsAside = shown !== null && !closed && shownIndex === -1;
  const isStacked = !closed && !shownIsAside && visibleWaiting.length > 1;
  if (foundVisible !== null && last !== foundVisible) setLast(foundVisible);

  useLayoutEffect(() => {
    if (shown === null || shown.key === front.key) return;
    if (front.key !== null) noteSwap();
    showCard(shown.key, front.key === null ? "open" : "advance");
  }, [shown, front.key]);

  const frontKey = viewingClosed === null ? (shown?.key ?? null) : null;
  const snoozeOpen = visible && frontKey !== null && snoozeOpenForKey === frontKey;
  const setSnoozeOpen = (next: boolean) => setSnoozeOpenForKey(next ? frontKey : null);
  const swipeDx = swipe.key === frontKey ? swipe.dx : 0;
  const swipeExit = swipe.key === frontKey ? swipe.exit : null;
  useLayoutEffect(() => {
    clearTimeout(swipeTimerRef.current);
    swipeArmedRef.current = false;
    swipeTouchRef.current = null;
    if (!visible || frontKey === null) return;
    if (cardRef.current) playArrival(cardRef.current);
    scrollerRef.current?.scrollTo({ top: 0 });
  }, [frontKey, visible]);
  useEffect(() => () => clearTimeout(swipeTimerRef.current), []);
  useLayoutEffect(() => {
    const inFront = visible && frontKey !== null;
    setFront(inFront ? (cardRef.current?.querySelector("iframe") ?? null) : null);
  }, [frontKey, visible]);
  useEffect(() => {
    if (inSight && !isFleetPanelActive() && shown && !closed && viewingClosed === null) {
      markSeen(shown);
    }
  }, [inSight, shown, closed, viewingClosed]);

  const move = (card: DeskCard | null) => {
    noteAdvance();
    showCard(card?.key ?? null, "advance");
  };
  const step = (by: -1 | 1) => {
    if (visibleWaiting.length === 0) return;
    setSidebarTab("waiting");
    setViewingClosedKey(null);
    const from = shownIndex === -1 ? (by === 1 ? -1 : 0) : shownIndex;
    const next = visibleWaiting[(from + by + visibleWaiting.length) % visibleWaiting.length]!;
    if (next.key !== shown?.key || closed) showCard(next.key, by === 1 ? "next" : "previous");
  };
  const jump = (index: number) => {
    const card = visibleWaiting[index];
    if (!card) return;
    setSidebarTab("waiting");
    setViewingClosedKey(null);
    if (card.key !== shown?.key) showCard(card.key, index > shownIndex ? "next" : "previous");
  };
  const handleSnooze = (snoozedUntil: string) => {
    if (shown === null || closed || viewingClosed !== null) return;
    const target = shown;
    setSnoozeOpen(false);
    if (!shownIsAside) move(selectNextCard(visibleWaiting, target) ?? null);
    snoozeCard(target, snoozedUntil);
    say(`Відкладено ${formatDeskSnoozeDetail(snoozedUntil)}`, {
      action: {
        label: "Скасувати",
        run: () => {
          unsnoozeCard(target);
          showCard(target.key, "open");
        },
      },
    });
  };
  const handleUnsnooze = () => {
    if (shown === null || closed || viewingClosed !== null) return;
    setSnoozeOpen(false);
    unsnoozeCard(shown);
  };
  const triggerSnoozeKey = () => {
    if (shown === null || closed || viewingClosed !== null) return;
    if (shownIsAside) handleUnsnooze();
    else setSnoozeOpen(!snoozeOpen);
  };
  const finish = () => {
    if (shown === null || closed || viewingClosed !== null || isResting()) return;
    const next = selectNextCard(visibleWaiting, shown) ?? null;
    markDone(shown);
    move(next);
  };
  const handleDoneCard = (uiCard: UiDeskCard) => {
    const card = listed.find((candidate) => candidate.key === uiCard.key);
    if (!card) return;
    const isActive = viewingClosed === null && shown?.key === card.key;
    if (isActive) {
      if (closed || isResting()) return;
      const next = selectNextCard(visibleWaiting, card) ?? null;
      markDone(card);
      move(next);
    } else {
      markDone(card);
    }
  };
  const handleToggleGroup = (scope: DeskGroupScope, groupKey: string) => {
    collapsedGroupsStore.toggle(scope, groupKey);
    const updated = collapsedGroupsStore.store.get();
    if (
      scope === "waiting" &&
      shown !== null &&
      !shownIsAside &&
      deskBucketGroupKey(shown) === groupKey
    ) {
      const nextVisible = visibleDeskGroupItems(waitingGroups, "waiting", updated);
      const nextCard = selectNextCard(nextVisible, shown) ?? null;
      showCard(nextCard?.key ?? null, "advance");
    } else if (
      scope === "closed" &&
      viewingClosed !== null &&
      deskGroupKey(viewingClosed) === groupKey
    ) {
      const nextVisible = visibleDeskGroupItems(closedGroups, "closed", updated);
      setViewingClosedKey(nextVisible[0]?.key ?? null);
    }
  };

  const updateSwipeDx = (dx: number) => {
    const armed = Math.abs(dx) >= SWIPE_ARM;
    if (armed && !swipeArmedRef.current) navigator.vibrate?.(10);
    swipeArmedRef.current = armed;
    setSwipe({ key: frontKey, dx, exit: null });
  };
  const cancelSwipe = () => {
    swipeArmedRef.current = false;
    swipeTouchRef.current = null;
    setSwipe({ key: frontKey, dx: 0, exit: null });
  };
  const handleSwipe = (direction: "left" | "right") => {
    swipeArmedRef.current = false;
    swipeTouchRef.current = null;
    if (closed || swipeExit !== null) return;
    if (direction === "left" && !shownIsAside) {
      setSwipe({ key: frontKey, dx: 0, exit: null });
      setSnoozeOpen(true);
      return;
    }
    setSwipe({ key: frontKey, dx: 0, exit: direction });
    clearTimeout(swipeTimerRef.current);
    swipeTimerRef.current = setTimeout(() => {
      setSwipe({ key: frontKey, dx: 0, exit: null });
      if (direction === "right") finish();
      else handleUnsnooze();
    }, 190);
  };
  const onCardTouchStart = (event: React.TouchEvent) => {
    if (closed || swipeExit !== null || event.touches.length !== 1) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, pre")) return;
    const touch = event.touches[0]!;
    swipeArmedRef.current = false;
    swipeTouchRef.current = { x: touch.screenX, y: touch.screenY, locked: false };
  };
  const onCardTouchMove = (event: React.TouchEvent) => {
    const start = swipeTouchRef.current;
    if (!start || event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    const dx = touch.screenX - start.x;
    const dy = touch.screenY - start.y;
    if (!start.locked) {
      if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
        swipeTouchRef.current = null;
        return;
      }
      if (Math.abs(dx) < 16 || Math.abs(dx) < Math.abs(dy) * 1.35) return;
      start.locked = true;
    }
    updateSwipeDx(dx);
  };
  const onCardTouchEnd = (event: React.TouchEvent) => {
    const start = swipeTouchRef.current;
    swipeTouchRef.current = null;
    if (!start?.locked) return;
    const touch = event.changedTouches[0];
    const dx = touch ? touch.screenX - start.x : 0;
    const dy = touch ? touch.screenY - start.y : 0;
    if (Math.abs(dx) >= SWIPE_ARM && Math.abs(dx) > Math.abs(dy) * 1.4) {
      handleSwipe(dx > 0 ? "right" : "left");
    } else {
      cancelSwipe();
    }
  };
  const leaveClosed = () => {
    if (last === null) return;
    setPicked(last.key, false);
    move(selectNextCard(visibleWaiting, last) ?? null);
  };
  const answer = (
    card: DeskCard,
    text: string,
    picks?: Parameters<typeof answerCard>[2],
    attachments?: readonly DeskAttachment[],
  ) => {
    if (closed) return "Картку вже закрито.";
    if (isResting()) return "Ця картка щойно вийшла наперед. Натисни ще раз.";
    const next = selectNextCard(visibleWaiting, card) ?? null;
    if (!answerCard(card, text, picks, attachments)) return "Відповідь уже пішла.";
    setPicked(card.key, false);
    if (card.key === shown?.key) move(next);
    return undefined;
  };

  const onStep = useEffectEvent(step);
  const onJump = useEffectEvent(jump);
  const onAside = useEffectEvent(triggerSnoozeKey);
  const onDone = useEffectEvent(finish);
  useEffect(() => {
    if (!visible || viewingClosed !== null) return;
    return driveCards({
      step: (by) => onStep(by),
      jump: (index) => onJump(index),
      aside: () => onAside(),
      done: () => onDone(),
      compose: () => goTo("chat"),
      help: () => helpStore.set(true),
    });
  }, [visible, viewingClosed]);

  if (state === null)
    return (
      <p role="status" className="m-auto p-6 text-(--desk-ink-2) text-(length:--desk-text-ui)">
        {online ? "Завантажую картки…" : "З'єднуюся…"}
      </p>
    );

  const upcoming = shown ? (selectNextCard(visibleWaiting, shown) ?? null) : null;
  const afterUpcoming = upcoming
    ? (selectNextCard(
        visibleWaiting.filter((card) => card.key !== shown?.key),
        upcoming,
      ) ?? null)
    : null;
  // The next two pages load behind the shown one. Sorted by key, so no frame ever moves in the DOM
  // and loads again.
  const loaded = new Map(
    [shown, upcoming, afterUpcoming].flatMap((card) =>
      card?.pageId ? [[card.key, card] as const] : [],
    ),
  );
  const lent = visible ? [] : talkPages.split("\n");
  const pages = [...loaded.values()]
    .filter((card) => !lent.includes(card.pageId!))
    .toSorted((a, b) => (a.key < b.key ? -1 : 1));
  const failed = shown === null ? undefined : failedOf(parcels, shown.key);

  const uiWaiting = waiting.map(toUiCard);
  const uiAside = aside.map(toUiCard);
  const working = state.work.filter((item) => item.state !== "later");
  const later = state.work.filter((item) => item.state === "later");

  const openFromSidebar = (uiCard: UiDeskCard, after: () => void) => {
    const card = listed.find((candidate) => candidate.key === uiCard.key);
    if (!card) return;
    const scope: DeskGroupScope = aside.some((c) => c.key === card.key) ? "aside" : "waiting";
    collapsedGroupsStore.expand(scope, deskBucketGroupKey(card));
    setSidebarTab("waiting");
    setViewingClosedKey(null);
    showCard(card.key, "open");
    after();
  };

  const openClosedFromSidebar = (closedItem: DeskClosedCard, after: () => void) => {
    const found = closedList.find((item) => item.key === closedItem.key);
    if (!found) return;
    if (found.drafts) putDrafts(found.drafts);
    collapsedGroupsStore.expand("closed", deskGroupKey(found));
    setSidebarTab("closed");
    setViewingClosedKey(found.key);
    after();
  };

  const handleTabChange = (tab: DeskSidebarTab) => {
    setSidebarTab(tab);
    if (tab === "waiting") {
      setViewingClosedKey(null);
    } else if (tab === "closed") {
      const target =
        visibleClosed.find((item) => item.key === viewingClosedKey) ?? visibleClosed[0] ?? null;
      if (target?.drafts) putDrafts(target.drafts);
      setViewingClosedKey(target?.key ?? null);
    }
  };

  const sidebarProps = {
    waiting: uiWaiting,
    aside: uiAside,
    closed: closedList,
    closedCount,
    working,
    later,
    activeTab: sidebarTab,
    onTabChange: handleTabChange,
    shownKey:
      sidebarTab === "closed"
        ? (viewingClosed?.key ?? null)
        : viewingClosed !== null
          ? viewingClosed.key
          : (shown?.key ?? null),
    seenKeys: seen,
    failedKeys,
    collapsedGroups,
    onToggleGroup: handleToggleGroup,
    onDoneCard: handleDoneCard,
    now,
  };
  const place = shownIsAside
    ? "Відкладена"
    : closed
      ? "Закрита"
      : `${shownIndex + 1} з ${visibleWaiting.length}`;
  const t3Href = shown ? t3ThreadHref(shown.environmentId, shown.threadId) : null;

  return (
    <div className="flex min-h-0 flex-1">
      <DeskCardsSidebar
        {...sidebarProps}
        onOpenCard={(card) => openFromSidebar(card, () => {})}
        onOpenClosedCard={(card) => openClosedFromSidebar(card, () => {})}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          ref={scrollerRef}
          data-card-scroller
          className="relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-2 py-3 scrollbar-gutter-both md:px-6 md:py-6"
        >
          {state.environments.some((machine) => !machine.online) ? (
            <div className="mx-auto mb-3 flex w-full max-w-240 flex-col gap-2">
              <OffMachines state={state} />
            </div>
          ) : null}
          {sidebarTab === "closed" && allClosedCollapsed ? (
            <CollapsedQueueHint
              scope="closed"
              cardCount={closedList.length}
              groupCount={closedGroups.length}
              onExpandAll={() => collapsedGroupsStore.expandScope("closed")}
            />
          ) : viewingClosed !== null ? (
            <ClosedCardView
              key={viewingClosed.key}
              card={viewingClosed}
              now={now}
              visible={visible}
              onBack={() => {
                setSidebarTab("waiting");
                setViewingClosedKey(null);
              }}
              onReopened={() => {
                setSidebarTab("waiting");
                setViewingClosedKey(null);
              }}
            />
          ) : sidebarTab === "closed" ? (
            <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-(--desk-ink-2) text-(length:--desk-text-ui)">
                Поки немає закритих або вирішених карток.
              </p>
              <DeskButton variant="outline" size="sm" onClick={() => setSidebarTab("waiting")}>
                До черги
              </DeskButton>
            </div>
          ) : shown === null && allWaitingCollapsed ? (
            <CollapsedQueueHint
              scope="waiting"
              cardCount={waiting.length}
              groupCount={waitingGroups.length}
              onExpandAll={() => collapsedGroupsStore.expandScope("waiting")}
            />
          ) : shown === null ? (
            <Empty state={state} aside={aside} now={now} visible={visible} />
          ) : (
            <div className="my-auto w-full">
              <header className="mx-auto mb-3 hidden w-full max-w-240 items-center gap-2 px-1 md:flex">
                <h2 className="flex min-w-0 flex-1 items-center gap-2 text-(--desk-ink) text-sm">
                  <DeskProjectIcon
                    label={shown.label}
                    icon={shown.projectIcon}
                    className="size-5 shrink-0"
                  />
                  <DeskModelIcon model={shown.model} className="size-4 shrink-0" />
                  <DeskEnvIcon
                    label={shown.environmentLabel}
                    className="size-3.5 shrink-0 text-(--desk-ink-3)"
                  />
                  {t3Href ? (
                    <a
                      href={t3Href}
                      target="_top"
                      rel="noreferrer"
                      aria-label={`Відкрити в T3: ${shown.threadTitle}`}
                      className="min-w-0 cursor-pointer truncate font-medium underline-offset-2 hover:underline"
                    >
                      {shown.threadTitle}
                    </a>
                  ) : (
                    <span className="min-w-0 truncate font-medium">{shown.threadTitle}</span>
                  )}
                  <DeskBadge {...(failed ? NOT_SENT : DESK_KIND[shown.kind])} />
                  <span className="flex shrink-0 items-center gap-1 text-(--desk-ink-3) text-xs tabular-nums">
                    <CardMetadata
                      cardId={shown.cardId}
                      ticketId={shown.ticketId}
                      tier={shown.tier}
                      tierOverride={shown.tierOverride}
                      placement="bottom-start"
                    />
                    <span>{ageOf(shown.createdAt, now)}</span>
                  </span>
                </h2>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="mr-1 text-(--desk-ink-3) text-(length:--desk-text-ui) tabular-nums">
                    {place}
                  </span>
                  {closed ? null : (
                    <span className="flex items-center gap-1">
                      <DeskButton variant="outline" size="xs" onClick={finish}>
                        <CheckIcon className="size-3.5" /> Виконано <DeskKbd>⇧⌘S</DeskKbd>
                      </DeskButton>
                      <DeskSnoozeMenu
                        variant="desktop"
                        open={snoozeOpen && wide}
                        onOpenChange={setSnoozeOpen}
                        isAside={shownIsAside}
                        snoozedUntil={shown.snoozedUntil}
                        canSnooze={shown.canSnooze}
                        onSnooze={handleSnooze}
                        onUnsnooze={handleUnsnooze}
                      />
                    </span>
                  )}
                </div>
              </header>
              {closed || shownIsAside ? null : (
                <DeskBatchApproval waiting={visibleWaiting} shown={shown} now={now} onMove={move} />
              )}
              {shownIsAside && !closed ? (
                <div className="mx-auto w-full max-w-240 px-1.5">
                  <div className="mb-2.5 flex flex-wrap items-center gap-2 rounded-[16px] border border-(--desk-line) bg-(--desk-surface) py-1 pr-1 pl-4 text-(length:--desk-text-ui) md:hidden">
                    <span className="inline-flex items-center gap-1.5 font-medium text-(--desk-ink-2)">
                      <ClockIcon className="size-3.5" />
                      {shown.snoozedUntil
                        ? `Відкладено ${formatDeskSnoozeDetail(shown.snoozedUntil, now)}`
                        : "Відкладена"}
                    </span>
                    <span className="flex-1" />
                    <DeskButton variant="outline" size="xs" onClick={() => setSnoozeOpen(true)}>
                      Змінити час
                    </DeskButton>
                  </div>
                </div>
              ) : null}
              {closed ? (
                <div
                  role="alert"
                  data-tone="warn"
                  className="desk-notice mx-auto mb-4 flex w-full max-w-240 flex-wrap items-center gap-3 px-4 py-3 text-(length:--desk-text-ui)"
                >
                  <p className="min-w-0 flex-1 basis-60">
                    <span className="font-medium text-(--desk-warn)">
                      {isMachineOff(state, shown)
                        ? `${shown.environmentLabel} не на зв'язку.`
                        : "Цю картку вже закрили деінде."}
                    </span>{" "}
                    {isMachineOff(state, shown)
                      ? "Твій вибір збережено тут. Картка повернеться разом із машиною."
                      : "Твій вибір не надіслано."}
                  </p>
                  <DeskButton size="sm" onClick={leaveClosed}>
                    Далі
                  </DeskButton>
                </div>
              ) : null}
              {failed ? (
                <div
                  role="alert"
                  data-tone="danger"
                  className="desk-notice mx-auto mb-4 w-full max-w-240 px-4 py-3 text-(length:--desk-text-ui)"
                >
                  <span className="font-medium text-(--desk-danger)">
                    {failed.kind === "done" ? "Не вдалося закрити." : "Відповідь не дійшла."}
                  </span>{" "}
                  {failed.failed}
                  {failed.text ? (
                    <span className="mt-1 line-clamp-3 whitespace-pre-wrap text-(--desk-ink-2)">
                      {failed.text.replace(/\n+— зі сторінки \S+\s*$/, "")}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {/* Holds focus for the card keys; typed or dictated text goes on to the card's comment. */}
              {shown.pageId && onDesk && !showDecisionButtons ? (
                <textarea
                  data-front-input
                  tabIndex={-1}
                  aria-label="Коментар до картки"
                  className="pointer-events-none fixed size-px resize-none opacity-0"
                />
              ) : null}
              {pages.map((card) => (
                <CardPageBox
                  key={card.key}
                  card={card}
                  isShown={card.key === shown.key}
                  visible={visible}
                  closed={closed}
                  failed={failedOf(parcels, card.key) !== undefined}
                  now={now}
                  shownIsAside={shownIsAside}
                  stacked={isStacked}
                  swipeDx={swipeDx}
                  swipeExit={swipeExit}
                  cardRef={cardRef}
                  scrollerRef={scrollerRef}
                  onAnswer={(text, attachments) => answer(card, text, undefined, attachments)}
                  onPicked={(picked) => setPicked(card.key, picked)}
                  onSwipe={handleSwipe}
                  onSwipeMove={updateSwipeDx}
                  onSwipeEnd={cancelSwipe}
                />
              ))}
              {shown.pageId === null ? (
                <div
                  key={shown.key}
                  ref={cardRef}
                  onTouchStart={onCardTouchStart}
                  onTouchMove={onCardTouchMove}
                  onTouchEnd={onCardTouchEnd}
                  onTouchCancel={cancelSwipe}
                  data-stacked={isStacked}
                  className="desk-card-deck mx-auto w-full max-w-240"
                >
                  {closed ? null : <SwipeHint dx={swipeDx} aside={shownIsAside} exit={swipeExit} />}
                  <div
                    className={cn(
                      "overflow-hidden rounded-(--desk-r-surface) border border-(--desk-line) bg-(--desk-surface) will-change-transform",
                      (swipeDx !== 0 || swipeExit !== null) && "shadow-(--desk-shadow-floating)",
                    )}
                    style={swipeCardStyle(swipeDx, swipeExit)}
                  >
                    <CardHeaderBar
                      card={shown}
                      failed={failed !== undefined}
                      className="md:hidden"
                    />
                    <div className="p-4">
                      <PlainCard
                        card={toUiCard(shown)}
                        front={visible}
                        closed={closed || showDecisionButtons}
                        slashCatalog={skills}
                        readDraft={getDraft}
                        writeDraft={setDraft}
                        onSend={(text, picks) => answer(shown, text, picks)}
                        onDone={finish}
                      />
                    </div>
                    <div className="flex min-h-12 items-center justify-end border-(--desk-line-subtle) border-t px-4 py-1 md:hidden">
                      <CardFooterMeta card={shown} now={now} />
                    </div>
                  </div>
                </div>
              ) : null}
              {showDecisionButtons && !closed ? (
                <DecisionButtons onAnswer={(label) => answer(shown, label)} />
              ) : null}
            </div>
          )}
        </div>

        {shown !== null ||
        allWaitingCollapsed ||
        viewingClosed !== null ||
        closedList.length > 0 ? (
          <footer className="flex shrink-0 border-(--desk-line-subtle) border-t bg-(--desk-canvas) px-1 pb-[env(safe-area-inset-bottom)] md:hidden [@media(max-height:26rem)]:hidden">
            <button
              type="button"
              className={BAR_BUTTON}
              aria-label="Попередня картка"
              disabled={
                viewingClosed !== null ||
                shown === null ||
                (visibleWaiting.length < 2 && shownIndex !== -1)
              }
              onClick={() => step(-1)}
            >
              <ChevronLeftIcon />
            </button>
            <button
              type="button"
              className={BAR_BUTTON}
              aria-label={shownIsAside ? "Повернути картку" : "Відкласти картку"}
              disabled={viewingClosed !== null || shown === null || closed}
              onClick={() => (shownIsAside ? handleUnsnooze() : setSnoozeOpen(true))}
            >
              {shownIsAside ? <ArchiveRestoreIcon /> : <ClockIcon />}
            </button>
            <button
              type="button"
              className={BAR_BUTTON}
              aria-label={shown !== null ? `${place}. Відкрити список` : "Відкрити список"}
              onClick={() => setListOpen(true)}
            >
              <ListIcon />
            </button>
            <button
              type="button"
              className={BAR_BUTTON}
              aria-label="Виконано"
              disabled={viewingClosed !== null || shown === null || closed}
              onClick={finish}
            >
              <CheckIcon />
            </button>
            <button
              type="button"
              className={BAR_BUTTON}
              aria-label="Наступна картка"
              disabled={
                viewingClosed !== null ||
                shown === null ||
                (visibleWaiting.length < 2 && shownIndex !== -1)
              }
              onClick={() => step(1)}
            >
              <ChevronRightIcon />
            </button>
          </footer>
        ) : null}
        {shown === null || viewingClosed !== null ? null : (
          <footer className="hidden h-10 shrink-0 items-center gap-4 overflow-hidden border-(--desk-line-subtle) border-t bg-(--desk-canvas) px-4 text-(--desk-ink-3) text-xs md:flex pointer-coarse:h-12">
            {visibleWaiting.length > 1 ? (
              <span className="flex shrink-0 items-center gap-1">
                <DeskButton
                  variant="ghost"
                  size="xs"
                  aria-label="Попередня картка"
                  onClick={() => step(-1)}
                >
                  <DeskKbd>←</DeskKbd>
                </DeskButton>
                <DeskButton
                  variant="ghost"
                  size="xs"
                  aria-label="Наступна картка"
                  onClick={() => step(1)}
                >
                  <DeskKbd>→</DeskKbd>
                </DeskButton>
                картки
              </span>
            ) : null}
            {PAGE_KEYS.map(([keys, label]) => (
              <span key={label} className="hidden shrink-0 items-center gap-1 lg:flex">
                {keys.map((key) => (
                  <DeskKbd key={key}>{key}</DeskKbd>
                ))}
                {label}
              </span>
            ))}
            <span className="flex-1" />
            <DeskButton variant="ghost" size="xs" onClick={() => helpStore.set(true)}>
              <CircleHelpIcon className="size-3.5" /> Клавіші <DeskKbd>?</DeskKbd>
            </DeskButton>
          </footer>
        )}
      </div>
      <Sheet open={listOpen} title="Черга карток" onClose={() => setListOpen(false)}>
        <DeskCardsSidebar
          {...sidebarProps}
          asList
          showPlaces={false}
          onOpenCard={(card) => openFromSidebar(card, () => setListOpen(false))}
          onOpenClosedCard={(card) => openClosedFromSidebar(card, () => setListOpen(false))}
        />
      </Sheet>
      {shown !== null && viewingClosed === null && !closed && !wide ? (
        <DeskSnoozeMenu
          variant="sheet"
          open={snoozeOpen}
          onOpenChange={setSnoozeOpen}
          isAside={shownIsAside}
          snoozedUntil={shown.snoozedUntil}
          canSnooze={shown.canSnooze}
          onSnooze={handleSnooze}
          onUnsnooze={handleUnsnooze}
        />
      ) : null}
    </div>
  );
}

function Empty(props: {
  readonly state: DeskState;
  readonly aside: readonly DeskCard[];
  readonly now: number;
  readonly visible: boolean;
}) {
  const { state, aside } = props;
  const working = state.work.filter((work) => work.state !== "later").length;
  const off = state.environments.some((machine) => !machine.online);
  return (
    <Fragment>
      <div className="mx-auto flex w-full max-w-md flex-col items-center gap-3 px-4 pt-[6vh] text-center">
        <div className="h-44 w-56">
          {props.visible ? (
            <Suspense>
              <EmptyHead />
            </Suspense>
          ) : null}
        </div>
        <h2 className="font-medium text-(--desk-ink) text-xl leading-[26px] tracking-[-0.02em]">
          {off ? "На зв'язку карток немає" : "Жодна картка не чекає"}
        </h2>
        <p className="text-(--desk-ink-2) text-sm leading-relaxed">
          {working > 0
            ? `Агенти працюють: ${working}. Нова картка з'явиться тут сама.`
            : "Агенти теж мовчать."}
          {aside.length > 0 ? ` Відкладених: ${aside.length}.` : null}
        </p>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          {aside.length > 0 ? (
            <DeskButton variant="outline" onClick={() => showCard(aside[0]!.key, "open")}>
              Показати відкладені
            </DeskButton>
          ) : null}
          <DeskButton onClick={() => goTo("chat")}>Написати Optimus</DeskButton>
        </div>
      </div>
    </Fragment>
  );
}
