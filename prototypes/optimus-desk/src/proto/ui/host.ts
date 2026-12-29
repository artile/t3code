import { newlyDone, parseTodos, todoCount, type Todo, type TodoState } from "../board.ts";
import type { CommentTarget, DataMode, ViewMode } from "../comments.ts";

type FromFrame =
  | { readonly type: "proto:url"; readonly url: string }
  | { readonly type: "proto:key"; readonly key: string }
  | { readonly type: "proto:picked"; readonly target: CommentTarget }
  | { readonly type: "proto:pick-cancelled" }
  | { readonly type: "proto:updated" };

interface ProtoStateResponse {
  readonly thread?: string | null;
  readonly dataMode?: DataMode;
  readonly canLive?: boolean;
}

interface CommentResponse {
  readonly ok?: boolean;
  readonly id?: string;
  readonly commentId?: string;
  readonly delivered?: boolean;
  readonly thread?: string | null;
  readonly error?: string;
}

const SIZES: Record<ViewMode, { readonly width: number; readonly height: number } | undefined> = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  full: undefined,
};
const MODE_KEY = "desk-proto:mode";
const DRAFT_KEY = "desk-proto:draft";
const FAB_Y_KEY = "desk-proto:fab-y";
const PHONE_QUERY = "(max-width: 640px)";
const TOAST_MS = 12_000;

const isPhone = () => window.matchMedia(PHONE_QUERY).matches;

