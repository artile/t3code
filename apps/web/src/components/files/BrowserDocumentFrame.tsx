import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import { AssistantSelectionMenu } from "../chat/AssistantSelectionMenu";
import {
  intersectSelectionRects,
  resolveSelectionToolbarPosition,
  selectionClipRects,
} from "~/lib/selectionActions";
import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type KeybindingCommand,
  type KeybindingShortcut,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  THREAD_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts/keybindings";
import {
  type FilePreviewScroll,
  filePreviewRestoreScrollMessage,
  isFilePreviewScrollRestored,
  isHtmlRenderSelectionScrolled,
  readFilePreviewScroll,
  type HtmlRenderCardAnswer,
  type HtmlRenderShortcut,
  htmlRenderCardStatusMessage,
  htmlRenderLegacyCardStatusMessage,
  htmlRenderShortcutsMessage,
  readHtmlRenderCardStatusReady,
  HTML_RENDER_ANSWERED_CARD_FRAGMENT,
  HTML_RENDER_CONTAIN_SCROLL_FRAGMENT,
  HTML_RENDER_HIGHLIGHT_CARD_FRAGMENT,
  HTML_RENDER_INERT_LINKS_FRAGMENT,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  htmlRenderHeightFollower,
  htmlRenderError,
  HTML_RENDER_THREAD_MESSAGE_ERRORS,
  htmlRenderResult,
  readHtmlRenderContentSize,
  readHtmlRenderImageRequest,
  readHtmlRenderSelection,
  readHtmlRenderKeyDown,
  readHtmlRenderLinkRequest,
  readHtmlRenderThreadMessageRequest,
} from "@t3tools/shared/htmlRender";
import { shownCards } from "@t3tools/client-runtime/html-render-cards";
import { signedByPage, signsForOtherCard } from "@t3tools/shared/cardSignature";
import {
  isMacPlatform,
  matchesKeybindingShortcut,
  matchesKeybindingShortcutModifiers,
  normalizeEventKey,
} from "@t3tools/shared/keybindings";
import {
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isElectron } from "~/env";
import { ouiDraftFor, ouiDraftPrefix, signOuiDraft } from "~/lib/ouiDrafts";
import { lazyPanel } from "~/lib/lazyPanel";
import { FileSurfaceLoading } from "./fileSurfaceChrome";
import { createPositionMemory, PreviewPositionKey } from "./previewPosition";
import type { PdfViewState } from "./PdfViewer";

import { useOpenLink } from "~/browser/useOpenLink";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "~/components/chat/ExpandedImagePreview";
import { useHtmlRenderReveal } from "~/hooks/useHtmlRenderReveal";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import {
  cardJumpIndex,
  closeCardStack,
  isCardDoneKey,
  isComposeKey,
  verifiedClosedCardsForThread,
} from "~/cosmos/cardStack";
import { resolveShortcutCommand, shortcutConflictKey } from "~/keybindings";
import { normalizeModifierKey } from "~/shortcutModifierState";
import {
  htmlSelectionCommand,
  htmlSelectionParams,
  readHtmlSelection,
  readHtmlSelectionRect,
} from "~/lib/htmlRenderSelection";
import { useOpenIssueLink } from "~/lib/openIssueLink";
import { useOpenChangeRequestLink } from "~/lib/openPullRequestLink";
import { useOpenThreadLink } from "~/lib/openThreadLink";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { readThreadShell, readThreadTurnItems } from "~/state/entities";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";

/**
 * The page reports the keys, and a page script can report any key it likes,
 * so only commands that change what the reader sees are here, never one that
 * changes a thread.
 */
const HTML_RENDER_SHORTCUT_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "commandPalette.toggle",
  "filePicker.toggle",
  "projectSearch.toggle",
  "chat.find",
  "preview.find",
  "sidebar.toggle",
  "rightPanel.toggle",
  "rightPanel.toggleMaximized",
  "view.focusMode",
  "view.toggleCosmos",
  "view.toggleLimits",
  "decisions.toggle",
  "thread.previousReply",
  "thread.nextReply",
  "threadPanel.toggle",
  "terminal.toggle",
  "preview.toggle",
  "navigation.back",
  "navigation.forward",
  "thread.previous",
  "thread.next",
  ...THREAD_JUMP_KEYBINDING_COMMANDS,
  ...MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
]);

/**
 * Fork: a page asked to send a message into its thread or to write into its composer. The
 * frame passed the reader gate; the chat view that shows `threadRef` claims the event with
 * preventDefault and calls `reply` once it is done.
 */
export const HTML_RENDER_THREAD_MESSAGE_EVENT = "t3-fork:html-render-thread-message";
export interface HtmlRenderThreadMessageDetail {
  readonly frame: HTMLIFrameElement;
  readonly threadRef: ScopedThreadRef;
  readonly kind: "send" | "compose";
  readonly text: string;
  readonly reply: (error?: string) => void;
}
// Fork: OuiNavControl stamps the frame when Enter sends the page's answer from the composer.
const OUI_NAV_SUBMIT_WINDOW_MS = 3_000;
const THREAD_MESSAGE_INTERVAL_MS = 2_000;
const lastThreadMessageAt = new WeakMap<HTMLIFrameElement, number>();

