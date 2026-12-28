import type {
  CosmosOpenWorkItem,
  CosmosPromise,
  CosmosWaitingCard,
} from "@t3tools/contracts/cosmosConsole";

/**
 * The one rule for sounds and notifications on every device: they mean that a new card waits for
 * the reader. The app rings for what joins Highlight mode; the server tells the phone the same.
 */
export type RingingCard = Pick<CosmosWaitingCard, "id" | "name" | "kind" | "title" | "createdAt">;

export const isQuestion = ({ kind }: Pick<CosmosWaitingCard, "kind">) =>
  kind === "urgent" || kind === "decision";

/** What makes a card new. A result shown again under its name is not, nor is the same question. */
export const cardRingKey = (card: RingingCard) =>
  `${card.name ?? card.id}${isQuestion(card) ? `\n${card.title}` : ""}`;

export interface HeardCards {
  /** Ring keys of the cards that waited at the last look. */
  readonly keys: ReadonlySet<string>;
  /** Cards from before then do not ring, also when an unsettled thread brings them back. */
  readonly through: string;
}

/** The cards of a thread that nothing has rung for yet, and what to remember after this look. */
export function newCards(
  cards: ReadonlyArray<RingingCard>,
  heard: HeardCards,
): { readonly fresh: ReadonlyArray<RingingCard>; readonly heard: HeardCards } {
  const fresh = cards.filter(
    (card) => card.createdAt > heard.through && !heard.keys.has(cardRingKey(card)),
  );
  return {
    fresh,
    heard: {
      keys: new Set(cards.map(cardRingKey)),
      through: cards.reduce(
        (latest, { createdAt }) => (createdAt > latest ? createdAt : latest),
        heard.through,
      ),
    },
  };
}

/** T3 starts many a failed run again by itself within this time, so its failure is no news yet. */
export const FAILURE_GRACE_MS = 30_000;

/** The agent said it would come back, and its time passed with nothing to show. */
export const hasGoneSilent = (
  thread: {
    readonly promise?: CosmosPromise | null | undefined;
    readonly working: boolean;
  },
  nowMs: number,
) => thread.promise != null && Date.parse(thread.promise.dueAt) <= nowMs && !thread.working;

/** Work the thread sent out that nobody answered, and that its agent did nothing about. Newest last. */
export const silentWork = (thread: {
  readonly openWork?: ReadonlyArray<CosmosOpenWorkItem> | undefined;
}) =>
  // The filter's own array, so the sort changes nothing of the thread.
  (thread.openWork ?? [])
    .filter((item) => item.silentAt !== undefined)
    .sort((a, b) => a.silentAt!.localeCompare(b.silentAt!));
