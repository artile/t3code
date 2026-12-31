import {
  BatchApprovalCard,
  type BatchResolution,
  buildApprovalBatches,
  formatBatchDecisionAnswer,
  say,
} from "@t3tools/optimus-desk-ui";
import { selectNextCard } from "@t3tools/shared/cardPriority";
import { useState } from "react";

import type { DeskCard } from "../shared/protocol.ts";
import { isBatchApprovalsEnabled } from "./batchApprovalFlag.ts";
import { setPicked } from "./desk.ts";
import { isResting } from "./keys.ts";
import { answerCard } from "./outbox.ts";

/** Answers the cards like the shown one together. Draws nothing while the flag is off. */
export function DeskBatchApproval(props: {
  readonly waiting: readonly DeskCard[];
  readonly shown: DeskCard;
  readonly now: number;
  /** The shown card was answered: `next` comes to the front. */
  readonly onMove: (next: DeskCard | null) => void;
}) {
  const { waiting, shown } = props;
  const [enabled] = useState(isBatchApprovalsEnabled);
  if (!enabled) return null;
  const batch = buildApprovalBatches(
    waiting.map(({ cardId, ...card }) => ({ ...card, hubCardId: cardId })),
    { enabled },
  ).batches.find(({ cards }) => cards.some((card) => card.key === shown.key));
  if (batch === undefined) return null;

  const resolve = ({ cards, outcome, scope, note }: BatchResolution) => {
    if (isResting()) return say("Картки щойно змінилися. Натисни ще раз.");
    const keys = new Set(cards.map((card) => card.key));
    const text = formatBatchDecisionAnswer(outcome, scope, note);
    const next = selectNextCard(
      waiting.filter((card) => !keys.has(card.key)),
      shown,
    );
    for (const card of waiting) {
      if (keys.has(card.key) && answerCard(card, text)) setPicked(card.key, false);
    }
    if (keys.has(shown.key)) props.onMove(next ?? null);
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
