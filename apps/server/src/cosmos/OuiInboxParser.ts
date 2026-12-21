import type {
  CosmosDecisionOption,
  CosmosDecisionPrompt,
  CosmosHighSignalNote,
  CosmosStatusLine,
} from "@t3tools/contracts";

export interface ParsedOuiInbox {
  readonly pendingDecision?: CosmosDecisionPrompt | undefined;
  readonly pendingNote?: CosmosHighSignalNote | undefined;
}

interface OuiCfgPart {
  readonly type?: string;
  readonly cap?: string;
  readonly text?: string;
  readonly source?: string;
  readonly state?: string;
  readonly context?: string;
  readonly reply?: string;
  readonly actions?: ReadonlyArray<{ readonly state?: string; readonly text?: string }>;
  readonly questions?: ReadonlyArray<{
    readonly title?: string;
    readonly hint?: string;
    readonly opts?: ReadonlyArray<{
      readonly label?: string;
      readonly why?: string;
      readonly rec?: boolean;
    }>;
  }>;
  readonly items?: ReadonlyArray<{
    readonly state?: string;
    readonly text?: string;
    readonly indent?: number;
    readonly depth?: number;
  }>;
  readonly paths?: ReadonlyArray<string>;
  readonly files?: ReadonlyArray<string | { readonly path?: string }>;
}

interface OuiCfg {
  readonly parts?: ReadonlyArray<OuiCfgPart>;
  readonly recs?: ReadonlyArray<string>;
  readonly reply?: string;
}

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
  const marker = "const CFG = ";
  const start = html.indexOf(marker);
  if (start === -1) return null;
  const jsonStart = html.indexOf("{", start + marker.length);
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

function parseStaticDomQuestions(html: string): {
  readonly question: string;
  readonly options: ReadonlyArray<CosmosDecisionOption>;
} | null {
  const blockMatch =
    /<div\s+class="oui-q"[^>]*>([\s\S]*?)<\/div>\s*(?:<div\s+class="oui-q"|<div\s+class="oui-qsend-row")/.exec(
      html,
    );
  if (!blockMatch) return null;
  const block = blockMatch[1] ?? "";
  const titleMatch = /<h5[^>]*>([\s\S]*?)<\/h5>/.exec(block);
  const question = stripTags(titleMatch?.[1] ?? "");
  if (question.length === 0) return null;
  const options: CosmosDecisionOption[] = [];
  const labelRegex = /<label[^>]*>([\s\S]*?)<\/label>/g;
  let m: RegExpExecArray | null;
  while ((m = labelRegex.exec(block)) !== null) {
    const inner = m[1] ?? "";
    const optLabel = stripTags(/<span\s+class="l"[^>]*>([\s\S]*?)<\/span>/.exec(inner)?.[1] ?? "");
    const why = stripTags(/<small[^>]*>([\s\S]*?)<\/small>/.exec(inner)?.[1] ?? "");
    const recommended = inner.includes('class="rec"');
    if (optLabel.length === 0) continue;
    options.push({
      id: `opt-${options.length + 1}`,
      label: optLabel,
      ...(why.length > 0 ? { why } : {}),
      ...(recommended ? { recommended: true } : {}),
    });
  }
  return options.length > 0 ? { question, options } : null;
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
  const cfg = extractConstCfg(input.html);
  if (cfg === null || !Array.isArray(cfg.parts) || cfg.parts.length === 0) return null;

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

  // 1. `@turn` with questions -> Decision
  if (turnPart !== null && turnPart.questions !== undefined && turnPart.questions.length > 0) {
    const firstQ = turnPart.questions[0]!;
    const options: CosmosDecisionOption[] = (firstQ.opts ?? [])
      .filter((opt) => typeof opt.label === "string" && opt.label.trim().length > 0)
      .map((opt, idx) => ({
        id: `q-${idx + 1}`,
        label: opt.label!.trim(),
        ...(typeof opt.why === "string" && opt.why.trim().length > 0
          ? { why: opt.why.trim() }
          : {}),
        ...(opt.rec ? { recommended: true } : {}),
      }));
    const turnStatus = (turnPart.actions ?? [])
      .filter((a) => typeof a.text === "string" && a.text.trim().length > 0)
      .map((a) => ({ state: normalizeStatusState(a.state), text: a.text!.trim() }));
    const combinedStatus = turnStatus.length > 0 ? turnStatus : statusLines;
    if (options.length > 0 && typeof firstQ.title === "string" && firstQ.title.trim().length > 0) {
      return {
        pendingDecision: {
          id: input.attachmentId,
          ...(turnPart.source ? { channel: turnPart.source } : {}),
          ...(turnPart.cap ? { author: turnPart.cap } : {}),
          trigger:
            (turnPart.context ?? "").trim() ||
            callout?.description ||
            headerTitle ||
            input.fallbackTitle,
          ...(turnPart.reply ? { proposal: turnPart.reply.trim() } : {}),
          ...(combinedStatus.length > 0 ? { statusLines: combinedStatus } : {}),
          ...(files.length > 0 ? { files } : {}),
          question: firstQ.title.trim(),
          options,
          createdAt: input.createdAt,
        },
      };
    }
  }

  // 2. `@questions` (live CFG or static snapshot DOM) -> Decision
  if (questionsPart !== null) {
    let questionText = "";
    let options: CosmosDecisionOption[] = [];
    if (questionsPart.questions !== undefined && questionsPart.questions.length > 0) {
      const firstQ = questionsPart.questions[0]!;
      questionText = (firstQ.title ?? "").trim();
      options = (firstQ.opts ?? [])
        .filter((opt) => typeof opt.label === "string" && opt.label.trim().length > 0)
        .map((opt, idx) => ({
          id: `q-${idx + 1}`,
          label: opt.label!.trim(),
          ...(typeof opt.why === "string" && opt.why.trim().length > 0
            ? { why: opt.why.trim() }
            : {}),
          ...(opt.rec ? { recommended: true } : {}),
        }));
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
  const turnState = turnPart?.state?.toLowerCase();
  const hasBlockedStatus = statusLines.some((line) => line.state === "!");
  const isAlert =
    callout?.variant === "warning" ||
    callout?.variant === "error" ||
    turnState === "alert" ||
    turnState === "warn" ||
    turnState === "error" ||
    hasBlockedStatus;

  const title = callout?.title || headerTitle || turnPart?.cap || input.fallbackTitle.trim();
  const body = callout?.description || turnPart?.context?.trim() || turnPart?.reply?.trim() || "";

  if (title.length === 0) return null;
  if (
    callout === null &&
    turnPart === null &&
    statusLines.length === 0 &&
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
      ...(statusLines.length > 0 ? { statusLines } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(nextActions.length > 0 ? { nextActions } : {}),
      createdAt: input.createdAt,
    },
  };
}
