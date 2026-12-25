import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  CosmosDecisionFact,
  CosmosDecisionOption,
  CosmosDecisionPrompt,
  CosmosHighSignalNote,
  CosmosStatusLine,
} from "@t3tools/contracts/cosmosConsole";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadShells } from "../state/threads";

/** Kept for compatibility with existing tests; HQ polling is retired in favor of live T3 threads. */
export const DECISION_COUNT_POLL_MS = 5_000;

export function parseDecisionCount(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const open = (body as { readonly open?: unknown }).open;
  return typeof open === "number" && Number.isInteger(open) && open >= 0 ? open : null;
}

export function pickDecisionDeckHost(input: {
  readonly routeThread: ScopedThreadRef | null;
  readonly cosmosThreads: ReadonlyArray<
    ScopedThreadRef & { readonly updatedAt: string; readonly archivedAt: string | null }
  >;
}): ScopedThreadRef | null {
  if (input.routeThread !== null) return input.routeThread;
  let latest: (typeof input.cosmosThreads)[number] | null = null;
  for (const thread of input.cosmosThreads) {
    if (thread.archivedAt !== null) continue;
    if (latest === null || thread.updatedAt > latest.updatedAt) latest = thread;
  }
  return latest === null
    ? null
    : { environmentId: latest.environmentId, threadId: latest.threadId };
}

export type DecisionOverlayTab = "decisions" | "notes";

export interface DecisionDraft {
  readonly selectedOptionIds: ReadonlyArray<string>;
  readonly customText: string;
}

export interface LiveDecisionItem {
  readonly key: string;
  readonly decisionId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly roleLabel: string;
  readonly channel: string;
  readonly author: string | null;
  readonly trigger: string;
  readonly details: ReadonlyArray<string>;
  readonly statusLines: ReadonlyArray<CosmosStatusLine>;
  readonly facts: ReadonlyArray<CosmosDecisionFact>;
  readonly files: ReadonlyArray<string>;
  readonly proposal: string | null;
  readonly question: string;
  readonly options: ReadonlyArray<CosmosDecisionOption>;
  readonly createdAt: string;
  readonly source: "cosmos" | "runtime-request" | "proposed-plan";
  readonly thread: EnvironmentThreadShell;
}

export interface LiveHighSignalNote {
  readonly key: string;
  readonly noteId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly roleLabel: string;
  readonly kind: CosmosHighSignalNote["kind"];
  readonly title: string;
  readonly body: string;
  readonly details: ReadonlyArray<string>;
  readonly statusLines: ReadonlyArray<CosmosStatusLine>;
  readonly facts: ReadonlyArray<CosmosDecisionFact>;
  readonly files: ReadonlyArray<string>;
  readonly nextActions: ReadonlyArray<CosmosDecisionOption>;
  readonly createdAt: string;
  readonly thread: EnvironmentThreadShell;
}

export interface SuppressedNoiseItem {
  readonly threadTitle: string;
  readonly reason: string;
  readonly updatedAt: string;
}

export interface DecisionInboxSnapshot {
  readonly decisions: ReadonlyArray<LiveDecisionItem>;
  readonly notes: ReadonlyArray<LiveHighSignalNote>;
  readonly suppressedNoise: ReadonlyArray<SuppressedNoiseItem>;
}

const ACKED_NOTES_STORAGE_KEY = "t3code:cosmos-acked-notes";
const DISMISSED_DECISIONS_STORAGE_KEY = "t3code:cosmos-dismissed-decisions";
/** Stale fallback runtime-requests / plans older than 14 days are hidden as dead threads. */
const STALE_FALLBACK_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function loadStoredIdSet(storageKey: string): ReadonlySet<string> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
  } catch {
    return new Set();
  }
}

function saveStoredIdSet(storageKey: string, ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify([...ids].slice(-300)));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export const decisionOverlayOpenAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-decision-overlay-open"),
);

