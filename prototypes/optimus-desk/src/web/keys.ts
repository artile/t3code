import { cool } from "./warm.ts";

/**
 * The keys of T3's Highlight mode for the card in front, as in its OuiNavControl. The page holds the
 * option, this side holds the mode: `active` when the keys move the option, armed when a first key
 * would start that.
 */
export interface NavKey {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly top: number;
  readonly bottom: number;
  readonly picked: boolean;
  readonly count: number;
  readonly commentText: boolean;
}
type BareKey = Pick<NavKey, "key" | "code" | "shiftKey">;

/** What the keys can do to the stack. */
export interface Deck {
  readonly step: (by: -1 | 1) => void;
  readonly jump: (index: number) => void;
  readonly aside: () => void;
  readonly done: () => void;
  readonly compose: () => void;
  readonly help: () => void;
}

export const FRONT_INPUT = "[data-front-input]";
export const CARD_SCROLLER = "[data-card-scroller]";
const ENTER_REST_MS = 400;
/** Nobody expects a card that the server brought, so a press on its way to the last one must die. */
const SWAP_REST_MS = 1_200;

const MOD = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: true };
const BARE = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
/** The keys a focused page passes on; the card's own keys come as `oui/nav-key`. */
export const PAGE_SHORTCUTS = [
  { ...MOD, key: "s", shiftKey: true },
  { ...MOD, key: "w" },
  { ...MOD, key: "`" },
  { ...MOD, key: "g" },
  ...Array.from({ length: 9 }, (_, index) => ({ ...MOD, key: String(index + 1) })),
  { ...BARE, key: "n" },
  { ...BARE, key: "?", shiftKey: true },
  { ...BARE, key: "arrowup", altKey: true },
  { ...BARE, key: "arrowdown", altKey: true },
];

let front: HTMLIFrameElement | null = null;
let active = false;
let options: number | null = null;
let takesText = false;
let restUntil = -Infinity;
const picked = new WeakSet<HTMLIFrameElement>();
/** Pages that have reported in: before that they hear no key. */
const ready = new WeakSet<HTMLIFrameElement>();
const submits = new WeakMap<HTMLIFrameElement, number>();
export const submittedAt = (frame: HTMLIFrameElement) => submits.get(frame) ?? -Infinity;
/** After an answer the next card must not take the same Enter. */
export const noteAdvance = () => (restUntil = performance.now() + ENTER_REST_MS);
export const noteSwap = () => (restUntil = performance.now() + SWAP_REST_MS);
export const isResting = () => performance.now() < restUntil;

function send(action: string, text?: string) {
  if (front === null) return;
  if (action === "submit") submits.set(front, performance.now());
  front.contentWindow?.postMessage(
    { jsonrpc: "2.0", method: "oui/nav", params: { action, text } },
    "*",
  );
}
const frontInput = () => document.querySelector<HTMLTextAreaElement>(FRONT_INPUT);
const holdFocus = () => frontInput()?.focus({ preventScroll: true });

/** Another card is in front. A page loaded behind it has reported in already, so ask it again. */
export function setFront(frame: HTMLIFrameElement | null) {
  if (frame === front) return;
  send("exit");
  cool((other) => other !== frame);
  front = frame;
  active = takesText = false;
  options = null;
  send("ping");
  if (document.activeElement === document.body || document.activeElement?.tagName === "IFRAME")
    holdFocus();
}

function activate(action: string) {
  active = true;
  send(action);
}
function comment() {
  active = false;
  front?.focus();
  send("comment");
}
/** Typed or dictated words go on to the card's comment. */
function passText() {
  const input = frontInput();
  if (!input?.value || !takesText) return;
  const text = input.value;
  input.value = "";
  active = false;
  front?.focus();
  send("comment", text);
}

function scrollCard(key: Pick<KeyboardEvent, "key" | "altKey" | "repeat">, noOptions: boolean) {
  const scroller = document.querySelector(CARD_SCROLLER);
  if (scroller === null) return false;
  const line = key.altKey || noOptions;
  const page = scroller.clientHeight * 0.85;
  const by =
    line && key.key === "ArrowDown"
      ? 140
      : line && key.key === "ArrowUp"
        ? -140
        : key.altKey
          ? null
          : key.key === "PageDown" || (noOptions && key.key === " ")
            ? page
            : key.key === "PageUp"
              ? -page
              : null;
  if (by === null) return false;
  scroller.scrollBy({ top: by, behavior: key.repeat ? "auto" : "smooth" });
  return true;
}

function actOnStack(deck: Deck, key: BareKey, repeat: boolean) {
  const { key: name, shiftKey } = key;
  const step =
    name === "ArrowRight" || (shiftKey && name === "ArrowDown")
      ? 1
      : name === "ArrowLeft" || (shiftKey && name === "ArrowUp")
        ? -1
        : null;
  if (step === null && name !== "Backspace") return false;
  if (repeat) return true;
  if (step !== null) deck.step(step);
  else deck.aside();
  return true;
}

function actOnPage({ key, code, shiftKey }: BareKey, repeat: boolean) {
  if (front === null || !ready.has(front)) return false;
  if (/^(?:Digit|Numpad)[12]$/.test(code) && !shiftKey) send(`drawer-${code.at(-1)}`);
  else if (code === "KeyC" && !shiftKey) comment();
  else if (key === "Escape") {
    active = false;
    send("arm");
  } else if (key === "Enter") {
    // Nothing chosen yet: Enter does nothing.
    if (!repeat && (active || picked.has(front))) {
      active = false;
      send("submit");
    }
  } else if (key === "ArrowUp" || key === "ArrowDown" || key === "Tab") {
    // The first move lights the recommended option; Space and Enter then act on it.
    if (!active) activate("enter");
    else send(key === "Tab" ? (shiftKey ? "shift-tab" : "tab") : key === "ArrowUp" ? "up" : "down");
  } else if (key === " ") activate("toggle");
  else return false;
  return true;
}

