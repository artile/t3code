import { CARD_STATUS_METHOD } from "./protocol.ts";

const STYLE_ID = "t3-card-status-style";
const STAMP_ATTR = "data-t3-answered-stamp";
const INNER_ATTR = "data-t3-stamp-inner";
const GRAIN_ATTR = "data-t3-stamp-grain";
const ANIMATE_ATTR = "data-t3-stamp-animate";
const ROW_ATTR = "data-t3-answered-row";
const FALLBACK_DELAY_MS = 350;
// Keep literal `>` out of bootstrap string literals so HTML attribute scanners stay balanced.
const GT = decodeURIComponent("%3E");

const CSS =
  ":where(html[data-t3-card-answered=true]) #oui-shell{" +
  "border-color:color-mix(in oklab,var(--success,#10b981) 34%,var(--border,transparent))" +
  "}" +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]){` +
  "display:flex!important;align-items:flex-start!important;justify-content:space-between!important;gap:8px 14px!important;flex-wrap:nowrap!important" +
  "}" +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} :not([${STAMP_ATTR}]){order:1!important}` +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} .openui-header-top-left,` +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} :not([${STAMP_ATTR}]):first-of-type{` +
  "min-width:0!important;flex:1 1 auto!important;overflow-wrap:anywhere!important" +
  "}" +
  `[${ROW_ATTR}]{display:flex!important;justify-content:flex-end!important;margin:4px 4px 10px!important}` +
  `html [${STAMP_ATTR}],#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}]{` +
  "position:relative!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;" +
  "flex:0 0 auto!important;order:2!important;align-self:flex-start!important;" +
  "margin:1px 4px 2px 0!important;padding:2px!important;border-radius:6px!important;" +
  "border:2px solid color-mix(in oklab,var(--success-foreground,var(--success,#34d399)) 84%,transparent)!important;" +
  "background:color-mix(in oklab,var(--success,#10b981) 11%,transparent)!important;" +
  "color:var(--success-foreground,var(--success,#34d399))!important;" +
  "box-shadow:0 1px 6px color-mix(in oklab,var(--success,#10b981) 14%,transparent)!important;" +
  "transform:rotate(-7.5deg)!important;transform-origin:center center!important;" +
  "font-family:var(--font-sans,system-ui,sans-serif)!important;font-size:10.5px!important;font-weight:800!important;line-height:1!important;letter-spacing:.11em!important;text-transform:uppercase!important;" +
  "white-space:nowrap!important;user-select:none!important;-webkit-user-select:none!important;pointer-events:none!important;overflow:hidden!important" +
  "}" +
  `html [${STAMP_ATTR}=float]{float:right!important;margin:4px 6px 6px 14px!important}` +
  `html [${STAMP_ATTR}] [${INNER_ATTR}],#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] [${INNER_ATTR}]{` +
  "position:relative!important;display:inline-flex!important;align-items:center!important;gap:4px!important;" +
  "padding:3px 8px 3px 6px!important;border-radius:3px!important;" +
  "border:1px solid color-mix(in oklab,var(--success-foreground,var(--success,#34d399)) 58%,transparent)!important;" +
  "font-family:inherit!important;font-size:inherit!important;font-weight:inherit!important;line-height:inherit!important;letter-spacing:inherit!important;text-transform:inherit!important;color:inherit!important" +
  "}" +
  `html [${STAMP_ATTR}] *,#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] *{color:inherit!important}` +
  `html [${STAMP_ATTR}] [${INNER_ATTR}] svg,#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] [${INNER_ATTR}] svg{width:11px!important;height:11px!important;flex:0 0 auto!important;display:block!important}` +
  `html [${STAMP_ATTR}] [${INNER_ATTR}] span,#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] [${INNER_ATTR}] span{font-family:inherit!important;font-size:inherit!important;font-weight:inherit!important;line-height:inherit!important;letter-spacing:inherit!important;text-transform:inherit!important}` +
  `html [${STAMP_ATTR}] [${GRAIN_ATTR}],#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] [${GRAIN_ATTR}]{` +
  "position:absolute!important;inset:-1px!important;width:calc(100% + 2px)!important;height:calc(100% + 2px)!important;display:block!important;pointer-events:none!important;opacity:.42!important" +
  "}" +
  `html [${STAMP_ATTR}] [${GRAIN_ATTR}] *,#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] [${GRAIN_ATTR}] *{fill:var(--card,var(--background,#111))!important;color:var(--card,var(--background,#111))!important}` +
  "@keyframes t3-stamp-in{" +
  "0%{opacity:0;transform:scale(1.55) rotate(-13deg)}" +
  "68%{opacity:1;transform:scale(.95) rotate(-6.8deg)}" +
  "100%{opacity:1;transform:scale(1) rotate(-7.5deg)}" +
  "}" +
  `html [${STAMP_ATTR}][${ANIMATE_ATTR}=true]{animation:t3-stamp-in 240ms cubic-bezier(.22,1,.36,1) both!important}` +
  "@media (prefers-reduced-motion:reduce){" +
  `html [${STAMP_ATTR}][${ANIMATE_ATTR}=true]{animation:none!important}` +
  "}" +
  "@media (max-width:599px){" +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]){display:flow-root!important}` +
  `html [${STAMP_ATTR}],#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}]{` +
  "margin:3px 3px 4px 0!important;padding:1.5px!important;border-radius:5px!important;border-width:1.75px!important;font-size:9.5px!important;letter-spacing:.09em!important;transform:rotate(-6.5deg)!important" +
  "}" +
  `html [${STAMP_ATTR}] [${INNER_ATTR}],#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] [${INNER_ATTR}]{padding:2px 6px 2px 5px!important;gap:3px!important;border-radius:2.5px!important}` +
  `#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}],#root .openui-header-top ${GT} [${STAMP_ATTR}]{float:right!important;margin:3px 3px 6px 12px!important}` +
  `html [${STAMP_ATTR}] [${INNER_ATTR}] svg,#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] [${INNER_ATTR}] svg{width:10px!important;height:10px!important}` +
  "}";