export const decisionOverlayTabAtom = Atom.make<DecisionOverlayTab>("decisions").pipe(
  Atom.keepAlive,
  Atom.withLabel("web-decision-overlay-tab"),
);

export const ackedNoteIdsAtom = Atom.make<ReadonlySet<string>>(
  loadStoredIdSet(ACKED_NOTES_STORAGE_KEY),
).pipe(Atom.keepAlive, Atom.withLabel("web-decision-acked-notes"));

export const dismissedDecisionKeysAtom = Atom.make<ReadonlySet<string>>(
  loadStoredIdSet(DISMISSED_DECISIONS_STORAGE_KEY),
).pipe(Atom.keepAlive, Atom.withLabel("web-decision-dismissed-keys"));

export const dispatchedDecisionKeysAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-decision-dispatched-keys"),
);

export const decisionDraftsAtom = Atom.make<ReadonlyMap<string, DecisionDraft>>(
  new Map<string, DecisionDraft>(),
).pipe(Atom.keepAlive, Atom.withLabel("web-decision-drafts"));

export function openDecisionOverlay(tab?: DecisionOverlayTab): void {
  if (tab !== undefined) {
    appAtomRegistry.set(decisionOverlayTabAtom, tab);
  }
  appAtomRegistry.set(decisionOverlayOpenAtom, true);
}

export function closeDecisionOverlay(): void {
  appAtomRegistry.set(decisionOverlayOpenAtom, false);
}

export function toggleDecisionOverlay(): void {
  const current = appAtomRegistry.get(decisionOverlayOpenAtom);
  if (!current) {
    const inbox = appAtomRegistry.get(decisionInboxAtom);
    const nextTab: DecisionOverlayTab =
      inbox.decisions.length === 0 && inbox.notes.length > 0 ? "notes" : "decisions";
    appAtomRegistry.set(decisionOverlayTabAtom, nextTab);
  }
  appAtomRegistry.set(decisionOverlayOpenAtom, !current);
}

export function acknowledgeNote(noteKey: string): void {
  appAtomRegistry.update(ackedNoteIdsAtom, (current) => {
    if (current.has(noteKey)) return current;
    const next = new Set(current);
    next.add(noteKey);
    saveStoredIdSet(ACKED_NOTES_STORAGE_KEY, next);
    return next;
  });
}

export function acknowledgeAllNotes(noteKeys: ReadonlyArray<string>): void {
  if (noteKeys.length === 0) return;
  appAtomRegistry.update(ackedNoteIdsAtom, (current) => {
    const next = new Set(current);
    for (const key of noteKeys) next.add(key);
    saveStoredIdSet(ACKED_NOTES_STORAGE_KEY, next);
    return next;
  });
}

export function dismissDecision(decisionKey: string): void {
  appAtomRegistry.update(dismissedDecisionKeysAtom, (current) => {
    if (current.has(decisionKey)) return current;
    const next = new Set(current);
    next.add(decisionKey);
    saveStoredIdSet(DISMISSED_DECISIONS_STORAGE_KEY, next);
    return next;
  });
}

export function markDecisionDispatched(decisionKey: string): void {
  appAtomRegistry.update(dispatchedDecisionKeysAtom, (current) => {
    const next = new Set(current);
    next.add(decisionKey);
    return next;
  });
  appAtomRegistry.update(decisionDraftsAtom, (current) => {
    if (!current.has(decisionKey)) return current;
    const next = new Map(current);
    next.delete(decisionKey);
    return next;
  });
}

export function updateDecisionDraft(
  decisionKey: string,
  updater: (draft: DecisionDraft) => DecisionDraft,
): void {
  appAtomRegistry.update(decisionDraftsAtom, (current) => {
    const existing = current.get(decisionKey) ?? { selectedOptionIds: [], customText: "" };
    const updated = updater(existing);
    const next = new Map(current);
    if (updated.selectedOptionIds.length === 0 && updated.customText.trim() === "") {
      next.delete(decisionKey);
    } else {
      next.set(decisionKey, updated);
    }
    return next;
  });
}

