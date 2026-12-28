import { useEffect } from "react";

/**
 * Fork: keyboard control for OUI pages from the composer (armed on empty composer,
 * full Card Mode on Up/Space/Shift+Arrows, Tab between question groups, Cmd+Enter send+next).
 */
const COMPOSER_EDITOR = '[data-chat-composer-overlay] [contenteditable="true"]';
const OUI_FRAME_SELECTOR = '[data-chat-column] iframe[data-oui-nav="true"]';

interface NavDetail {
  readonly frame: HTMLIFrameElement;
  readonly method: string;
  readonly params?: { top?: number; bottom?: number; count?: number; drawers?: number };
}

function send(frame: HTMLIFrameElement, action: string) {
  // The page may send its answer into the thread for a short while after this (see
  // BrowserDocumentFrame); the page cannot set this attribute itself.
  if (action === "submit" || action === "submit-next") {
    frame.dataset.ouiNavSubmitAt = String(Date.now());
  }
  frame.contentWindow?.postMessage({ jsonrpc: "2.0", method: "oui/nav", params: { action } }, "*");
}

function getComposer(): HTMLElement | null {
  return document.querySelector<HTMLElement>(COMPOSER_EDITOR);
}

function isComposerEmpty(editor: HTMLElement | null): boolean {
  if (!editor) return true;
  return (editor.textContent ?? "").replace(/\u200b/g, "").trim().length === 0;
}

function caretOnFirstLine(editor: HTMLElement): boolean {
  if (isComposerEmpty(editor)) return true;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return false;
  const rect = selection.getRangeAt(0).getClientRects()[0];
  if (!rect) return false;
  const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight) || 20;
  return rect.top - editor.getBoundingClientRect().top < lineHeight * 1.5;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight)
      return node;
  }
  return null;
}

function ouiFrames(): HTMLIFrameElement[] {
  return [...document.querySelectorAll<HTMLIFrameElement>(OUI_FRAME_SELECTOR)].filter(
    (f) => f.isConnected && f.getClientRects().length > 0,
  );
}

function isModalOrOverlayOpen(): boolean {
  return Boolean(
    document.querySelector(
      '[role="dialog"], [data-slot="command-dialog"], [data-model-picker-open="true"]',
    ),
  );
}

