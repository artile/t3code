// oxlint-disable effecttsgo/global-timers -- a plain page, with no Effect runtime
import {
  HTML_RENDER_CONTAIN_SCROLL_FRAGMENT,
  HTML_RENDER_INERT_LINKS_FRAGMENT,
  HTML_RENDER_THREAD_MESSAGE_ERRORS,
  htmlRenderError,
  htmlRenderHeightFollower,
  htmlRenderResult,
  htmlRenderShortcutsMessage,
  htmlRenderTheme,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  readHtmlRenderContentSize,
  readHtmlRenderImageRequest,
  readHtmlRenderKeyDown,
  readHtmlRenderLinkRequest,
  readHtmlRenderThreadMessageRequest,
} from "@t3tools/shared/htmlRender";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
} from "@t3tools/shared/themePalettes";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { cardPagePath } from "../shared/protocol.ts";
import { cn } from "./cn.ts";
import { parseT3ThreadHref } from "./deeplink.ts";
import { onlineStore } from "./desk.ts";
import { getDraft, pageScope, setDraft } from "./drafts.ts";
import { ALLOW, keepReload, spoilProof } from "./guard.ts";
import { type NavKey, onPageNav, onPageSize, PAGE_SHORTCUTS, submittedAt } from "./keys.ts";
import { showImages } from "./lightbox.tsx";
import { holdSplashForContent, isSplashDone, subscribeSplash } from "./splash.ts";
import { createKeptStore, darkStore, useStore } from "./store.ts";
import { say } from "./toast.tsx";

const FONTS = {
  sans: '-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif',
  mono: '"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
};
const THEMES = {
  light: htmlRenderTheme(T3_CODE_LIGHT_THEME_COLORS, "light", FONTS),
  dark: htmlRenderTheme({ ...T3_CODE_DARK_THEME_COLORS, canvas: "#000000" }, "dark", FONTS),
};

const heightsStore = createKeptStore<Readonly<Record<string, number>>>("desk:heights", {});
const KEPT_HEIGHTS = 120;
const FIRST_HEIGHT = 290;
const heightKey = (scope: string, width: number) => `${scope}:${Math.round(width / 8)}`;
export function knownPageHeight(scope: string, width?: number): number | null {
  const all = heightsStore.get();
  if (width !== undefined && width > 0) {
    const exact = all[heightKey(scope, width)];
    if (exact !== undefined) return exact;
  }
  const prefix = `${scope}:`;
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith(prefix)) return v;
  }
  return null;
}
function rememberHeight(key: string, height: number) {
  heightsStore.set((all) =>
    all[key] === height
      ? all
      : Object.fromEntries(
          [...Object.entries(all).filter(([name]) => name !== key), [key, height] as const].slice(
            -KEPT_HEIGHTS,
          ),
        ),
  );
}

/** His Enter over the card reaches the page as a message, and its answer comes back a moment later. */
const SUBMIT_WINDOW_MS = 3_000;
const MESSAGE_INTERVAL_MS = 2_000;
/** A page that has just come to the front may not spend the press that brought it there. */
const FRONT_REST_MS = 400;

/**
 * An agent's page: an opaque origin with scripts and nothing else, and the bridge T3 gives it.
 * `onAnswer` gets the words of a page that is in front of him and only right after his own press
 * or key; a string it returns is the refusal the page may show.
 */
