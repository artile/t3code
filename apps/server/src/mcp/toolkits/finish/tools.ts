import {
  EnvironmentId,
  ThreadId,
  RunId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as FinishTurn from "../../FinishTurn.ts";

const name = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,100}$/));
const text = Schema.optional(Schema.String);
const flag = Schema.optional(Schema.Boolean);
const lines = Schema.optional(Schema.Array(Schema.String));
const card = Schema.Struct({
  name: Schema.optional(name),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  kind: Schema.Literals(["ask", "result", "info", "warn", "err"]),
  urgent: flag,
  blocker: flag,
  ticket: Schema.optional(TrimmedNonEmptyString),
  verdict: text,
  body: text,
  ask: Schema.optional(TrimmedNonEmptyString),
  options: Schema.optional(
    Schema.Array(
      Schema.Struct({
        label: TrimmedNonEmptyString.check(Schema.isPattern(/^[^\r\n]+$/)),
        why: text,
        recommended: flag,
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
  ),
  details: Schema.optional(
    Schema.Array(Schema.Struct({ heading: Schema.String, body: Schema.String })),
  ),
  tables: lines,
  status: lines,
  closes: Schema.optional(Schema.Array(name)),
  open: flag,
});
export type FinishCard = typeof card.Type;
const parameters = Schema.Union([
  Schema.Struct({
    to: Schema.Literal("user"),
    card: Schema.optional(card),
    cards: Schema.optional(Schema.Array(card).check(Schema.isMinLength(1), Schema.isMaxLength(6))),
    htmlPath: Schema.optional(TrimmedNonEmptyString),
    settle: flag,
  }),
  Schema.Struct({
    to: Schema.Literal("orchestrator"),
    report: TrimmedNonEmptyString.check(Schema.isMaxLength(120000)),
    status: Schema.optional(Schema.Literals(["done", "blocked", "failed", "needs_user"])),
    targetThreadId: Schema.optional(ThreadId),
    environmentId: Schema.optional(EnvironmentId),
    ticket: Schema.optional(TrimmedNonEmptyString),
    settle: flag,
    data: Schema.optional(Schema.Json),
  }),
  Schema.Struct({
    to: Schema.Literal("none"),
    reason: Schema.Literals(["waiting_children", "waiting_external", "no_change", "settled"]),
    note: text,
    settle: flag,
  }),
]);
export type FinishInput = typeof parameters.Type;
const finish = Tool.make("t3_finish_turn", {
  description:
    "Finish this turn once. user: show card or cards (1–6), or htmlPath with full access. Never settle a user card. orchestrator: report to your parent or a thread awaiting your report. none: give a reason. Schedule a wake before waiting_external.",
  parameters,
  success: Schema.Struct({
    runId: RunId,
    recipient: Schema.String,
    cardIds: Schema.Array(Schema.String),
    delivered: Schema.optional(Schema.Boolean),
    reason: text,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    FinishTurn.FinishTurn,
  ],
})
  .annotate(Tool.Title, "Finish this turn")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);
export const FinishToolkit = Toolkit.make(finish);
