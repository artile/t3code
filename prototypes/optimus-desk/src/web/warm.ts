// oxlint-disable effecttsgo/global-timers -- a plain page, with no Effect runtime
/**
 * A page that he touched may take the focus back for some 5 seconds, from any field and any card,
 * and so read what he types next. Nothing in the desk's own page can forbid that: `inert` does not.
 * So a page still warm from his touch loads anew the moment he leaves it, which ends its right.
 */
const FOCUS_POLICY = "focus-without-user-activation";
const policy = (document as { featurePolicy?: { features: () => string[] } }).featurePolicy;
/** Without it (Safari) a page may take the focus at any time. */
export const canForbidFocus = policy?.features().includes(FOCUS_POLICY) === true;
export const ALLOW = [
  "clipboard-write",
  ...(canForbidFocus ? [`${FOCUS_POLICY} 'none'`] : []),
].join("; ");

const WARM_MS = 6_000;
const LOOK_MS = 250;
const touchedAt = new WeakMap<HTMLIFrameElement, number>();
const reloads = new Map<HTMLIFrameElement, () => void>();

export function keepReload(frame: HTMLIFrameElement, reload: () => void) {
  reloads.set(frame, reload);
  return () => void reloads.delete(frame);
}

export function cool(isLeft: (frame: HTMLIFrameElement) => boolean) {
  for (const [frame, reload] of reloads) {
    const at = touchedAt.get(frame);
    if (at === undefined || performance.now() - at > WARM_MS || !isLeft(frame)) continue;
    touchedAt.delete(frame);
    reload();
  }
}

let look: ReturnType<typeof setInterval> | undefined;
let holder: HTMLIFrameElement | null = null;
/** While a page has the focus: his act inside it makes this window active too. */
function watch() {
  const now = document.activeElement;
  const next = now instanceof HTMLIFrameElement ? now : null;
  if (next !== holder) {
    if (next !== null) touchedAt.set(next, performance.now());
    cool((frame) => frame !== next);
  } else if (next !== null && navigator.userActivation?.isActive)
    touchedAt.set(next, performance.now());
  holder = next;
  if (next === null) {
    clearInterval(look);
    look = undefined;
  }
}
window.addEventListener("blur", () => {
  setTimeout(watch);
  look ??= setInterval(watch, LOOK_MS);
});
/** His pointer is over another page: he is about to leave this one for it. */
document.addEventListener("pointerover", (event) => {
  const over = event.target;
  if (over instanceof HTMLIFrameElement) cool((frame) => frame !== over);
});
