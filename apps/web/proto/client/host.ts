// The host page: the app in a frame and the feedback bar, in plain DOM apart from the app.
// Pick, label and pasted `[imgN]` screenshots port web-app aux/proto/ui (pick.ts, host.ts); the
// comment box opens at the picked element, and a sent comment leaves a numbered pin on it.
type ViewMode = "mobile" | "tablet" | "full";
type Theme = "light" | "dark";

interface Target {
  readonly selector: string;
  readonly label: string;
  readonly text: string;
  readonly rect: { x: number; y: number; width: number; height: number };
}

interface SentNote {
  readonly n: number;
  id: string | null;
  readonly text: string;
  readonly target: Target | null;
  /** The commented element while it stays in the page; else the selector finds it again. */
  readonly element: Element | null;
  state: "sending" | "delivered" | "failed" | "logged";
  error?: string;
}

const SIZES: Record<ViewMode, { width: number; height: number } | null> = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  full: null,
};
const MODE_KEY = "proto:mode";
/** The proto's appearance: dark unless the bar switched it to light. */
export const PROTO_THEME_KEY = "proto:theme";
/** The app's own appearance setting (apps/web/src/themePalette.ts). */
export const APP_APPEARANCE_KEY = "t3code:theme-appearance-mode";
const PRESETS = ["normal", "empty", "dense", "error"] as const;
const BAR = 54;
const BOX_WIDTH = 320;
const STATE_COLOR: Record<SentNote["state"], string> = {
  sending: "#4d94ff",
  delivered: "#2fa866",
  logged: "#c99a2e",
  failed: "#e5484d",
};
const STATE_MARK: Record<SentNote["state"], string> = {
  sending: "…",
  delivered: "✓",
  logged: "✓ лог",
  failed: "✗",
};

const readMode = (): ViewMode => {
  try {
    const stored = localStorage.getItem(MODE_KEY);
    return stored === "mobile" || stored === "tablet" || stored === "full" ? stored : "full";
  } catch {
    return "full";
  }
};

