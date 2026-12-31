// oxlint-disable effecttsgo/node-builtin-import -- read-only SQLite access via bun:sqlite and node:fs
import { Database } from "bun:sqlite";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { T3DbError } from "./errors.ts";
import { age, CALL_PREFIX, clock, cut, matches, noLinks, nowIso } from "./orders.ts";

const P = "orchestration_v2_projection_";
export const ENDED_STATUSES = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

const NO_CARD_RE = /^(?:page|t3-question|t3-suggestion)$/i;
const ANSWERED_PAGE_RE = /^\s*— зі сторінки (\S(?:.*\S)?)\s*$/gm;
const ATTACHMENT_ID_RE = /^[\w:-]+$/;

interface JsonRecord {
  readonly [key: string]: unknown;
}

function asRecord(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function parseJsonRecord(raw: string | null | undefined): JsonRecord {
  if (!raw) return {};
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return {};
  }
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  laquo: "«",
  raquo: "»",
  mdash: "—",
  ndash: "–",
  hellip: "…",
};

function safeCodePoint(code: number, fallback: string): string {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : fallback;
}

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      return safeCodePoint(Number.parseInt(entity.slice(2), 16), full);
    }
    if (entity.startsWith("#")) {
      return safeCodePoint(Number.parseInt(entity.slice(1), 10), full);
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

export function extractCardTextFromHtml(rawHtml: string, size = 700): string {
  const withoutScripts = rawHtml.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  const stripped = decodeHtmlEntities(withoutScripts.replace(/<[^>]+>/g, "\n"));
  const rows = stripped
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  const head = rows.join(" ").split("Деталі й аналіз")[0] ?? "";
  return cut(head, size);
}

function readAttachmentHtml(t3Home: string, attachmentId: string): string {
  if (!ATTACHMENT_ID_RE.test(attachmentId)) return "";
  const filePath = NodePath.join(t3Home, "attachments", `${attachmentId}.html`);
  if (!NodeFS.existsSync(filePath)) return "";
  try {
    return NodeFS.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function parseToolOutput(rawOutput: unknown): JsonRecord {
  if (typeof rawOutput === "string") {
    const parsed = parseJsonRecord(rawOutput);
    const sc = asRecord(parsed.structuredContent);
    return Object.keys(sc).length > 0 ? sc : parsed;
  }
  const obj = asRecord(rawOutput);
  const sc = asRecord(obj.structuredContent);
  return Object.keys(sc).length > 0 ? sc : obj;
}

export function threadPlace(payload: JsonRecord, currentIso: string = nowIso()): string {
  if (payload.settledOverride === "settled") return "settled";
  const settledAt = str(payload.settledAt);
  const unsettledAt = str(payload.unsettledAt);
  if (
    settledAt &&
    payload.settledOverride !== "active" &&
    (!unsettledAt || settledAt >= unsettledAt)
  ) {
    return "settled";
  }
  const snoozedUntil = str(payload.snoozedUntil);
  return snoozedUntil > currentIso ? "snoozed" : "active";
}

function signedPageNames(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(ANSWERED_PAGE_RE)) {
    const name = match[1];
    if (name && !NO_CARD_RE.test(name)) names.push(name);
  }
  return names;
}

function isLinkApproval(name: string): boolean {
  return name.toLowerCase().startsWith("link-approval--");
}

function isProtectedClose(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("gate--") || lower.startsWith("link-approval--");
}

function isReaderAnswer(payload: JsonRecord): boolean {
  if (payload.scheduledTaskId || str(payload.id).startsWith("async-answer:")) return false;
  const ctx = asRecord(payload.context);
  if (ctx.guest !== undefined && ctx.guest !== null) return false;
  if (payload.senderThreadId !== undefined && payload.senderThreadId !== null) return false;
  if (payload.linkedSender !== undefined && payload.linkedSender !== null) return false;
  const by = payload.createdBy;
  const src = payload.creationSource;
  if (by === "user") {
    return src === undefined || src === null || src === "web" || src === "mobile";
  }
  if ((by !== undefined && by !== null) || (src !== undefined && src !== null)) {
    return src === "mcp";
  }
  return true;
}

function isUnlistedLineage(payload: JsonRecord): boolean {
  const lineage = asRecord(payload.lineage);
  return (
    lineage.relationshipToParent === "subagent" ||
    lineage.sideChat === true ||
    lineage.workflowStep === true
  );
}

function hasMoved(payload: JsonRecord): boolean {
  return asRecord(payload.handoff).state === "departed";
}

interface RenderedPage {
  readonly title: string;
  readonly attachmentId: string;
  readonly cardName: string;
  readonly asks: boolean;
}

interface ShownPage {
  readonly page: RenderedPage;
  readonly at: string;
  readonly html: string;
}

export function computeOpenQuestions(
  shown: readonly ShownPage[],
  answers: ReadonlyArray<readonly [string, string]>,
  closedIds: readonly string[] = [],
): ReadonlyMap<string, readonly [string, string]> {
  const closed = new Set(closedIds);
  const gone = new Set<string>();
  const found: Array<readonly [string, readonly [string, string]]> = [];
  const lastAns = new Map<string, string>();

  for (const [text, at] of answers) {
    for (const name of signedPageNames(text)) {
      if (at > (lastAns.get(name) ?? "")) {
        lastAns.set(name, at);
      }
    }
  }

  const ordered = shown
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const cmp = (a.item.at || "").localeCompare(b.item.at || "");
      return cmp !== 0 ? cmp : a.idx - b.idx;
    })
    .map((pair) => pair.item);

  for (let i = ordered.length - 1; i >= 0; i--) {
    const entry = ordered[i];
    if (!entry) continue;
    const { page, at, html } = entry;
    const own = page.cardName || page.attachmentId;
    if (!own || gone.has(own)) continue;
    gone.add(own);

    const closesMatch = /"closes":\s*(\[[^\]]*\])/.exec(html);
    if (closesMatch?.[1]) {
      try {
        const items: unknown = JSON.parse(closesMatch[1]);
        if (Array.isArray(items)) {
          for (const item of items) {
            if (typeof item === "string" && item && !isProtectedClose(item)) {
              gone.add(item);
            }
          }
        }
      } catch {
        // Ignore malformed closes metadata.
      }
    }

    if (closed.has(page.attachmentId) || !page.asks) continue;
    if (!isLinkApproval(own) && (lastAns.get(own) ?? "") > at) continue;
    found.push([own, [page.title, at]]);
  }

  found.reverse();
  return new Map(found);
}

