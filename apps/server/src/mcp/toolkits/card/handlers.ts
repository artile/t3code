import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";

import { isReservedCardName } from "../../../cosmos/questionCard.ts";
import * as QuestionCards from "../../../cosmos/QuestionCards.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CardToolkit } from "./tools.ts";

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

const readImage = Effect.fn("CardToolkit.readImage")(function* (image: {
  readonly mimeType: string;
  readonly base64: string;
  readonly name: string;
}) {
  const refuse = (message: string) =>
    new OrchestratorMcpFailure({ code: "invalid_request", message });
  const bytes = yield* Effect.fromResult(Base64.decode(image.base64)).pipe(
    Effect.mapError(() => refuse("The image is not valid base64.")),
  );
  if (bytes.byteLength > MAX_IMAGE_BYTES) return yield* refuse("The image is larger than 3 MB.");
  if (imageMimeTypeFromBytes(bytes) !== image.mimeType)
    return yield* refuse(`The bytes of the image are not ${image.mimeType}.`);
  return { mimeType: image.mimeType, name: image.name, bytes };
});

const handlers = {
  card_show: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    ({ threadId, urgent = false, image, ...card }) =>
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
        const shownImage = image === undefined ? undefined : yield* readImage(image);
        const cards = yield* QuestionCards.QuestionCards;
        const result = yield* cards
          .show(threadId, { ...card, urgent, image: shownImage })
          .pipe(
            Effect.mapError(
              ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
            ),
          );
        return result.shown && shownImage !== undefined ? { ...result, image: true } : result;
      }),
  ),
} satisfies McpToolAccess.Handlers<typeof CardToolkit.tools>;

export const layer = McpToolAccess.toLayer(CardToolkit, handlers);