let deck: Deck | null = null;

function onKeyDown(event: KeyboardEvent) {
  if (deck === null || event.isComposing || document.querySelector("dialog[open]")) return;
  const target = event.target instanceof HTMLElement ? event.target : null;
  const typing =
    target !== null &&
    !target.matches(FRONT_INPUT) &&
    (target.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  const consume = () => {
    event.preventDefault();
    event.stopPropagation();
  };
  const once = (act: () => void) => {
    consume();
    if (!event.repeat) act();
  };
  const { code, key, metaKey, ctrlKey, altKey, shiftKey } = event;
  if (metaKey && !ctrlKey && !altKey && (code === "Backquote" || code === "IntlBackslash"))
    return once(deck.compose);
  if (metaKey && !altKey && code === (shiftKey ? "KeyS" : "KeyW")) return once(deck.done);
  if (key === "Enter" && isResting()) return consume();
  if (typing) return;
  if (
    !metaKey &&
    !ctrlKey &&
    scrollCard(event, front !== null && (!ready.has(front) || options === 0) && !shiftKey)
  )
    return consume();
  const place = /^Digit([1-9])$/.exec(code)?.[1];
  if (metaKey && !shiftKey && !altKey && place) return once(() => deck!.jump(Number(place) - 1));
  if (metaKey && key === "Enter" && !altKey && !shiftKey && front !== null)
    return once(() => actOnPage({ key, code, shiftKey }, false));
  if (metaKey || ctrlKey || altKey) return;
  // A button in focus keeps its own Space and Enter.
  if ((key === " " || key === "Enter") && target?.closest("button, a, summary")) return;
  if (key === "?") return once(deck.help);
  if (actOnStack(deck, event, event.repeat)) return consume();
  if (code === "KeyN" && !shiftKey) return once(deck.compose);
  if (actOnPage(event, event.repeat)) consume();
}

/** A field of the desk itself. The hidden one belongs to the card in front. */
document.addEventListener("focusin", ({ target }) => {
  if (!(target instanceof HTMLElement) || !target.matches("textarea, input, [contenteditable]"))
    return;
  const own = target.matches(FRONT_INPUT);
  cool((frame) => !own || frame !== front);
});

function onInput(event: Event) {
  if (!(event.target instanceof HTMLTextAreaElement) || !event.target.matches(FRONT_INPUT)) return;
  if (!(event instanceof InputEvent && event.isComposing)) passText();
}

/** Runs the keys while the cards are the open view. */
export function driveCards(next: Deck) {
  deck = next;
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("input", onInput, true);
  window.addEventListener("compositionend", onInput, true);
  return () => {
    deck = null;
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("input", onInput, true);
    window.removeEventListener("compositionend", onInput, true);
  };
}

/** A page that loads before it has a size counts no options, so ask again once it has one. */
export function onPageSize(frame: HTMLIFrameElement) {
  if (frame === front && options === 0) send("ping");
}

/** What the page in front reports. A focused page sends its bare keys here. */
export function onPageNav(frame: HTMLIFrameElement, method: string, params: Partial<NavKey>) {
  if (method === "oui/nav-picked") {
    if (params.picked === true) picked.add(frame);
    else picked.delete(frame);
  }
  if (method === "oui/nav-ready") ready.add(frame);
  const focused = document.activeElement === frame;
  // In the talk any card may take the keys, once he has clicked into it.
  if (deck === null && focused && method === "oui/nav-key") front = frame;
  // The frame in front was opened again.
  if (front?.isConnected === false && frame.closest("[inert]") === null) {
    front = frame;
    active = false;
  }
  if (frame !== front) return;
  if (method === "oui/nav-ready") {
    takesText = params.commentText === true;
    options = typeof params.count === "number" ? params.count : null;
    send(active ? "enter" : "arm");
    passText();
  } else if (method === "oui/nav-exit") {
    active = false;
    send("arm");
  } else if (method === "oui/nav-focus-composer") {
    if (!focused || deck === null) return;
    holdFocus();
    activate("enter");
  } else if (method === "oui/nav-focus") {
    if (active && typeof params.top === "number")
      reveal(frame, params.top, params.bottom ?? params.top + 24);
  } else if (method === "oui/nav-key") {
    const { key, code, shiftKey = false } = params;
    if (!focused || typeof key !== "string" || typeof code !== "string") return;
    // A page can forge a key. Escape gives no user activation, and does nothing to guard.
    if (key !== "Escape" && !navigator.userActivation?.isActive) return;
    const bare = { key, code, shiftKey };
    if (deck !== null) {
      if (actOnStack(deck, bare, false)) return;
      if (scrollCard({ key, altKey: false, repeat: false }, false)) return;
      if (code !== "KeyC") holdFocus();
    }
    if (!active && (key === " " || key === "Enter")) activate("resume");
    actOnPage(bare, false);
  }
}

function reveal(frame: HTMLIFrameElement, top: number, bottom: number) {
  const scroller = document.querySelector(CARD_SCROLLER);
  if (scroller === null) return;
  const box = scroller.getBoundingClientRect();
  const start = frame.getBoundingClientRect().top;
  if (start + top < box.top + 48 || start + bottom > box.bottom - 48)
    scroller.scrollBy({ top: start + top - (box.top + box.height * 0.35), behavior: "smooth" });
}
