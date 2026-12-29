/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card stack is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { selectNextCard } from "@t3tools/shared/cardPriority";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import type {
  ThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/shell";
import { useNavigate, useParams } from "@tanstack/react-router";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import {
  Fragment,
  type SyntheticEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useComposerDraftStore, useThreadHasUnsentDraft } from "../../composerDraftStore";
import {
  answerCard,
  isCardAnswered,
  resumeAnswers,
  reviseCardAnswer,
  sendToOptimus,
  waitingAnswersAtom,
  writeOptimusText,
} from "../../cosmos/cardAnswers";
import {
  buildClosedStackItems,
  CARD_SHOWN_EVENT,
  CARD_STACK_EVENT,
  cardKey,
  currentCardItem,
  selectClosedThreadCards,
  selectThreadCard,
  cardModeAtom,
  cardStackAtom,
  type CardStackRequest,
  closeCardStack,
  type ClosedStackItem,
  collapsedGroupId,
  collapsedStackGroupsAtom,
  composingAtom,
  expandCollapsedStackGroup,
  expandCollapsedStackScope,
  extractCardSignature,
  failedAnswersAtom,
  failedMessagesAtom,
  findOptimusThread,
  findRemotelyClosedCards,
  forgetReopenedCard,
  formatRevisedDecisionMessage,
  groupStackItems,
  isStackGroupCollapsed,
  listedCardStackAtom,
  confirmStackEdits,
  newerVersionOf,
  OPTIMUS_KEY,
  optimusTextAtom,
  openCardStack,
  pruneConfirmedLocalKeys,
  readStackMove,
  recentClosedRecordsAtom,
  recordClosedCard,
  reopenClosedCard,
  reopenedCardRecordsAtom,
  sameThread,
  sessionClosedPlainAtom,
  settlesThread,
  shouldHoldFrontCard,
  snoozesThread,
  seenStackKeysAtom,
  showStackKey,
  shownStackCardIdAtom,
  shownStackKeyAtom,
  type StackGroup,
  stackGroupKey,
  type StackGroupScope,
  type StackItem,
  threadGroupKey,
  toggleCardStack,
  toggleCollapsedStackGroup,
  toggleComposing,
  toggleStackItemAside,
  unconfirmedCardKeysAtom,
  unreportedCardsAtom,
  visibleGroupItems,
  withCurrentCard,
  withHeldCard,
  type WorkingThread,
} from "../../cosmos/cardStack";
import {
  ackedNoteIdsAtom,
  decisionDraftsAtom,
  decisionOverlayOpenAtom,
  dispatchedDecisionKeysAtom,
  formatWaitingAge,
  doneCardKeysAtom,
  isDraftReady,
  markCardDone,
  unmarkCardDone,
} from "../../cosmos/cosmosDecisions";
import {
  addCardImages,
  cardImagesAtom,
  dropCardImages,
  imageFilesOf,
  putCardImages,
  readCardImages,
} from "../../cosmos/cardImages";
import { timingText, withSchedule } from "../../cosmos/workWaits";
import { whenRead } from "../../cosmos/whenRead";
import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadActions } from "../../hooks/useThreadActions";
import { cn } from "../../lib/utils";
import { setWindowButtonsHiddenBy } from "../../lib/windowButtons";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerCommands } from "../../shortcuts/dispatcher";
import {
  useProjects,
  useQuietThreadVisibleTurnItemsValue,
  useThreadShell,
  useThreadStructureValue,
} from "../../state/entities";
import { useEnvironmentQueryData } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../../threadRoutes";
import { HtmlRenderFrame } from "../chat/HtmlRenderFrame";
import { useEnvironmentLookups } from "../CommandPaletteLookups";
import {
  HTML_RENDER_THREAD_MESSAGE_EVENT,
  type HtmlRenderThreadMessageDetail,
} from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { toastManager } from "../ui/toast";
import { changeCard, replayStackEdits, seeCard, syncCardState } from "../../cosmos/cardSync";
import { CardMetadata } from "./CardMetadata";
import { CardImageStrip } from "./CardImageStrip";
import { OptimusComposer } from "./OptimusComposer";
import { PlainStackItem } from "./PlainStackItem";

const KIND = {
  urgent: { label: "Терміново", className: "bg-destructive/15 text-destructive" },
  blocker: {
    label: "Блокер руху",
    className: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  },
  decision: { label: "Рішення", className: "bg-info/15 text-info" },
  alert: { label: "Увага", className: "bg-warning/15 text-warning" },
  result: { label: "Результат", className: "bg-success/15 text-success" },
  current: { label: "Цей тред", className: "bg-muted text-muted-foreground" },
} as const;

const NOT_SENT = { label: "Не надіслано", className: "bg-destructive/15 text-destructive" };

const CARD_KEYS = [
  [["↑", "↓"], "вибір"],
  [["Tab"], "наступне питання"],
  [["Space"], "позначити"],
  [["Enter"], "надіслати"],
  [["c"], "коментар"],
  [["n"], "нова справа"],
  [["1", "2"], "тогли"],
  [["⌥↑", "⌥↓"], "гортати"],
] as const;
const PLAIN_KEYS = [
  [["↑", "↓"], "вибір"],
  [["Space"], "позначити"],
  [["Enter"], "надіслати"],
  [["c"], "коментар"],
  [["⌥↑", "⌥↓"], "гортати"],
] as const;

const refOfThread = ({ environmentId, id }: StackItem["thread"]) =>
  scopeThreadRef(environmentId, id);
const refOf = (item: Pick<StackItem, "environmentId" | "threadId">) =>
  scopeThreadRef(item.environmentId, item.threadId);
const readClosedCards = (structure: ThreadStructure | null) => structure?.thread.closedCards;
const readVisibleRows = (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) => rows;
let openedAtStart = false;

function findCollapsedGroupIdFor<T>(
  groups: readonly StackGroup<T>[],
  scope: StackGroupScope,
  groupKey: string,
  collapsed: ReadonlySet<string>,
): string | null {
  const group = groups.find((candidate) => candidate.groupKey === groupKey);
  if (!group || !isStackGroupCollapsed(scope, group, collapsed)) return null;
  return collapsedGroupId(scope, groupKey);
}

function formatClockTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  return new Date(parsed).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function StackRow(props: {
  readonly item: StackItem;
  readonly shown: boolean;
  readonly unseen: boolean;
  readonly now: string | number;
  /** Mod+1 to Mod+9 show the card at this place. */
  readonly place?: number;
  /** The thread's name stands above its cards. */
  readonly grouped: boolean;
  readonly onDone: (item: StackItem) => void;
}) {
  const { item } = props;
  const kind = useAtomValue(failedAnswersAtom).has(item.key) ? NOT_SENT : KIND[item.kind];
  const place =
    props.place !== undefined && props.place <= 9 ? (
      <span className="shrink-0 font-mono text-2xs text-muted-foreground/70">⌘{props.place}</span>
    ) : null;
  return (
    <button
      type="button"
      aria-current={props.shown}
      ref={(row) => {
        if (props.shown) row?.scrollIntoView({ block: "nearest" });
      }}
      onClick={() => {
        appAtomRegistry.set(composingAtom, false);
        showStackKey(item.key, "open");
      }}
      onMouseDown={(event) => {
        // Stops Chromium autoscroll and avoids shifting selection before auxclick closes the card.
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        props.onDone(item);
      }}
      className={cn(
        "flex w-full flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors",
        props.shown
          ? "border-foreground/20 bg-card shadow-xs"
          : "border-transparent hover:bg-muted",
      )}
    >
      <span className="flex w-full items-center gap-1.5 text-xs">
        {props.unseen ? <span className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
        {props.grouped ? (
          <span className={cn("rounded px-1.5 py-0.5 text-2xs font-medium", kind.className)}>
            {kind.label}
          </span>
        ) : (
          <span className="min-w-0 truncate font-semibold">{item.label}</span>
        )}
        <span className="flex-1" />
        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {formatWaitingAge(item.createdAt, props.now)}
        </span>
      </span>
      <span className="flex w-full items-end gap-1.5">
        <span className="line-clamp-2 min-w-0 flex-1 text-sm leading-snug text-foreground/90">
          {item.summary}
        </span>
        {props.grouped ? place : null}
      </span>
      {props.grouped ? null : (
        <span className="flex w-full items-center justify-between">
          <span className={cn("rounded px-1.5 py-0.5 text-2xs font-medium", kind.className)}>
            {kind.label}
          </span>
          {place}
        </span>
      )}
    </button>
  );
}

/** The cards of the list. A thread with several shows a collapsible header above them. */
function StackRows(props: {
  readonly groups: readonly StackGroup<StackItem>[];
  readonly scope: "waiting" | "aside";
  readonly collapsedGroups: ReadonlySet<string>;
  readonly onToggleGroup: (groupKey: string) => void;
  readonly onDone: (item: StackItem) => void;
  readonly shownKey: string | undefined;
  readonly isUnseen: (item: StackItem) => boolean;
  readonly now: string | number;
  readonly places: boolean;
}) {
  const failedAnswers = useAtomValue(failedAnswersAtom);
  const placeByKey = props.places
    ? new Map(
        visibleGroupItems(props.groups, props.scope, props.collapsedGroups).map(
          (item, index) => [item.key, index + 1] as const,
        ),
      )
    : null;
  return props.groups.map((group, index) => {
    const grouped = group.items.length > 1;
    const collapsed = isStackGroupCollapsed(props.scope, group, props.collapsedGroups);
    const firstItem = group.items[0]!;
    const hasUnseen = collapsed && group.items.some((item) => props.isUnseen(item));
    const priority =
      collapsed && (firstItem.kind === "urgent" || firstItem.kind === "blocker")
        ? KIND[firstItem.kind]
        : null;
    const hasFailed = collapsed && group.items.some((item) => failedAnswers.has(item.key));
    const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon;
    return (
      <Fragment key={group.groupKey}>
        {index > 0 &&
        firstItem.kind === "result" &&
        props.groups[index - 1]?.items[0]?.kind !== "result" ? (
          <h3 className="mx-2 mt-3 border-t border-border pt-2 text-xs font-semibold text-muted-foreground">
            Результати
          </h3>
        ) : null}
        {grouped ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            data-stack-group={collapsedGroupId(props.scope, group.groupKey)}
            onClick={() => props.onToggleGroup(group.groupKey)}
            className={cn(
              "mt-2 flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors",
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
              {firstItem.label}
            </span>
            {priority || hasFailed ? (
              <span
                className={cn(
                  "shrink-0 rounded px-1.5 py-0.5 text-2xs font-medium",
                  (priority ?? NOT_SENT).className,
                )}
              >
                {(priority ?? NOT_SENT).label}
              </span>
            ) : null}
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {group.items.length}
            </span>
          </button>
        ) : null}
        {collapsed
          ? null
          : group.items.map((item) => {
              const place = placeByKey?.get(item.key);
              return (
                <StackRow
                  key={item.key}
                  item={item}
                  shown={item.key === props.shownKey}
                  unseen={props.isUnseen(item)}
                  now={props.now}
                  grouped={grouped}
                  onDone={props.onDone}
                  {...(place === undefined ? {} : { place })}
                />
              );
            })}
      </Fragment>
    );
  });
}

/** When a thread comes back or T3 looks at it. A schedule that wakes it sooner goes first. */
function WorkTime({
  thread,
  now,
}: {
  readonly thread: WorkingThread;
  readonly now: string | number;
}) {
  const data = useEnvironmentQueryData(
    thread.running
      ? null
      : serverEnvironment.scheduledTasksLive({ environmentId: thread.environmentId, input: {} }),
  );
  const nowMs = typeof now === "number" ? now : Date.parse(`${now}Z`);
  const timing = withSchedule(thread, data?.tasks ?? []);
  return (
    <span
      className={cn("shrink-0 text-2xs tabular-nums", timing.type === "stalled" && "text-warning")}
    >
      {timingText(timing, nowMs)}
    </span>
  );
}

/** Threads that need nothing from the reader: the agent runs (a solid dot) or waits (a ring). */
function WorkRows(props: {
  readonly title: string;
  readonly threads: readonly WorkingThread[];
  readonly now: string | number;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onOpen: (thread: WorkingThread) => void;
}) {
  const { open } = props;
  if (props.threads.length === 0) return null;
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={props.onToggle}
        className="mt-2 flex items-center gap-1 rounded-md px-2 py-1.5 text-muted-foreground text-xs hover:text-foreground"
      >
        <Chevron className="size-3.5" />
        {props.title} {props.threads.length}
      </button>
      {open
        ? props.threads.map((thread) => (
            <button
              key={thread.key}
              type="button"
              onClick={() => props.onOpen(thread)}
              className="flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-left text-muted-foreground text-xs hover:bg-muted"
            >
              <span className="flex w-full items-center gap-1.5">
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    thread.running ? "bg-info" : "border border-muted-foreground",
                  )}
                />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate font-semibold",
                    thread.running && "text-foreground",
                  )}
                >
                  {thread.label}
                </span>
                <WorkTime thread={thread} now={props.now} />
              </span>
              {thread.text === null ? null : (
                <span className="line-clamp-2 pl-3">{thread.text}</span>
              )}
            </button>
          ))
        : null}
    </>
  );
}

/** A row in Highlight's «Закриті» tab: thread, environment, time, status, and recorded answer. */
function ClosedStackRow(props: {
  readonly entry: ClosedStackItem;
  readonly shown: boolean;
  readonly now: string | number;
  readonly environmentLabel: string | null;
  readonly grouped: boolean;
}) {
  const { entry } = props;
  const { item } = entry;
  const answerPreview = entry.answerText
    ? extractCardSignature(entry.answerText).body || entry.answerText.trim()
    : null;
  const clock = formatClockTime(entry.closedAt);
  const age = formatWaitingAge(entry.closedAt, props.now);
  return (
    <button
      type="button"
      aria-current={props.shown}
      ref={(row) => {
        if (props.shown) row?.scrollIntoView({ block: "nearest" });
      }}
      onClick={() => {
        appAtomRegistry.set(composingAtom, false);
        showStackKey(item.key, "open");
      }}
      className={cn(
        "flex w-full flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors",
        props.shown
          ? "border-foreground/20 bg-card shadow-xs"
          : "border-transparent hover:bg-muted",
      )}
    >
      <span className="flex w-full items-center gap-1.5 text-xs">
        {props.grouped ? (
          <span
            className={cn(
              "rounded px-1.5 py-0.5 text-2xs font-medium",
              entry.reason === "answered"
                ? "bg-success/15 text-success"
                : "bg-muted text-muted-foreground",
            )}
          >
            {entry.reason === "answered" ? "Вирішено" : "Закрито"}
          </span>
        ) : (
          <>
            <span className="min-w-0 truncate font-semibold">{item.label}</span>
            {props.environmentLabel ? (
              <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-2xs text-muted-foreground">
                {props.environmentLabel}
              </span>
            ) : null}
          </>
        )}
        <span className="flex-1" />
        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {clock ? `${clock} · ${age}` : age}
        </span>
      </span>
      <span className="line-clamp-2 text-sm leading-snug text-foreground/90">{item.summary}</span>
      {answerPreview ? (
        <span className="line-clamp-2 rounded bg-muted/60 px-1.5 py-1 text-xs leading-snug text-muted-foreground">
          {answerPreview}
        </span>
      ) : null}
      <span className="flex w-full items-center gap-1.5">
        {props.grouped ? null : (
          <span
            className={cn(
              "rounded px-1.5 py-0.5 text-2xs font-medium",
              entry.reason === "answered"
                ? "bg-success/15 text-success"
                : "bg-muted text-muted-foreground",
            )}
          >
            {entry.reason === "answered" ? "Вирішено" : "Закрито"}
          </span>
        )}
        <span
          className={cn("rounded px-1.5 py-0.5 text-2xs font-medium", KIND[item.kind].className)}
        >
          {KIND[item.kind].label}
        </span>
      </span>
    </button>
  );
}

/** Closed cards grouped by thread with collapsible headers when a thread has several. */
function ClosedStackRows(props: {
  readonly groups: readonly StackGroup<ClosedStackItem>[];
  readonly collapsedGroups: ReadonlySet<string>;
  readonly onToggleGroup: (groupKey: string) => void;
  readonly shownKey: string | undefined;
  readonly now: string | number;
  readonly envLabelFor: (environmentId: StackItem["environmentId"]) => string | null;
}) {
  return props.groups.map((group) => {
    const grouped = group.items.length > 1;
    const collapsed = isStackGroupCollapsed("closed", group, props.collapsedGroups);
    const first = group.items[0]!;
    const envLabel = props.envLabelFor(first.item.environmentId);
    const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon;
    return (
      <Fragment key={group.groupKey}>
        {grouped ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            data-stack-group={collapsedGroupId("closed", group.groupKey)}
            onClick={() => props.onToggleGroup(group.groupKey)}
            className={cn(
              "mt-2 flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors",
              collapsed ? "bg-muted/40 hover:bg-muted/80" : "hover:bg-muted/60",
            )}
          >
            <Chevron className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-semibold text-foreground">
              {first.item.label}
            </span>
            {envLabel ? (
              <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-2xs text-muted-foreground">
                {envLabel}
              </span>
            ) : null}
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {group.items.length}
            </span>
          </button>
        ) : null}
        {collapsed
          ? null
          : group.items.map((entry) => (
              <ClosedStackRow
                key={entry.item.key}
                entry={entry}
                shown={entry.item.key === props.shownKey}
                now={props.now}
                environmentLabel={envLabel}
                grouped={grouped}
              />
            ))}
      </Fragment>
    );
  });
}

