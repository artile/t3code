import { signedByPage } from "@t3tools/shared/cardSignature";
import {
  HTML_RENDER_THREAD_MESSAGE_ERRORS,
  htmlRenderError,
  htmlRenderResult,
  readHtmlRenderLinkRequest,
  readHtmlRenderThreadMessageRequest,
} from "@t3tools/shared/htmlRender";

import { refusePhonePageMessage } from "./htmlRenderPhoneMessage.ts";

/**
 * Tells a page in a native WebView that the app answers its requests. Without it the page does
 * not ask, and sends through its own server instead. Set before the page runs and again after it
 * loads, since an old Android WebView has no document-start scripts.
 */
export const HTML_RENDER_NATIVE_BRIDGE_SCRIPT = "window.__T3_OUI_BRIDGE__=true;";

const MAX_DRAFTS = 64;
const MAX_DRAFT_LENGTH = 16_384;
const MAX_DRAFT_KEY_LENGTH = 160;
const drafts = new Map<string, string>();

type PhonePage = Parameters<typeof refusePhonePageMessage>[0];

export interface HtmlRenderPageHost {
  /** Keeps one thread's drafts apart from another's. */
  readonly draftScope: string;
  readonly page: PhonePage["page"];
  /** Read when a message comes, since both lists change while the page is open. */
  readonly cards: () => PhonePage["cards"];
  /** When the reader last touched the page. The app sets it; a sent message clears it. */
  readonly touchedAt: { current: number | null };
  readonly now: number;
  /** Null for a page outside a thread. Gets the text signed for the page. Resolves once the message cannot get lost. */
  readonly send: ((text: string) => Promise<void>) | null;
  /** Writes into the thread's composer; false when it cannot. */
  readonly compose: ((text: string) => boolean) | undefined;
  readonly openLink: (url: string) => void;
  readonly reply: (message: unknown) => void;
}

/** Answers a page's request from a native WebView. False when the message is not such a request. */
export function receiveHtmlRenderPageRequest(data: unknown, host: HtmlRenderPageHost): boolean {
  const message = readHtmlRenderThreadMessageRequest(data);
  if (message !== undefined) {
    const { id } = message;
    const refuse = (reason: string) => host.reply(htmlRenderError(id, reason));
    if ("error" in message) {
      refuse(message.error);
      return true;
    }
    const cards = host.cards();
    const refusal = refusePhonePageMessage({
      text: message.text,
      page: host.page,
      cards,
      touchedAt: host.touchedAt.current,
      now: host.now,
    });
    if (refusal !== undefined) refuse(refusal);
    else if (message.kind === "compose") {
      if (host.compose?.(message.text)) host.reply(htmlRenderResult(id));
      else refuse(HTML_RENDER_THREAD_MESSAGE_ERRORS.composerBusy);
    } else if (host.send === null) refuse(HTML_RENDER_THREAD_MESSAGE_ERRORS.noThread);
    else {
      host.touchedAt.current = null;
      host.send(signedByPage(message.text.trim(), host.page, cards)).then(
        () => host.reply(htmlRenderResult(id)),
        (cause: unknown) =>
          refuse(
            cause instanceof Error && cause.message !== ""
              ? cause.message
              : HTML_RENDER_THREAD_MESSAGE_ERRORS.sendFailed,
          ),
      );
    }
    return true;
  }
  const link = readHtmlRenderLinkRequest(data);
  if (link !== undefined) {
    host.openLink(link.url);
    host.reply(htmlRenderResult(link.id));
    return true;
  }
  return receiveDraftRequest(data, host);
}

function receiveDraftRequest(data: unknown, host: HtmlRenderPageHost): boolean {
  if (typeof data !== "object" || data === null) return false;
  const { jsonrpc, id, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || typeof method !== "string" || !method.startsWith("oui/draft-")) {
    return false;
  }
  const { key: name, value } = (params ?? {}) as Record<string, unknown>;
  const key =
    typeof name === "string" && name !== ""
      ? `${host.draftScope}:${name.slice(0, MAX_DRAFT_KEY_LENGTH)}`
      : null;
  if (method === "oui/draft-get" && (typeof id === "string" || typeof id === "number")) {
    const draft = key === null ? null : (drafts.get(key) ?? null);
    host.reply({ jsonrpc: "2.0", id, result: { value: draft } });
  } else if (key !== null && method === "oui/draft-clear") {
    drafts.delete(key);
  } else if (
    key !== null &&
    method === "oui/draft-set" &&
    typeof value === "string" &&
    value.length <= MAX_DRAFT_LENGTH
  ) {
    const oldest = drafts.keys().next().value;
    if (drafts.size >= MAX_DRAFTS && !drafts.has(key) && oldest !== undefined) {
      drafts.delete(oldest);
    }
    drafts.set(key, value);
  }
  return true;
}
