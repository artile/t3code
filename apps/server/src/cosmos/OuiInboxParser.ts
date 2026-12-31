import type {
  CosmosDecisionOption,
  CosmosDecisionPrompt,
  CosmosHighSignalNote,
  CosmosStatusLine,
} from "@t3tools/contracts/cosmosConsole";
import { oneLine } from "@t3tools/shared/cardSignature";

export interface ParsedOuiInbox {
  readonly pendingDecision?: CosmosDecisionPrompt | undefined;
  readonly pendingNote?: CosmosHighSignalNote | undefined;
  readonly card?: OuiCard | undefined;
}

export interface OuiCard {
  /** The page's file name, which signs its answers. A later page of the same name replaces it. */
  readonly name: string | null;
  /** The page asks the reader to choose or to answer. */
  readonly asks: boolean;
  /** Built since a thread can hold several cards: a question then stays until it is answered. */
  readonly keepsQuestions: boolean;
  readonly urgent: boolean;
  readonly blocker: boolean;
  readonly ticketId?: string | undefined;
  /** Names of earlier cards that need no answer any more. */
  readonly closes: ReadonlyArray<string>;
  /** Cards with the same group may be answered together. Absent on a single card. */
  readonly batchGroup?: string | undefined;
  /** How far a yes may reach, as the card offers it. */
  readonly allowScopes?: ReadonlyArray<string> | undefined;
}

interface OuiCfgQuestionOption {
  readonly label?: string;
  readonly why?: string;
  readonly rec?: boolean;
}

interface OuiCfgQuestion {
  readonly title?: string;
  readonly hint?: string;
  readonly opts?: ReadonlyArray<OuiCfgQuestionOption>;
  readonly opt?: ReadonlyArray<OuiCfgQuestionOption>;
}

interface OuiCfgPart {
  readonly type?: string;
  readonly cap?: string;
  readonly title?: string;
  readonly text?: string;
  readonly source?: string;
  readonly tone?: string;
  readonly verdict?: string;
  readonly channel?: string;
  readonly author?: string;
  readonly state?: string;
  readonly context?: unknown;
  readonly reply?: unknown;
  readonly actions?: ReadonlyArray<{
    readonly state?: string;
    readonly kind?: string;
    readonly depth?: number;
    readonly indent?: number;
    readonly text?: string;
  }>;
  readonly questions?: ReadonlyArray<OuiCfgQuestion>;
  readonly items?: ReadonlyArray<{
    readonly state?: string;
    readonly text?: string;
    readonly indent?: number;
    readonly depth?: number;
    readonly title?: string;
    readonly hint?: string;
    readonly opts?: ReadonlyArray<OuiCfgQuestionOption>;
    readonly opt?: ReadonlyArray<OuiCfgQuestionOption>;
  }>;
  readonly paths?: ReadonlyArray<string>;
  readonly files?: ReadonlyArray<string | { readonly path?: string }>;
}

function asTextLines(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((entry) => {
        if (typeof entry === "string") return entry.trim();
        if (typeof entry === "object" && entry !== null) {
          const obj = entry as Record<string, unknown>;
          for (const key of ["text", "body", "summary", "title", "label"]) {
            if (typeof obj[key] === "string" && obj[key].trim().length > 0) {
              return obj[key].trim();
            }
          }
        }
        return "";
      })
      .filter((line) => line.length > 0)
      .join("\n");
  }
  if (typeof value === "object" && value !== null) {
    const obj = value as Record<string, unknown>;
    for (const key of ["text", "body", "summary", "title"]) {
      if (typeof obj[key] === "string" && obj[key].trim().length > 0) {
        return obj[key].trim();
      }
    }
  }
  return "";
}

