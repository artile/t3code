import { decodeHtmlAttribute } from "../project/ProjectFaviconResolver.ts";
import {
  extractOuiInboxFromHtml,
  parseAllStaticDomQuestions,
  readOuiQuestion,
} from "./OuiInboxParser.ts";

const CONTEXT_LIMIT = 3000;

export interface QuestionOption {
  readonly label: string;
  readonly why?: string;
}

/** What a page asks, as a message on a phone can say it. */
export interface QuestionText {
  readonly question: string;
  readonly blocker?: boolean;
  readonly ticketId?: string;
  readonly options: ReadonlyArray<QuestionOption>;
  readonly context: string;
  readonly contextCut: boolean;
  /** `one`: a tap on an option answers the page. `text`: only words can. */
  readonly answer: "one" | "text";
}

// Buttons, fields and drawings say nothing in plain text; the options go out on their own.
const DROPPED_ELEMENT =
  /^(?:script|style|template|svg|button|select|textarea|noscript|label|h5|title)$/;
const DROPPED_CLASS =
  /(?:^|\s)(?:openui-form-control|oui-kbd-hint|oui-wi-wrap|oui-drawer-btn|urgent)(?:\s|$)/;
const VOID_ELEMENT = /^(?:area|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
const LINE_ELEMENT =
  /^(?:p|div|section|article|header|footer|h[1-6]|ul|ol|li|table|tr|br|hr|pre|blockquote|figure|figcaption|dl|dt|dd|details|summary)$/;
const CALLOUT_PART = /openui-callout-(?:title|description)/;
const STATUS_MARKS: Readonly<Record<string, string>> = {
  done: "✓ ",
  doing: "→ ",
  waiting: "… ",
  blocked: "! ",
  todo: "– ",
};
const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+|</gi;
const className = (attributes: string) => /\sclass="([^"]*)"/i.exec(attributes)?.[1] ?? "";

