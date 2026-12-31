import { ChevronDownIcon, ChevronRightIcon, CircleCheckIcon, ClockIcon } from "./hugeicons.tsx";
import { Fragment, type ReactNode, type TouchEvent, useRef, useState } from "react";

import { cn } from "./cn.ts";
import { workThreadHref } from "./deeplink.ts";
import {
  deskBucketGroupKey,
  deskCollapsedGroupId,
  type DeskGroup,
  deskGroupKey,
  type DeskGroupScope,
  groupDeskItems,
  isDeskGroupCollapsed,
  visibleDeskGroupItems,
} from "./groups.ts";
import {
  DESK_KIND,
  DeskBadge,
  DeskEnvIcon,
  DeskKindPill,
  DeskModelIcon,
  DeskProjectIcon,
  DeskWaitingIcon,
  DeskWorkingIcon,
  NOT_SENT,
} from "./icons.tsx";
import { DeskButton } from "./primitives.tsx";
import { formatDeskSnoozeShort } from "./snooze.ts";
import { ageOf, formatClockTime, minuteStore, useStore } from "./store.ts";
import type {
  DeskCard,
  DeskClosedAction,
  DeskClosedCard,
  DeskProjectIconSpec,
  DeskWork,
} from "./types.ts";

export interface DeskProjectIconRenderTarget {
  readonly environmentId: string;
  readonly projectId?: string | undefined;
  readonly label: string;
  readonly projectIcon?: DeskProjectIconSpec | undefined;
}

export type DeskRenderProjectIcon = (
  target: DeskProjectIconRenderTarget,
  className: string,
) => ReactNode;

const CLOSED_REASON_LABEL: Readonly<Record<DeskClosedAction, string>> = {
  answered: "Вирішено",
  done: "Виконано",
  seen: "Переглянуто",
  closed: "Закрито",
  dismissed: "Закрито",
};

function stripAnswerFooter(text: string): string {
  return text.replace(/\n+— зі сторінки \S+\s*$/, "").trim();
}

export function DeskFold(props: {
  readonly title: string;
  readonly count: number;
  readonly open?: boolean;
  readonly controlledOpen?: boolean;
  readonly onToggle?: () => void;
  readonly showWhenEmpty?: boolean;
  readonly children: ReactNode;
}) {
  const [internalOpen, setInternalOpen] = useState(props.open ?? false);
  const open = props.controlledOpen ?? internalOpen;
  if (props.count === 0 && !props.showWhenEmpty) return null;
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  const toggle = () => {
    if (props.onToggle) props.onToggle();
    else setInternalOpen((was) => !was);
  };
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="mt-2 flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-[12px] px-3 py-1.5 text-left font-medium text-(--desk-ink-2) text-[13px] transition-colors hover:bg-(--desk-subtle) hover:text-(--desk-ink) pointer-coarse:min-h-11"
      >
        <Chevron className="size-4 shrink-0 text-(--desk-ink-3)" />
        <span className="min-w-0 flex-1 truncate">{props.title}</span>
        <span className="text-(--desk-ink-3) text-xs tabular-nums">{props.count}</span>
      </button>
      {open ? props.children : null}
    </>
  );
}

