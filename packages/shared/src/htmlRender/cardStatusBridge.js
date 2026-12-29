import {
  CARD_STATUS_METHOD,
  CARD_STATUS_READY_METHOD,
  LEGACY_CARD_STATUS_METHOD,
} from "./protocol.ts";

const LEGACY_STYLE_ID = "t3-card-status-style";
const STYLE_ID = "t3-card-status-style-v3";
const STATUS_VERSION = 3;
const STAMP_ATTR = "data-t3-answered-stamp";
const INNER_ATTR = "data-t3-stamp-inner";
const GRAIN_ATTR = "data-t3-stamp-grain";
const ANIMATE_ATTR = "data-t3-stamp-animate";
const ROW_ATTR = "data-t3-answered-row";
const ROW_TITLE_ATTR = "data-t3-answered-row-title";
const TOGGLE_ATTR = "data-t3-collapse-toggle";
const CHEVRON_ATTR = "data-t3-collapse-chevron";
const KEEP_ATTR = "data-t3-collapse-keep";
const BODY_COLLAPSE_ATTR = "data-t3-collapse-body";
const ANSWER_PREVIEW_ATTR = "data-t3-answer-preview";
const ANSWER_PREVIEW_MARK_ATTR = "data-t3-answer-preview-mark";
const ANSWER_PREVIEW_TEXT_ATTR = "data-t3-answer-preview-text";
const ANSWER_PANEL_ATTR = "data-t3-answer-panel";
const ANSWER_ENTRY_ATTR = "data-t3-answer-entry";
const ANSWER_META_ATTR = "data-t3-answer-meta";
const ANSWER_TEXT_ATTR = "data-t3-answer-text";
const FALLBACK_DELAY_MS = 350;
const COLLAPSE_AFTER_STAMP_MS = 460;
const HEADER_SELECTOR =
  "#oui-shell .openui-header-top, #root .openui-header-top, #oui-shell .oui-turn-head";
// Keep literal `>` out of bootstrap string literals so HTML attribute scanners stay balanced.
const GT = decodeURIComponent("%3E");

