import {
  ArchiveRestoreIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  ClockIcon,
  LaptopIcon,
  ListIcon,
  MonitorIcon,
  ScaleIcon,
  ServerIcon,
  SirenIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import {
  Fragment,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";

import type {
  ActionResult,
  DeskCard,
  DeskImageAttachment,
  DeskState,
  DeskWork,
} from "../shared/protocol.ts";
import { cn } from "./cn.ts";
import { t3ThreadHref } from "./deeplink.ts";
import {
  ageOf,
  asideStore,
  type ClosedCard,
  closedCardsStore,
  closedPhotosOf,
  deskStateStore,
  frontStore,
  goTo,
  isMachineOff,
  markSeen,
  onlineStore,
  pickedStore,
  recordClosedCard,
  seenStore,
  setAside,
  setPicked,
  showCard,
  successorOf,
  talkPagesStore,
} from "./desk.ts";
import { putDrafts } from "./drafts.ts";
import { helpStore } from "./help.tsx";
import { driveCards, isResting, noteAdvance, noteSwap, setFront } from "./keys.ts";
import { call } from "./net.ts";
import {
  answerCard,
  failedOf,
  leftKeys,
  markDone,
  parcelsStore,
  replyClosedCard,
} from "./outbox.ts";
import { CardVoiceBar } from "./mic.tsx";
import { PageFrame } from "./page.tsx";
import {
  addPhotosToScope,
  clearScopePhotos,
  isScopePreparingPhotos,
  PhotoPickButton,
  PhotoStrip,
  readScopePhotos,
  removeScopePhotoAt,
  removeScopePhotoById,
  restoreScopePhotos,
  useScopePhotos,
} from "./photos.tsx";
import { hasPlainPicks, PlainCard } from "./plain.tsx";
import { Sheet } from "./sheet.tsx";
import { deskStore, minuteStore, useStore, visibleStore } from "./store.ts";

const reported = new Set<string>();
/** A failure is no news for him: the next change of the list tries again. */
function reportSeen(keys: readonly string[]) {
  for (const key of keys) {
    if (reported.has(key)) continue;
    reported.add(key);
    call<ActionResult>("/api/cards/seen", { key })
      .then((result) => result.ok || result.reason === "gone")
      .catch(() => false)
      .then((through) => through || reported.delete(key))
      .catch(() => undefined);
  }
}

const EmptyHead = lazy(() => import("./head.tsx"));

export const KIND = {
  urgent: {
    label: "Терміново",
    className: "text-destructive-foreground",
    Icon: SirenIcon,
  },
  decision: {
    label: "Рішення",
    className: "text-info-foreground",
    Icon: ScaleIcon,
  },
  alert: {
    label: "Увага",
    className: "text-warning-foreground",
    Icon: TriangleAlertIcon,
  },
  result: {
    label: "Результат",
    className: "text-success-foreground",
    Icon: CircleCheckIcon,
  },
} as const;
const NOT_SENT = {
  label: "Не надіслано",
  className: "text-destructive-foreground",
  Icon: CircleAlertIcon,
};

export const Badge = ({
  label,
  className,
  Icon,
}: {
  label: string;
  className: string;
  Icon: LucideIcon;
}) => (
  <span
    role="img"
    aria-label={label}
    title={label}
    className={cn("inline-flex shrink-0 items-center justify-center", className)}
  >
    <Icon className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
  </span>
);

const environmentIcon = (label: string): LucideIcon => {
  const name = label.toLowerCase();
  if (name.includes("mac")) return LaptopIcon;
  if (name.includes("cosmobox") || name.includes("server") || name.includes("linux")) {
    return ServerIcon;
  }
  return MonitorIcon;
};

export const EnvIcon = ({ label, className }: { label: string; className?: string }) => {
  const Icon = environmentIcon(label);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn("inline-flex shrink-0 items-center", className)}
    >
      <Icon className="size-full" aria-hidden="true" />
    </span>
  );
};

function StackRow(props: {
  readonly card: DeskCard;
  readonly shown: boolean;
  readonly unseen: boolean;
  readonly failed: boolean;
  readonly now: number;
  readonly place?: number | undefined;
  readonly onOpen: () => void;
}) {
  const { card } = props;
  return (
    <button
      type="button"
      aria-current={props.shown}
      ref={(row) => {
        if (props.shown) row?.scrollIntoView({ block: "nearest" });
      }}
      onClick={props.onOpen}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors",
        props.shown ? "border-border bg-muted/70" : "border-transparent hover:bg-muted/50",
      )}
    >
      <span className="flex w-full items-center gap-1.5 text-xs">
        {props.unseen ? <span className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
        <span className="min-w-0 truncate font-semibold">{card.threadTitle}</span>
        <span className="flex-1" />
        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {ageOf(card.createdAt, props.now)}
        </span>
      </span>
      <span className="line-clamp-2 w-full text-foreground/90 text-sm leading-snug">
        {card.title}
      </span>
      <span className="flex w-full items-center gap-1.5 text-2xs text-muted-foreground">
        <Badge {...(props.failed ? NOT_SENT : KIND[card.kind])} />
        <EnvIcon label={card.environmentLabel} className="size-3.5" />
        <span className="flex-1" />
        {props.place !== undefined && props.place <= 9 ? (
          <span className="font-mono text-muted-foreground/70 max-md:hidden">⌘{props.place}</span>
        ) : null}
      </span>
    </button>
  );
}