export function DeskWorkRow(props: {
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
  const title = work.threadTitle?.trim() || work.label;
  const statusSrLabel = running
    ? "Працює"
    : waiting
      ? "Чекає"
      : answered
        ? "Готово"
        : "Повернеться пізніше";
  const statusClassName = work.stalled
    ? "text-(--desk-warn) font-medium"
    : running
      ? "text-(--desk-info) font-medium"
      : answered
        ? "text-(--desk-ok) font-medium"
        : "text-(--desk-ink-3)";
  const statusIcon = running ? (
    <DeskWorkingIcon className="size-3.5 shrink-0 -translate-y-[0.5px]" />
  ) : waiting ? (
    <DeskWaitingIcon className="size-3.5 shrink-0 -translate-y-[0.5px]" />
  ) : answered ? (
    <CircleCheckIcon className="size-3.5 shrink-0 -translate-y-[0.5px]" />
  ) : (
    <ClockIcon className="size-3.5 shrink-0 -translate-y-[0.5px]" />
  );
  const projectIconNode = renderProjectIcon ? (
    renderProjectIcon(
      {
        environmentId: work.environmentId,
        projectId: work.projectId,
        label: work.label,
        projectIcon: work.projectIcon,
      },
      "mt-0.5 size-5 shrink-0",
    )
  ) : (
    <DeskProjectIcon
      label={work.label}
      icon={work.projectIcon}
      className="mt-0.5 size-5 shrink-0"
    />
  );
  const body = (
    <>
      {projectIconNode}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-start gap-2">
          <span
            className={cn(
              "line-clamp-2 min-w-0 flex-1 font-medium text-[15px] leading-5 tracking-[-0.01em] md:text-[13px] md:leading-[1.35]",
              running || answered ? "text-(--desk-ink)" : "text-(--desk-ink-2)",
            )}
          >
            {title}
          </span>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 pt-0.5 text-xs leading-4 tabular-nums",
              statusClassName,
            )}
          >
            {statusIcon}
            <span className="sr-only">{statusSrLabel}</span>
            <span>{answered ? "Готово" : compactTiming}</span>
          </span>
        </span>
        <span className="flex min-w-0 items-center justify-between gap-2 text-(--desk-ink-3) text-xs leading-4">
          <span className="flex min-w-0 items-center gap-1.5">
            {work.environmentLabel ? (
              <>
                <DeskEnvIcon label={work.environmentLabel} className="size-3.5 shrink-0" />
                <span className="truncate">{work.environmentLabel}</span>
              </>
            ) : work.text && work.text !== title ? (
              <span className="truncate">{work.text}</span>
            ) : work.label && work.label !== title ? (
              <span className="truncate">{work.label}</span>
            ) : null}
          </span>
          <DeskModelIcon model={work.model} className="size-4 shrink-0" />
        </span>
      </span>
    </>
  );
  const cls =
    "flex min-h-13 w-full cursor-pointer items-start gap-2.5 rounded-[12px] px-2.5 py-2 text-left transition-colors hover:bg-(--desk-subtle) max-md:rounded-[14px] max-md:px-3 max-md:py-2.5";
  if (onOpen) {
    return (
      <button type="button" onClick={() => onOpen(work)} className={cls}>
        {body}
      </button>
    );
  }
  if (href) {
    return (
      <a
        href={href}
        target="_top"
        rel="noreferrer"
        aria-label={`${work.label} · ${title}`}
        className={cls}
      >
        {body}
      </a>
    );
  }
  return <div className={cls}>{body}</div>;
}

export function DeskStackRow(props: {
  readonly card: DeskCard;
  readonly shown: boolean;
  readonly unseen: boolean;
  readonly failed: boolean;
  readonly now: number;
  readonly place?: number | undefined;
  readonly grouped: boolean;
  readonly onOpen: () => void;
  readonly onDone?: ((card: DeskCard) => void) | undefined;
  readonly renderProjectIcon?: DeskRenderProjectIcon | undefined;
}) {
  const { card } = props;
  const spec = props.failed ? NOT_SENT : DESK_KIND[card.kind];
  const displayTitle = card.summary ?? card.title;
  const displayLabel = card.threadTitle || card.label;
  const placeBadge =
    props.place !== undefined && props.place <= 9 ? (
      <span className="shrink-0 font-mono text-(--desk-ink-3) text-2xs max-md:hidden">
        ⌘{props.place}
      </span>
    ) : null;
  const snoozeBadge = card.snoozedUntil ? (
    <span className="desk-pill">
      <ClockIcon className="size-3" />
      {formatDeskSnoozeShort(card.snoozedUntil, props.now)}
    </span>
  ) : null;

  return (
    <button
      type="button"
      aria-current={props.shown}
      ref={(row) => {
        if (props.shown) row?.scrollIntoView({ block: "nearest" });
      }}
      onClick={props.onOpen}
      onMouseDown={(event) => {
        if (props.onDone && event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (!props.onDone || event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        props.onDone(card);
      }}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-1.5 rounded-[14px] border px-3 py-2.5 text-left transition-colors",
        props.shown
          ? "border-(--desk-selected-line) bg-(--desk-selected)"
          : "border-transparent hover:bg-(--desk-subtle)",
      )}
    >
      <span className="flex w-full items-center gap-2">
        {props.grouped ? (
          <DeskKindPill spec={spec} />
        ) : (
          <>
            {props.renderProjectIcon ? (
              props.renderProjectIcon(
                {
                  environmentId: card.environmentId,
                  projectId: card.projectId,
                  label: card.label,
                  projectIcon: card.projectIcon,
                },
                "size-5 shrink-0",
              )
            ) : (
              <DeskProjectIcon
                label={card.label}
                icon={card.projectIcon}
                className="size-5 shrink-0"
              />
            )}
            <DeskModelIcon model={card.model} className="size-4 shrink-0" />
            {card.environmentLabel ? (
              <DeskEnvIcon
                label={card.environmentLabel}
                className="size-3.5 shrink-0 text-(--desk-ink-3)"
              />
            ) : null}
            <span
              className={cn(
                "min-w-0 flex-1 truncate font-medium text-[15px] leading-5 tracking-[-0.01em] md:text-sm",
                props.shown
                  ? "text-(--desk-info)"
                  : props.unseen
                    ? "text-(--desk-ink)"
                    : "text-(--desk-ink-2)",
              )}
            >
              {displayLabel}
            </span>
          </>
        )}
        {props.grouped ? <span className="flex-1" /> : null}
        <span className="shrink-0 text-(--desk-ink-3) text-xs tabular-nums">
          {ageOf(card.createdAt, props.now)}
        </span>
        {props.unseen ? (
          <span
            role="img"
            aria-label="Непрочитано"
            className="size-2 shrink-0 rounded-full bg-(--desk-info)"
          />
        ) : null}
      </span>
      <span className="flex w-full items-center gap-2">
        {props.grouped ? null : <DeskBadge {...spec} />}
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[13px] leading-4.5 md:text-(length:--desk-text-ui)",
            props.shown || props.unseen ? "text-(--desk-ink)" : "text-(--desk-ink-2)",
          )}
        >
          {displayTitle}
        </span>
        {snoozeBadge}
        {placeBadge}
      </span>
    </button>
  );
}