export interface LocalThreadMatch {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly runStatus: string | null;
}

export interface ActionRunReading {
  readonly runId: string;
  readonly status: string;
  readonly reply: string | null;
}

export interface NewsItem {
  readonly id: string;
  readonly text: string;
}

export interface T3DbShape {
  readonly macCards: () => Effect.Effect<string, T3DbError>;
  readonly lastMessages: (
    threadId: string,
    count: number,
    size: number,
    optimusThreadId: string,
  ) => Effect.Effect<string, T3DbError>;
  readonly recent: (
    query: string,
    most: number,
    size: number,
    excludedThreads: readonly string[],
  ) => Effect.Effect<string, T3DbError>;
  readonly findLocalThreads: (query: string) => Effect.Effect<
    {
      readonly bestScore: number;
      readonly matches: readonly LocalThreadMatch[];
    },
    T3DbError
  >;
  readonly readActionRun: (
    messageId: string,
    fallbackRunId: string | null | undefined,
  ) => Effect.Effect<ActionRunReading | null, T3DbError>;
  readonly pollNews: (
    optimusThreadId: string,
    sinceIso: string,
    seen: ReadonlySet<string>,
    ours: ReadonlySet<string>,
  ) => Effect.Effect<readonly NewsItem[], T3DbError>;
}

export class T3Db extends Context.Service<T3Db, T3DbShape>()("@t3tools/optimus-desk-voice/t3Db") {}

export interface T3DbLiveOptions {
  readonly t3Home: string;
}

