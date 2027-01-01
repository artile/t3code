import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { cn } from "./cn.ts";
import { workThreadHref } from "./deeplink.ts";
import type { DeskRenderProjectIcon } from "./DeskCardsSidebar.tsx";
import { ChevronDownIcon, CircleCheckIcon, ClockIcon } from "./hugeicons.tsx";
import {
  DESK_KIND,
  DeskBadge,
  DeskEnvIcon,
  DeskModelIcon,
  DeskProjectIcon,
  DeskWaitingIcon,
  DeskWorkingIcon,
  OptimusHeadIcon,
  resolveDeskModelVendor,
} from "./icons.tsx";
import { DeskButton } from "./primitives.tsx";
import { formatDeskSnoozeShort } from "./snooze.ts";
import { ageOf } from "./store.ts";
import type { DeskCard, DeskWork } from "./types.ts";

const MAX_PREVIEW_ICONS = 4;

/** Prioritizes actively running Autobots ahead of waiting ones while keeping relative order. */
export function orderEmptyQueueWork(work: readonly DeskWork[]): readonly DeskWork[] {
  const running: DeskWork[] = [];
  const other: DeskWork[] = [];
  for (const item of work) {
    if (item.state === "later") continue;
    if (item.state === "running") running.push(item);
    else other.push(item);
  }
  return [...running, ...other];
}

function normalizeRowText(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLocaleLowerCase();
}

/** Picks the first non-empty secondary label that adds information beyond the row's primary title. */
export function resolveEmptyQueueRowSubtitle(
  title: string,
  candidates: readonly (string | null | undefined)[],
): string | null {
  const normalizedTitle = normalizeRowText(title);
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    if (normalizeRowText(trimmed) === normalizedTitle) continue;
    return trimmed;
  }
  return null;
}

export interface DeskEmptyQueueProps {
  readonly head: ReactNode;
  readonly working: readonly DeskWork[];
  readonly aside: readonly DeskCard[];
  readonly now: number;
  readonly offline?: boolean | undefined;
  readonly onOpenWork?: ((work: DeskWork) => void) | undefined;
  readonly onOpenAsideCard?: ((card: DeskCard) => void) | undefined;
  readonly onOpenOptimus: () => void;
  readonly optimusShortcut?: ReactNode | undefined;
  readonly renderProjectIcon?: DeskRenderProjectIcon | undefined;
  readonly className?: string | undefined;
}

function renderPlainProjectIcon(
  target: {
    readonly environmentId: string;
    readonly projectId?: string | undefined;
    readonly label: string;
    readonly projectIcon?: DeskWork["projectIcon"] | undefined;
  },
  className: string,
  renderProjectIcon?: DeskRenderProjectIcon,
) {
  if (renderProjectIcon) {
    return renderProjectIcon(target, className);
  }
  return <DeskProjectIcon label={target.label} icon={target.projectIcon} className={className} />;
}

