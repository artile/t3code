// The host page: the real app in a frame and the feedback bar below it. Plain DOM, so the bar
// never shares React, styles or state with the app it comments on.
type ViewMode = "mobile" | "tablet" | "full";

interface Target {
  readonly selector: string;
  readonly label: string;
  readonly text: string;
  readonly rect: { x: number; y: number; width: number; height: number };
}

interface SentNote {
  id: string | null;
  readonly text: string;
  state: "sending" | "delivered" | "failed" | "logged";
  error?: string;
}

const SIZES: Record<ViewMode, { width: number; height: number } | null> = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  full: null,
};
const MODE_KEY = "proto:mode";
const PRESETS = ["normal", "empty", "dense", "error"] as const;
const BAR = 54;

const readMode = (): ViewMode => {
  try {
    const stored = localStorage.getItem(MODE_KEY);
    return stored === "mobile" || stored === "tablet" || stored === "full" ? stored : "full";
  } catch {
    return "full";
  }
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, style: string, text = "") => {
  const node = document.createElement(tag);
  node.setAttribute("style", style);
  node.textContent = text;
  return node;
};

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

  let mode: ViewMode = readMode();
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

  const bar = el(
    "div",
    `position:fixed;left:50%;bottom:6px;transform:translateX(-50%);height:${BAR - 8}px;display:flex;align-items:center;gap:4px;padding:0 6px;background:#1b1b1b;border:1px solid #2f2f2f;border-radius:14px;box-shadow:0 8px 24px rgba(0,0,0,.45);box-sizing:border-box;max-width:calc(100vw - 12px)`,
  );
  const button = (label: string, title: string) => {
    const node = el(
      "button",
      "height:32px;min-width:32px;padding:0 8px;border-radius:9px;border:1px solid transparent;background:transparent;color:#bbb;cursor:pointer;font:12px system-ui",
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
  const pickButton = button("◎", "Pick an element (C)");
  pickButton.addEventListener("click", () => togglePick());
  bar.append(pickButton);

  const note = el(
    "textarea",
    "width:min(380px,40vw);height:32px;padding:7px 10px;box-sizing:border-box;border-radius:9px;border:1px solid #333;background:#101010;color:#f2f2f2;font:13px/16px system-ui;outline:none;resize:none",
  );
  note.rows = 1;
  note.placeholder = "Note to the thread — Enter sends, Esc clears";
  bar.append(note);

  const status = el(
    "button",
    "height:32px;padding:0 8px;border-radius:9px;border:0;background:transparent;font:12px system-ui;cursor:default;white-space:nowrap",
  );
  status.type = "button";
  bar.append(status);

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
    `position:fixed;left:50%;bottom:${BAR + 6}px;transform:translateX(-50%);max-width:min(560px,90vw);max-height:40vh;overflow:auto;margin:0;padding:10px 12px;background:#1b1b1b;border:1px solid #2f2f2f;border-radius:12px;color:#ddd;font:12px/18px ui-monospace,monospace;white-space:pre-wrap;display:none`,
  );
  todo.addEventListener("click", () => {
    panel.style.display = panel.style.display === "none" ? "block" : "none";
  });
  const toast = el(
    "div",
    `position:fixed;left:50%;bottom:${BAR + 6}px;transform:translateX(-50%);padding:8px 12px;background:#24324a;border:1px solid #3a4f73;border-radius:10px;color:#fff;display:none;cursor:pointer;max-width:90vw`,
  );
  toast.addEventListener("click", () => (toast.style.display = "none"));
  const outline = el(
    "div",
    "position:fixed;pointer-events:none;border:2px solid #4d94ff;background:rgba(77,148,255,.12);border-radius:3px;display:none;z-index:2",
  );
  document.body.append(stage, outline, panel, toast, bar);

  function setMode(next: ViewMode) {
    mode = next;
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {}
    const size = SIZES[next];
    frame.setAttribute(
      "style",
      size
        ? `width:${size.width}px;height:${size.height}px;border:1px solid #333;border-radius:12px;background:#fff;flex:none`
        : "width:100%;height:100%;border:0;background:#fff",
    );
    for (const [value, node] of modeButtons) setOn(node, value === next);
  }
  setMode(mode);

  // The frame's path, shown in the host URL so a reload or a shared link opens the same page.
  setInterval(() => {
    try {
      const inner = new URL(frame.contentWindow!.location.href);
      inner.searchParams.delete("proto");
      const next = `${inner.pathname}${inner.search}${inner.hash}`;
      if (next !== `${location.pathname}${location.search}${location.hash}`) {
        history.replaceState(null, "", next);
      }
    } catch {}
  }, 500);

  // Element pick
  let picking = false;
  let picked: Target | null = null;

  const selectorOf = (node: Element): string => {
    const parts: string[] = [];
    let current: Element | null = node;
    while (current && current.tagName !== "BODY" && parts.length < 5) {
      const testId = current.getAttribute("data-testid");
      if (testId) {
        parts.unshift(`[data-testid="${testId}"]`);
        break;
      }
      if (current.id) {
        parts.unshift(`#${CSS.escape(current.id)}`);
        break;
      }
      const parent: Element | null = current.parentElement;
      const tag = current.tagName.toLowerCase();
      const siblings = parent
        ? [...parent.children].filter((child) => child.tagName === current!.tagName)
        : [];
      parts.unshift(
        siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(current) + 1})` : tag,
      );
      current = parent;
    }
    return parts.join(" > ");
  };

  const labelOf = (node: Element): string =>
    node.getAttribute("aria-label") ??
    node.getAttribute("title") ??
    node.getAttribute("data-testid") ??
    node.tagName.toLowerCase();

  const frameOffset = () => frame.getBoundingClientRect();

  const showOutline = (rect: DOMRect | null) => {
    if (!rect) {
      outline.style.display = "none";
      return;
    }
    const offset = frameOffset();
    Object.assign(outline.style, {
      display: "block",
      left: `${offset.left + rect.left}px`,
      top: `${offset.top + rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
  };

  const onMove = (event: MouseEvent) => {
    if (event.target instanceof Element) showOutline(event.target.getBoundingClientRect());
  };
  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!(event.target instanceof Element)) return;
    const rect = event.target.getBoundingClientRect();
    picked = {
      selector: selectorOf(event.target),
      label: labelOf(event.target),
      text: (event.target.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 200),
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    };
    stopPick();
    showOutline(rect);
    note.placeholder = `Note on ${picked.label}`;
    note.focus();
  };

  function stopPick() {
    picking = false;
    setOn(pickButton, false);
    const doc = frame.contentDocument;
    doc?.removeEventListener("mousemove", onMove, true);
    doc?.removeEventListener("click", onClick, true);
  }
  function togglePick() {
    if (picking) {
      stopPick();
      showOutline(null);
      return;
    }
    const doc = frame.contentDocument;
    if (!doc) return;
    picking = true;
    setOn(pickButton, true);
    doc.addEventListener("mousemove", onMove, true);
    doc.addEventListener("click", onClick, true);
  }
  function clearPick() {
    stopPick();
    picked = null;
    showOutline(null);
    note.placeholder = "Note to the thread — Enter sends, Esc clears";
  }

  const notes: SentNote[] = [];
  const renderStatus = () => {
    const last = notes.at(-1);
    status.onclick = null;
    status.style.cursor = "default";
    if (!last) {
      status.textContent = "";
      return;
    }
    if (last.state === "sending") {
      status.textContent = "…";
      status.style.color = "#bbb";
    } else if (last.state === "delivered") {
      status.textContent = "✓ у тред";
      status.style.color = "#5fd38d";
    } else if (last.state === "logged") {
      status.textContent = "✓ лише лог";
      status.style.color = "#d9b45f";
    } else {
      status.textContent = "✗ не доставлено · retry";
      status.style.color = "#ff6b6b";
      status.title = last.error ?? "";
      status.style.cursor = "pointer";
      status.onclick = () => void retry(last);
    }
  };

  const applyResult = (
    sent: SentNote,
    body: { id?: string; delivered?: boolean; thread?: string | null; error?: string },
  ) => {
    sent.id = body.id ?? sent.id;
    sent.state = body.delivered ? "delivered" : body.thread ? "failed" : "logged";
    if (body.error !== undefined) sent.error = body.error;
    renderStatus();
  };

  async function send() {
    const text = note.value.trim();
    if (!text) return;
    const sent: SentNote = { id: null, text, state: "sending" };
    notes.push(sent);
    renderStatus();
    note.value = "";
    const viewport = SIZES[mode] ?? { width: frame.clientWidth, height: frame.clientHeight };
    const inner = (() => {
      try {
        const url = new URL(frame.contentWindow!.location.href);
        url.searchParams.delete("proto");
        return `${url.pathname}${url.search}${url.hash}`;
      } catch {
        return location.pathname;
      }
    })();
    const theme = frame.contentDocument?.documentElement.classList.contains("dark")
      ? "dark"
      : "light";
    const target = picked;
    clearPick();
    try {
      const response = await fetch("/__proto/comment", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text,
          url: inner,
          mode,
          viewport,
          theme,
          ...(target ? { target } : {}),
        }),
      });
      applyResult(sent, await response.json());
    } catch (error) {
      sent.state = "failed";
      sent.error = String(error);
      renderStatus();
    }
  }

  async function retry(sent: SentNote) {
    if (!sent.id) return;
    sent.state = "sending";
    renderStatus();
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
      renderStatus();
    }
  }

  note.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    } else if (event.key === "Escape") {
      event.preventDefault();
      note.value = "";
      clearPick();
      note.blur();
    }
  });

  // Q/W/E (and Й/Ц/У on a Ukrainian layout), C (С) and Esc, outside text fields of host and frame.
  const isEditable = (target: EventTarget | null) =>
    target instanceof Element &&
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
    if (picking) togglePick();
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
}