function asSingleLine(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

interface OuiCfg {
  readonly parts?: ReadonlyArray<OuiCfgPart>;
  readonly recs?: ReadonlyArray<string>;
  readonly reply?: string;
  readonly urgent?: boolean;
  readonly blocker?: boolean;
  readonly ticket?: string;
  readonly closes?: ReadonlyArray<string>;
  readonly batchGroup?: unknown;
  readonly batch_group?: unknown;
  readonly allowScopes?: unknown;
  readonly allow_scopes?: unknown;
}

/** `shell.html` declares it since the reader can hold several cards of one thread. */
const SEVERAL_CARDS_MARK = "const OUI_SEVERAL_CARDS = true";

const ASKING_PARTS = new Set(["questions", "tradeoff", "decision"]);

const VALID_STATES = new Set(["+", ">", "~", "!", "-"]);

function normalizeStatusState(value: string | undefined): CosmosStatusLine["state"] {
  if (value !== undefined && VALID_STATES.has(value)) {
    return value as CosmosStatusLine["state"];
  }
  switch (value) {
    case "done":
      return "+";
    case "doing":
      return ">";
    case "waiting":
      return "~";
    case "blocked":
      return "!";
    default:
      return "-";
  }
}

function unescapeJsString(raw: string): string {
  return raw.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim();
}

function extractConstCfg(html: string): OuiCfg | null {
  const marker = /\bconst\s+(?:OUI_)?CFG\s*=\s*/.exec(html);
  if (!marker) return null;
  const jsonStart = html.indexOf("{", marker.index + marker[0].length);
  if (jsonStart === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = jsonStart; i < html.length; i += 1) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end === -1) return null;
  try {
    const raw = html.slice(jsonStart, end).replace(/<\\\//g, "</");
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as OuiCfg) : null;
  } catch {
    return null;
  }
}

/** The name that signs a page's answers, by its own settings, also when the page is no card. */
const nameOf = (cfg: OuiCfg | null) =>
  typeof cfg?.reply === "string" ? cfg.reply.replace(/\.oui$/, "") || null : null;
export const readOuiName = (html: string) => {
  const name = nameOf(extractConstCfg(html));
  return name === null ? null : { name, keepsQuestions: html.includes(SEVERAL_CARDS_MARK) };
};

const ticketOf = (cfg: OuiCfg | null) =>
  typeof cfg?.ticket === "string" ? cfg.ticket.trim() || undefined : undefined;

const MAX_BATCH_WORD = 100;
const batchWord = (value: unknown) => {
  const word = typeof value === "string" ? oneLine(value) : "";
  // A cut name could join two groups, so a name that is too long counts as none.
  return word.length <= MAX_BATCH_WORD ? word : "";
};

function batchOf(cfg: OuiCfg | null): Pick<OuiCard, "batchGroup" | "allowScopes"> {
  const batchGroup = batchWord(cfg?.batchGroup ?? cfg?.batch_group);
  const scopes = cfg?.allowScopes ?? cfg?.allow_scopes;
  return {
    ...(batchGroup === "" ? {} : { batchGroup }),
    // An empty list stays: a limit that names no known scope must not read as no limit.
    ...(scopes == null
      ? {}
      : {
          allowScopes: [
            ...new Set((Array.isArray(scopes) ? scopes : [scopes]).map(batchWord)),
          ].filter((scope) => scope !== ""),
        }),
  };
}

export const readOuiQuestion = (html: string) => {
  const cfg = extractConstCfg(html);
  return { parts: cfg?.parts ?? [], blocker: cfg?.blocker === true, ticketId: ticketOf(cfg) };
};

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function parseCalloutFromOuiText(text: string): {
  readonly variant: string;
  readonly title: string;
  readonly description: string;
} | null {
  const match =
    /Callout\(\s*"([^"]+)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/.exec(text);
  if (!match) return null;
  return {
    variant: match[1] ?? "info",
    title: unescapeJsString(match[2] ?? ""),
    description: unescapeJsString(match[3] ?? ""),
  };
}

/** A page that `oui build` drew keeps the callout only in its markup. */
function parseStaticDomCallout(html: string): ReturnType<typeof parseCalloutFromOuiText> {
  const match =
    /<div\s+class="openui-callout openui-callout-(\w+)"[^>]*>\s*<span\s+class="openui-callout-title">([\s\S]*?)<\/span>(?:\s*<span\s+class="openui-callout-description">([\s\S]*?)<\/span>\s*<\/div>)?/.exec(
      html,
    );
  if (match === null) return null;
  return {
    variant: match[1]!,
    title: stripTags(match[2]!),
    description: stripTags(match[3] ?? ""),
  };
}

function parseCardHeaderFromOuiText(text: string): string | null {
  const match = /CardHeader\(\s*"((?:[^"\\]|\\.)*)"\s*\)/.exec(text);
  return match ? unescapeJsString(match[1] ?? "") : null;
}