export function isDraftReady(draft: DecisionDraft | undefined): boolean {
  if (draft === undefined) return false;
  return draft.selectedOptionIds.length > 0 || draft.customText.trim().length > 0;
}

export function formatDecisionReplyText(
  decision: Pick<LiveDecisionItem, "question" | "options">,
  draft: DecisionDraft | undefined,
): string {
  const picked =
    draft === undefined
      ? []
      : decision.options.filter((opt) => draft.selectedOptionIds.includes(opt.id));
  const lines: string[] = [];
  for (const opt of picked) lines.push(`✓ ${opt.label}`);
  const custom = draft?.customText.trim() ?? "";
  if (custom.length > 0) {
    lines.push(picked.length > 0 ? `Коментар: ${custom}` : custom);
  }
  if (lines.length === 0) {
    const fallback = decision.options.find((opt) => opt.recommended) ?? decision.options[0];
    if (fallback !== undefined) {
      lines.push(`✓ ${fallback.label}`);
    } else {
      lines.push("Підтверджено");
    }
  }
  return lines.join("\n");
}

function toIsoString(value: DateTime.Utc | string | null | undefined, fallback: string): string {
  if (value == null) return fallback;
  return typeof value === "string" ? value : DateTime.formatIso(value);
}

function roleBadgeFor(thread: EnvironmentThreadShell): string {
  const role = thread.source?.cosmos?.role;
  if (role) {
    if (role.startsWith("coop@")) return `coop ${role.slice(5)}`;
    return role;
  }
  return thread.title;
}

function decisionFromCosmos(
  thread: EnvironmentThreadShell,
  prompt: CosmosDecisionPrompt,
): LiveDecisionItem {
  const cosmos = thread.source?.cosmos;
  return {
    key: `${thread.environmentId}:${thread.id}:${prompt.id}`,
    decisionId: prompt.id,
    environmentId: thread.environmentId,
    threadId: thread.id,
    threadTitle: thread.title,
    roleLabel: roleBadgeFor(thread),
    channel: prompt.channel ?? cosmos?.chatPost?.channel ?? "T3",
    author: prompt.author ?? cosmos?.chatPost?.author ?? null,
    trigger: prompt.trigger,
    details: prompt.details ?? [],
    statusLines: prompt.statusLines ?? [],
    facts: prompt.facts ?? [],
    files: prompt.files ?? [],
    proposal: prompt.proposal ?? null,
    question: prompt.question,
    options: prompt.options,
    createdAt: prompt.createdAt,
    source: "cosmos",
    thread,
  };
}

function toEpochMs(value: DateTime.Utc | string | null | undefined): number | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return DateTime.toEpochMillis(value);
}

function cleanVisibleText(text: string | null | undefined): string | null {
  const trimmed = (text ?? "").trim();
  if (trimmed.length === 0 || trimmed === "↑") return null;
  return trimmed;
}

function isThreadSettled(thread: EnvironmentThreadShell): boolean {
  const src = thread.source;
  if (src == null) return false;
  if (src.settledOverride === "settled") return true;
  if (src.settledOverride === "active") return false;
  const settledMs = toEpochMs(src.settledAt);
  if (settledMs === null) return false;
  const unsettledMs = toEpochMs(src.unsettledAt);
  return unsettledMs === null || settledMs >= unsettledMs;
}

function isThreadSnoozed(thread: EnvironmentThreadShell, nowMs: number): boolean {
  const untilMs = toEpochMs(thread.source?.snoozedUntil);
  return untilMs !== null && untilMs > nowMs;
}

function isThreadActivelyRunning(thread: EnvironmentThreadShell): boolean {
  const src = thread.source;
  if (src == null) return false;
  return (
    src.activeRunId != null ||
    src.status === "running" ||
    src.status === "starting" ||
    src.status === "preparing"
  );
}

