// T3's own card stack, fed from both servers, and what the desk shows of a card without a page.
import { cardBucketOf } from "@t3tools/shared/cardPriority";
import { EMPTY_SHELL_STATE } from "@t3tools/client-runtime/state/shell";
import { isFrontThreadPinOrderKey } from "@t3tools/shared/pinOrderKey";
import type { CosmosStatusLine } from "@t3tools/contracts/cosmosConsole";
import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AtomRef from "effect/reactivity/Atom";

import {
  cardKey,
  cardStackAtom,
  type CardStack,
  pruneConfirmedLocalKeys,
  type StackItem,
  type WorkingThread,
} from "../../../../apps/web/src/cosmos/cardStack.ts";
import {
  type DecisionDraft,
  dispatchedDecisionKeysAtom,
  doneCardKeysAtom,
  formatDecisionReplyText,
  isThreadSettled,
  isThreadSnoozed,
  isUserOnlyRuntimeRequest,
  type LiveDecisionItem,
  roleBadgeFor,
} from "../../../../apps/web/src/cosmos/cosmosDecisions.ts";
import type { ConnectionCatalogEntry } from "../../../../packages/client-runtime/src/connection/catalog.ts";
import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
} from "../../../../packages/client-runtime/src/state/pendingUserInput.ts";
import {
  derivePendingThreadRequests,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "../../../../packages/client-runtime/src/state/threadRequests.ts";
import { canSnooze as canSnoozeThread } from "../../../../packages/client-runtime/src/state/threadSettled.ts";
import type {
  AnswerInput,
  DeskCard,
  DeskProjectIconSpec,
  DeskWork,
  PlainOption,
  PlainQuestion,
} from "../shared/protocol.ts";
import type { Machine } from "./machine.ts";
import { appAtomRegistry } from "./web-seam/atomRegistry.ts";
import { catalogAtom, environmentThreadShells, phaseAtom, shellAtom } from "./web-seam/threads.ts";

export function listMachines(machines: readonly Machine[]) {
  appAtomRegistry.set(catalogAtom, {
    isReady: true,
    entries: new Map(
      machines.map(
        ({ environmentId, supervisor }): [typeof environmentId, ConnectionCatalogEntry] => [
          environmentId,
          { target: supervisor.target, profile: Option.none(), enabled: true },
        ],
      ),
    ),
  });
}

let generation = 0;
/** An offline machine keeps its last shells, marked as T3 marks those of a lost connection. */
export function putShells(
  { environmentId }: Machine,
  snapshot: OrchestrationV2ShellSnapshot | null,
  online: boolean,
  options?: { readonly clearWhenOffline?: boolean },
) {
  AtomRef.batch(() => {
    if (!online && options?.clearWhenOffline) {
      appAtomRegistry.set(phaseAtom(environmentId), "offline");
      appAtomRegistry.set(shellAtom(environmentId), EMPTY_SHELL_STATE);
      return;
    }
    appAtomRegistry.set(phaseAtom(environmentId), online ? "connected" : "reconnecting");
    if (snapshot === null) return;
    appAtomRegistry.set(shellAtom(environmentId), {
      snapshot: Option.some(snapshot),
      status: online ? "live" : "cached",
      error: Option.none(),
      generation: (generation += 1),
      removedAt: new Map(),
    });
  });
}

export const readStack = (): CardStack => appAtomRegistry.get(cardStackAtom);

function isoOf(value: DateTime.Utc | string | null | undefined): string | null {
  if (value == null) return null;
  return typeof value === "string" ? value : DateTime.formatIso(value);
}

/**
 * Waiting cards belonging to snoozed threads that `buildCardStack` hides from `waiting`.
 * Surfaced under «Відкладені» in Optimus Desk so snoozed cards remain visible and reversible.
 */
export function readSnoozedItems(
  nowMs: number = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): readonly StackItem[] {
  const stack = readStack();
  const existingKeys = new Set([...stack.waiting, ...stack.aside].map((item) => item.key));
  const doneKeys = appAtomRegistry.get(doneCardKeysAtom);
  const dispatchedKeys = appAtomRegistry.get(dispatchedDecisionKeysAtom);
  const threads = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
  const items: StackItem[] = [];
  for (const thread of threads) {
    if (thread.archivedAt != null || thread.deletedAt != null) continue;
    if (isThreadSettled(thread) || !isThreadSnoozed(thread, nowMs)) continue;
    const cards = thread.source?.waitingCards ?? [];
    for (const card of cards) {
      const key = cardKey(thread.environmentId, thread.id, card.id);
      if (existingKeys.has(key) || doneKeys.has(key) || dispatchedKeys.has(key)) continue;
      items.push({
        key,
        cardId: card.id,
        hubCardId: card.cardId,
        tier: card.tier,
        tierOverride: card.tierOverride,
        ticketId: card.ticketId,
        seenAt: card.seenAt,
        status: card.status,
        environmentId: thread.environmentId,
        threadId: thread.id,
        label: roleBadgeFor(thread),
        summary: card.title,
        createdAt: card.createdAt,
        thread,
        kind: card.kind,
        name: card.name,
        ...(card.name === undefined ? {} : { serverVerifiedName: card.name }),
      });
    }
  }
  return items;
}

export const canSnoozeCardThread = (
  thread: StackItem["thread"],
  nowIso: string = DateTime.formatIso(DateTime.nowUnsafe()),
): boolean =>
  !isFrontThreadPinOrderKey(thread.pinOrderKey) && canSnoozeThread(thread, { now: nowIso });
export const readThreadShell = (
  environmentId: Machine["environmentId"],
  threadId: StackItem["threadId"],
) =>
  appAtomRegistry
    .get(environmentThreadShells.threadShellsAtom)
    .find((candidate) => candidate.environmentId === environmentId && candidate.id === threadId);
export const pruneConfirmedKeys = () =>
  pruneConfirmedLocalKeys(appAtomRegistry.get(environmentThreadShells.threadShellsAtom));
export const watchStack = (listener: () => void) =>
  appAtomRegistry.subscribe(cardStackAtom, listener);

/** The agent's own request or plan behind a card, as its thread has it. */
export type CardRequest =
  | { readonly type: "approval"; readonly approval: ThreadPendingApproval }
  | { readonly type: "input"; readonly input: ThreadPendingUserInput }
  | { readonly type: "plan"; readonly markdown: string }
  /** The thread does not wait for it any more. */
  | { readonly type: "gone" }
  /** T3 holds no such request, so the answer is a message. */
  | { readonly type: "none" };

const decisionOf = (item: StackItem) =>
  item.cardId === null && item.kind === "decision" ? item.decision : null;

export function isUserOnlyRequestCard(item: StackItem): boolean {
  const decision = decisionOf(item);
  return decision !== null && isUserOnlyRuntimeRequest(item.thread, decision.decisionId);
}

/** The request a card asks about: `req:<id>` from the server, a bare id from T3's fallback. */
export function requestIdOf(item: StackItem): string | null {
  const decision = decisionOf(item);
  if (decision === null || isUserOnlyRequestCard(item)) return null;
  if (decision.source === "runtime-request") return decision.decisionId;
  return decision.decisionId.startsWith("req:") ? decision.decisionId.slice(4) : null;
}
const isPlan = (item: StackItem) => {
  const decision = decisionOf(item);
  return decision !== null && (decision.source === "proposed-plan" || decision.channel === "Plan");
};

/** Whether the thread itself knows more of this card than its shell. */
export const hasRequest = (item: StackItem) => requestIdOf(item) !== null || isPlan(item);

export function readRequest(
  item: StackItem,
  projection: OrchestrationV2ThreadProjection,
): CardRequest {
  const requestId = requestIdOf(item);
  if (requestId === null) {
    const plan = projection.plans.findLast(
      (candidate) => candidate.kind === "proposed_plan" && candidate.status === "active",
    );
    return plan?.kind === "proposed_plan"
      ? { type: "plan", markdown: plan.markdown }
      : { type: "none" };
  }
  const { approvals, userInputs } = derivePendingThreadRequests(projection);
  const approval = approvals.find((candidate) => candidate.requestId === requestId);
  // The provider lost it: T3 refuses an answer to it, and only a message gets through.
  if (approval?.responseCapability === "not_resumable") return { type: "none" };
  if (approval !== undefined) return { type: "approval", approval };
  const input = userInputs.find((candidate) => candidate.requestId === requestId);
  if (input?.responseCapability === "not_resumable") return { type: "none" };
  if (input !== undefined) return { type: "input", input };
  const known = projection.runtimeRequests.find((request) => request.id === requestId);
  return known?.status === "pending" ? { type: "none" } : { type: "gone" };
}

const RECOMMENDED = /\s*\((?:recommended|рекомендовано)\)\s*/i;
const APPROVAL_OPTIONS: readonly PlainOption[] = [
  { id: "accept", label: "Дозволити" },
  { id: "acceptForSession", label: "Дозволяти завжди в цій сесії" },
  { id: "decline", label: "Відхилити" },
  { id: "cancel", label: "Скасувати" },
];

const inputQuestions = ({ questions }: ThreadPendingUserInput): PlainQuestion[] =>
  questions.map((question) => ({
    id: question.id,
    text: question.question,
    options: question.options.map((option) => ({
      id: option.value ?? option.label,
      label: option.label.replace(RECOMMENDED, " ").trim() || option.label,
      ...(option.description === option.label ? {} : { hint: option.description }),
      ...(RECOMMENDED.test(option.label) ? { recommended: true } : {}),
    })),
    multiple: question.multiSelect,
    freeText: question.allowCustomAnswer !== false,
  }));

const approvalQuestion = (approval: ThreadPendingApproval): PlainQuestion => ({
  id: "decision",
  text: "Дозволити агенту цю дію?",
  options:
    approval.options === undefined
      ? APPROVAL_OPTIONS
      : approval.options
          // Changing a project's rules needs a right this desk does not have.
          .filter((option) => option.scope !== "project")
          .map((option) => ({
            id: option.decision,
            label: option.label,
            ...(option.warning === undefined ? {} : { hint: option.warning }),
          })),
  multiple: false,
  freeText: approval.supportsFeedback === true,
});

const STATUS_MARK = { "+": "✓", ">": "→", "~": "…", "!": "⚠", "-": "○" } as const;
const statusLine = ({ state, text, indent = 0 }: CosmosStatusLine) =>
  `${"  ".repeat(indent)}- ${STATUS_MARK[state]} ${text}`;

type ShownDecision = Pick<
  LiveDecisionItem,
  "trigger" | "facts" | "details" | "proposal" | "statusLines" | "files" | "question" | "options"
>;
/** As T3's PlainStackItem reads a note: a decision whose question is what to do next. */
function shownDecision(item: Extract<StackItem, { readonly cardId: null }>): ShownDecision {
  if (item.kind === "decision") return item.decision;
  const { note } = item;
  return {
    ...note,
    trigger: note.body === note.title ? note.title : `${note.title}\n${note.body}`,
    proposal: null,
    question: "Наступні кроки",
    options: note.nextActions,
  };
}

const ANSWER = "answer";
function readPlain(item: StackItem, request: CardRequest | undefined): DeskCard["plain"] {
  if (item.cardId !== null) return null;
  const shown = shownDecision(item);
  const plan = request?.type === "plan" ? request.markdown : isPlan(item) ? shown.proposal : null;
  const lines = (parts: readonly string[]) => parts.join("\n");
  const body =
    plan !== null
      ? [plan]
      : [
          shown.trigger,
          lines(shown.facts.map(({ label, value }) => `- ${label}: ${value}`)),
          // The other questions of a request, which stand below as themselves.
          request?.type === "input" ? "" : lines(shown.details.map((line) => `- ${line}`)),
          shown.proposal ?? "",
          lines(shown.statusLines.map(statusLine)),
          lines(shown.files.map((file) => `- \`${file}\``)),
        ];
  const questions = isUserOnlyRequestCard(item)
    ? []
    : request?.type === "input"
      ? inputQuestions(request.input)
      : request?.type === "approval"
        ? [approvalQuestion(request.approval)]
        : [
            {
              id: ANSWER,
              text: shown.question,
              options: shown.options.map(({ id, label, why, recommended }) => ({
                id,
                label,
                ...(why === undefined ? {} : { hint: why }),
                ...(recommended === true ? { recommended } : {}),
              })),
              multiple: true,
              freeText: true,
            },
          ];
  return { body: body.filter((part) => part !== "").join("\n\n"), questions };
}

export function deskCard(
  item: StackItem,
  environmentLabel: string,
  request: CardRequest | undefined,
  nowMs: number = DateTime.toEpochMillis(DateTime.nowUnsafe()),
  projectIcon?: DeskProjectIconSpec | undefined,
): DeskCard {
  const kind = item.kind === "current" ? "result" : item.kind;
  const snoozedUntil = isThreadSnoozed(item.thread, nowMs)
    ? isoOf(item.thread.source?.snoozedUntil)
    : null;
  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
  const { batchGroup, allowScopes } =
    item.thread.source?.waitingCards?.find((card) => card.id === item.cardId) ?? {};
  return {
    key: item.key,
    environmentId: item.environmentId,
    environmentLabel,
    threadId: item.threadId,
    projectId: item.thread.projectId,
    threadTitle: item.thread.title,
    label: item.label,
    ...(item.thread.modelSelection?.model === undefined
      ? {}
      : { model: item.thread.modelSelection.model }),
    ...(projectIcon === undefined ? {} : { projectIcon }),
    kind,
    cardId: item.hubCardId,
    tier: item.tier,
    tierOverride: item.tierOverride,
    ticketId: item.ticketId,
    bucket: cardBucketOf({ kind, tier: item.tier, tierOverride: item.tierOverride }),
    seenAt: item.seenAt,
    status: snoozedUntil !== null ? "aside" : item.status,
    ...(snoozedUntil === null ? {} : { snoozedUntil }),
    canSnooze: canSnoozeCardThread(item.thread, nowIso),
    title: item.summary,
    createdAt: item.createdAt,
    pageId: item.cardId,
    ...(item.name === undefined ? {} : { name: item.name }),
    ...(batchGroup === undefined ? {} : { batchGroup }),
    ...(allowScopes === undefined ? {} : { allowScopes }),
    plain: readPlain(item, request),
  };
}

const workSinceOf = (timing: WorkingThread["timing"]): string => {
  if ("since" in timing) return timing.since;
  if ("at" in timing) return timing.at;
  if ("retryAt" in timing && timing.retryAt !== null) return timing.retryAt;
  return "";
};

export const deskWork = (
  thread: WorkingThread,
  state: DeskWork["state"],
  environmentLabel: string,
  projectIcon?: DeskProjectIconSpec | undefined,
): DeskWork => ({
  key: thread.key,
  environmentId: thread.environmentId,
  threadId: thread.threadId,
  ...(thread.projectId === undefined ? {} : { projectId: thread.projectId }),
  environmentLabel,
  label: thread.label,
  ...(thread.threadTitle === undefined ? {} : { threadTitle: thread.threadTitle }),
  ...(thread.model === undefined ? {} : { model: thread.model }),
  ...(projectIcon === undefined ? {} : { projectIcon }),
  text: thread.text,
  since: workSinceOf(thread.timing),
  state,
});

export type PlainAnswer =
  | { readonly type: "message"; readonly text: string }
  | {
      readonly type: "approval";
      readonly requestId: ThreadPendingApproval["requestId"];
      readonly decision: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";
      readonly feedback?: string;
    }
  | {
      readonly type: "input";
      readonly requestId: ThreadPendingUserInput["requestId"];
      readonly answers: Readonly<Record<string, string | readonly string[]>>;
    }
  | { readonly type: "incomplete"; readonly message: string };

const NOTHING = { options: [] as readonly string[], text: "" };

/** What T3 itself sends for these picks: an answer to the request, or a message as its stack does. */
export function plainAnswer(
  item: Extract<StackItem, { readonly cardId: null }>,
  request: CardRequest,
  { picks = {}, text }: Pick<AnswerInput, "picks" | "text">,
): PlainAnswer {
  if (request.type === "approval") {
    const { approval } = request;
    const { options, text: comment } = picks["decision"] ?? NOTHING;
    const offered = approvalQuestion(approval).options.map(({ id }) => id);
    const decision = options.find((id) => offered.includes(id));
    const feedback = comment.trim();
    if (decision === undefined && !(feedback !== "" && approval.supportsFeedback))
      return { type: "incomplete", message: "Обери, чи дозволити цю дію." };
    return {
      type: "approval",
      requestId: approval.requestId,
      decision: (decision ?? "decline") as "accept",
      ...(feedback !== "" && approval.supportsFeedback && (decision ?? "decline") === "decline"
        ? { feedback }
        : {}),
    };
  }
  if (request.type === "input") {
    const { questions } = request.input;
    const drafts: Record<string, PendingUserInputDraftAnswer> = {};
    for (const question of questions) {
      const pick = picks[question.id];
      if (pick === undefined) continue;
      const comment = pick.text.trim();
      const chosen = question.options
        .filter(({ value, label }) => pick.options.includes(value ?? label))
        .map(({ label }) => label);
      // T3 takes a choice or own words; with both, the words carry the choice.
      drafts[question.id] = {
        selectedOptionValues: pick.options,
        customAnswer: comment === "" ? "" : [...chosen, comment].join(". "),
      };
    }
    const answers = buildPendingUserInputAnswers(questions, drafts);
    return answers === null
      ? { type: "incomplete", message: "Дай відповідь на кожне питання." }
      : { type: "input", requestId: request.input.requestId, answers };
  }
  const { options, text: comment } = picks[ANSWER] ?? NOTHING;
  const draft: DecisionDraft = { selectedOptionIds: options, customText: comment || text };
  return { type: "message", text: formatDecisionReplyText(shownDecision(item), draft) };
}