function parseNextActionsFromOuiText(
  text: string,
  recs: ReadonlySet<string>,
): ReadonlyArray<CosmosDecisionOption> {
  if (!/Form\(\s*"next"/.test(text)) return [];
  const actions: CosmosDecisionOption[] = [];
  const regex =
    /CheckBoxItem\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"(?:\s*,\s*(true|false))?\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const label = unescapeJsString(match[1] ?? "");
    const why = unescapeJsString(match[2] ?? "");
    const id = unescapeJsString(match[3] ?? "") || `next-${actions.length + 1}`;
    const defaultChecked = match[4] === "true";
    if (label.length === 0) continue;
    actions.push({
      id,
      label,
      ...(why.length > 0 ? { why } : {}),
      ...(defaultChecked || recs.has(label) ? { recommended: true } : {}),
    });
  }
  return actions;
}

function parseStatusLinesFromPart(part: OuiCfgPart): ReadonlyArray<CosmosStatusLine> {
  if (Array.isArray(part.items) && part.items.length > 0) {
    return part.items
      .filter((item) => typeof item.text === "string" && item.text.trim().length > 0)
      .map((item) => {
        const indent = item.indent ?? item.depth ?? 0;
        return {
          state: normalizeStatusState(item.state),
          text: item.text!.trim(),
          ...(indent > 0 ? { indent } : {}),
        };
      });
  }
  if (typeof part.text === "string") {
    const lines: CosmosStatusLine[] = [];
    for (const rawLine of part.text.split("\n")) {
      const m = /^(\s*)([+>~!-])\s+(.+)$/.exec(rawLine);
      if (!m) continue;
      const indent = Math.floor((m[1]?.length ?? 0) / 2);
      const state = normalizeStatusState(m[2]);
      const text = (m[3] ?? "").trim();
      if (text.length === 0) continue;
      lines.push({ state, text, ...(indent > 0 ? { indent } : {}) });
    }
    return lines;
  }
  return [];
}

function parseFilesFromPart(part: OuiCfgPart): ReadonlyArray<string> {
  if (Array.isArray(part.paths)) {
    return part.paths.filter((p): p is string => typeof p === "string" && p.trim().length > 0);
  }
  if (Array.isArray(part.files)) {
    return part.files.flatMap((entry) => {
      if (typeof entry === "string" && entry.trim().length > 0) return [entry.trim()];
      if (typeof entry === "object" && entry !== null && typeof entry.path === "string") {
        return entry.path.trim().length > 0 ? [entry.path.trim()] : [];
      }
      return [];
    });
  }
  if (typeof part.text === "string") {
    return part.text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("@"));
  }
  return [];
}

