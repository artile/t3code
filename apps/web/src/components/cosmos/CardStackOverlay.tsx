/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card stack is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { selectNextCard } from "@t3tools/shared/cardPriority";
import type {
  EnvironmentThreadShell,
  ThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import {
  ageOf,
  CardVoiceBar,
  CollapsedQueueHint,
  DESK_KIND,
  type DeskAttachment,
  DeskBadge,
  DeskButton,
  DeskCardDeck,
  DeskCardsSidebar,
  type DeskCard,
  type DeskChatPage,
  DeskChatView,
  DeskEmptyQueue,
  DeskEnvIcon,
  DeskKbd,
  DeskModelIcon,
  DeskNotice,
  type DeskOutgoingMessage,
  DeskPill,
  DeskProjectIcon,
  type DeskRenderProjectIcon,
  type DeskSidebarTab,
  type DeskSlashCatalog,
  DeskSnoozeMenu,
  type DeskView,
  type DeskWork,
  formatDeskSnoozeDetail,
  NOT_SENT,
  OptimusDeskShell,
  Sheet,
  showSent,
} from "@t3tools/optimus-desk-ui";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  ArchiveRestoreIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  ListIcon,
} from "@t3tools/optimus-desk-ui/hugeicons";
import {
  type ReactNode,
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
  type CardAnswer,
  isCardAnswered,
  resumeAnswers,
  reviseCardAnswer,
  sendToOptimus,
  waitingAnswersAtom,
  writeOptimusText,
} from "../../cosmos/cardAnswers";
import {
  addCardImages,
  attachmentFilesOf,
  cardImagesAtom,
  dropCardImages,
  hasFailedCardAttachments,
  isCardAttachmentsPreparing,
  putCardImages,
  readCardImages,
} from "../../cosmos/cardImages";
import {
  buildClosedStackItems,
  CARD_SHOWN_EVENT,
  CARD_STACK_EVENT,
  cardKey,
  cardModeAtom,
  cardStackAtom,
  type CardStackRequest,
  closeCardStack,
  closedOverflowCountAtom,
  type ClosedStackItem,
  collapsedGroupId,
  collapsedStackGroupsAtom,
  composingAtom,
  computeClosedCardsCount,
  currentCardItem,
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
  openCardStack,
  OPTIMUS_KEY,
  optimusTextAtom,
  pruneConfirmedLocalKeys,
  readStackMove,
  recentClosedRecordsAtom,
  recordClosedCard,
  reopenClosedCard,
  reopenedCardRecordsAtom,
  sameThread,
  seenStackKeysAtom,
  selectClosedThreadCards,
  selectThreadCard,
  sessionClosedPlainAtom,
  settlesThread,
  shouldHoldFrontCard,
  showStackKey,
  shownStackCardIdAtom,
  shownStackKeyAtom,
  snoozesThread,
  type StackGroup,
  stackGroupKey,
  type StackGroupScope,
  type StackItem,
  threadGroupKey,
  toggleCardStack,
  toggleCollapsedStackGroup,
  toggleStackItemAside,
  unconfirmedCardKeysAtom,
  unreportedCardsAtom,
  visibleGroupItems,
  withCurrentCard,
  withHeldCard,
} from "../../cosmos/cardStack";
import {
  ackedNoteIdsAtom,
  decisionDraftsAtom,
  decisionOverlayOpenAtom,
  dispatchedDecisionKeysAtom,
  doneCardKeysAtom,
  formatWaitingAge,
  isDraftReady,
  isThreadActivelyRunning,
  markCardDone,
  unmarkCardDone,
} from "../../cosmos/cosmosDecisions";
import { useDesktopDeskDictation } from "../../cosmos/desktopDictation";
import { useDesktopDeskFileUploader } from "../../cosmos/desktopFileUpload";
import {
  buildDesktopOptimusChatState,
  buildDesktopOptimusOutgoing,
  closedStackItemToDeskClosedCard,
  deskAttachmentsToCardImages,
  type OptimusSlashCatalogTarget,
  stackItemToDeskCard,
  useOptimusSlashCatalog,
  workingThreadToDeskWork,
} from "../../cosmos/optimusChat";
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
  useThreadHistory,
  useThreadShell,
  useThreadStructureValue,
  useThreadVisibleTurnItems,
} from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../../threadRoutes";
import {
  clipboardHtmlImageContent,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import { HtmlRenderFrame } from "../chat/HtmlRenderFrame";
import { useEnvironmentLookups } from "../CommandPaletteLookups";
import {
  HTML_RENDER_THREAD_MESSAGE_EVENT,
  type HtmlRenderThreadMessageDetail,
} from "../files/BrowserDocumentFrame";
import { ProjectFavicon } from "../ProjectFavicon";
import { toastManager } from "../ui/toast";
import { changeCard, replayStackEdits, seeCard, syncCardState } from "../../cosmos/cardSync";
import { CardMetadata } from "./CardMetadata";
import { CardFilePickButton, CardImageStrip } from "./CardImageStrip";
import { OptimusHead } from "./OptimusHead";
import { PlainStackItem } from "./PlainStackItem";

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
const readStructure = (structure: ThreadStructure | null) => structure;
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
    { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
}

function EmptyCardsView(props: {
  readonly working: readonly DeskWork[];
  readonly aside: readonly DeskCard[];
  readonly now: number;
  readonly onOpenWork: (work: DeskWork) => void;
  readonly onOpenAsideCard: (card: DeskCard) => void;
  readonly onOpenOptimus: () => void;
  readonly renderProjectIcon: DeskRenderProjectIcon;
}) {
  const emptyFieldRef = useRef<HTMLTextAreaElement>(null);
  return (
    <DeskEmptyQueue
      head={
        <OptimusHead
          mood="listening"
          text=""
          waitingCount={0}
          workingCount={props.working.length}
          fieldRef={emptyFieldRef}
          className="w-48"
        />
      }
      working={props.working}
      aside={props.aside}
      now={props.now}
      onOpenWork={props.onOpenWork}
      onOpenAsideCard={props.onOpenAsideCard}
      onOpenOptimus={props.onOpenOptimus}
      optimusShortcut={
        <DeskKbd className="hidden border-white/25 bg-white/15 text-(--desk-on-accent) md:inline-flex">
          ⌘~
        </DeskKbd>
      }
      renderProjectIcon={props.renderProjectIcon}
    />
  );
}

function DesktopOptimusChatPanel(props: {
  readonly visible: boolean;
  readonly optimus: EnvironmentThreadShell | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly waiting: readonly StackItem[];
  readonly aside: readonly StackItem[];
  readonly work: readonly DeskWork[];
  readonly waitingAnswers: readonly CardAnswer[];
  readonly failedMessages: {
    readonly inField: CardAnswer | null;
    readonly next: readonly CardAnswer[];
  };
  readonly optimusText: string;
  readonly slashCatalog: DeskSlashCatalog | null;
  readonly sidebar: ReactNode;
  readonly onOpenThread: (environmentId: string, threadId: string) => void;
  readonly onOpenWork: (work: DeskWork) => void;
  readonly onOpenCardKey: (key: string) => void;
  readonly onSend: (text: string, attachments: readonly DeskAttachment[]) => void;
}) {
  const { visible, optimus, threads, waiting, aside } = props;
  const emptyFieldRef = useRef<HTMLTextAreaElement>(null);
  const optimusRef = optimus ? scopeThreadRef(optimus.environmentId, optimus.id) : null;
  const structure = useThreadStructureValue(optimusRef, readStructure);
  const visibleTurnItems = useThreadVisibleTurnItems(optimusRef);
  const history = useThreadHistory(optimusRef);
  const loadEarlierThreadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    reportFailure: false,
  });

  const activeByPageId = new Map<string, StackItem>();
  if (optimus !== null) {
    for (const item of [...waiting, ...aside]) {
      if (item.cardId !== null && item.environmentId === optimus.environmentId) {
        activeByPageId.set(item.cardId, item);
      }
    }
  }

  const chat =
    optimus === null
      ? null
      : buildDesktopOptimusChatState({
          thread: optimus,
          structure,
          visibleTurnItems,
          history,
          titleOf: (threadId) =>
            threads.find(
              (candidate) =>
                candidate.environmentId === optimus.environmentId && candidate.id === threadId,
            )?.title,
          cardKeyOf: (pageId) => activeByPageId.get(pageId)?.key ?? null,
        });

  const outgoing = buildDesktopOptimusOutgoing({
    waitingAnswers: props.waitingAnswers,
    failedMessages: props.failedMessages,
  });

  const handleLoadOlder = () => {
    if (optimus === null || !history.hasMoreHistory || history.loading) return;
    void loadEarlierThreadHistory({
      environmentId: optimus.environmentId,
      input: { threadId: optimus.id },
    });
  };

  const handleResendOutgoing = (message: DeskOutgoingMessage) => {
    if (message.missingAttachments) return;
    props.onSend(message.text, message.attachments ?? []);
  };

  const handleEditOutgoing = (message: DeskOutgoingMessage) => {
    if (!message.text) return;
    const current = props.optimusText;
    writeOptimusText(current ? `${message.text}\n${current}` : message.text);
  };

  const renderInlinePage = (
    page: DeskChatPage,
    ctx: { readonly environmentId: string; readonly visible: boolean },
  ) => {
    const matchingItem =
      (page.cardKey !== null
        ? [...waiting, ...aside].find((item) => item.key === page.cardKey)
        : undefined) ?? activeByPageId.get(page.pageId);
    const threadRef = matchingItem ? refOf(matchingItem) : (optimusRef ?? undefined);
    return (
      <section
        data-optimus-inline-page={page.pageId}
        className="mt-3 overflow-hidden rounded-(--desk-r-surface) border border-(--desk-line) bg-(--desk-surface)"
      >
        <header className="flex min-h-12 items-center gap-2 border-(--desk-line-subtle) border-b py-1 pr-2 pl-4 text-sm">
          {matchingItem ? (
            <>
              <DeskProjectIcon label={matchingItem.label} className="size-5 shrink-0" />
              <DeskModelIcon
                model={matchingItem.thread.modelSelection?.model}
                className="size-4 shrink-0"
              />
            </>
          ) : null}
          <span className="min-w-0 flex-1 truncate font-medium text-(--desk-ink)">
            {matchingItem ? matchingItem.thread.title || page.title : page.title}
          </span>
          {matchingItem ? (
            <DeskButton
              variant="ghost"
              size="xs"
              onClick={() => props.onOpenCardKey(matchingItem.key)}
            >
              До картки
            </DeskButton>
          ) : null}
        </header>
        <div className="md:p-1">
          <HtmlRenderFrame
            environmentId={ctx.environmentId as EnvironmentId}
            htmlRender={{
              attachmentId: page.pageId,
              title: page.title,
              height: 420,
              ...(matchingItem?.name === undefined ? {} : { card: { name: matchingItem.name } }),
            }}
            threadRef={threadRef}
            suspended={!ctx.visible}
            highlightCard
          />
        </div>
      </section>
    );
  };

  const emptyState = (
    <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
      <OptimusHead
        mood="listening"
        text=""
        waitingCount={waiting.length}
        workingCount={props.work.filter((item) => item.state !== "later").length}
        fieldRef={emptyFieldRef}
      />
      <p className="text-(--desk-ink-2) text-(length:--desk-text-ui)">
        Тред Optimus наразі недоступний.
      </p>
    </div>
  );

  return (
    <div data-oui-focus={visible ? "" : undefined} data-oui-warm="" className="flex min-h-0 flex-1">
      {props.sidebar}
      <div role="region" aria-label="Чат Optimus" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <DeskChatView
          visible={visible}
          chat={chat}
          work={props.work}
          olderProblem={history.error !== null}
          onLoadOlder={handleLoadOlder}
          outgoing={outgoing}
          onResendOutgoing={handleResendOutgoing}
          onEditOutgoing={handleEditOutgoing}
          draft={props.optimusText}
          onDraftChange={writeOptimusText}
          photoScope="desktop:optimus:composer"
          slashCatalog={props.slashCatalog}
          onSend={props.onSend}
          renderInlinePage={renderInlinePage}
          onOpenThread={props.onOpenThread}
          onOpenWork={props.onOpenWork}
          emptyState={emptyState}
        />
      </div>
    </div>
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
  const closedOverflowCount = useAtomValue(closedOverflowCountAtom);
  const serverClosedCardCount = useAtomValue(environmentThreadShells.closedCardCountAtom);
  const reopenedRecords = useAtomValue(reopenedCardRecordsAtom);
  const sessionClosedPlain = useAtomValue(sessionClosedPlainAtom);
  const now = useNowMinute();
  const nowMs = Date.parse(now.endsWith("Z") ? now : `${now}Z`);
  const navigate = useNavigate();
  const { settleThread, snoozeThread, unsettleThread, unsnoozeThread } = useThreadActions();
  const { environmentLabelById } = useEnvironmentLookups();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const failedAnswers = useAtomValue(failedAnswersAtom);
  const waitingAnswers = useAtomValue(waitingAnswersAtom);
  const unconfirmedKeys = useAtomValue(unconfirmedCardKeysAtom);
  const decisionDrafts = useAtomValue(decisionDraftsAtom);
  const cardImages = useAtomValue(cardImagesAtom);
  const [pickedCardKeys, setPickedCardKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [wide, setWide] = useState(
    () => typeof window === "undefined" || window.matchMedia("(min-width: 768px)").matches,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to viewport breakpoint for desktop vs sheet snooze and mobile bar
  useEffect(() => {
    if (typeof window === "undefined") return;
    const query = window.matchMedia("(min-width: 768px)");
    const onChange = () => setWide(query.matches);
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  const [stackTab, setStackTab] = useState<DeskSidebarTab>("waiting");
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
  const closedCount = computeClosedCardsCount({
    serverClosedCardCount,
    closedItems,
    threads,
    answeredKeys,
    doneKeys,
    reopenedRecords,
    activeKeys,
    sessionClosedPlain,
    localOverflowCount: closedOverflowCount,
  });
  const waitingGroups = groupStackItems(waiting, stackGroupKey);
  const visibleWaiting = visibleGroupItems(waitingGroups, "waiting", collapsedGroups);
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

  const optimus = findOptimusThread(threads, projects);
  const optimusProject = optimus
    ? (projects.find(
        (project) =>
          project.environmentId === optimus.environmentId && project.id === optimus.projectId,
      ) ?? null)
    : null;
  const optimusSlashTarget: OptimusSlashCatalogTarget | null = optimus
    ? {
        environmentId: optimus.environmentId,
        instanceId: optimus.modelSelection.instanceId,
        cwd: optimus.worktreePath ?? optimusProject?.workspaceRoot ?? null,
      }
    : null;
  const shownProject = shown
    ? (projects.find(
        (project) =>
          project.environmentId === shown.environmentId && project.id === shown.thread.projectId,
      ) ?? null)
    : null;
  const plainSlashTarget: OptimusSlashCatalogTarget | null =
    shown !== null && shown.cardId === null
      ? {
          environmentId: shown.environmentId,
          instanceId: shown.thread.modelSelection.instanceId,
          cwd: shown.thread.worktreePath ?? shownProject?.workspaceRoot ?? null,
        }
      : optimusSlashTarget;

  const optimusSlashCatalog = useOptimusSlashCatalog(optimusSlashTarget, open && composing);
  const plainSlashCatalog = useOptimusSlashCatalog(
    plainSlashTarget,
    open && !composing && shown?.cardId === null,
  );
  // Installs T3's desktop speech transcriber (fv-stt / cloud / Apple Speech) while open.
  const voiceReady = useDesktopDeskDictation(optimus?.environmentId ?? primaryEnvironmentId, open);
  // Installs T3's direct attachment file uploader into optimus-desk-ui while open.
  useDesktopDeskFileUploader(optimus?.environmentId ?? primaryEnvironmentId, open);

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
    const attachKey = item.cardId ?? item.key;
    if (isCardAttachmentsPreparing(attachKey)) {
      toastManager.add({ type: "error", title: "Зачекай, вкладення ще завантажуються." });
      return;
    }
    if (hasFailedCardAttachments(attachKey)) {
      toastManager.add({ type: "error", title: "Прибери або перезавантаж файл із помилкою." });
      return;
    }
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
      showSent();
      comeUpAfter(item, newer.item);
      return;
    }
    if (item.key === heldKey) setHeldAnswered([...heldAnswered, item]);
    recordClosedCard(item, { reason: "answered", answerText: text });
    answerCard(item, text, turn, undefined, newer === null ? undefined : item.summary);
    showSent();
    comeUpAfter(item);
  };

  const reviseClosed = (entry: ClosedStackItem, text: string) => {
    const { item } = entry;
    const attachKey = item.cardId ?? item.key;
    if (isCardAttachmentsPreparing(attachKey)) {
      toastManager.add({ type: "error", title: "Зачекай, вкладення ще завантажуються." });
      return;
    }
    if (hasFailedCardAttachments(attachKey)) {
      toastManager.add({ type: "error", title: "Прибери або перезавантаж файл із помилкою." });
      return;
    }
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
    showSent();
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

  const sendOptimusChatMessage = (text: string, attachments: readonly DeskAttachment[]) => {
    if (optimus === null) return;
    if (attachments.length > 0) {
      putCardImages(OPTIMUS_KEY, deskAttachmentsToCardImages(attachments));
    }
    appAtomRegistry.set(optimusTextAtom, text);
    const { environmentId, id, modelSelection, runtimeMode, interactionMode } = optimus;
    sendToOptimus(
      { environmentId, threadId: id },
      { modelSelection, runtimeMode, interactionMode },
    );
    showSent();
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
  const snoozeCard = (item: StackItem, snoozedUntil: string) => {
    setSnoozeOpen(false);
    if (snoozedUntil === INDEFINITE_SNOOZE_UNTIL && !shownIsAside) {
      putAside(item);
      return;
    }
    if (item.key === heldKey) {
      comeUpAfter(item);
      return;
    }
    const next = shownIsAside ? item : selectNextCard(visibleWaiting, item);
    if (next) showStackKey(next.key, shownIsAside ? "open" : "advance");
    else if (!shownIsAside) showStackKey(null, "advance");
    if (item.hubCardId || item.tier) {
      changeCard(item, { status: "aside" });
    } else if (!shownIsAside) {
      toggleStackItemAside(item, false);
    }
    void snoozeThread(refOf(item), snoozedUntil).then((result) => {
      if (result._tag === "Failure")
        toastManager.add({
          type: "error",
          title: `Не вдалося приспати тред «${item.label}»`,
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

  const onPageMessage = useEffectEvent((event: Event) => {
    if (event.defaultPrevented) return;
    const { frame, kind, text, reply } = (event as CustomEvent<HtmlRenderThreadMessageDetail>)
      .detail;
    if (kind !== "send") return;
    if (shown !== null && frame.closest("[data-oui-focus]")) {
      event.preventDefault();
      if (shownClosed !== null) reviseClosed(shownClosed, text);
      else answer(shown, text);
      // The answer is safe on the device. Without a reply the page would send it another way.
      reply();
      return;
    }
    const inlinePageId = frame.closest<HTMLElement>("[data-optimus-inline-page]")?.dataset
      .optimusInlinePage;
    if (inlinePageId && composing) {
      const matchingItem = [...waiting, ...aside].find((item) => item.cardId === inlinePageId);
      if (matchingItem) {
        event.preventDefault();
        answer(matchingItem, text);
        reply();
      }
    }
  });
  const onRequest = useEffectEvent((event: Event) => {
    const request = (event as CustomEvent<CardStackRequest>).detail;
    if (request.type === "close") {
      if (
        !listOpen &&
        document.querySelector("[data-card-metadata-open], [data-snooze-menu-open]") === null
      ) {
        closeCardStack();
      }
    } else if (request.type === "step") step(request.step);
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

  const takeDroppedFiles = (event: SyntheticEvent, data: DataTransfer) => {
    if (composing) return;
    const files = attachmentFilesOf(data);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void addCardImages(shown === null ? OPTIMUS_KEY : (shown.cardId ?? shown.key), files, {
      environmentId: shown?.environmentId ?? optimus?.environmentId ?? primaryEnvironmentId,
    });
  };

  const takePastedFiles = (event: SyntheticEvent, data: DataTransfer) => {
    if (composing) return;
    const files = Array.from(data.files);
    if (files.length === 0) return;
    const plainText = data.getData("text/plain");
    const htmlImageContent =
      plainText.length > 0 ? clipboardHtmlImageContent(data.getData("text/html")) : "none";
    if (
      !shouldHandleComposerAttachmentPaste({
        files,
        plainText,
        htmlIsOnlyImage: htmlImageContent === "only-image",
      })
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void addCardImages(shown === null ? OPTIMUS_KEY : (shown.cardId ?? shown.key), files, {
      environmentId: shown?.environmentId ?? optimus?.environmentId ?? primaryEnvironmentId,
    });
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
  const isStacked = !shownIsAside && !shownIsClosed && visibleWaiting.length > 1;
  const activeTab: DeskSidebarTab =
    stackTab === "work" ? "work" : shownIsClosed ? "closed" : stackTab;
  const allWaitingCollapsed =
    !composing && activeTab === "waiting" && waiting.length > 0 && visibleWaiting.length === 0;
  const allClosedCollapsed =
    !composing && activeTab === "closed" && closedItems.length > 0 && visibleClosed.length === 0;
  const failedAnswer = shown === null ? undefined : failedAnswers.get(shown.key);
  const failedAnswerKeys = new Set(failedAnswers.keys());
  const seenKeys = new Set([
    ...seen,
    ...waiting.filter((item) => item.seenAt !== undefined).map((item) => item.key),
  ]);
  const unseenCount = waiting.filter(
    (item) => item.seenAt === undefined && !seen.has(item.key),
  ).length;
  const activeByKey = new Map([...waiting, ...aside].map((item) => [item.key, item] as const));

  const deskWaiting = waiting.map((item) =>
    stackItemToDeskCard(item, environmentLabelById.get(item.environmentId) ?? ""),
  );
  const deskAside = aside.map((item) =>
    stackItemToDeskCard(item, environmentLabelById.get(item.environmentId) ?? ""),
  );
  const deskClosed = closedItems.map((entry) =>
    closedStackItemToDeskClosedCard(entry, envLabelFor(entry.item.environmentId) ?? ""),
  );
  const deskAnswers = listed.answers.map((thread) =>
    workingThreadToDeskWork(thread, envLabelFor(thread.environmentId) ?? "", nowMs, "answered"),
  );
  const deskWorking = listed.working.map((thread) =>
    workingThreadToDeskWork(thread, envLabelFor(thread.environmentId) ?? "", nowMs),
  );
  const deskLater = listed.later.map((thread) =>
    workingThreadToDeskWork(thread, envLabelFor(thread.environmentId) ?? "", nowMs, "later"),
  );
  const deskWorkAll = [...deskWorking, ...deskLater];

  const projectsByKey = new Map<string, (typeof projects)[number]>(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project]),
  );
  const renderProjectIcon: DeskRenderProjectIcon = (target, className) => {
    const project = target.projectId
      ? projectsByKey.get(`${target.environmentId}:${target.projectId}`)
      : undefined;
    if (project) {
      return <ProjectFavicon project={project} className={className} />;
    }
    return <DeskProjectIcon label={target.label} icon={target.projectIcon} className={className} />;
  };

  const handleSidebarTabChange = (tab: DeskSidebarTab) => {
    setStackTab(tab);
    if (tab === "work") return;
    if (tab === "waiting") {
      if (shownIsClosed) showStackKey(visibleWaiting[0]?.key ?? null, "open");
      return;
    }
    if (!shownIsClosed && closedItems.length > 0) {
      appAtomRegistry.set(composingAtom, false);
      showStackKey(visibleClosed[0]?.item.key ?? null, "open");
    }
  };

  const renderSidebar = () => (
    <DeskCardsSidebar
      waiting={deskWaiting}
      aside={deskAside}
      closed={deskClosed}
      closedCount={closedCount}
      answers={deskAnswers}
      working={deskWorking}
      later={deskLater}
      activeTab={activeTab}
      onTabChange={handleSidebarTabChange}
      shownKey={shown?.key}
      seenKeys={seenKeys}
      failedKeys={failedAnswerKeys}
      collapsedGroups={collapsedGroups}
      onToggleGroup={handleToggleGroup}
      onOpenCard={(card) => {
        appAtomRegistry.set(composingAtom, false);
        showStackKey(card.key, "open");
      }}
      onOpenClosedCard={(card) => {
        appAtomRegistry.set(composingAtom, false);
        showStackKey(card.key, "open");
      }}
      onDoneCard={(card) => {
        const item = activeByKey.get(card.key);
        if (item) void markDone(item);
      }}
      onOpenWork={(work) =>
        goToThread(scopeThreadRef(work.environmentId as EnvironmentId, work.threadId as ThreadId))
      }
      renderProjectIcon={renderProjectIcon}
      now={nowMs}
      showPlaces
    />
  );

  const view: DeskView = composing ? "chat" : "cards";

  const rawSnoozedUntil = shown?.thread.source?.snoozedUntil;
  const shownSnoozedUntil =
    rawSnoozedUntil == null
      ? null
      : typeof rawSnoozedUntil === "string"
        ? rawSnoozedUntil
        : new Date(rawSnoozedUntil.epochMilliseconds).toISOString();
  const shownCanSnooze = shown !== null && snoozesThread(shown, { waiting });
  const shownPlace =
    shown === null
      ? ""
      : shownIsClosed
        ? `${visibleClosedIndex === -1 ? "–" : visibleClosedIndex + 1} з ${visibleClosed.length}`
        : shownIsAside || visibleShownIndex === -1
          ? "Відкладена"
          : `${visibleShownIndex + 1} з ${visibleWaiting.length}`;

  const renderCardIdentity = (item: StackItem, compact = false) => {
    const project = projectsByKey.get(`${item.environmentId}:${item.thread.projectId}`);
    const envLabel = envLabelFor(item.environmentId);
    const badge = failedAnswers.has(item.key) ? NOT_SENT : DESK_KIND[item.kind];
    return (
      <>
        {project ? (
          <ProjectFavicon project={project} className="size-5 shrink-0" />
        ) : (
          <DeskProjectIcon label={item.label} className="size-5 shrink-0" />
        )}
        <DeskModelIcon model={item.thread.modelSelection?.model} className="size-4 shrink-0" />
        {envLabel ? (
          <DeskEnvIcon label={envLabel} className="size-3.5 shrink-0 text-(--desk-ink-3)" />
        ) : null}
        <button
          type="button"
          onClick={() => openThread(item)}
          aria-label={`Відкрити тред: ${item.thread.title || item.label}`}
          className={cn(
            "min-w-0 cursor-pointer truncate text-left font-medium text-(--desk-ink) underline-offset-2 hover:underline",
            compact && "flex-1",
          )}
        >
          {item.thread.title || item.label}
          {shownSiblings.length > 1 && item.key === shown?.key ? (
            <span className="font-normal text-(--desk-ink-3) tabular-nums">
              {" "}
              · {shownSiblings.findIndex((candidate) => candidate.key === item.key) + 1} з{" "}
              {shownSiblings.length}
            </span>
          ) : null}
        </button>
        <DeskBadge {...badge} />
      </>
    );
  };

  const BAR_BUTTON =
    "flex h-14 min-w-0 flex-1 cursor-pointer items-center justify-center rounded-(--desk-r-control) text-(--desk-ink-2) transition-colors hover:bg-(--desk-fill-hover) hover:text-(--desk-ink) active:bg-(--desk-fill-active) disabled:cursor-default disabled:opacity-35 [&_svg]:size-5";

  const headerTrailing = (
    <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
      {unseenCount > 0 ? <DeskPill tone="info">Нових: {unseenCount}</DeskPill> : null}
      {waitingAnswers.length > 0 ? (
        <span
          role="status"
          className="hidden min-w-0 shrink truncate text-(--desk-ink-2) text-xs md:inline"
        >
          {waitingAnswers.length === 1
            ? waitingAnswers[0]!.toOptimus
              ? "Повідомлення для Optimus чекає на зв'язок, дійде само"
              : `Відповідь у «${waitingAnswers[0]!.label}» чекає на зв'язок, дійде сама`
            : `Відповідей чекає на зв'язок: ${waitingAnswers.length}, дійдуть самі`}
        </span>
      ) : null}
      <DeskButton variant="ghost" size="xs" onClick={closeCardStack}>
        До чату <DeskKbd className="hidden md:inline-flex">⌘G</DeskKbd>
      </DeskButton>
    </div>
  );

  return (
    <div
      role="dialog"
      // Keeps the composer from taking the typed keys (composerFocusRedirect.ts).
      aria-modal="true"
      aria-label="Optimus Desk"
      data-card-stack
      data-desk-surface="t3"
      data-voice-ready={voiceReady ? "true" : undefined}
      className="fixed inset-0 z-50 flex flex-col bg-(--desk-canvas) text-(--desk-ink) antialiased"
      onPaste={(event) => takePastedFiles(event, event.clipboardData)}
      onDragOver={(event) => {
        if (!composing && event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={(event) => takeDroppedFiles(event, event.dataTransfer)}
      onClick={(event) => {
        if (
          !composing &&
          event.target instanceof HTMLElement &&
          !event.target.closest("textarea, input, button, [role=combobox], [role=listbox]")
        )
          inputRef.current?.focus({ preventScroll: true });
      }}
    >
      <OptimusDeskShell
        view={view}
        onViewChange={(next) => appAtomRegistry.set(composingAtom, next === "chat")}
        cardCount={waiting.length}
        optimusRunning={optimus !== null && isThreadActivelyRunning(optimus)}
        headerClassName={cn(
          "h-(--workspace-topbar-height) md:h-(--workspace-topbar-height) gap-1.5 sm:gap-2 px-2.5 sm:px-4 text-sm",
          isElectron && "drag-region",
        )}
        headerTrailing={headerTrailing}
        className="h-full min-h-0 flex-1"
        panels={{
          cards: (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex min-h-0 flex-1">
                {renderSidebar()}
                <div
                  data-card-scroller
                  data-oui-focus={!composing ? "" : undefined}
                  data-oui-warm={!composing ? undefined : ""}
                  className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-3.5 py-4 scrollbar-gutter-both sm:px-6 sm:py-5"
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
                      <EmptyCardsView
                        working={deskWorking}
                        aside={deskAside}
                        now={nowMs}
                        onOpenWork={(work) =>
                          goToThread(
                            scopeThreadRef(
                              work.environmentId as EnvironmentId,
                              work.threadId as ThreadId,
                            ),
                          )
                        }
                        onOpenAsideCard={(card) => showStackKey(card.key, "open")}
                        onOpenOptimus={() => appAtomRegistry.set(composingAtom, true)}
                        renderProjectIcon={renderProjectIcon}
                      />
                    )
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
                  <div className={cn(shown !== null && "my-auto w-full")}>
                    {shown !== null && shownClosed !== null ? (
                      <header className="mx-auto mb-3 flex w-full max-w-240 items-center gap-2 px-1">
                        <DeskButton
                          variant="ghost"
                          size="xs"
                          onClick={() => handleSidebarTabChange("waiting")}
                        >
                          <ChevronLeftIcon className="size-3.5" /> До черги
                        </DeskButton>
                        <span className="flex-1" />
                        <DeskPill
                          role="status"
                          tone={shownClosed.reason === "answered" ? "result" : "current"}
                        >
                          {shownClosed.reason === "answered" ? "Вирішено" : "Закрито"}
                        </DeskPill>
                        <span className="shrink-0 text-(--desk-ink-3) text-xs tabular-nums">
                          {formatClockTime(shownClosed.closedAt)} ·{" "}
                          {formatWaitingAge(shownClosed.closedAt, now)}
                        </span>
                        <DeskButton variant="ghost" size="xs" onClick={() => openThread(shown)}>
                          <ExternalLinkIcon className="size-3.5" />
                          <span className="hidden sm:inline">У T3</span>
                          <DeskKbd className="hidden md:inline-flex">⌘I</DeskKbd>
                        </DeskButton>
                      </header>
                    ) : shown !== null ? (
                      <header className="mx-auto mb-3 hidden w-full max-w-240 items-center gap-2 px-1 md:flex">
                        <h2 className="flex min-w-0 flex-1 items-center gap-2 text-(--desk-ink) text-sm">
                          {renderCardIdentity(shown)}
                          <span className="flex shrink-0 items-center gap-1 text-(--desk-ink-3) text-xs tabular-nums">
                            <CardMetadata
                              cardId={shown.hubCardId}
                              ticketId={shown.ticketId}
                              tier={shown.tier}
                              tierOverride={shown.tierOverride}
                              placement="bottom-start"
                            />
                            <span>{ageOf(shown.createdAt, nowMs)}</span>
                          </span>
                        </h2>
                        <div className="flex shrink-0 items-center gap-2">
                          {shown.key === heldKey ? (
                            <DeskPill role="status" tone="alert">
                              {newer === null ? "Картку вже закрито" : "Агент оновив цю картку"}
                            </DeskPill>
                          ) : null}
                          {newer === null ? null : (
                            <DeskButton
                              variant="ghost"
                              size="xs"
                              onClick={() => showStackKey(newer.item.key, "next")}
                            >
                              Нова версія
                            </DeskButton>
                          )}
                          <span className="mr-1 text-(--desk-ink-3) text-(length:--desk-text-ui) tabular-nums">
                            {shownPlace}
                          </span>
                          <span className="flex items-center gap-1">
                            <DeskButton
                              variant="outline"
                              size="xs"
                              disabled={
                                shown.thread.settledOverride === "settled" && shown.key !== heldKey
                              }
                              onClick={() => void markDone(shown)}
                            >
                              <CheckIcon className="size-3.5" /> Виконано <DeskKbd>⌘W</DeskKbd>
                            </DeskButton>
                            <DeskSnoozeMenu
                              variant="desktop"
                              open={snoozeOpen && wide}
                              onOpenChange={setSnoozeOpen}
                              isAside={shownIsAside}
                              snoozedUntil={shownSnoozedUntil}
                              canSnooze={shownCanSnooze}
                              onSnooze={(until) => snoozeCard(shown, until)}
                              onUnsnooze={() => putAside(shown)}
                            />
                          </span>
                        </div>
                      </header>
                    ) : null}
                    {shown !== null && shownIsAside && shownClosed === null ? (
                      <div className="mx-auto w-full max-w-240 px-1 md:hidden">
                        <div className="mb-2.5 flex flex-wrap items-center gap-2 rounded-2xl border border-(--desk-line) bg-(--desk-surface) py-1 pr-1 pl-4 text-(length:--desk-text-ui)">
                          <span className="inline-flex items-center gap-1.5 font-medium text-(--desk-ink-2)">
                            <ClockIcon className="size-3.5" />
                            {shownSnoozedUntil
                              ? `Відкладено ${formatDeskSnoozeDetail(shownSnoozedUntil, nowMs)}`
                              : "Відкладена"}
                          </span>
                          <span className="flex-1" />
                          <DeskButton
                            variant="outline"
                            size="xs"
                            onClick={() => setSnoozeOpen(true)}
                          >
                            Змінити час
                          </DeskButton>
                        </div>
                      </div>
                    ) : null}
                    {failedAnswer && shown ? (
                      <DeskNotice
                        role="alert"
                        tone="danger"
                        className="mx-auto mb-3 flex w-full max-w-240 items-start gap-3 px-4 py-3 text-sm"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="font-medium text-(--desk-danger)">
                            Відповідь не дійшла.
                          </span>{" "}
                          {failedAnswer.failed === "images-lost"
                            ? "Зображення не збереглися: додай їх ще раз."
                            : null}
                          <span className="line-clamp-3 whitespace-pre-wrap text-(--desk-ink-2)">
                            {failedAnswer.text}
                          </span>
                        </span>
                        {failedAnswer.failed === "images-lost" ? null : (
                          <DeskButton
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
                          </DeskButton>
                        )}
                      </DeskNotice>
                    ) : null}
                    {pages.map((item) => {
                      const isShown = item.key === shown?.key;
                      const rev = revisionCounts[item.key] ?? 0;
                      return (
                        <DeskCardDeck
                          key={rev === 0 ? item.key : `${item.key}:rev:${rev}`}
                          ref={isShown ? cardRef : undefined}
                          inert={!isShown}
                          data-oui-warm={isShown ? undefined : ""}
                          stacked={isShown && isStacked}
                          className={cn(
                            "mx-auto max-w-240",
                            isShown
                              ? "w-full"
                              : "invisible absolute inset-x-3.5 top-0 h-0 overflow-hidden sm:inset-x-6",
                          )}
                        >
                          <div className="overflow-hidden rounded-(--desk-r-surface) border border-(--desk-line) bg-(--desk-surface)">
                            {isShown ? (
                              <div className="flex min-h-12 min-w-0 items-center gap-2 border-(--desk-line-subtle) border-b px-4 py-1 text-(--desk-ink-2) text-sm md:hidden">
                                {renderCardIdentity(item, true)}
                              </div>
                            ) : null}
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
                            <CardImageStrip
                              cardKey={item.cardId!}
                              environmentId={item.environmentId}
                              className="border-(--desk-line-subtle) border-t px-4 py-3"
                            />
                            {isShown ? (
                              <CardVoiceBar
                                owner={`desktop-card:${item.cardId!}`}
                                active={!composing && isShown}
                                leading={
                                  <CardFilePickButton
                                    cardKey={item.cardId!}
                                    environmentId={item.environmentId}
                                  />
                                }
                                trailing={
                                  <span className="flex shrink-0 items-center gap-1 text-(--desk-ink-3) text-xs tabular-nums md:hidden">
                                    <CardMetadata
                                      cardId={item.hubCardId}
                                      ticketId={item.ticketId}
                                      tier={item.tier}
                                      tierOverride={item.tierOverride}
                                      placement="top-end"
                                    />
                                    <span>{ageOf(item.createdAt, nowMs)}</span>
                                  </span>
                                }
                                onText={(spoken) => {
                                  const frame = cardRef.current?.querySelector<HTMLIFrameElement>(
                                    `[data-html-render-id="${CSS.escape(item.cardId!)}"] iframe`,
                                  );
                                  frame?.focus();
                                  frame?.contentWindow?.postMessage(
                                    {
                                      jsonrpc: "2.0",
                                      method: "oui/nav",
                                      params: { action: "comment", text: spoken },
                                    },
                                    "*",
                                  );
                                }}
                              />
                            ) : null}
                          </div>
                        </DeskCardDeck>
                      );
                    })}
                    {shown && shown.cardId === null ? (
                      <DeskCardDeck
                        ref={cardRef}
                        stacked={isStacked}
                        className="mx-auto w-full max-w-240"
                      >
                        <div className="overflow-hidden rounded-(--desk-r-surface) border border-(--desk-line) bg-(--desk-surface)">
                          <div className="flex min-h-12 min-w-0 items-center gap-2 border-(--desk-line-subtle) border-b px-4 py-1 text-(--desk-ink-2) text-sm md:hidden">
                            {renderCardIdentity(shown, true)}
                          </div>
                          <div className="p-4 sm:p-5">
                            <PlainStackItem
                              key={`${shown.key}:${revisionCounts[shown.key] ?? 0}`}
                              item={shown}
                              slashCatalog={plainSlashCatalog}
                              onOpenThread={() => openThread(shown)}
                              onSend={(text) =>
                                shownClosed !== null
                                  ? reviseClosed(shownClosed, text)
                                  : answer(shown, text)
                              }
                            />
                          </div>
                          <div className="flex min-h-12 items-center justify-end gap-1 border-(--desk-line-subtle) border-t px-4 py-1 text-(--desk-ink-3) text-xs tabular-nums md:hidden">
                            <CardMetadata
                              cardId={shown.hubCardId}
                              ticketId={shown.ticketId}
                              tier={shown.tier}
                              tierOverride={shown.tierOverride}
                              placement="top-end"
                            />
                            <span>{ageOf(shown.createdAt, nowMs)}</span>
                          </div>
                        </div>
                      </DeskCardDeck>
                    ) : null}
                    {shown !== null && shownClosed !== null ? (
                      <section
                        aria-label="Попереднє рішення"
                        className="mx-auto mt-3 flex w-full max-w-240 flex-col gap-3 rounded-(--desk-r-surface) border border-(--desk-line) bg-(--desk-surface) p-4 text-sm"
                      >
                        {shownClosed.answerText ? (
                          <div className="flex flex-col gap-1">
                            <span className="font-medium text-(--desk-ink-3) text-xs">
                              Що ти вказав
                            </span>
                            <p className="whitespace-pre-wrap text-(--desk-ink)">
                              {extractCardSignature(shownClosed.answerText).body ||
                                shownClosed.answerText}
                            </p>
                          </div>
                        ) : (
                          <p className="text-(--desk-ink-2) text-(length:--desk-text-ui)">
                            Закрито без відповіді.
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          {shownClosed.reason === "dismissed" ? (
                            <DeskButton
                              variant="outline"
                              size="xs"
                              onClick={() => void reopenClosed(shown, shownClosed)}
                            >
                              <ArchiveRestoreIcon className="size-3.5" /> Повернути в чергу{" "}
                              <DeskKbd className="hidden md:inline-flex">⌫</DeskKbd>
                            </DeskButton>
                          ) : null}
                          <DeskButton variant="ghost" size="xs" onClick={() => openThread(shown)}>
                            Відкрити тред <ExternalLinkIcon className="size-3" />{" "}
                            <DeskKbd className="hidden md:inline-flex">⌘I</DeskKbd>
                          </DeskButton>
                          <span className="text-(--desk-ink-3) text-xs">
                            Обери нові варіанти або коментар вище, щоб надіслати оновлену відповідь
                            у цей тред.
                          </span>
                        </div>
                      </section>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          ),
          chat: (
            <DesktopOptimusChatPanel
              visible={composing}
              optimus={optimus}
              threads={threads}
              waiting={waiting}
              aside={aside}
              work={deskWorkAll}
              waitingAnswers={waitingAnswers}
              failedMessages={failedMessages}
              optimusText={optimusText}
              slashCatalog={optimusSlashCatalog}
              sidebar={renderSidebar()}
              onOpenThread={(environmentId, threadId) =>
                goToThread(scopeThreadRef(environmentId as EnvironmentId, threadId as ThreadId))
              }
              onOpenWork={(work) =>
                goToThread(
                  scopeThreadRef(work.environmentId as EnvironmentId, work.threadId as ThreadId),
                )
              }
              onOpenCardKey={(key) => {
                appAtomRegistry.set(composingAtom, false);
                showStackKey(key, "open");
              }}
              onSend={sendOptimusChatMessage}
            />
          ),
        }}
      />

      {composing ? null : wide ? (
        <footer className="flex h-10 shrink-0 items-center gap-4 overflow-hidden border-(--desk-line-subtle) border-t bg-(--desk-canvas) px-4 text-(--desk-ink-3) text-xs pointer-coarse:h-12">
          {(shownIsClosed ? visibleClosed.length : visibleWaiting.length) > 1 && shown !== null ? (
            <span className="flex shrink-0 items-center gap-1">
              <DeskButton variant="ghost" size="xs" onClick={() => step(-1)}>
                <DeskKbd>←</DeskKbd>
              </DeskButton>
              <span className="min-w-10 text-center tabular-nums">
                {shownIsClosed
                  ? `${visibleClosedIndex + 1} / ${visibleClosed.length}`
                  : `${shownIsAside || visibleShownIndex === -1 ? "–" : visibleShownIndex + 1} / ${visibleWaiting.length}`}
              </span>
              <DeskButton variant="ghost" size="xs" onClick={() => step(1)}>
                <DeskKbd>→</DeskKbd>
              </DeskButton>
              картки
            </span>
          ) : null}
          {(shown?.cardId ? CARD_KEYS : shown ? PLAIN_KEYS : []).map(([keys, label]) => (
            <span key={label} className="hidden shrink-0 items-center gap-1 lg:flex">
              {keys.map((key) => (
                <DeskKbd key={key}>{key}</DeskKbd>
              ))}
              {label}
            </span>
          ))}
        </footer>
      ) : (
        <div
          role="toolbar"
          aria-label="Дії з карткою"
          className="flex shrink-0 border-(--desk-line-subtle) border-t bg-(--desk-canvas) px-1"
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          <button
            type="button"
            className={BAR_BUTTON}
            aria-label="Попередня картка"
            disabled={
              shown === null ||
              (shownIsClosed ? visibleClosed.length < 2 : visibleWaiting.length < 2)
            }
            onClick={() => step(-1)}
          >
            <ChevronLeftIcon />
          </button>
          <button
            type="button"
            className={BAR_BUTTON}
            aria-label={shownIsAside ? "Повернути картку" : "Відкласти картку"}
            disabled={shown === null || shownClosed !== null}
            onClick={() => {
              if (!shown) return;
              if (shownIsAside) putAside(shown);
              else setSnoozeOpen(true);
            }}
          >
            {shownIsAside ? <ArchiveRestoreIcon /> : <ClockIcon />}
          </button>
          <button
            type="button"
            className={BAR_BUTTON}
            aria-label={shown !== null ? `${shownPlace}. Відкрити список` : "Відкрити список"}
            onClick={() => setListOpen(true)}
          >
            <ListIcon />
          </button>
          <button
            type="button"
            className={BAR_BUTTON}
            aria-label="Виконано"
            disabled={
              shown === null ||
              shownClosed !== null ||
              (shown.thread.settledOverride === "settled" && shown.key !== heldKey)
            }
            onClick={() => shown && void markDone(shown)}
          >
            <CheckIcon />
          </button>
          <button
            type="button"
            className={BAR_BUTTON}
            aria-label="Наступна картка"
            disabled={
              shown === null ||
              (shownIsClosed ? visibleClosed.length < 2 : visibleWaiting.length < 2)
            }
            onClick={() => step(1)}
          >
            <ChevronRightIcon />
          </button>
        </div>
      )}

      <Sheet open={listOpen} title="Черга карток" onClose={() => setListOpen(false)}>
        <DeskCardsSidebar
          waiting={deskWaiting}
          aside={deskAside}
          closed={deskClosed}
          closedCount={closedCount}
          answers={deskAnswers}
          working={deskWorking}
          later={deskLater}
          activeTab={activeTab}
          onTabChange={handleSidebarTabChange}
          shownKey={shown?.key}
          seenKeys={seenKeys}
          failedKeys={failedAnswerKeys}
          collapsedGroups={collapsedGroups}
          onToggleGroup={handleToggleGroup}
          onOpenCard={(card) => {
            appAtomRegistry.set(composingAtom, false);
            showStackKey(card.key, "open");
            setListOpen(false);
          }}
          onOpenClosedCard={(card) => {
            appAtomRegistry.set(composingAtom, false);
            showStackKey(card.key, "open");
            setListOpen(false);
          }}
          onDoneCard={(card) => {
            const item = activeByKey.get(card.key);
            if (item) void markDone(item);
          }}
          onOpenWork={(work) => {
            setListOpen(false);
            goToThread(
              scopeThreadRef(work.environmentId as EnvironmentId, work.threadId as ThreadId),
            );
          }}
          renderProjectIcon={renderProjectIcon}
          now={nowMs}
          asList
          showPlaces={false}
        />
      </Sheet>

      {shown !== null && shownClosed === null && !wide ? (
        <DeskSnoozeMenu
          variant="sheet"
          open={snoozeOpen}
          onOpenChange={setSnoozeOpen}
          isAside={shownIsAside}
          snoozedUntil={shownSnoozedUntil}
          canSnooze={shownCanSnooze}
          onSnooze={(until) => snoozeCard(shown, until)}
          onUnsnooze={() => putAside(shown)}
        />
      ) : null}
    </div>
  );
}