function userRepliedAfter(thread: EnvironmentThreadShell, referenceIso: string): boolean {
  const refMs = Date.parse(referenceIso);
  if (Number.isNaN(refMs)) return false;
  const src = thread.source;
  const authoredMs = toEpochMs(src?.latestUserAuthoredMessageAt);
  if (authoredMs !== null && authoredMs > refMs) return true;
  const userMsgMs = toEpochMs(src?.latestUserMessageAt);
  if (userMsgMs !== null && userMsgMs > refMs) return true;
  const completedMs = toEpochMs(src?.latestRunCompletedAt);
  if (completedMs !== null && authoredMs !== null && authoredMs > completedMs) return true;
  return false;
}

function isStaleFallback(createdAtIso: string, nowMs: number): boolean {
  const createdMs = Date.parse(createdAtIso);
  if (Number.isNaN(createdMs)) return false;
  return nowMs - createdMs > STALE_FALLBACK_MAX_AGE_MS;
}

function fallbackWaitingDecision(
  thread: EnvironmentThreadShell,
  nowMs: number,
): LiveDecisionItem | null {
  const src = thread.source;
  const req = src?.pendingRuntimeRequest;
  if (req != null) {
    const createdAt = toIsoString(req.createdAt, thread.updatedAt);
    if (isStaleFallback(createdAt, nowMs) || userRepliedAfter(thread, createdAt)) {
      return null;
    }
    return {
      key: `${thread.environmentId}:${thread.id}:req:${req.id}`,
      decisionId: req.id,
      environmentId: thread.environmentId,
      threadId: thread.id,
      threadTitle: thread.title,
      roleLabel: roleBadgeFor(thread),
      channel: src.cosmos?.chatPost?.channel ?? "T3",
      author: src.cosmos?.chatPost?.author ?? null,
      trigger:
        cleanVisibleText(src.latestVisibleMessage?.text) ??
        src.cosmos?.waitingFor ??
        "Агент чекає підтвердження для продовження роботи.",
      details: [],
      statusLines: [],
      facts: [],
      files: [],
      proposal: null,
      question: "Підтвердити запит агента?",
      options: [
        {
          id: "approve",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- sent verbatim as agent reply text
          label: "Підтвердити і продовжити",
          why: "Розблоковує поточний run у треді",
          recommended: true,
        },
        {
          id: "stop",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- sent verbatim as agent reply text
          label: "Зупинити й уточнити деталі",
          why: "Поверне контроль агенту без виконання дії",
        },
      ],
      createdAt,
      source: "runtime-request",
      thread,
    };
  }
  if (thread.hasActionableProposedPlan && !isThreadActivelyRunning(thread)) {
    const createdAt = toIsoString(src?.latestRunCompletedAt, thread.updatedAt);
    if (isStaleFallback(createdAt, nowMs) || userRepliedAfter(thread, createdAt)) {
      return null;
    }
    return {
      key: `${thread.environmentId}:${thread.id}:plan:${src?.latestRunId ?? thread.updatedAt}`,
      decisionId: `plan:${src?.latestRunId ?? thread.updatedAt}`,
      environmentId: thread.environmentId,
      threadId: thread.id,
      threadTitle: thread.title,
      roleLabel: roleBadgeFor(thread),
      channel: "Plan",
      author: null,
      trigger:
        cleanVisibleText(src?.latestVisibleMessage?.text) ??
        "Агент підготував план і чекає схвалення.",
      details: [],
      statusLines: [],
      facts: [],
      files: [],
      proposal: null,
      question: "Схвалити план та перейти до реалізації?",
      options: [
        {
          id: "implement",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- sent verbatim as agent reply text
          label: "Схвалити план і виконати",
          why: "Переводить тред до імплементації",
          recommended: true,
        },
      ],
      createdAt,
      source: "proposed-plan",
      thread,
    };
  }
  return null;
}

