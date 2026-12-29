import { CARD_STATUS_METHOD } from "./protocol.ts";

const STYLE_ID = "t3-card-status-style";
const STAMP_ATTR = "data-t3-answered-stamp";
const ROW_ATTR = "data-t3-answered-row";
const FALLBACK_DELAY_MS = 350;
// Keep literal `>` out of bootstrap string literals so HTML attribute scanners stay balanced.
const GT = decodeURIComponent("%3E");

const CSS =
  ":where(html[data-t3-card-answered=true]) #oui-shell{" +
  "border-color:color-mix(in oklab,var(--success,#10b981) 32%,var(--border,transparent))" +
  "}" +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]){` +
  "display:flex!important;align-items:flex-start!important;justify-content:space-between!important;gap:8px 12px!important;flex-wrap:nowrap!important" +
  "}" +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} :not([${STAMP_ATTR}]){order:1!important}` +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} .openui-header-top-left,` +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} :not([${STAMP_ATTR}]):first-of-type{` +
  "min-width:0!important;flex:1 1 auto!important;overflow-wrap:anywhere!important" +
  "}" +
  `[${ROW_ATTR}]{display:flex!important;justify-content:flex-end!important;margin:0 0 8px!important}` +
  `html [${STAMP_ATTR}],#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}]{` +
  "display:inline-flex!important;align-items:center!important;gap:4px!important;flex:0 0 auto!important;order:2!important;align-self:flex-start!important;" +
  "margin-top:2px!important;padding:3px 9px 3px 7px!important;border-radius:999px!important;" +
  "border:1px solid color-mix(in oklab,var(--success,#10b981) 42%,transparent)!important;" +
  "background:color-mix(in oklab,var(--success,#10b981) 14%,transparent)!important;" +
  "color:var(--success-foreground,var(--success,#34d399))!important;" +
  "font-family:var(--font-sans,system-ui,sans-serif)!important;font-size:11.5px!important;font-weight:600!important;line-height:1.2!important;letter-spacing:.01em!important;" +
  "white-space:nowrap!important;user-select:none!important;-webkit-user-select:none!important" +
  "}" +
  `html [${STAMP_ATTR}=float]{float:right!important;margin:0 0 6px 10px!important}` +
  `html [${STAMP_ATTR}] *,#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] *{color:inherit!important}` +
  `html [${STAMP_ATTR}] svg,#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] svg{width:12px!important;height:12px!important;flex:0 0 auto!important;display:block!important}` +
  `html [${STAMP_ATTR}] span,#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] span{font-family:inherit!important;font-size:inherit!important;font-weight:inherit!important;line-height:inherit!important}` +
  "@media (max-width:599px){" +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]){display:flow-root!important}` +
  `html [${STAMP_ATTR}],#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}]{margin-top:1px!important;padding:2px 7px 2px 6px!important;font-size:11px!important}` +
  `#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}],#root .openui-header-top ${GT} [${STAMP_ATTR}]{float:right!important;margin:1px 0 4px 10px!important}` +
  `html [${STAMP_ATTR}] svg,#oui-shell .openui-header-top ${GT} [${STAMP_ATTR}] svg{width:11px!important;height:11px!important}` +
  "}";

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  (document.head ?? document.documentElement).append(style);
}

function createStamp(mode) {
  const stamp = document.createElement("span");
  stamp.setAttribute(STAMP_ATTR, mode);
  stamp.setAttribute("role", "status");
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svgNs, "path");
  path.setAttribute("d", "M3.5 8.5 6.5 11.5 12.5 4.5");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2.1");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  const label = document.createElement("span");
  label.textContent = "Відповіли";
  stamp.append(svg, label);
  return stamp;
}

export function installCardStatus(initialAnswered) {
  if (window.__t3CardStatus) return;
  window.__t3CardStatus = true;

  let answered = Boolean(initialAnswered);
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
      headerTop.prepend(createStamp("header"));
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
        root.insertBefore(createStamp("float"), heading);
      }
      stopWatching();
      return;
    }

    const host = shell ?? document.body;
    if (!host.querySelector(`:scope ${GT} [${ROW_ATTR}]`)) {
      clearDom();
      const row = document.createElement("div");
      row.setAttribute(ROW_ATTR, "true");
      row.append(createStamp("row"));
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

  function apply(nextAnswered) {
    answered = Boolean(nextAnswered);
    if (answered) {
      document.documentElement.dataset.t3CardAnswered = "true";
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => mount(false), { once: true });
      } else {
        mount(false);
      }
    } else {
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
      apply(data.params.answered);
    }
  });

  if (answered) apply(true);
}