function StackGroups(props: {
  readonly groups: readonly DeskGroup<DeskCard>[];
  readonly scope: "waiting" | "aside";
  readonly collapsedGroups: ReadonlySet<string>;
  readonly onToggleGroup: (groupKey: string) => void;
  readonly onOpenCard: (card: DeskCard) => void;
  readonly onDoneCard?: ((card: DeskCard) => void) | undefined;
  readonly shownKey: string | null | undefined;
  readonly seenKeys: ReadonlySet<string>;
  readonly failedKeys: ReadonlySet<string>;
  readonly now: number;
  readonly showPlaces: boolean;
  readonly renderProjectIcon?: DeskRenderProjectIcon | undefined;
}) {
  const placeByKey = props.showPlaces
    ? new Map(
        visibleDeskGroupItems(props.groups, props.scope, props.collapsedGroups).map(
          (card, index) => [card.key, index + 1] as const,
        ),
      )
    : null;

  return props.groups.map((group) => {
    const grouped = group.items.length > 1;
    const collapsed = isDeskGroupCollapsed(props.scope, group, props.collapsedGroups);
    const first = group.items[0]!;
    const hasUnseen = collapsed && group.items.some((card) => !props.seenKeys.has(card.key));
    const hasUrgent = collapsed && group.items.some((card) => card.kind === "urgent");
    const hasBlocker = collapsed && group.items.some((card) => card.kind === "blocker");
    const hasFailed = collapsed && group.items.some((card) => props.failedKeys.has(card.key));
    const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon;

    return (
      <Fragment key={group.groupKey}>
        {grouped ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            data-stack-group={deskCollapsedGroupId(props.scope, group.groupKey)}
            onClick={() => props.onToggleGroup(group.groupKey)}
            className={cn(
              "mt-2 flex min-h-8 w-full cursor-pointer items-center gap-1.5 rounded-[12px] px-2.5 py-1 text-left font-medium text-(--desk-ink-2) text-xs transition-colors hover:bg-(--desk-fill-hover) pointer-coarse:min-h-11",
              collapsed && "bg-(--desk-subtle)",
            )}
          >
            <Chevron className="size-3.5 shrink-0 text-(--desk-ink-3)" />
            {hasUnseen ? (
              <span
                aria-label="Є непрочитані"
                className="size-1.5 shrink-0 rounded-full bg-(--desk-info)"
              />
            ) : null}
            <span className="min-w-0 flex-1 truncate text-(--desk-ink)">
              {first.threadTitle || first.label}
            </span>
            {hasUrgent ? (
              <DeskKindPill spec={DESK_KIND.urgent} />
            ) : hasFailed ? (
              <DeskKindPill spec={NOT_SENT} />
            ) : hasBlocker ? (
              <DeskKindPill spec={DESK_KIND.blocker} />
            ) : null}
            <span className="shrink-0 text-(--desk-ink-3) text-2xs tabular-nums">
              {group.items.length}
            </span>
          </button>
        ) : null}
        {collapsed
          ? null
          : group.items.map((card) => {
              const place = placeByKey?.get(card.key);
              return (
                <DeskStackRow
                  key={card.key}
                  card={card}
                  shown={card.key === props.shownKey}
                  unseen={!props.seenKeys.has(card.key)}
                  failed={props.failedKeys.has(card.key)}
                  now={props.now}
                  grouped={grouped}
                  onOpen={() => props.onOpenCard(card)}
                  onDone={props.onDoneCard}
                  place={place}
                  renderProjectIcon={props.renderProjectIcon}
                />
              );
            })}
      </Fragment>
    );
  });
}