function parseStaticDomStatusLines(html: string): ReadonlyArray<CosmosStatusLine> {
  const lines: CosmosStatusLine[] = [];
  const liRegex =
    /<li\s+class="(done|doing|waiting|blocked|todo)"(?:[^>]*style="[^"]*padding-left:\s*(\d+)px[^"]*")?[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>\s*<\/li>/g;
  let match: RegExpExecArray | null;
  while ((match = liRegex.exec(html)) !== null) {
    const state = normalizeStatusState(match[1]);
    const px = Number(match[2] ?? "0");
    const indent = px > 0 ? Math.max(1, Math.round(px / 20)) : 0;
    const text = stripTags(match[3] ?? "");
    if (text.length > 0) {
      lines.push({ state, text, ...(indent > 0 ? { indent } : {}) });
    }
  }
  return lines;
}

const NON_DOM_MARKUP =
  /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<template\b(?![^>]*\bid\s*=\s*["']oui-static["'])[^>]*>[\s\S]*?<\/template\s*>/gi;

function extractDivBlock(
  html: string,
  openMatch: RegExpExecArray,
): { readonly inner: string; readonly end: number } {
  const start = openMatch.index + openMatch[0].length;
  if (openMatch[0].endsWith("/>")) return { inner: "", end: start };
  const tagRegex = /<\/?div\b[^>]*>/gi;
  tagRegex.lastIndex = start;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = tagRegex.exec(html)) !== null) {
    const tag = m[0];
    if (tag.startsWith("</")) {
      depth -= 1;
      if (depth === 0) return { inner: html.slice(start, m.index), end: m.index + tag.length };
    } else if (!tag.endsWith("/>")) {
      depth += 1;
    }
  }
  return { inner: html.slice(start), end: html.length };
}

export interface StaticDomQuestion {
  readonly question: string;
  readonly options: ReadonlyArray<CosmosDecisionOption>;
}

export function parseAllStaticDomQuestions(html: string): StaticDomQuestion[] {
  const dom = html.replace(NON_DOM_MARKUP, "");
  const openRegex = /<div\b[^>]*\bclass\s*=\s*"(?:[^"]*\s)?oui-q(?:\s[^"]*)?"[^>]*>/gi;
  const results: StaticDomQuestion[] = [];
  let openMatch: RegExpExecArray | null;
  while ((openMatch = openRegex.exec(dom)) !== null) {
    const { inner: block, end } = extractDivBlock(dom, openMatch);
    openRegex.lastIndex = end;
    const titleMatch = /<h5[^>]*>([\s\S]*?)<\/h5>/i.exec(block);
    const dataTitleMatch = /\bdata-title="([^"]*)"/i.exec(openMatch[0]);
    const question = stripTags(titleMatch?.[1] ?? dataTitleMatch?.[1] ?? "");
    if (question.length === 0) continue;
    const options: CosmosDecisionOption[] = [];
    const labelRegex = /<label[^>]*>([\s\S]*?)<\/label>/gi;
    let m: RegExpExecArray | null;
    while ((m = labelRegex.exec(block)) !== null) {
      const fullTag = m[0];
      const inner = m[1] ?? "";
      const optLabel = stripTags(
        /<span\s+class="l"[^>]*>([\s\S]*?)<\/span>/i.exec(inner)?.[1] ?? "",
      );
      const why = stripTags(/<small[^>]*>([\s\S]*?)<\/small>/i.exec(inner)?.[1] ?? "");
      const recommended =
        inner.includes('class="rec"') || /\bclass="[^"]*\brecd\b[^"]*"/i.test(fullTag);
      if (optLabel.length === 0) continue;
      options.push({
        id: `opt-${options.length + 1}`,
        label: optLabel,
        ...(why.length > 0 ? { why } : {}),
        ...(recommended ? { recommended: true } : {}),
      });
    }
    if (options.length > 0) results.push({ question, options });
  }
  return results;
}

export function parseStaticDomQuestions(html: string): StaticDomQuestion | null {
  return parseAllStaticDomQuestions(html)[0] ?? null;
}

function questionOptionsOf(q: OuiCfgQuestion): ReadonlyArray<OuiCfgQuestionOption> {
  if (q.opts !== undefined && q.opts.length > 0) return q.opts;
  return q.opt ?? [];
}

function mapQuestionOptions(
  rawOptions: ReadonlyArray<OuiCfgQuestionOption>,
): CosmosDecisionOption[] {
  return rawOptions
    .filter((opt) => typeof opt.label === "string" && opt.label.trim().length > 0)
    .map((opt, idx) => ({
      id: `q-${idx + 1}`,
      label: opt.label!.trim(),
      ...(typeof opt.why === "string" && opt.why.trim().length > 0 ? { why: opt.why.trim() } : {}),
      ...(opt.rec ? { recommended: true } : {}),
    }));
}

function partQuestionsOf(part: OuiCfgPart): ReadonlyArray<OuiCfgQuestion> {
  if (part.questions !== undefined && part.questions.length > 0) return part.questions;
  if (part.type === "questions" && Array.isArray(part.items) && part.items.length > 0) {
    return part.items;
  }
  return [];
}

/**
 * Extracts a structured Decision (`@questions` / `@turn ?`) or High-Signal Note (`Callout` +
 * `@status` + `@files` + `Form("next")`) from an OpenUI HTML document produced by `oui build`.
 * Returns `null` for non-OUI HTML documents (plain charts/mockups) so noise never enters the inbox.
 */
