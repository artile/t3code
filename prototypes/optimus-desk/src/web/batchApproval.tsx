import {
  BatchApprovalCard,
  type BatchResolution,
} from "@t3tools/optimus-desk-ui/BatchApprovalCard";
import {
  buildApprovalBatches,
  formatBatchDecisionAnswer,
} from "@t3tools/optimus-desk-ui/batchApprovals";
import { useStore } from "@t3tools/optimus-desk-ui/store";
import { say } from "@t3tools/optimus-desk-ui/toast";
import { selectNextCard } from "@t3tools/shared/cardPriority";

import type { DeskCard } from "../shared/protocol.ts";
import { batchApprovalsStore } from "./batchApprovalFlag.ts";
import { setPicked } from "./desk.ts";
import { isResting } from "./keys.ts";
import { isOutboundDecisionCard } from "./outboundDecision.ts";
import { answerCard, outboundDecisionsStore } from "./outbox.ts";

/** Answers the cards like the shown one together. Draws nothing while the flag is off. */
export function DeskBatchApproval(props: {
  readonly waiting: readonly DeskCard[];
  readonly shown: DeskCard;
  readonly now: number;
  /** The shown card was answered: `next` comes to the front. */
  readonly onMove: (next: DeskCard | null) => void;
}) {
  const { waiting, shown } = props;
  const enabled = useStore(batchApprovalsStore);
  const decisionsEnabled = useStore(outboundDecisionsStore);
  if (!enabled) return null;
  const rawBatch = buildApprovalBatches(
    waiting.map(({ cardId, ...card }) => ({ ...card, hubCardId: cardId })),
    { enabled },
  ).batches.find(({ cards }) => cards.some((card) => card.key === shown.key));
  if (rawBatch === undefined) return null;

  // When routed to PolicyGate `/api/decisions`, outbound~ approvals accept bare approve/reject only.
  const rawBatchKeys = new Set(rawBatch.cards.map((card) => card.key));
  const usesOutboundDecisions =
    decisionsEnabled &&
    waiting.some((card) => rawBatchKeys.has(card.key) && isOutboundDecisionCard(card));
  const batch = usesOutboundDecisions
    ? { ...rawBatch, availableScopes: ["once"] as const, approveTakesNote: false }
    : rawBatch;

  const resolve = ({ cards, outcome, scope, note }: BatchResolution) => {
    if (isResting()) return say("Картки щойно змінилися. Натисни ще раз.");
    const keys = new Set(cards.map((card) => card.key));
    const plainText = formatBatchDecisionAnswer(outcome, scope, note);
    const decisionText = outcome === "approve" ? "Схвалити" : "Відхилити";
    const answered = new Set<string>();
    for (const card of waiting) {
      if (!keys.has(card.key)) continue;
      const text = decisionsEnabled && isOutboundDecisionCard(card) ? decisionText : plainText;
      if (answerCard(card, text)) {
        answered.add(card.key);
        setPicked(card.key, false);
      }
    }
    if (answered.has(shown.key)) {
      const next = selectNextCard(
        waiting.filter((card) => !answered.has(card.key)),
        shown,
      );
      props.onMove(next ?? null);
    }
  };

  return (
    <BatchApprovalCard
      key={batch.batchKey}
      batch={batch}
      now={props.now}
      onResolveBatch={resolve}
      className="mx-auto mb-4 w-full max-w-240"
    />
  );
}
