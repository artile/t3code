import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  clampHtmlRenderFitHeight,
  HTML_RENDER_CARD_STATUS_PARAM,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_HIGHLIGHT_PARAM,
  HTML_RENDER_MAX_FIT_HEIGHT,
  HTML_RENDER_SELECTION_PARAM,
  htmlRenderFileName,
  htmlRenderFitHeight,
  type HtmlRenderCardAnswer,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { T, Var } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { readRenderHeights, rememberRenderHeight, renderHeightKey } from "./htmlRenderHeights";
import { observeResize } from "~/lib/observeResize";
import { usePreparedConnection } from "~/state/session";
import {
  createHtmlRenderTrace,
  HTML_RENDER_STUCK_MS,
  probeHtmlRenderUrl,
} from "./htmlRenderDiagnostics";

const MIN_URL_LIFE_MS = 5 * 60_000;

function previewSrc(url: string, highlightCard?: boolean) {
  const src = new URL(url, window.location.href);
  src.searchParams.set(HTML_RENDER_SELECTION_PARAM, "");
  src.searchParams.set(HTML_RENDER_CARD_STATUS_PARAM, "");
  if (highlightCard) src.searchParams.set(HTML_RENDER_HIGHLIGHT_PARAM, "");
  return src.href;
}

// Fork: a page reports its height many times while it draws. Each report moved the
// timeline. Apply a known page's new height only once it holds still.
const HEIGHT_SETTLE_MS = 600;

