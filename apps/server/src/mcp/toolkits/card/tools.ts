import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import { hidesNothing } from "../../../cosmos/questionCard.ts";
import * as QuestionCards from "../../../cosmos/QuestionCards.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const text = (limit: number) =>
  Schema.String.check(
    // More than spaces and control characters, which the card leaves out.
    Schema.isPattern(/[^\s\u0000-\u001f\u007f-\u009f]/),
    Schema.isMaxLength(limit),
  );

const oneOpenLine = Schema.makeFilter(
  (label: string) => !/[\n\t]/.test(label) && hidesNothing(label),
  {
    expected: "one line without characters that show nothing or turn the direction of the text",
  },
);

const CardShowTool = Tool.make("card_show", {
  description:
    "Put a question card before the reader in a thread, with no agent run. It waits in Highlight mode until the reader answers. The answer is the reader's message in that thread: `✓ <label>`, an optional comment, and a last line with the card's `name`. The same `name` again replaces the card. A settled or snoozed thread wakes. `shown: false` gives the reason.",
  parameters: Schema.Struct({
    threadId: ThreadId,
    environmentId: OrchestratorMcpEnvironmentTarget,
    name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/)),
    title: text(200),
    question: text(1000),
    context: Schema.String.check(Schema.isMaxLength(50_000)).annotate({
      description:
        "Plain text, shown exactly as written. Characters that show nothing appear as their code.",
    }),
    options: Schema.Array(
      Schema.Struct({
        // The answer repeats it, so a second line in it could sign for another card.
        label: text(200).check(oneOpenLine),
        why: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
      }),
    ).check(Schema.isMaxLength(8)),
    urgent: Schema.optional(Schema.Boolean),
    blocker: Schema.optional(Schema.Boolean),
    ticketId: Schema.optional(text(100).check(oneOpenLine)),
    image: Schema.optional(
      Schema.Struct({
        mimeType: Schema.Literals(["image/png", "image/jpeg", "image/webp", "image/gif"]),
        base64: Schema.String,
        name: text(200),
      }),
    ).annotate({ description: "Shown under the text. At most 3 MB before base64." }),
  }),
  success: Schema.Struct({
    shown: Schema.Boolean,
    attachmentId: Schema.optional(Schema.String),
    image: Schema.optional(Schema.Boolean),
    reason: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    QuestionCards.QuestionCards,
  ],
})
  .annotate(Tool.Title, "Show a question card")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  // An agent asks with a page of its own (`html_render`), so its context does not pay for this.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

export const CardToolkit = Toolkit.make(CardShowTool);
