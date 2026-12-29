import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";

import { planAdvanceToNextThread } from "../advanceToNextThread";
import {
  askCardStack,
  CARD_SHOWN_EVENT,
  cardJumpIndex,
  hasJustAdvanced,
  isCardDoneKey,
  isComposeKey,
  toggleComposing,
} from "../cosmos/cardStack";

/**
 * Fork: keyboard control for OUI pages. An empty composer arms the last card; Card Mode then ends
 * only on text, a sent answer or Escape. While the card stack (CardStackOverlay) is open all keys
 * belong to its card: its hidden input stands in for the composer and feeds the comment field.
 */
const COMPOSER_EDITOR = '[data-chat-composer-overlay] [contenteditable="true"]';
const FRONT_INPUT = "[data-oui-focus-input]";
const TEXT_FIELD = `${COMPOSER_EDITOR}, ${FRONT_INPUT}`;
const OUI_FRAME_SELECTOR = ':is([data-chat-column], [data-oui-focus]) iframe[data-oui-nav="true"]';

const EDITING_KEY = /^(?:Backspace|Delete|ArrowLeft|ArrowRight|Home|End)$/;

interface NavDetail {
  readonly frame: HTMLIFrameElement;
  readonly method: string;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly params?: {
    top?: number;
    bottom?: number;
    picked?: boolean;
    /** How many options the page offers. */
    count?: number;
    key?: string;
    code?: string;
    shiftKey?: boolean;
    /** The page can put text into its comment field. */
    commentText?: boolean;
  };
}

type ScrollKey = Pick<KeyboardEvent, "key" | "altKey" | "metaKey" | "ctrlKey" | "repeat">;

interface NavKey {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
}

/** The card action a bare key means in Card Mode; null when the key has none. */
function cardAction({ key, code, shiftKey }: NavKey): string | null {
  if (key === "Tab") return shiftKey ? "shift-tab" : "tab";
  if (shiftKey) {
    if (key === "ArrowUp") return "previous-card";
    return key === "ArrowDown" ? "next-card" : null;
  }
  if (code === "Digit1" || code === "Numpad1") return "drawer-1";
  if (code === "Digit2" || code === "Numpad2") return "drawer-2";
  if (code === "KeyC") return "comment";
  if (key === "ArrowUp") return "up";
  if (key === "ArrowDown") return "down";
  if (key === " ") return "toggle";
  if (key === "Enter") return "submit";
  return key === "Escape" ? "exit" : null;
}

/** The way from card to card while one is in front of the chat. */
function cardStep({ key, shiftKey }: NavKey): -1 | 1 | null {
  if (key === "ArrowRight" || (shiftKey && key === "ArrowDown")) return 1;
  return key === "ArrowLeft" || (shiftKey && key === "ArrowUp") ? -1 : null;
}

function send(frame: HTMLIFrameElement, action: string, text?: string) {
  // The page may send its answer into the thread for a short while after this (see
  // BrowserDocumentFrame); the page cannot set this attribute itself.
  if (action === "submit" || action === "submit-next") {
    frame.dataset.ouiNavSubmitAt = String(Date.now());
  }
  frame.contentWindow?.postMessage(
    { jsonrpc: "2.0", method: "oui/nav", params: { action, text } },
    "*",
  );
}

function getComposer(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(FRONT_INPUT) ??
    document.querySelector<HTMLElement>(COMPOSER_EDITOR)
  );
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

function cardInFront(): boolean {
  return document.querySelector("[data-oui-focus]") !== null;
}

function ouiFrames(): HTMLIFrameElement[] {
  const inFront = cardInFront();
  return [...document.querySelectorAll<HTMLIFrameElement>(OUI_FRAME_SELECTOR)].filter(
    (f) =>
      f.getClientRects().length > 0 &&
      (!inFront || f.closest("[data-oui-focus]") !== null) &&
      f.closest("[data-oui-warm]") === null,
  );
}

