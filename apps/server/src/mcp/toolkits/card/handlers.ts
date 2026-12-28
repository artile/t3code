import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { isLinkApprovalCard, isReservedCardName } from "@t3tools/shared/cardSignature";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";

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

const HOUR_MS = 60 * 60 * 1000;
const MAX_LINKED_CARDS_PER_HOUR = 30;
const shownByLink = new Map<string, ReadonlyArray<number>>();
/** Highlight reads a thread's newest pages only, so a flood of cards would hide the user's others. */
const fewPerHour = Effect.fn("CardToolkit.fewPerHour")(function* () {
  const { client } = yield* McpInvocationContext.McpInvocationContext;
  const nowMs = yield* Clock.currentTimeMillis;
  const key = client?.sessionId ?? "";
  const lately = (shownByLink.get(key) ?? []).filter((at) => at > nowMs - HOUR_MS);
  if (lately.length >= MAX_LINKED_CARDS_PER_HOUR)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `This linked environment showed ${MAX_LINKED_CARDS_PER_HOUR} cards in the last hour. Try again later.`,
    });
  shownByLink.set(key, [...lately, nowMs]);
  return "open" as const;
});

const handlers = {
  card_show: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    ({ threadId, urgent = false, image, ...card }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        // Also for an agent that calls from a linked environment. A yes for a link nobody but the
        // server itself may ask for.
        if (
          isLinkApprovalCard(card.name) ||
          (isReservedCardName(card.name) && McpInvocationContext.callerThread(scope) !== undefined)
        ) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: `Cards named ${card.name} belong to Aplink or to T3 Code. Use another name.`,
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
    // It starts no run, and it cannot draw a card of `LinkApprovals`.
    fewPerHour,
  ),
} satisfies McpToolAccess.Handlers<typeof CardToolkit.tools>;

export const layer = McpToolAccess.toLayer(CardToolkit, handlers);
