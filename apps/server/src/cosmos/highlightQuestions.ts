import type { CosmosDecisionPrompt } from "@t3tools/contracts/cosmosConsole";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { isQuestion } from "@t3tools/shared/cardAlerts";
import * as DateTime from "effect/DateTime";

/** A question of a thread as Highlight mode shows it: a page, or one that T3 draws itself. */
export interface HighlightQuestion {
  readonly id: string;
  /** What its answer is signed with. */
  readonly name: string;
  readonly urgent: boolean;
  readonly question: string;
  readonly shownAt: string;
  /** Null for a page, whose own document tells the rest. */
  readonly prompt: Pick<
    CosmosDecisionPrompt,
    "trigger" | "details" | "statusLines" | "facts" | "proposal" | "options"
  > | null;
}

type Shell = OrchestrationV2ThreadShell;

const STALE_REQUEST_MS = 14 * 24 * 60 * 60 * 1000;
const millis = (at: DateTime.Utc | null | undefined) =>
  at == null ? null : DateTime.toEpochMillis(at);

const isSettled = ({ settledOverride, settledAt, unsettledAt }: Shell) => {
  if (settledOverride !== null) return settledOverride === "settled";
  const settled = millis(settledAt);
  const unsettled = millis(unsettledAt);
  return settled !== null && (unsettled === null || settled >= unsettled);
};

const isSnoozed = ({ snoozedUntil }: Shell, nowMs: number) => (millis(snoozedUntil) ?? 0) > nowMs;

/** A subagent's thread speaks to its parent, not to the reader, until the reader writes there. */
const speaksToParent = ({ lineage, delegatedFrom, latestUserAuthoredMessageAt }: Shell) =>
  (!isListedThreadLineage(lineage) || delegatedFrom != null) && latestUserAuthoredMessageAt == null;

const isRunning = ({ activeRunId, status }: Shell) =>
  activeRunId !== null || status === "running" || status === "starting" || status === "preparing";

const repliedAfter = (thread: Shell, atMs: number) => {
  const wrote = millis(thread.latestUserAuthoredMessageAt);
  if (wrote === null) return false;
  const completed = millis(thread.latestRunCompletedAt);
  return wrote > atMs || (completed !== null && wrote > completed);
};

const isUserOnlyRequestId = (id: string) =>
  id.startsWith("turn-item:secret-request:") || id.startsWith("turn-item:link-request:");

const hasCardCoveringLatestRun = (thread: Shell) => {
  const cards = thread.waitingCards ?? [];
  if (cards.length === 0) return false;
  const runAt = millis(thread.latestRunStartedAt) ?? millis(thread.latestRunCompletedAt);
  return runAt === null || cards.some((card) => Date.parse(card.createdAt) >= runAt);
};

/** The question of a run, a plan or a secret card. It has no page, so only T3 can take its answer. */
function plainQuestion(thread: Shell, nowMs: number): HighlightQuestion | null {
  const decision = thread.pendingDecision;
  if (decision != null) {
    // A page is a waiting card, and hides what the thread asks besides it.
    if (decision.id.endsWith("-html")) return null;
    if (!decision.id.startsWith("req:") && isRunning(thread)) return null;
    if (repliedAfter(thread, Date.parse(decision.createdAt))) return null;
    return {
      id: decision.id,
      name: decision.id,
      urgent: false,
      question: decision.question,
      shownAt: decision.createdAt,
      prompt: decision,
    };
  }
  const request = thread.pendingRuntimeRequest;
  const plan =
    request === null &&
    thread.hasActionableProposedPlan &&
    !isRunning(thread) &&
    thread.latestRunQuiet !== true &&
    !hasCardCoveringLatestRun(thread);
  if (request === null && !plan) return null;
  const askedAt = request?.createdAt ?? thread.latestRunCompletedAt ?? thread.updatedAt;
  const askedMs = DateTime.toEpochMillis(askedAt);
  if (nowMs - askedMs > STALE_REQUEST_MS || repliedAfter(thread, askedMs)) return null;
  const id = request ? `req:${request.id}` : `plan:${thread.latestRunId ?? thread.id}`;
  if (request !== null && (request.userOnly === true || isUserOnlyRequestId(request.id))) {
    const isSecret = request.id.startsWith("turn-item:secret-request:");
    return {
      id,
      name: id,
      urgent: false,
      question: isSecret ? "Ввести секрет у треді" : "Підключити середовище у треді",
      shownAt: DateTime.formatIso(askedAt),
      prompt: { trigger: "", options: [] },
    };
  }
  const visible = thread.latestVisibleMessage;
  const runStartMs = millis(thread.latestRunStartedAt);
  const visibleFresh =
    visible != null &&
    thread.latestRunQuiet !== true &&
    (runStartMs === null || millis(visible.updatedAt)! >= runStartMs);
  return {
    id,
    name: id,
    urgent: false,
    question: request ? "Підтвердити запит агента?" : "Схвалити план та перейти до реалізації?",
    shownAt: DateTime.formatIso(askedAt),
    prompt: { trigger: visibleFresh ? visible.text : "", options: [] },
  };
}

/** The thread goes on at another machine, whose server asks its questions. */
const hasMoved = ({ handoff }: Shell) => handoff?.state === "departed";

/** The pages of a thread that ask the reader and wait. It must stay open for them. */
export const waitingQuestionCards = (thread: Shell) =>
  speaksToParent(thread) || hasMoved(thread) ? [] : (thread.waitingCards ?? []).filter(isQuestion);

/**
 * Whether the reader would not see this question, since its thread sleeps. One that waits there
 * already may be what the reader put off, so the same question again is no reason to wake it.
 */
export const isHiddenBySnooze = (
  thread: Shell,
  question: { readonly name: string; readonly title: string },
  nowMs: number,
) =>
  isSnoozed(thread, nowMs) &&
  !speaksToParent(thread) &&
  !waitingQuestionCards(thread).some(
    ({ name, title }) => name === question.name && title === question.title,
  );

/**
 * The questions of a thread that Highlight mode shows and that wait. The same rule as
 * `buildCardStack` in apps/web/src/cosmos/cardStack.ts with `buildDecisionInbox` in
 * cosmosDecisions.ts, less what only one browser knows: cards put aside there, and plans and
 * requests marked done there. A page marked done is closed on the server and does not get here.
 */
export function highlightQuestions(thread: Shell, nowMs: number): HighlightQuestion[] {
  if (thread.archivedAt !== null || thread.deletedAt !== null) return [];
  if (isSettled(thread) || isSnoozed(thread, nowMs) || speaksToParent(thread)) return [];
  if (hasMoved(thread)) return [];
  const pages = waitingQuestionCards(thread).map((card) => ({
    id: card.id,
    name: card.name ?? card.id,
    urgent: card.kind === "urgent",
    question: card.title,
    shownAt: card.createdAt,
    prompt: null,
  }));
  const plain = plainQuestion(thread, nowMs);
  return plain === null ? pages : [...pages, plain];
}