function readMode(): ViewMode {
  try {
    const stored = localStorage.getItem(MODE_KEY);
    return stored === "mobile" || stored === "tablet" || stored === "full" ? stored : "full";
  } catch {
    return "full";
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const svg = (paths: string, size = 17) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

const ICONS = {
  mobile: svg('<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>'),
  tablet: svg('<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M11 18h2"/>'),
  full: svg('<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>'),
  mark: svg('<path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="4"/>'),
  photo: svg(
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  ),
  send: svg('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>', 16),
  list: svg(
    '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
    16,
  ),
  collapse: svg('<path d="m6 9 6 6 6-6"/>', 16),
  proto: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', 15),
  spinner:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true" class="dp-spin"><path d="M21 12a9 9 0 1 1-6.2-8.6"/></svg>',
} as const;

const STATE_MARK: Readonly<Record<TodoState, { readonly mark: string; readonly color: string }>> = {
  done: { mark: "✓", color: "#5fd38d" },
  doing: { mark: "→", color: "#ffb347" },
  todo: { mark: "○", color: "#8c8c8c" },
  blocked: { mark: "■", color: "#ff7a7a" },
  ask: { mark: "⚠", color: "#ffb347" },
};

const STYLES = `
*{box-sizing:border-box}
html,body{margin:0;padding:0;height:100dvh;overflow:hidden;background:#0e0e0e;font:13px/1.35 system-ui,-apple-system,sans-serif;color:#e5e5e5}
@keyframes dp-spin{to{transform:rotate(360deg)}}
.dp-spin{animation:dp-spin .8s linear infinite}

.dp-stage{position:fixed;inset:0 0 58px 0;display:flex;align-items:safe center;justify-content:safe center;overflow:auto;background:#0e0e0e}
.dp-stage[data-collapsed="1"]{inset:0}
.dp-frame{border:0;background:#000;width:100%;height:100%;display:block}
.dp-frame[data-framed="1"]{margin:14px 0;border:1px solid #2b2b2b;border-radius:18px;flex:none;box-shadow:0 12px 36px rgba(0,0,0,.55)}

.dp-bar{position:fixed;left:50%;bottom:8px;transform:translateX(-50%);display:flex;align-items:center;gap:4px;height:46px;padding:0 6px;background:rgba(24,24,27,.95);backdrop-filter:blur(12px);border:1px solid #303036;border-radius:15px;box-shadow:0 8px 28px rgba(0,0,0,.5);color:#d4d4d8;z-index:20;max-width:calc(100vw - 16px)}
.dp-bar[data-collapsed="1"]{display:none}
.dp-tools{display:flex;align-items:center;gap:3px;flex:none}
.dp-input-row{display:flex;align-items:center;gap:5px;min-width:0}
.dp-div{width:1px;height:20px;background:#33333a;margin:0 3px;flex:none}

.dp-btn{width:34px;height:34px;display:grid;place-items:center;padding:0;border-radius:10px;border:1px solid transparent;background:transparent;color:#b4b4bc;cursor:pointer;flex:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
.dp-btn:hover{color:#f4f4f5;background:rgba(255,255,255,.06)}
.dp-btn[data-on="1"]{color:#f4f4f5;background:radial-gradient(circle,#4d94ff 1.8px,transparent 2.4px) center bottom 2px/6px 6px no-repeat}

.dp-pill{height:28px;padding:0 9px;border-radius:8px;border:1px solid #35353d;background:#111114;color:#d4d4d8;font:500 12px/1 system-ui;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;flex:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
.dp-pill:hover{border-color:#4b4b55;color:#fff}
.dp-pill[data-mode="live"]{border-color:#265438;color:#7ee2a8;background:#102218}
.dp-pill[data-mode="fake"]{border-color:#5c4318;color:#f3bf65;background:#241c0e}
.dp-dot{width:6px;height:6px;border-radius:999px;background:currentColor;flex:none}

.dp-note{width:320px;height:32px;padding:6px 10px;border-radius:9px;border:1px solid #34343c;background:#101013;color:#f4f4f5;font:13px/18px system-ui;outline:none;resize:none;overflow:hidden;white-space:nowrap;min-width:0}
.dp-note:focus{border-color:#4d94ff}
.dp-note::placeholder{color:#71717a}

.dp-send{width:32px;height:32px;border-radius:9px;border:0;background:#3b82f6;color:#fff;display:grid;place-items:center;cursor:pointer;flex:none;-webkit-tap-highlight-color:transparent}
.dp-send:disabled{opacity:.4;cursor:default}

.dp-target-chip{display:none;align-items:center;gap:6px;max-width:100%;padding:4px 8px;border-radius:8px;background:#2b1522;border:1px solid #6b294c;color:#ff9ec4;font:12px/1.2 system-ui}
.dp-target-chip[data-show="1"]{display:inline-flex}
.dp-target-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.dp-x{border:0;background:transparent;color:inherit;font:15px/1 system-ui;cursor:pointer;padding:0 2px;flex:none}

.dp-badge{display:none;align-items:center;height:24px;padding:0 7px;border-radius:7px;background:#2a2112;border:1px solid #5c4318;color:#e5a93c;font:11px/1 system-ui;white-space:nowrap;flex:none}
.dp-badge[data-show="1"]{display:inline-flex}

.dp-tasks-btn{display:none;align-items:center;gap:6px;height:32px;padding:0 8px;border-radius:9px;border:1px solid transparent;background:transparent;color:#c4c4cc;cursor:pointer;white-space:nowrap;font:600 12px/1 system-ui;flex:none}
.dp-tasks-btn[data-show="1"]{display:inline-flex}
.dp-tasks-btn[data-open="1"]{border-color:#4d94ff;color:#fff}

.dp-panel{position:fixed;right:12px;bottom:62px;width:340px;max-width:calc(100vw - 24px);max-height:min(55dvh,460px);display:none;flex-direction:column;background:#16161a;color:#e4e4e7;border:1px solid #303036;border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.6);z-index:30;overflow:hidden}
.dp-panel[data-open="1"]{display:flex}
.dp-panel-head{display:flex;align-items:center;justify-content:space-between;padding:10px 13px;border-bottom:1px solid #27272d;font-weight:600;font-size:13px}
.dp-panel-list{list-style:none;margin:0;padding:6px 0;overflow:auto;flex:1}
.dp-panel-row{display:flex;gap:9px;padding:7px 13px;line-height:1.35;font-size:13px}

.dp-status{position:fixed;left:50%;bottom:62px;transform:translateX(-50%);max-width:min(520px,calc(100vw - 20px));padding:5px 11px;border-radius:10px;background:rgba(24,24,27,.96);border:1px solid #303036;box-shadow:0 8px 24px rgba(0,0,0,.45);color:#a1a1aa;font:12px/1.3 system-ui;display:none;align-items:center;gap:8px;z-index:35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dp-status[data-show="1"]{display:inline-flex}

.dp-toast{position:fixed;left:50%;bottom:62px;transform:translateX(-50%);max-width:min(480px,calc(100vw - 20px));display:none;flex-direction:column;gap:3px;padding:9px 13px;border-radius:12px;background:rgba(24,24,27,.96);border:1px solid #2f6f45;box-shadow:0 8px 24px rgba(0,0,0,.5);color:#ececef;font:13px/1.35 system-ui;cursor:pointer;z-index:40}
.dp-toast[data-show="1"]{display:flex}

.dp-fab{position:fixed;right:10px;bottom:72px;height:34px;padding:0 10px;border-radius:999px;background:rgba(24,24,27,.88);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,.15);box-shadow:0 6px 20px rgba(0,0,0,.45);color:#e4e4e7;display:none;align-items:center;gap:6px;cursor:pointer;z-index:25;font:600 12px/1 system-ui;touch-action:none;user-select:none;-webkit-tap-highlight-color:transparent}
.dp-fab[data-show="1"]{display:inline-flex}
.dp-fab-dot{width:7px;height:7px;border-radius:999px;background:#5fd38d}
.dp-fab-dot[data-unbound="1"]{background:#e5a93c}

.dp-pick-banner{position:fixed;left:50%;top:10px;transform:translateX(-50%);display:none;align-items:center;gap:8px;padding:6px 12px;border-radius:999px;background:rgba(43,21,34,.95);border:1px solid #ff4d8d;color:#ffd0e2;font:500 12px/1 system-ui;box-shadow:0 6px 20px rgba(0,0,0,.5);z-index:45;white-space:nowrap}
.dp-pick-banner[data-show="1"]{display:inline-flex}
.dp-pick-cancel{border:1px solid rgba(255,255,255,.25);background:rgba(0,0,0,.25);color:#fff;border-radius:999px;padding:4px 9px;font:12px/1 system-ui;cursor:pointer}

.dp-retry{height:22px;padding:0 8px;border-radius:6px;border:1px solid #6b2929;background:#2d1616;color:#ffb4b4;font:11px/1 system-ui;cursor:pointer;flex:none}

@media ${PHONE_QUERY}{
  .dp-wide{display:none!important}
  .dp-stage{inset:0!important}
  .dp-bar{left:8px;right:8px;bottom:max(8px,env(safe-area-inset-bottom));transform:none;max-width:none;height:auto;flex-direction:column;align-items:stretch;gap:6px;padding:7px 8px 8px;border-radius:16px}
  .dp-tools{width:100%;justify-content:flex-start;gap:4px}
  .dp-spacer{flex:1}
  .dp-input-row{width:100%}
  .dp-note{width:auto;flex:1;height:38px;padding:8px 10px;font-size:16px;line-height:20px;white-space:normal}
  .dp-send{width:38px;height:38px;border-radius:11px}
  .dp-status{bottom:auto;top:56px}
  .dp-toast{bottom:auto;top:56px}
  .dp-panel{left:8px;right:8px;width:auto;bottom:calc(max(8px,env(safe-area-inset-bottom)) + 106px);max-height:50dvh}
}
`;

function buildAppUrl(): string {
  const url = new URL(location.href);
  url.searchParams.set("proto", "app");
  return `${url.pathname}${url.search}${url.hash}`;
}

function cleanLocationUrl(frame: HTMLIFrameElement): string {
  try {
    const loc = frame.contentWindow?.location ?? location;
    const url = new URL(loc.href);
    url.searchParams.delete("proto");
    const search = url.searchParams.toString();
    return `${url.pathname}${search ? `?${search}` : ""}${url.hash}`;
  } catch {
    return `${location.pathname}${location.hash}`;
  }
}

function frameTheme(frame: HTMLIFrameElement): "light" | "dark" {
  try {
    return frame.contentDocument?.documentElement.classList.contains("dark") ? "dark" : "light";
  } catch {
    return "light";
  }
}

function mountHost(): void {
  document.title = "Optimus Desk · Proto";
  document.head.append(el("style", "", STYLES));

  let mode: ViewMode = isPhone() ? "full" : readMode();
  let collapsed = isPhone();
  let dataMode: DataMode = "live";
  let canLive = true;
  let threadBound = false;
  let picking = false;
  let pending: CommentTarget | undefined;
  let todos: readonly Todo[] = [];
  let recentDone: string[] = [];
  let todosSeen = false;
  let tasksOpen = false;
  const pasted = new Map<string, string>();
  let imageSeq = 0;

  const stage = el("div", "dp-stage");
  stage.dataset.protoStage = "";
  const frame = document.createElement("iframe");
  frame.className = "dp-frame";
  frame.src = buildAppUrl();
  frame.title = "Optimus Desk";
  frame.setAttribute("allow", "microphone; clipboard-read; clipboard-write; autoplay");
  stage.append(frame);

  // Floating reopen pill (used on mobile when collapsed, and on desktop if minimized).
  const fab = el("button", "dp-fab");
  fab.type = "button";
  fab.dataset.protoFab = "";
  fab.title = "Відкрити панель Proto";
  fab.setAttribute("aria-label", "Відкрити панель Proto");
  const fabDot = el("span", "dp-fab-dot");
  const fabIcon = el("span");
  fabIcon.innerHTML = ICONS.proto;
  const fabLabel = el("span", "", "Proto");
  fab.append(fabDot, fabIcon, fabLabel);

  try {
    const savedY = Number(localStorage.getItem(FAB_Y_KEY));
    if (Number.isFinite(savedY) && savedY >= 12 && savedY <= window.innerHeight - 56) {
      fab.style.top = `${savedY}px`;
      fab.style.bottom = "auto";
    }
  } catch {}

  let dragStartY = 0;
  let dragStartTop = 0;
  let dragged = false;
  fab.addEventListener("pointerdown", (event) => {
    dragStartY = event.clientY;
    dragStartTop = fab.getBoundingClientRect().top;
    dragged = false;
    fab.setPointerCapture(event.pointerId);
  });
  fab.addEventListener("pointermove", (event) => {
    if (!fab.hasPointerCapture(event.pointerId)) return;
    const dy = event.clientY - dragStartY;
    if (Math.abs(dy) > 6) dragged = true;
    if (!dragged) return;
    const nextTop = Math.max(12, Math.min(window.innerHeight - 56, dragStartTop + dy));
    fab.style.bottom = "auto";
    fab.style.top = `${nextTop}px`;
  });
  fab.addEventListener("pointerup", (event) => {
    if (fab.hasPointerCapture(event.pointerId)) fab.releasePointerCapture(event.pointerId);
    if (dragged) {
      try {
        localStorage.setItem(FAB_Y_KEY, String(Math.round(fab.getBoundingClientRect().top)));
      } catch {}
      return;
    }
    setCollapsed(false);
    note.focus();
  });

  // Mobile element-picking banner (keeps whole screen unobstructed while picking).
  const pickBanner = el("div", "dp-pick-banner");
  const pickBannerText = el("span", "", "Тапни елемент на екрані");
  const pickCancel = el("button", "dp-pick-cancel", "Скасувати");
  pickCancel.type = "button";
  pickCancel.addEventListener("click", () => {
    picking = false;
    clearPending();
    pickBanner.dataset.show = "0";
    if (isPhone()) setCollapsed(false);
  });
  pickBanner.append(pickBannerText, pickCancel);

  // Main bar
  const bar = el("div", "dp-bar");
  bar.dataset.protoBar = "";
  const tools = el("div", "dp-tools");

  const modeButtons = new Map<ViewMode, HTMLButtonElement>();
  for (const [value, label, key] of [
    ["mobile", "Мобілка 390", "Q"],
    ["tablet", "Планшет 820", "W"],
    ["full", "Повний", "E"],
  ] as const) {
    const button = el("button", "dp-btn dp-wide");
    button.type = "button";
    button.innerHTML = ICONS[value];
    button.title = `${label} (${key})`;
    button.setAttribute("aria-label", button.title);
    button.addEventListener("click", () => setMode(value));
    modeButtons.set(value, button);
    tools.append(button);
  }
  const modeDiv = el("span", "dp-div dp-wide");
  tools.append(modeDiv);

  const markBtn = el("button", "dp-btn");
  markBtn.type = "button";
  markBtn.innerHTML = ICONS.mark;
  markBtn.title = "Позначити елемент (C)";
  markBtn.setAttribute("aria-label", markBtn.title);
  markBtn.addEventListener("click", () => togglePick());

  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.multiple = true;
  fileInput.style.display = "none";

  const photoBtn = el("button", "dp-btn");
  photoBtn.type = "button";
  photoBtn.innerHTML = ICONS.photo;
  photoBtn.title = "Додати скріншот або фото";
  photoBtn.setAttribute("aria-label", photoBtn.title);
  photoBtn.addEventListener("click", () => fileInput.click());

  const dataBtn = el("button", "dp-pill");
  dataBtn.type = "button";
  dataBtn.dataset.protoData = "";
  const dataDot = el("span", "dp-dot");
  const dataText = el("span", "", "Live");
  dataBtn.append(dataDot, dataText);
  dataBtn.title = "Перемкнути джерело даних: Live ↔ Fake";

  const resetBtn = el("button", "dp-pill", "Reset");
  resetBtn.type = "button";
  resetBtn.style.display = "none";
  resetBtn.title = "Скинути Fake дані";

  const tasksBtn = el("button", "dp-tasks-btn");
  tasksBtn.type = "button";
  tasksBtn.dataset.protoTasks = "";
  tasksBtn.title = "Задачі агента";

  const noThreadBadge = el("span", "dp-badge", "no thread");
  noThreadBadge.title = "Тред не привʼязано (PROTO_THREAD / T3CODE_THREAD_ID)";

  const collapseBtn = el("button", "dp-btn");
  collapseBtn.type = "button";
  collapseBtn.innerHTML = ICONS.collapse;
  collapseBtn.title = "Згорнути панель";
  collapseBtn.setAttribute("aria-label", "Згорнути панель");
  collapseBtn.addEventListener("click", () => {
    setTasksOpen(false);
    setCollapsed(true);
  });

  const spacer = el("span", "dp-spacer");
  tools.append(markBtn, photoBtn, dataBtn, resetBtn, tasksBtn, noThreadBadge, spacer);

  // Target chip (visible when an element is selected)
  const targetChip = el("div", "dp-target-chip");
  const targetText = el("span", "dp-target-text");
  const targetClear = el("button", "dp-x", "×");
  targetClear.type = "button";
  targetClear.title = "Прибрати вибраний елемент";
  targetClear.addEventListener("click", () => clearPending());
  targetChip.append(targetText, targetClear);

  // Input row
  const inputRow = el("div", "dp-input-row");
  const note = el("textarea", "dp-note");
  note.rows = 1;
  note.placeholder = isPhone() ? "Нотатка агенту…" : "Нотатка агенту… (Cmd+V для скріну)";
  note.setAttribute("autocomplete", "off");
  note.setAttribute("autocorrect", "on");
  note.setAttribute("enterkeyhint", "send");
  note.setAttribute("data-1p-ignore", "");
  note.dataset.protoNote = "";

  const sendBtn = el("button", "dp-send");
  sendBtn.type = "button";
  sendBtn.innerHTML = ICONS.send;
  sendBtn.title = "Надіслати у тред (Enter)";
  sendBtn.setAttribute("aria-label", "Надіслати у тред");
  sendBtn.addEventListener("click", () => void sendNote());
  inputRow.append(note, sendBtn);

  if (isPhone()) {
    tools.append(collapseBtn);
    bar.append(tools, targetChip, inputRow, fileInput);
  } else {
    bar.append(tools, targetChip, inputRow, collapseBtn, fileInput);
  }

  // Tasks popover panel
  const panel = el("div", "dp-panel");
  const panelHead = el("div", "dp-panel-head");
  const panelTitle = el("span", "", "Задачі");
  const panelClose = el("button", "dp-x", "×");
  panelClose.type = "button";
  panelClose.setAttribute("aria-label", "Закрити задачі");
  panelClose.addEventListener("click", () => setTasksOpen(false));
  panelHead.append(panelTitle, panelClose);
  const panelList = el("ol", "dp-panel-list");
  panel.append(panelHead, panelList);

  // Status & notice overlays
  const status = el("div", "dp-status");
  const toastBox = el("div", "dp-toast");

  document.body.append(stage, bar, fab, pickBanner, panel, status, toastBox);

  function setCollapsed(next: boolean): void {
    collapsed = next;
    bar.dataset.collapsed = collapsed ? "1" : "0";
    stage.dataset.collapsed = collapsed ? "1" : "0";
    fab.dataset.show = collapsed ? "1" : "0";
    if (collapsed) setTasksOpen(false);
  }

  function setTasksOpen(next: boolean): void {
    tasksOpen = next;
    panel.dataset.open = next ? "1" : "0";
    tasksBtn.dataset.open = next ? "1" : "0";
    if (next) hideToast();
  }
  tasksBtn.addEventListener("click", () => setTasksOpen(!tasksOpen));

  function setMode(wanted: ViewMode): void {
    const next: ViewMode = isPhone() ? "full" : wanted;
    mode = next;
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {}
    const size = SIZES[next];
    if (size) {
      frame.dataset.framed = "1";
      frame.style.width = `${size.width}px`;
      frame.style.height = `${size.height}px`;
    } else {
      frame.dataset.framed = "0";
      frame.style.width = "100%";
      frame.style.height = "100%";
    }
    for (const [value, button] of modeButtons) button.dataset.on = value === next ? "1" : "0";
  }

  function syncDataUi(): void {
    dataBtn.dataset.mode = dataMode;
    dataText.textContent = dataMode === "live" ? "Live" : "Fake";
    dataBtn.disabled = !canLive && dataMode === "fake";
    resetBtn.style.display = dataMode === "fake" ? "inline-flex" : "none";
  }

  function syncThreadUi(thread: string | null | undefined): void {
    threadBound = typeof thread === "string" && thread.trim() !== "";
    noThreadBadge.dataset.show = threadBound ? "0" : "1";
    fabDot.dataset.unbound = threadBound ? "0" : "1";
  }

  function renderTodos(): void {
    const ordered = [
      ...todos.filter((t) => t.state === "ask"),
      ...todos.filter((t) => t.state !== "ask"),
    ];
    panelList.replaceChildren(
      ...ordered.map((todo) => {
        const row = el("li", "dp-panel-row");
        const mark = STATE_MARK[todo.state];
        const sym = el("span", "", mark.mark);
        sym.style.color = mark.color;
        sym.style.flex = "none";
        sym.style.width = "14px";
        const body = el("span", "", todo.text);
        if (todo.state === "done") body.style.color = "#8c8c96";
        if (todo.state === "ask") body.style.color = "#ffd59a";
        row.append(sym, body);
        return row;
      }),
    );
    const count = todoCount(todos);
    panelTitle.textContent =
      count.asks > 0
        ? `Задачі ${count.done}/${count.total} · ⚠ ${count.asks}`
        : `Задачі ${count.done}/${count.total}`;
    tasksBtn.dataset.show = count.total > 0 ? "1" : "0";
    tasksBtn.replaceChildren();
    const icon = el("span");
    icon.innerHTML = ICONS.list;
    const summary = el(
      "span",
      "",
      count.asks > 0
        ? `${count.done}/${count.total} · ⚠${count.asks}`
        : `${count.done}/${count.total}`,
    );
    tasksBtn.append(icon, summary);
    const activeCount = count.doing + count.open + count.asks;
    fabLabel.textContent = activeCount > 0 ? `Proto · ${activeCount}` : "Proto";
  }

  let statusTimer: number | undefined;
  function say(text: string, tone: "muted" | "ok" | "error" = "muted"): void {
    window.clearTimeout(statusTimer);
    status.replaceChildren();
    if (!text) {
      status.dataset.show = "0";
      return;
    }
    status.textContent = text;
    status.title = text;
    status.style.borderColor = tone === "ok" ? "#264d36" : tone === "error" ? "#5c2626" : "#303036";
    status.style.color = tone === "ok" ? "#5fd38d" : tone === "error" ? "#ff7a7a" : "#a1a1aa";
    status.dataset.show = "1";
    if (tone !== "error") {
      statusTimer = window.setTimeout(() => {
        status.dataset.show = "0";
      }, 3000);
    }
  }

  function showSending(): void {
    window.clearTimeout(statusTimer);
    status.replaceChildren();
    const spin = el("span");
    spin.innerHTML = ICONS.spinner;
    status.append(spin, el("span", "", "Надсилаю…"));
    status.style.borderColor = "#303036";
    status.style.color = "#a1a1aa";
    status.dataset.show = "1";
  }

  function showDeliveryAck(result: {
    readonly delivered: boolean;
    readonly error?: string;
    readonly commentId?: string;
  }): void {
    window.clearTimeout(statusTimer);
    status.replaceChildren();
    status.dataset.show = "1";
    if (result.delivered) {
      status.textContent = "✓ у тред";
      status.style.color = "#5fd38d";
      status.style.borderColor = "#264d36";
      statusTimer = window.setTimeout(() => {
        status.dataset.show = "0";
      }, 2500);
      return;
    }
    status.style.color = "#ff7a7a";
    status.style.borderColor = "#5c2626";
    const firstLine = (result.error ?? "").split("\n")[0]?.trim() ?? "";
    const short = firstLine.length > 44 ? `${firstLine.slice(0, 44)}…` : firstLine;
    status.append(el("span", "", short ? `✗ не доставлено · ${short}` : "✗ не доставлено"));
    const retryBtn = el("button", "dp-retry", "Повторити");
    retryBtn.type = "button";
    retryBtn.addEventListener("click", () => {
      retryBtn.disabled = true;
      void retryDelivery(result.commentId);
    });
    const dismissBtn = el("button", "dp-x", "×");
    dismissBtn.type = "button";
    dismissBtn.addEventListener("click", () => say(""));
    status.append(retryBtn, dismissBtn);
  }

  let toastTimer: number | undefined;
  function hideToast(): void {
    toastBox.dataset.show = "0";
    window.clearTimeout(toastTimer);
  }
  function showToast(titleText: string): void {
    const done = recentDone.splice(0);
    toastBox.replaceChildren(
      el("strong", "", titleText),
      ...done.map((item) => {
        const line = el("span", "", `✓ ${item}`);
        line.style.color = "#9fdcb4";
        return line;
      }),
    );
    if (tasksOpen) return;
    toastBox.dataset.show = "1";
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(hideToast, TOAST_MS);
  }
  toastBox.addEventListener("click", hideToast);

  function startPick(): void {
    picking = true;
    markBtn.dataset.on = "1";
    frame.contentWindow?.postMessage({ type: "proto:pick" }, location.origin);
    if (isPhone()) {
      setCollapsed(true);
      pickBanner.dataset.show = "1";
    } else {
      say("Клікни елемент · Esc — скасувати");
    }
  }

  function clearPending(): void {
    pending = undefined;
    targetChip.dataset.show = "0";
    targetText.textContent = "";
    markBtn.dataset.on = "0";
    pickBanner.dataset.show = "0";
    frame.contentWindow?.postMessage({ type: "proto:unmark" }, location.origin);
  }

  function togglePick(): void {
    if (picking || pending !== undefined) {
      picking = false;
      clearPending();
      say("");
    } else {
      startPick();
    }
  }

  function saveDraft(): void {
    try {
      if (note.value === "" && pasted.size === 0) sessionStorage.removeItem(DRAFT_KEY);
      else {
        sessionStorage.setItem(
          DRAFT_KEY,
          JSON.stringify({
            text: note.value,
            images: Array.from(pasted.entries()),
            seq: imageSeq,
          }),
        );
      }
    } catch {}
  }

  function restoreDraft(): void {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { text?: unknown; images?: unknown; seq?: unknown };
      if (typeof parsed.text === "string") note.value = parsed.text;
      if (Array.isArray(parsed.images)) {
        for (const pair of parsed.images) {
          if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") {
            pasted.set(pair[0], pair[1]);
          }
        }
      }
      if (typeof parsed.seq === "number") imageSeq = parsed.seq;
    } catch {}
  }
  restoreDraft();

  function dropLostImages(): void {
    for (const tag of Array.from(pasted.keys())) {
      if (!note.value.includes(tag)) pasted.delete(tag);
    }
    if (pasted.size === 0) imageSeq = 0;
    saveDraft();
  }

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error("file read error"));
      reader.readAsDataURL(file);
    });

  function attachFiles(files: readonly File[]): void {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    for (const file of images) {
      const tag = `[img${++imageSeq}]`;
      const start = note.selectionStart ?? note.value.length;
      const end = note.selectionEnd ?? start;
      const padBefore = start > 0 && !/\s$/.test(note.value.slice(0, start)) ? " " : "";
      const insert = `${padBefore}${tag} `;
      note.value = `${note.value.slice(0, start)}${insert}${note.value.slice(end)}`;
      note.setSelectionRange(start + insert.length, start + insert.length);
      pasted.set(tag, "");
      void readFileAsDataUrl(file).then(
        (data) => {
          if (pasted.has(tag)) pasted.set(tag, data);
          saveDraft();
          say(`${tag} додано`, "ok");
        },
        () => {
          pasted.delete(tag);
          say(`Не прочитав ${tag}`, "error");
        },
      );
    }
    dropLostImages();
    note.focus();
  }

  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = "";
    attachFiles(files);
  });

  note.addEventListener("paste", (event) => {
    const files = Array.from(event.clipboardData?.files ?? []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (files.length === 0) return;
    event.preventDefault();
    attachFiles(files);
  });

  note.addEventListener("input", dropLostImages);

  async function postJson<T>(
    url: string,
    body: unknown,
  ): Promise<{ ok: boolean; status: number; data: T }> {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as T;
    return { ok: response.ok, status: response.status, data };
  }

  async function loadState(): Promise<void> {
    try {
      const res = await fetch("/__proto/state", { cache: "no-store" });
      if (!res.ok) return;
      const state = (await res.json()) as ProtoStateResponse;
      syncThreadUi(state.thread);
      if (state.dataMode === "live" || state.dataMode === "fake") dataMode = state.dataMode;
      if (typeof state.canLive === "boolean") canLive = state.canLive;
      syncDataUi();
    } catch {}
  }
  void loadState();

  dataBtn.addEventListener("click", async () => {
    const next: DataMode = dataMode === "live" ? "fake" : "live";
    if (next === "live" && !canLive) return;
    dataBtn.disabled = true;
    try {
      const res = await postJson<{ ok?: boolean; dataMode?: DataMode; error?: string }>(
        "/__proto/data",
        { mode: next },
      );
      if (res.ok && res.data.dataMode) {
        dataMode = res.data.dataMode;
        syncDataUi();
        say(dataMode === "live" ? "Дані: Live" : "Дані: Fake", "ok");
        frame.contentWindow?.location.reload();
      } else {
        say(res.data.error ?? `HTTP ${res.status}`, "error");
      }
    } catch (error) {
      say(String(error), "error");
    } finally {
      dataBtn.disabled = false;
    }
  });

  resetBtn.addEventListener("click", async () => {
    resetBtn.disabled = true;
    try {
      const res = await postJson<{ ok?: boolean; error?: string }>("/__proto/data/reset", {});
      if (res.ok) {
        say("Fake дані скинуто", "ok");
        frame.contentWindow?.location.reload();
      } else {
        say(res.data.error ?? `HTTP ${res.status}`, "error");
      }
    } catch (error) {
      say(String(error), "error");
    } finally {
      resetBtn.disabled = false;
    }
  });

  async function retryDelivery(commentId?: string): Promise<void> {
    showSending();
    try {
      const res = await postJson<CommentResponse>(
        "/__proto/comment/retry",
        commentId ? { id: commentId } : {},
      );
      if (res.data.thread !== undefined) syncThreadUi(res.data.thread);
      showDeliveryAck({
        delivered: res.ok && res.data.delivered === true,
        ...(res.data.error
          ? { error: res.data.error }
          : !res.ok
            ? { error: `HTTP ${res.status}` }
            : {}),
        ...((res.data.commentId ?? commentId)
          ? { commentId: res.data.commentId ?? commentId }
          : {}),
      });
    } catch (error) {
      showDeliveryAck({
        delivered: false,
        error: error instanceof Error ? error.message : String(error),
        ...(commentId ? { commentId } : {}),
      });
    }
  }

  async function sendNote(): Promise<void> {
    const text = note.value.trim();
    if (!text) return;
    const size = SIZES[mode] ?? { width: frame.clientWidth, height: frame.clientHeight };
    const images = Array.from(pasted.entries())
      .filter(([tag, data]) => data !== "" && text.includes(tag))
      .map(([tag, data]) => ({ tag, data }));

    note.disabled = true;
    sendBtn.disabled = true;
    showSending();
    try {
      const res = await postJson<CommentResponse>("/__proto/comment", {
        text,
        url: cleanLocationUrl(frame),
        mode,
        dataMode,
        viewport: size,
        theme: frameTheme(frame),
        ...(pending ? { target: pending } : {}),
        ...(images.length > 0 ? { images } : {}),
      });
      if (res.data.thread !== undefined) syncThreadUi(res.data.thread);
      if (!res.ok) {
        showDeliveryAck({
          delivered: false,
          error: res.data.error ?? `HTTP ${res.status}`,
        });
        return;
      }
      const commentId = res.data.commentId ?? res.data.id;
      note.value = "";
      pasted.clear();
      imageSeq = 0;
      saveDraft();
      clearPending();
      showDeliveryAck({
        delivered: res.data.delivered === true,
        ...(res.data.error ? { error: res.data.error } : {}),
        ...(commentId ? { commentId } : {}),
      });
    } catch (error) {
      showDeliveryAck({
        delivered: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      note.disabled = false;
      sendBtn.disabled = false;
      if (!isPhone()) note.focus();
    }
  }

  note.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendNote();
    } else if (event.key === "Escape") {
      note.value = "";
      pasted.clear();
      imageSeq = 0;
      saveDraft();
      clearPending();
      say("");
      note.blur();
    }
  });

  function onShortcut(key: string): void {
    if (key === "c" || key === "C" || key === "с" || key === "С") togglePick();
    else if ("qQйЙ".includes(key)) setMode("mobile");
    else if ("wWцЦ".includes(key)) setMode("tablet");
    else if ("eEуУ".includes(key)) setMode("full");
    else if (key === "Escape") {
      picking = false;
      clearPending();
      say("");
    }
  }

  document.addEventListener("keydown", (event) => {
    if (event.target === note || event.metaKey || event.ctrlKey || event.altKey) return;
    onShortcut(event.key);
  });

  window.addEventListener("message", (event: MessageEvent<FromFrame>) => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "proto:url") {
      history.replaceState(null, "", data.url);
    } else if (data.type === "proto:key") {
      onShortcut(data.key);
    } else if (data.type === "proto:picked") {
      picking = false;
      pending = data.target;
      pickBanner.dataset.show = "0";
      targetText.textContent = data.target.label;
      targetChip.dataset.show = "1";
      markBtn.dataset.on = "1";
      if (isPhone()) setCollapsed(false);
      note.focus();
    } else if (data.type === "proto:pick-cancelled") {
      picking = false;
      clearPending();
      say("");
      if (isPhone()) setCollapsed(false);
    } else if (data.type === "proto:updated") {
      showToast("Апка оновилась");
    }
  });

  // Live SSE for /__proto/todo and /__proto/notice
  const events = new EventSource("/__proto/events");
  events.addEventListener("todo", (event) => {
    try {
      const parsed = JSON.parse((event as MessageEvent<string>).data) as { text?: string };
      if (typeof parsed.text !== "string") return;
      const next = parseTodos(parsed.text);
      if (todosSeen) {
        for (const item of newlyDone(todos, next)) {
          if (!recentDone.includes(item)) recentDone.push(item);
        }
      }
      todosSeen = true;
      todos = next;
      renderTodos();
    } catch {}
  });
  events.addEventListener("notice", (event) => {
    try {
      const parsed = JSON.parse((event as MessageEvent<string>).data) as {
        text?: string;
        reload?: boolean;
        host?: boolean;
      };
      if (parsed.host) {
        try {
          sessionStorage.setItem("desk-proto:notice", parsed.text ?? "");
        } catch {}
        location.reload();
        return;
      }
      if (parsed.reload) {
        try {
          frame.contentWindow?.location.reload();
        } catch {
          frame.src = buildAppUrl();
        }
      }
      showToast(parsed.text?.trim() ? parsed.text : "Оновлено");
    } catch {}
  });

  try {
    const carried = sessionStorage.getItem("desk-proto:notice");
    if (carried !== null) {
      sessionStorage.removeItem("desk-proto:notice");
      showToast(carried.trim() || "Оновлено");
    }
  } catch {}

  setMode(mode);
  setCollapsed(collapsed);
  syncDataUi();
}

mountHost();
