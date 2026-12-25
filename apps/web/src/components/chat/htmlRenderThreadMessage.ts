import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { HTML_RENDER_THREAD_MESSAGE_ERRORS } from "@t3tools/shared/htmlRender";

import type { HtmlRenderThreadMessageDetail } from "../files/BrowserDocumentFrame";

/**
 * Fork: a chat view claims a page request from an html_render frame in the thread it shows
 * (see BrowserDocumentFrame for the reader gate). A send leaves the composer draft as it is;
 * a compose sets an empty draft or adds the text on a new line at its end.
 */
export function claimHtmlRenderThreadMessage(
  event: Event,
  input: {
    readonly activeThreadRef: ScopedThreadRef | null;
    readonly composer: {
      readonly prompt: () => string;
      readonly insertTextAtEnd: (text: string) => boolean;
    } | null;
    /** Sends the text as the composer's Send would; rejects with the reason on failure. */
    readonly send: (text: string) => Promise<void>;
  },
): void {
  if (event.defaultPrevented) return;
  const { threadRef, kind, text, reply } = (event as CustomEvent<HtmlRenderThreadMessageDetail>)
    .detail;
  const active = input.activeThreadRef;
  if (
    active === null ||
    threadRef.environmentId !== active.environmentId ||
    threadRef.threadId !== active.threadId
  ) {
    return;
  }
  event.preventDefault();
  if (kind === "compose") {
    const prompt = input.composer?.prompt() ?? "";
    const insert = prompt.trim().length === 0 || prompt.endsWith("\n") ? text : `\n${text}`;
    reply(
      input.composer?.insertTextAtEnd(insert)
        ? undefined
        : HTML_RENDER_THREAD_MESSAGE_ERRORS.composerBusy,
    );
    return;
  }
  input.send(text).then(
    () => reply(),
    (cause: unknown) =>
      reply(
        cause instanceof Error && cause.message.length > 0
          ? cause.message
          : HTML_RENDER_THREAD_MESSAGE_ERRORS.sendFailed,
      ),
  );
}
