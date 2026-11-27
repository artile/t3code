import { useEffect } from "react";

/**
 * Fork: pick an option on the latest OUI page from the composer. On the composer's first line,
 * Up moves the keyboard onto the page's options (the recommended one first); Up/Down move,
 * Space ticks, Enter sends the page's answer, Esc or Down past the last option comes back.
 * Focus stays in the composer: the page only draws the ring (see tools/oui/shell.html).
 */
const COMPOSER_EDITOR = '[data-chat-composer-overlay] [contenteditable="true"]';

interface NavDetail {
  readonly frame: HTMLIFrameElement;
  readonly method: string;
  readonly params?: { top?: number; bottom?: number };
}

function send(frame: HTMLIFrameElement, action: string) {
  // The page may send its answer into the thread for a short while after this (see
  // BrowserDocumentFrame); the page cannot set this attribute itself.
  if (action === "submit") frame.dataset.ouiNavSubmitAt = String(Date.now());
  frame.contentWindow?.postMessage({ jsonrpc: "2.0", method: "oui/nav", params: { action } }, "*");
}

function caretOnFirstLine(editor: HTMLElement): boolean {
  if ((editor.textContent ?? "").trim().length === 0) return true;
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

export function OuiNavControl() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window key and page-message listeners for keyboard choice on OUI pages
  useEffect(() => {
    let active: HTMLIFrameElement | null = null;
    const leave = () => {
      if (active) send(active, "exit");
      active = null;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        if (active) leave();
        return;
      }
      if (active) {
        if (!active.isConnected) {
          active = null;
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
          leave();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        send(active, action);
        if (action === "submit" || action === "exit") active = null;
        return;
      }
      if (event.key !== "ArrowUp" || event.shiftKey || event.defaultPrevented) return;
      const editor =
        event.target instanceof HTMLElement
          ? event.target.closest<HTMLElement>(COMPOSER_EDITOR)
          : null;
      if (!editor || !caretOnFirstLine(editor)) return;
      const frames = document.querySelectorAll<HTMLIFrameElement>(
        '[data-chat-column] iframe[data-oui-nav="true"]',
      );
      const frame = frames[frames.length - 1];
      if (!frame) return;
      event.preventDefault();
      event.stopPropagation();
      active = frame;
      send(frame, "enter");
    };
    const onNav = (event: Event) => {
      const { frame, method, params } = (event as CustomEvent<NavDetail>).detail;
      if (method === "oui/nav-exit" && frame === active) active = null;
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
    const onFocusOut = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest(COMPOSER_EDITOR)) leave();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("t3-fork:oui-nav", onNav);
    window.addEventListener("focusout", onFocusOut, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("t3-fork:oui-nav", onNav);
      window.removeEventListener("focusout", onFocusOut, true);
    };
  }, []);
  return null;
}