export function extractOuiInboxFromHtml(input: {
  readonly html: string;
  readonly attachmentId: string;
  readonly fallbackTitle: string;
  readonly createdAt: string;
}): ParsedOuiInbox | null {
  try {
    const inbox = extractOuiInboxFromHtmlInner(input);
    const cfg = extractConstCfg(input.html);
    const asks =
      inbox?.pendingDecision !== undefined ||
      cfg?.urgent === true ||
      cfg?.blocker === true ||
      (cfg?.parts ?? []).some(
        (part) =>
          (part.type !== undefined && ASKING_PARTS.has(part.type)) ||
          (part.type === "turn" && (part.questions?.length ?? 0) > 0),
      );
    if (inbox === null && !asks) return null;
    return {
      ...inbox,
      card: {
        asks,
        name: nameOf(cfg),
        keepsQuestions: input.html.includes(SEVERAL_CARDS_MARK),
        urgent: cfg?.urgent === true,
        blocker: cfg?.blocker === true,
        ticketId: ticketOf(cfg),
        closes: Array.isArray(cfg?.closes)
          ? cfg.closes.filter((name): name is string => typeof name === "string")
          : [],
        ...batchOf(cfg),
      },
    };
  } catch {
    return null;
  }
}

function extractOuiInboxFromHtmlInner(input: {
  readonly html: string;
  readonly attachmentId: string;
  readonly fallbackTitle: string;
  readonly createdAt: string;
}): ParsedOuiInbox | null {
  const cfg = extractConstCfg(input.html);
  if (cfg === null || !Array.isArray(cfg.parts)) return null;

  const recs = new Set((cfg.recs ?? []).map((entry) => entry.trim()));
  let callout: {
    readonly variant: string;
    readonly title: string;
    readonly description: string;
  } | null = null;
  let headerTitle: string | null = null;
  const statusLines: CosmosStatusLine[] = [];
  const files: string[] = [];
  const nextActions: CosmosDecisionOption[] = [];
  let turnPart: OuiCfgPart | null = null;
  let questionsPart: OuiCfgPart | null = null;

  for (const part of cfg.parts) {
    if (part.type === "turn" && turnPart === null) {
      turnPart = part;
    } else if (part.type === "questions" && questionsPart === null) {
      questionsPart = part;
    } else if (part.type === "status") {
      statusLines.push(...parseStatusLinesFromPart(part));
    } else if (part.type === "files") {
      files.push(...parseFilesFromPart(part));
    } else if (part.type === "oui" && typeof part.text === "string") {
      if (callout === null) callout = parseCalloutFromOuiText(part.text);
      if (headerTitle === null) headerTitle = parseCardHeaderFromOuiText(part.text);
      nextActions.push(...parseNextActionsFromOuiText(part.text, recs));
    }
  }

  if (statusLines.length === 0) {
    statusLines.push(...parseStaticDomStatusLines(input.html));
  }
  callout ??= parseStaticDomCallout(input.html);

  // 1. `@turn` with questions (live CFG `opts`/`opt` or static snapshot DOM) -> Decision
  if (turnPart !== null) {
    let questionText = "";
    let options: CosmosDecisionOption[] = [];
    if (turnPart.questions !== undefined && turnPart.questions.length > 0) {
      const firstQ = turnPart.questions[0]!;
      questionText = asSingleLine(firstQ.title);
      options = mapQuestionOptions(questionOptionsOf(firstQ));
    } else if (turnPart.questions === undefined && questionsPart === null) {
      const staticQ = parseStaticDomQuestions(input.html);
      if (staticQ !== null) {
        questionText = staticQ.question;
        options = [...staticQ.options];
      }
    }
    const turnStatus: CosmosStatusLine[] = (turnPart.actions ?? [])
      .filter((a) => typeof a.text === "string" && a.text.trim().length > 0)
      .map((a) => {
        const indent = a.depth ?? a.indent;
        return {
          state: normalizeStatusState(a.state ?? a.kind),
          text: a.text!.trim(),
          ...(typeof indent === "number" && indent > 0 ? { indent } : {}),
        };
      });
    const combinedStatus = turnStatus.length > 0 ? turnStatus : statusLines;
    const turnChannel = asSingleLine(turnPart.source) || asSingleLine(turnPart.channel);
    const turnAuthor = asSingleLine(turnPart.author) || asSingleLine(turnPart.cap);
    const turnContext = asTextLines(turnPart.context) || asSingleLine(turnPart.verdict);
    const turnReply = asTextLines(turnPart.reply);
    if (options.length > 0 && questionText.length > 0) {
      return {
        pendingDecision: {
          id: input.attachmentId,
          ...(turnChannel ? { channel: turnChannel } : {}),
          ...(turnAuthor ? { author: turnAuthor } : {}),
          trigger: turnContext || callout?.description || headerTitle || input.fallbackTitle,
          ...(turnReply ? { proposal: turnReply } : {}),
          ...(combinedStatus.length > 0 ? { statusLines: combinedStatus } : {}),
          ...(files.length > 0 ? { files } : {}),
          question: questionText,
          options,
          createdAt: input.createdAt,
        },
      };
    }
  }

  // 2. `@questions` (live CFG `questions`/`items` with `opts`/`opt`, or static snapshot DOM) -> Decision
  if (questionsPart !== null) {
    let questionText = "";
    let options: CosmosDecisionOption[] = [];
    const cfgQuestions = partQuestionsOf(questionsPart);
    if (cfgQuestions.length > 0) {
      const firstQ = cfgQuestions[0]!;
      questionText = asSingleLine(firstQ.title);
      options = mapQuestionOptions(questionOptionsOf(firstQ));
    } else {
      const staticQ = parseStaticDomQuestions(input.html);
      if (staticQ !== null) {
        questionText = staticQ.question;
        options = [...staticQ.options];
      }
    }
    if (questionText.length > 0 && options.length > 0) {
      return {
        pendingDecision: {
          id: input.attachmentId,
          trigger: callout?.description || callout?.title || headerTitle || input.fallbackTitle,
          ...(callout?.title && callout.description ? { proposal: callout.title } : {}),
          ...(statusLines.length > 0 ? { statusLines } : {}),
          ...(files.length > 0 ? { files } : {}),
          question: questionText,
          options,
          createdAt: input.createdAt,
        },
      };
    }
  }

  // 3. Finished OpenUI turn without blocking question -> High-Signal Note (Verdict + @status + Form("next"))
  const turnStatusLines: CosmosStatusLine[] = (turnPart?.actions ?? [])
    .filter((a) => typeof a.text === "string" && a.text.trim().length > 0)
    .map((a) => {
      const indent = a.depth ?? a.indent;
      return {
        state: normalizeStatusState(a.state ?? a.kind),
        text: a.text!.trim(),
        ...(typeof indent === "number" && indent > 0 ? { indent } : {}),
      };
    });
  const noteStatusLines = turnStatusLines.length > 0 ? turnStatusLines : statusLines;
  const turnState = (asSingleLine(turnPart?.state) || asSingleLine(turnPart?.tone)).toLowerCase();
  const hasBlockedStatus = noteStatusLines.some((line) => line.state === "!");
  const isAlert =
    callout?.variant === "warning" ||
    callout?.variant === "error" ||
    turnState === "alert" ||
    turnState === "warn" ||
    turnState === "warning" ||
    turnState === "error" ||
    turnState === "danger" ||
    hasBlockedStatus;

  const title =
    callout?.title ||
    headerTitle ||
    asSingleLine(turnPart?.verdict) ||
    asSingleLine(turnPart?.title) ||
    asSingleLine(turnPart?.cap) ||
    input.fallbackTitle.trim();
  const body =
    callout?.description ||
    asTextLines(turnPart?.context) ||
    asTextLines(turnPart?.reply) ||
    asSingleLine(turnPart?.verdict) ||
    "";

  if (title.length === 0) return null;
  if (
    callout === null &&
    turnPart === null &&
    noteStatusLines.length === 0 &&
    nextActions.length === 0
  ) {
    return null;
  }

  return {
    pendingNote: {
      id: input.attachmentId,
      kind: isAlert ? "alert" : "result",
      title,
      body: body || title,
      ...(noteStatusLines.length > 0 ? { statusLines: noteStatusLines } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(nextActions.length > 0 ? { nextActions } : {}),
      createdAt: input.createdAt,
    },
  };
}

function cleanAgentMessage(text: string | null | undefined): string {
  const trimmed = (text ?? "").trim();
  if (trimmed.length === 0 || trimmed === "↑") return "";
  return trimmed;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Extracts readable context, key steps, and plan excerpt from an active `proposed_plan` markdown
 * so Decision Overlay shows the real plan instead of a generic placeholder.
 */
export function buildDecisionFromProposedPlan(input: {
  readonly planId: string;
  readonly markdown: string;
  readonly latestAssistantText?: string | null;
  readonly fallbackTitle: string;
  readonly createdAt: string;
}): CosmosDecisionPrompt {
  const normalized = input.markdown.replace(/\r\n/g, "\n").trim();
  const lines = normalized.split("\n");
  let firstHeading = "";
  const introLines: string[] = [];
  const stepDetails: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) {
      if (introLines.length > 0) break;
      continue;
    }
    if (line.startsWith("#")) {
      const heading = line.replace(/^#+\s*/, "").trim();
      if (firstHeading.length === 0) {
        firstHeading = heading;
      } else if (stepDetails.length < 6) {
        stepDetails.push(heading);
      }
      continue;
    }
    if (/^([-*]|\d+[.)])\s+/.test(line)) {
      if (stepDetails.length < 6) {
        stepDetails.push(line.replace(/^([-*]|\d+[.)])\s+/, "").trim());
      }
      continue;
    }
    if (introLines.length < 3) {
      introLines.push(line);
    }
  }

  // Collect remaining headings/bullets across the whole markdown if intro loop broke early.
  if (stepDetails.length < 6) {
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/^#{2,3}\s+/.test(line)) {
        const heading = line.replace(/^#+\s*/, "").trim();
        if (heading.length > 0 && heading !== firstHeading && !stepDetails.includes(heading)) {
          stepDetails.push(heading);
        }
      } else if (/^(\d+[.)]|[-*])\s+/.test(line) && stepDetails.length < 6) {
        const bullet = line.replace(/^(\d+[.)]|[-*])\s+/, "").trim();
        if (bullet.length > 0 && !stepDetails.includes(bullet)) {
          stepDetails.push(truncateText(bullet, 160));
        }
      }
      if (stepDetails.length >= 6) break;
    }
  }

  const assistantContext = cleanAgentMessage(input.latestAssistantText);
  const trigger =
    introLines.join(" ") ||
    (firstHeading.length > 0 ? firstHeading : "") ||
    assistantContext ||
    input.fallbackTitle;

  const proposal = normalized.length > 0 ? truncateText(normalized, 2200) : undefined;

  return {
    id: `plan:${input.planId}`,
    channel: "Plan",
    trigger: truncateText(trigger, 500),
    ...(stepDetails.length > 0 ? { details: stepDetails } : {}),
    ...(proposal !== undefined ? { proposal } : {}),
    question: "Схвалити план та перейти до реалізації?",
    options: [
      {
        id: "implement",
        label: "Схвалити план і виконати",
        why: "Переводить тред до імплементації за цим планом",
        recommended: true,
      },
      {
        id: "revise",
        label: "Уточнити план перед виконанням",
        why: "Додай правки в поле нижче або відкрий тред",
      },
    ],
    createdAt: input.createdAt,
  };
}