/** A dialog owns the keys while it is modal or holds focus; the thread details popover does not. */
function isModalOrOverlayOpen(): boolean {
  const holder = document.activeElement?.closest(
    '[role="dialog"], [role="alertdialog"], [role="menu"]',
  );
  return (
    document.querySelector(
      '[aria-modal="true"]:not([data-card-stack]), [data-slot="command-dialog"], [data-model-picker-open="true"]',
    ) !== null ||
    (holder != null && !holder.matches("[data-card-stack]"))
  );
}

export function OuiNavControl() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window key and page-message listeners for keyboard control on OUI pages
  useEffect(() => {
    let active: HTMLIFrameElement | null = null;
    let armed: HTMLIFrameElement | null = null;
    let dismissedFor: HTMLIFrameElement | null = null;
    const threadRefs = new WeakMap<HTMLIFrameElement, ScopedThreadRef>();
    const picked = new WeakMap<HTMLIFrameElement, boolean>();
    const optionCounts = new WeakMap<HTMLIFrameElement, number>();
    const takesText = new WeakSet<HTMLIFrameElement>();
    const nextThreadPlans = new WeakMap<HTMLIFrameElement, () => void>();

    const latestFrame = () => ouiFrames().at(-1) ?? null;
    const focusComposer = () => getComposer()?.focus({ preventScroll: true });

    const disarm = () => {
      if (armed?.isConnected) send(armed, "exit");
      armed = null;
    };

    const arm = (frame: HTMLIFrameElement) => {
      if (armed && armed !== frame) disarm();
      armed = frame;
      send(frame, "arm");
    };

    const armLatest = (keepArmed = true) => {
      if (active?.isConnected || isModalOrOverlayOpen()) return;
      active = null;
      if (!isComposerEmpty(getComposer())) {
        disarm();
        return;
      }
      if (keepArmed && armed?.isConnected) return;
      const latest = latestFrame();
      if (!latest || latest === dismissedFor) {
        if (armed !== latest) disarm();
        return;
      }
      if (armed !== latest) arm(latest);
    };

    // Ends Card Mode; the card stays armed while the composer is empty.
    const stepDown = () => {
      const frame = active;
      active = null;
      if (!frame?.isConnected) {
        armLatest();
        return;
      }
      if (isComposerEmpty(getComposer())) arm(frame);
      else send(frame, "exit");
    };

    const activate = (frame: HTMLIFrameElement, action: string) => {
      if (active && active !== frame && active.isConnected) send(active, "exit");
      if (armed !== frame) disarm();
      armed = null;
      dismissedFor = null;
      active = frame;
      send(frame, action);
    };

    const switchCard = (delta: -1 | 1): boolean => {
      const frames = ouiFrames();
      const current = active ?? armed;
      const index = current ? frames.indexOf(current) : -1;
      const target =
        index === -1
          ? frames.at(-1)
          : frames[Math.max(0, Math.min(frames.length - 1, index + delta))];
      if (!target) return false;
      target.scrollIntoView({ behavior: "smooth", block: "nearest" });
      activate(target, "enter");
      return true;
    };

    // Sending can move this thread in the sidebar, so the next thread is chosen before the send.
    const planNextThread = (frame: HTMLIFrameElement) => {
      const threadRef = threadRefs.get(frame);
      const plan = threadRef ? planAdvanceToNextThread(threadRef) : null;
      if (plan) nextThreadPlans.set(frame, plan);
    };

    // The stack moves on after every answer, so there Enter does the same.
    const submitNext = (frame: HTMLIFrameElement) => {
      if (!cardInFront()) planNextThread(frame);
      send(frame, cardInFront() ? "submit" : "submit-next");
      active = null;
      armed = null;
    };

    const runInCardMode = (frame: HTMLIFrameElement, action: string) => {
      if (action === "previous-card" || action === "next-card") {
        switchCard(action === "previous-card" ? -1 : 1);
      } else if (action === "comment") {
        active = null;
        armed = null;
        frame.focus();
        send(frame, "comment");
      } else if (action === "exit") {
        stepDown();
      } else if (action === "submit") {
        // The page arms itself again once it has read its answer.
        send(frame, "submit");
        active = null;
        armed = frame;
      } else {
        send(frame, action);
      }
    };

    /** The keys that act on the stack, not on its card. */
    const actOnStack = (key: NavKey & { readonly repeat?: boolean }) => {
      const step = cardStep(key);
      if (step === null && key.key !== "Escape" && key.key !== "Backspace") return false;
      if (key.repeat) return true;
      if (step !== null) askCardStack({ type: "step", step });
      else if (key.key === "Escape") askCardStack({ type: "close" });
      else askCardStack({ type: "aside" });
      return true;
    };

    /** Scrolls a long card in the stack; Alt with an arrow, a page key, or an arrow with no option. */
    const scrollStack = (event: ScrollKey, noOptions: boolean) => {
      const { key } = event;
      const line = (event.altKey && !event.metaKey && !event.ctrlKey) || noOptions;
      const page = !event.altKey && !event.metaKey && !event.ctrlKey;
      const scroller = document.querySelector("[data-oui-focus]");
      if (!scroller) return false;
      const height = scroller.clientHeight;
      const by =
        line && key === "ArrowDown"
          ? 140
          : line && key === "ArrowUp"
            ? -140
            : page && (key === "PageDown" || (noOptions && key === " "))
              ? height * 0.85
              : page && key === "PageUp"
                ? -height * 0.85
                : null;
      if (by === null) return false;
      scroller.scrollBy({ top: by, behavior: event.repeat ? "auto" : "smooth" });
      return true;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || isModalOrOverlayOpen()) return;

      const target = event.target instanceof HTMLElement ? event.target : null;
      // The limits panel moves its own selection with these keys.
      if (target?.closest("[data-sidebar-usage-meter]")) return;
      const editor = target?.closest<HTMLElement>(TEXT_FIELD) ?? null;
      const inOtherInput =
        !editor &&
        target !== null &&
        (target.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      const consume = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      // These act on the stack from its own text fields too, never on the thread behind it.
      if (cardInFront() && isComposeKey(event)) {
        consume();
        if (!event.repeat) toggleComposing();
        return;
      }
      if (isCardDoneKey(event) && cardInFront()) {
        consume();
        if (!event.repeat) askCardStack({ type: "done" });
        return;
      }
      if (cardInFront()) {
        const jumpIndex = cardJumpIndex(event);
        if (jumpIndex !== null) {
          consume();
          if (!event.repeat) askCardStack({ type: "jump", index: jumpIndex });
          return;
        }
      }
      if (event.key === "Enter" && cardInFront() && hasJustAdvanced()) {
        consume();
        return;
      }
      if (inOtherInput) return;
      if (active && !active.isConnected) active = null;
      // Not Mod+O: that opens the project in the favorite editor, also behind a card.
      if (event.metaKey && event.code === "KeyI" && !event.shiftKey && cardInFront()) {
        consume();
        askCardStack({ type: "open-thread" });
        return;
      }
      if (cardInFront()) {
        const front = active ?? latestFrame();
        const noOptions = front !== null && !event.shiftKey && optionCounts.get(front) === 0;
        if (scrollStack(event, noOptions)) {
          consume();
          return;
        }
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        // Same chord as the composer's "Send and Go to Next Thread".
        if (event.key !== "Enter" || event.altKey || event.shiftKey || event.repeat) return;
        const composerEmpty = isComposerEmpty(editor ?? getComposer());
        const frame =
          active ??
          (event.metaKey && composerEmpty && armed?.isConnected && picked.get(armed)
            ? armed
            : null);
        if (!frame) return;
        consume();
        submitNext(frame);
        return;
      }

      const composerEmpty = isComposerEmpty(editor ?? getComposer());
      const action = cardAction(event);
      if (cardInFront()) {
        if (actOnStack(event)) {
          consume();
          return;
        }
        if (event.code === "KeyN" && !event.shiftKey) {
          consume();
          if (!event.repeat) toggleComposing();
          return;
        }
        // A plan or a permission has no page; it reads its own keys.
        if (document.querySelector("[data-oui-plain]")) return;
        // The first move lights the recommended option; Space and Enter then act on it.
        if (!active && (action === "up" || action === "down" || /tab$/.test(action ?? ""))) {
          consume();
          const card = latestFrame();
          if (card) activate(card, "enter");
          return;
        }
        const front = action === "comment" && !active ? latestFrame() : null;
        if (front) {
          consume();
          runInCardMode(front, "comment");
          return;
        }
        if (action === "submit" && !active) {
          // Nothing chosen yet: Enter does nothing, and adds no line to the hidden input.
          consume();
          if (!event.repeat && armed?.isConnected && picked.get(armed)) submitNext(armed);
          return;
        }
      }

      if (active) {
        if (action !== null) {
          consume();
          if (event.repeat && action === "submit") return;
          runInCardMode(active, action);
          return;
        }
        // Text goes to the composer; Shift, F-keys and the like leave Card Mode as it is.
        const editsDraft = !composerEmpty && EDITING_KEY.test(event.key);
        if (event.key.length === 1 || editsDraft) stepDown();
        return;
      }

      if (event.defaultPrevented) return;
      if (composerEmpty) {
        const card = (armed?.isConnected ? armed : null) ?? latestFrame();
        if (card && card !== dismissedFor) {
          const digit = action === "drawer-1" || action === "drawer-2";
          // An open question from the agent takes bare digits itself.
          if (digit && !document.querySelector("[data-pending-user-input-options]")) {
            consume();
            if (armed !== card) arm(card);
            send(card, action);
            return;
          }
          if (action === "toggle") {
            consume();
            activate(card, "toggle");
            return;
          }
          if (action === "exit" && armed) {
            // Lets a digit reach the composer. Escape goes on to T3, where it can stop the agent.
            dismissedFor = armed;
            disarm();
            return;
          }
          if (event.key.length === 1) disarm();
        }
        if (
          (action === "previous-card" || action === "next-card") &&
          switchCard(action === "previous-card" ? -1 : 1)
        ) {
          consume();
          return;
        }
      }

      if (action !== "up" || (editor && !caretOnFirstLine(editor))) return;
      const frame = (armed?.isConnected ? armed : null) ?? latestFrame();
      if (!frame) return;
      consume();
      activate(frame, "enter");
    };

    // A card that has focus sends its bare keys here, so one state decides for both sides.
    const onCardKey = (frame: HTMLIFrameElement, key: NavKey) => {
      if (document.activeElement !== frame || isModalOrOverlayOpen()) return;
      if (cardInFront()) {
        const plain = { altKey: false, metaKey: false, ctrlKey: false, repeat: false };
        if (actOnStack(key) || scrollStack({ ...plain, key: key.key }, false)) return;
      }
      const action = cardAction(key);
      if (action === null) return;
      // A page can forge a key. Escape gives no user activation, and does nothing to guard.
      if (action !== "exit" && navigator.userActivation?.isActive === false) return;
      focusComposer();
      if (active !== frame) {
        if (action === "exit") {
          armLatest();
          return;
        }
        activate(frame, action === "up" || action === "down" ? "enter" : "resume");
        if (action === "up" || action === "down") return;
      }
      runInCardMode(frame, action);
    };

    const commentOnFrontCard = (input: HTMLTextAreaElement) => {
      const text = input.value;
      const frame = latestFrame();
      // The card still loads: its text waits in the input until the page is ready.
      if (text.length === 0 || !frame) return;
      input.value = "";
      if (!takesText.has(frame)) {
        askCardStack({ type: "open-thread", text });
        return;
      }
      active = null;
      armed = frame;
      frame.focus();
      send(frame, "comment", text);
    };

    const onInput = (event: Event) => {
      if (!(event.target instanceof HTMLElement)) return;
      if (event.target instanceof HTMLTextAreaElement && event.target.matches(FRONT_INPUT)) {
        if (!(event instanceof InputEvent && event.isComposing)) commentOnFrontCard(event.target);
        return;
      }
      const editor = event.target.closest<HTMLElement>(COMPOSER_EDITOR);
      if (!editor) return;
      if (isComposerEmpty(editor)) {
        dismissedFor = null;
        armLatest();
      } else if (active) stepDown();
      else disarm();
    };

    const onNav = (event: Event) => {
      const { frame, method, params, threadRef } = (event as CustomEvent<NavDetail>).detail;
      if (threadRef) threadRefs.set(frame, threadRef);
      switch (method) {
        case "oui/nav-ready":
          if (dismissedFor && !dismissedFor.isConnected) dismissedFor = null;
          if (params?.commentText === true) takesText.add(frame);
          if (typeof params?.count === "number") optionCounts.set(frame, params.count);
          // A page that loads again has lost its ring.
          if (armed === frame) armed = null;
          requestAnimationFrame(() => {
            armLatest(false);
            const input = document.querySelector<HTMLTextAreaElement>(FRONT_INPUT);
            if (input) commentOnFrontCard(input);
          });
          return;
        case "oui/nav-picked":
          picked.set(frame, params?.picked === true);
          return;
        case "oui/nav-key":
          if (typeof params?.key === "string" && typeof params.code === "string")
            onCardKey(frame, {
              key: params.key,
              code: params.code,
              shiftKey: params.shiftKey === true,
            });
          return;
        case "oui/nav-exit":
          if (frame === active) stepDown();
          return;
        case "oui/nav-plan-next":
          if (document.activeElement === frame && !cardInFront()) planNextThread(frame);
          return;
        case "oui/nav-next-thread": {
          if (cardInFront()) return;
          const focused = document.activeElement === frame;
          if (!nextThreadPlans.has(frame) && focused) planNextThread(frame);
          const goToNextThread = nextThreadPlans.get(frame);
          nextThreadPlans.delete(frame);
          if (!goToNextThread || !frame.isConnected) return;
          active = null;
          armed = null;
          goToNextThread();
          return;
        }
        case "oui/nav-focus-composer":
          // Escape in the card's comment field: back to Card Mode on the same option.
          if (document.activeElement !== frame) return;
          focusComposer();
          activate(frame, "enter");
          return;
        case "oui/nav-focus":
          break;
        default:
          return;
      }
      if (frame !== active || params?.top === undefined) return;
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
      if (event.target instanceof HTMLElement && event.target.closest(TEXT_FIELD)) {
        requestAnimationFrame(() => armLatest());
      }
    };

    // A click in the draft means editing it: Enter must send the draft, not the card.
    const onPointerDown = (event: PointerEvent) => {
      if (!active || !(event.target instanceof HTMLElement)) return;
      const editor = event.target.closest<HTMLElement>(COMPOSER_EDITOR);
      if (editor && !isComposerEmpty(editor)) stepDown();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("input", onInput, true);
    window.addEventListener("compositionend", onInput, true);
    // Another page came up in the stack, or the stack closed over the chat.
    const onCardShown = () => {
      active = null;
      disarm();
      requestAnimationFrame(() => armLatest(false));
    };

    window.addEventListener(CARD_SHOWN_EVENT, onCardShown);
    window.addEventListener("t3-fork:oui-nav", onNav);
    window.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    const armTimer = window.setTimeout(armLatest, 120);
    return () => {
      window.clearTimeout(armTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("input", onInput, true);
      window.removeEventListener("compositionend", onInput, true);
      window.removeEventListener(CARD_SHOWN_EVENT, onCardShown);
      window.removeEventListener("t3-fork:oui-nav", onNav);
      window.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
  return null;
}
