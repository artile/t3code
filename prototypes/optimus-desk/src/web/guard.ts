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
  return () => void reloads.delete(frame);
}
export function leavePages(isLeft: (frame: HTMLIFrameElement) => boolean) {
  if (performance.now() - coldAt < PROOF_MS) return;
  const left = [...reloads.keys()].filter((frame) => isLeft(frame));
  for (const frame of left) reloads.get(frame)?.();
}

/**
 * The page of the talk that he can reach. With a mouse it is the one under the pointer. On a touch
 * screen it is every page, for a tap there tells the desk nothing, and none while he writes.
 */
export const reachStore = createStore<string | "all" | null>(null);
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
  leavePages(
    (frame) =>
      inTalk(frame) && (reach === "all" || frame.dataset.pageId === reach || frame === focused),
  );
  reachStore.set(null);
}
const isWriting = () => document.activeElement?.matches(FIELD) === true;
const openAll = () => {
  if (talking && !deskStore.get() && !isWriting()) reachStore.set("all");
};
/**
 * On a touch screen he can go from one page straight to another, and the desk hears neither tap. It
 * sees only where the caret is, a moment late, and then the pages without it load anew.
 */
const WATCH_MS = 50;
let watching: ReturnType<typeof setInterval> | undefined;
let holder: HTMLIFrameElement | null = null;
function watchCaret() {
  const now = focusedPage();
  if (now !== null && now !== holder) {
    spoilProof();
    leavePages((frame) => inTalk(frame) && frame !== now);
  }
  holder = now;
  if (now !== null) return;
  clearInterval(watching);
  watching = undefined;
}
window.addEventListener("blur", () => {
  if (reachStore.get() === "all") watching ??= setInterval(watchCaret, WATCH_MS);
});

/** The talk came into view or left it. */
export function setTalking(on: boolean) {
  talking = on;
  if (on) openAll();
  else shut();
}

/** His pointer is on a shut page. While another page holds his caret, only a press goes over. */
export function reachPage(pageId: string, pressed: boolean) {
  if (!deskStore.get()) {
    if (!pressed) return;
    if (isWriting()) (document.activeElement as HTMLElement).blur();
    return openAll();
  }
  const focused = focusedPage();
  if (focused !== null) {
    if (!pressed) return;
    focused.blur();
  }
  shut();
  reachStore.set(pageId);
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
document.addEventListener("focusout", () => queueMicrotask(openAll));
// A page can take a press and leave the caret where it was.
document.addEventListener(
  "keydown",
  ({ target }) => {
    if (target instanceof Element && target.matches(FIELD)) shut();
  },
  true,
);