/**
 * Extracts real question, options, and agent context from a pending `user_input_request` turn item.
 */
export function buildDecisionFromUserInputRequest(input: {
  readonly requestId: string;
  readonly questions: ReadonlyArray<{
    readonly id: string;
    readonly header: string;
    readonly question: string;
    readonly options: ReadonlyArray<{
      readonly label: string;
      readonly description: string;
    }>;
  }>;
  readonly latestAssistantText?: string | null;
  readonly fallbackTitle: string;
  readonly createdAt: string;
}): CosmosDecisionPrompt | null {
  const first = input.questions[0];
  if (first === undefined) return null;
  const assistantContext = cleanAgentMessage(input.latestAssistantText);
  const extraQuestions = input.questions
    .slice(1)
    .map((q) => `${q.header}: ${q.question}`)
    .slice(0, 4);

  const options: CosmosDecisionOption[] = first.options.map((opt, idx) => {
    const isRecommended =
      /\(recommended\)|рекомендовано/i.test(opt.label) ||
      (idx === 0 && !first.options.some((o) => /\(recommended\)|рекомендовано/i.test(o.label)));
    return {
      id: `req-opt-${idx + 1}`,
      label: oneLine(opt.label).replace(/^\(Recommended\)\s*/i, "") || oneLine(opt.label),
      ...(opt.description.trim().length > 0 ? { why: opt.description.trim() } : {}),
      ...(isRecommended ? { recommended: true } : {}),
    };
  });

  return {
    id: `req:${input.requestId}`,
    channel: "T3",
    ...(first.header.trim().length > 0 ? { author: first.header.trim() } : {}),
    trigger: truncateText(assistantContext || first.question || input.fallbackTitle, 600),
    ...(extraQuestions.length > 0 ? { details: extraQuestions } : {}),
    question: first.question.trim() || first.header.trim(),
    options:
      options.length > 0
        ? options
        : [
            {
              id: "approve",
              label: "Підтвердити і продовжити",
              recommended: true,
            },
          ],
    createdAt: input.createdAt,
  };
}