function refuseThreadMessage(
  frame: HTMLIFrameElement,
  threadRef: ScopedThreadRef | undefined,
  now: number,
): string | undefined {
  if (threadRef === undefined) return HTML_RENDER_THREAD_MESSAGE_ERRORS.noThread;
  const focused = document.activeElement === frame && navigator.userActivation?.isActive !== false;
  const submittedAt = Number(frame.dataset.ouiNavSubmitAt);
  const chosen = now - submittedAt >= 0 && now - submittedAt <= OUI_NAV_SUBMIT_WINDOW_MS;
  if (!focused && !chosen) return HTML_RENDER_THREAD_MESSAGE_ERRORS.noReaderAction;
  const last = lastThreadMessageAt.get(frame);
  if (last !== undefined && now - last < THREAD_MESSAGE_INTERVAL_MS) {
    return HTML_RENDER_THREAD_MESSAGE_ERRORS.tooFrequent;
  }
  return undefined;
}

export const isPdfPreviewFile = (path: string): boolean => /\.pdf$/i.test(path);

const PdfViewer = lazyPanel(() => import("./PdfViewer"), <FileSurfaceLoading />);

// The document stays mounted while each revision gets a fresh PDF.js document.
function PdfDocument(props: {
  src: string;
  title: string;
  documentKey: string;
  isLocalFile: boolean;
  threadRef: ScopedThreadRef | undefined;
  reconnects: number;
  actions?: ReactNode;
}) {
  const [view, setView] = useState<PdfViewState>({ page: 0, offset: 0, zoom: null, left: 0 });
  return (
    <PdfDocumentRevision
      key={props.documentKey}
      src={props.src}
      title={props.title}
      isLocalFile={props.isLocalFile}
      positionKey={props.documentKey}
      initialView={view}
      onViewChange={setView}
      threadRef={props.threadRef}
      reconnects={props.reconnects}
      actions={props.actions}
    />
  );
}