export function OuiNavControl() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window key and page-message listeners for keyboard control on OUI pages
  useEffect(() => {
    let active: HTMLIFrameElement | null = null;
    let armed: HTMLIFrameElement | null = null;
    let dismissedFor: HTMLIFrameElement | null = null;

    const disarm = () => {
      if (armed && armed.isConnected) send(armed, "exit");
      armed = null;
    };

    const leave = (markDismissed = false) => {
      if (active && active.isConnected) {
        if (markDismissed) dismissedFor = active;
        send(active, "exit");
      }
      active = null;
    };

    const armLatest = () => {
      if (active && active.isConnected) return;
      if (isModalOrOverlayOpen()) return;
      const editor = getComposer();
      if (!isComposerEmpty(editor)) {
        disarm();
        return;
      }
      const frames = ouiFrames();
      const latest = frames[frames.length - 1] ?? null;
      if (!latest || latest === dismissedFor) {
        if (armed && armed !== latest) disarm();
        return;
      }
      if (armed === latest) return;
      if (armed && armed.isConnected) send(armed, "exit");
      armed = latest;
      send(latest, "arm");
    };

    const switchCard = (delta: -1 | 1): boolean => {
      const frames = ouiFrames();
      if (!frames.length) return false;
      const cur = active ?? armed;
      const curIdx = cur ? frames.indexOf(cur) : frames.length - 1;
      const nextIdx =
        cur === null ? frames.length - 1 : Math.max(0, Math.min(frames.length - 1, curIdx + delta));
      const target = frames[nextIdx];
      if (!target) return false;
      if (active && active !== target && active.isConnected) send(active, "exit");
      if (armed && armed !== target && armed.isConnected) send(armed, "exit");
      armed = null;
      dismissedFor = null;
      active = target;
      target.scrollIntoView({ behavior: "smooth", block: "nearest" });
      send(target, "enter");
      return true;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || isModalOrOverlayOpen()) return;

      const editor =
        event.target instanceof HTMLElement
          ? event.target.closest<HTMLElement>(COMPOSER_EDITOR)
          : null;
      const inOtherInput =
        !editor &&
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          /^(?:INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName));
      if (inOtherInput) return;

      const hasMod = event.metaKey || event.ctrlKey;

      // Cmd/Ctrl+Enter while active (or armed) -> send OUI card answer and go to next thread.
      if (hasMod && !event.altKey && event.key === "Enter") {
        const target = active && active.isConnected ? active : null;
        if (target) {
          event.preventDefault();
          event.stopPropagation();
          send(target, "submit-next");
          active = null;
          return;
        }
        return;
      }

      if (hasMod || event.altKey) {
        if (active) leave();
        return;
      }

      if (active) {
        if (!active.isConnected) {
          active = null;
          return;
        }
        if (event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault();
          event.stopPropagation();
          switchCard(event.key === "ArrowUp" ? -1 : 1);
          return;
        }
        if (!event.shiftKey && event.code === "Digit1") {
          event.preventDefault();
          event.stopPropagation();
          send(active, "drawer-1");
          return;
        }
        if (!event.shiftKey && event.code === "Digit2") {
          event.preventDefault();
          event.stopPropagation();
          send(active, "drawer-2");
          return;
        }
        if (!event.shiftKey && event.code === "KeyC") {
          event.preventDefault();
          event.stopPropagation();
          const target = active;
          active = null;
          target.focus();
          send(target, "comment");
          return;
        }
        if (event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          send(active, event.shiftKey ? "shift-tab" : "tab");
          return;
        }
        const action =
          event.key === "ArrowUp"
            ? "up"
            : event.key === "ArrowDown"
              ? "down"
              : event.key === " "
                ? "toggle"
                : event.key === "Enter" && !event.shiftKey
                  ? "submit"
                  : event.key === "Escape"
                    ? "exit"
                    : null;
        if (action === null) {
          // Any normal letter leaves Card Mode cleanly and types straight into the composer.
          leave();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (action === "exit") {
          leave(true);
          return;
        }
        send(active, action);
        if (action === "submit") active = null;
        return;
      }

      const composerEl = editor ?? getComposer();
      const emptyComposer = isComposerEmpty(composerEl);
      if (emptyComposer && !event.defaultPrevented) {
        const frames = ouiFrames();
        const latest = frames[frames.length - 1] ?? null;
        if (latest && latest !== dismissedFor) {
          if (!event.shiftKey && event.code === "Digit1") {
            event.preventDefault();
            event.stopPropagation();
            armed = latest;
            send(latest, "drawer-1");
            return;
          }
          if (!event.shiftKey && event.code === "Digit2") {
            event.preventDefault();
            event.stopPropagation();
            armed = latest;
            send(latest, "drawer-2");
            return;
          }
          if (!event.shiftKey && event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            armed = null;
            active = latest;
            send(latest, "toggle");
            return;
          }
          if (event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            event.stopPropagation();
            switchCard(event.key === "ArrowUp" ? -1 : 1);
            return;
          }
          if (event.key === "Escape" && armed) {
            event.preventDefault();
            event.stopPropagation();
            dismissedFor = armed;
            disarm();
            return;
          }
          // Any printable character disarms the soft ring and lets the composer receive the key.
          if (event.key.length === 1 && armed) {
            disarm();
          }
        }
      }

      if (event.key !== "ArrowUp" || event.shiftKey || event.defaultPrevented) return;
      if (editor && !caretOnFirstLine(editor)) return;
      const frames = ouiFrames();
      const frame = frames[frames.length - 1];
      if (!frame) return;
      event.preventDefault();
      event.stopPropagation();
      armed = null;
      dismissedFor = null;
      active = frame;
      send(frame, "enter");
    };

    const onInput = (event: Event) => {
      if (event.target instanceof HTMLElement && event.target.closest(COMPOSER_EDITOR)) {
        if (!isComposerEmpty(event.target.closest<HTMLElement>(COMPOSER_EDITOR))) {
          if (armed) disarm();
        } else {
          dismissedFor = null;
          armLatest();
        }
      }
    };

    const onNav = (event: Event) => {
      const { frame, method, params } = (event as CustomEvent<NavDetail>).detail;
      if (method === "oui/nav-ready") {
        if (dismissedFor && !dismissedFor.isConnected) dismissedFor = null;
        requestAnimationFrame(armLatest);
        return;
      }
      if (method === "oui/nav-exit" && frame === active) {
        active = null;
        requestAnimationFrame(armLatest);
        return;
      }
      if (method === "oui/nav-next-thread") {
        active = null;
        armed = null;
        window.dispatchEvent(new CustomEvent("t3-fork:thread-next"));
        return;
      }
      if (method === "oui/nav-focus-composer") {
        active = null;
        getComposer()?.focus();
        requestAnimationFrame(armLatest);
        return;
      }
      if (method !== "oui/nav-focus" || frame !== active || params?.top === undefined) return;
      const scroller = scrollParent(frame);
      if (!scroller) return;
      const box = scroller.getBoundingClientRect();
      const itemTop = frame.getBoundingClientRect().top + params.top;
      const itemBottom = frame.getBoundingClientRect().top + (params.bottom ?? params.top + 24);
      // The composer covers the lower part of the list; keep the option above it.
      if (itemTop < box.top + 48 || itemBottom > box.bottom - 180)
        scroller.scrollBy({ top: itemTop - (box.top + box.height * 0.35), behavior: "smooth" });
    };

    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest(COMPOSER_EDITOR)) {
        requestAnimationFrame(armLatest);
      }
    };

    const onFocusOut = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest(COMPOSER_EDITOR)) {
        // Keep Card Mode when focus didn't move into another text input.
        const next = event.relatedTarget;
        if (next instanceof HTMLIFrameElement && next.dataset.ouiNav === "true") {
          active = null;
          disarm();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("input", onInput, true);
    window.addEventListener("t3-fork:oui-nav", onNav);
    window.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("focusout", onFocusOut, true);
    const armTimer = window.setTimeout(armLatest, 120);
    return () => {
      window.clearTimeout(armTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("input", onInput, true);
      window.removeEventListener("t3-fork:oui-nav", onNav);
      window.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("focusout", onFocusOut, true);
    };
  }, []);
  return null;
}