export function buildDecisionInbox(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  ackedNotes: ReadonlySet<string>,
  dispatchedKeys: ReadonlySet<string>,
  dismissedKeys: ReadonlySet<string> = new Set(),
  nowMs: number = Date.now(),
): DecisionInboxSnapshot {
  const decisions: LiveDecisionItem[] = [];
  const notes: LiveHighSignalNote[] = [];
  const suppressedNoise: SuppressedNoiseItem[] = [];

  for (const thread of threads) {
    if (thread.archivedAt != null || thread.deletedAt != null) continue;
    if (isThreadSettled(thread) || isThreadSnoozed(thread, nowMs)) continue;
    const src = thread.source;
    const cosmos = src?.cosmos;
    const running = isThreadActivelyRunning(thread);

    let matchedSignal = false;
    const cosmosDecision = src?.pendingDecision ?? cosmos?.decision;
    if (cosmosDecision != null) {
      const item = decisionFromCosmos(thread, cosmosDecision);
      const isRuntimeDecision = cosmosDecision.id.startsWith("req:");
      const answered =
        (!isRuntimeDecision && running) || userRepliedAfter(thread, cosmosDecision.createdAt);
      if (!answered && !dispatchedKeys.has(item.key) && !dismissedKeys.has(item.key)) {
        decisions.push(item);
        matchedSignal = true;
      }
    } else {
      const fallback = fallbackWaitingDecision(thread, nowMs);
      if (
        fallback !== null &&
        !dispatchedKeys.has(fallback.key) &&
        !dismissedKeys.has(fallback.key)
      ) {
        decisions.push(fallback);
        matchedSignal = true;
      }
    }

    const cosmosNote = src?.pendingNote ?? cosmos?.note;
    if (cosmosNote != null && !running && !userRepliedAfter(thread, cosmosNote.createdAt)) {
      const noteKey = `${thread.environmentId}:${thread.id}:${cosmosNote.id}`;
      if (!ackedNotes.has(noteKey)) {
        notes.push({
          key: noteKey,
          noteId: cosmosNote.id,
          environmentId: thread.environmentId,
          threadId: thread.id,
          threadTitle: thread.title,
          roleLabel: roleBadgeFor(thread),
          kind: cosmosNote.kind,
          title: cosmosNote.title,
          body: cosmosNote.body,
          details: cosmosNote.details ?? [],
          statusLines: cosmosNote.statusLines ?? [],
          facts: cosmosNote.facts ?? [],
          files: cosmosNote.files ?? [],
          nextActions: cosmosNote.nextActions ?? [],
          createdAt: cosmosNote.createdAt,
          thread,
        });
        matchedSignal = true;
      }
    }

    if (!matchedSignal) {
      if (src?.latestRunQuiet) {
        suppressedNoise.push({
          threadTitle: roleBadgeFor(thread),
          reason: "тихий cron / без відповіді",
          updatedAt: thread.updatedAt,
        });
      } else if (src?.latestRunBackgroundWake) {
        suppressedNoise.push({
          threadTitle: roleBadgeFor(thread),
          reason: "фоновий heartbeat / wake",
          updatedAt: thread.updatedAt,
        });
      } else if (cosmos !== undefined) {
        suppressedNoise.push({
          threadTitle: `${roleBadgeFor(thread)} · ${thread.title}`,
          reason: src?.status === "running" ? "в роботі (не блокує)" : "звичайний хід без питання",
          updatedAt: thread.updatedAt,
        });
      }
    }
  }

  decisions.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return { decisions, notes, suppressedNoise };
}

function truncateOverlayText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

