import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_FULLSCREEN_PARAM,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { T, useGT, Var } from "gt-react";
import { Maximize2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { HtmlRenderDialog } from "./HtmlRenderDialog";
import { observeResize } from "~/lib/observeResize";
import { usePreparedConnection } from "~/state/session";
import {
  createHtmlRenderTrace,
  HTML_RENDER_STUCK_MS,
  probeHtmlRenderUrl,
} from "./htmlRenderDiagnostics";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const MIN_URL_LIFE_MS = 5 * 60_000;
const MAX_MEASURED_CONTENT_HEIGHTS = 200;

// The height each render's page last reported, so a remounted frame opens at it before its page loads.
const measuredContentHeights = new Map<string, number>();

function rememberContentHeight(attachmentId: string, height: number) {
  measuredContentHeights.delete(attachmentId);
  measuredContentHeights.set(attachmentId, height);
  if (measuredContentHeights.size > MAX_MEASURED_CONTENT_HEIGHTS) {
    const oldest = measuredContentHeights.keys().next().value;
    if (oldest !== undefined) measuredContentHeights.delete(oldest);
  }
}

// Fork: a page reports its height many times while it draws. Each report moved the
// timeline. Apply a height only once it holds still, and remember the last one so a
// revisit starts at the final size.
const HEIGHT_SETTLE_MS = 600;
const heightKey = (attachmentId: string, width: number) =>
  `t3:html-render-height:${attachmentId}:${Math.round(width)}`;
function readHeight(attachmentId: string, width: number): number | undefined {
  try {
    const value = Number(localStorage.getItem(heightKey(attachmentId, width)));
    return value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}
function writeHeight(attachmentId: string, width: number, height: number) {
  try {
    localStorage.setItem(heightKey(attachmentId, width), String(Math.ceil(height)));
  } catch {
    /* Storage can be disabled by the browser. */
  }
}

export function HtmlRenderFrame(props: {
  readonly environmentId: EnvironmentId;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
}) {
  const gt = useGT();
  const { attachmentId, title } = props.htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  // Client fonts can exceed the server-measured height and cause nested scrolling.
  const [reported, setReported] = useState<{ width: number; height: number }>();
  const contentHeight =
    reported !== undefined && Math.round(reported.width) === Math.round(width)
      ? reported.height
      : (readHeight(attachmentId, width) ?? measuredContentHeights.get(attachmentId));
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Fork: one trace per frame, so a page that stays blank leaves a record of where it stopped.
  const [trace] = useState(() => createHtmlRenderTrace(attachmentId, title));
  const onContentHeight = (next: number) => {
    if (trace.phase() !== "rendered") {
      trace.step(`height:${Math.round(next)}`);
      trace.setPhase("rendered");
      trace.report("rendered");
    }
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      rememberContentHeight(attachmentId, next);
      setReported({ width, height: next });
      writeHeight(attachmentId, width, next);
    }, HEIGHT_SETTLE_MS);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops a pending height report when the frame unmounts
  useEffect(() => () => clearTimeout(settleTimer.current), []);
  const height = htmlRenderFrameHeight(props.htmlRender, width, contentHeight);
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
    if (trace.phase() === "rendered") return;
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
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  const { onFullscreenChange } = props;
  // Tied to the viewer's lifetime: unmounting while expanded must still release
  // the timeline's follow pin, which a close handler alone never reaches.
  const expanded = expandedSrc !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the parent's fullscreen pin while expanded and releases it on collapse or unmount
  useEffect(() => {
    if (!expanded) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expanded, onFullscreenChange]);

  const openFullscreen = async () => {
    const url =
      loaded !== null && loaded.expiresAt - Date.now() > MIN_URL_LIFE_MS
        ? src
        : await refresh().catch(() => null);
    if (url !== null) {
      const fullscreenUrl = new URL(url, window.location.href);
      fullscreenUrl.searchParams.set(HTML_RENDER_FULLSCREEN_PARAM, "");
      setExpandedSrc(fullscreenUrl.href);
    } else
      toastManager.add({
        type: "error",
        title: gt`Page unavailable`,
        description: gt`Reconnect to the environment and try again.`,
      });
  };

  return (
    <div ref={observeBox} className="group/html-render relative" style={{ height }}>
      {src !== null ? (
        <>
          <HtmlRenderDocument
            key={documentKey}
            src={src}
            title={title}
            threadRef={props.threadRef}
            className="block size-full"
            containScroll
            onContentHeight={onContentHeight}
            onFullscreenChange={onFullscreenChange}
            onLoad={() => {
              trace.step("frame-load");
              if (trace.phase() !== "rendered") trace.setPhase("waiting-height");
            }}
            selectionBridge
          />
          <div className="absolute end-2 top-2 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100">
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={gt`Open full screen`}
                  size="icon-xs"
                  variant="glass"
                  onClick={openFullscreen}
                />
              }
              label={
                <>
                  <T>Open full screen</T>
                </>
              }
              side="left"
            >
              <Maximize2Icon className="size-3.5" />
            </SharedTooltipTrigger>
          </div>
          {expandedSrc !== null ? (
            <HtmlRenderDialog
              src={expandedSrc}
              htmlRender={props.htmlRender}
              threadRef={props.threadRef}
              onClose={() => setExpandedSrc(null)}
            />
          ) : null}
        </>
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
  );
}
