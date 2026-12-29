// oxlint-disable effecttsgo/global-timers -- a plain page, with no Effect runtime
/**
 * What keeps a hostile page from reading what he types. A page that he touched may pull the focus
 * over for some 5 seconds, from any field, and it can hide that touch from the desk. So the desk
 * asks for the opposite proof: a page he leaves loads anew, which ends its right, unless the browser
 * said a moment ago that no page has one. While he writes, a shield keeps the pages out of reach.
 */
import { createStore, deskStore } from "./store.ts";

const FOCUS_POLICY = "focus-without-user-activation";
const policy = (document as { featurePolicy?: { features: () => string[] } }).featurePolicy;
/** Without it (Safari) a page may take the focus at any time; the talk then closes one that does. */
export const canForbidFocus = policy?.features().includes(FOCUS_POLICY) === true;
export const ALLOW = [
  "clipboard-write",
  ...(canForbidFocus ? [`${FOCUS_POLICY} 'none'`] : []),
].join("; ");

const PROOF_MS = 300;
let coldAt = -Infinity;
/** A page's touch makes this window active too, and no page can hide that. */
const look = () => {
  coldAt = navigator.userActivation?.isActive === false ? performance.now() : -Infinity;
};
/** A page has just told something: perhaps because of his key in it. */
export const spoilProof = () => (coldAt = -Infinity);

const reloads = new Map<HTMLIFrameElement, () => void>();
export function keepReload(frame: HTMLIFrameElement, reload: () => void) {
  reloads.set(frame, reload);
  if (reachStore.get() === null) queueMicrotask(offer);
  return () => void reloads.delete(frame);
}
export function leavePages(isLeft: (frame: HTMLIFrameElement) => boolean) {
  if (performance.now() - coldAt < PROOF_MS) return;
  const left = [...reloads.keys()].filter((frame) => isLeft(frame));
  for (const frame of left) reloads.get(frame)?.();
}

/**
 * The one page of the talk that he can reach: with a mouse the page under the pointer, on a touch
 * screen the one that fills most of the view, and none while he writes. A tap from one frame into
 * another tells the desk nothing, so two are never open at once.
 */
export const reachStore = createStore<string | null>(null);
const TALK = "[data-chat-scroller] iframe";
const FIELD = "textarea, input, [contenteditable]";
const inTalk = (frame: HTMLIFrameElement) => frame.matches(TALK);
const focusedPage = () => {
  const now = document.activeElement;
  return now instanceof HTMLIFrameElement && inTalk(now) ? now : null;
};
let talking = false;

function shut() {
  const reach = reachStore.get();
  if (reach === null) return;
  const focused = focusedPage();
  leavePages((frame) => inTalk(frame) && (frame.dataset.pageId === reach || frame === focused));
  reachStore.set(null);
}
const isWriting = () => document.activeElement?.matches(FIELD) === true;
const seenHeight = (frame: HTMLIFrameElement) => {
  const { top, bottom } = frame.getBoundingClientRect();
  return Math.min(bottom, innerHeight) - Math.max(top, 0);
};
/** The page he chose with a tap stays open while he sees it. */
let chosen: string | null = null;
function offer() {
  if (!talking || deskStore.get() || isWriting() || focusedPage() !== null) return;
  let best: HTMLIFrameElement | null = null;
  for (const frame of reloads.keys()) {
    if (!inTalk(frame) || seenHeight(frame) <= 0) continue;
    if (frame.dataset.pageId === chosen && chosen === reachStore.get()) return;
    if (best === null || seenHeight(frame) > seenHeight(best)) best = frame;
  }
  const id = best?.dataset.pageId ?? null;
  if (id === reachStore.get()) return;
  shut();
  reachStore.set(id);
}

/** The talk came into view or left it. */
export function setTalking(on: boolean) {
  talking = on;
  if (on) offer();
  else shut();
}

/** His pointer is on a shut page. While another page holds his caret, only a press goes over. */
export function reachPage(pageId: string, pressed: boolean) {
  if (!deskStore.get()) {
    if (!pressed) return;
    if (isWriting()) (document.activeElement as HTMLElement).blur();
  }
  const focused = focusedPage();
  if (focused !== null) {
    if (!pressed) return;
    focused.blur();
  }
  shut();
  reachStore.set(pageId);
  chosen = pageId;
}

document.addEventListener(
  "pointermove",
  (event) => {
    // The browser makes up a move when something slides under a still pointer.
    if (event.pointerType === "mouse" && event.movementX === 0 && event.movementY === 0) return;
    look();
    if (!deskStore.get() || focusedPage() !== null) return;
    if (event.target instanceof Element && event.target.closest("[data-shield]")) return;
    // Here the desk hears the pointer, so it is on no page.
    shut();
  },
  true,
);
// A finger makes the window active only when it lifts, so this is the state before his tap.
document.addEventListener("pointerdown", (event) => event.pointerType === "mouse" || look(), true);
document.addEventListener("focusin", ({ target }) => {
  if (target instanceof Element && target.matches(FIELD)) shut();
});
document.addEventListener("focusout", () => setTimeout(offer));
document.addEventListener("scrollend", offer, true);
// A page can take a press and leave the caret where it was.
document.addEventListener(
  "keydown",
  ({ target }) => {
    if (target instanceof Element && target.matches(FIELD)) shut();
  },
  true,
);