const GRAIN_SPECKS = [
  [7, 2, 3.2, 1.3],
  [21, 1, 2.2, 1.1],
  [44, 2, 3.8, 1.2],
  [72, 1, 2.8, 1.3],
  [96, 2, 3.5, 1.2],
  [114, 5, 2.1, 1.5],
  [3, 14, 1.8, 2.6],
  [117, 17, 2.2, 2.4],
  [14, 29, 3.6, 1.3],
  [38, 30, 2.5, 1.2],
  [65, 29, 4.1, 1.2],
  [89, 30, 2.9, 1.3],
  [109, 28, 3.1, 1.4],
  [18, 11, 1.6, 1.1],
  [33, 21, 1.9, 1],
  [52, 9, 1.5, 1.2],
  [68, 20, 2.1, 1],
  [84, 12, 1.7, 1.1],
  [102, 19, 1.8, 1.1],
];

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  (document.head ?? document.documentElement).append(style);
}

function createStamp(mode, animate) {
  const stamp = document.createElement("span");
  stamp.setAttribute(STAMP_ATTR, mode);
  stamp.setAttribute("role", "status");
  if (animate) stamp.setAttribute(ANIMATE_ATTR, "true");

  const svgNs = "http://www.w3.org/2000/svg";
  const inner = document.createElement("span");
  inner.setAttribute(INNER_ATTR, "true");

  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svgNs, "path");
  path.setAttribute("d", "M2.8 8.6 6.3 12 13.2 4.2");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2.7");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);

  const label = document.createElement("span");
  label.textContent = "Відповіли";
  inner.append(svg, label);

  const grain = document.createElementNS(svgNs, "svg");
  grain.setAttribute(GRAIN_ATTR, "true");
  grain.setAttribute("viewBox", "0 0 120 32");
  grain.setAttribute("preserveAspectRatio", "none");
  grain.setAttribute("aria-hidden", "true");
  for (const [x, y, w, h] of GRAIN_SPECKS) {
    const speck = document.createElementNS(svgNs, "rect");
    speck.setAttribute("x", String(x));
    speck.setAttribute("y", String(y));
    speck.setAttribute("width", String(w));
    speck.setAttribute("height", String(h));
    speck.setAttribute("rx", "0.6");
    grain.append(speck);
  }

  stamp.append(inner, grain);
  return stamp;
}

