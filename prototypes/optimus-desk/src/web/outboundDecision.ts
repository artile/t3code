// oxlint-disable effecttsgo/crypto-random-uuid, effecttsgo/global-fetch -- standalone Desk browser client
import type { AnswerInput, DeskCard } from "../shared/protocol.ts";

declare global {
  interface Window {
    __DESK_FLAGS__?: {
      readonly outboundDecisions?: boolean;
      readonly batchApprovals?: boolean;
    };
  }
}

export function isOutboundDecisionsEnabled(serverEnabled: unknown = false): boolean {
  if (serverEnabled === true || globalThis.window?.__DESK_FLAGS__?.outboundDecisions === true)
    return true;
  if (
    globalThis.document
      ?.querySelector('meta[name="desk-outbound-decisions"]')
      ?.getAttribute("content") === "1"
  )
    return true;
  try {
    return globalThis.localStorage?.getItem("desk:flag:outboundDecisions") === "1";
  } catch {
    return false;
  }
}

export async function loadOutboundDecisionsEnabled(): Promise<boolean> {
  if (isOutboundDecisionsEnabled()) return true;
  try {
    const response = await fetch("/api/features", {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) return isOutboundDecisionsEnabled((await response.json())?.outboundDecisions);
  } catch {
    // Older Workers may return the app shell for an unknown route.
  }
  return isOutboundDecisionsEnabled();
}

type CardIdentity = Pick<DeskCard, "name" | "cardId">;

export function resolveDecisionCardId(card: CardIdentity): string | undefined {
  // The bridge keeps the page name separately from the (often opaque) Cosmohub id.
  for (const value of [card.name, card.cardId]) {
    const match = /^(?:gate--)?(outbound(?:-failure)?~\S+)$/.exec(value ?? "");
    if (match) return match[1];
  }
  return undefined;
}

export const isOutboundDecisionCard = (card: CardIdentity) =>
  resolveDecisionCardId(card) !== undefined;

export interface OutboundDecision {
  readonly decisionCardId: string;
  readonly outcome: "approve" | "reject";
  readonly optionId?: string;
  readonly requestId: string;
}

function outcomeOf(value: string) {
  const label = value.trim().replace(/^✓\s*/, "").toLowerCase();
  if (["approve", "accept", "схвалити", "дозволити"].includes(label)) return "approve";
  if (["reject", "decline", "відхилити"].includes(label)) return "reject";
  return undefined;
}

export function hasDecisionOptions(card: Pick<DeskCard, "plain">): boolean {
  const questions = card.plain?.questions;
  if (questions?.length !== 1) return false;
  const outcomes = questions[0]!.options.map(({ id, label }) => outcomeOf(label) ?? outcomeOf(id));
  return outcomes.includes("approve") && outcomes.includes("reject");
}

export function mapAnswerToDecisionOutcome(
  card: CardIdentity & Partial<Pick<DeskCard, "plain">>,
  text: string,
  picks?: AnswerInput["picks"],
  requestId?: string,
): OutboundDecision | undefined {
  const decisionCardId = resolveDecisionCardId(card);
  if (!decisionCardId) return undefined;
  const selections = Object.values(picks ?? {});
  const options = selections.flatMap((pick) => pick.options);
  if (options.length > 1 || selections.some((pick) => pick.text.trim())) return undefined;
  const optionId = options[0];
  const option = card.plain?.questions.flatMap((q) => q.options).find((o) => o.id === optionId);
  const picked = outcomeOf(optionId ?? "");
  const labeled = outcomeOf(option?.label ?? "");
  const typed = outcomeOf(text);
  const outcome = picked ?? labeled ?? typed;
  if (!outcome || [picked, labeled, typed].some((value) => value && value !== outcome))
    return undefined;
  return {
    decisionCardId,
    outcome,
    ...(optionId ? { optionId } : {}),
    requestId: requestId ?? crypto.randomUUID(),
  };
}
