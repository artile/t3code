import { ChevronDownIcon, ChevronRightIcon, ClockIcon } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";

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
import { DESK_KIND, DeskBadge, DeskEnvIcon, DeskKindPill, NOT_SENT } from "./icons.tsx";
import { DeskButton } from "./primitives.tsx";
import { formatDeskSnoozeShort } from "./snooze.ts";
import { ageOf, formatClockTime, minuteStore, useStore } from "./store.ts";
import type { DeskCard, DeskClosedAction, DeskClosedCard, DeskWork } from "./types.ts";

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
        className="mt-2 flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1.5 text-left text-muted-foreground text-xs hover:text-foreground pointer-coarse:min-h-11"
      >
        <Chevron className="size-3.5 shrink-0" />
        <span className="truncate">{props.title}</span>
        <span className="font-mono text-2xs tabular-nums">{props.count}</span>
      </button>
      {open ? props.children : null}
    </>
  );
}

export function DeskWorkRow(props: {
  readonly work: DeskWork;
  readonly now: number;
  readonly onOpen?: ((work: DeskWork) => void) | undefined;
}) {
  const { work, now, onOpen } = props;
  const running = work.state === "running";
  const href = onOpen ? null : workThreadHref(work);
  const timing = work.timingText ?? ageOf(work.since, now);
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
        <span
          className={cn(
            "shrink-0 font-mono text-2xs tabular-nums",
            work.stalled && "text-warning-foreground",
          )}
        >
          {timing}
        </span>
      </span>
      {work.text === null ? null : <span className="line-clamp-2 pl-3">{work.text}</span>}
      {work.environmentLabel ? (
        <DeskEnvIcon label={work.environmentLabel} className="ml-3 size-3.5 opacity-80" />
      ) : null}
    </>
  );
  const cls =
    "flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-left text-muted-foreground text-xs transition-colors hover:bg-muted";
  if (onOpen) {
    return (
      <button type="button" onClick={() => onOpen(work)} className={cls}>
        {body}
      </button>
    );
  }
  if (href) {
    return (
      <a href={href} target="_top" rel="noreferrer" aria-label={work.label} className={cls}>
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
}) {
  const { card } = props;
  const spec = props.failed ? NOT_SENT : DESK_KIND[card.kind];
  const displayTitle = card.summary ?? card.title;
  const displayLabel = card.threadTitle || card.label;
  const placeBadge =
    props.place !== undefined && props.place <= 9 ? (
      <span className="shrink-0 font-mono text-2xs text-muted-foreground/70 max-md:hidden">
        ⌘{props.place}
      </span>
    ) : null;
  const snoozeBadge = card.snoozedUntil ? (
    <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
      <ClockIcon className="size-2.5" />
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
        "flex w-full cursor-pointer flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors",
        props.shown
          ? "border-foreground/20 bg-card shadow-xs"
          : "border-transparent hover:bg-muted/60",
      )}
    >
      <span className="flex w-full items-center gap-1.5 text-xs">
        {props.unseen ? <span className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
        {props.grouped ? (
          <DeskKindPill spec={spec} />
        ) : (
          <span className="min-w-0 truncate font-semibold">{displayLabel}</span>
        )}
        <span className="flex-1" />
        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {ageOf(card.createdAt, props.now)}
        </span>
      </span>
      <span className="flex w-full items-end gap-1.5">
        <span className="line-clamp-2 min-w-0 flex-1 text-foreground/90 text-sm leading-snug">
          {displayTitle}
        </span>
        {props.grouped ? (snoozeBadge ?? placeBadge) : null}
      </span>
      {props.grouped ? null : (
        <span className="flex w-full items-center gap-1.5 text-2xs text-muted-foreground">
          <DeskBadge {...spec} />
          <DeskEnvIcon label={card.environmentLabel} className="size-3.5" />
          <span className="flex-1" />
          {snoozeBadge}
          {placeBadge}
        </span>
      )}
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
}) {
  const placeByKey = props.showPlaces
    ? new Map(
        visibleDeskGroupItems(props.groups, props.scope, props.collapsedGroups).map(
          (card, index) => [card.key, index + 1] as const,
        ),
      )
    : null;

  return props.groups.map((group, index) => {
    const grouped = group.items.length > 1;
    const collapsed = isDeskGroupCollapsed(props.scope, group, props.collapsedGroups);
    const first = group.items[0]!;
    const hasUnseen = collapsed && group.items.some((card) => !props.seenKeys.has(card.key));
    const hasUrgent = collapsed && group.items.some((card) => card.kind === "urgent");
    const hasBlocker = collapsed && group.items.some((card) => card.kind === "blocker");
    const hasFailed = collapsed && group.items.some((card) => props.failedKeys.has(card.key));
    const showResultsDivider =
      props.scope === "waiting" &&
      index > 0 &&
      first.kind === "result" &&
      props.groups[index - 1]?.items[0]?.kind !== "result";
    const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon;

    return (
      <Fragment key={group.groupKey}>
        {showResultsDivider ? (
          <h3 className="mx-2 mt-3 border-border border-t pt-2 font-semibold text-muted-foreground text-xs">
            Результати
          </h3>
        ) : null}
        {grouped ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            data-stack-group={deskCollapsedGroupId(props.scope, group.groupKey)}
            onClick={() => props.onToggleGroup(group.groupKey)}
            className={cn(
              "mt-2 flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors pointer-coarse:min-h-11",
              collapsed ? "bg-muted/40 hover:bg-muted/80" : "hover:bg-muted/60",
            )}
          >
            <Chevron className="size-3.5 shrink-0 text-muted-foreground" />
            {hasUnseen ? (
              <span
                aria-label="Є непрочитані"
                className="size-1.5 shrink-0 rounded-full bg-primary"
              />
            ) : null}
            <span className="min-w-0 flex-1 truncate font-semibold text-foreground">
              {first.threadTitle || first.label}
            </span>
            {hasUrgent ? (
              <DeskKindPill spec={DESK_KIND.urgent} />
            ) : hasFailed ? (
              <DeskKindPill spec={NOT_SENT} />
            ) : hasBlocker ? (
              <DeskKindPill spec={DESK_KIND.blocker} />
            ) : null}
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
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
}) {
  const { card } = props;
  const rawAnswer = card.answerText ?? card.sentText;
  const answerPreview = rawAnswer ? stripAnswerFooter(rawAnswer) : null;
  const clock = formatClockTime(card.closedAt);
  const age = ageOf(card.closedAt, props.now);
  const answered = card.action === "answered";
  const reasonPill = (
    <span
      className={cn(
        "rounded px-1.5 py-0.5 font-medium text-2xs",
        answered ? "bg-success/15 text-success-foreground" : "bg-muted text-muted-foreground",
      )}
    >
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
        "flex w-full cursor-pointer flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors",
        props.shown
          ? "border-foreground/20 bg-card shadow-xs"
          : "border-transparent hover:bg-muted/60",
      )}
    >
      <span className="flex w-full items-center gap-1.5 text-xs">
        {props.grouped ? (
          reasonPill
        ) : (
          <>
            <span className="min-w-0 truncate font-semibold">{card.threadTitle || card.label}</span>
            {card.environmentLabel ? (
              <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-2xs text-muted-foreground">
                {card.environmentLabel}
              </span>
            ) : null}
          </>
        )}
        <span className="flex-1" />
        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {clock ? `${clock} · ${age}` : age}
        </span>
      </span>
      <span className="line-clamp-2 text-foreground/90 text-sm leading-snug">
        {card.summary ?? card.title}
      </span>
      {answerPreview ? (
        <span className="line-clamp-2 rounded bg-muted/60 px-1.5 py-1 text-muted-foreground text-xs leading-snug">
          {answerPreview}
        </span>
      ) : null}
      <span className="flex w-full items-center gap-1.5">
        {props.grouped ? null : reasonPill}
        <DeskKindPill spec={DESK_KIND[card.kind]} />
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
              "mt-2 flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors pointer-coarse:min-h-11",
              collapsed ? "bg-muted/40 hover:bg-muted/80" : "hover:bg-muted/60",
            )}
          >
            <Chevron className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-semibold text-foreground">
              {first.threadTitle || first.label}
            </span>
            {first.environmentLabel ? (
              <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-2xs text-muted-foreground">
                {first.environmentLabel}
              </span>
            ) : null}
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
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
      <p className="font-medium text-base text-foreground">
        {props.scope === "waiting"
          ? "Усі групи в черзі згорнуто"
          : "Усі групи в «Закриті» згорнуто"}
      </p>
      <p className="text-muted-foreground text-sm">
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

export interface DeskCardsSidebarProps {
  readonly waiting: readonly DeskCard[];
  readonly aside?: readonly DeskCard[] | undefined;
  readonly closed: readonly DeskClosedCard[];
  readonly answers?: readonly DeskWork[] | undefined;
  readonly working?: readonly DeskWork[] | undefined;
  readonly later?: readonly DeskWork[] | undefined;
  readonly activeTab: "waiting" | "closed";
  readonly onTabChange: (tab: "waiting" | "closed") => void;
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
  const shownIsAside = props.shownKey != null && aside.some((card) => card.key === props.shownKey);

  const waitingGroups = groupDeskItems(props.waiting, deskBucketGroupKey);
  const asideGroups = groupDeskItems(aside, deskBucketGroupKey);
  const closedGroups = groupDeskItems(props.closed, deskGroupKey);

  const content = (
    <>
      <div
        role="tablist"
        aria-label="Розділи карток"
        className="mb-1 grid shrink-0 grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={props.activeTab === "waiting"}
          onClick={() => props.onTabChange("waiting")}
          className={cn(
            "flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 font-medium text-xs transition-colors pointer-coarse:min-h-9",
            props.activeTab === "waiting"
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          Черга{" "}
          <span className="font-mono text-2xs text-muted-foreground tabular-nums">
            {props.waiting.length}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={props.activeTab === "closed"}
          onClick={() => props.onTabChange("closed")}
          className={cn(
            "flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 font-medium text-xs transition-colors pointer-coarse:min-h-9",
            props.activeTab === "closed"
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          Закриті{" "}
          <span className="font-mono text-2xs text-muted-foreground tabular-nums">
            {props.closed.length}
          </span>
        </button>
      </div>

      {props.activeTab === "closed" ? (
        props.closed.length > 0 ? (
          <ClosedGroups
            groups={closedGroups}
            collapsedGroups={props.collapsedGroups}
            onToggleGroup={(groupKey) => props.onToggleGroup("closed", groupKey)}
            onOpenClosedCard={props.onOpenClosedCard}
            shownKey={props.shownKey}
            now={now}
          />
        ) : (
          <p className="px-2.5 py-4 text-center text-muted-foreground text-xs">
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
            />
          ) : (
            <p className="px-2.5 py-4 text-center text-muted-foreground text-xs">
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
            />
          </DeskFold>
          <DeskFold title="Відповіді без картки" count={answers.length}>
            {answers.map((work) => (
              <DeskWorkRow key={work.key} work={work} now={now} onOpen={props.onOpenWork} />
            ))}
          </DeskFold>
          <DeskFold title="У роботі" count={working.length}>
            {working.map((work) => (
              <DeskWorkRow key={work.key} work={work} now={now} onOpen={props.onOpenWork} />
            ))}
          </DeskFold>
          <DeskFold title="Повернуться пізніше" count={later.length}>
            {later.map((work) => (
              <DeskWorkRow key={work.key} work={work} now={now} onOpen={props.onOpenWork} />
            ))}
          </DeskFold>
        </>
      )}
    </>
  );

  if (props.asList) {
    return <div className={cn("flex flex-col gap-1", props.className)}>{content}</div>;
  }

  return (
    <nav
      aria-label="Черга карток"
      className={cn(
        "hidden w-64 shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain border-border border-r p-2 [-ms-overflow-style:none] [scrollbar-width:none] md:flex [&::-webkit-scrollbar]:hidden",
        props.className,
      )}
    >
      {content}
    </nav>
  );
}
