import { isLinkApprovalCard, oneLine } from "@t3tools/shared/cardSignature";

/** The page of a question that a caller from outside puts into a thread. It works as an OUI page does. */

/**
 * A message to a client that PolicyGate holds: only a bare yes lets it go. No agent may take its card
 * away, for the reader would never learn that it waits.
 */
export const isGateCard = (name: string) => name.startsWith("gate--");

export interface QuestionCard {
  readonly name: string;
  readonly title: string;
  readonly question: string;
  readonly context: string;
  /** Texts of others, each in a frame of its own under the context. */
  readonly quotes?: ReadonlyArray<{ readonly title: string; readonly text: string }> | undefined;
  readonly options: ReadonlyArray<{ readonly label: string; readonly why?: string | undefined }>;
  readonly urgent: boolean;
  readonly noteTone?: "ok" | "info" | "warn" | "error" | undefined;
  readonly closes?: readonly string[] | undefined;
  readonly blocker?: boolean | undefined;
  readonly ticketId?: string | undefined;
  /**
   * Goes into the answer from the page's script, and is shown and listed nowhere. An answer without
   * it does not come from this page.
   */
  readonly key?: string | undefined;
  readonly image?: QuestionCardImage | undefined;
}

/** Its bytes are of the type it names. */
export interface QuestionCardImage {
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly name: string;
}

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]!);

const ESCAPE_MARK = "";
/**
 * JSON that a script can hold whatever its strings say. No character in them can end the script, or
 * look like a style or a local file to the checks that `HtmlRender` makes on scripts.
 */
const scriptJson = (value: unknown) =>
  JSON.stringify(value, (_key, entry: unknown) =>
    typeof entry === "string"
      ? entry.replace(/[^\p{L}\p{N} .,_-]/gu, (char) =>
          [...Array(char.length).keys()]
            .map((at) => ESCAPE_MARK + char.charCodeAt(at).toString(16).padStart(4, "0"))
            .join(""),
        )
      : entry,
  ).replaceAll(ESCAPE_MARK, "\\u");

/**
 * Characters that show nothing or turn the direction of the text. Not a line break, a tab, or the
 * joiner that makes one emoji out of several.
 */