/**
 * Extracts real prompt, reason, and options from a pending `approval_request` turn item.
 */
export function buildDecisionFromApprovalRequest(input: {
  readonly requestId: string;
  readonly requestKind: string;
  readonly prompt?: string | undefined;
  readonly reason?: string | undefined;
  readonly appName?: string | undefined;
  readonly options?:
    | ReadonlyArray<{
        readonly decision: string;
        readonly label: string;
        readonly warning?: string | undefined;
      }>
    | undefined;
  readonly latestAssistantText?: string | null;
  readonly fallbackTitle: string;
  readonly createdAt: string;
}): CosmosDecisionPrompt {
  const assistantContext = cleanAgentMessage(input.latestAssistantText);
  const promptText = (input.prompt ?? "").trim();
  const reasonText = (input.reason ?? "").trim();
  const trigger = reasonText || assistantContext || promptText || input.fallbackTitle;
  const proposal = promptText.length > 0 && promptText !== trigger ? promptText : undefined;

  const mappedOptions: CosmosDecisionOption[] = (input.options ?? []).map((opt, idx) => ({
    id: opt.decision || `approval-${idx + 1}`,
    label: oneLine(opt.label),
    ...(opt.warning ? { why: opt.warning } : {}),
    ...(idx === 0 ? { recommended: true } : {}),
  }));

  return {
    id: `req:${input.requestId}`,
    channel: input.appName ?? input.requestKind,
    trigger: truncateText(trigger, 600),
    ...(proposal !== undefined ? { proposal: truncateText(proposal, 1500) } : {}),
    question: promptText || "Підтвердити запит агента?",
    options:
      mappedOptions.length > 0
        ? mappedOptions
        : [
            {
              id: "approve",
              label: "Підтвердити і продовжити",
              why: "Дозволяє виконання дії агента",
              recommended: true,
            },
            {
              id: "decline",
              label: "Відхилити дію",
              why: "Повертає контроль агенту без виконання",
            },
          ],
    createdAt: input.createdAt,
  };
}