export function Fold(props: {
  readonly title: string;
  readonly count: number;
  readonly open?: boolean;
  readonly showWhenEmpty?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(props.open ?? false);
  if (props.count === 0 && !props.showWhenEmpty) return null;
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="mt-2 flex cursor-pointer items-center gap-1 rounded-md px-2 py-1.5 text-muted-foreground text-xs hover:text-foreground pointer-coarse:min-h-11"
      >
        <Chevron className="size-3.5" />
        {props.title} {props.count}
      </button>
      {open ? props.children : null}
    </>
  );
}

/** Threads that need nothing from him: the agent runs (a solid dot) or waits (a ring). */
export function WorkRow({ work, now }: { readonly work: DeskWork; readonly now: number }) {
  const running = work.state === "running";
  const sep = work.key.indexOf(":");
  const href = sep > 0 ? t3ThreadHref(work.key.slice(0, sep), work.key.slice(sep + 1)) : null;
  const body = (
    <>
      <span className="flex w-full items-center gap-1.5">
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            running ? "bg-info" : "border border-muted-foreground",
          )}
        />
        <span className={cn("min-w-0 flex-1 truncate font-semibold", running && "text-foreground")}>
          {work.label}
        </span>
        <span className="shrink-0 font-mono text-2xs tabular-nums">{ageOf(work.since, now)}</span>
      </span>
      {work.text === null ? null : <span className="line-clamp-2 pl-3">{work.text}</span>}
      <EnvIcon label={work.environmentLabel} className="ml-3 size-3.5 opacity-80" />
    </>
  );
  const cls =
    "flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-left text-muted-foreground text-xs transition-colors hover:bg-muted";
  return href ? (
    <a href={href} target="_top" rel="noreferrer" title="Відкрити в T3" className={cls}>
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

const CLOSED_ACTION: Readonly<Record<ClosedCard["action"], string>> = {
  answered: "Відповів",
  done: "Виконано",
  seen: "Переглянуто",
  closed: "Закрито",
};

function ClosedRow(props: {
  readonly card: ClosedCard;
  readonly selected: boolean;
  readonly now: number;
  readonly onOpen: () => void;
}) {
  const { card } = props;
  return (
    <button
      type="button"
      aria-current={props.selected}
      onClick={props.onOpen}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors",
        props.selected
          ? "border-border bg-muted/70 opacity-100"
          : "border-transparent opacity-80 hover:bg-muted/50 hover:opacity-100",
      )}
    >
      <span className="flex w-full items-center gap-1.5 text-xs">
        <span className="min-w-0 truncate font-medium text-foreground/90">{card.threadTitle}</span>
        <span className="flex-1" />
        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {ageOf(card.closedAt, props.now)}
        </span>
      </span>
      <span className="line-clamp-2 w-full text-muted-foreground text-xs leading-snug">
        {card.title}
      </span>
      <span className="flex w-full items-center gap-1.5 text-2xs text-muted-foreground/80">
        <Badge {...KIND[card.kind]} />
        <EnvIcon label={card.environmentLabel} className="size-3" />
        <span>{CLOSED_ACTION[card.action]}</span>
      </span>
    </button>
  );
}

const stripPageFooter = (text: string) => text.replace(/\n+— зі сторінки \S+\s*$/, "").trim();