export function makeT3DbLive(options: T3DbLiveOptions): Layer.Layer<T3Db> {
  const dbPath = NodePath.join(options.t3Home, "statev2.sqlite");

  const withDb = <A>(operation: string, fn: (db: Database) => A): Effect.Effect<A, T3DbError> =>
    Effect.try({
      try: () => {
        const db = new Database(dbPath, { readonly: true });
        try {
          db.run("PRAGMA busy_timeout = 3000");
          return fn(db);
        } finally {
          db.close();
        }
      },
      catch: (cause) =>
        new T3DbError({
          operation,
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });

  const queryHtmlRenderPages = (
    db: Database,
    whereClause: string,
    args: readonly string[],
  ): ShownPage[] => {
    const rows = db
      .query<{ p: string; completed_at?: string | null }, string[]>(
        `SELECT payload_json p FROM ${P}turn_items WHERE ${whereClause} AND type = 'dynamic_tool' AND status = 'completed' AND payload_json LIKE '%html_render%' ORDER BY ordinal`,
      )
      .all(...args);
    const out: ShownPage[] = [];
    for (const row of rows) {
      const d = parseJsonRecord(row.p);
      if (!str(d.toolName).endsWith("html_render")) continue;
      const htmlRender = asRecord(parseToolOutput(d.output).htmlRender);
      if (Object.keys(htmlRender).length === 0) continue;
      const card = asRecord(htmlRender.card);
      const attachmentId = str(htmlRender.attachmentId);
      const html = attachmentId ? readAttachmentHtml(options.t3Home, attachmentId) : "";
      out.push({
        page: {
          title: str(htmlRender.title),
          attachmentId,
          cardName: str(card.name),
          asks: Boolean(card.asks),
        },
        at: str(d.completedAt),
        html,
      });
    }
    return out;
  };

  const runReplySync = (db: Database, runId: string): string => {
    const rows = db
      .query<{ payload_json: string }, [string]>(
        `SELECT payload_json FROM ${P}messages WHERE run_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 4`,
      )
      .all(runId);
    let said = "";
    for (const row of rows) {
      const text = str(parseJsonRecord(row.payload_json).text).trim();
      if (text && text !== "↑") {
        said = text;
        break;
      }
    }
    if (hasTable(db, "cards")) {
      const cards = db
        .query<{ title: string; summary: string | null; attachment_id: string | null }, [string]>(
          `SELECT title, summary, attachment_id FROM ${P}cards WHERE run_id = ? AND recipient = 'user' ORDER BY created_at`,
        )
        .all(runId);
      return cut(
        [
          said,
          ...cards.map((card) => {
            const body =
              card.summary ??
              (card.attachment_id
                ? extractCardTextFromHtml(readAttachmentHtml(options.t3Home, card.attachment_id))
                : "");
            return `Картка «${card.title}»: ${body}`;
          }),
        ]
          .filter(Boolean)
          .join("\n"),
        1800,
      );
    }
    const pages = queryHtmlRenderPages(db, "run_id = ?", [runId]);
    const shown = pages.map(({ page, html }) => {
      const body = html ? extractCardTextFromHtml(html, 700) : "";
      return `Картка «${page.title}»: ${body}`;
    });
    const parts = [said, ...shown].filter(Boolean);
    return cut(parts.join("\n"), 1800);
  };

  const lastMessagesSync = (
    db: Database,
    threadId: string,
    count: number,
    size: number,
    optimusThreadId: string,
  ): string => {
    const rows = db
      .query<{ role: string; run_id: string | null; at: string; p: string }, [string, number]>(
        `SELECT role, run_id, created_at at, payload_json p FROM ${P}messages WHERE thread_id = ? AND streaming = 0 ORDER BY created_at DESC LIMIT ?`,
      )
      .all(threadId, count);
    const out: string[] = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (!r) continue;
      const p = parseJsonRecord(r.p);
      let text = str(p.text).trim();
      if (r.role === "assistant" && (text === "" || text === "↑")) {
        text = (r.run_id ? runReplySync(db, r.run_id) : "") || "(без тексту)";
      }
      const who =
        threadId === optimusThreadId && r.role === "assistant"
          ? "Optimus"
          : r.role === "assistant"
            ? "Агент треду"
            : p.createdBy === "user"
              ? "Тао"
              : "Інший агент";
      out.push(`[${clock(r.at)}] ${who}: ${cut(text, size)}`);
    }
    return noLinks(out.join("\n"));
  };

  const lastWordsSync = (db: Database, threadId: string, size = 170): string => {
    const rows = db
      .query<{ run_id: string }, [string]>(
        `SELECT run_id FROM ${P}runs WHERE thread_id = ? AND status = 'completed' ORDER BY ordinal DESC LIMIT 3`,
      )
      .all(threadId);
    for (const row of rows) {
      const collapsed = runReplySync(db, row.run_id).split(/\s+/).filter(Boolean).join(" ");
      if (collapsed) {
        const cleaned = noLinks(collapsed).replace(/(Картка «(.+?)»:) \2/g, "$1");
        return cut(cleaned, size);
      }
    }
    return "без тексту";
  };

  const hasTable = (db: Database, table: string): boolean => {
    const row = db
      .query<{ name: string }, [string]>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(`${P}${table}`);
    return row !== null;
  };

  const queryReaderAnswers = (db: Database, threadId: string): Array<readonly [string, string]> => {
    const rows = db
      .query<{ payload_json: string; created_at: string }, [string]>(
        `SELECT payload_json, created_at FROM ${P}messages WHERE thread_id = ? AND role = 'user' ORDER BY created_at DESC`,
      )
      .all(threadId);
    const out: Array<readonly [string, string]> = [];
    for (const row of rows) {
      const d = parseJsonRecord(row.payload_json);
      if (isReaderAnswer(d)) {
        out.push([str(d.text), row.created_at]);
      }
    }
    return out;
  };

  const queryClosings = (db: Database, threadId: string): Array<readonly [string, string]> => {
    const rows = db
      .query<{ payload_json: string }, [string]>(
        `SELECT payload_json FROM ${P}turn_items WHERE thread_id = ? AND type = 'dynamic_tool' AND status = 'completed' AND payload_json LIKE '%close_cards%'`,
      )
      .all(threadId);
    const out: Array<readonly [string, string]> = [];
    for (const row of rows) {
      const d = parseJsonRecord(row.payload_json);
      if (!str(d.toolName).endsWith("t3_thread_organize")) continue;
      const cards = asRecord(d.input).cards;
      const completedAt = str(d.completedAt);
      if (Array.isArray(cards)) {
        for (const name of cards) {
          if (typeof name === "string" && name) {
            out.push([`— зі сторінки ${name}`, completedAt]);
          }
        }
      }
    }
    return out;
  };

  const speaksToParent = (db: Database, threadId: string, payload: JsonRecord): boolean => {
    if (
      !isUnlistedLineage(payload) &&
      (payload.delegatedFrom === undefined || payload.delegatedFrom === null)
    ) {
      return false;
    }
    const rows = db
      .query<{ payload_json: string }, [string]>(
        `SELECT payload_json FROM ${P}messages WHERE thread_id = ? AND role = 'user'`,
      )
      .all(threadId);
    for (const row of rows) {
      const d = parseJsonRecord(row.payload_json);
      if (!d.scheduledTaskId && d.createdBy === "user") return false;
      if (isReaderAnswer(d) && signedPageNames(str(d.text)).length > 0) return false;
    }
    return true;
  };

  return Layer.succeed(T3Db, {
    macCards: Effect.fn("T3Db.macCards")(function* () {
      const now = yield* Clock.currentTimeMillis;
      return yield* withDb("macCards", (db) => {
        const nowStr = nowIso(now);
        const monthAgo = nowIso(now - 30 * 86_400_000);
        const hasCards = hasTable(db, "cards");
        const asksSql = hasTable(db, "runtime_requests")
          ? `EXISTS (SELECT 1 FROM ${P}runtime_requests q WHERE q.thread_id = t.thread_id AND q.status = 'pending')`
          : "0";
        const rows = db
          .query<
            { id: string; title: string; updated_at: string; p: string; asks: number },
            [string]
          >(
            `SELECT t.thread_id id, t.title, t.updated_at, t.payload_json p, ${asksSql} AS asks
             FROM ${P}threads t
             WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
               AND COALESCE(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') <> 'subagent'
               AND t.updated_at > ?
             ORDER BY t.updated_at DESC`,
          )
          .all(monthAgo);

        const out: string[] = [];
        for (const r of rows) {
          const p = parseJsonRecord(r.p);
          if (threadPlace(p, nowStr) !== "active") continue;
          if (hasMoved(p) || speaksToParent(db, r.id, p)) continue;

          if (hasCards) {
            const cards = db
              .query<{ title: string; created_at: string }, [string]>(
                `SELECT title, created_at FROM ${P}cards
               WHERE thread_id = ? AND status = 'open' AND recipient = 'user'
                 AND kind IN ('urgent', 'blocker', 'decision') ORDER BY created_at`,
              )
              .all(r.id);
            for (const card of cards)
              out.push(`- «${card.title}», тред «${r.title}», чекає ${age(card.created_at, now)}`);
          } else {
            const shown = queryHtmlRenderPages(db, "thread_id = ?", [r.id]);
            const answers = queryReaderAnswers(db, r.id);
            if (
              !("closedCards" in p) &&
              (p.lastVisitedAt === undefined || p.lastVisitedAt === null)
            ) {
              answers.push(...queryClosings(db, r.id));
            }
            const closedIds = Array.isArray(p.closedCards)
              ? p.closedCards.filter((id): id is string => typeof id === "string")
              : [];
            const open = computeOpenQuestions(shown, answers, closedIds);
            for (const [, [title, at]] of open) {
              out.push(`- «${title}», тред «${r.title}», чекає ${age(at, now)}`);
            }
          }
          if (r.asks) {
            out.push(`- питання агента або дозвіл у треді «${r.title}»`);
          }
        }
        return out.length > 0 ? `Усього ${out.length}.\n${out.join("\n")}` : "Жодної.";
      });
    }),

    lastMessages: Effect.fn("T3Db.lastMessages")(function* (
      threadId: string,
      count: number,
      size: number,
      optimusThreadId: string,
    ) {
      return yield* withDb("lastMessages", (db) =>
        lastMessagesSync(db, threadId, count, size, optimusThreadId),
      );
    }),

    recent: Effect.fn("T3Db.recent")(function* (
      query: string,
      most: number,
      size: number,
      excludedThreads: readonly string[],
    ) {
      const now = yield* Clock.currentTimeMillis;
      return yield* withDb("recent", (db) => {
        const since = nowIso(now - 24 * 3600_000);
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        const placeholders = excludedThreads.map(() => "?").join(", ");
        const excludeClause =
          excludedThreads.length > 0 ? `AND t.thread_id NOT IN (${placeholders})` : "";
        const rows = db
          .query<
            {
              id: string;
              title: string;
              archived_at: string | null;
              updated_at: string;
              p: string;
              project: string | null;
              run: string | null;
              status: string | null;
              ended: string | null;
            },
            string[]
          >(
            `SELECT t.thread_id id, t.title, t.archived_at, t.updated_at, t.payload_json p, pr.title project, r.run_id run, r.status, r.completed_at ended
             FROM ${P}threads t
             LEFT JOIN projection_projects pr ON pr.project_id = t.project_id
             LEFT JOIN ${P}runs r ON r.run_id = (
               SELECT run_id FROM ${P}runs x WHERE x.thread_id = t.thread_id
               ORDER BY x.status IN ('running', 'waiting', 'starting', 'preparing', 'queued') DESC, x.ordinal DESC LIMIT 1
             )
             WHERE t.deleted_at IS NULL AND t.updated_at > ? ${excludeClause}
               AND COALESCE(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') <> 'subagent'`,
          )
          .all(since, ...excludedThreads);

        const found: Array<{
          readonly at: string;
          readonly state: string;
          readonly last: string;
          readonly title: string;
          readonly project: string | null;
        }> = [];

        for (const r of rows) {
          const p = parseJsonRecord(r.p);
          const settled =
            p.settledOverride === "settled" ||
            (Boolean(p.settledAt) && p.settledOverride !== "active");
          const closed = r.archived_at || (settled ? str(p.settledAt) || r.updated_at : "");
          const ended = r.ended ?? "";
          const at = closed >= ended ? closed : ended;
          const haystack = `${r.title} ${r.project ?? ""}`.toLowerCase();
          if (
            (r.run && !ENDED_STATUSES.has(r.status ?? "")) ||
            at <= since ||
            !words.every((w) => haystack.includes(w))
          ) {
            continue;
          }
          const last = lastWordsSync(db, r.id);
          if (!closed && last.startsWith("⏳")) continue;
          const state = closed
            ? "закрито"
            : r.status === "completed"
              ? "хід закінчено, тред відкритий"
              : `хід зупинився (${r.status ?? "unknown"}), тред відкритий`;
          found.push({ at, state, last, title: r.title, project: r.project });
        }

        found.sort((a, b) => b.at.localeCompare(a.at));
        const out: string[] = [];
        let totalLen = 0;
        for (const item of found.slice(0, most)) {
          const line = `- ${clock(item.at)}, ${item.state}: «${cut(item.title, 90)}», проєкт ${item.project || "без назви"}. Останнє: ${item.last}`;
          if (totalLen + line.length > size) break;
          out.push(line);
          totalLen += line.length;
        }

        if (out.length === 0) return "Жодного.";
        const more =
          found.length > out.length
            ? `\nЩе ${found.length - out.length} старіших тут немає: read_state recent зі словом із назви чи проєкту.`
            : "";
        return `Усього ${found.length}.\n${out.join("\n")}${more}`;
      });
    }),

    findLocalThreads: Effect.fn("T3Db.findLocalThreads")(function* (query: string) {
      return yield* withDb("findLocalThreads", (db) => {
        const rows = db
          .query<{ id: string; title: string; at: string; run: string | null }, []>(
            `SELECT t.thread_id id, t.title, t.updated_at at,
                    (SELECT status FROM ${P}runs r WHERE r.thread_id = t.thread_id ORDER BY ordinal DESC LIMIT 1) run
             FROM ${P}threads t
             WHERE t.deleted_at IS NULL
               AND COALESCE(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') <> 'subagent'
             ORDER BY t.updated_at DESC`,
          )
          .all();

        let bestScore = 0;
        for (const r of rows) {
          const score = matches(query, r.title);
          if (score > bestScore) bestScore = score;
        }

        const exactId = rows.filter((r) => r.id === query);
        const picked =
          exactId.length > 0
            ? exactId
            : bestScore > 0
              ? rows.filter((r) => matches(query, r.title) === bestScore)
              : [];

        return {
          bestScore,
          matches: picked.map((r) => ({
            id: r.id,
            title: r.title,
            updatedAt: r.at,
            runStatus: r.run,
          })),
        };
      });
    }),

    readActionRun: Effect.fn("T3Db.readActionRun")(function* (
      messageId: string,
      fallbackRunId: string | null | undefined,
    ) {
      return yield* withDb("readActionRun", (db) => {
        const msgRow = db
          .query<{ run_id: string | null }, [string]>(
            `SELECT run_id FROM ${P}messages WHERE message_id = ?`,
          )
          .get(messageId);
        const runId = msgRow?.run_id || fallbackRunId || null;
        if (!runId) return null;
        const runRow = db
          .query<{ status: string }, [string]>(`SELECT status FROM ${P}runs WHERE run_id = ?`)
          .get(runId);
        if (!runRow) return null;
        const reply = runRow.status === "completed" ? runReplySync(db, runId) : null;
        return { runId, status: runRow.status, reply };
      });
    }),

    pollNews: Effect.fn("T3Db.pollNews")(function* (
      optimusThreadId: string,
      sinceIso: string,
      seen: ReadonlySet<string>,
      ours: ReadonlySet<string>,
    ) {
      return yield* withDb("pollNews", (db) => {
        const items: NewsItem[] = [];
        const completedRuns = db
          .query<{ run_id: string; asked: string | null }, [string, string]>(
            `SELECT run_id,
                    (SELECT json_extract(m.payload_json, '$.text')
                     FROM ${P}messages m
                     WHERE m.message_id = json_extract(r.payload_json, '$.userMessageId')) asked
             FROM ${P}runs r
             WHERE thread_id = ? AND status = 'completed' AND completed_at > ?`,
          )
          .all(optimusThreadId, sinceIso);

        for (const r of completedRuns) {
          if (seen.has(r.run_id) || ours.has(r.run_id)) continue;
          if ((r.asked ?? "").startsWith(CALL_PREFIX)) continue;
          const text = runReplySync(db, r.run_id);
          if (!text || text === "Для тебе нічого нового.") continue;
          items.push({ id: r.run_id, text: `Optimus у T3 закінчив хід: ${cut(text, 700)}` });
        }

        const userMessages = db
          .query<{ message_id: string; p: string }, [string, string]>(
            `SELECT message_id, payload_json p
             FROM ${P}messages
             WHERE thread_id = ? AND role = 'user' AND created_at > ?`,
          )
          .all(optimusThreadId, sinceIso);

        for (const r of userMessages) {
          if (seen.has(r.message_id)) continue;
          const p = parseJsonRecord(r.p);
          const text = str(p.text);
          if (text.startsWith(CALL_PREFIX)) continue;
          const prefix = p.createdBy === "user" ? "Тао написав у T3" : "Звіт від агента";
          items.push({ id: r.message_id, text: `${prefix}: ${cut(text, 500)}` });
        }

        return items;
      });
    }),
  });
}