const readTheme = (): Theme => {
  try {
    return localStorage.getItem(PROTO_THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, style: string, text = "") => {
  const node = document.createElement(tag);
  node.setAttribute("style", style);
  node.textContent = text;
  return node;
};

// From web-app aux/proto/ui/pick.ts: an id or test id ends the path, else tag and position.
// Here the path also stops only once it is unique, since a list repeats one test id per row.
const selectorOf = (element: Element): string => {
  const doc = element.ownerDocument;
  const unique = (selector: string) => {
    try {
      return doc.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  };
  const parts: string[] = [];
  let node: Element | null = element;
  while (node !== null && node.tagName !== "BODY" && parts.length < 8) {
    const testId = node.getAttribute("data-testid");
    const threadId = node.getAttribute("data-thread-id");
    const tag = node.tagName.toLowerCase();
    const parent: Element | null = node.parentElement;
    const same = parent
      ? [...parent.children].filter((child) => child.tagName === node!.tagName)
      : [];
    const piece =
      node.id !== ""
        ? `#${CSS.escape(node.id)}`
        : testId
          ? `[data-testid="${testId}"]${threadId ? `[data-thread-id="${threadId}"]` : ""}`
          : same.length > 1
            ? `${tag}:nth-of-type(${same.indexOf(node) + 1})`
            : tag;
    parts.unshift(piece);
    if ((node.id !== "" || testId) && unique(parts.join(" > "))) break;
    node = parent;
  }
  return parts.join(" > ");
};

// From web-app aux/proto/ui/pick.ts: role and accessible name, else the first words of the text.
const labelOf = (element: Element): string => {
  const role = element.getAttribute("role") ?? element.tagName.toLowerCase();
  const own =
    element.getAttribute("aria-label") ??
    element.getAttribute("title") ??
    element.getAttribute("placeholder") ??
    element.getAttribute("data-testid");
  const name = (own ?? (element.textContent ?? "").replace(/\s+/g, " ").slice(0, 40)).trim();
  return name === "" ? role : `${role} "${name}"`;
};

/** An element of this window or of the frame: `instanceof Element` fails across windows. */
const isElement = (value: unknown): value is Element =>
  typeof value === "object" && value !== null && (value as Node).nodeType === 1;

const readImage = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** Turns this page into the host: the app in a frame and the feedback bar. */
export function mountHost(): void {
  for (const node of document.querySelectorAll("style, link[rel=stylesheet]")) node.remove();
  document.body.replaceChildren();
  document.title = "Tao Code proto";
  document.documentElement.setAttribute("style", "background:#0e0e0e;color-scheme:dark");
  document.body.setAttribute(
    "style",
    "margin:0;background:#0e0e0e;height:100vh;overflow:hidden;font:13px system-ui;color:#ddd",
  );
  document.head.append(
    el(
      "style",
      "",
      "[data-proto-pin]{transition:transform .12s}[data-proto-pin]:hover{transform:scale(1.15)}" +
        "[data-proto-box] textarea::placeholder{color:#8c8c8c}",
    ),
  );

  let mode: ViewMode = readMode();
  let theme: Theme = readTheme();
  const frameUrl = (() => {
    const url = new URL(location.href);
    url.searchParams.set("proto", "bare");
    return `${url.pathname}${url.search}${url.hash}`;
  })();

  const stage = el(
    "div",
    `position:fixed;inset:0 0 ${BAR + 8}px 0;display:flex;align-items:safe center;justify-content:safe center;overflow:auto`,
  );
  const frame = document.createElement("iframe");
  frame.src = frameUrl;
  frame.title = "app";
  stage.append(frame);

  // Minimal macOS Notch HUD (Surface 3): shows only un-acked fork & note counts; hidden at 0/0.
  const notchHud = el(
    "button",
    "position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:30;display:none;align-items:center;justify-content:center;gap:10px;padding:7px 18px 9px;min-width:132px;background:#000;color:#fff;border:none;border-radius:0 0 16px 16px;box-shadow:0 8px 24px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.08);cursor:pointer;font:600 14px/1 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;font-variant-numeric:tabular-nums;transition:transform .14s ease,box-shadow .14s ease",
  );
  notchHud.type = "button";
  notchHud.title = "macOS Notch HUD — клік відкриває Decision Overlay";
  notchHud.dataset.protoNotchHud = "";
  const forkSvg =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#7dd3fc" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21v-7"/><path d="M12 14l-6-6"/><path d="M12 14l6-6"/><path d="M6 12V8h4"/><path d="M18 12V8h-4"/></svg>';
  const noteSvg =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';
  const renderNotchHud = (decisions: number, notes: number) => {
    if (decisions <= 0 && notes <= 0) {
      notchHud.style.display = "none";
      notchHud.innerHTML = "";
      return;
    }
    const parts: string[] = [];
    if (decisions > 0) {
      parts.push(
        `<span style="display:inline-flex;align-items:center;gap:5px">${forkSvg}<span>${decisions}</span></span>`,
      );
    }
    if (decisions > 0 && notes > 0) {
      parts.push(`<span style="width:1px;height:13px;background:rgba(255,255,255,.24)"></span>`);
    }
    if (notes > 0) {
      parts.push(
        `<span style="display:inline-flex;align-items:center;gap:5px"><span>${notes}</span>${noteSvg}</span>`,
      );
    }
    notchHud.innerHTML = parts.join("");
    notchHud.style.display = "inline-flex";
  };
  notchHud.addEventListener("mouseenter", () => {
    notchHud.style.transform = "translateX(-50%) translateY(1px) scale(1.03)";
    notchHud.style.boxShadow = "0 12px 30px rgba(0,0,0,.65),0 0 0 1px rgba(125,211,252,.38)";
  });
  notchHud.addEventListener("mouseleave", () => {
    notchHud.style.transform = "translateX(-50%)";
    notchHud.style.boxShadow = "0 8px 24px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.08)";
  });
  notchHud.addEventListener("click", () => {
    frame.contentWindow?.postMessage({ type: "t3:open-decision-overlay" }, "*");
    frame.contentWindow?.focus();
  });
  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data = event.data as { type?: unknown; decisions?: unknown; notes?: unknown } | null;
    if (
      data?.type === "t3:notch-hud" &&
      typeof data.decisions === "number" &&
      typeof data.notes === "number"
    ) {
      renderNotchHud(data.decisions, data.notes);
    }
  });
  document.body.append(notchHud);

  const bar = el(
    "div",
    `position:fixed;left:50%;bottom:6px;transform:translateX(-50%);height:${BAR - 8}px;display:flex;align-items:center;gap:4px;padding:0 6px;background:#1b1b1b;border:1px solid #2f2f2f;border-radius:14px;box-shadow:0 8px 24px rgba(0,0,0,.45);box-sizing:border-box;max-width:calc(100vw - 12px);z-index:20`,
  );
  const button = (label: string, title: string) => {
    const node = el(
      "button",
      "height:32px;min-width:32px;padding:0 8px;border-radius:9px;border:1px solid transparent;background:transparent;color:#bbb;cursor:pointer;font:12px system-ui;white-space:nowrap",
      label,
    );
    node.type = "button";
    node.title = title;
    return node;
  };
  const setOn = (node: HTMLElement, on: boolean) => {
    node.style.background = on ? "#2d3b55" : "transparent";
    node.style.color = on ? "#fff" : "#bbb";
  };

  const modeButtons = new Map<ViewMode, HTMLButtonElement>();
  for (const [value, label, key] of [
    ["mobile", "390", "Q"],
    ["tablet", "820", "W"],
    ["full", "Full", "E"],
  ] as const) {
    const node = button(label, `${label} (${key})`);
    node.addEventListener("click", () => setMode(value));
    modeButtons.set(value, node);
    bar.append(node);
  }
  const themeButton = button("", "Light / dark (T)");
  themeButton.addEventListener("click", () => toggleTheme());
  bar.append(themeButton);
  const pickButton = button("◎ Comment", "Comment on an element (C)");
  pickButton.addEventListener("click", () => togglePick());
  bar.append(pickButton);

  const note = el(
    "textarea",
    "width:min(300px,30vw);height:32px;padding:7px 10px;box-sizing:border-box;border-radius:9px;border:1px solid #333;background:#101010;color:#f2f2f2;font:13px/16px system-ui;outline:none;resize:none",
  );
  note.rows = 1;
  note.placeholder = "Note on the whole page — Enter sends";
  bar.append(note);

  const listButton = button("≡ 0", "Sent comments");
  bar.append(listButton);

  const preset = el(
    "select",
    "height:30px;border-radius:8px;border:1px solid #333;background:#101010;color:#ddd;font:12px system-ui",
  );
  preset.title = "World preset";
  for (const value of PRESETS) preset.append(new Option(value, value));
  preset.addEventListener("change", () => void postWorld("preset", preset.value));
  bar.append(preset);
  const reset = button("Reset", "Restore the preset's seed");
  reset.addEventListener("click", () => void postWorld("reset", preset.value));
  bar.append(reset);
  // A Chat Post tags @aplink_aibot in Telegram: a silent CosmOS Run for coop@myremotely.
  const incoming = button("@aplink_aibot", "Incoming Chat Post: a silent Run of coop@myremotely");
  incoming.addEventListener("click", () => {
    void fetch("/__proto/world/cosmos-incoming", { method: "POST" });
    showToast("Telegram: @aplink_aibot → coop@myremotely (10 s)");
  });
  bar.append(incoming);

  const todo = button("", "Agent todo");
  todo.style.display = "none";
  bar.append(todo);

  const panel = el(
    "pre",
    `position:fixed;left:50%;bottom:${BAR + 6}px;transform:translateX(-50%);max-width:min(560px,90vw);max-height:40vh;overflow:auto;margin:0;padding:10px 12px;background:#1b1b1b;border:1px solid #2f2f2f;border-radius:12px;color:#ddd;font:12px/18px ui-monospace,monospace;white-space:pre-wrap;display:none;z-index:21`,
  );
  todo.addEventListener("click", () => {
    panel.style.display = panel.style.display === "none" ? "block" : "none";
  });
  const toast = el(
    "div",
    `position:fixed;left:50%;bottom:${BAR + 6}px;transform:translateX(-50%);padding:8px 12px;background:#24324a;border:1px solid #3a4f73;border-radius:10px;color:#fff;display:none;cursor:pointer;max-width:90vw;z-index:22`,
  );
  toast.addEventListener("click", () => (toast.style.display = "none"));
  const outline = el(
    "div",
    "position:fixed;pointer-events:none;border:2px solid #4d94ff;background:rgba(77,148,255,.12);border-radius:3px;display:none;z-index:10",
  );
  const pins = el("div", "position:fixed;inset:0;pointer-events:none;z-index:11");

  // The inline comment box, placed at the picked element.
  const box = el(
    "div",
    `position:fixed;z-index:12;width:${BOX_WIDTH}px;display:none;flex-direction:column;gap:6px;padding:8px;background:#1b1b1b;border:1px solid #3a4f73;border-radius:12px;box-shadow:0 10px 28px rgba(0,0,0,.55);color:#ddd;font:12px system-ui`,
  );
  box.dataset.protoBox = "";
  const boxLabel = el(
    "div",
    "color:#9db8e8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap",
  );
  const boxText = el(
    "textarea",
    "width:100%;min-height:58px;padding:7px 9px;box-sizing:border-box;border-radius:8px;border:1px solid #333;background:#101010;color:#f2f2f2;font:13px/18px system-ui;outline:none;resize:vertical",
  );
  boxText.placeholder = "Comment — Enter sends, Shift+Enter new line";
  const boxHint = el("div", "color:#7c7c7c", "Esc cancels · paste a screenshot");
  box.append(boxLabel, boxText, boxHint);

  const list = el(
    "div",
    `position:fixed;right:12px;bottom:${BAR + 6}px;width:min(380px,calc(100vw - 24px));max-height:50vh;overflow:auto;display:none;flex-direction:column;background:#151515;border:1px solid #2f2f2f;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.5);z-index:21`,
  );
  listButton.addEventListener("click", () => {
    list.style.display = list.style.display === "none" ? "flex" : "none";
    renderList();
  });

  document.body.append(stage, outline, pins, box, list, panel, toast, bar);

  function setMode(next: ViewMode) {
    mode = next;
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {}
    const size = SIZES[next];
    frame.setAttribute(
      "style",
      size
        ? `width:${size.width}px;height:${size.height}px;border:1px solid #333;border-radius:12px;background:#000;flex:none`
        : "width:100%;height:100%;border:0;background:#000",
    );
    for (const [value, node] of modeButtons) setOn(node, value === next);
  }
  setMode(mode);

  const renderTheme = () => {
    themeButton.textContent = theme === "dark" ? "☾ Dark" : "☀ Light";
  };
  renderTheme();
  function toggleTheme() {
    theme = theme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(PROTO_THEME_KEY, theme);
      localStorage.setItem(APP_APPEARANCE_KEY, theme);
    } catch {}
    renderTheme();
    frame.contentWindow?.location.reload();
  }

  const innerUrl = () => {
    try {
      const url = new URL(frame.contentWindow!.location.href);
      url.searchParams.delete("proto");
      return `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return location.pathname;
    }
  };
  // The frame's path, shown in the host URL so a reload or a shared link opens the same page.
  setInterval(() => {
    const next = innerUrl();
    if (next !== `${location.pathname}${location.search}${location.hash}`) {
      history.replaceState(null, "", next);
    }
  }, 500);

  const frameOffset = () => frame.getBoundingClientRect();
  const hostRect = (rect: { x: number; y: number; width: number; height: number }) => {
    const offset = frameOffset();
    return {
      x: offset.left + rect.x,
      y: offset.top + rect.y,
      width: rect.width,
      height: rect.height,
    };
  };

  const showOutline = (rect: DOMRect | null) => {
    if (!rect) {
      outline.style.display = "none";
      return;
    }
    const at = hostRect(rect);
    Object.assign(outline.style, {
      display: "block",
      left: `${at.x}px`,
      top: `${at.y}px`,
      width: `${at.width}px`,
      height: `${at.height}px`,
    });
  };

  // Element pick
  let picking = false;
  let picked: Target | null = null;
  let pickedElement: Element | null = null;

  const onMove = (event: MouseEvent) => {
    if (isElement(event.target)) showOutline(event.target.getBoundingClientRect());
  };
  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!isElement(event.target)) return;
    const element = event.target;
    const rect = element.getBoundingClientRect();
    picked = {
      selector: selectorOf(element),
      label: labelOf(element),
      text: (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 200),
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    };
    pickedElement = element;
    stopPick();
    showOutline(rect);
    toast.style.display = "none";
    openBox();
  };

  function stopPick() {
    picking = false;
    setOn(pickButton, false);
    const doc = frame.contentDocument;
    doc?.removeEventListener("mousemove", onMove, true);
    doc?.removeEventListener("click", onClick, true);
    if (doc) doc.documentElement.style.cursor = "";
  }
  function togglePick() {
    if (picking || picked) {
      clearPick();
      return;
    }
    const doc = frame.contentDocument;
    if (!doc) return;
    picking = true;
    setOn(pickButton, true);
    doc.documentElement.style.cursor = "crosshair";
    doc.addEventListener("mousemove", onMove, true);
    doc.addEventListener("click", onClick, true);
    showToast("Click an element · Esc cancels");
  }
  function clearPick() {
    stopPick();
    picked = null;
    pickedElement = null;
    showOutline(null);
    box.style.display = "none";
    boxText.value = "";
    forgetImages(boxText);
  }

  /** Places the box under the element, else above it, inside the window. */
  const placeBox = () => {
    if (!picked) return;
    const current = pickedElement?.isConnected
      ? pickedElement.getBoundingClientRect()
      : picked.rect;
    const at = hostRect(current);
    const height = box.offsetHeight || 120;
    const below = at.y + at.height + 8;
    const top =
      below + height < window.innerHeight - BAR - 8 ? below : Math.max(8, at.y - height - 8);
    const left = Math.min(Math.max(8, at.x), window.innerWidth - BOX_WIDTH - 8);
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  };
  function openBox() {
    if (!picked) return;
    boxLabel.textContent = picked.label;
    boxLabel.title = picked.selector;
    box.style.display = "flex";
    placeBox();
    boxText.focus();
  }

  // Pasted screenshots: a `[imgN]` tag in the text, the image kept until the text loses the tag.
  const pasted = new Map<string, string>();
  let imageSeq = 0;
  const forgetImages = (field: HTMLTextAreaElement) => {
    for (const tag of pasted.keys()) if (!field.value.includes(tag)) pasted.delete(tag);
  };
  const onPaste = (field: HTMLTextAreaElement) => (event: ClipboardEvent) => {
    const files = [...(event.clipboardData?.files ?? [])].filter((file) =>
      file.type.startsWith("image/"),
    );
    if (files.length === 0) return;
    event.preventDefault();
    for (const file of files) {
      const tag = `[img${++imageSeq}]`;
      const start = field.selectionStart ?? field.value.length;
      const end = field.selectionEnd ?? start;
      field.value = `${field.value.slice(0, start)}${tag}${field.value.slice(end)}`;
      field.setSelectionRange(start + tag.length, start + tag.length);
      pasted.set(tag, "");
      void readImage(file).then(
        (data) => {
          if (pasted.has(tag)) pasted.set(tag, data);
        },
        () => {
          pasted.delete(tag);
          showToast(`Could not read ${tag}`);
        },
      );
    }
  };
  boxText.addEventListener("paste", onPaste(boxText));
  note.addEventListener("paste", onPaste(note));
  const imagesOf = (text: string) =>
    [...pasted]
      .filter(([tag, data]) => data !== "" && text.includes(tag))
      .map(([tag, data]) => ({
        tag,
        data,
      }));

  // Sent comments: a numbered pin on the element and a row in the list, each with its status.
  const notes: SentNote[] = [];
  const renderPins = () => {
    const doc = frame.contentDocument;
    pins.replaceChildren(
      ...notes.flatMap((sent) => {
        if (!sent.target) return [];
        let rect: { x: number; y: number; width: number; height: number } = sent.target.rect;
        try {
          const found = sent.element?.isConnected
            ? sent.element
            : doc?.querySelector(sent.target.selector);
          if (found) rect = found.getBoundingClientRect();
        } catch {}
        const at = hostRect(rect);
        const pin = el(
          "button",
          `position:fixed;left:${Math.round(at.x + at.width - 9)}px;top:${Math.round(at.y - 9)}px;width:20px;height:20px;border-radius:10px 10px 10px 2px;border:1.5px solid #fff;background:${STATE_COLOR[sent.state]};color:#fff;font:600 11px/1 system-ui;display:grid;place-items:center;padding:0;cursor:pointer;pointer-events:auto;box-shadow:0 2px 6px rgba(0,0,0,.5)`,
          String(sent.n),
        );
        pin.type = "button";
        pin.dataset.protoPin = String(sent.n);
        pin.title = `#${sent.n} ${STATE_MARK[sent.state]} ${sent.text}`;
        pin.addEventListener("click", () => {
          list.style.display = "flex";
          renderList(sent.n);
        });
        return [pin];
      }),
    );
  };
  const renderList = (focus?: number) => {
    listButton.textContent = `≡ ${notes.length}${notes.some((sent) => sent.state === "failed") ? " ✗" : ""}`;
    if (list.style.display === "none") return;
    const head = el(
      "div",
      "padding:10px 12px;border-bottom:1px solid #2a2a2a;font-weight:600;color:#e6e6e6",
      notes.length === 0 ? "No comments yet — press C" : `Comments · ${notes.length}`,
    );
    list.replaceChildren(
      head,
      ...[...notes].reverse().map((sent) => {
        const row = el(
          "div",
          `display:flex;gap:8px;align-items:flex-start;padding:8px 12px;border-bottom:1px solid #222;${sent.n === focus ? "background:#1f2a3d;" : ""}`,
        );
        const number = el(
          "span",
          `flex:none;width:20px;height:20px;border-radius:10px;background:${STATE_COLOR[sent.state]};color:#fff;font:600 11px/20px system-ui;text-align:center`,
          String(sent.n),
        );
        const body = el("div", "flex:1;min-width:0;display:flex;flex-direction:column;gap:2px");
        body.append(
          el("span", "color:#e6e6e6;white-space:pre-wrap;word-break:break-word", sent.text),
          el(
            "span",
            "color:#8c8c8c;overflow:hidden;text-overflow:ellipsis;white-space:nowrap",
            sent.target ? sent.target.label : "whole page",
          ),
        );
        if (sent.state === "failed" && sent.error) {
          body.append(el("span", "color:#ff8a8a", sent.error.slice(0, 160)));
        }
        const mark = el(
          "span",
          `flex:none;color:${STATE_COLOR[sent.state]};font:600 12px system-ui`,
          STATE_MARK[sent.state],
        );
        row.append(number, body, mark);
        if (sent.state === "failed" && sent.id) {
          const again = button("Retry", "Send again");
          again.style.height = "22px";
          again.style.border = "1px solid #5c2626";
          again.addEventListener("click", () => void retry(sent));
          row.append(again);
        }
        return row;
      }),
    );
  };
  const refresh = () => {
    renderPins();
    renderList();
  };
  setInterval(() => {
    if (notes.some((sent) => sent.target)) renderPins();
    if (box.style.display !== "none") placeBox();
  }, 250);

  const applyResult = (
    sent: SentNote,
    body: { id?: string; delivered?: boolean; thread?: string | null; error?: string },
  ) => {
    sent.id = body.id ?? sent.id;
    sent.state = body.delivered ? "delivered" : body.thread ? "failed" : "logged";
    if (body.error !== undefined) sent.error = body.error;
    refresh();
  };

  async function send(field: HTMLTextAreaElement, target: Target | null) {
    const text = field.value.trim();
    if (!text) return;
    const sent: SentNote = {
      n: notes.length + 1,
      id: null,
      text,
      target,
      element: target ? pickedElement : null,
      state: "sending",
    };
    notes.push(sent);
    const images = imagesOf(text);
    field.value = "";
    if (target) clearPick();
    forgetImages(field);
    refresh();
    const viewport = SIZES[mode] ?? { width: frame.clientWidth, height: frame.clientHeight };
    const frameTheme = frame.contentDocument?.documentElement.classList.contains("dark")
      ? "dark"
      : "light";
    try {
      const response = await fetch("/__proto/comment", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text,
          url: innerUrl(),
          mode,
          viewport,
          theme: frameTheme,
          ...(target ? { target } : {}),
          ...(images.length > 0 ? { images } : {}),
        }),
      });
      applyResult(sent, await response.json());
    } catch (error) {
      sent.state = "failed";
      sent.error = String(error);
      refresh();
    }
  }

  async function retry(sent: SentNote) {
    if (!sent.id) return;
    sent.state = "sending";
    refresh();
    try {
      const response = await fetch("/__proto/comment/retry", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: sent.id }),
      });
      applyResult(sent, await response.json());
    } catch (error) {
      sent.state = "failed";
      sent.error = String(error);
      refresh();
    }
  }

  boxText.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send(boxText, picked);
    } else if (event.key === "Escape") {
      event.preventDefault();
      clearPick();
    }
  });
  note.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send(note, null);
    } else if (event.key === "Escape") {
      event.preventDefault();
      note.value = "";
      forgetImages(note);
      note.blur();
    }
  });

  // Q/W/E (and Й/Ц/У on a Ukrainian layout), C (С), T (Е) and Esc, outside text fields.
  const isEditable = (target: EventTarget | null) =>
    isElement(target) &&
    target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']") !==
      null;
  const onKey = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target)) return;
    const key = event.key.toLowerCase();
    const action =
      key === "q" || key === "й"
        ? () => setMode("mobile")
        : key === "w" || key === "ц"
          ? () => setMode("tablet")
          : key === "e" || key === "у"
            ? () => setMode("full")
            : key === "c" || key === "с"
              ? () => togglePick()
              : key === "t" || key === "е"
                ? () => toggleTheme()
                : key === "escape"
                  ? () => clearPick()
                  : null;
    if (!action) return;
    event.preventDefault();
    action();
  };
  window.addEventListener("keydown", onKey);
  frame.addEventListener("load", () => {
    frame.contentWindow?.addEventListener("keydown", onKey);
    if (picking) {
      stopPick();
      togglePick();
    }
  });

  async function postWorld(kind: "preset" | "reset", value: string) {
    await fetch(`/__proto/world/${kind}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ preset: value }),
    });
    showToast(kind === "reset" ? `World reset: ${value}` : `World preset: ${value}`);
  }
  void fetch("/__proto/world")
    .then((response) => response.json() as Promise<{ preset?: string }>)
    .then((body) => {
      const fromUrl = new URLSearchParams(location.search).get("state");
      preset.value = fromUrl ?? body.preset ?? "normal";
    })
    .catch(() => {});

  // Agent channel: todo list and notices.
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  function showToast(text: string) {
    toast.textContent = text;
    toast.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.style.display = "none"), 15_000);
  }
  const renderTodo = (text: string) => {
    const lines = text.split("\n").filter((line) => line.trim());
    panel.textContent = lines.join("\n");
    if (lines.length === 0) {
      todo.style.display = "none";
      panel.style.display = "none";
      return;
    }
    const done = lines.filter((line) => line.startsWith("+")).length;
    const active = lines.find((line) => line.startsWith(">"));
    todo.style.display = "inline-block";
    todo.textContent = `${done}/${lines.length}${active ? ` ${active.slice(1).trim().slice(0, 28)}` : ""}`;
  };
  const events = new EventSource("/__proto/events");
  events.addEventListener("todo", (event) => renderTodo(JSON.parse(event.data).text ?? ""));
  events.addEventListener("notice", (event) => {
    const data = JSON.parse(event.data) as { text: string; reload?: boolean; host?: boolean };
    showToast(data.text);
    if (data.host) location.reload();
    else if (data.reload) frame.contentWindow?.location.reload();
  });
  renderList();
}