function parsePlanMarkdownForOverlay(markdown: string): {
  readonly trigger: string;
  readonly details: ReadonlyArray<string>;
  readonly proposal: string;
} {
  const normalized = markdown.replace(/\r\n/g, "\n").trim();
  const lines = normalized.split("\n");
  let firstHeading = "";
  const introLines: string[] = [];
  const details: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) {
      if (introLines.length > 0) break;
      continue;
    }
    if (line.startsWith("#")) {
      const heading = line.replace(/^#+\s*/, "").trim();
      if (firstHeading.length === 0) {
        firstHeading = heading;
      } else if (details.length < 6) {
        details.push(heading);
      }
      continue;
    }
    if (/^([-*]|\d+[.)])\s+/.test(line)) {
      if (details.length < 6) {
        details.push(truncateOverlayText(line.replace(/^([-*]|\d+[.)])\s+/, "").trim(), 160));
      }
      continue;
    }
    if (introLines.length < 3) {
      introLines.push(line);
    }
  }

  if (details.length < 6) {
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/^#{2,3}\s+/.test(line)) {
        const heading = line.replace(/^#+\s*/, "").trim();
        if (heading.length > 0 && heading !== firstHeading && !details.includes(heading)) {
          details.push(heading);
        }
      } else if (/^(\d+[.)]|[-*])\s+/.test(line) && details.length < 6) {
        const bullet = truncateOverlayText(line.replace(/^(\d+[.)]|[-*])\s+/, "").trim(), 160);
        if (bullet.length > 0 && !details.includes(bullet)) {
          details.push(bullet);
        }
      }
      if (details.length >= 6) break;
    }
  }

  return {
    trigger: truncateOverlayText(introLines.join(" ") || firstHeading, 500),
    details,
    proposal: truncateOverlayText(normalized, 3200),
  };
}

/**
 * Hydrates a fallback Decision card (from any remote environment, even older servers whose shell
 * doesn't carry `pendingDecision`) with real plan markdown, user_input_request questions/options,
 * approval prompts, and assistant context from the loaded thread projection.
 */
export function hydrateDecisionFromProjection(
  decision: LiveDecisionItem,
  projection: OrchestrationV2ThreadProjection | null | undefined,
): LiveDecisionItem {
  if (projection == null || decision.source === "cosmos") return decision;

  const lastAssistantText =
    [...projection.messages]
      .reverse()
      .map((msg) => (msg.role === "assistant" ? cleanVisibleText(msg.text) : null))
      .find((text): text is string => text !== null) ?? null;

  if (decision.source === "proposed-plan") {
    const activePlan =
      [...projection.plans]
        .reverse()
        .find((plan) => plan.kind === "proposed_plan" && plan.status === "active") ??
      [...projection.plans].reverse().find((plan) => plan.kind === "proposed_plan");
    const planItem = [...projection.turnItems]
      .reverse()
      .find((item) => item.type === "proposed_plan");
    const markdown =
      activePlan?.kind === "proposed_plan" && activePlan.markdown.trim().length > 0
        ? activePlan.markdown
        : planItem?.type === "proposed_plan"
          ? planItem.markdown
          : "";
    if (markdown.trim().length > 0) {
      const parsed = parsePlanMarkdownForOverlay(markdown);
      return {
        ...decision,
        trigger: parsed.trigger || lastAssistantText || decision.trigger,
        details: parsed.details.length > 0 ? parsed.details : decision.details,
        proposal: parsed.proposal,
        options: [
          {
            id: "implement",
            // oxlint-disable-next-line t3code/no-untranslated-copy -- sent verbatim as agent reply text
            label: "Схвалити план і виконати",
            why: "Переводить тред до імплементації за цим планом",
            recommended: true,
          },
          {
            id: "revise",
            // oxlint-disable-next-line t3code/no-untranslated-copy -- sent verbatim as agent reply text
            label: "Уточнити план перед виконанням",
            why: "Додай правки в поле нижче або відкрий тред",
          },
        ],
      };
    }
    if (lastAssistantText !== null) {
      return { ...decision, trigger: truncateOverlayText(lastAssistantText, 700) };
    }
    return decision;
  }

  if (decision.source === "runtime-request") {
    const reqItem =
      [...projection.turnItems]
        .reverse()
        .find(
          (item) =>
            (item.type === "user_input_request" || item.type === "approval_request") &&
            item.requestId === decision.decisionId,
        ) ??
      [...projection.turnItems]
        .reverse()
        .find((item) => item.type === "user_input_request" || item.type === "approval_request");

    if (reqItem?.type === "user_input_request") {
      const firstQ = reqItem.questions[0];
      if (firstQ !== undefined) {
        const extraQuestions = reqItem.questions
          .slice(1)
          .map((q) => `${q.header}: ${q.question}`)
          .slice(0, 4);
        const options: CosmosDecisionOption[] = firstQ.options.map((opt, idx) => {
          const isRecommended =
            /\(recommended\)|рекомендовано/i.test(opt.label) ||
            (idx === 0 &&
              !firstQ.options.some((o) => /\(recommended\)|рекомендовано/i.test(o.label)));
          return {
            id: `req-opt-${idx + 1}`,
            label: opt.label.replace(/^\(Recommended\)\s*/i, "").trim() || opt.label,
            ...(opt.description.trim().length > 0 ? { why: opt.description.trim() } : {}),
            ...(isRecommended ? { recommended: true } : {}),
          };
        });
        return {
          ...decision,
          author: firstQ.header.trim() || decision.author,
          trigger: truncateOverlayText(lastAssistantText || firstQ.question, 700),
          details: extraQuestions,
          question: firstQ.question.trim() || firstQ.header.trim(),
          options: options.length > 0 ? options : decision.options,
        };
      }
    }

    if (reqItem?.type === "approval_request") {
      const promptText = (reqItem.prompt ?? "").trim();
      const reasonText = (reqItem.reason ?? "").trim();
      const trigger = reasonText || lastAssistantText || promptText || decision.trigger;
      const proposal = promptText.length > 0 && promptText !== trigger ? promptText : null;
      const mappedOptions: CosmosDecisionOption[] = (reqItem.options ?? []).map((opt, idx) => ({
        id: opt.decision || `approval-${idx + 1}`,
        label: opt.label,
        ...(opt.warning ? { why: opt.warning } : {}),
        ...(idx === 0 ? { recommended: true } : {}),
      }));
      return {
        ...decision,
        channel: reqItem.appName ?? reqItem.requestKind,
        trigger: truncateOverlayText(trigger, 700),
        proposal: proposal !== null ? truncateOverlayText(proposal, 1500) : null,
        question: promptText || decision.question,
        options: mappedOptions.length > 0 ? mappedOptions : decision.options,
      };
    }

    if (lastAssistantText !== null) {
      return { ...decision, trigger: truncateOverlayText(lastAssistantText, 700) };
    }
  }

  return decision;
}