function CollapsedQueueHint(props: {
  readonly scope: "waiting" | "closed";
  readonly cardCount: number;
  readonly groupCount: number;
  readonly onExpandAll: () => void;
}) {
  return (
    <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="text-base font-medium text-foreground">
        {props.scope === "waiting"
          ? "Усі групи в черзі згорнуто"
          : "Усі групи в «Закриті» згорнуто"}
      </p>
      <p className="text-sm text-muted-foreground">
        Згорнуто карток: <span className="tabular-nums">{props.cardCount}</span> (груп:{" "}
        <span className="tabular-nums">{props.groupCount}</span>). Розгорни потрібну групу зліва або
        відкрий усі одразу.
      </p>
      <Button variant="outline" size="sm" onClick={props.onExpandAll}>
        Розгорнути всі
      </Button>
    </div>
  );
}

/** A step slides from its side; after an answer the next card fades smoothly into view. */
function playArrival(card: HTMLElement) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const move = readStackMove();
  if (move === "open") return;
  const from =
    move === "advance" ? "translateY(6px)" : `translateX(${move === "next" ? 20 : -20}px)`;
  card.animate(
    [
      { opacity: 0, transform: from },
      { opacity: 1, transform: "none" },
    ],
    { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" },
  );
}

/**
 * Fork: Highlight mode, every thread's unanswered card in one stack (Mod+G). The shown card is the agent's own page
 * and answers into its own thread; the thread behind the stack stays where the reader left it.
 */