/** The words of a page part, a line for each block. */
export function htmlToText(html: string): string {
  let text = "";
  let dropped: { readonly name: string; depth: number } | null = null;
  let pre = 0;
  const breakLine = () => {
    text = text.replace(/[ \t]+$/, "");
    if (text !== "" && !text.endsWith("\n")) text += "\n";
  };
  for (const [token, closing, rawName, attributes = ""] of html.matchAll(TOKEN)) {
    if (token.startsWith("<!--")) continue;
    const name = rawName?.toLowerCase();
    if (dropped !== null) {
      if (name === dropped.name) dropped.depth += closing ? -1 : 1;
      if (dropped.depth === 0) dropped = null;
      continue;
    }
    if (name === undefined) {
      const words = decodeHtmlAttribute(token, true).replaceAll(" ", " ");
      if (pre > 0) text += words;
      else {
        const line = words.replace(/\s+/g, " ");
        text += /(?:^|\s)$/.test(text) ? line.trimStart() : line;
      }
      continue;
    }
    const classes = className(attributes);
    if (!closing && !VOID_ELEMENT.test(name)) {
      if (DROPPED_ELEMENT.test(name) || DROPPED_CLASS.test(classes)) {
        dropped = { name, depth: 1 };
        continue;
      }
    }
    if (name === "pre") pre = Math.max(0, pre + (closing ? -1 : 1));
    if (LINE_ELEMENT.test(name) || CALLOUT_PART.test(classes)) breakLine();
    if (closing) {
      if (name === "td" || name === "th") text += " | ";
    } else if (name === "li") text += STATUS_MARKS[classes] ?? "• ";
  }
  return text
    .split("\n")
    .map((line) => line.replace(/(?:\s*\|)+\s*$/, "").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function cutAtWord(text: string, limit: number): { text: string; cut: boolean } {
  if (text.length <= limit) return { text, cut: false };
  const head = text.slice(0, limit - 1);
  const word = /^[\s\S]*\s/.exec(head)?.[0].trimEnd() ?? "";
  // A text without spaces near the limit is cut inside its last word, never inside a character.
  const kept = word.length > limit / 2 ? word : head.replace(/[\uD800-\uDBFF]$/, "");
  return { text: `${kept}…`, cut: true };
}

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** Lines that say again what the message says in its own place are left out. */
const contextOf = (text: string, said: ReadonlyArray<string>) => {
  const repeated = new Set(said.map(flat));
  const { text: context, cut } = cutAtWord(
    text
      .split("\n")
      .filter((line) => line === "" || !repeated.has(flat(line)))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    CONTEXT_LIMIT,
  );
  return { context, contextCut: cut };
};

/** The page as `oui` builds it: its content is markup already, before the send bar. */
const shownContent = (html: string) => {
  const start = html.search(/<div\s+id="root"/);
  if (start === -1) return "";
  const end = html.indexOf('<div id="oui-bar"', start);
  return html.slice(start, end === -1 ? undefined : end);
};

/** What the parser finds in a page that draws itself only in a browser. */
const undrawnContent = (html: string) => {
  const inbox = extractOuiInboxFromHtml({
    html,
    attachmentId: "",
    fallbackTitle: "",
    createdAt: "",
  });
  const { trigger, proposal, statusLines } = inbox?.pendingDecision ?? {};
  const { title, body } = inbox?.pendingNote ?? {};
  return [title, proposal, trigger, body, ...(statusLines ?? []).map(({ text }) => text)]
    .filter((line) => line !== undefined && line.trim() !== "")
    .join("\n");
};

/** What a question page says, for a reader away from T3. `shown` is what T3 lists it under. */
export function readQuestionPage(html: string, shown: string): QuestionText {
  const { parts, blocker, ticketId } = readOuiQuestion(html);
  const cfgQuestions: Array<{
    readonly title: string;
    readonly options: ReadonlyArray<QuestionOption>;
  }> = parts.flatMap((part) => {
    if (part.type !== "questions" && part.type !== "turn") return [];
    const list: ReadonlyArray<{
      readonly title?: string;
      readonly opts?: ReadonlyArray<{ readonly label?: string; readonly why?: string }>;
      readonly opt?: ReadonlyArray<{ readonly label?: string; readonly why?: string }>;
    }> =
      part.questions !== undefined && part.questions.length > 0
        ? part.questions
        : part.type === "questions" && Array.isArray(part.items)
          ? part.items
          : [];
    return list.flatMap((q) => {
      const rawOpts =
        Array.isArray(q.opts) && q.opts.length > 0 ? q.opts : Array.isArray(q.opt) ? q.opt : [];
      const options: QuestionOption[] = rawOpts.flatMap((opt) => {
        if (typeof opt !== "object" || opt === null) return [];
        const label = typeof opt.label === "string" ? opt.label.trim() : "";
        const why = typeof opt.why === "string" ? opt.why.trim() : "";
        return label ? [{ label, ...(why ? { why } : {}) }] : [];
      });
      const title = typeof q.title === "string" ? q.title.trim() : "";
      return title || options.length > 0 ? [{ title: title || shown, options }] : [];
    });
  });
  const staticQuestions =
    cfgQuestions.length === 0 && parts.some((p) => p.type === "questions" || p.type === "turn")
      ? parseAllStaticDomQuestions(html)
      : [];
  const questions =
    cfgQuestions.length > 0
      ? cfgQuestions
      : staticQuestions.map((q) => ({
          title: q.question,
          options: q.options.map(({ label, why }) => ({
            label,
            ...(why ? { why } : {}),
          })),
        }));
  const single =
    questions.length === 1 && !parts.some(({ type }) => type === "tradeoff" || type === "decision")
      ? questions[0]!
      : null;
  const question = single?.title ?? shown;
  const list =
    single === null
      ? questions
          .map(({ title, options }, index) =>
            [
              `${index + 1}. ${title}`,
              ...options.map(({ label, why }) => `• ${label}${why ? `: ${why}` : ""}`),
            ].join("\n"),
          )
          .join("\n\n")
      : "";
  return {
    question,
    ...(blocker ? { blocker } : {}),
    ...(ticketId ? { ticketId } : {}),
    options: single?.options ?? [],
    answer: single !== null && single.options.length > 0 ? "one" : "text",
    ...contextOf(`${list}\n\n${htmlToText(shownContent(html)) || undrawnContent(html)}`, [
      question,
      shown,
      ...questions.map(({ title }) => title),
    ]),
  };
}
