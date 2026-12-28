import { CommandId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { isHiddenBySnooze } from "../../../cosmos/highlightQuestions.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { isReadersMessage } from "../../../cosmos/waitingCards.ts";
import { dispatchFailure, loadCaller, unavailable } from "../../threadAccess.ts";
import { HtmlPreviewToolkit, HtmlRenderToolkit, type HtmlToolkit } from "./tools.ts";

const INVALID_PAGE_ERRORS = new Set([
  "HtmlRenderFileError",
  "HtmlRenderFileNotFoundError",
  "HtmlRenderFileTooLargeError",
  "HtmlRenderImagesNotFoundError",
  "HtmlRenderImageTooLargeError",
  "HtmlRenderPageTooLargeError",
  "HtmlRenderReservedNameError",
  "HtmlRenderViewportHeightError",
]);

const toFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "HtmlRenderLocalImagesDeniedError"
        ? "capability_denied"
        : INVALID_PAGE_ERRORS.has(error._tag)
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

// The server reads the file, and each local image the page names, for the caller, so only a thread
// that reads files without asking may pass a path or name a local image; a supervised thread
// passes the HTML and image data its provider already let it read.
const pageSource = Effect.fn("HtmlToolkit.pageSource")(function* (input: {
  readonly html?: string | undefined;
  readonly path?: string | undefined;
}) {
  const { limits } = yield* loadCaller();
  const localImages = limits.runtimeMode === "full-access";
  // Some models fill the unused html with a space and repeat the call when it is refused.
  const html = input.path !== undefined && input.html?.trim() === "" ? undefined : input.html;
  if (html !== undefined && input.path === undefined) {
    return { html, localImages };
  }
  if (input.path === undefined || html !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Pass exactly one of html or path.",
    });
  }
  if (!localImages) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Pass html instead of path: only full-access threads may pass a path.",
    });
  }
  return { path: input.path, localImages };
});

/**
 * A report on the way is noise for the reader: the thread woke by itself, its subagents still work,
 * and the card asks and warns of nothing. The reader's own turn is let through, since its card may
 * answer a question while other work goes on.
 */
const refuseReportOnTheWay = Effect.fn("HtmlToolkit.refuseReportOnTheWay")(function* (
  source: HtmlRender.HtmlRenderSource,
) {
  const { caller, threads } = yield* loadCaller();
  if (caller === undefined || caller.activeRunId === null) return;
  const subagentsWork =
    (caller.runningSubagentCount ?? 0) > 0 ||
    (caller.pendingBackgroundTasks ?? []).some((task) => task.kind === "subagent");
  if (!subagentsWork) return;
  const htmlRender = yield* HtmlRender.HtmlRender;
  if ((yield* htmlRender.readCard(source, "").pipe(Effect.mapError(toFailure)))?.kind !== "result")
    return;
  const { messages } = yield* threads
    .getThreadRecords(caller.id, ["messages"], {
      messageRunIds: [caller.activeRunId],
      messageRoles: ["user"],
    })
    .pipe(Effect.mapError(unavailable));
  if (messages.some(isReadersMessage)) return;
  return yield* new OrchestratorMcpFailure({
    code: "invalid_request",
    message:
      "Not shown: your subagents still work, and this card neither asks nor warns. Show no page now. End the turn with one line, `⏳ <what runs, when you come back>`, and show one card when all the work is done. A question (`--ask`) or a failure (`--warn`, `--err`) is shown at once.",
  });
});

/** A thread that sleeps is not in Highlight mode, so a question shown there would never be seen. */
const wakeForQuestion = Effect.fn("HtmlToolkit.wakeForQuestion")(function* (
  source: HtmlRender.HtmlRenderSource,
  { attachmentId, card, title: pageTitle }: HtmlRenderReference,
) {
  if (card?.asks === undefined) return;
  const { caller, threads } = yield* loadCaller();
  if (caller?.snoozedUntil == null) return;
  const htmlRender = yield* HtmlRender.HtmlRender;
  const shown = yield* htmlRender.readCard(source, pageTitle).pipe(Effect.mapError(toFailure));
  const question = { name: card.name, title: shown?.title ?? pageTitle };
  if (!isHiddenBySnooze(caller, question, yield* Clock.currentTimeMillis)) return;
  yield* threads
    .dispatch({
      type: "thread.unsnooze",
      commandId: CommandId.make(`page-wake:${attachmentId}`),
      threadId: caller.id,
      reason: "user",
    })
    .pipe(Effect.mapError(dispatchFailure));
});

const handlers = {
  // Local-file access limits this host browser to T3-launched agents.
  html_preview: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      const { png, ...preview } = yield* htmlRender
        .preview({
          ...source,
          threadId: scope.thread?.threadId,
          width: input.width,
          appearance: input.appearance,
        })
        .pipe(Effect.mapError(toFailure));
      return {
        ...preview,
        screenshot: {
          mimeType: "image/png" as const,
          data: png,
          width: preview.width,
          height: preview.capturedHeight,
        },
      };
    }),
  ),
  html_render: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "html_render");
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      yield* refuseReportOnTheWay(source);
      const reference = yield* htmlRender
        .publish({ ...source, threadId: thread.threadId, title: input.title, height: input.height })
        .pipe(Effect.mapError(toFailure));
      yield* wakeForQuestion(source, reference);
      return {
        htmlRender: reference,
        message:
          "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HtmlToolkit.tools>;

export const layerPreview = McpToolAccess.toLayer(HtmlPreviewToolkit, {
  html_preview: handlers.html_preview,
});

export const layerRender = McpToolAccess.toLayer(HtmlRenderToolkit, {
  html_render: handlers.html_render,
});
