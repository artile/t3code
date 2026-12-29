import type { CommentTarget } from "../comments.ts";

const host = window.parent !== window ? window.parent : undefined;
const tell = (message: unknown) => host?.postMessage(message, location.origin);

/** Strips the internal `?proto=app` marker so URLs in notes stay clean (`/#cards`, `/#chat`, `/#call`). */
function cleanUrl(): string {
  const url = new URL(location.href);
  url.searchParams.delete("proto");
  const search = url.searchParams.toString();
  return `${url.pathname}${search ? `?${search}` : ""}${url.hash}`;
}

let lastUrl = "";
const reportUrl = () => {
  const url = cleanUrl();
  if (url === lastUrl) return;
  lastUrl = url;
  tell({ type: "proto:url", url });
};

for (const method of ["pushState", "replaceState"] as const) {
  const original = history[method].bind(history);
  history[method] = (...args: Parameters<History["pushState"]>) => {
    original(...args);
    reportUrl();
  };
}
window.addEventListener("popstate", reportUrl);
window.addEventListener("hashchange", reportUrl);
reportUrl();

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

const SHORTCUTS = new Set([
  "c",
  "C",
  "с",
  "С",
  "q",
  "Q",
  "й",
  "Й",
  "w",
  "W",
  "ц",
  "Ц",
  "e",
  "E",
  "у",
  "У",
  "Escape",
]);

window.addEventListener(
  "keydown",
  (event) => {
    if (picking && event.key === "Escape") {
      event.preventDefault();
      stopPick(true);
      return;
    }
    if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (SHORTCUTS.has(event.key)) tell({ type: "proto:key", key: event.key });
  },
  true,
);

const outline = document.createElement("div");
outline.setAttribute(
  "style",
  "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #ff4d8d;background:rgba(255,77,141,.12);border-radius:6px;display:none;transition:none",
);

const place = (element: Element | undefined) => {
  if (!element) {
    outline.style.display = "none";
    return;
  }
  const rect = element.getBoundingClientRect();
  Object.assign(outline.style, {
    display: "block",
    left: `${rect.left - 2}px`,
    top: `${rect.top - 2}px`,
    width: `${rect.width + 4}px`,
    height: `${rect.height + 4}px`,
  });
};

let picking = false;
let hovered: Element | undefined;
let marked: Element | undefined;

const cssId = (value: string) =>
  typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value;

export function selectorOf(element: Element): string {
  const parts: string[] = [];
  let node: Element | null = element;
  while (node !== null && node !== document.body && parts.length < 6) {
    if (node.id !== "") {
      parts.unshift(`#${cssId(node.id)}`);
      break;
    }
    const testId = node.getAttribute("data-testid");
    if (testId) {
      parts.unshift(`[data-testid="${testId}"]`);
      break;
    }
    const tag = node.tagName.toLowerCase();
    const parent: Element | null = node.parentElement;
    const same = parent
      ? Array.from(parent.children).filter((child) => child.tagName === node?.tagName)
      : [];
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
    node = parent;
  }
  return parts.join(" > ");
}

const labelOf = (element: Element): string => {
  const role = element.getAttribute("role") ?? element.tagName.toLowerCase();
  const own =
    element.getAttribute("aria-label") ??
    element.getAttribute("title") ??
    element.getAttribute("placeholder");
  const raw = own ?? (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  const name = raw.trim();
  return name === "" ? role : `${role} "${name}"`;
};

const targetOf = (element: Element): CommentTarget => {
  const rect = element.getBoundingClientRect();
  return {
    selector: selectorOf(element),
    label: labelOf(element),
    text: (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
    rect: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
  };
};

const onMove = (event: PointerEvent) => {
  if (event.pointerType === "touch") return;
  const element = document.elementFromPoint(event.clientX, event.clientY) ?? undefined;
  if (element === outline) return;
  hovered = element;
  place(element);
};

const onClick = (event: MouseEvent) => {
  event.preventDefault();
  event.stopPropagation();
  // Touch screens have no hover before tap, so resolve the element from tap coordinates directly.
  const element = (document.elementFromPoint(event.clientX, event.clientY) ?? hovered) || undefined;
  stopPick(false);
  if (!element || element === outline) return;
  marked = element;
  place(element);
  tell({ type: "proto:picked", target: targetOf(element) });
};

function startPick(): void {
  if (picking) return;
  picking = true;
  if (!outline.isConnected) document.body.append(outline);
  document.documentElement.style.cursor = "crosshair";
  document.addEventListener("pointermove", onMove, true);
  document.addEventListener("click", onClick, true);
}

function stopPick(cancelled: boolean): void {
  picking = false;
  document.documentElement.style.cursor = "";
  document.removeEventListener("pointermove", onMove, true);
  document.removeEventListener("click", onClick, true);
  if (cancelled) {
    place(undefined);
    tell({ type: "proto:pick-cancelled" });
  }
}

window.addEventListener("message", (event: MessageEvent<{ type?: string }>) => {
  if (event.origin !== location.origin || event.source !== host) return;
  if (event.data?.type === "proto:pick") startPick();
  else if (event.data?.type === "proto:unmark") {
    if (picking) stopPick(false);
    marked = undefined;
    place(undefined);
  }
});

window.addEventListener("scroll", () => marked && place(marked), true);
window.addEventListener("resize", () => marked && place(marked));

const RELOADED = "desk-proto:reloaded";
const hot = (
  import.meta as unknown as {
    hot?: { on: (event: string, listener: (data?: unknown) => void) => void };
  }
).hot;
hot?.on("vite:afterUpdate", () => tell({ type: "proto:updated" }));
hot?.on("vite:beforeFullReload", () => {
  try {
    sessionStorage.setItem(RELOADED, "1");
  } catch {}
});
try {
  if (sessionStorage.getItem(RELOADED)) {
    sessionStorage.removeItem(RELOADED);
    tell({ type: "proto:updated" });
  }
} catch {}