function ClosedCardView(props: {
  readonly card: ClosedCard;
  readonly now: number;
  readonly visible: boolean;
  readonly onBack: () => void;
}) {
  const { card } = props;
  const href = t3ThreadHref(card.environmentId, card.threadId);
  const photoScope = `closed:${card.key}`;
  const { photos } = useScopePhotos(photoScope);
  const commentRef = useRef<((spoken: string) => void) | null>(null);
  const [canComment, setCanComment] = useState(false);
  const [text, setText] = useState(() => (card.sentText ? stripPageFooter(card.sentText) : ""));
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setText(card.sentText ? stripPageFooter(card.sentText) : "");
    setProblem(null);
    const saved = closedPhotosOf(card.key);
    if (saved.length > 0 && readScopePhotos(photoScope).length === 0) {
      restoreScopePhotos(photoScope, saved);
    }
  }, [card.key, card.sentText, photoScope]);

  const sendAgain = async (bodyText: string, attachments?: readonly DeskImageAttachment[]) => {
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

  // Recover pageId from legacy stored ClosedCard keys (`env:thread:pageId`) when needed.
  const effectivePageId =
    card.pageId ??
    (() => {
      const parts = card.key.split(":");
      const tail = parts.at(-1);
      return parts.length >= 3 && tail && !tail.startsWith("plain-") ? tail : null;
    })();

  const deskCardShape: DeskCard = {
    key: card.key,
    environmentId: card.environmentId,
    environmentLabel: card.environmentLabel,
    threadId: card.threadId,
    threadTitle: card.threadTitle,
    label: card.label ?? card.threadTitle,
    kind: card.kind,
    title: card.title,
    createdAt: card.createdAt ?? card.closedAt,
    pageId: effectivePageId,
    plain: card.plain ?? null,
  };

  return (
    <div className="my-auto mx-auto flex w-full max-w-240 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card/60 px-3 py-1.5 text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium text-success-foreground">
          <CheckIcon className="size-3.5" strokeWidth={2.5} />
          {CLOSED_ACTION[card.action]}
        </span>
        <span className="text-muted-foreground">· {ageOf(card.closedAt, props.now)}</span>
        <span className="flex-1" />
        {href ? (
          <a
            href={href}
            target="_top"
            rel="noreferrer"
            className="rounded-md px-2 py-1 text-muted-foreground underline-offset-2 hover:bg-muted hover:text-foreground hover:underline"
          >
            У T3
          </a>
        ) : null}
        <Button variant="ghost" size="xs" onClick={props.onBack}>
          До черги
        </Button>
      </div>
      {problem ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive-foreground text-xs"
        >
          {problem}
        </p>
      ) : null}
      <div className="rounded-2xl border border-border bg-card shadow-xs">
        {effectivePageId ? (
          <>
            <PageFrame
              key={`closed:${card.key}`}
              environmentId={card.environmentId}
              pageId={effectivePageId}
              title={card.title}
              front={props.visible}
              keys={false}
              imageIds={photos.map((photo) => photo.id)}
              onAddImages={(files) => void addPhotosToScope(photoScope, files)}
              onRemoveImage={(index) => removeScopePhotoAt(photoScope, index)}
              onCommentChannel={(sendComment) => {
                commentRef.current = sendComment;
                setCanComment(sendComment !== null);
              }}
              onAnswer={(replyText) => {
                if (sending) return "Надсилаю…";
                if (isScopePreparingPhotos(photoScope)) return "Зачекай, фото ще готуються.";
                const attachments = readScopePhotos(photoScope);
                void sendAgain(replyText, attachments);
                return undefined;
              }}
            />
            {photos.length > 0 ? (
              <PhotoStrip
                photos={photos}
                numbered
                onRemove={(id) => removeScopePhotoById(photoScope, id)}
                className="px-3.5 pt-1 pb-2"
              />
            ) : null}
            {canComment ? (
              <CardVoiceBar
                owner={`closed:${card.key}`}
                onText={(spoken) => commentRef.current?.(spoken)}
                onAddPhotos={(files) => void addPhotosToScope(photoScope, files)}
                className="px-3.5 pb-1.5"
              />
            ) : null}
          </>
        ) : card.plain ? (
          <div className="p-3.5">
            <PlainCard
              card={deskCardShape}
              closed={false}
              onAnswer={(replyText, _picks, attachments) => {
                if (sending) return "Надсилаю…";
                void sendAgain(replyText, attachments);
                return undefined;
              }}
            />
          </div>
        ) : (
          <div className="flex flex-col gap-3 p-4">
            <h3 className="font-semibold text-base leading-snug">{card.title}</h3>
            {card.sentText ? (
              <p className="rounded-lg bg-muted/40 px-3 py-2 whitespace-pre-wrap text-muted-foreground text-xs">
                {stripPageFooter(card.sentText)}
              </p>
            ) : null}
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Уточнити або надіслати відповідь ще раз…"
              rows={3}
              className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm focus:border-foreground/40 focus:outline-none"
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={sending || text.trim() === ""}
                onClick={() => void sendAgain(text.trim())}
              >
                {sending ? "Надсилаю…" : "Надіслати ще раз"}
              </Button>
            </div>
          </div>
        )}
        <div className="px-3.5 pb-2.5 md:hidden">
          <CardMeta card={deskCardShape} failed={false} now={props.now} />
        </div>
      </div>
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
        className="rounded-lg border border-warning/32 bg-warning-surface px-3 py-2 text-sm text-warning-foreground"
      >
        <span className="font-medium">{machine.label} не на зв'язку.</span>{" "}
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
    { duration: 190, easing: "cubic-bezier(0.2, 0, 0, 1)" },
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
  "flex h-14 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 text-2xs text-muted-foreground active:bg-accent disabled:opacity-40 [&_svg]:size-5 [&_svg]:text-foreground";

function CardMeta(props: {
  readonly card: DeskCard;
  readonly failed: boolean;
  readonly now: number;
  readonly className?: string;
}) {
  const { card } = props;
  const href = t3ThreadHref(card.environmentId, card.threadId);
  const badge = props.failed ? NOT_SENT : KIND[card.kind];
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground",
        props.className,
      )}
    >
      <Badge {...badge} />
      {href ? (
        <a
          href={href}
          target="_top"
          rel="noreferrer"
          title="Відкрити в T3"
          className="min-w-0 flex-1 truncate underline-offset-2 hover:text-foreground hover:underline"
        >
          {card.threadTitle}
        </a>
      ) : (
        <span className="min-w-0 flex-1 truncate">{card.threadTitle}</span>
      )}
      <span className="flex shrink-0 items-center gap-1 opacity-80">
        <EnvIcon label={card.environmentLabel} className="size-3" />
        <span className="tabular-nums">{ageOf(card.createdAt, props.now)}</span>
      </span>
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
      transition: "transform 210ms cubic-bezier(0.32, 0, 0.67, 0), opacity 180ms ease-out",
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
    transition: "transform 380ms cubic-bezier(0.22, 1.32, 0.36, 1)",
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
        "pointer-events-none absolute inset-0 flex items-center rounded-2xl px-5 transition-colors duration-150 md:hidden",
        right ? "justify-start" : "justify-end",
        armed ? (right ? "bg-success/12" : "bg-warning/12") : "bg-transparent",
      )}
    >
      <span
        style={{
          opacity: armed ? 1 : progress * 0.85,
          transform: `scale(${armed ? 1.04 : 0.84 + progress * 0.14})`,
        }}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium text-xs transition-[background-color,border-color,color] duration-150",
          armed
            ? right
              ? "border-success/50 bg-success/20 text-success-foreground"
              : "border-warning/50 bg-warning/20 text-warning-foreground"
            : "border-border/80 bg-card/80 text-muted-foreground",
        )}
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
  readonly swipeDx: number;
  readonly swipeExit: "left" | "right" | null;
  readonly cardRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollerRef: React.RefObject<HTMLDivElement | null>;
  readonly onAnswer: (
    text: string,
    attachments?: readonly DeskImageAttachment[],
  ) => string | undefined;
  readonly onPicked: (picked: boolean) => void;
  readonly onSwipe: (direction: "left" | "right") => void;
  readonly onSwipeMove: (dx: number) => void;
  readonly onSwipeEnd: () => void;
}) {
  const { card, isShown, visible, closed } = props;
  const commentRef = useRef<((text: string) => void) | null>(null);
  const [canComment, setCanComment] = useState(false);
  const { photos } = useScopePhotos(card.key);

  const addFiles = (files: readonly File[]) => {
    void addPhotosToScope(card.key, files);
  };
  const removePhoto = (index: number) => removeScopePhotoAt(card.key, index);
  const dx = isShown ? props.swipeDx : 0;
  const exit = isShown ? props.swipeExit : null;

  return (
    <div
      ref={isShown ? props.cardRef : undefined}
      inert={!isShown}
      className={cn(
        "mx-auto w-full max-w-240",
        isShown
          ? "relative isolate"
          : "invisible absolute inset-x-2 top-0 h-0 overflow-hidden md:inset-x-6",
      )}
    >
      {isShown && !closed ? <SwipeHint dx={dx} aside={props.shownIsAside} exit={exit} /> : null}
      <div
        className="overflow-hidden rounded-2xl border border-border bg-card/55 shadow-lg will-change-transform"
        style={swipeCardStyle(dx, exit)}
      >
        <PageFrame
          environmentId={card.environmentId}
          pageId={card.pageId!}
          title={card.title}
          front={isShown && visible}
          keys
          imageIds={photos.map((photo) => photo.id)}
          onAddImages={closed ? undefined : addFiles}
          onRemoveImage={closed ? undefined : removePhoto}
          onSwipe={closed ? undefined : props.onSwipe}
          onSwipeMove={closed ? undefined : props.onSwipeMove}
          onSwipeEnd={props.onSwipeEnd}
          onAnswer={(text) => {
            if (isScopePreparingPhotos(card.key)) return "Зачекай, фото ще готуються.";
            const attached = readScopePhotos(card.key);
            const err = props.onAnswer(text, attached);
            if (err === undefined) clearScopePhotos(card.key);
            return err;
          }}
          onPicked={props.onPicked}
          onCanComment={setCanComment}
          commentRef={commentRef}
        />
        {isShown && !closed && photos.length > 0 ? (
          <PhotoStrip
            photos={photos}
            numbered
            onRemove={(_id, index) => removePhoto(index)}
            className="border-border/60 border-t px-2.5 pt-2.5 pb-1 md:px-3"
          />
        ) : null}
        {isShown && !closed && canComment ? (
          <CardVoiceBar
            owner={`card:${card.key}`}
            active={isShown && visible && !closed}
            leading={
              <PhotoPickButton
                scope={card.key}
                icon="attach"
                className="size-8 rounded-lg hover:bg-muted pointer-coarse:size-9"
              />
            }
            trailing={
              <CardMeta
                card={card}
                failed={props.failed}
                now={props.now}
                className="justify-end md:hidden"
              />
            }
            onText={(spoken) => {
              commentRef.current?.(spoken);
              const scroller = props.scrollerRef.current;
              if (scroller) scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
            }}
          />
        ) : isShown ? (
          <div className="px-3.5 pt-0.5 pb-2.5 md:hidden">
            <CardMeta card={card} failed={props.failed} now={props.now} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** One card at a time in the server's order, as in T3's Highlight mode. */
export function Cards(props: { readonly visible: boolean }) {
  const { visible } = props;
  const state = useStore(deskStateStore);
  const parcels = useStore(parcelsStore);
  const asideKeys = useStore(asideStore);
  const seenKeys = useStore(seenStore);
  const closedCards = useStore(closedCardsStore);
  const front = useStore(frontStore);
  const talkPages = useStore(talkPagesStore);
  const now = useStore(minuteStore);
  const online = useStore(onlineStore);
  const onDesk = useStore(deskStore);
  const inSight = useStore(visibleStore) && visible;
  const [listOpen, setListOpen] = useState(false);
  const [queueTab, setQueueTab] = useState<"queue" | "aside" | "done">("queue");
  const [viewingClosedKey, setViewingClosedKey] = useState<string | null>(null);
  const activeQueueTab = queueTab === "aside" && aside.length === 0 ? "queue" : queueTab;
  const [swipeDx, setSwipeDx] = useState(0);
  const [swipeExit, setSwipeExit] = useState<"left" | "right" | null>(null);
  const swipeTouchRef = useRef<{ x: number; y: number; locked: boolean } | null>(null);
  const swipeArmedRef = useRef(false);
  const swipeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pickedKeys = useStore(pickedStore);
  const cardRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  /** The shown card and the list as it was with it, for what comes after it. */
  const [last, setLast] = useState<{ card: DeskCard; order: readonly DeskCard[] } | null>(null);

  const left = leftKeys(parcels);
  const listed = (state?.cards ?? []).filter((card) => !left.has(card.key));
  const waiting = listed.filter((card) => !asideKeys.includes(card.key));
  const aside = listed.filter((card) => asideKeys.includes(card.key));
  const seen = new Set(seenKeys);

  const found = listed.find((card) => card.key === front.key) ?? null;
  const hasPicks = (card: DeskCard) =>
    card.pageId === null ? hasPlainPicks(card.key) : pickedKeys.includes(card.key);
  // Closed elsewhere with his picks in it: it stays until he has read that.
  const closed =
    found === null &&
    last !== null &&
    last.card.key === front.key &&
    !left.has(last.card.key) &&
    hasPicks(last.card);
  const shown =
    found ??
    (closed
      ? last.card
      : last !== null && last.card.key === front.key
        ? successorOf(waiting, last.order, last.card)
        : (waiting[0] ?? null));
  const shownIndex = waiting.findIndex((card) => card.key === shown?.key);
  const shownIsAside = shown !== null && !closed && shownIndex === -1;
  if (
    found !== null &&
    (last?.card !== found ||
      last.order.length !== waiting.length ||
      last.order.some((card, index) => card !== waiting[index]))
  )
    setLast({ card: found, order: waiting });

  useLayoutEffect(() => {
    if (shown === null || shown.key === front.key) return;
    if (front.key !== null) noteSwap();
    showCard(shown.key, front.key === null ? "open" : "advance");
  }, [shown, front.key]);

  const frontKey = shown?.key ?? null;
  useLayoutEffect(() => {
    clearTimeout(swipeTimerRef.current);
    setSwipeDx(0);
    setSwipeExit(null);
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
    if (inSight && frontKey !== null) markSeen(frontKey);
  }, [inSight, frontKey]);
  // As in T3, a result needs nothing more once he saw it and went on.
  const over = waiting
    .filter(
      (card) =>
        card.kind === "result" &&
        card.pageId !== null &&
        card.key !== frontKey &&
        seen.has(card.key) &&
        !hasPicks(card) &&
        !parcels.some((parcel) => parcel.key === card.key),
    )
    .map((card) => card.key)
    .join("\n");
  useEffect(() => {
    if (!inSight || over === "") return;
    const keys = over.split("\n");
    for (const key of keys) {
      const matched = waiting.find((card) => card.key === key);
      if (matched) recordClosedCard(matched, "seen");
    }
    reportSeen(keys);
  }, [inSight, over]);

  const move = (card: DeskCard | null) => {
    noteAdvance();
    showCard(card?.key ?? null, "advance");
  };
  const step = (by: -1 | 1) => {
    if (waiting.length === 0) return;
    const from = shownIndex === -1 ? (by === 1 ? -1 : 0) : shownIndex;
    const next = waiting[(from + by + waiting.length) % waiting.length]!;
    if (next.key !== shown?.key || closed) showCard(next.key, by === 1 ? "next" : "previous");
  };
  const jump = (index: number) => {
    const card = waiting[index];
    if (card && card.key !== shown?.key)
      showCard(card.key, index > shownIndex ? "next" : "previous");
  };
  const toggleAside = () => {
    if (shown === null || closed) return;
    if (!shownIsAside) move(successorOf(waiting, waiting, shown));
    setAside(shown.key, !shownIsAside);
  };
  const finish = () => {
    if (shown === null || closed || isResting()) return;
    const next = successorOf(waiting, waiting, shown);
    markDone(shown);
    move(next);
  };
  const updateSwipeDx = (dx: number) => {
    const armed = Math.abs(dx) >= SWIPE_ARM;
    if (armed && !swipeArmedRef.current) navigator.vibrate?.(10);
    swipeArmedRef.current = armed;
    setSwipeDx(dx);
  };
  const cancelSwipe = () => {
    swipeArmedRef.current = false;
    swipeTouchRef.current = null;
    setSwipeDx(0);
  };
  const handleSwipe = (direction: "left" | "right") => {
    swipeArmedRef.current = false;
    swipeTouchRef.current = null;
    if (closed || swipeExit !== null) return;
    setSwipeExit(direction);
    setSwipeDx(0);
    clearTimeout(swipeTimerRef.current);
    swipeTimerRef.current = setTimeout(() => {
      setSwipeExit(null);
      if (direction === "right") finish();
      else toggleAside();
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
    setPicked(last.card.key, false);
    move(successorOf(waiting, last.order, last.card));
  };
  const answer = (
    card: DeskCard,
    text: string,
    picks?: Parameters<typeof answerCard>[2],
    attachments?: readonly DeskImageAttachment[],
  ) => {
    if (closed) return "Картку вже закрито.";
    if (isResting()) return "Ця картка щойно вийшла наперед. Натисни ще раз.";
    const next = successorOf(waiting, waiting, card);
    if (!answerCard(card, text, picks, attachments)) return "Відповідь уже пішла.";
    setPicked(card.key, false);
    if (card.key === shown?.key) move(next);
    return undefined;
  };

  const onStep = useEffectEvent(step);
  const onJump = useEffectEvent(jump);
  const onAside = useEffectEvent(toggleAside);
  const onDone = useEffectEvent(finish);
  useEffect(() => {
    if (!visible) return;
    return driveCards({
      step: (by) => onStep(by),
      jump: (index) => onJump(index),
      aside: () => onAside(),
      done: () => onDone(),
      compose: () => goTo("chat"),
      help: () => helpStore.set(true),
    });
  }, [visible]);

  if (state === null)
    return (
      <p role="status" className="m-auto p-6 text-muted-foreground text-sm">
        {online ? "Завантажую картки…" : "З'єднуюся…"}
      </p>
    );

  const upcoming = shown ? successorOf(waiting, waiting, shown) : null;
  const afterUpcoming = upcoming
    ? successorOf(
        waiting.filter((card) => card.key !== shown?.key),
        waiting,
        upcoming,
      )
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

  const activeKeys = new Set(listed.map((card) => card.key));
  const closedList = closedCards.filter((card) => !activeKeys.has(card.key));
  const viewingClosed =
    viewingClosedKey === null
      ? null
      : (closedList.find((card) => card.key === viewingClosedKey) ?? null);

  const queueTabs = [
    { id: "queue" as const, label: "До розгляду", count: waiting.length },
    ...(aside.length > 0
      ? [{ id: "aside" as const, label: "Відкладені", count: aside.length }]
      : []),
    { id: "done" as const, label: "Розглянуті", count: closedList.length },
  ];

  const rows = (after: () => void) => (
    <>
      <div
        role="tablist"
        aria-label="Фільтр карток"
        className="mb-1.5 flex shrink-0 gap-1 rounded-xl bg-muted/60 p-1"
      >
        {queueTabs.map((tab) => {
          const selected = activeQueueTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setQueueTab(tab.id)}
              className={cn(
                "flex h-9 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs transition-colors",
                selected
                  ? "bg-background font-semibold text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="truncate">{tab.label}</span>
              <span
                className={cn(
                  "shrink-0 rounded-full px-1.5 font-mono text-2xs tabular-nums",
                  selected ? "bg-foreground/10 text-foreground" : "text-muted-foreground/80",
                )}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>
      {activeQueueTab === "queue" ? (
        waiting.length === 0 ? (
          <p className="px-2.5 py-4 text-center text-muted-foreground text-xs">
            Карток, що чекають, немає.
          </p>
        ) : (
          waiting.map((card, index) => (
            <StackRow
              key={card.key}
              card={card}
              place={index + 1}
              shown={viewingClosed === null && card.key === shown?.key}
              unseen={!seen.has(card.key)}
              failed={failedOf(parcels, card.key) !== undefined}
              now={now}
              onOpen={() => {
                setViewingClosedKey(null);
                showCard(card.key, "open");
                after();
              }}
            />
          ))
        )
      ) : activeQueueTab === "aside" ? (
        aside.map((card) => (
          <StackRow
            key={card.key}
            card={card}
            shown={viewingClosed === null && card.key === shown?.key}
            unseen={false}
            failed={failedOf(parcels, card.key) !== undefined}
            now={now}
            onOpen={() => {
              setViewingClosedKey(null);
              showCard(card.key, "open");
              after();
            }}
          />
        ))
      ) : closedList.length === 0 ? (
        <p className="px-2.5 py-4 text-center text-muted-foreground text-xs">
          Ще немає розглянутих карток у цій сесії.
        </p>
      ) : (
        closedList.map((card) => (
          <ClosedRow
            key={card.key}
            card={card}
            selected={viewingClosed?.key === card.key}
            now={now}
            onOpen={() => {
              if (card.drafts) putDrafts(card.drafts);
              setViewingClosedKey(card.key);
              after();
            }}
          />
        ))
      )}
    </>
  );
  const place = shownIsAside
    ? "Відкладена"
    : closed
      ? "Закрита"
      : `${shownIndex + 1} з ${waiting.length}`;
  const t3Href = shown ? t3ThreadHref(shown.environmentId, shown.threadId) : null;

  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label="Черга карток"
        className="hidden w-72 shrink-0 flex-col gap-1 overflow-y-auto border-border border-r p-2 md:flex"
      >
        {rows(() => {})}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          ref={scrollerRef}
          data-card-scroller
          className="relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-2 py-3 md:px-6 md:py-6"
        >
          {state.environments.some((machine) => !machine.online) ? (
            <div className="mx-auto mb-3 flex w-full max-w-240 flex-col gap-2">
              <OffMachines state={state} />
            </div>
          ) : null}
          {viewingClosed !== null ? (
            <ClosedCardView
              card={viewingClosed}
              now={now}
              visible={visible}
              onBack={() => setViewingClosedKey(null)}
            />
          ) : shown === null ? (
            <Empty state={state} aside={aside} now={now} visible={visible} />
          ) : (
            <div className="my-auto w-full">
              <header className="mx-auto mb-3 hidden w-full max-w-240 items-center gap-2 px-1.5 md:flex">
                <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                  <Badge {...(failed ? NOT_SENT : KIND[shown.kind])} />
                  {t3Href ? (
                    <a
                      href={t3Href}
                      target="_top"
                      rel="noreferrer"
                      title="Відкрити в T3"
                      className="min-w-0 cursor-pointer truncate font-semibold underline-offset-2 hover:underline"
                    >
                      {shown.threadTitle}
                    </a>
                  ) : (
                    <span className="min-w-0 truncate font-semibold">{shown.threadTitle}</span>
                  )}
                  <span className="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                    <span>·</span>
                    <EnvIcon label={shown.environmentLabel} className="size-3" />
                    <span>{ageOf(shown.createdAt, now)}</span>
                  </span>
                </h2>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="mr-1 text-muted-foreground text-sm tabular-nums">{place}</span>
                  {closed ? null : (
                    <span className="flex items-center">
                      <Button variant="ghost" size="xs" onClick={finish}>
                        <CheckIcon className="size-3.5" /> Виконано <Kbd>⇧⌘S</Kbd>
                      </Button>
                      <Button variant="ghost" size="xs" onClick={toggleAside}>
                        {shownIsAside ? "Повернути" : "Відкласти"} <Kbd>⌫</Kbd>
                      </Button>
                    </span>
                  )}
                </div>
              </header>
              {closed ? (
                <div
                  role="alert"
                  className="mx-auto mb-5 flex w-full max-w-240 flex-wrap items-center gap-3 rounded-lg border border-warning/40 bg-warning-surface px-3 py-2 text-sm"
                >
                  <p className="min-w-0 flex-1 basis-60">
                    <span className="font-medium text-warning-foreground">
                      {isMachineOff(state, shown)
                        ? `${shown.environmentLabel} не на зв'язку.`
                        : "Цю картку вже закрили деінде."}
                    </span>{" "}
                    {isMachineOff(state, shown)
                      ? "Твій вибір збережено тут. Картка повернеться разом із машиною."
                      : "Твій вибір не надіслано."}
                  </p>
                  <Button size="sm" className="pointer-coarse:h-11" onClick={leaveClosed}>
                    Далі
                  </Button>
                </div>
              ) : null}
              {failed ? (
                <div
                  role="alert"
                  className="mx-auto mb-5 w-full max-w-240 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
                >
                  <span className="font-medium text-destructive-foreground">
                    {failed.kind === "done" ? "Не вдалося закрити." : "Відповідь не дійшла."}
                  </span>{" "}
                  {failed.failed}
                  {failed.text ? (
                    <span className="mt-1 line-clamp-3 whitespace-pre-wrap text-muted-foreground">
                      {failed.text.replace(/\n+— зі сторінки \S+\s*$/, "")}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {/* Holds focus for the card keys; typed or dictated text goes on to the card's comment. */}
              {shown.pageId && onDesk ? (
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
                  className="relative isolate mx-auto w-full max-w-240"
                >
                  {closed ? null : <SwipeHint dx={swipeDx} aside={shownIsAside} exit={swipeExit} />}
                  <div
                    className="overflow-hidden rounded-2xl border border-border bg-card/55 p-3 shadow-lg will-change-transform"
                    style={swipeCardStyle(swipeDx, swipeExit)}
                  >
                    <PlainCard
                      card={shown}
                      front={visible}
                      closed={closed}
                      onSend={(text, picks) => answer(shown, text, picks)}
                      onDone={finish}
                    />
                    <div className="mt-1.5 px-1 md:hidden">
                      <CardMeta card={shown} failed={failed !== undefined} now={now} />
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>

        {shown === null ? null : (
          <>
            <footer className="flex shrink-0 border-border border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden [@media(max-height:26rem)]:hidden">
              <button
                type="button"
                className={BAR_BUTTON}
                disabled={waiting.length < 2 && shownIndex !== -1}
                onClick={() => step(-1)}
              >
                <ChevronLeftIcon /> Попередня
              </button>
              <button type="button" className={BAR_BUTTON} disabled={closed} onClick={toggleAside}>
                {shownIsAside ? <ArchiveRestoreIcon /> : <ClockIcon />}
                {shownIsAside ? "Повернути" : "Відкласти"}
              </button>
              <button
                type="button"
                className={BAR_BUTTON}
                aria-label={`${place}. Відкрити список`}
                onClick={() => setListOpen(true)}
              >
                <ListIcon /> Список
              </button>
              <button type="button" className={BAR_BUTTON} disabled={closed} onClick={finish}>
                <CheckIcon /> Виконано
              </button>
              <button
                type="button"
                className={BAR_BUTTON}
                disabled={waiting.length < 2 && shownIndex !== -1}
                onClick={() => step(1)}
              >
                <ChevronRightIcon /> Наступна
              </button>
            </footer>
            <footer className="hidden h-10 shrink-0 items-center gap-4 overflow-hidden border-border border-t px-4 text-muted-foreground text-xs md:flex">
              {waiting.length > 1 ? (
                <span className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label="Попередня картка"
                    onClick={() => step(-1)}
                  >
                    <Kbd>←</Kbd>
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label="Наступна картка"
                    onClick={() => step(1)}
                  >
                    <Kbd>→</Kbd>
                  </Button>
                  картки
                </span>
              ) : null}
              {PAGE_KEYS.map(([keys, label]) => (
                <span key={label} className="hidden shrink-0 items-center gap-1 lg:flex">
                  {keys.map((key) => (
                    <Kbd key={key}>{key}</Kbd>
                  ))}
                  {label}
                </span>
              ))}
              <span className="flex-1" />
              <Button variant="ghost" size="xs" onClick={() => helpStore.set(true)}>
                <CircleHelpIcon className="size-3.5" /> Клавіші <Kbd>?</Kbd>
              </Button>
            </footer>
          </>
        )}
      </div>
      <Sheet open={listOpen} title="Черга карток" onClose={() => setListOpen(false)}>
        {rows(() => setListOpen(false))}
      </Sheet>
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
        <h2 className="font-semibold text-lg">
          {off ? "На зв'язку карток немає" : "Жодна картка не чекає"}
        </h2>
        <p className="text-muted-foreground text-sm leading-relaxed">
          {working > 0
            ? `Агенти працюють: ${working}. Нова картка з'явиться тут сама.`
            : "Агенти теж мовчать."}
          {aside.length > 0 ? ` Відкладених: ${aside.length}.` : null}
        </p>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          {aside.length > 0 ? (
            <Button
              variant="outline"
              className="pointer-coarse:h-11"
              onClick={() => showCard(aside[0]!.key, "open")}
            >
              Показати відкладені
            </Button>
          ) : null}
          <Button className="pointer-coarse:h-11" onClick={() => goTo("chat")}>
            Написати Optimus
          </Button>
        </div>
      </div>
    </Fragment>
  );
}