export function CardStackOverlay() {
  const open = useAtomValue(decisionOverlayOpenAtom);
  const mode = useAtomValue(cardModeAtom);
  const listed = useAtomValue(cardStackAtom);
  const serverStack = useAtomValue(listedCardStackAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retire local edits only when the shell reflects them
  useEffect(() => confirmStackEdits(serverStack), [serverStack]);
  const hubKeysRef = useRef(new Set<string>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- T3 can deliver the page before Cosmohub assigns its ID
  useEffect(() => {
    const cards = [...serverStack.waiting, ...serverStack.aside].filter((item) => item.hubCardId);
    replayStackEdits(cards.filter((item) => !hubKeysRef.current.has(item.key)));
    hubKeysRef.current = new Set(cards.map((item) => item.key));
    const retry = () => replayStackEdits(cards);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [serverStack]);
  const asideKeys = useAtomValue(ackedNoteIdsAtom);
  const answeredKeys = useAtomValue(dispatchedDecisionKeysAtom);
  const doneKeys = useAtomValue(doneCardKeysAtom);
  const shownKey = useAtomValue(shownStackKeyAtom);
  const composing = useAtomValue(composingAtom);
  const seen = useAtomValue(seenStackKeysAtom);
  const collapsedGroups = useAtomValue(collapsedStackGroupsAtom);
  const storedClosedRecords = useAtomValue(recentClosedRecordsAtom);
  const reopenedRecords = useAtomValue(reopenedCardRecordsAtom);
  const sessionClosedPlain = useAtomValue(sessionClosedPlainAtom);
  const now = useNowMinute();
  const navigate = useNavigate();
  const { settleThread, snoozeThread, unsettleThread, unsnoozeThread } = useThreadActions();
  const { environmentLabelById } = useEnvironmentLookups();
  const failedAnswers = useAtomValue(failedAnswersAtom);
  const waitingAnswers = useAtomValue(waitingAnswersAtom);
  const unconfirmedKeys = useAtomValue(unconfirmedCardKeysAtom);
  const decisionDrafts = useAtomValue(decisionDraftsAtom);
  const cardImages = useAtomValue(cardImagesAtom);
  const [pickedCardKeys, setPickedCardKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [stackTab, setStackTab] = useState<"waiting" | "closed">("waiting");
  const [asideOpen, setAsideOpen] = useState(false);
  const [answersOpen, setAnswersOpen] = useState(false);
  const [workingOpen, setWorkingOpen] = useState(false);
  const [laterOpen, setLaterOpen] = useState(false);
  const [revisionCounts, setRevisionCounts] = useState<Readonly<Record<string, number>>>({});
  const optimusText = useAtomValue(optimusTextAtom);
  const failedMessages = useAtomValue(failedMessagesAtom);
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const projects = useProjects();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const previousStackItemsRef = useRef<Map<string, StackItem> | null>(null);

  const routeRef = resolveThreadRouteRef(useParams({ strict: false }));
  const routeKey = routeRef ? scopedThreadKey(routeRef) : null;
  const routeItem =
    listed.waiting.find((item) => scopedThreadKey(refOf(item)) === routeKey) ?? null;
  const routeHasDraft = useThreadHasUnsentDraft(routeRef);
  const routeThread = useThreadShell(routeRef);
  const closedCards = useThreadStructureValue(routeRef, readClosedCards);
  const routeRows = useQuietThreadVisibleTurnItemsValue(routeRef, readVisibleRows);
  const routeCard = selectThreadCard(routeRows);
  const routeClosedRecords = routeThread
    ? selectClosedThreadCards(routeRows, routeThread, closedCards)
    : [];

  // The server lists only a waiting card; the open thread's rows tell more, and sooner.
  const current = routeThread && routeCard ? currentCardItem(routeThread, routeCard) : null;
  const currentAnswered =
    current !== null &&
    (routeCard?.answered === true ||
      answeredKeys.has(current.key) ||
      doneKeys.has(current.key) ||
      closedCards?.includes(current.cardId!) === true ||
      current.thread.settledOverride === "settled");
  const inStack = withCurrentCard(listed, current, currentAnswered, asideKeys);
  const inStackItems = [...inStack.waiting, ...inStack.aside];
  const isInStack = (key: string) => inStackItems.some((item) => item.key === key);

  const hasLocalInput = (item: StackItem) =>
    pickedCardKeys.has(item.key) ||
    (cardImages.get(item.cardId ?? item.key)?.length ?? 0) > 0 ||
    (item.cardId === null && isDraftReady(decisionDrafts.get(item.key)));

  // Keep the front card only while the reader has unsent local picks, text, or images in it.
  // A card closed on another device with no local draft drops out of the queue immediately.
  const [front, setFront] = useState<StackItem | null>(null);
  const stays = shouldHoldFrontCard({
    front,
    shownKey,
    answeredKeys,
    doneKeys,
    hasLocalInput: front !== null && hasLocalInput(front),
  });
  const nextFront = !open
    ? null
    : (inStackItems.find((item) => item.key === shownKey) ?? (stays ? front : null));
  if (
    nextFront !== null &&
    (front?.key !== nextFront.key || stackGroupKey(front) !== stackGroupKey(nextFront))
  )
    setFront(nextFront);
  if (!open && front !== null) setFront(null);
  const heldKey = nextFront !== null && !isInStack(nextFront.key) ? nextFront.key : null;
  // Answers to such cards. One that did not arrive has only this to come back to.
  const [heldAnswered, setHeldAnswered] = useState<readonly StackItem[]>([]);
  const { waiting, aside } = [
    ...(nextFront === null ? [] : [nextFront]),
    ...heldAnswered.filter((item) => failedAnswers.has(item.key)),
  ].reduce(
    (stack, item) =>
      withHeldCard(stack, {
        ...item,
        thread:
          threads.find((thread) => sameThread(refOf(item), refOfThread(thread))) ?? item.thread,
      }),
    inStack,
  );

  const activeKeys = new Set([...waiting, ...aside].map((item) => item.key));
  const closedItems = buildClosedStackItems(
    [...storedClosedRecords, ...routeClosedRecords],
    sessionClosedPlain,
    threads,
    activeKeys,
  );
  const waitingGroups = groupStackItems(waiting, stackGroupKey);
  const visibleWaiting = visibleGroupItems(waitingGroups, "waiting", collapsedGroups);
  const asideGroups = groupStackItems(aside, stackGroupKey);
  const closedGroups = groupStackItems(closedItems, (entry) => threadGroupKey(entry.item));
  const visibleClosed = visibleGroupItems(closedGroups, "closed", collapsedGroups);
  const visibleWaitingKeys = new Set(visibleWaiting.map((item) => item.key));
  const closedByKey = new Map(closedItems.map((entry) => [entry.item.key, entry] as const));
  const foundActive = [...waiting, ...aside].find((item) => item.key === shownKey) ?? null;
  const foundClosed =
    foundActive === null &&
    shownKey !== null &&
    (stackTab === "closed" || failedAnswers.get(shownKey)?.revision === true)
      ? (closedByKey.get(shownKey)?.item ?? null)
      : null;
  const found = foundActive ?? foundClosed;
  const foundIsClosed = foundClosed !== null;
  const shown = composing
    ? null
    : stackTab === "closed" && closedItems.length > 0 && !foundIsClosed && found === null
      ? (visibleClosed[0]?.item ?? null)
      : (found ??
        (shownKey === null
          ? ((routeItem && visibleWaitingKeys.has(routeItem.key) ? routeItem : null) ??
            [...visibleWaiting, ...aside].find((item) => item.key === current?.key))
          : null) ??
        selectNextCard(visibleWaiting, front?.key === shownKey ? front : null) ??
        null);
  const newer =
    shown !== null && shown.key === heldKey ? newerVersionOf(shown, inStack.waiting) : null;
  const visibleShownIndex = visibleWaiting.findIndex((item) => item.key === shown?.key);
  const visibleClosedIndex = visibleClosed.findIndex((entry) => entry.item.key === shown?.key);
  const shownIsAside = shown !== null && aside.some((item) => item.key === shown.key);
  const shownClosed = shown !== null ? (closedByKey.get(shown.key) ?? null) : null;
  const shownIsClosed = shownClosed !== null;
  const canChangeTier = useAtomValue(
    serverEnvironment.setCardTierOverride.permissionAtom(shown?.environmentId ?? null),
  );
  const showEnvBadge = environmentLabelById.size > 1;
  const envLabelFor = (environmentId: StackItem["environmentId"]) =>
    showEnvBadge ? (environmentLabelById.get(environmentId) ?? null) : null;
  const collapsedActiveGroupId =
    open && !composing && found !== null
      ? shownIsClosed
        ? findCollapsedGroupIdFor(closedGroups, "closed", threadGroupKey(found), collapsedGroups)
        : !shownIsAside
          ? findCollapsedGroupIdFor(waitingGroups, "waiting", stackGroupKey(found), collapsedGroups)
          : null
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks whether an OUI page in Optimus Desk has unsent local picks or text
  useEffect(() => {
    const onOuiNav = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          readonly frame?: HTMLIFrameElement;
          readonly method?: string;
          readonly params?: { readonly picked?: unknown };
          readonly threadRef?: ScopedThreadRef;
        }>
      ).detail;
      if (detail?.method !== "oui/nav-picked" || !detail.frame || !detail.threadRef) return;
      const cardId =
        detail.frame.closest<HTMLElement>("[data-html-render-id]")?.dataset.htmlRenderId;
      if (!cardId) return;
      const key = cardKey(detail.threadRef.environmentId, detail.threadRef.threadId, cardId);
      const picked = detail.params?.picked === true;
      setPickedCardKeys((current) => {
        if (current.has(key) === picked) return current;
        const next = new Set(current);
        if (picked) next.add(key);
        else next.delete(key);
        return next;
      });
    };
    window.addEventListener("t3-fork:oui-nav", onOuiNav);
    return () => window.removeEventListener("t3-fork:oui-nav", onOuiNav);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs cards closed or answered on another device into Закриті and prunes server-confirmed local overrides
  useEffect(() => {
    const currentItems = [...inStack.waiting, ...inStack.aside];
    const previousItems = (previousStackItemsRef.current ??= new Map());
    const recordedKeys = new Set(storedClosedRecords.map((record) => record.key));
    const remotelyClosed = findRemotelyClosedCards({
      previousItems,
      currentItems,
      threads,
      answeredKeys,
      doneKeys,
      recordedKeys,
      nowIso: new Date().toISOString(),
    });
    for (const entry of remotelyClosed) {
      recordClosedCard(entry.item, { reason: entry.reason, closedAt: entry.closedAt });
    }
    pruneConfirmedLocalKeys(threads, unconfirmedKeys);
    const presentGroups = new Set(
      threads.map((thread) =>
        threadGroupKey({ environmentId: thread.environmentId, threadId: thread.id }),
      ),
    );
    for (const [key, item] of previousItems) {
      if (presentGroups.has(threadGroupKey(item))) previousItems.delete(key);
    }
    for (const item of currentItems) previousItems.set(item.key, item);
  }, [
    answeredKeys,
    doneKeys,
    inStack,
    previousStackItemsRef,
    storedClosedRecords,
    threads,
    unconfirmedKeys,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the global keybinding dispatcher
  useEffect(
    () =>
      registerCommands({
        "decisions.toggle": (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) toggleCardStack();
        },
      }),
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the native window buttons, which live outside the page
  useEffect(() => {
    if (!open) return;
    setWindowButtonsHiddenBy("highlight", true);
    return () => setWindowButtonsHiddenBy("highlight", false);
  }, [open]);

  // The desktop app starts in Highlight mode, once it knows its threads.
  const ready = threads.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the root overlay once per start of the app
  useEffect(() => {
    if (!isElectron || !ready || openedAtStart) return;
    openedAtStart = true;
    // A chat or a draft, not a page that the reader opened on purpose, like the settings.
    if (routeRef !== null || /^\/(?:draft\/|$)/.test(window.location.pathname)) openCardStack();
  }, [ready, routeRef]);

  // Card mode: a visit to a thread with a waiting card, or its arrival there, opens the stack on it.
  const visitKey = routeItem && !routeHasDraft ? routeItem.key : null;
  const onVisit = useEffectEvent((key: string | null) => {
    if (mode && !open && key !== null) openCardStack(key);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the root overlay when the route or its thread's card changes
  useEffect(() => onVisit(visitKey), [visitKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the shown card when it left the stack
  useLayoutEffect(() => {
    if (!open) return;
    if (shown === null) {
      if (!composing && shownKey !== null) showStackKey(null, "advance");
      return;
    }
    if (shown.key !== shownKey) showStackKey(shown.key, shownKey === null ? "open" : "advance");
  }, [open, composing, shown, shownKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expands the group when an explicit jump targets a card inside a collapsed group
  useLayoutEffect(() => {
    if (collapsedActiveGroupId !== null) expandCollapsedStackGroup(collapsedActiveGroupId);
  }, [collapsedActiveGroupId]);

  const unseenInFront =
    open && shown !== null && shown.seenAt === undefined && !seen.has(shown.key) ? shown.key : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the window's focus while a new card is in front
  useEffect(() => {
    if (unseenInFront === null) return;
    return whenRead(
      () => true,
      () => seeCard(unseenInFront),
    );
  }, [unseenInFront]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops local reopened placeholders once the server lists the card again
  useEffect(() => {
    if (reopenedRecords.length === 0) return;
    for (const record of reopenedRecords) {
      const thread = threads.find(
        (candidate) =>
          candidate.id === record.threadId && candidate.environmentId === record.environmentId,
      );
      if (thread?.source?.waitingCards?.some((card) => card.id === record.cardId)) {
        forgetReopenedCard(record.key);
      }
    }
  }, [reopenedRecords, threads]);

  const unreported = useAtomValue(unreportedCardsAtom);
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const reportedRef = useRef(new Set<string>());
  const threadOpQueueRef = useRef(new Map<string, Promise<void>>());
  const threadConfirmedRef = useRef(new Map<string, Map<string, "open" | "closed">>());
  const cardOpEpochRef = useRef(new Map<string, number>());
  const recentlySettledThreadsRef = useRef(new Set<string>());
  const nextCardOpEpoch = (key: string) => {
    const epoch = (cardOpEpochRef.current.get(key) ?? 0) + 1;
    cardOpEpochRef.current.set(key, epoch);
    return epoch;
  };
  const isCurrentCardOp = (key: string, epoch: number) => cardOpEpochRef.current.get(key) === epoch;
  const seedConfirmedState = (groupKey: string, cardKey: string, initial: "open" | "closed") => {
    let confirmed = threadConfirmedRef.current.get(groupKey);
    if (confirmed === undefined) {
      confirmed = new Map();
      threadConfirmedRef.current.set(groupKey, confirmed);
    }
    if (!confirmed.has(cardKey)) confirmed.set(cardKey, initial);
    return confirmed;
  };
  const enqueueThreadOp = (
    groupKey: string,
    task: (ctx: {
      readonly isTail: () => boolean;
      readonly confirmed: Map<string, "open" | "closed">;
    }) => Promise<void>,
  ) => {
    const queue = threadOpQueueRef.current;
    const confirmed =
      threadConfirmedRef.current.get(groupKey) ?? new Map<string, "open" | "closed">();
    threadConfirmedRef.current.set(groupKey, confirmed);
    const prev = queue.get(groupKey) ?? Promise.resolve();
    const next: Promise<void> = prev
      .then(
        () => task({ isTail: () => queue.get(groupKey) === next, confirmed }),
        () => task({ isTail: () => queue.get(groupKey) === next, confirmed }),
      )
      .finally(() => {
        if (queue.get(groupKey) === next) {
          queue.delete(groupKey);
          threadConfirmedRef.current.delete(groupKey);
        }
      });
    queue.set(groupKey, next);
    return next;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells each server which of its cards the reader is through with
  useEffect(() => {
    const reported = reportedRef.current;
    for (const { environmentId, threadId, visitedAt, cardIds } of unreported) {
      const closeCards = cardIds.filter((id) => !reported.has(id)).slice(0, 100);
      if (closeCards.length === 0) continue;
      for (const id of closeCards) reported.add(id);
      void visitThread({ environmentId, input: { threadId, visitedAt, closeCards } }).then(
        (result) => {
          // The next change of the list tries again.
          if (result._tag === "Failure") for (const id of closeCards) reported.delete(id);
        },
      );
    }
  }, [unreported, visitThread]);

  const shownCardId = open ? (shown?.cardId ?? null) : null;
  const frontKey = open ? (shown?.key ?? null) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the card's timeline row to give up its frame, and OuiNavControl which page is live
  useLayoutEffect(() => {
    appAtomRegistry.set(shownStackCardIdAtom, shownCardId);
    if (frontKey !== null && cardRef.current) playArrival(cardRef.current);
    if (shownCardId !== null) inputRef.current?.focus({ preventScroll: true });
    window.dispatchEvent(new CustomEvent(CARD_SHOWN_EVENT));
  }, [shownCardId, frontKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives focus back to where the reader was
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement?.closest("[data-card-stack]")
      ? null
      : document.activeElement;
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
      else
        document
          .querySelector<HTMLElement>('[data-chat-composer-overlay] [contenteditable="true"]')
          ?.focus({ preventScroll: true });
    };
  }, [open]);

  const clearPickedKey = (key: string) => {
    setPickedCardKeys((current) => {
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  };

  const answer = (item: StackItem, text: string) => {
    if (isCardAnswered(item.key)) return;
    clearPickedKey(item.key);
    forgetReopenedCard(item.key);
    const { modelSelection, runtimeMode, interactionMode } = item.thread;
    const turn = { modelSelection, runtimeMode, interactionMode };
    if (item.key === heldKey && newer?.asksTheSame) {
      const images = readCardImages(item.cardId ?? item.key);
      dropCardImages(item.cardId ?? item.key, images);
      putCardImages(newer.item.cardId ?? newer.item.key, images);
      recordClosedCard(newer.item, { reason: "answered", answerText: text });
      answerCard(newer.item, text, turn);
      comeUpAfter(item, newer.item);
      return;
    }
    if (item.key === heldKey) setHeldAnswered([...heldAnswered, item]);
    recordClosedCard(item, { reason: "answered", answerText: text });
    answerCard(item, text, turn, undefined, newer === null ? undefined : item.summary);
    comeUpAfter(item);
  };

  const reviseClosed = (entry: ClosedStackItem, text: string) => {
    const { item } = entry;
    const { modelSelection, runtimeMode, interactionMode } = item.thread;
    const turn = { modelSelection, runtimeMode, interactionMode };
    const revisedText = formatRevisedDecisionMessage({
      cardTitle: item.summary,
      cardName: item.name,
      previousReason: entry.reason,
      previousAnswer: entry.answerText,
      previousSignature: entry.signature,
      newAnswerText: text,
    });
    const { signature, name, body } = extractCardSignature(text);
    const resolvedName = name ?? item.name;
    recordClosedCard(item, {
      reason: "answered",
      answerText: body || text.trim(),
      signature: signature ?? entry.signature,
      serverVerified: resolvedName !== undefined && item.serverVerifiedName === resolvedName,
    });
    const supersededBy = newerVersionOf(item, [...waiting, ...aside]);
    reviseCardAnswer(
      item,
      revisedText,
      turn,
      undefined,
      supersededBy === null ? undefined : item.summary,
    );
    setRevisionCounts((current) => ({ ...current, [item.key]: (current[item.key] ?? 0) + 1 }));
    toastManager.add({
      type: "success",
      title: `Нове рішення надіслано у «${item.label}»`,
    });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends what the app had on the way when it closed
  useEffect(resumeAnswers, []);
  const comeUpAfter = (item: StackItem, alsoAnswered?: StackItem) => {
    const rest = visibleWaiting.filter((other) => other.key !== alsoAnswered?.key);
    const next = selectNextCard(rest, item);
    if (next) {
      showStackKey(next.key, "advance");
      return;
    }
    showStackKey(null, "advance");
  };

  const handleToggleGroup = (scope: StackGroupScope, groupKey: string) => {
    const groupId = collapsedGroupId(scope, groupKey);
    const nextCollapsed = toggleCollapsedStackGroup(groupId);
    const nowCollapsed = nextCollapsed.has(groupId);
    if (scope === "waiting") {
      if (
        nowCollapsed &&
        shown !== null &&
        !shownIsAside &&
        !shownIsClosed &&
        stackGroupKey(shown) === groupKey
      ) {
        const nextVisible = visibleGroupItems(waitingGroups, "waiting", nextCollapsed);
        const next = selectNextCard(nextVisible, shown);
        showStackKey(next?.key ?? null, "advance");
      } else if (!nowCollapsed && shown === null && !composing && stackTab === "waiting") {
        const first = waitingGroups.find((group) => group.groupKey === groupKey)?.items[0];
        if (first) showStackKey(first.key, "open");
      }
      return;
    }
    if (scope === "closed") {
      if (nowCollapsed && shownClosed !== null && threadGroupKey(shownClosed.item) === groupKey) {
        const nextVisible = visibleGroupItems(closedGroups, "closed", nextCollapsed);
        showStackKey(nextVisible[0]?.item.key ?? null, "advance");
      } else if (!nowCollapsed && shown === null && !composing && stackTab === "closed") {
        const first = closedGroups.find((group) => group.groupKey === groupKey)?.items[0];
        if (first) showStackKey(first.item.key, "open");
      }
    }
  };

  const handleExpandAll = (scope: "waiting" | "closed") => {
    expandCollapsedStackScope(scope);
    if (scope === "waiting") {
      if (waiting[0]) showStackKey(waiting[0].key, "open");
    } else if (closedItems[0]) {
      showStackKey(closedItems[0].item.key, "open");
    }
  };

  const optimus = findOptimusThread(threads, projects);
  const onOptimusSend = () => {
    if (optimus === null) return;
    const { environmentId, id, modelSelection, runtimeMode, interactionMode } = optimus;
    sendToOptimus(
      { environmentId, threadId: id },
      { modelSelection, runtimeMode, interactionMode },
    );
    if (waiting.length === 0) return;
    showStackKey(shownKey, "advance");
    appAtomRegistry.set(composingAtom, false);
  };
  const goToThread = (threadRef: ReturnType<typeof refOf>) => {
    closeCardStack();
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  };
  const openThread = (item: StackItem, text?: string) => {
    const threadRef = refOf(item);
    if (text) {
      const drafts = useComposerDraftStore.getState();
      const prompt = drafts.getComposerDraft(threadRef)?.prompt ?? "";
      drafts.setPrompt(threadRef, prompt ? `${prompt}\n${text}` : text);
    }
    goToThread(threadRef);
  };
  const step = (by: -1 | 1) => {
    if (shownIsClosed && visibleClosed.length > 0) {
      const from = visibleClosedIndex === -1 ? (by === 1 ? -1 : 0) : visibleClosedIndex;
      const next = visibleClosed[(from + by + visibleClosed.length) % visibleClosed.length]!;
      showStackKey(next.item.key, by === 1 ? "next" : "previous");
      return;
    }
    if (visibleWaiting.length === 0) return;
    const from = visibleShownIndex === -1 ? (by === 1 ? -1 : 0) : visibleShownIndex;
    const next = visibleWaiting[(from + by + visibleWaiting.length) % visibleWaiting.length]!;
    showStackKey(next.key, by === 1 ? "next" : "previous");
  };
  const jump = (index: number) => {
    const item = visibleWaiting[index];
    if (!item) return;
    if (stackTab !== "waiting") setStackTab("waiting");
    if (composing) appAtomRegistry.set(composingAtom, false);
    if (item.key !== shown?.key)
      showStackKey(item.key, index > visibleShownIndex ? "next" : "previous");
  };
  const putAside = (item: StackItem) => {
    if (item.key === heldKey) {
      comeUpAfter(item);
      return;
    }
    const next = shownIsAside ? item : selectNextCard(visibleWaiting, item);
    if (next) showStackKey(next.key, shownIsAside ? "open" : "advance");
    else if (!shownIsAside) showStackKey(null, "advance");
    if (item.hubCardId || item.tier) {
      changeCard(item, { status: shownIsAside ? "open" : "aside" });
      return;
    }
    toggleStackItemAside(item, shownIsAside);
    const change = shownIsAside
      ? item.thread.source?.snoozedUntil != null && unsnoozeThread(refOf(item))
      : snoozesThread(item, { waiting }) && snoozeThread(refOf(item), INDEFINITE_SNOOZE_UNTIL);
    if (!change) return;
    void change.then((result) => {
      if (result._tag === "Failure")
        toastManager.add({
          type: "error",
          title: `Не вдалося ${shownIsAside ? "розбудити" : "приспати"} тред «${item.label}»`,
        });
    });
  };

  const maybeSettleIfTail = async (
    item: StackItem,
    groupKey: string,
    isTail: () => boolean,
    confirmed: ReadonlyMap<string, "open" | "closed">,
  ) => {
    if (!isTail()) return;
    for (const state of confirmed.values()) {
      if (state === "open") return;
    }
    const liveThread =
      appAtomRegistry
        .get(environmentThreadShells.threadShellsAtom)
        .find((candidate) => sameThread(refOf(item), refOfThread(candidate))) ?? item.thread;
    if (liveThread.settledOverride === "settled") return;
    const liveStack = appAtomRegistry.get(cardStackAtom);
    if (!settlesThread({ ...item, thread: liveThread }, liveStack)) return;
    const result = await settleThread(refOf(item));
    if (result._tag === "Failure")
      toastManager.add({ type: "error", title: `Не вдалося закрити тред «${item.label}»` });
    else recentlySettledThreadsRef.current.add(groupKey);
  };

  const markDone = async (item: StackItem) => {
    const isSettled = item.thread.settledOverride === "settled";
    if (isSettled && item.key !== heldKey) return;
    clearPickedKey(item.key);
    if (item.key === shown?.key) comeUpAfter(item);
    if (
      item.key !== heldKey ||
      !storedClosedRecords.some((record) => record.key === item.key && record.reason === "answered")
    ) {
      recordClosedCard(item, { reason: "dismissed" });
    }
    if (item.cardId !== null) reportedRef.current.add(item.cardId);
    markCardDone(item.key);
    const epoch = nextCardOpEpoch(item.key);
    const groupKey = threadGroupKey(item);
    seedConfirmedState(groupKey, item.key, "open");
    await enqueueThreadOp(groupKey, async ({ isTail, confirmed }) => {
      if (!isCurrentCardOp(item.key, epoch)) return;
      if (item.cardId !== null && confirmed.get(item.key) !== "closed") {
        const visitResult = await visitThread({
          environmentId: item.environmentId,
          input: {
            threadId: item.threadId,
            visitedAt: item.createdAt,
            closeCards: [item.cardId],
          },
        });
        if (visitResult._tag !== "Failure") confirmed.set(item.key, "closed");
        if (!isCurrentCardOp(item.key, epoch)) return;
        if (visitResult._tag === "Failure") {
          reportedRef.current.delete(item.cardId);
          unmarkCardDone(item.key);
          toastManager.add({
            type: "error",
            title: `Не вдалося закрити картку «${item.label}»`,
          });
          return;
        }
      } else {
        confirmed.set(item.key, "closed");
      }
      if (!isCurrentCardOp(item.key, epoch)) return;
      syncCardState(item, "dismissed");
      await maybeSettleIfTail(item, groupKey, isTail, confirmed);
    });
  };

  const reopenClosed = async (item: StackItem, closedEntry?: ClosedStackItem | null) => {
    reopenClosedCard(item);
    expandCollapsedStackGroup(collapsedGroupId("waiting", stackGroupKey(item)));
    if (item.cardId !== null) reportedRef.current.delete(item.cardId);
    setStackTab("waiting");
    showStackKey(item.key, "open");
    const epoch = nextCardOpEpoch(item.key);
    const groupKey = threadGroupKey(item);
    seedConfirmedState(groupKey, item.key, "closed");
    await enqueueThreadOp(groupKey, async ({ isTail, confirmed }) => {
      if (!isCurrentCardOp(item.key, epoch)) return;
      if (item.cardId !== null && confirmed.get(item.key) !== "open") {
        const visitResult = await visitThread({
          environmentId: item.environmentId,
          input: {
            threadId: item.threadId,
            visitedAt: item.createdAt,
            reopenCards: [item.cardId],
          },
        });
        if (visitResult._tag !== "Failure") confirmed.set(item.key, "open");
        if (!isCurrentCardOp(item.key, epoch)) return;
        if (visitResult._tag === "Failure") {
          forgetReopenedCard(item.key);
          recordClosedCard(item, {
            reason: closedEntry?.reason ?? "dismissed",
            closedAt: closedEntry?.closedAt,
            answerText: closedEntry?.answerText,
            signature: closedEntry?.signature,
          });
          if (item.cardId !== null) reportedRef.current.add(item.cardId);
          markCardDone(item.key);
          toastManager.add({
            type: "error",
            title: `Не вдалося повернути картку «${item.label}» у чергу`,
          });
          syncCardState(item, "dismissed");
          await maybeSettleIfTail(item, groupKey, isTail, confirmed);
          return;
        }
      } else {
        confirmed.set(item.key, "open");
      }
      if (!isCurrentCardOp(item.key, epoch)) return;
      syncCardState(item, "reopened");
      const liveThread =
        appAtomRegistry
          .get(environmentThreadShells.threadShellsAtom)
          .find((candidate) => sameThread(refOf(item), refOfThread(candidate))) ?? item.thread;
      const wasRecentlySettled = recentlySettledThreadsRef.current.delete(groupKey);
      if (liveThread.settledOverride === "settled" || wasRecentlySettled) {
        const result = await unsettleThread(refOf(item));
        if (result._tag === "Failure")
          toastManager.add({ type: "error", title: `Не вдалося повернути тред «${item.label}»` });
      }
    });
  };

  const leaveOptimus = () => {
    if (waiting.length > 0) appAtomRegistry.set(composingAtom, false);
    else closeCardStack();
  };

  const onPageMessage = useEffectEvent((event: Event) => {
    if (event.defaultPrevented) return;
    const { frame, kind, text, reply } = (event as CustomEvent<HtmlRenderThreadMessageDetail>)
      .detail;
    if (shown === null || kind !== "send" || !frame.closest("[data-oui-focus]")) return;
    event.preventDefault();
    if (shownClosed !== null) reviseClosed(shownClosed, text);
    else answer(shown, text);
    // The answer is safe on the device. Without a reply the page would send it another way.
    reply();
  });
  const onRequest = useEffectEvent((event: Event) => {
    const request = (event as CustomEvent<CardStackRequest>).detail;
    if (request.type === "close") closeCardStack();
    else if (request.type === "step") step(request.step);
    else if (request.type === "jump") jump(request.index);
    else if (shown !== null) {
      if (request.type === "aside") {
        if (shownClosed !== null) {
          if (shownClosed.reason === "dismissed") void reopenClosed(shown, shownClosed);
        } else putAside(shown);
      } else if (request.type === "done") {
        if (!shownIsClosed) void markDone(shown);
      } else openThread(shown, request.text);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listeners for the shown page and for the keys in OuiNavControl, before a new thread focuses its composer
  useLayoutEffect(() => {
    if (!open) return;
    const pageMessage = (event: Event) => onPageMessage(event);
    const request = (event: Event) => onRequest(event);
    // A thread that opens behind the stack focuses its composer; the keys stay with the card.
    // The editor sets its selection after it takes focus, so take focus back a frame later.
    const keepFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      if (!event.target.closest("[data-chat-composer-overlay]")) return;
      requestAnimationFrame(() => {
        const target =
          inputRef.current ??
          document.querySelector<HTMLElement>("[data-optimus-input], [data-oui-plain]");
        target?.focus({ preventScroll: true });
      });
    };
    window.addEventListener("focusin", keepFocus, true);
    window.addEventListener(HTML_RENDER_THREAD_MESSAGE_EVENT, pageMessage);
    window.addEventListener(CARD_STACK_EVENT, request);
    return () => {
      window.removeEventListener("focusin", keepFocus, true);
      window.removeEventListener(HTML_RENDER_THREAD_MESSAGE_EVENT, pageMessage);
      window.removeEventListener(CARD_STACK_EVENT, request);
    };
  }, [open]);

  if (!open) return null;

  const takeImages = (event: SyntheticEvent, data: DataTransfer) => {
    const files = imageFilesOf(data);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void addCardImages(shown === null ? OPTIMUS_KEY : (shown.cardId ?? shown.key), files);
  };

  const upcoming = shown ? selectNextCard(visibleWaiting, shown) : null;
  const afterUpcoming = upcoming
    ? selectNextCard(
        visibleWaiting.filter((item) => item.key !== shown?.key),
        upcoming,
      )
    : null;
  // The next two pages load behind the shown one: a busy server needs seconds to hand one out, and
  // the reader may answer sooner. A newer version of the shown card waits: it would load the draft
  // that the reader still writes.
  const loadedKeys = new Set([shown?.key, upcoming?.key, afterUpcoming?.key]);
  loadedKeys.delete(newer?.item.key);
  // A frame that moves in the DOM loads again, so the order here must not follow the stack.
  const pages = [...waiting, ...aside, ...closedItems.map((entry) => entry.item)]
    .filter((item) => item.cardId !== null && loadedKeys.has(item.key))
    .toSorted((a, b) => (a.key < b.key ? -1 : 1));
  const shownSiblings =
    shown === null || shownIsAside || shownIsClosed
      ? []
      : waiting.filter((item) => stackGroupKey(item) === stackGroupKey(shown));
  const activeTab = shownIsClosed ? "closed" : stackTab;
  const allWaitingCollapsed =
    !composing && activeTab === "waiting" && waiting.length > 0 && visibleWaiting.length === 0;
  const allClosedCollapsed =
    !composing && activeTab === "closed" && closedItems.length > 0 && visibleClosed.length === 0;
  const shownEnvLabel = shown !== null ? envLabelFor(shown.environmentId) : null;
  const failedAnswer = shown === null ? undefined : failedAnswers.get(shown.key);
  const hasFailedMessage = failedMessages.inField !== null || failedMessages.next.length > 0;
  const unseenCount = waiting.filter(
    (item) => item.seenAt === undefined && !seen.has(item.key),
  ).length;

  return (
    <div
      role="dialog"
      // Keeps the composer from taking the typed keys (composerFocusRedirect.ts).
      aria-modal="true"
      aria-label="Optimus Desk"
      data-card-stack
      className="fixed inset-0 z-50 flex flex-col bg-background text-foreground"
      onPaste={(event) => takeImages(event, event.clipboardData)}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => takeImages(event, event.dataTransfer)}
      onClick={(event) => {
        if (
          event.target instanceof HTMLElement &&
          !event.target.closest("textarea, input, [role=combobox], [role=listbox]")
        )
          inputRef.current?.focus({ preventScroll: true });
      }}
    >
      <header
        className={cn(
          "flex h-(--workspace-topbar-height) shrink-0 items-center gap-1.5 border-border border-b px-2.5 text-sm sm:gap-2 sm:px-4",
          isElectron && "drag-region",
        )}
      >
        {unseenCount > 0 ? (
          <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-primary text-xs">
            Нових: {unseenCount}
          </span>
        ) : null}
        {shown !== null && shown.key === heldKey ? (
          <span role="status" className="shrink-0 text-warning text-xs">
            {newer === null ? "Картку вже закрито" : "Агент оновив цю картку"}
          </span>
        ) : shownClosed !== null ? (
          <span
            role="status"
            className={cn(
              "shrink-0 rounded-full px-2 py-0.5 text-xs font-medium",
              shownClosed.reason === "answered"
                ? "bg-success/15 text-success"
                : "bg-muted text-muted-foreground",
            )}
          >
            {shownClosed.reason === "answered" ? "Вирішено" : "Закрито"}
          </span>
        ) : null}
        {newer === null ? null : (
          <Button variant="ghost" size="xs" onClick={() => showStackKey(newer.item.key, "next")}>
            Нова версія
          </Button>
        )}
        <span className="min-w-0 flex-1 truncate text-center text-muted-foreground">
          {shown?.label}
          {shownEnvLabel ? (
            <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 font-mono text-2xs">
              {shownEnvLabel}
            </span>
          ) : null}
          {shownSiblings.length > 1 ? (
            <span className="tabular-nums">
              {" "}
              · {shownSiblings.findIndex((item) => item.key === shown?.key) + 1} з{" "}
              {shownSiblings.length}
            </span>
          ) : null}
        </span>
        {waitingAnswers.length > 0 ? (
          <span role="status" className="min-w-0 shrink truncate text-muted-foreground text-xs">
            {waitingAnswers.length === 1
              ? waitingAnswers[0]!.toOptimus
                ? "Повідомлення для Optimus чекає на зв'язок, дійде само"
                : `Відповідь у «${waitingAnswers[0]!.label}» чекає на зв'язок, дійде сама`
              : `Відповідей чекає на зв'язок: ${waitingAnswers.length}, дійдуть самі`}
          </span>
        ) : null}
        {shown ? (
          <>
            {shownClosed !== null ? (
              shownClosed.reason === "dismissed" ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void reopenClosed(shown, shownClosed)}
                >
                  Повернути в чергу <Kbd className="hidden md:inline-flex">⌫</Kbd>
                </Button>
              ) : null
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={shown.thread.settledOverride === "settled" && shown.key !== heldKey}
                  onClick={() => void markDone(shown)}
                >
                  <CheckIcon className="size-3.5" /> Виконано{" "}
                  <Kbd className="hidden md:inline-flex">⌘W</Kbd>
                </Button>
                <Button variant="ghost" size="xs" onClick={() => putAside(shown)}>
                  {shownIsAside ? "Повернути" : "Відкласти"}{" "}
                  <Kbd className="hidden md:inline-flex">⌫</Kbd>
                </Button>
              </>
            )}
            <Button variant="ghost" size="xs" onClick={() => openThread(shown)}>
              Відкрити тред <ExternalLinkIcon className="size-3" />{" "}
              <Kbd className="hidden md:inline-flex">⌘I</Kbd>
            </Button>
          </>
        ) : null}
        {!composing && shown === null && waiting.length === 0 && !allClosedCollapsed ? null : (
          <Button
            variant="ghost"
            size="xs"
            aria-pressed={composing}
            onClick={() => (composing ? leaveOptimus() : toggleComposing())}
          >
            {!composing && hasFailedMessage ? (
              <span className="text-destructive">Optimus: не дійшло</span>
            ) : composing ? (
              "До карток"
            ) : (
              "Optimus"
            )}{" "}
            <Kbd className="hidden md:inline-flex">⌘~</Kbd>
          </Button>
        )}
        <Button variant="ghost" size="xs" onClick={closeCardStack}>
          До чату <Kbd className="hidden md:inline-flex">⌘G</Kbd>
        </Button>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Черга карток"
          className="hidden w-64 shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain border-border border-r p-2 [-ms-overflow-style:none] [scrollbar-width:none] md:flex [&::-webkit-scrollbar]:hidden"
        >
          <div
            role="tablist"
            aria-label="Розділи карток"
            className="mb-1 grid grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "waiting"}
              onClick={() => {
                setStackTab("waiting");
                if (shownIsClosed) showStackKey(visibleWaiting[0]?.key ?? null, "open");
              }}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                activeTab === "waiting"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Черга{" "}
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {waiting.length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "closed"}
              onClick={() => {
                setStackTab("closed");
                if (!shownIsClosed && closedItems.length > 0) {
                  appAtomRegistry.set(composingAtom, false);
                  showStackKey(visibleClosed[0]?.item.key ?? null, "open");
                }
              }}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                activeTab === "closed"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Закриті{" "}
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {closedItems.length}
              </span>
            </button>
          </div>
          {activeTab === "closed" ? (
            closedItems.length > 0 ? (
              <ClosedStackRows
                groups={closedGroups}
                collapsedGroups={collapsedGroups}
                onToggleGroup={(groupKey) => handleToggleGroup("closed", groupKey)}
                shownKey={shown?.key}
                now={now}
                envLabelFor={envLabelFor}
              />
            ) : (
              <p className="px-2.5 py-4 text-center text-xs text-muted-foreground">
                Поки немає закритих або вирішених карток.
              </p>
            )
          ) : (
            <>
              <StackRows
                groups={waitingGroups}
                scope="waiting"
                collapsedGroups={collapsedGroups}
                onToggleGroup={(groupKey) => handleToggleGroup("waiting", groupKey)}
                onDone={(item) => void markDone(item)}
                shownKey={shown?.key}
                isUnseen={(item) => item.seenAt === undefined && !seen.has(item.key)}
                now={now}
                places
              />
              {aside.length > 0 ? (
                <button
                  type="button"
                  aria-expanded={asideOpen || shownIsAside}
                  onClick={() => setAsideOpen(!asideOpen)}
                  className="mt-2 flex items-center gap-1 rounded-md px-2 py-1.5 text-muted-foreground text-xs hover:text-foreground"
                >
                  {asideOpen || shownIsAside ? (
                    <ChevronDownIcon className="size-3.5" />
                  ) : (
                    <ChevronRightIcon className="size-3.5" />
                  )}
                  Відкладені {aside.length}
                </button>
              ) : null}
              {asideOpen || shownIsAside ? (
                <StackRows
                  groups={asideGroups}
                  scope="aside"
                  collapsedGroups={collapsedGroups}
                  onToggleGroup={(groupKey) => handleToggleGroup("aside", groupKey)}
                  onDone={(item) => void markDone(item)}
                  shownKey={shown?.key}
                  isUnseen={() => false}
                  now={now}
                  places={false}
                />
              ) : null}
              <WorkRows
                title="Відповіді без картки"
                threads={listed.answers}
                now={now}
                open={answersOpen}
                onToggle={() => setAnswersOpen(!answersOpen)}
                onOpen={(thread) => goToThread(refOf(thread))}
              />
              <WorkRows
                title="У роботі"
                threads={listed.working}
                now={now}
                open={workingOpen}
                onToggle={() => setWorkingOpen(!workingOpen)}
                onOpen={(thread) => goToThread(refOf(thread))}
              />
              <WorkRows
                title="Повернуться пізніше"
                threads={listed.later}
                now={now}
                open={laterOpen}
                onToggle={() => setLaterOpen(!laterOpen)}
                onOpen={(thread) => goToThread(refOf(thread))}
              />
            </>
          )}
        </nav>

        <div
          data-oui-focus
          className="relative min-h-0 min-w-0 flex-1 overflow-y-auto p-2.5 sm:p-3.5"
        >
          {shown === null ? (
            allWaitingCollapsed ? (
              <CollapsedQueueHint
                scope="waiting"
                cardCount={waiting.length}
                groupCount={waitingGroups.length}
                onExpandAll={() => handleExpandAll("waiting")}
              />
            ) : allClosedCollapsed ? (
              <CollapsedQueueHint
                scope="closed"
                cardCount={closedItems.length}
                groupCount={closedGroups.length}
                onExpandAll={() => handleExpandAll("closed")}
              />
            ) : (
              <OptimusComposer
                reachable={optimus !== null}
                waitingCount={waiting.length}
                workingCount={listed.working.length}
                text={optimusText}
                onText={(text) => {
                  writeOptimusText(text);
                  // A card that arrives now waits until the message is out.
                  if (!composing && text !== "") appAtomRegistry.set(composingAtom, true);
                }}
                failed={failedMessages}
                onSend={onOptimusSend}
                onLeave={leaveOptimus}
              />
            )
          ) : null}
          {shown ? (
            <CardMetadata
              cardId={shown.hubCardId}
              ticketId={shown.ticketId}
              tier={shown.tier}
              tierOverride={shown.tierOverride}
              onChange={
                (shown.hubCardId || shown.tier) &&
                canChangeTier &&
                !shownIsClosed &&
                shown.key !== heldKey
                  ? (tierOverride) => changeCard(shown, { tierOverride })
                  : undefined
              }
            />
          ) : null}
          {/* Holds focus for the card keys; typed or dictated text goes on to the card's comment. */}
          {shown?.cardId ? (
            <textarea
              ref={inputRef}
              data-oui-focus-input
              aria-label="Коментар до картки"
              className="pointer-events-none fixed size-px resize-none opacity-0"
            />
          ) : null}
          {shownClosed !== null ? (
            <section
              aria-label="Попереднє рішення"
              className="mb-3 flex w-full flex-col gap-1.5 rounded-xl border border-border bg-card/80 px-4 py-3 text-sm"
            >
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 text-2xs font-medium",
                    shownClosed.reason === "answered"
                      ? "bg-success/15 text-success"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  {shownClosed.reason === "answered"
                    ? "Попереднє рішення"
                    : "Закрито без відповіді"}
                </span>
                <span className="font-mono text-2xs tabular-nums">
                  {formatClockTime(shownClosed.closedAt)} ·{" "}
                  {formatWaitingAge(shownClosed.closedAt, now)}
                </span>
                {shownEnvLabel ? (
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs">
                    {shownEnvLabel}
                  </span>
                ) : null}
              </div>
              {shownClosed.answerText ? (
                <p className="whitespace-pre-wrap text-foreground/90">
                  {extractCardSignature(shownClosed.answerText).body || shownClosed.answerText}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Обери нові варіанти або коментар нижче, щоб змінити рішення. Нове повідомлення піде
                в той самий тред.
              </p>
            </section>
          ) : null}
          {failedAnswer && shown ? (
            <div
              role="alert"
              className="mb-3 flex w-full items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
            >
              <span className="min-w-0 flex-1">
                <span className="font-medium text-destructive">Відповідь не дійшла.</span>{" "}
                {failedAnswer.failed === "images-lost"
                  ? "Зображення не збереглися: додай їх ще раз."
                  : null}
                <span className="line-clamp-3 whitespace-pre-wrap text-muted-foreground">
                  {failedAnswer.text}
                </span>
              </span>
              {failedAnswer.failed === "images-lost" ? null : (
                <Button
                  size="xs"
                  onClick={() =>
                    shownClosed !== null
                      ? reviseCardAnswer(shown, failedAnswer.text, {
                          modelSelection: shown.thread.modelSelection,
                          runtimeMode: shown.thread.runtimeMode,
                          interactionMode: shown.thread.interactionMode,
                        })
                      : answer(shown, failedAnswer.text)
                  }
                >
                  Надіслати ще раз
                </Button>
              )}
            </div>
          ) : null}
          {pages.map((item) => {
            const isShown = item.key === shown?.key;
            const rev = revisionCounts[item.key] ?? 0;
            return (
              <div
                key={rev === 0 ? item.key : `${item.key}:rev:${rev}`}
                ref={isShown ? cardRef : undefined}
                inert={!isShown}
                data-oui-warm={isShown ? undefined : ""}
                className={cn(
                  "w-full",
                  isShown
                    ? "relative isolate"
                    : "invisible absolute inset-x-3 top-0 h-0 overflow-hidden",
                )}
              >
                <HtmlRenderFrame
                  environmentId={item.environmentId}
                  htmlRender={{
                    attachmentId: item.cardId!,
                    title: item.summary,
                    height: 420,
                    ...(item.name === undefined ? {} : { card: { name: item.name } }),
                  }}
                  threadRef={refOf(item)}
                  highlightCard
                />
                <CardImageStrip cardKey={item.cardId!} className="pt-2" />
              </div>
            );
          })}
          {shown && shown.cardId === null ? (
            <div
              ref={cardRef}
              className="relative isolate w-full rounded-xl border border-border bg-card/50 p-2"
            >
              <PlainStackItem
                key={`${shown.key}:${revisionCounts[shown.key] ?? 0}`}
                item={shown}
                onSend={(text) =>
                  shownClosed !== null ? reviseClosed(shownClosed, text) : answer(shown, text)
                }
              />
            </div>
          ) : null}
        </div>
      </div>

      <footer className="flex h-10 shrink-0 items-center gap-4 overflow-hidden border-border border-t px-4 text-muted-foreground text-xs">
        {(shownIsClosed ? visibleClosed.length : visibleWaiting.length) > 1 && shown !== null ? (
          <span className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="xs" onClick={() => step(-1)}>
              <Kbd>←</Kbd>
            </Button>
            <span className="min-w-10 text-center tabular-nums">
              {shownIsClosed
                ? `${visibleClosedIndex + 1} / ${visibleClosed.length}`
                : `${shownIsAside || visibleShownIndex === -1 ? "–" : visibleShownIndex + 1} / ${visibleWaiting.length}`}
            </span>
            <Button variant="ghost" size="xs" onClick={() => step(1)}>
              <Kbd>→</Kbd>
            </Button>
            картки
          </span>
        ) : null}
        {(shown?.cardId ? CARD_KEYS : shown ? PLAIN_KEYS : []).map(([keys, label]) => (
          <span key={label} className="hidden shrink-0 items-center gap-1 lg:flex">
            {keys.map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
            {label}
          </span>
        ))}
      </footer>
    </div>
  );
}
