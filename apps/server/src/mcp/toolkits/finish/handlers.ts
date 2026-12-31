import * as Effect from "effect/Effect";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as FinishTurn from "../../FinishTurn.ts";
import { FinishToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(FinishToolkit, {
  t3_finish_turn: McpToolAccess.finishesAsCaller((input) =>
    Effect.flatMap(FinishTurn.FinishTurn, (service) => service.record(input)),
  ),
});