export function DeskClosedRow(props: {
  readonly card: DeskClosedCard;
  readonly shown: boolean;
  readonly now: number;
  readonly grouped: boolean;
  readonly onOpen: () => void;
  readonly renderProjectIcon?: DeskRenderProjectIcon | undefined;
}) {
  const { card } = props;
  const rawAnswer = card.answerText ?? card.sentText;
  const answerPreview = rawAnswer ? stripAnswerFooter(rawAnswer) : null;
  const clock = formatClockTime(card.closedAt);
  const age = ageOf(card.closedAt, props.now);
  const answered = card.action === "answered";
  const reasonPill = (
    <span data-tone={answered ? "result" : "current"} className="desk-pill">
      {CLOSED_REASON_LABEL[card.action]}
    </span>
  );

  return (
    <button
      type="button"
      aria-current={props.shown}
      ref={(row) => {
        if (props.shown) row?.scrollIntoView({ block: "nearest" });
      }}
      onClick={props.onOpen}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-1.5 rounded-[14px] border px-3 py-2.5 text-left transition-colors",
        props.shown
          ? "border-(--desk-selected-line) bg-(--desk-selected)"
          : "border-transparent hover:bg-(--desk-subtle)",
      )}
    >
      <span className="flex w-full items-center gap-2">
        {props.grouped ? (
          reasonPill
        ) : (
          <>
            {props.renderProjectIcon ? (
              props.renderProjectIcon(
                {
                  environmentId: card.environmentId,
                  projectId: card.projectId,
                  label: card.label ?? card.threadTitle,
                  projectIcon: card.projectIcon,
                },
                "size-5 shrink-0",
              )
            ) : (
              <DeskProjectIcon
                label={card.label ?? card.threadTitle}
                icon={card.projectIcon}
                className="size-5 shrink-0"
              />
            )}
            <DeskModelIcon model={card.model} className="size-4 shrink-0" />
            {card.environmentLabel ? (
              <DeskEnvIcon
                label={card.environmentLabel}
                className="size-3.5 shrink-0 text-(--desk-ink-3)"
              />
            ) : null}
            <span
              className={cn(
                "min-w-0 flex-1 truncate font-medium text-[15px] leading-5 tracking-[-0.01em] md:text-sm",
                props.shown ? "text-(--desk-info)" : "text-(--desk-ink)",
              )}
            >
              {card.threadTitle || card.label}
            </span>
          </>
        )}
        {props.grouped ? <span className="flex-1" /> : null}
        <span className="shrink-0 text-(--desk-ink-3) text-xs tabular-nums">
          {clock ? `${clock} · ${age}` : age}
        </span>
      </span>
      <span className="flex w-full items-center gap-2">
        <DeskBadge {...DESK_KIND[card.kind]} />
        <span className="min-w-0 flex-1 truncate text-(--desk-ink-2) text-[13px] leading-4.5 md:text-(length:--desk-text-ui)">
          <span className="text-(--desk-ink)">{card.summary ?? card.title}</span>
          {answerPreview ? <span> · {answerPreview}</span> : null}
        </span>
        {props.grouped ? null : reasonPill}
      </span>
    </button>
  );
}

