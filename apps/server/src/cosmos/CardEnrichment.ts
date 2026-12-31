import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CosmosWaitingCard } from "@t3tools/contracts/cosmosConsole";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface CardThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId?: string;
  readonly workspaceRoot?: string | undefined;
  readonly projectSlug?: string | undefined;
  readonly client?: string | undefined;
}

export type Enrich = (
  thread: CardThread,
  cards: readonly CosmosWaitingCard[],
) => CosmosWaitingCard[];

// Projection reads must not depend on the worker that dispatches card commands.
export class CardEnrichment extends Context.Service<
  CardEnrichment,
  {
    readonly prepare: Effect.Effect<Enrich>;
    readonly forgetThread: (id: ThreadId) => void;
  }
>()("t3/cosmos/CardEnrichment") {}