const HIDDEN =
  /(?![\n\t])(?!(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d(?=\p{Extended_Pictographic}))[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
export const hidesNothing = (text: string) => text.search(HIDDEN) === -1;

/** Such a character can hide what a letter says, so the reader sees each one by its code. */
const showHidden = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(
      HIDDEN,
      (char) => `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`,
    );

// The shade at the foot of a long text tells that it goes on; it leaves at the end of the text.
const STYLE = `
*,::before{box-sizing:border-box}
body{margin:0;font:15px/1.5 var(--font-sans);color:var(--foreground)}
main{display:flex;flex-direction:column;gap:14px}
h1{margin:0;font-size:13px;font-weight:500;line-height:1.4;color:var(--muted-foreground);overflow-wrap:anywhere}
h2{margin:4px 0 0;font-size:19px;font-weight:600;line-height:1.35;overflow-wrap:anywhere;white-space:pre-line}
.urgent{display:inline-block;margin-right:8px;padding:1px 8px;border-radius:999px;background:var(--warning-surface);color:var(--warning-foreground);font-weight:600}
pre{margin:14px 0 0;padding:14px 16px;max-height:380px;overflow:auto;border:1px solid var(--border);border-radius:var(--radius);background:linear-gradient(transparent,var(--card) 70%) bottom/100% 44px no-repeat local,linear-gradient(transparent,color-mix(in oklab,var(--foreground) 14%,transparent)) bottom/100% 22px no-repeat scroll,var(--card);color:var(--card-foreground);font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}
blockquote{margin:14px 0 0;padding:0 0 0 12px;border-left:3px solid var(--warning-foreground)}
blockquote h3{margin:0;font-size:13px;font-weight:600;color:var(--warning-foreground)}
blockquote pre{margin-top:6px;max-height:300px}
.options{display:grid;gap:8px}
.option{display:grid;grid-template-columns:20px 1fr;gap:2px 10px;width:100%;padding:11px 14px;border:1px solid var(--border);border-radius:var(--radius);background:var(--card);color:inherit;font:inherit;text-align:left;cursor:pointer;overflow-wrap:anywhere}
.option::before{content:"";width:18px;height:18px;margin-top:2px;border:1.5px solid var(--muted-foreground);border-radius:50%}
.option b{font-weight:600}
.option small{grid-column:2;font-size:13px;color:var(--muted-foreground)}
.option[aria-checked=true]{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
.option[aria-checked=true]::before{border:5px solid var(--accent)}
.option.at,.option:focus-visible,pre:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.shot{margin-top:14px;overflow:auto}
.shot img{display:block;max-width:100%;height:auto;border:1px solid var(--border);border-radius:var(--radius);cursor:zoom-in}
.shot img.whole{max-width:none;cursor:zoom-out}
.send{display:flex;gap:8px;align-items:flex-end}
textarea{flex:1;min-width:0;height:44px;max-height:180px;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius);background:var(--card);color:inherit;font:inherit;font-size:16px;line-height:22px;resize:none}
textarea:focus{outline:none;border-color:var(--ring)}
.send button{height:44px;padding:0 18px;border:0;border-radius:var(--radius);background:var(--primary);color:var(--primary-foreground);font:inherit;font-weight:600;cursor:pointer}
.send button:disabled{opacity:.45;cursor:default}
.note{margin:-6px 0 0;font-size:13px;color:var(--muted-foreground)}
.note:empty{display:none}
.bad{color:var(--destructive)}
`;

// The page talks to its host as `shell.html` of oui does: `ui/message` sends the answer into the
// thread, `oui/nav` moves the choice with the keys of Highlight mode, `oui/draft-*` keeps a draft.
// oxlint-disable-next-line t3code/no-em-dash-copy -- the signature that closes the card
const SCRIPT = String.raw`
(() => {
  const native = window.__T3_OUI_BRIDGE__ && window.ReactNativeWebView;
  const framed = window.parent !== window;
  const post = (message) => {
    const payload = { jsonrpc: "2.0", ...message };
    if (native) window.ReactNativeWebView.postMessage(JSON.stringify(payload));
    else if (framed) window.parent.postMessage(payload, "*");
  };
  const tell = (method, params) => { if (framed && !native) post({ method, params: params || {} }); };
  let calls = 0;
  const ask = (method, params, wait) => new Promise((resolve) => {
    if (!native && !framed) return resolve(null);
    const id = "card-" + Date.now() + "-" + (calls += 1);
    const done = (value) => { clearTimeout(timer); window.removeEventListener("message", hear); resolve(value); };
    const hear = ({ source, data }) => {
      if ((native || source === window.parent) && data && data.jsonrpc === "2.0" && data.id === id) done(data);
    };
    const timer = setTimeout(() => done(null), wait);
    window.addEventListener("message", hear);
    post({ id, method, params });
  });

  const options = [...document.querySelectorAll(".option")];
  const comment = document.querySelector("textarea");
  const button = document.querySelector(".send button");
  const status = document.getElementById("status");
  const say = (text, bad) => { status.textContent = text; status.classList.toggle("bad", !!bad); };
  const isOn = (option) => option.getAttribute("aria-checked") === "true";
  const DRAFT = "oui-draft:card:" + CFG.reply;
  let images = 0, sending = false, sent = false, at = -1, next = false;

  const refresh = () => {
    const ready = options.some(isOn) || comment.value.trim() !== "" || images > 0;
    button.disabled = !ready || sending || sent;
    comment.style.height = "44px";
    if (comment.value) comment.style.height = Math.min(180, comment.scrollHeight + 2) + "px";
    tell("oui/nav-picked", { picked: ready });
  };
  // Words only: a choice made for an earlier text must not wait here, ready to send.
  const keep = () => post({ method: "oui/draft-set", params: { key: DRAFT, value: comment.value } });
  const choose = (option) => {
    const on = !isOn(option);
    options.forEach((other) => other.setAttribute("aria-checked", String(on && other === option)));
    sent = false; say(""); refresh();
  };
  const send = async () => {
    if (button.disabled) return;
    const picked = options.findIndex(isOn);
    const lines = [];
    if (picked >= 0) lines.push("✓ " + CFG.parts[0].questions[0].opts[picked].label);
    if (comment.value.trim()) lines.push(comment.value.trim());
    if (!lines.length) lines.push("Дивись зображення.");
    sending = true; refresh(); say("Надсилаю…");
    if (CFG.key) lines.push("\n" + CFG.key);
    const text = lines.join("\n") + "\n\n— зі сторінки " + CFG.reply;
    // Before the send: an answered card can leave the screen before the reply comes.
    post({ method: "oui/draft-clear", params: { key: DRAFT } });
    const reply = await ask("ui/message", { role: "user", content: [{ type: "text", text }] }, 6000);
    sending = false; sent = !!reply && !reply.error;
    if (sent) {
      say("✓ Надіслано в тред");
      if (next) tell("oui/nav-next-thread");
    } else {
      keep();
      say(reply ? "T3 не прийняв відповідь: " + reply.error.message : "T3 не відповів. Спробуй ще раз.", true);
    }
    next = false; refresh();
  };

  options.forEach((option, index) => option.addEventListener("click", () => { at = index; choose(option); }));
  button.addEventListener("click", send);
  const shot = document.querySelector(".shot img");
  if (shot) shot.addEventListener("click", () => shot.classList.toggle("whole"));
  comment.addEventListener("input", () => { sent = false; say(""); refresh(); keep(); });
  document.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const typing = event.target === comment;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault(); next = true; tell("oui/nav-plan-next"); send(); return;
    }
    if (typing) {
      if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); }
      else if (event.key === "Escape") { event.preventDefault(); comment.blur(); tell("oui/nav-focus-composer"); }
      return;
    }
    if (native || !framed || !event.isTrusted || event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.key === " " || event.key === "Enter") && event.target === button) return;
    if (!/^(?:KeyC|Arrow(?:Up|Down|Left|Right)|Tab|Escape|Backspace|PageUp|PageDown|Space|Enter)$/.test(event.code)) return;
    event.preventDefault();
    tell("oui/nav-key", { key: event.key, code: event.code, shiftKey: event.shiftKey });
  }, true);

  const show = (index) => {
    at = index;
    options.forEach((option, place) => option.classList.toggle("at", place === at));
    if (!options[at]) return;
    const { top, bottom } = options[at].getBoundingClientRect();
    tell("oui/nav-focus", { top, bottom });
  };
  const last = options.length - 1;
  const moves = {
    ping: () => tell("oui/nav-ready", { count: options.length, drawers: 0, commentText: true }),
    images: (params) => { images = Number(params.count) || 0; refresh(); },
    comment: ({ text }) => {
      show(-1); comment.focus();
      if (text) { comment.value = (comment.value ? comment.value.trimEnd() + " " : "") + text; refresh(); keep(); }
    },
    enter: () => show(Math.max(0, Math.min(at, last))),
    resume: () => show(Math.max(0, Math.min(at, last))),
    up: () => show(Math.max(0, at - 1)),
    down: () => { if (at >= last) { show(-1); tell("oui/nav-exit"); } else show(at + 1); },
    tab: () => show(at >= last ? 0 : at + 1),
    "shift-tab": () => show(at <= 0 ? last : at - 1),
    toggle: () => { show(Math.max(0, Math.min(at, last))); if (options[at]) choose(options[at]); },
    submit: () => {
      if (button.disabled && !sending && !sent && options[at]) choose(options[at]);
      show(-1); send();
    },
    "submit-next": () => { next = true; moves.submit(); },
    arm: () => show(-1),
    exit: () => show(-1),
  };
  window.addEventListener("message", ({ source, data }) => {
    if (source !== window.parent || !data || data.method !== "oui/nav" || !data.params) return;
    const move = Object.hasOwn(moves, data.params.action) ? moves[data.params.action] : null;
    if (move) move(data.params);
  });
  moves.ping(); refresh();
  ask("oui/draft-get", { key: DRAFT }, 800).then((reply) => {
    const draft = reply && reply.result && reply.result.value;
    if (typeof draft !== "string" || comment.value) return;
    comment.value = draft; refresh();
  });
})();
`;

export const QUESTION_CARD_HEIGHT = 900;

export function renderQuestionCard(card: QuestionCard): {
  html: string;
  text: string;
  title: string;
} {
  const title = oneLine(showHidden(card.title));
  const question = showHidden(card.question).trim();
  const context = showHidden(card.context).replace(/^\n+|\s+$/g, "");
  const quotes = (card.quotes ?? []).map(({ title, text }) => ({
    title: oneLine(title),
    text: showHidden(text),
  }));
  const options = card.options.map(({ label, why }) => ({
    label: oneLine(label),
    why: oneLine(showHidden(why ?? "")),
  }));
  const image =
    card.image === undefined
      ? ""
      : `\n<div class="shot"><img alt="${escapeHtml(oneLine(showHidden(card.image.name)))}" src="data:${card.image.mimeType};base64,${Buffer.from(card.image.bytes).toString("base64")}"></div>`;
  // The parser of OUI pages reads this first `CFG`; it must stand before any text from outside.
  const cfg = {
    parts: card.noteTone
      ? [
          {
            type: "turn",
            title,
            tone: card.noteTone,
            context: [question, context].filter(Boolean).join("\n"),
          },
        ]
      : [{ type: "questions", questions: [{ title: question, opts: options }] }],
    ...(card.closes?.length ? { closes: card.closes } : {}),
    reply: card.name,
    ...(card.key === undefined ? {} : { key: card.key }),
    ...(card.urgent ? { urgent: true } : {}),
    ...(card.blocker ? { blocker: true } : {}),
    ...(card.ticketId ? { ticket: card.ticketId } : {}),
  };
  const html = `<!doctype html>
<html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<script>const CFG = ${scriptJson(cfg)};
const OUI_SEVERAL_CARDS = true;</script>
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>
<div id="root"><h1>${card.urgent ? '<span class="urgent">Терміново</span>' : ""}${escapeHtml(title)}</h1>
<h2>${escapeHtml(question)}</h2>${context === "" ? "" : `\n<pre tabindex="0">\n${escapeHtml(context)}</pre>`}${quotes
    .map(
      ({ title, text }) =>
        `\n<blockquote><h3>${escapeHtml(title)}</h3><pre tabindex="0">\n${escapeHtml(text)}</pre></blockquote>`,
    )
    .join("")}${image}</div>
<div id="oui-bar" style="display:contents">
${
  options.length === 0
    ? ""
    : `<div class="options" role="radiogroup" aria-label="Варіанти">${options
        .map(
          ({ label, why }) =>
            `<button type="button" class="option" role="radio" aria-checked="false"><b>${escapeHtml(label)}</b>${why === "" ? "" : `<small>${escapeHtml(why)}</small>`}</button>`,
        )
        .join("")}</div>`
}
<div class="send"><textarea rows="1" aria-label="Коментар" placeholder="${options.length === 0 ? "Відповідь" : "Коментар"}"></textarea><button type="button" disabled>Надіслати</button></div>
${isGateCard(card.name) ? '<p class="note">Коментар замість «Так» поверне лист на правку.</p>' : ""}${isLinkApprovalCard(card.name) ? '<p class="note">Дозвіл діє без коментаря. З коментарем це відмова, і агент прочитає твої слова.</p>' : ""}
<p class="note" id="status" role="status"></p></div>
</main><script>${SCRIPT}</script></body></html>`;
  const text = [
    title,
    question,
    context,
    ...quotes.map(({ title, text }) => `${title}:\n${text}`),
    ...options.map(({ label, why }) => (why === "" ? label : `${label}\n${why}`)),
  ]
    .filter((line) => line !== "")
    .join("\n\n");
  // A card with no options is known by its title only.
  return { html, text, title: options.length === 0 ? oneLine(question) : title };
}