function ClosedGroups(props: {
  readonly groups: readonly DeskGroup<DeskClosedCard>[];
  readonly collapsedGroups: ReadonlySet<string>;
  readonly onToggleGroup: (groupKey: string) => void;
  readonly onOpenClosedCard: (card: DeskClosedCard) => void;
  readonly shownKey: string | null | undefined;
  readonly now: number;
  readonly renderProjectIcon?: DeskRenderProjectIcon | undefined;
}) {
  return props.groups.map((group) => {
    const grouped = group.items.length > 1;
    const collapsed = isDeskGroupCollapsed("closed", group, props.collapsedGroups);
    const first = group.items[0]!;
    const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon;

    return (
      <Fragment key={group.groupKey}>
        {grouped ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            data-stack-group={deskCollapsedGroupId("closed", group.groupKey)}
            onClick={() => props.onToggleGroup(group.groupKey)}
            className={cn(
              "mt-2 flex min-h-8 w-full cursor-pointer items-center gap-1.5 rounded-[12px] px-2.5 py-1 text-left font-medium text-(--desk-ink-2) text-xs transition-colors hover:bg-(--desk-fill-hover) pointer-coarse:min-h-11",
              collapsed && "bg-(--desk-subtle)",
            )}
          >
            <Chevron className="size-3.5 shrink-0 text-(--desk-ink-3)" />
            <span className="min-w-0 flex-1 truncate text-(--desk-ink)">
              {first.threadTitle || first.label}
            </span>
            {first.environmentLabel ? (
              <span className="shrink-0 text-(--desk-ink-3) text-2xs">
                {first.environmentLabel}
              </span>
            ) : null}
            <span className="shrink-0 text-(--desk-ink-3) text-2xs tabular-nums">
              {group.items.length}
            </span>
          </button>
        ) : null}
        {collapsed
          ? null
          : group.items.map((card) => (
              <DeskClosedRow
                key={card.key}
                card={card}
                shown={card.key === props.shownKey}
                now={props.now}
                grouped={grouped}
                onOpen={() => props.onOpenClosedCard(card)}
                renderProjectIcon={props.renderProjectIcon}
              />
            ))}
      </Fragment>
    );
  });
}

export function CollapsedQueueHint(props: {
  readonly scope: "waiting" | "closed";
  readonly cardCount: number;
  readonly groupCount: number;
  readonly onExpandAll: () => void;
}) {
  return (
    <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="font-medium text-(--desk-ink) text-[0.9375rem] tracking-[-0.01em]">
        {props.scope === "waiting"
          ? "Усі групи в черзі згорнуто"
          : "Усі групи в «Закриті» згорнуто"}
      </p>
      <p className="text-(--desk-ink-2) text-(length:--desk-text-ui) leading-5">
        Згорнуто карток: <span className="tabular-nums">{props.cardCount}</span> (груп:{" "}
        <span className="tabular-nums">{props.groupCount}</span>). Розгорни потрібну групу зліва або
        відкрий усі одразу.
      </p>
      <DeskButton variant="outline" size="sm" onClick={props.onExpandAll}>
        Розгорнути всі
      </DeskButton>
    </div>
  );
}

const EMPTY_SET: ReadonlySet<string> = new Set();

export type DeskSidebarTab = "waiting" | "work" | "closed";

const SIDEBAR_TABS: readonly DeskSidebarTab[] = ["waiting", "work", "closed"];

export interface DeskCardsSidebarProps {
  readonly waiting: readonly DeskCard[];
  readonly aside?: readonly DeskCard[] | undefined;
  readonly closed: readonly DeskClosedCard[];
  /** Authoritative total closed cards count when larger than the capped `closed` preview list. */
  readonly closedCount?: number | undefined;
  readonly answers?: readonly DeskWork[] | undefined;
  readonly working?: readonly DeskWork[] | undefined;
  readonly later?: readonly DeskWork[] | undefined;
  readonly activeTab: DeskSidebarTab;
  readonly onTabChange: (tab: DeskSidebarTab) => void;
  readonly shownKey: string | null | undefined;
  readonly seenKeys?: ReadonlySet<string> | undefined;
  readonly failedKeys?: ReadonlySet<string> | undefined;
  readonly collapsedGroups: ReadonlySet<string>;
  readonly onToggleGroup: (scope: DeskGroupScope, groupKey: string) => void;
  readonly onOpenCard: (card: DeskCard) => void;
  readonly onOpenClosedCard: (card: DeskClosedCard) => void;
  readonly onDoneCard?: ((card: DeskCard) => void) | undefined;
  readonly onOpenWork?: ((work: DeskWork) => void) | undefined;
  readonly now?: number | undefined;
  readonly showPlaces?: boolean | undefined;
  readonly asList?: boolean | undefined;
  readonly renderProjectIcon?: DeskRenderProjectIcon | undefined;
  readonly className?: string | undefined;
}