/**
 * Live zero-HQ Decision & High-Signal Notes inbox derived directly from T3 thread shells.
 * Low-signal runs (quiet, background wakes, ordinary done turns without a note/decision) are filtered out.
 */
export const decisionInboxAtom = Atom.make((get): DecisionInboxSnapshot =>
  buildDecisionInbox(
    get(environmentThreadShells.threadShellsAtom),
    get(ackedNoteIdsAtom),
    get(dispatchedDecisionKeysAtom),
    get(dismissedDecisionKeysAtom),
  ),
).pipe(Atom.withLabel("web-decision-inbox"));

/** Publishes minimal un-acked counts to the desktop shell (Electron Notch HUD) or proto host. */
export function publishNotchHudCounts(input: {
  readonly decisions: number;
  readonly notes: number;
}): void {
  if (typeof window === "undefined") return;
  try {
    void window.desktopBridge?.updateNotchHud?.({
      decisions: input.decisions,
      notes: input.notes,
    });
  } catch {
    // Desktop bridge unavailable or older preload.
  }
  try {
    if (window.parent !== window) {
      window.parent.postMessage(
        { type: "t3:notch-hud", decisions: input.decisions, notes: input.notes },
        "*",
      );
    }
  } catch {
    // Cross-origin parent frames ignore postMessage silently.
  }
}

export function formatWaitingAge(isoTime: string, now: number | string = Date.now()): string {
  const nowMs = typeof now === "number" ? now : Date.parse(now);
  const diffSec = Math.max(0, Math.floor((nowMs - Date.parse(isoTime)) / 1000));
  if (Number.isNaN(diffSec) || diffSec < 60) return "<1m";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