function AutobotMissionRow(props: {
  readonly work: DeskWork;
  readonly now: number;
  readonly onOpen?: ((work: DeskWork) => void) | undefined;
  readonly renderProjectIcon?: DeskRenderProjectIcon | undefined;
}) {
  const { work, now, onOpen, renderProjectIcon } = props;
  const running = work.state === "running";
  const waiting = work.state === "waiting";
  const answered = work.state === "answered";
  const href = onOpen ? null : workThreadHref(work);
  const rawTiming = work.timingText ?? ageOf(work.since, now);
  const compactTiming =
    running || waiting ? rawTiming.replace(/^(?:працює|чекає)\s+/i, "") : rawTiming;
  const title = work.threadTitle?.trim() || work.label.trim();
  const subtitle = resolveEmptyQueueRowSubtitle(title, [work.label]);
  const hasModelIcon = resolveDeskModelVendor(work.model) !== null;
  const hasMetaRow = subtitle !== null || Boolean(work.environmentLabel) || hasModelIcon;
  const statusSrLabel = running ? "Працює" : waiting ? "Чекає" : "Готово";
  const statusClassName = work.stalled
    ? "text-(--desk-warn)"
    : running
      ? "text-(--desk-info)"
      : answered
        ? "text-(--desk-ok)"
        : "text-(--desk-ink-3)";
  const statusIcon = running ? (
    <DeskWorkingIcon className="size-3.5 shrink-0" />
  ) : waiting ? (
    <DeskWaitingIcon className="size-3.5 shrink-0" />
  ) : (
    <CircleCheckIcon className="size-3.5 shrink-0" />
  );

  const rowClassName =
    "-outline-offset-2 flex min-h-14 w-full cursor-pointer items-center gap-3 border-(--desk-line-subtle) border-t px-3.5 py-2.5 text-left transition-colors hover:bg-(--desk-subtle) active:bg-(--desk-fill-hover)";

  const content = (
    <>
      {renderPlainProjectIcon(
        {
          environmentId: work.environmentId,
          projectId: work.projectId,
          label: work.label,
          projectIcon: work.projectIcon,
        },
        "size-5 shrink-0",
        renderProjectIcon,
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-(--desk-ink) text-[14px] leading-tight">
          {title}
        </span>
        {hasMetaRow ? (
          <span className="flex min-w-0 items-center gap-1.5 text-(--desk-ink-3) text-xs">
            {subtitle !== null ? <span className="truncate">{subtitle}</span> : null}
            {work.environmentLabel ? (
              <>
                {subtitle !== null ? <span aria-hidden="true">·</span> : null}
                <DeskEnvIcon label={work.environmentLabel} className="size-3 shrink-0" />
              </>
            ) : null}
            {hasModelIcon ? (
              <DeskModelIcon model={work.model} className="size-3.5 shrink-0" />
            ) : null}
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          "flex shrink-0 items-center gap-1 font-medium text-xs tabular-nums",
          statusClassName,
        )}
      >
        {statusIcon}
        <span className="sr-only">{statusSrLabel}</span>
        <span>{answered ? "Готово" : compactTiming}</span>
      </span>
    </>
  );

  if (onOpen) {
    return (
      <button type="button" onClick={() => onOpen(work)} className={rowClassName}>
        {content}
      </button>
    );
  }
  if (href) {
    return (
      <a
        href={href}
        target="_top"
        rel="noreferrer"
        aria-label={subtitle !== null ? `${subtitle} · ${title}` : title}
        className={rowClassName}
      >
        {content}
      </a>
    );
  }
  return <div className={rowClassName}>{content}</div>;
}

function PausedCardRow(props: {
  readonly card: DeskCard;
  readonly now: number;
  readonly onOpen: (card: DeskCard) => void;
  readonly renderProjectIcon?: DeskRenderProjectIcon | undefined;
}) {
  const { card, now, onOpen, renderProjectIcon } = props;
  const title =
    card.summary?.trim() || card.title.trim() || card.threadTitle.trim() || card.label.trim();
  const subtitle = resolveEmptyQueueRowSubtitle(title, [card.threadTitle, card.label]);
  const wakeLabel = card.snoozedUntil ? formatDeskSnoozeShort(card.snoozedUntil, now) : null;

  return (
    <button
      type="button"
      onClick={() => onOpen(card)}
      className="-outline-offset-2 flex min-h-14 w-full cursor-pointer items-center gap-3 border-(--desk-line-subtle) border-t px-3.5 py-2.5 text-left transition-colors hover:bg-(--desk-subtle) active:bg-(--desk-fill-hover)"
    >
      {renderPlainProjectIcon(
        {
          environmentId: card.environmentId,
          projectId: card.projectId,
          label: card.label,
          projectIcon: card.projectIcon,
        },
        "size-5 shrink-0",
        renderProjectIcon,
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-(--desk-ink) text-[14px] leading-tight">
          {title}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-(--desk-ink-3) text-xs">
          <DeskBadge {...DESK_KIND[card.kind]} className="size-3.5" />
          {subtitle !== null ? <span className="truncate">{subtitle}</span> : null}
          <DeskModelIcon model={card.model} className="size-3.5 shrink-0" />
        </span>
      </span>
      {wakeLabel ? (
        <span className="shrink-0 font-medium text-(--desk-ink-3) text-xs tabular-nums">
          {wakeLabel}
        </span>
      ) : null}
    </button>
  );
}

function CollapsiblePanel(props: {
  readonly open: boolean;
  readonly id: string;
  readonly labelledBy: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      id={props.id}
      role="region"
      aria-labelledby={props.labelledBy}
      aria-hidden={!props.open}
      inert={!props.open}
      data-open={props.open ? "true" : "false"}
      className="desk-collapse"
    >
      <div>{props.children}</div>
    </div>
  );
}

export function DeskEmptyQueue(props: DeskEmptyQueueProps) {
  const { aside, now, offline = false, onOpenAsideCard, onOpenOptimus } = props;
  const [workOpen, setWorkOpen] = useState(false);
  const [asideOpen, setAsideOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [scrollFloorHeight, setScrollFloorHeight] = useState<number | null>(null);
  const hasScrollFloor = scrollFloorHeight !== null;
  const baseId = useId();
  const workTriggerId = `${baseId}-work-trigger`;
  const workPanelId = `${baseId}-work-panel`;
  const asideTriggerId = `${baseId}-aside-trigger`;
  const asidePanelId = `${baseId}-aside-panel`;

  // Hold enough height beneath a scrolled-down collapse so the browser does not clamp scrollTop upward.
  const preserveScrollFloor = () => {
    const root = rootRef.current;
    const scroller = root?.closest<HTMLElement>("[data-card-scroller]");
    if (!root || !scroller || scroller.scrollTop <= 0) return;
    const overhead = scroller.scrollHeight - root.offsetHeight;
    const minHeight = Math.ceil(scroller.scrollTop + scroller.clientHeight - overhead);
    setScrollFloorHeight((prev) => (prev !== null && prev >= minHeight ? prev : minHeight));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external scroller to release collapse floor on scroll-up
  useEffect(() => {
    if (!hasScrollFloor) return;
    const scroller = rootRef.current?.closest<HTMLElement>("[data-card-scroller]");
    if (!scroller) return;
    const onScroll = () => {
      const root = rootRef.current;
      if (!root) return;
      const top = scroller.scrollTop;
      if (top <= 0) {
        setScrollFloorHeight(null);
        return;
      }
      const overhead = scroller.scrollHeight - root.offsetHeight;
      const needed = Math.ceil(top + scroller.clientHeight - overhead);
      setScrollFloorHeight((prev) => (prev !== null && needed < prev ? needed : prev));
    };
    const onResize = () => setScrollFloorHeight(null);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, [hasScrollFloor]);

  const orderedWork = orderEmptyQueueWork(props.working);
  const hasAsideToggle = aside.length > 0 && onOpenAsideCard !== undefined;
  const hasAnyToggle = orderedWork.length > 0 || hasAsideToggle;

  return (
    <div
      ref={rootRef}
      data-desk-empty-queue
      style={scrollFloorHeight === null ? undefined : { minHeight: scrollFloorHeight }}
      className={cn(
        "desk-empty-queue mx-auto flex w-full max-w-[388px] shrink-0 flex-col items-center gap-2.5 px-3 pb-6",
        props.className,
      )}
    >
      <div className="flex flex-col items-center">
        {props.head}
        <div className="mt-1 flex h-5 items-center justify-center">
          {offline ? (
            <div className="flex items-center gap-1.5 font-medium text-(--desk-ink-2) text-xs">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-(--desk-warn)" />
              <span>Частина машин офлайн</span>
            </div>
          ) : !hasAnyToggle ? (
            <div className="flex items-center gap-1.5 font-medium text-(--desk-ink-2) text-xs">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-(--desk-ok)" />
              <span>Усі автоботи вільні</span>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex w-full flex-col gap-2.5">
        {orderedWork.length > 0 ? (
          <div className="w-full overflow-hidden rounded-[18px] border border-(--desk-line) bg-(--desk-surface)">
            <button
              id={workTriggerId}
              type="button"
              aria-expanded={workOpen}
              aria-controls={workPanelId}
              onClick={() => {
                if (workOpen) preserveScrollFloor();
                setWorkOpen((was) => !was);
              }}
              className="-outline-offset-2 flex min-h-13 w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-(--desk-subtle) active:bg-(--desk-fill-hover)"
            >
              <DeskWorkingIcon className="size-4 shrink-0 text-(--desk-info)" />
              <span className="shrink-0 whitespace-nowrap font-medium text-(--desk-ink) text-[14px]">
                У роботі
              </span>
              <span className="shrink-0 rounded-full bg-[color-mix(in_oklab,var(--desk-info)_16%,var(--desk-surface))] px-2 py-0.5 font-medium text-(--desk-info) text-xs tabular-nums">
                {orderedWork.length}
              </span>
              <span className="flex-1" />
              <span
                aria-hidden={workOpen}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 transition-opacity duration-(--desk-t-fast) ease-(--desk-ease) motion-reduce:transition-none",
                  workOpen ? "pointer-events-none opacity-0" : "opacity-100",
                )}
              >
                {orderedWork.slice(0, MAX_PREVIEW_ICONS).map((work) => (
                  <span key={work.key} className="inline-flex shrink-0 items-center">
                    {renderPlainProjectIcon(
                      {
                        environmentId: work.environmentId,
                        projectId: work.projectId,
                        label: work.label,
                        projectIcon: work.projectIcon,
                      },
                      "size-4 shrink-0",
                      props.renderProjectIcon,
                    )}
                  </span>
                ))}
              </span>
              <ChevronDownIcon
                className={cn(
                  "size-4 shrink-0 text-(--desk-ink-3) transition-transform duration-(--desk-t-spring) ease-(--desk-ease) motion-reduce:transition-none",
                  workOpen && "rotate-180",
                )}
              />
            </button>
            <CollapsiblePanel open={workOpen} id={workPanelId} labelledBy={workTriggerId}>
              {orderedWork.map((work) => (
                <AutobotMissionRow
                  key={work.key}
                  work={work}
                  now={now}
                  onOpen={props.onOpenWork}
                  renderProjectIcon={props.renderProjectIcon}
                />
              ))}
            </CollapsiblePanel>
          </div>
        ) : null}

        {hasAsideToggle ? (
          <div className="w-full overflow-hidden rounded-[18px] border border-(--desk-line) bg-(--desk-surface)">
            <button
              id={asideTriggerId}
              type="button"
              aria-expanded={asideOpen}
              aria-controls={asidePanelId}
              onClick={() => {
                if (asideOpen) preserveScrollFloor();
                setAsideOpen((was) => !was);
              }}
              className="-outline-offset-2 flex min-h-13 w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-(--desk-subtle) active:bg-(--desk-fill-hover)"
            >
              <ClockIcon className="size-4 shrink-0 text-(--desk-ink-3)" />
              <span className="shrink-0 whitespace-nowrap font-medium text-(--desk-ink) text-[14px]">
                На паузі
              </span>
              <span className="shrink-0 rounded-full bg-(--desk-subtle) px-2 py-0.5 font-medium text-(--desk-ink) text-xs tabular-nums">
                {aside.length}
              </span>
              <span className="flex-1" />
              <span
                aria-hidden={asideOpen}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 transition-opacity duration-(--desk-t-fast) ease-(--desk-ease) motion-reduce:transition-none",
                  asideOpen ? "pointer-events-none opacity-0" : "opacity-100",
                )}
              >
                {aside.slice(0, MAX_PREVIEW_ICONS).map((card) => (
                  <span key={card.key} className="inline-flex shrink-0 items-center">
                    {renderPlainProjectIcon(
                      {
                        environmentId: card.environmentId,
                        projectId: card.projectId,
                        label: card.label,
                        projectIcon: card.projectIcon,
                      },
                      "size-4 shrink-0",
                      props.renderProjectIcon,
                    )}
                  </span>
                ))}
              </span>
              <ChevronDownIcon
                className={cn(
                  "size-4 shrink-0 text-(--desk-ink-3) transition-transform duration-(--desk-t-spring) ease-(--desk-ease) motion-reduce:transition-none",
                  asideOpen && "rotate-180",
                )}
              />
            </button>
            <CollapsiblePanel open={asideOpen} id={asidePanelId} labelledBy={asideTriggerId}>
              {aside.map((card) => (
                <PausedCardRow
                  key={card.key}
                  card={card}
                  now={now}
                  onOpen={onOpenAsideCard}
                  renderProjectIcon={props.renderProjectIcon}
                />
              ))}
            </CollapsiblePanel>
          </div>
        ) : null}

        <DeskButton onClick={onOpenOptimus} className="mt-1 h-12 w-full rounded-[15px] text-sm">
          <OptimusHeadIcon className="size-4.5" />
          Написати Optimus
          {props.optimusShortcut}
        </DeskButton>
      </div>
    </div>
  );
}