/**
 * Extracts a thread-only secret prompt from a waiting `secret_request` turn item.
 * Never offers chat-reply confirmation options: replying in chat cancels the secret request.
 */
export function buildDecisionFromSecretRequest(input: {
  readonly requestId: string;
  readonly label: string;
  readonly reason?: string | undefined;
  readonly fallbackTitle: string;
  readonly createdAt: string;
}): CosmosDecisionPrompt {
  const label = oneLine(input.label);
  const reason = (input.reason ?? "").trim();
  return {
    id: `req:${input.requestId}`,
    channel: "Secret",
    trigger: truncateText(reason || label || input.fallbackTitle, 600),
    details: ["Відкрий тред (⌘I), щоб безпечно ввести секрет. Не надсилай його у чат."],
    question: label ? `Ввести секрет у треді (⌘I): ${label}` : "Ввести секрет у треді (⌘I)",
    options: [],
    createdAt: input.createdAt,
  };
}

/**
 * Extracts a thread-only link prompt from a waiting `link_request` turn item.
 */
export function buildDecisionFromLinkRequest(input: {
  readonly requestId: string;
  readonly url?: string | undefined;
  readonly hint?: string | undefined;
  readonly reason?: string | undefined;
  readonly fallbackTitle: string;
  readonly createdAt: string;
}): CosmosDecisionPrompt {
  const target = oneLine(input.url ?? input.hint ?? "");
  const reason = (input.reason ?? "").trim();
  return {
    id: `req:${input.requestId}`,
    channel: "Link",
    trigger: truncateText(reason || target || input.fallbackTitle, 600),
    details: ["Відкрий тред (⌘I), щоб підтвердити підключення середовища."],
    question: target
      ? `Підключити середовище у треді (⌘I): ${target}`
      : "Підключити середовище у треді (⌘I)",
    options: [],
    createdAt: input.createdAt,
  };
}