// Keep signed URL renewals from reloading the same revision.
function PdfDocumentRevision(props: {
  src: string;
  title: string;
  isLocalFile: boolean;
  positionKey: string;
  initialView: PdfViewState;
  onViewChange: (view: PdfViewState) => void;
  threadRef: ScopedThreadRef | undefined;
  reconnects: number;
  actions?: ReactNode;
}) {
  const [src] = useState(props.src);
  const openLink = useOpenLink(props.threadRef);
  // The Electron shell does not enable PDF plugins. WebKit embeds on iOS
  // expose only the first page, even when pdfViewerEnabled reports support.
  const native =
    props.isLocalFile &&
    !isElectron &&
    navigator.pdfViewerEnabled &&
    !/iPad|iPhone|iPod/.test(navigator.userAgent) &&
    !(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return native ? (
    // oxlint-disable-next-line react/iframe-missing-sandbox -- Chromium's PDF plugin requires an unsandboxed frame; src is an exact-file asset grant.
    <iframe
      src={`${src.split("#", 1)[0]}#navpanes=0&view=FitH`}
      title={props.title}
      className="block h-full min-h-0 w-full flex-1 border-0 bg-white"
    />
  ) : (
    <PdfViewer
      src={props.src}
      title={props.title}
      isLocalFile={props.isLocalFile}
      positionKey={props.positionKey}
      reconnects={props.reconnects}
      initialView={props.initialView}
      onViewChange={props.onViewChange}
      onOpenLink={(url, event) => {
        void openLink(url, { event }).catch((cause: unknown) => console.error(cause));
      }}
      actions={props.actions}
    />
  );
}

/**
 * HTML runs in a sandboxed frame with an opaque origin, so a page cannot reach
 * the app's session or storage. PDFs use a native viewer or the lazy PDF.js fallback.
 */
export function BrowserDocumentFrame(props: {
  readonly src: string;
  readonly title: string;
  readonly pdf: boolean;
  readonly isLocalFile?: boolean;
  readonly htmlRender?: boolean;
  /** The attachment that an `htmlRender` page is. */
  readonly attachmentId?: string | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  /** Stable resource identity and revision; defaults to src for callers that reload on URL changes. */
  readonly documentKey?: string | undefined;
  /** Resource identity without its revision, so PDF reloads can retain the reading position. */
  readonly documentId?: string | undefined;
  /** Raised when the connection came back: a PDF that had not loaded by then loads from `src`. */
  readonly reconnects?: number;
  /** An `htmlRender` page has loaded in full; other frames cannot tell. */
  readonly onComplete?: () => void;
  /** Toolbar actions for the in-app PDF viewer; Chromium's own viewer brings its own. */
  readonly pdfActions?: ReactNode;
}) {
  const key = props.documentKey ?? props.src;
  return props.pdf ? (
    <PdfDocument
      key={props.documentId ?? key}
      documentKey={key}
      isLocalFile={props.isLocalFile === true || props.src.startsWith("blob:")}
      src={props.src}
      title={props.title}
      threadRef={props.threadRef}
      reconnects={props.reconnects ?? 0}
      actions={props.pdfActions}
    />
  ) : props.htmlRender ? (
    <HtmlRenderDocument
      key={key}
      src={props.src}
      title={props.title}
      attachmentId={props.attachmentId}
      threadRef={props.threadRef}
      className="min-h-0 flex-1"
      {...(props.onComplete ? { onComplete: props.onComplete } : {})}
    />
  ) : (
    <FileDocument
      key={props.documentId ?? key}
      documentKey={key}
      src={props.src}
      title={props.title}
    />
  );
}

interface FileDocumentRevision {
  readonly key: string;
  readonly src: string;
}

interface FileDocumentFrames {
  readonly shown: FileDocumentRevision;
  readonly next: FileDocumentRevision | null;
}

// Identity, not key, so a late load from a replaced frame cannot uncover a newer unloaded one.
const showRevision =
  (next: FileDocumentRevision) =>
  (current: FileDocumentFrames): FileDocumentFrames =>
    current.next === next ? { shown: next, next: null } : current;

// A page whose load never fires (a stalled subresource) must not pin the previous revision.
const FILE_DOCUMENT_SWAP_TIMEOUT_MS = 5_000;

const savedScrolls = createPositionMemory<FilePreviewScroll>();

const popoutPosters = new WeakMap<Window, (target: Window, message: unknown) => void>();

/**
 * Preview pages take scroll restores and HTML render shortcuts only from their parent (see
 * FILE_PREVIEW_SCROLL_SCRIPT, which older servers also inject, and the HTML render bootstrap), and a
 * message's source is the window whose code sent it. A pop-out runs no code of its own, so it gets a
 * one-line script that posts for this page.
 */
function postMessageFrom(view: Window, target: Window, message: unknown) {
  let post = view === window ? undefined : popoutPosters.get(view);
  if (view !== window && post === undefined) {
    const script = view.document.createElement("script");
    script.textContent = "window.t3PostMessage=function(t,m){t.postMessage(m,'*')}";
    view.document.head.append(script);
    script.remove();
    const posted: unknown = Reflect.get(view, "t3PostMessage");
    if (typeof posted === "function") {
      post = (to, data) => Reflect.apply(posted, undefined, [to, data]);
      popoutPosters.set(view, post);
    }
  }
  if (post === undefined) target.postMessage(message, "*");
  else post(target, message);
}

// URL renewals keep a revision's first URL, so they do not discard form input or scroll. A new
// revision loads beneath the page on screen, takes its scroll position and replaces it once
// painted, so no blank frame shows and the reader keeps their place.
function FileDocument(props: {
  readonly documentKey: string;
  readonly src: string;
  readonly title: string;
}) {
  const [frames, setFrames] = useState<FileDocumentFrames>(() => ({
    shown: { key: props.documentKey, src: props.src },
    next: null,
  }));
  if ((frames.next ?? frames.shown).key !== props.documentKey) {
    setFrames({
      shown: frames.shown,
      next:
        frames.shown.key === props.documentKey ? null : { key: props.documentKey, src: props.src },
    });
  }
  const view = useOwnerWindow();
  const { next } = frames;
  const shownFrame = useRef<HTMLIFrameElement>(null);
  const nextFrame = useRef<HTMLIFrameElement>(null);
  const positionKey = useContext(PreviewPositionKey);
  // The page reports its scroll position (see FILE_PREVIEW_SCROLL_SCRIPT); the next revision
  // scrolls there before it is uncovered, and a remount scrolls there once its page loads.
  const [saved] = useState(() => savedScrolls.get(positionKey) ?? null);
  const scroll = useRef(saved);
  const restoreOnLoad = useRef(saved);
  // Two frames let the browser paint the incoming page before it is uncovered.
  const reveal = (revision: FileDocumentRevision) =>
    view.requestAnimationFrame(() =>
      view.requestAnimationFrame(() => setFrames(showRevision(revision))),
    );
  const onFrameMessage = useEffectEvent((event: MessageEvent) => {
    const position = readFilePreviewScroll(event.data);
    if (position !== undefined) {
      if (event.source === shownFrame.current?.contentWindow) {
        scroll.current = position;
        restoreOnLoad.current = null;
        savedScrolls.set(positionKey, position);
      }
    } else if (
      next !== null &&
      event.source === nextFrame.current?.contentWindow &&
      isFilePreviewScrollRestored(event.data)
    ) {
      reveal(next);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the frames' scroll reports
  useEffect(() => {
    const onMessage = (event: MessageEvent) => onFrameMessage(event);
    view.addEventListener("message", onMessage);
    return () => view.removeEventListener("message", onMessage);
  }, [view]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- swaps in a revision whose load event never arrives
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => setFrames(showRevision(next)), FILE_DOCUMENT_SWAP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [next]);
  // The shown frame stays last so it paints on top and is never moved, which would reload it.
  return (
    <div className="relative min-h-0 flex-1">
      {[next, frames.shown].map((revision) =>
        revision === null ? null : (
          <iframe
            key={revision.key}
            ref={revision === next ? nextFrame : shownFrame}
            src={revision.src}
            title={props.title}
            className="absolute inset-0 size-full border-0"
            style={{ backgroundColor: "Canvas" }}
            sandbox="allow-scripts allow-forms allow-popups allow-downloads"
            inert={revision === next}
            aria-hidden={revision === next ? true : undefined}
            onLoad={(event) => {
              const restore = revision === next ? scroll.current : restoreOnLoad.current;
              restoreOnLoad.current = null;
              if (restore === null) {
                if (revision === next) reveal(revision);
                return;
              }
              const page = event.currentTarget.contentWindow;
              if (page !== null) {
                postMessageFrom(view, page, filePreviewRestoreScrollMessage(restore));
              }
            }}
          />
        ),
      )}
    </div>
  );
}

/** Keep the initial URL while mounted; re-signing must not reload the page. */
export function HtmlRenderDocument(props: {
  readonly onSelectionHandled?: () => void;
  readonly onAskInSideChat?: ((text: string) => boolean) | undefined;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly src: string;
  readonly title: string;
  readonly frameRef?: React.RefObject<HTMLIFrameElement | null>;
  readonly className?: string;
  readonly threadRef?: ScopedThreadRef | undefined;
  /** Fork: which page it is, so that it can answer only for itself. */
  readonly attachmentId?: string | undefined;
  readonly cardName?: string | undefined;
  readonly onContentHeight?: (
    displayHeight: number,
    measured: { readonly width: number | undefined; readonly height: number },
  ) => void;
  /** The frame still has an estimated height, so the page stays hidden until it reports its own. */
  readonly awaitingHeight?: boolean;
  /** The page has reported in and finished loading, so it is not an error or cut page. */
  readonly onComplete?: () => void;
  readonly onUnhandledEscape?: () => void;
  /** Keeps the page's scrollIntoView calls from scrolling the host, for frames inline in the chat. */
  readonly containScroll?: boolean | undefined;
  /** Removes outer html padding and OUI's blue armed border when shown in Highlight mode. */
  readonly highlightCard?: boolean | undefined;
  /** Shows the green answered status stamp in the top-right corner of the card. */
  readonly answered?: boolean | undefined;
  /** Reader answer shown inside the collapsed/expanded closed card. */
  readonly cardAnswer?: HtmlRenderCardAnswer | undefined;
  /** Called once the frame loads without announcing the v3 card-status bridge (old v2 server). */
  readonly onLegacyCardStatus?: ((legacy: boolean) => void) | undefined;
  /** Reports fullscreen changes so virtualized rows can stay mounted. */
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  /** Called when the page has loaded. */
  readonly onLoad?: () => void;
  readonly selectionBridge?: boolean;
  /** Fork: the page asked to open or close its full-screen view. */
}) {
  const theme = useHtmlRenderTheme();
  const [selection, setSelection] = useState<ReturnType<typeof readHtmlRenderSelection>>(null);
  const tooLong = selection && selection.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const menuRef = useRef<HTMLDivElement>(null);
  const citeButtonRef = useRef<HTMLButtonElement>(null);
  const pendingCite = useRef<{
    chord: NonNullable<ReturnType<typeof readHtmlRenderKeyDown>>;
    held: KeybindingShortcut;
  } | null>(null);
  const selectionAction = (action: ((text: string) => boolean) | undefined) =>
    action &&
    (() => {
      if (!selection || !action(selection.text)) return;
      const frame = frameRef.current;
      if (props.selectionBridge && frame && !frame.closest("[data-assistant-citation-viewport]")) {
        htmlSelectionCommand(frame, "clear");
      }
      setSelection(null);
      props.onSelectionHandled?.();
    });
  const internalFrameRef = useRef<HTMLIFrameElement>(null);
  const frameRef = props.frameRef ?? internalFrameRef;
  const [src] = useState(() => {
    let base = props.src;
    if (props.selectionBridge) {
      const url = new URL(props.src, window.location.href);
      if (url.protocol === "http:" || url.protocol === "https:") {
        url.searchParams.set("t3-html-selection", "1");
        base = url.href;
      }
    }
    return `${base.split("#", 1)[0]}${htmlRenderThemeFragment(theme)}${HTML_RENDER_INERT_LINKS_FRAGMENT}${props.containScroll ? HTML_RENDER_CONTAIN_SCROLL_FRAGMENT : ""}${props.highlightCard ? HTML_RENDER_HIGHLIGHT_CARD_FRAGMENT : ""}${props.answered ? HTML_RENDER_ANSWERED_CARD_FRAGMENT : ""}`;
  });
  const [loaded, setLoaded] = useState(false);
  const reveal = useHtmlRenderReveal(frameRef, props.awaitingHeight !== true || loaded);
  const progress = useRef({ hasHeight: false, hasLoaded: false });
  const report = (step: "hasHeight" | "hasLoaded") => {
    if (progress.current[step]) return;
    progress.current[step] = true;
    if (progress.current.hasHeight && progress.current.hasLoaded) props.onComplete?.();
  };
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const [followHeight] = useState(htmlRenderHeightFollower);
  const postTheme = () => {
    frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts the current theme to the sandboxed iframe's window
  useEffect(postTheme, [theme]);
  const answered = props.answered === true;
  const cardAnswer = answered ? props.cardAnswer : undefined;
  const prevAnswered = useRef(answered);
  const bridgeVersionRef = useRef(0);
  const legacyFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const legacyFallbackRef = useRef(false);
  const clearLegacyFallbackTimer = () => {
    if (legacyFallbackTimerRef.current !== null) {
      clearTimeout(legacyFallbackTimerRef.current);
      legacyFallbackTimerRef.current = null;
    }
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels a pending legacy v2 probe timer on unmount
  useEffect(
    () => () => {
      if (legacyFallbackTimerRef.current !== null) {
        clearTimeout(legacyFallbackTimerRef.current);
        legacyFallbackTimerRef.current = null;
      }
    },
    [],
  );
  const postCardStatus = (animate = false, legacy = false) => {
    const frame = frameRef.current;
    const page = frame?.contentWindow;
    if (!frame || !page) return;
    postMessageFrom(
      frame.ownerDocument.defaultView ?? window,
      page,
      legacy
        ? htmlRenderLegacyCardStatusMessage(answered, animate)
        : htmlRenderCardStatusMessage(answered, animate, cardAnswer ?? null),
    );
  };
  const sendLegacyCardStatus = useEffectEvent(() => {
    legacyFallbackTimerRef.current = null;
    if (bridgeVersionRef.current >= 3) return;
    legacyFallbackRef.current = true;
    props.onLegacyCardStatus?.(true);
    postCardStatus(false, true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts the answered status and merged answer to the sandboxed iframe's window
  useEffect(() => {
    const justAnswered = !prevAnswered.current && answered;
    prevAnswered.current = answered;
    const frame = frameRef.current;
    const page = frame?.contentWindow;
    if (!frame || !page) return;
    const legacy = legacyFallbackRef.current && bridgeVersionRef.current < 3;
    postMessageFrom(
      frame.ownerDocument.defaultView ?? window,
      page,
      legacy
        ? htmlRenderLegacyCardStatusMessage(answered, justAnswered)
        : htmlRenderCardStatusMessage(answered, justAnswered, cardAnswer ?? null),
    );
  }, [answered, cardAnswer, frameRef]);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const environmentKeybindings = useAtomValue(
    serverEnvironment.configValueAtom(props.threadRef?.environmentId ?? null),
    (config) => config?.keybindings,
  );
  // Replay only Cmd/Ctrl chords exclusive to allowed commands regardless of when; live resolution could
  // otherwise type in the composer.
  const mac = isMacPlatform(navigator.platform);
  const resolve = (shortcut: KeybindingShortcut): HtmlRenderShortcut => ({
    key: shortcut.key,
    metaKey: shortcut.metaKey || (shortcut.modKey && mac),
    ctrlKey: shortcut.ctrlKey || (shortcut.modKey && !mac),
    shiftKey: shortcut.shiftKey,
    altKey: shortcut.altKey,
  });
  const canForward = (command: KeybindingCommand) =>
    HTML_RENDER_SHORTCUT_COMMANDS.has(command) ||
    (command === "chat.citeSelection" && !!props.onCite && !!selection && !tooLong);
  // Fork: a key an allowed command now owns (Mod+D over the older diff.toggle rule) is not
  // blocked by that older rule.
  const allowedKeys = new Set(
    keybindings
      .filter((binding) => HTML_RENDER_SHORTCUT_COMMANDS.has(binding.command))
      .map((binding) => shortcutConflictKey(binding.shortcut)),
  );
  const blocked = [...keybindings, ...(environmentKeybindings ?? [])]
    .filter(
      (binding) =>
        !canForward(binding.command) && !allowedKeys.has(shortcutConflictKey(binding.shortcut)),
    )
    .map((binding) => resolve(binding.shortcut));
  const shortcutsByKey = new Map<string, HtmlRenderShortcut>();
  for (const { command, shortcut } of keybindings) {
    if (canForward(command) && (shortcut.metaKey || shortcut.ctrlKey || shortcut.modKey)) {
      shortcutsByKey.set(shortcutConflictKey(shortcut), resolve(shortcut));
    }
  }
  const shortcuts = [...shortcutsByKey.values()];
  const postShortcuts = () => {
    const frame = frameRef.current;
    const page = frame?.contentWindow;
    if (!frame || !page) return;
    postMessageFrom(
      frame.ownerDocument.defaultView ?? window,
      page,
      htmlRenderShortcutsMessage(shortcuts, blocked),
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts allowed and blocked shortcuts to the sandboxed iframe's window
  useEffect(postShortcuts, [blocked, shortcuts]);
  // Pages can forge key/code pairs; reject pairs matching other bindings and require named keys to match the
  // shortcut.
  const isShortcut = useEffectEvent(
    (key: NonNullable<ReturnType<typeof readHtmlRenderKeyDown>>) => {
      const matches = (shortcut: HtmlRenderShortcut) =>
        matchesKeybindingShortcut(key, { ...shortcut, modKey: false }, navigator.platform);
      const allowed = shortcuts.filter(matches);
      return (
        allowed.length > 0 &&
        !blocked.some(matches) &&
        (key.key.length === 1 ||
          key.key === "Dead" ||
          allowed.some((shortcut) => shortcut.key === normalizeEventKey(key.key)))
      );
    },
  );
  const openChangeRequestLink = useOpenChangeRequestLink(props.threadRef);
  const openIssueLink = useOpenIssueLink(props.threadRef);
  const openLink = useOpenLink(props.threadRef);
  const openThreadLink = useOpenThreadLink(props.threadRef);
  const open = useEffectEvent(
    (
      url: string,
      modifiers: { metaKey: boolean; ctrlKey: boolean; button?: number | undefined },
    ) => {
      if (modifiers.metaKey || modifiers.ctrlKey || modifiers.button === 1) {
        void openLink(url, { event: modifiers }).catch((cause: unknown) => console.error(cause));
        return;
      }
      const frame = frameRef.current;
      if (openThreadLink(url, frame?.ownerDocument !== document)) {
        if (frame?.closest("[data-card-stack]")) closeCardStack();
        return;
      }
      const event = {
        metaKey: modifiers.metaKey,
        ctrlKey: modifiers.ctrlKey,
        ...(modifiers.button === undefined ? {} : { button: modifiers.button }),
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      };
      if (
        props.threadRef !== undefined &&
        (openChangeRequestLink(event, url, undefined, props.threadRef.environmentId) ||
          openIssueLink(event, url, props.threadRef.environmentId))
      ) {
        return;
      }
      void openLink(url, { event: modifiers }).catch((cause: unknown) => console.error(cause));
    },
  );
  const { onFullscreenChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports fullscreen to the parent while the image viewer is open, and clears it on unmount
  useEffect(() => {
    if (expandedImage === null) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expandedImage, onFullscreenChange]);
  // Links, keys and images require frame focus and recent reader activity: a page can take
  // focus by script, so this blocks opens on load, though not a page that waits for the
  // reader's next input.
  const onFrameMessage = useEffectEvent((frame: HTMLIFrameElement, event: MessageEvent) => {
    const readyVersion = readHtmlRenderCardStatusReady(event.data);
    if (readyVersion !== undefined) {
      const wasLegacy = legacyFallbackRef.current;
      bridgeVersionRef.current = Math.max(bridgeVersionRef.current, readyVersion);
      if (readyVersion >= 3) {
        clearLegacyFallbackTimer();
        if (wasLegacy) {
          legacyFallbackRef.current = false;
          props.onLegacyCardStatus?.(false);
          postCardStatus(false, false);
        }
      }
      return;
    }
    const size = readHtmlRenderContentSize(event.data);
    if (size !== undefined) {
      report("hasHeight");
      followHeight(size.height, frame.clientWidth, (height) => {
        // A paused height can land after the frame is gone, and must not be saved for its next mount.
        if (frame.isConnected) props.onContentHeight?.(height, size);
      });
      return;
    }
    // Fork: keyboard choice & draft persistence on OUI pages (sandboxed iframe has an opaque
    // origin so localStorage is unavailable inside it; scope drafts strictly under t3:oui-draft:).
    if (typeof event.data === "object" && event.data !== null) {
      const { jsonrpc, id, method, params } = event.data as Record<string, unknown>;
      if (jsonrpc === "2.0" && typeof method === "string" && method.startsWith("oui/nav-")) {
        if (method === "oui/nav-ready") frame.dataset.ouiNav = "true";
        window.dispatchEvent(
          new CustomEvent("t3-fork:oui-nav", {
            detail: { frame, method, params, threadRef: props.threadRef },
          }),
        );
        return;
      }
      if (jsonrpc === "2.0" && typeof method === "string" && method.startsWith("oui/draft-")) {
        const rec =
          typeof params === "object" && params !== null
            ? (params as Record<string, unknown>)
            : null;
        const rawKey = typeof rec?.key === "string" ? rec.key.slice(0, 160) : "";
        const storageKey = rawKey ? `${ouiDraftPrefix(props.threadRef)}${rawKey}` : "";
        const pageId = frame.closest<HTMLElement>("[data-html-render-id]")?.dataset.htmlRenderId;
        if (method === "oui/draft-get" && (typeof id === "string" || typeof id === "number")) {
          let value: string | null = null;
          if (storageKey) {
            try {
              const saved = window.localStorage.getItem(storageKey);
              value = saved === null ? null : ouiDraftFor(saved, pageId);
            } catch {}
          }
          frame.contentWindow?.postMessage({ jsonrpc: "2.0", id, result: { value } }, "*");
          return;
        }
        if (method === "oui/draft-set" && storageKey && typeof rec?.value === "string") {
          if (rec.value.length <= 16_384) {
            try {
              window.localStorage.setItem(storageKey, signOuiDraft(rec.value, pageId));
            } catch {}
          }
          return;
        }
        if (method === "oui/draft-clear" && storageKey) {
          try {
            window.localStorage.removeItem(storageKey);
          } catch {}
          return;
        }
      }
    }
    // Fork: send into, or write to the composer of, this page's thread. Read before the
    // focus gate: an OUI answer sent with Enter from the composer counts as the reader's act.
    const threadRequest = readHtmlRenderThreadMessageRequest(event.data);
    if (threadRequest !== undefined) {
      const reply = (error?: string) =>
        frame.contentWindow?.postMessage(
          error === undefined
            ? htmlRenderResult(threadRequest.id)
            : htmlRenderError(threadRequest.id, error),
          "*",
        );
      if ("error" in threadRequest) {
        reply(threadRequest.error);
        return;
      }
      const now = Date.now();
      const refusal = refuseThreadMessage(frame, props.threadRef, now);
      if (refusal !== undefined || props.threadRef === undefined) {
        reply(refusal);
        return;
      }
      const cards = {
        waiting: readThreadShell(props.threadRef)?.source?.waitingCards,
        shown: shownCards(readThreadTurnItems(props.threadRef)),
        closed: verifiedClosedCardsForThread(props.threadRef),
      };
      if (signsForOtherCard(threadRequest.text, props, cards)) {
        reply(HTML_RENDER_THREAD_MESSAGE_ERRORS.otherCard);
        return;
      }
      lastThreadMessageAt.set(frame, now);
      delete frame.dataset.ouiNavSubmitAt;
      const detail: HtmlRenderThreadMessageDetail = {
        frame,
        threadRef: props.threadRef,
        kind: threadRequest.kind,
        text:
          threadRequest.kind === "send"
            ? signedByPage(threadRequest.text, props, cards)
            : threadRequest.text,
        reply,
      };
      const claimed = !window.dispatchEvent(
        new CustomEvent(HTML_RENDER_THREAD_MESSAGE_EVENT, { cancelable: true, detail }),
      );
      if (!claimed) reply(HTML_RENDER_THREAD_MESSAGE_ERRORS.threadNotOpen);
      return;
    }
    const active = frame.ownerDocument.activeElement;
    if (props.onCite || props.onAskInSideChat) {
      const selected = readHtmlRenderSelection(event.data);
      if (selected !== undefined) {
        if (
          active === frame ||
          (selected === null &&
            (!menuRef.current?.contains(active) || isHtmlRenderSelectionScrolled(event.data)))
        ) {
          setSelection(selected);
        }
        return;
      }
      // Fork: fullscreen dialogs sit outside the timeline viewport, so they handle t3/selection here.
      if (props.selectionBridge && !frame.closest("[data-assistant-citation-viewport]")) {
        const bridgeParams = htmlSelectionParams(event.data);
        if (bridgeParams !== undefined) {
          if (bridgeParams === null) {
            if (active === frame || !menuRef.current?.contains(active)) setSelection(null);
            return;
          }
          if (bridgeParams.focus === true) {
            if (active === frame) menuRef.current?.focus({ preventScroll: true });
            return;
          }
          if ("target" in bridgeParams || active !== frame) return;
          const captured = readHtmlSelection(event.data);
          if (captured) {
            setSelection({
              text: captured.selector.text,
              left: captured.rect.left,
              top: captured.rect.top,
              bottom: captured.rect.top + captured.rect.height,
            });
          } else if (bridgeParams.tooLong === true) {
            const rect = readHtmlSelectionRect(bridgeParams.rect);
            if (rect) {
              setSelection({
                text: "x".repeat(ASSISTANT_CITATION_MAX_TEXT_LENGTH + 1),
                left: rect.left,
                top: rect.top,
                bottom: rect.top + rect.height,
              });
            }
          } else {
            setSelection(null);
          }
          return;
        }
      }
    }
    if (active !== frame) return;
    const key = readHtmlRenderKeyDown(event.data);
    // Escape does not grant transient user activation.
    if (key?.key === "Escape") {
      if (expandedImage === null) props.onUnhandledEscape?.();
      return;
    }
    const view = frame.ownerDocument.defaultView ?? window;
    if (view.navigator.userActivation?.isActive === false) return;
    const linkRequest = readHtmlRenderLinkRequest(event.data);
    if (linkRequest !== undefined) {
      open(linkRequest.url, linkRequest);
      frame.contentWindow?.postMessage(htmlRenderResult(linkRequest.id), "*");
      return;
    }
    if (key !== undefined) {
      // Fork: over the card stack these keys act on the card, also from its comment field.
      const forStack =
        (isCardDoneKey(key) || isComposeKey(key) || cardJumpIndex(key) !== null) &&
        frame.closest("[data-card-stack]") !== null;
      if (forStack || isShortcut(key)) {
        // A page can report any key. Focus the toolbar so Enter cannot activate a button.
        if (resolveShortcutCommand(key, keybindings) === "chat.citeSelection") {
          pendingCite.current = { chord: key, held: { ...key, modKey: false } };
          menuRef.current?.focus({ preventScroll: true });
          return;
        }
        frame.dispatchEvent(
          new view.KeyboardEvent("keydown", { ...key, view, bubbles: true, cancelable: true }),
        );
      }
      return;
    }
    const imageRequest = readHtmlRenderImageRequest(event.data);
    if (imageRequest !== undefined) {
      setExpandedImage({ images: [...imageRequest.images], index: imageRequest.index });
    }
  });
  // Attach at commit because a fast page may post its initial height before passive effects run.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches a window message listener for the iframe at commit, before its first height post
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source === frame.contentWindow) onFrameMessage(frame, event);
    };
    // A frame in a thread pop-out posts to the pop-out's window.
    const view = frame.ownerDocument.defaultView ?? window;
    view.addEventListener("message", onMessage);
    return () => view.removeEventListener("message", onMessage);
  }, [frameRef]);
  return (
    <>
      <iframe
        ref={frameRef}
        src={src}
        data-html-selection-bridge={props.selectionBridge || undefined}
        title={props.title}
        // Never allow-same-origin: the opaque origin keeps the page out of the app's session.
        sandbox="allow-scripts allow-forms"
        // Lets a page's video or image viewer take the screen. Fork: clipboard-write lets a
        // page's copy buttons (OUI CodeBlock) write on a click; the page still cannot read it.
        allow="fullscreen; clipboard-write"
        loading={props.onUnhandledEscape === undefined && !props.selectionBridge ? "lazy" : "eager"}
        onLoad={(event) => {
          setLoaded(true);
          setSelection(null);
          report("hasLoaded");
          const frame = event.currentTarget;
          // A navigation can leave the frame element focused while keys still go to the old document.
          if (
            props.onUnhandledEscape !== undefined &&
            frame.ownerDocument.activeElement === frame
          ) {
            frame.contentWindow?.focus();
          }
          // Covers a theme change that landed while the page was loading.
          postTheme();
          postShortcuts();
          // Reset per-document bridge state on every load so reloading from v3 to a legacy v2
          // document re-probes via the v3 status ack before falling back to legacy v2.
          clearLegacyFallbackTimer();
          bridgeVersionRef.current = 0;
          if (legacyFallbackRef.current) {
            legacyFallbackRef.current = false;
            props.onLegacyCardStatus?.(false);
          }
          postCardStatus(false, false);
          legacyFallbackTimerRef.current = setTimeout(() => sendLegacyCardStatus(), 50);
          props.onLoad?.();
          if (props.selectionBridge) {
            frameRef.current?.setAttribute("data-html-selection-ready", "true");
            frameRef.current?.dispatchEvent(
              new Event("t3-html-selection-ready", { bubbles: true }),
            );
          }
        }}
        // Match the blank document's scheme to avoid dark-mode white flashes, then follow the app after load.
        className={cn("border-0 scheme-light", reveal, props.className)}
        style={loaded ? { colorScheme: theme.appearance } : undefined}
      />
      {(props.onCite || props.onAskInSideChat) && selection ? (
        <AssistantSelectionMenu
          ref={(menu) => {
            menuRef.current = menu;
            if (!menu) return;
            const frame = frameRef.current;
            if (!frame) return;
            const view = frame.ownerDocument.defaultView ?? window;
            const box = frame.getBoundingClientRect();
            // The expanded preview is zoomed; the page reports its own unzoomed pixels.
            const zoom = box.width / frame.offsetWidth || 1;
            const size = menu.getBoundingClientRect();
            const position = resolveSelectionToolbarPosition({
              bounds: intersectSelectionRects(box, selectionClipRects(frame.parentElement)),
              viewport: { width: view.innerWidth, height: view.innerHeight },
              selection: {
                top: box.top + selection.top * zoom,
                bottom: box.top + selection.bottom * zoom,
              },
              anchorLeft: box.left + selection.left * zoom,
              size,
            });
            menu.style.left = `${(position.x - box.left) / zoom}px`;
            menu.style.top = `${(position.y - box.top) / zoom}px`;
          }}
          citeButtonRef={citeButtonRef}
          onKeyUp={(event) => {
            const pending = pendingCite.current;
            if (!pending || !event.isTrusted || event.target !== event.currentTarget) return;
            // Both physical keys can release the same modifier before the trigger key.
            const modifier = normalizeModifierKey(event.key);
            if (modifier && pending.chord[modifier]) {
              pendingCite.current = {
                ...pending,
                held: { ...pending.held, [modifier]: event[modifier] },
              };
              return;
            }
            pendingCite.current = null;
            if (
              event.code === pending.chord.code &&
              matchesKeybindingShortcutModifiers(event, pending.held, navigator.platform) &&
              resolveShortcutCommand({ ...pending.chord, key: event.key }, keybindings) ===
                "chat.citeSelection"
            )
              citeButtonRef.current?.click();
          }}
          className="absolute w-max max-w-full"
          onBlur={(event) => {
            pendingCite.current = null;
            if (
              event.relatedTarget !== frameRef.current &&
              !event.currentTarget.contains(event.relatedTarget)
            )
              setSelection(null);
          }}
          tooLong={!!tooLong}
          onCite={selectionAction(props.onCite)}
          onAskInSideChat={selectionAction(props.onAskInSideChat)}
          dismiss={() => setSelection(null)}
        />
      ) : null}
      {expandedImage !== null ? (
        <ExpandedImageDialog preview={expandedImage} onClose={() => setExpandedImage(null)} />
      ) : null}
    </>
  );
}
