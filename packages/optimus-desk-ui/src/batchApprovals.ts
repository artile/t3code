import { isLinkApprovalCard } from "@t3tools/shared/cardSignature";

import type { DeskCard } from "./types.ts";

export type DeskApprovalScope = "once" | "task" | "project" | "always";
export type DeskApprovalOutcome = "approve" | "reject";

/** Narrowest first. */
export const DESK_APPROVAL_SCOPES: readonly DeskApprovalScope[] = [
  "once",
  "task",
  "project",
  "always",
];

export const DESK_APPROVAL_SCOPE_LABEL: Readonly<Record<DeskApprovalScope, string>> = {
  once: "Лише цей раз",
  task: "Для цієї задачі",
  project: "Для цього проєкту",
  always: "Постійний мандат",
};

export interface DeskApprovalBatch {
  readonly batchKey: string;
  readonly label: string;
  /** In queue order, two or more. */
  readonly cards: readonly DeskCard[];
  /** Narrowest first: what every card of the batch offers. */
  readonly availableScopes: readonly DeskApprovalScope[];
  /** False when a yes with a comment would not count as a yes. */
  readonly approveTakesNote: boolean;
}

export interface DeskApprovalBatches {
  readonly batches: readonly DeskApprovalBatch[];
  readonly ungrouped: readonly DeskCard[];
}

/** PolicyGate lets a message go only on a bare yes, and takes any other word as an edit. */
const isGate = (card: DeskCard) => card.name?.startsWith("gate--") === true;

const OUTBOUND_FAILURE = /^(?:gate--)?outbound-failure~/;
const OUTBOUND = /^(?:gate--)?outbound~([^~]+)~./;
const GATE = /^gate--([^~]+)~./;

/** Null: the card is answered on its own. */
export function batchApprovalKeyOf(card: DeskCard): string | null {
  if (card.kind !== "decision" && card.kind !== "blocker") return null;
  const name = card.name ?? "";
  // Its page sends a key that proves the click, so no other place can answer it.
  if (isLinkApprovalCard(name)) return null;
  // Failure notifications must never be batched with approvals or with each other.
  if (OUTBOUND_FAILURE.test(name)) return null;
  const env = card.environmentId;
  const group = card.batchGroup?.trim();
  if (group) return `explicit:${env}:${group}`;
  const coop = OUTBOUND.exec(name)?.[1];
  if (coop !== undefined) return `outbound:${env}:${coop}`;
  const gate = GATE.exec(name)?.[1];
  return gate === undefined ? null : `gate:${env}:${gate}`;
}

function labelOf(batchKey: string): string {
  const first = batchKey.indexOf(":");
  const second = batchKey.indexOf(":", first + 1);
  const group = second === -1 ? batchKey.slice(first + 1) : batchKey.slice(second + 1);
  switch (batchKey.slice(0, first)) {
    case "outbound":
      return `Вихідні повідомлення: ${group}`;
    case "gate":
      return `PolicyGate: ${group}`;
    default:
      return group;
  }
}

/** A plain yes counts once; PolicyGate cards stay single-use regardless of metadata. */
const offers = (card: DeskCard, scope: DeskApprovalScope) =>
  scope === "once" ||
  (!isGate(card) && (card.allowScopes === undefined || card.allowScopes.includes(scope)));

export function buildApprovalBatches(
  cards: readonly DeskCard[],
  options: { readonly enabled: boolean },
): DeskApprovalBatches {
  if (!options.enabled) return { batches: [], ungrouped: cards };
  const groups = new Map<string, DeskCard[]>();
  for (const card of cards) {
    const key = batchApprovalKeyOf(card);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(card);
    else groups.set(key, [card]);
  }
  const batches = [...groups]
    .filter(([, group]) => group.length > 1)
    .map(([batchKey, group]) => ({
      batchKey,
      label: labelOf(batchKey),
      cards: group,
      availableScopes: DESK_APPROVAL_SCOPES.filter((scope) =>
        group.every((card) => offers(card, scope)),
      ),
      approveTakesNote: !group.some(isGate),
    }));
  const batched = new Set(batches.flatMap((batch) => batch.cards));
  return { batches, ungrouped: cards.filter((card) => !batched.has(card)) };
}

/**
 * The answer each card of the batch gets. A yes for one time is the same bare yes that a single card
 * sends; only a wider yes names its scope. A no has no scope.
 */
export function formatBatchDecisionAnswer(
  outcome: DeskApprovalOutcome,
  scope: DeskApprovalScope,
  note?: string,
): string {
  const words = note?.trim() ?? "";
  return [
    outcome === "approve" ? "✓ Так" : "✓ Ні",
    ...(outcome === "approve" && scope !== "once"
      ? [`Дозвіл: ${DESK_APPROVAL_SCOPE_LABEL[scope]} (${scope})`]
      : []),
    ...(words === "" ? [] : [`Коментар: ${words}`]),
  ].join("\n");
}