export function PageFrame(props: {
  readonly environmentId: string;
  readonly pageId: string;
  readonly title: string;
  readonly front: boolean;
  /** Its bare keys drive this card. */
  readonly keys?: boolean;
  readonly onAnswer?: ((text: string) => string | undefined) | undefined;
  readonly onPicked?: (picked: boolean) => void;
  readonly onCanComment?: (can: boolean) => void;
  readonly onReady?: (ready: boolean) => void;
  readonly commentRef?: RefObject<((text: string) => void) | null>;
  readonly imageIds?: readonly string[] | undefined;
  readonly onAddImages?: ((files: readonly File[]) => void) | undefined;
  readonly onRemoveImage?: ((index: number) => void) | undefined;
  readonly onSwipe?: ((direction: "left" | "right") => void) | undefined;
  readonly onSwipeMove?: ((dx: number) => void) | undefined;
  readonly onSwipeEnd?: (() => void) | undefined;
}) {
  const { environmentId, pageId, front } = props;
  const scope = pageScope(environmentId, pageId);
  const theme = THEMES[useStore(darkStore) ? "dark" : "light"];
  const splashDone = useSyncExternalStore(subscribeSplash, isSplashDone, () => true);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // The page keeps its first URL: a new one would load it again.
  const [src] = useState(
    () =>
      cardPagePath(environmentId, pageId) +
      htmlRenderThemeFragment(theme) +
      HTML_RENDER_INERT_LINKS_FRAGMENT +
      HTML_RENDER_CONTAIN_SCROLL_FRAGMENT,
  );
  const [height, setHeight] = useState<number | null>(null);
  const [known, setKnown] = useState<number | null>(() => knownPageHeight(scope));
  const [state, setState] = useState<"loading" | "ready" | "stuck">("loading");
  // A page that starts before its frame has a place reads a width of 0 and takes itself for a desktop.
  // When the container already has non-zero width at layout time, start loading immediately (saves 2 rAFs).
  const [placed, setPlaced] = useState(false);
  useLayoutEffect(() => {
    if (placed) return;
    if ((boxRef.current?.clientWidth ?? 0) > 0) {
      setPlaced(true);
      return;
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPlaced(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [placed]);
  const online = useStore(onlineStore);
  // Each try is a new frame: one that opened without a connection holds the browser's error page.
  const [tries, setTries] = useState(0);
  const again = () => {
    setTries((count) => count + 1);
    setState("loading");
    props.onReady?.(false);
    props.onCanComment?.(false);
  };
  // Track whether this frame actually experienced an offline failure/drop rather than the normal
  // initial boot where a cached snapshot starts loading before SSE connects (`online: false -> true`).
  const [needsOnlineRetry, setNeedsOnlineRetry] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false,
  );
  const [lastOnline, setLastOnline] = useState(online);
  if (online !== lastOnline) {
    setLastOnline(online);
    if (!online) {
      setNeedsOnlineRetry(true);
    } else if (height === null && (needsOnlineRetry || state === "stuck")) {
      setNeedsOnlineRetry(false);
      again();
    }
  }
  const [followHeight] = useState(htmlRenderHeightFollower);
  const frontSince = useRef(0);
  const lastMessageAt = useRef(-Infinity);

  const post = (message: unknown) => frameRef.current?.contentWindow?.postMessage(message, "*");
  const toldImagesRef = useRef<readonly string[]>([]);
  const tellImages = useEffectEvent((ids: readonly string[]) => {
    for (let i = toldImagesRef.current.length - 1; i >= 0; i -= 1) {
      if (!ids.includes(toldImagesRef.current[i]!)) {
        post({
          jsonrpc: "2.0",
          method: "oui/nav",
          params: { action: "image-removed", number: i + 1 },
        });
      }
    }
    toldImagesRef.current = ids;
    post({ jsonrpc: "2.0", method: "oui/nav", params: { action: "images", count: ids.length } });
  });
  const hasImageIds = props.imageIds !== undefined;
  const imageIdsKey = (props.imageIds ?? []).join("\n");
  useEffect(() => {
    if (hasImageIds) tellImages(imageIdsKey === "" ? [] : imageIdsKey.split("\n"));
  }, [imageIdsKey, hasImageIds]);
  useEffect(() => {
    const ref = props.commentRef;
    if (!ref) return;
    ref.current = (text: string) => {
      frameRef.current?.focus();
      frameRef.current?.contentWindow?.postMessage(
        { jsonrpc: "2.0", method: "oui/nav", params: { action: "comment", text } },
        "*",
      );
    };
    return () => {
      ref.current = null;
    };
  }, [props.commentRef]);
  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  }, [theme]);

  useLayoutEffect(() => {
    const width = boxRef.current?.clientWidth ?? 0;
    const found = knownPageHeight(scope, width);
    if (found !== null) setKnown(found);
  }, [scope]);
  useLayoutEffect(() => {
    frontSince.current = front ? performance.now() : 0;
  }, [front]);
  const allowLoad = placed && (front || splashDone);
  useLayoutEffect(() => {
    if (!front || state !== "loading" || splashDone) return;
    return holdSplashForContent();
  }, [front, state, splashDone]);
  useEffect(() => {
    if (state !== "loading" || !allowLoad) return;
    const timer = setTimeout(() => setState("stuck"), 8_000);
    return () => clearTimeout(timer);
  }, [state, allowLoad]);

  const refusal = (frame: HTMLIFrameElement) => {
    const { noReaderAction, tooFrequent } = HTML_RENDER_THREAD_MESSAGE_ERRORS;
    if (!props.onAnswer) return "Ця картка вже не чекає. Напиши Optimus повідомлення.";
    const now = performance.now();
    const chosen = now - submittedAt(frame) <= SUBMIT_WINDOW_MS;
    const his =
      front &&
      now - frontSince.current >= FRONT_REST_MS &&
      document.hasFocus() &&
      navigator.userActivation?.isActive === true &&
      (chosen || document.activeElement === frame);
    if (!his) return noReaderAction;
    if (now - lastMessageAt.current < MESSAGE_INTERVAL_MS) return tooFrequent;
    lastMessageAt.current = now;
    return undefined;
  };

  const onMessage = useEffectEvent((frame: HTMLIFrameElement, data: unknown) => {
    const size = readHtmlRenderContentSize(data);
    if (size !== undefined) {
      // The page measured itself before its frame had a size.
      if ((data as { params: { width?: unknown } }).params.width === 0) return;
      if (props.keys) onPageSize(frame);
      followHeight(size.height, frame.clientWidth, (next) => {
        if (!frame.isConnected) return;
        setHeight(next);
        setState("ready");
        rememberHeight(heightKey(scope, frame.clientWidth), next);
        requestAnimationFrame(() => {
          if (frame.isConnected) props.onReady?.(true);
        });
      });
      return;
    }
    if (typeof data !== "object" || data === null) return;
    const { jsonrpc, id, method, params } = data as Record<string, unknown>;
    if (jsonrpc !== "2.0" || typeof method !== "string") return;
    const fields = (typeof params === "object" && params !== null ? params : {}) as Record<
      string,
      unknown
    >;
    if (method === "oui/nav-images") {
      if (front && document.activeElement === frame && props.onAddImages) {
        const files = Array.isArray(fields.files)
          ? fields.files.filter((file): file is File => file instanceof File)
          : [];
        if (files.length > 0) props.onAddImages(files);
      } else if (front && !props.onAddImages) {
        say("Зображення звідси не надіслати. Додай його до картки в T3.");
      }
      return;
    }
    if (method === "oui/nav-image-removed") {
      const idx = Number(fields.number) - 1;
      if (idx >= 0 && props.onRemoveImage) {
        toldImagesRef.current = toldImagesRef.current.filter((_, i) => i !== idx);
        props.onRemoveImage(idx);
      }
      return;
    }
    if (method === "oui/nav-swipe") {
      if (front && (fields.direction === "left" || fields.direction === "right")) {
        props.onSwipe?.(fields.direction);
      }
      return;
    }
    if (method === "oui/nav-swipe-move") {
      if (front && typeof fields.dx === "number" && Number.isFinite(fields.dx)) {
        props.onSwipeMove?.(fields.dx);
      }
      return;
    }
    if (method === "oui/nav-thread") {
      if (front && navigator.userActivation?.isActive) {
        const href = parseT3ThreadHref(fields.url);
        if (href) window.location.assign(href);
      }
      return;
    }
    if (method === "oui/nav-swipe-end") {
      if (front) props.onSwipeEnd?.();
      return;
    }
    if (method.startsWith("oui/nav-")) {
      if (method === "oui/nav-picked") props.onPicked?.(fields.picked === true);
      if (method === "oui/nav-ready") {
        props.onCanComment?.(fields.commentText === true);
        if (props.imageIds !== undefined) tellImages(props.imageIds);
      }
      if (props.keys) onPageNav(frame, method, fields as Partial<NavKey>);
      return;
    }
    if (method.startsWith("oui/draft-")) {
      const key = typeof fields.key === "string" ? fields.key.slice(0, 160) : "";
      if (method === "oui/draft-get" && (typeof id === "string" || typeof id === "number"))
        post({ jsonrpc: "2.0", id, result: { value: key ? getDraft(scope, key) : null } });
      else if (key && method === "oui/draft-set" && typeof fields.value === "string")
        setDraft(scope, key, fields.value);
      else if (key && method === "oui/draft-clear") setDraft(scope, key, null);
      return;
    }
    const request = readHtmlRenderThreadMessageRequest(data);
    if (request !== undefined) {
      const error =
        "error" in request
          ? request.error
          : request.kind === "compose"
            ? HTML_RENDER_THREAD_MESSAGE_ERRORS.threadNotOpen
            : (refusal(frame) ?? props.onAnswer?.(request.text));
      post(error === undefined ? htmlRenderResult(request.id) : htmlRenderError(request.id, error));
      return;
    }
    spoilProof();
    // The rest needs his own act in this very page.
    if (!front || document.activeElement !== frame) return;
    const link = readHtmlRenderLinkRequest(data);
    const images = readHtmlRenderImageRequest(data);
    const key = readHtmlRenderKeyDown(data);
    if (key !== undefined && (key.key === "Escape" || navigator.userActivation?.isActive)) {
      if (props.keys)
        window.dispatchEvent(new KeyboardEvent("keydown", { ...key, cancelable: true }));
    } else if (!navigator.userActivation?.isActive) return;
    else if (link !== undefined) {
      const t3Href = parseT3ThreadHref(link.url);
      if (t3Href) window.location.assign(t3Href);
      else window.open(link.url, "_blank", "noopener,noreferrer");
      post(htmlRenderResult(link.id));
    } else if (images !== undefined) {
      const { src } = images.images[images.index]!;
      // The desk's own page loads no images from the web.
      if (src.startsWith("data:")) {
        const kept = images.images.filter((image) => image.src.startsWith("data:"));
        showImages(kept, kept.indexOf(images.images[images.index]!));
      } else window.open(src, "_blank", "noopener,noreferrer");
    }
  });
  // After each render, for each try is a new frame.
  useLayoutEffect(() => {
    if (frameRef.current) return keepReload(frameRef.current, again);
  });
  // At commit: a fast page reports its height before passive effects run.
  useLayoutEffect(() => {
    const listener = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (frame && event.source === frame.contentWindow) onMessage(frame, event.data);
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  // Silent twice: an old page may never tell its height, so he sees it as it is.
  const shown = state === "ready" || (state === "stuck" && online && tries > 0);
  return (
    <div ref={boxRef} className="relative" style={{ height: height ?? known ?? FIRST_HEIGHT }}>
      <iframe
        key={tries}
        ref={frameRef}
        src={allowLoad ? src : undefined}
        title={props.title}
        data-page-id={pageId}
        // Never allow-same-origin: the page must not reach the desk's session.
        sandbox="allow-scripts"
        allow={ALLOW}
        referrerPolicy="no-referrer"
        onLoad={() => {
          post(htmlRenderThemeMessage(theme));
          post(htmlRenderShortcutsMessage(props.keys ? PAGE_SHORTCUTS : [], []));
        }}
        className={cn("block size-full rounded-xl border-0", shown ? "opacity-100" : "opacity-0")}
        style={{ colorScheme: theme.appearance }}
      />
      {shown ? null : (
        <div className="absolute inset-x-0 top-16 flex flex-col items-center gap-3 px-4 text-center text-muted-foreground text-sm">
          {state === "loading" && online
            ? "Відкриваю картку…"
            : online
              ? "Сторінка картки мовчить."
              : "Картка відкриється, щойно повернеться зв'язок."}
          {state === "stuck" && online ? (
            <button
              type="button"
              onClick={again}
              className="h-9 cursor-pointer rounded-lg border border-input bg-popover px-3 text-foreground hover:bg-accent pointer-coarse:h-11"
            >
              Відкрити ще раз
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