export function installCardStatus(initialAnswered) {
  if (window.__t3CardStatus) return;
  window.__t3CardStatus = true;

  let answered = Boolean(initialAnswered);
  let pendingAnimate = false;
  let observer = null;
  let fallbackTimer = null;

  function stopWatching() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  }

  function clearDom() {
    for (const node of document.querySelectorAll(`[${ROW_ATTR}], [${STAMP_ATTR}]`)) {
      node.remove();
    }
  }

  function mount(allowFallback) {
    if (!answered) return;
    if (!document.body) return;
    ensureStyle();

    const animate = pendingAnimate;
    const headerTop = document.querySelector(
      "#oui-shell .openui-header-top, #root .openui-header-top",
    );
    if (headerTop) {
      const existing = headerTop.querySelector(`:scope ${GT} [${STAMP_ATTR}=header]`);
      if (existing) {
        for (const row of document.querySelectorAll(`[${ROW_ATTR}]`)) row.remove();
        stopWatching();
        return;
      }
      clearDom();
      pendingAnimate = false;
      headerTop.prepend(createStamp("header", animate));
      stopWatching();
      return;
    }

    const shell = document.getElementById("oui-shell");
    const root = document.getElementById("root");

    // OpenUI React cards mount #root asynchronously after the bundle loads.
    if (shell && root && root.childElementCount === 0 && !allowFallback) {
      watchForHeader();
      return;
    }

    const heading = !shell && root ? root.querySelector(`:scope ${GT} h1`) : null;
    if (heading && root) {
      if (!root.querySelector(`:scope ${GT} [${STAMP_ATTR}=float]`)) {
        clearDom();
        pendingAnimate = false;
        root.insertBefore(createStamp("float", animate), heading);
      }
      stopWatching();
      return;
    }

    const host = shell ?? document.body;
    if (!host.querySelector(`:scope ${GT} [${ROW_ATTR}]`)) {
      clearDom();
      pendingAnimate = false;
      const row = document.createElement("div");
      row.setAttribute(ROW_ATTR, "true");
      row.append(createStamp("row", animate));
      host.prepend(row);
    }
    if (shell) watchForHeader();
  }

  function watchForHeader() {
    if (!answered || observer || !document.body) return;
    const target =
      document.getElementById("root") ?? document.getElementById("oui-shell") ?? document.body;
    observer = new MutationObserver(() => {
      if (!answered) {
        stopWatching();
        return;
      }
      if (document.querySelector("#oui-shell .openui-header-top, #root .openui-header-top")) {
        mount(true);
      }
    });
    observer.observe(target, { childList: true, subtree: true });
    if (fallbackTimer === null) {
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null;
        if (answered) mount(true);
      }, FALLBACK_DELAY_MS);
    }
  }

  function apply(nextAnswered, animate) {
    const next = Boolean(nextAnswered);
    const wasAnswered = answered;
    answered = next;
    if (answered) {
      if (!wasAnswered && animate) pendingAnimate = true;
      document.documentElement.dataset.t3CardAnswered = "true";
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => mount(false), { once: true });
      } else {
        mount(false);
      }
    } else {
      pendingAnimate = false;
      delete document.documentElement.dataset.t3CardAnswered;
      stopWatching();
      clearDom();
    }
  }

  window.addEventListener("message", (event) => {
    const allowedSource =
      window.parent !== window
        ? event.source === window.parent
        : Boolean(window.ReactNativeWebView) && event.source === window;
    if (!allowedSource) return;
    const data = event.data;
    if (
      data?.jsonrpc === "2.0" &&
      data.method === CARD_STATUS_METHOD &&
      typeof data.params?.answered === "boolean"
    ) {
      apply(data.params.answered, data.params.animate === true);
    }
  });

  if (answered) apply(true, false);
}