const CSS =
  // Flatten nested card borders inside #oui-shell (covers legacy pre-301db5b cards and @turn cards).
  "#oui-shell :is(.openui-card,.openui-card-card,.openui-card-sunk,.openui-card-clear){" +
  "border:0!important;border-radius:0!important;background:transparent!important;box-shadow:none!important" +
  "}" +
  "#oui-shell .oui-turn-card{" +
  "position:relative!important;border:0!important;border-radius:0!important;background:transparent!important;box-shadow:none!important;padding:0 0 0 14px!important" +
  "}" +
  "#oui-shell .oui-turn-card::before{" +
  'content:""!important;position:absolute!important;left:0!important;top:2px!important;bottom:2px!important;width:3px!important;border-radius:2px!important;background:var(--oui-turn-rail,var(--muted-foreground))!important' +
  "}" +
  "#oui-shell .oui-turn-card.tone-ok{--oui-turn-rail:var(--success)}" +
  "#oui-shell .oui-turn-card.tone-doing{--oui-turn-rail:var(--primary)}" +
  "#oui-shell .oui-turn-card.tone-warn{--oui-turn-rail:var(--warning)}" +
  "#oui-shell .oui-turn-card.tone-error{--oui-turn-rail:var(--destructive)}" +
  "html[data-t3-card-collapsed=true] #oui-shell .oui-turn-card{padding:0!important}" +
  "html[data-t3-card-collapsed=true] #oui-shell .oui-turn-card::before{display:none!important}" +
  ":where(html[data-t3-card-answered=true]) #oui-shell{" +
  "border-color:color-mix(in oklab,var(--success,#10b981) 34%,var(--border,transparent))" +
  "}" +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]){` +
  "display:flex!important;align-items:center!important;justify-content:space-between!important;gap:8px 12px!important;flex-wrap:nowrap!important" +
  "}" +
  `.oui-turn-head:has(${GT} [${STAMP_ATTR}]){` +
  "display:flex!important;align-items:center!important;justify-content:flex-start!important;gap:6px 9px!important;flex-wrap:nowrap!important" +
  "}" +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} [${CHEVRON_ATTR}],` +
  `.oui-turn-head:has(${GT} [${STAMP_ATTR}]) ${GT} [${CHEVRON_ATTR}]{order:0!important}` +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} :not([${STAMP_ATTR}]):not([${CHEVRON_ATTR}]),` +
  `.oui-turn-head:has(${GT} [${STAMP_ATTR}]) ${GT} :not([${STAMP_ATTR}]):not([${CHEVRON_ATTR}]){order:1!important}` +
  `.oui-turn-head:has(${GT} [${STAMP_ATTR}]) ${GT} [${STAMP_ATTR}]{margin-left:auto!important}` +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} .openui-header-top-left,` +
  `.openui-header-top:has(${GT} [${STAMP_ATTR}]) ${GT} :not([${STAMP_ATTR}]):not([${CHEVRON_ATTR}]):first-of-type{` +
  "min-width:0!important;flex:1 1 auto!important;overflow-wrap:anywhere!important" +
  "}" +
  `[${TOGGLE_ATTR}]{cursor:pointer!important;user-select:none!important;-webkit-user-select:none!important;border-radius:8px!important;transition:opacity 140ms ease!important}` +
  `[${TOGGLE_ATTR}]:hover{opacity:.88!important}` +
  `[${TOGGLE_ATTR}]:focus-visible{outline:2px solid color-mix(in oklab,var(--success,#10b981) 65%,transparent)!important;outline-offset:2px!important}` +
  `[${CHEVRON_ATTR}]{display:inline-flex!important;align-items:center!important;justify-content:center!important;flex:0 0 auto!important;width:20px!important;height:20px!important;border-radius:6px!important;color:var(--muted-foreground,#9ca3af)!important;transition:transform 160ms cubic-bezier(.2,0,0,1),color 140ms ease!important}` +
  `[${TOGGLE_ATTR}]:hover [${CHEVRON_ATTR}]{color:var(--foreground,currentColor)!important}` +
  `[${CHEVRON_ATTR}] svg{width:14px!important;height:14px!important;display:block!important}` +
  `html[data-t3-card-answered=true]:not([data-t3-card-collapsed=true]) [${CHEVRON_ATTR}]{transform:rotate(90deg)!important}` +
  `[${ROW_ATTR}]{display:flex!important;flex-wrap:wrap!important;align-items:center!important;justify-content:space-between!important;gap:4px 12px!important;padding:10px 14px!important;margin:0!important;border:1px solid color-mix(in oklab,var(--success,#10b981) 34%,var(--border,transparent))!important;border-radius:12px!important;background:var(--card,transparent)!important}` +
  `#oui-shell ${GT} [${ROW_ATTR}]{padding:0!important;border:0!important;border-radius:0!important;background:transparent!important}` +
  `html[data-t3-card-answered=true]:not([data-t3-card-collapsed=true]) [${ROW_ATTR}]{margin-bottom:10px!important}` +
  `[${ROW_TITLE_ATTR}]{min-width:0!important;flex:1 1 auto!important;font:600 14px/1.3 var(--font-sans,system-ui,sans-serif)!important;color:var(--foreground,currentColor)!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}` +
  "html[data-t3-card-collapsed=true],html[data-t3-card-collapsed=true] body{height:auto!important;min-height:0!important}" +
  `html[data-t3-card-collapsed=true] #oui-shell{padding:10px 14px!important;margin:0!important;gap:0!important}` +
  `html[data-t3-card-collapsed=true] [${KEEP_ATTR}]:not(#oui-shell){padding:0!important;margin:0!important;gap:0!important;border:0!important;background:transparent!important;box-shadow:none!important;min-height:0!important}` +
  `html[data-t3-card-collapsed=true] [${KEEP_ATTR}] ${GT} :not([${KEEP_ATTR}]):not([${TOGGLE_ATTR}]):not([${ANSWER_PREVIEW_ATTR}]){display:none!important}` +
  `html[data-t3-card-collapsed=true] body[${BODY_COLLAPSE_ATTR}=true] ${GT} :not([${ROW_ATTR}]):not([${ANSWER_PREVIEW_ATTR}]):not(style):not(script){display:none!important}` +
  `html[data-t3-card-collapsed=true] :is(.openui-header-top,.oui-turn-head)[${TOGGLE_ATTR}]{margin:0!important;padding:0!important}` +
  `html[data-t3-card-collapsed=true] .openui-header-top[${TOGGLE_ATTR}] .openui-header-top-left{white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important}` +
  `html[data-t3-card-collapsed=true] #oui-shell .openui-header-top[${TOGGLE_ATTR}] .openui-header-top-left,` +
  `html[data-t3-card-collapsed=true] #oui-shell .openui-header-top[${TOGGLE_ATTR}] .openui-header-top-left *{font-size:15px!important;line-height:1.3!important;margin:0!important}` +
  `[${ANSWER_PREVIEW_ATTR}]{` +
  "display:none!important;align-items:baseline!important;gap:6px!important;flex:1 0 100%!important;" +
  "margin:0!important;padding:5px 0 0 28px!important;" +
  "font:400 12.5px/1.38 var(--font-sans,system-ui,sans-serif)!important;" +
  "color:color-mix(in oklab,var(--foreground,currentColor) 78%,var(--muted-foreground,#9ca3af))!important;" +
  "cursor:pointer!important;user-select:none!important;-webkit-user-select:none!important;transition:opacity 140ms ease!important" +
  "}" +
  `html[data-t3-card-answered=true][data-t3-card-collapsed=true] [${ANSWER_PREVIEW_ATTR}]{display:flex!important}` +
  `[${ANSWER_PREVIEW_ATTR}]:hover{opacity:.88!important}` +
  `[${ANSWER_PREVIEW_MARK_ATTR}]{color:var(--success-foreground,var(--success,#34d399))!important;flex:0 0 auto!important;font-weight:700!important}` +
  `[${ANSWER_PREVIEW_TEXT_ATTR}]{min-width:0!important;flex:1 1 auto!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}` +
  `[${ANSWER_PANEL_ATTR}]{` +
  "display:flex!important;flex-direction:column!important;gap:8px!important;" +
  "margin:12px 0 0!important;padding:10px 0 0!important;" +
  "border-top:1px solid color-mix(in oklab,var(--success,#10b981) 26%,var(--border,transparent))!important" +
  "}" +
  `html[data-t3-card-collapsed=true] [${ANSWER_PANEL_ATTR}]{display:none!important}` +
  `[${ANSWER_ENTRY_ATTR}]{` +
  "display:flex!important;flex-direction:column!important;gap:3px!important;" +
  "padding:1px 0 1px 12px!important;" +
  "border-left:2.5px solid color-mix(in oklab,var(--success,#10b981) 68%,transparent)!important" +
  "}" +
  `[${ANSWER_META_ATTR}]{` +
  "display:flex!important;align-items:center!important;gap:8px!important;" +
  "font:600 10.5px/1.2 var(--font-sans,system-ui,sans-serif)!important;" +
  "letter-spacing:.04em!important;text-transform:uppercase!important;" +
  "color:var(--success-foreground,var(--success,#34d399))!important" +
  "}" +
  `[${ANSWER_TEXT_ATTR}]{` +
  "font:400 13.5px/1.48 var(--font-sans,system-ui,sans-serif)!important;" +
  "color:var(--foreground,currentColor)!important;" +
  "white-space:pre-wrap!important;overflow-wrap:anywhere!important" +
  "}" +
  `html [${STAMP_ATTR}],#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}]{` +
  "position:relative!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;" +
  "flex:0 0 auto!important;order:2!important;align-self:center!important;" +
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
  `html [${STAMP_ATTR}] [${INNER_ATTR}],#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}] [${INNER_ATTR}]{` +
  "position:relative!important;display:inline-flex!important;align-items:center!important;gap:4px!important;" +
  "padding:3px 8px 3px 6px!important;border-radius:3px!important;" +
  "border:1px solid color-mix(in oklab,var(--success-foreground,var(--success,#34d399)) 58%,transparent)!important;" +
  "font-family:inherit!important;font-size:inherit!important;font-weight:inherit!important;line-height:inherit!important;letter-spacing:inherit!important;text-transform:inherit!important;color:inherit!important" +
  "}" +
  `html [${STAMP_ATTR}] *,#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}] *{color:inherit!important}` +
  `html [${STAMP_ATTR}] [${INNER_ATTR}] svg,#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}] [${INNER_ATTR}] svg{width:11px!important;height:11px!important;flex:0 0 auto!important;display:block!important}` +
  `html [${STAMP_ATTR}] [${INNER_ATTR}] span,#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}] [${INNER_ATTR}] span{font-family:inherit!important;font-size:inherit!important;font-weight:inherit!important;line-height:inherit!important;letter-spacing:inherit!important;text-transform:inherit!important}` +
  `html [${STAMP_ATTR}] [${GRAIN_ATTR}],#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}] [${GRAIN_ATTR}]{` +
  "position:absolute!important;inset:-1px!important;width:calc(100% + 2px)!important;height:calc(100% + 2px)!important;display:block!important;pointer-events:none!important;opacity:.42!important" +
  "}" +
  `html [${STAMP_ATTR}] [${GRAIN_ATTR}] *,#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}] [${GRAIN_ATTR}] *{fill:var(--card,var(--background,#111))!important;color:var(--card,var(--background,#111))!important}` +
  "@keyframes t3-stamp-in{" +
  "0%{opacity:0;transform:scale(1.55) rotate(-13deg)}" +
  "68%{opacity:1;transform:scale(.95) rotate(-6.8deg)}" +
  "100%{opacity:1;transform:scale(1) rotate(-7.5deg)}" +
  "}" +
  `html [${STAMP_ATTR}][${ANIMATE_ATTR}=true]{animation:t3-stamp-in 240ms cubic-bezier(.22,1,.36,1) both!important}` +
  "@media (prefers-reduced-motion:reduce){" +
  `html [${STAMP_ATTR}][${ANIMATE_ATTR}=true]{animation:none!important}` +
  `[${CHEVRON_ATTR}]{transition:none!important}` +
  "}" +
  "@media (max-width:599px){" +
  `html [${STAMP_ATTR}],#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}]{` +
  "margin:2px 2px 2px 0!important;padding:1.5px!important;border-radius:5px!important;border-width:1.75px!important;font-size:9.5px!important;letter-spacing:.09em!important;transform:rotate(-6.5deg)!important" +
  "}" +
  `html [${STAMP_ATTR}] [${INNER_ATTR}],#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}] [${INNER_ATTR}]{padding:2px 6px 2px 5px!important;gap:3px!important;border-radius:2.5px!important}` +
  `html [${STAMP_ATTR}] [${INNER_ATTR}] svg,#oui-shell :is(.openui-header-top,.oui-turn-head) ${GT} [${STAMP_ATTR}] [${INNER_ATTR}] svg{width:10px!important;height:10px!important}` +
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
  const legacy = document.getElementById(LEGACY_STYLE_ID);
  if (legacy) legacy.remove();
  const existing = document.getElementById(STYLE_ID);
  if (existing) {
    if (existing.getAttribute("data-t3-version") !== String(STATUS_VERSION)) {
      existing.textContent = CSS;
      existing.setAttribute("data-t3-version", String(STATUS_VERSION));
    }
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.setAttribute("data-t3-version", String(STATUS_VERSION));
  style.textContent = CSS;
  (document.head ?? document.documentElement).append(style);
}

function createChevron() {
  const wrap = document.createElement("span");
  wrap.setAttribute(CHEVRON_ATTR, "true");
  wrap.setAttribute("aria-hidden", "true");
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  const path = document.createElementNS(svgNs, "path");
  path.setAttribute("d", "M6 3.5 10.5 8 6 12.5");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.9");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  wrap.append(svg);
  return wrap;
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
  label.textContent = "Файно";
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

function readFallbackTitle() {
  const heading = document.querySelector("h1, h2, .openui-header-top-left, .oui-turn-head");
  const text = (heading?.textContent ?? document.title ?? "").trim();
  return text || "Картка";
}

function notifySizeChange() {
  requestAnimationFrame(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

function normalizeAnswer(raw) {
  if (!raw || typeof raw !== "object") return null;
  const preview = typeof raw.preview === "string" ? raw.preview.trim() : "";
  const entries = Array.isArray(raw.entries)
    ? raw.entries
        .filter((entry) => entry && typeof entry === "object" && typeof entry.text === "string")
        .map((entry) => ({
          text: entry.text.trim(),
          revised: entry.revised === true,
        }))
        .filter((entry) => entry.text.length > 0)
    : [];
  if (!preview && entries.length === 0) return null;
  return { preview: preview || entries[entries.length - 1].text, entries };
}

function answersEqual(left, right) {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.preview !== right.preview || left.entries.length !== right.entries.length) return false;
  for (let i = 0; i < left.entries.length; i += 1) {
    if (
      left.entries[i].text !== right.entries[i].text ||
      left.entries[i].revised !== right.entries[i].revised
    ) {
      return false;
    }
  }
  return true;
}

export function installCardStatus(initialAnswered) {
  if (window.__t3CardStatus === STATUS_VERSION) return;
  if (typeof window.__t3CardStatusDispose === "function") {
    try {
      window.__t3CardStatusDispose();
    } catch {}
  }
  window.__t3CardStatus = STATUS_VERSION;

  let answered = Boolean(initialAnswered);
  let collapsed = Boolean(initialAnswered);
  let currentAnswer = null;
  let pendingAnimate = false;
  let observer = null;
  let fallbackTimer = null;
  let collapseTimer = null;
  let activeToggle = null;
  let toggleCleanup = null;

  ensureStyle();

  function cancelCollapseTimer() {
    if (collapseTimer !== null) {
      clearTimeout(collapseTimer);
      collapseTimer = null;
    }
  }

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

  function clearKeepMarkers() {
    for (const node of document.querySelectorAll(`[${KEEP_ATTR}]`)) {
      node.removeAttribute(KEEP_ATTR);
    }
    document.body?.removeAttribute(BODY_COLLAPSE_ATTR);
  }

  function detachToggle() {
    if (toggleCleanup) {
      toggleCleanup();
      toggleCleanup = null;
    }
    if (activeToggle) {
      activeToggle.removeAttribute(TOGGLE_ATTR);
      activeToggle.removeAttribute("role");
      activeToggle.removeAttribute("tabindex");
      activeToggle.removeAttribute("aria-expanded");
      activeToggle.removeAttribute("aria-label");
      activeToggle = null;
    }
  }

  function clearAnswerDom() {
    for (const node of document.querySelectorAll(
      `[${ANSWER_PREVIEW_ATTR}], [${ANSWER_PANEL_ATTR}]`,
    )) {
      node.remove();
    }
  }

  function clearDom() {
    detachToggle();
    clearKeepMarkers();
    clearAnswerDom();
    for (const node of document.querySelectorAll(
      `[${ROW_ATTR}], [${STAMP_ATTR}], [${CHEVRON_ATTR}]`,
    )) {
      node.remove();
    }
  }

  function applyCollapsedState(nextCollapsed) {
    collapsed = Boolean(nextCollapsed) && answered;
    if (collapsed) {
      document.documentElement.dataset.t3CardCollapsed = "true";
    } else {
      delete document.documentElement.dataset.t3CardCollapsed;
    }
    if (activeToggle) {
      activeToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
      activeToggle.setAttribute("aria-label", collapsed ? "Розгорнути картку" : "Згорнути картку");
    }
    notifySizeChange();
  }

  function toggleCollapsed() {
    cancelCollapseTimer();
    applyCollapsedState(!collapsed);
  }

  function bindToggle(el) {
    if (activeToggle === el) {
      el.setAttribute("aria-expanded", collapsed ? "false" : "true");
      el.setAttribute("aria-label", collapsed ? "Розгорнути картку" : "Згорнути картку");
      return;
    }
    detachToggle();
    activeToggle = el;
    el.setAttribute(TOGGLE_ATTR, "true");
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-expanded", collapsed ? "false" : "true");
    el.setAttribute("aria-label", collapsed ? "Розгорнути картку" : "Згорнути картку");

    const onClick = (event) => {
      const hit = event.target?.closest?.("a[href], button, input, select, textarea");
      if (hit && hit !== el) return;
      toggleCollapsed();
    };
    const onKeyDown = (event) => {
      if (event.target !== el) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      toggleCollapsed();
    };
    el.addEventListener("click", onClick);
    el.addEventListener("keydown", onKeyDown);
    toggleCleanup = () => {
      el.removeEventListener("click", onClick);
      el.removeEventListener("keydown", onKeyDown);
    };
  }

  function markKeepAncestors(fromEl, stopEl) {
    clearKeepMarkers();
    let cur = fromEl.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      cur.setAttribute(KEEP_ATTR, "true");
      if (cur === stopEl) break;
      cur = cur.parentElement;
    }
  }

  function mountAnswer(host, fallbackRow) {
    clearAnswerDom();
    if (!answered || !currentAnswer) return;

    if (currentAnswer.preview) {
      const preview = document.createElement("div");
      preview.setAttribute(ANSWER_PREVIEW_ATTR, "true");
      const mark = document.createElement("span");
      mark.setAttribute(ANSWER_PREVIEW_MARK_ATTR, "true");
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = "↳";
      const text = document.createElement("span");
      text.setAttribute(ANSWER_PREVIEW_TEXT_ATTR, "true");
      text.textContent = currentAnswer.preview;
      preview.append(mark, text);
      preview.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleCollapsed();
      });
      if (fallbackRow && host === document.body) {
        fallbackRow.append(preview);
      } else {
        host.append(preview);
      }
    }

    if (currentAnswer.entries.length > 0) {
      const panel = document.createElement("div");
      panel.setAttribute(ANSWER_PANEL_ATTR, "true");
      for (const entry of currentAnswer.entries) {
        const block = document.createElement("div");
        block.setAttribute(ANSWER_ENTRY_ATTR, "true");
        const meta = document.createElement("div");
        meta.setAttribute(ANSWER_META_ATTR, "true");
        meta.textContent = entry.revised ? "Оновлена відповідь" : "Твоя відповідь";
        const body = document.createElement("div");
        body.setAttribute(ANSWER_TEXT_ATTR, "true");
        body.textContent = entry.text;
        block.append(meta, body);
        panel.append(block);
      }
      const bar = host.querySelector(`:scope ${GT} #oui-bar`);
      if (bar) host.insertBefore(panel, bar);
      else host.append(panel);
    }
  }

  function mount(allowFallback) {
    if (!answered) return;
    if (!document.body) return;
    ensureStyle();

    const animate = pendingAnimate;
    const headerTop = document.querySelector(HEADER_SELECTOR);
    if (headerTop) {
      const shell = document.getElementById("oui-shell") ?? document.getElementById("root");
      const existing = headerTop.querySelector(`:scope ${GT} [${STAMP_ATTR}=header]`);
      if (existing) {
        for (const row of document.querySelectorAll(`[${ROW_ATTR}]`)) row.remove();
        if (!headerTop.querySelector(`:scope ${GT} [${CHEVRON_ATTR}]`)) {
          headerTop.prepend(createChevron());
        }
        markKeepAncestors(headerTop, shell);
        bindToggle(headerTop);
        mountAnswer(shell ?? document.body, null);
        applyCollapsedState(collapsed);
        stopWatching();
        return;
      }
      clearDom();
      pendingAnimate = false;
      headerTop.prepend(createChevron(), createStamp("header", animate));
      markKeepAncestors(headerTop, shell);
      bindToggle(headerTop);
      mountAnswer(shell ?? document.body, null);
      applyCollapsedState(collapsed);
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

    const host = shell ?? document.body;
    let row = host.querySelector(`:scope ${GT} [${ROW_ATTR}]`);
    if (!row) {
      clearDom();
      pendingAnimate = false;
      row = document.createElement("div");
      row.setAttribute(ROW_ATTR, "true");
      const title = document.createElement("span");
      title.setAttribute(ROW_TITLE_ATTR, "true");
      title.textContent = readFallbackTitle();
      row.append(createChevron(), title, createStamp("row", animate));
      host.prepend(row);
    }
    if (host === document.body) {
      clearKeepMarkers();
      document.body.setAttribute(BODY_COLLAPSE_ATTR, "true");
    } else {
      markKeepAncestors(row, host);
    }
    bindToggle(row);
    mountAnswer(host, row);
    applyCollapsedState(collapsed);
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
      if (document.querySelector(HEADER_SELECTOR)) {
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

  function apply(nextAnswered, animate, nextAnswer) {
    const next = Boolean(nextAnswered);
    const wasAnswered = answered;
    const normalized = next ? normalizeAnswer(nextAnswer) : null;
    const answerChanged = !answersEqual(currentAnswer, normalized);
    answered = next;
    currentAnswer = normalized;
    if (answered) {
      const shouldAnimate = !wasAnswered && animate;
      if (shouldAnimate) {
        cancelCollapseTimer();
        pendingAnimate = true;
        collapsed = false;
      } else if (!wasAnswered) {
        cancelCollapseTimer();
        collapsed = true;
      }
      document.documentElement.dataset.t3CardAnswered = "true";
      if (collapsed) {
        document.documentElement.dataset.t3CardCollapsed = "true";
      } else {
        delete document.documentElement.dataset.t3CardCollapsed;
      }
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => mount(false), { once: true });
      } else if (!wasAnswered || answerChanged || !activeToggle) {
        mount(false);
      }
      if (shouldAnimate) {
        collapseTimer = setTimeout(() => {
          collapseTimer = null;
          if (answered) applyCollapsedState(true);
        }, COLLAPSE_AFTER_STAMP_MS);
      }
    } else {
      cancelCollapseTimer();
      pendingAnimate = false;
      collapsed = false;
      delete document.documentElement.dataset.t3CardAnswered;
      delete document.documentElement.dataset.t3CardCollapsed;
      stopWatching();
      clearDom();
      notifySizeChange();
    }
  }

  const notifyReady = () => {
    if (window.parent === window) return;
    window.parent.postMessage(
      {
        jsonrpc: "2.0",
        method: CARD_STATUS_READY_METHOD,
        params: { version: STATUS_VERSION },
      },
      "*",
    );
  };

  const onMessage = (event) => {
    const allowedSource =
      window.parent !== window
        ? event.source === window.parent
        : Boolean(window.ReactNativeWebView) && event.source === window;
    if (!allowedSource) return;
    const data = event.data;
    if (
      data?.jsonrpc === "2.0" &&
      (data.method === CARD_STATUS_METHOD || data.method === LEGACY_CARD_STATUS_METHOD) &&
      typeof data.params?.answered === "boolean"
    ) {
      apply(data.params.answered, data.params.animate === true, data.params.answer);
      if (data.method === CARD_STATUS_METHOD) notifyReady();
    }
  };
  window.addEventListener("message", onMessage);

  window.__t3CardStatusDispose = () => {
    cancelCollapseTimer();
    stopWatching();
    detachToggle();
    window.removeEventListener("message", onMessage);
  };

  notifyReady();
  if (document.readyState === "loading") {
    window.addEventListener("load", notifyReady, { once: true });
  }

  if (answered) apply(true, false, null);
}