export function HtmlRenderFrame(props: {
  readonly onAskInSideChat?: ((text: string) => boolean) | undefined;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly environmentId: EnvironmentId;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
  /** Keeps the height but no page, while the same page is open elsewhere. */
  readonly suspended?: boolean;
  /** Removes outer html padding and OUI's blue armed border when shown in Highlight mode. */
  readonly highlightCard?: boolean;
  /** Shows the green answered status stamp in the top-right corner of the card. */
  readonly answered?: boolean;
  /** Reader answer merged into the closed card view. */
  readonly cardAnswer?: HtmlRenderCardAnswer | undefined;
}) {
  const { attachmentId, title } = props.htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  const [contentHeight, setContentHeight] = useState<number>();
  const [remembered] = useState(readRenderHeights);
  const knownHeight =
    contentHeight ?? remembered.get(renderHeightKey(props.environmentId, attachmentId, width));
  const hasServerHeights = (props.htmlRender.heights?.length ?? 0) > 0;
  const height = htmlRenderFitHeight(props.htmlRender, width, knownHeight);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Fork: one trace per frame, so a page that stays blank leaves a record of where it stopped.
  const [trace] = useState(() => createHtmlRenderTrace(attachmentId, title));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops a pending height report when the frame unmounts
  useEffect(() => () => clearTimeout(settleTimer.current), []);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  // The frame keeps the first URL it loads, so later mints do not reload the page.
  const [loaded, setLoaded] = useState<{ src: string; expiresAt: number } | null>(null);
  const assetUrl = useLongLivedAssetUrl(loaded === null ? props.environmentId : null, resource);
  if (loaded === null && assetUrl._tag === "Success") {
    setLoaded({ src: assetUrl.url, expiresAt: assetUrl.expiresAt });
  }
  const src = loaded?.src ?? null;
  const failed = loaded === null && assetUrl._tag === "Failure";
  const refresh = useAssetUrlRefresh(props.environmentId, resource);
  const connection = usePreparedConnection(loaded === null ? props.environmentId : null);
  // A retry mounts a new frame with a fresh URL; the document keeps its first src.
  const [documentKey, setDocumentKey] = useState(0);
  const [legacyCardStatus, setLegacyCardStatus] = useState(false);
  const waitingPhase =
    src !== null
      ? null
      : failed
        ? ("url-failed" as const)
        : loaded === null && connection._tag === "None"
          ? ("waiting-connection" as const)
          : ("waiting-url" as const);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the URL phase in the frame's trace
  useEffect(() => {
    if (waitingPhase !== null) {
      trace.setPhase(waitingPhase);
      if (waitingPhase === "url-failed") trace.report("url-failed");
    } else if (trace.phase() !== "rendered" && trace.phase() !== "waiting-height") {
      trace.step("url");
      trace.setPhase("waiting-load");
    }
  }, [trace, waitingPhase]);
  const retryWith = async (reason: string) => {
    trace.setDetail("retry_reason", reason);
    const url = await refresh().catch(() => null);
    if (url === null) {
      trace.setDetail("retry_url", "none");
      return;
    }
    trace.countRetry();
    setLoaded({ src: url, expiresAt: Date.now() + MIN_URL_LIFE_MS });
    setDocumentKey((key) => key + 1);
  };
  // Fork: a page with no height report after HTML_RENDER_STUCK_MS is stuck. Record where it
  // stopped, read the URL status, and mount it once more with a fresh URL.
  const onStuck = useEffectEvent(async (frameKey: number) => {
    if (trace.phase() === "rendered" || props.suspended) return;
    const stuckAt = trace.phase();
    if (src !== null) trace.setDetail("url_status", await probeHtmlRenderUrl(src));
    trace.setDetail("width", Math.round(width));
    trace.setDetail("height", height);
    trace.report("stuck");
    if (frameKey === 0 && stuckAt !== "waiting-connection") void retryWith(stuckAt);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watchdog for a frame that never reports its height
  useEffect(() => {
    const timer = setTimeout(() => void onStuck(documentKey), HTML_RENDER_STUCK_MS);
    return () => clearTimeout(timer);
  }, [documentKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records a frame that unmounts before its page reports a height
  useEffect(
    () => () => {
      if (!trace.done() && trace.elapsedMs() > 1_500) trace.report("unmounted-early");
    },
    [trace],
  );
  const { onFullscreenChange } = props;

  return (
    <>
      <div
        ref={observeBox}
        data-html-render-id={attachmentId}
        className="group/html-render relative"
        style={{ height }}
      >
        {props.suspended ? null : src !== null ? (
          <HtmlRenderDocument
            key={documentKey}
            src={previewSrc(src, props.highlightCard)}
            title={title}
            attachmentId={attachmentId}
            cardName={props.htmlRender.card?.name}
            threadRef={props.threadRef}
            onAskInSideChat={props.onAskInSideChat}
            onCite={props.onCite}
            className="block size-full"
            containScroll
            highlightCard={props.highlightCard}
            answered={props.answered}
            cardAnswer={props.cardAnswer}
            onLegacyCardStatus={setLegacyCardStatus}
            awaitingHeight={knownHeight === undefined && !hasServerHeights}
            onContentHeight={(displayHeight, measured) => {
              const alreadyRendered = trace.phase() === "rendered";
              if (!alreadyRendered) {
                trace.step(`height:${Math.round(measured.height)}`);
                trace.setPhase("rendered");
                trace.report("rendered");
              }
              // A held page asks for more than it gets, so its height would reopen it taller.
              const held = displayHeight < clampHtmlRenderFitHeight(measured.height);
              // Older published pages only send a height.
              rememberRenderHeight(
                renderHeightKey(props.environmentId, attachmentId, measured.width ?? width),
                held ? HTML_RENDER_MAX_FIT_HEIGHT : measured.height,
              );
              clearTimeout(settleTimer.current);
              // Once rendered, apply interactive height updates (like OUI drawer toggles)
              // immediately instead of holding them behind HEIGHT_SETTLE_MS.
              if (knownHeight === undefined || alreadyRendered) setContentHeight(displayHeight);
              else
                settleTimer.current = setTimeout(
                  () => setContentHeight(displayHeight),
                  HEIGHT_SETTLE_MS,
                );
            }}
            onFullscreenChange={onFullscreenChange}
            onLoad={() => {
              trace.step("frame-load");
              if (trace.phase() !== "rendered") trace.setPhase("waiting-height");
            }}
            selectionBridge
          />
        ) : failed ? (
          <p
            data-html-render-error
            className="flex size-full items-center justify-center text-muted-foreground text-xs"
          >
            <T>
              Unable to load <Var>{title}</Var>
            </T>
          </p>
        ) : null}
      </div>
      {legacyCardStatus && !props.suspended && props.answered && props.cardAnswer ? (
        <div
          data-t3-legacy-card-answer=""
          className="mt-1.5 rounded-lg border border-success/30 bg-card/70 px-3 py-2 text-xs text-foreground"
        >
          {props.cardAnswer.entries.map((entry) => (
            <div
              key={`${entry.createdAt ?? ""}:${entry.text}`}
              className="border-l-2 border-success/65 ps-2.5 not-first:mt-2"
            >
              <div className="whitespace-pre-wrap break-words">{entry.text}</div>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
