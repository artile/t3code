import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import { isReservedCardName } from "../../../cosmos/questionCard.ts";
import * as QuestionCards from "../../../cosmos/QuestionCards.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CardToolkit } from "./tools.ts";

const handlers = {
  card_show: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    ({ threadId, urgent = false, ...card }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        // Also for an agent that calls from a linked environment.
        if (
          isReservedCardName(card.name) &&
          McpInvocationContext.callerThread(scope) !== undefined
        ) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: `Cards named ${card.name} belong to Aplink. Use another name.`,
          });
        }
        const cards = yield* QuestionCards.QuestionCards;
        return yield* cards
          .show(threadId, { ...card, urgent })
          .pipe(
            Effect.mapError(
              ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
            ),
          );
      }),
  ),
} satisfies McpToolAccess.Handlers<typeof CardToolkit.tools>;

export const layer = McpToolAccess.toLayer(CardToolkit, handlers);
