import { CommandId, type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { highlightQuestions } from "./highlightQuestions.ts";
import { QUESTION_CARD_HEIGHT, type QuestionCard, renderQuestionCard } from "./questionCard.ts";

export class QuestionCardError extends Schema.TaggedError<QuestionCardError>()(
  "QuestionCardError",
  {
    threadId: Schema.String,
    step: Schema.Literals(["read", "store", "show"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not ${this.step} the question card of thread ${this.threadId}.`;
  }
}

export type ShownCard =
  | { readonly shown: true; readonly attachmentId: string }
  | {
      readonly shown: false;
      readonly reason:
        | "thread_not_found"
        | "thread_archived"
        | "thread_moved"
        | "thread_not_listed"
        | "not_waiting";
    };

export class QuestionCards extends Context.Service<
  QuestionCards,
  {
    /**
     * Puts a question before the reader in a thread, with no agent run. A settled or snoozed
     * thread wakes, as it does for a message.
     */
    readonly show: (
      threadId: ThreadId,
      card: QuestionCard,
    ) => Effect.Effect<ShownCard, QuestionCardError>;
  }
>()("t3/cosmos/QuestionCards") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const htmlRender = yield* HtmlRender.HtmlRender;

  const show = Effect.fn("QuestionCards.show")(function* (threadId: ThreadId, card: QuestionCard) {
    const failed = (step: QuestionCardError["step"]) => (cause: unknown) =>
      new QuestionCardError({ threadId, step, cause });
    const readShell = threads.getThreadShell(threadId).pipe(Effect.mapError(failed("read")));
    const target = yield* readShell;
    if (target === null || target.deletedAt !== null)
      return { shown: false, reason: "thread_not_found" } as const;
    if (target.archivedAt !== null) return { shown: false, reason: "thread_archived" } as const;
    if (target.handoff?.state === "departed")
      return { shown: false, reason: "thread_moved" } as const;
    // Highlight mode leaves out a thread that speaks to its parent.
    if (!isListedThreadLineage(target.lineage))
      return { shown: false, reason: "thread_not_listed" } as const;

    const { html, text, title } = renderQuestionCard(card);
    const page = yield* htmlRender
      .publish({
        html,
        threadId,
        title,
        height: QUESTION_CARD_HEIGHT,
        localImages: false,
        drawnHere: { text },
      })
      .pipe(Effect.mapError(failed("store")));
    yield* threads
      .dispatch({
        type: "thread.page.show",
        commandId: CommandId.make(`page-show:${page.attachmentId}`),
        threadId,
        turnItemId: TurnItemId.make(`turn-item:page:${page.attachmentId}`),
        title: page.title,
        htmlRender: page,
      })
      .pipe(Effect.mapError(failed("show")));

    const shell = yield* readShell;
    const waits =
      shell !== null &&
      highlightQuestions(shell, yield* Clock.currentTimeMillis).some(
        ({ id }) => id === page.attachmentId,
      );
    return waits
      ? ({ shown: true, attachmentId: page.attachmentId } as const)
      : ({ shown: false, reason: "not_waiting" } as const);
  });

  return QuestionCards.of({ show });
});

export const layer = Layer.effect(QuestionCards, make);