export function DeskCardsSidebar(props: DeskCardsSidebarProps) {
  const clockNow = useStore(minuteStore);
  const now = props.now ?? clockNow;
  const aside = props.aside ?? [];
  const answers = props.answers ?? [];
  const working = props.working ?? [];
  const later = props.later ?? [];
  const seenKeys = props.seenKeys ?? EMPTY_SET;
  const failedKeys = props.failedKeys ?? EMPTY_SET;
  const showPlaces = props.showPlaces ?? true;

  const [asideOpen, setAsideOpen] = useState(false);
  const [swipeDx, setSwipeDx] = useState(0);
  const touchRef = useRef<{ x: number; y: number; axis: "h" | "v" | null } | null>(null);
  const shownIsAside = props.shownKey != null && aside.some((card) => card.key === props.shownKey);

  const tabIndex = SIDEBAR_TABS.indexOf(props.activeTab);
  const workCount = answers.length + working.length + later.length;

  const onTouchStart = (event: TouchEvent<HTMLElement>) => {
    if (event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    touchRef.current = { x: touch.clientX, y: touch.clientY, axis: null };
    setSwipeDx(0);
  };
  const onTouchMove = (event: TouchEvent<HTMLElement>) => {
    const start = touchRef.current;
    if (!start || event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (start.axis === null) {
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      start.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? "h" : "v";
    }
    if (start.axis !== "h") return;
    const canMove = (dx < 0 && tabIndex < SIDEBAR_TABS.length - 1) || (dx > 0 && tabIndex > 0);
    setSwipeDx(Math.max(-64, Math.min(64, canMove ? dx * 0.45 : dx * 0.14)));
  };
  const onTouchEnd = (event: TouchEvent<HTMLElement>) => {
    const start = touchRef.current;
    touchRef.current = null;
    setSwipeDx(0);
    if (!start || start.axis !== "h") return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    if (dx <= -48 && tabIndex < SIDEBAR_TABS.length - 1) {
      props.onTabChange(SIDEBAR_TABS[tabIndex + 1]!);
    } else if (dx >= 48 && tabIndex > 0) {
      props.onTabChange(SIDEBAR_TABS[tabIndex - 1]!);
    }
  };
  const onTouchCancel = () => {
    touchRef.current = null;
    setSwipeDx(0);
  };

  const waitingGroups = groupDeskItems(props.waiting, deskBucketGroupKey);
  const asideGroups = groupDeskItems(aside, deskBucketGroupKey);
  const closedGroups = groupDeskItems(props.closed, deskGroupKey);
  const closedCount = props.closedCount ?? props.closed.length;

  const content = (
    <>
      <div
        role="tablist"
        aria-label="Розділи карток"
        className="mb-1 grid shrink-0 grid-cols-3 gap-0.5 rounded-(--desk-r-control) border border-(--desk-line) bg-(--desk-subtle) p-0.5"
      >
        {(
          [
            ["waiting", "Черга", props.waiting.length],
            ["work", "Праця", workCount],
            ["closed", "Закриті", closedCount],
          ] as const
        ).map(([tab, label, count]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={props.activeTab === tab}
            onClick={() => props.onTabChange(tab)}
            className={cn(
              "flex h-8 cursor-pointer items-center justify-center gap-1 rounded-[11px] border px-1.5 font-medium text-sm transition-colors pointer-coarse:h-11",
              props.activeTab === tab
                ? "border-(--desk-line) bg-(--desk-surface) text-(--desk-info)"
                : "border-transparent text-(--desk-ink-2) hover:text-(--desk-ink)",
            )}
          >
            <span className="truncate">{label}</span>
            <span className="text-(--desk-ink-3) text-xs tabular-nums">{count}</span>
          </button>
        ))}
      </div>

      <div
        className="flex flex-col gap-1 will-change-transform"
        style={
          swipeDx !== 0
            ? { transform: `translate3d(${swipeDx}px, 0, 0)`, transition: "none" }
            : {
                transform: "translate3d(0, 0, 0)",
                transition: "transform 160ms cubic-bezier(.22,1,.36,1)",
              }
        }
      >
        {props.activeTab === "work" ? (
          workCount > 0 ? (
            <div className="flex flex-col gap-1">
              {answers.length > 0 ? (
                <>
                  <p className="px-3 pt-1 pb-0.5 font-medium text-(--desk-ink-3) text-xs">
                    Відповіді без картки
                  </p>
                  {answers.map((work) => (
                    <DeskWorkRow
                      key={work.key}
                      work={work}
                      now={now}
                      onOpen={props.onOpenWork}
                      renderProjectIcon={props.renderProjectIcon}
                    />
                  ))}
                </>
              ) : null}
              {working.length > 0 ? (
                <>
                  {answers.length > 0 || later.length > 0 ? (
                    <p className="px-3 pt-1 pb-0.5 font-medium text-(--desk-ink-3) text-xs">
                      У роботі
                    </p>
                  ) : null}
                  {working.map((work) => (
                    <DeskWorkRow
                      key={work.key}
                      work={work}
                      now={now}
                      onOpen={props.onOpenWork}
                      renderProjectIcon={props.renderProjectIcon}
                    />
                  ))}
                </>
              ) : null}
              {later.length > 0 ? (
                <>
                  <p className="px-3 pt-2 pb-0.5 font-medium text-(--desk-ink-3) text-xs">
                    Повернуться пізніше
                  </p>
                  {later.map((work) => (
                    <DeskWorkRow
                      key={work.key}
                      work={work}
                      now={now}
                      onOpen={props.onOpenWork}
                      renderProjectIcon={props.renderProjectIcon}
                    />
                  ))}
                </>
              ) : null}
            </div>
          ) : (
            <p className="px-2.5 py-6 text-center text-(--desk-ink-3) text-(length:--desk-text-ui)">
              Зараз немає тредів у роботі.
            </p>
          )
        ) : props.activeTab === "closed" ? (
          props.closed.length > 0 ? (
            <ClosedGroups
              groups={closedGroups}
              collapsedGroups={props.collapsedGroups}
              onToggleGroup={(groupKey) => props.onToggleGroup("closed", groupKey)}
              onOpenClosedCard={props.onOpenClosedCard}
              shownKey={props.shownKey}
              now={now}
              renderProjectIcon={props.renderProjectIcon}
            />
          ) : (
            <p className="px-2.5 py-6 text-center text-(--desk-ink-3) text-(length:--desk-text-ui)">
              Поки немає закритих або вирішених карток.
            </p>
          )
        ) : (
          <>
            {props.waiting.length > 0 ? (
              <StackGroups
                groups={waitingGroups}
                scope="waiting"
                collapsedGroups={props.collapsedGroups}
                onToggleGroup={(groupKey) => props.onToggleGroup("waiting", groupKey)}
                onOpenCard={props.onOpenCard}
                onDoneCard={props.onDoneCard}
                shownKey={props.shownKey}
                seenKeys={seenKeys}
                failedKeys={failedKeys}
                now={now}
                showPlaces={showPlaces}
                renderProjectIcon={props.renderProjectIcon}
              />
            ) : (
              <p className="px-2.5 py-6 text-center text-(--desk-ink-3) text-(length:--desk-text-ui)">
                Карток, що чекають, немає.
              </p>
            )}
            <DeskFold
              title="Відкладені"
              count={aside.length}
              controlledOpen={asideOpen || shownIsAside}
              onToggle={() => setAsideOpen((was) => !was)}
            >
              <StackGroups
                groups={asideGroups}
                scope="aside"
                collapsedGroups={props.collapsedGroups}
                onToggleGroup={(groupKey) => props.onToggleGroup("aside", groupKey)}
                onOpenCard={props.onOpenCard}
                onDoneCard={props.onDoneCard}
                shownKey={props.shownKey}
                seenKeys={EMPTY_SET}
                failedKeys={failedKeys}
                now={now}
                showPlaces={false}
                renderProjectIcon={props.renderProjectIcon}
              />
            </DeskFold>
          </>
        )}
      </div>
    </>
  );

  if (props.asList) {
    return (
      <div
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchCancel}
        className={cn("flex flex-col gap-1 touch-pan-y", props.className)}
      >
        {content}
      </div>
    );
  }

  return (
    <nav
      aria-label="Черга карток"
      className={cn(
        "hidden w-[268px] shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain border-(--desk-line-subtle) border-r bg-(--desk-canvas) p-2.5 [-ms-overflow-style:none] [scrollbar-width:none] md:flex [&::-webkit-scrollbar]:hidden",
        props.className,
      )}
    >
      {content}
    </nav>
  );
}
