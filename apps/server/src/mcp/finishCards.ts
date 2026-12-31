import { type ThreadId, type RunId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  isLinkApprovalCard,
  isReservedCardName,
  isNoCardName,
} from "@t3tools/shared/cardSignature";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { stringify } from "smol-toml";
import { renderQuestionCard } from "../cosmos/questionCard.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as ProcessRunner from "../processRunner.ts";
import type { FinishCard, FinishInput } from "./toolkits/finish/tools.ts";
import { launchCommandId } from "./threadAccess.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const reserved = (name: string) =>
  isReservedCardName(name) || isLinkApprovalCard(name) || isNoCardName(name);
const fallback = (card: FinishCard, name: string) =>
  renderQuestionCard({
    name,
    title: card.title,
    question: card.kind === "ask" ? (card.ask ?? card.title) : (card.verdict ?? card.title),
    context: [
      card.kind === "ask" && card.verdict,
      card.body,
      ...(card.tables ?? []),
      ...(card.status ?? []),
    ]
      .filter(Boolean)
      .join("\n\n"),
    quotes: card.details?.map(({ heading, body }) => ({ title: heading, text: body })),
    options: card.options ?? [],
    urgent: card.urgent === true,
    blocker: card.blocker,
    ticketId: card.ticket,
    closes: card.closes,
    noteTone:
      card.kind === "ask"
        ? undefined
        : card.kind === "result"
          ? "ok"
          : card.kind === "err"
            ? "error"
            : card.kind,
  }).html;

const compile = Effect.fn("FinishTurn.compile")(
  function* (card: FinishCard, name: string, localFiles: boolean, threadId: ThreadId) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runner = yield* ProcessRunner.ProcessRunner;
    const env = yield* HostProcess.Environment;
    const stdin = yield* Effect.try({
      try: () =>
        stringify({
          title: card.title,
          tone: card.kind === "result" ? "ok" : card.kind === "ask" ? "info" : card.kind,
          verdict: card.verdict ?? card.title,
          body: card.body,
          ask: card.kind === "ask" ? (card.ask ?? card.title) : undefined,
          urgent: card.urgent,
          blocker: card.blocker,
          ticket: card.ticket,
          closes: card.closes,
          open: card.open,
          details: card.details?.map(({ heading, body }) => [heading, body]),
          tables: card.tables,
          status: card.status,
          next: card.options?.map(
            (option) => (option.recommended ? "*" : "") + option.label + "|" + (option.why ?? ""),
          ),
        }),
      catch: () => invalid("Invalid card text."),
    });
    const dir = yield* fs.makeTempDirectory({ prefix: "t3-finish-" });
    const out = path.join(dir, name + ".html");
    return yield* Effect.gen(function* () {
      for (const command of new Set([
        env.OUI_BIN,
        "oui",
        "/run/current-system/sw/bin/oui",
        "/usr/local/bin/oui",
      ])) {
        if (!command) continue;
        const result = yield* runner
          .run({
            command,
            args: ["quick", out, "--stdin", ...(localFiles ? [] : ["--no-local-files"])],
            env: { T3CODE_THREAD_ID: threadId },
            stdin,
            timeout: "10 seconds",
            maxOutputBytes: 8192,
          })
          .pipe(Effect.result);
        if (result._tag === "Failure" && result.failure._tag === "ProcessSpawnError") continue;
        if (result._tag === "Success" && result.success.code === 0)
          return yield* fs.readFileString(out);
        break;
      }
      return fallback(card, name);
    }).pipe(
      Effect.ensuring(
        fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore({ log: true })),
      ),
    );
  },
  Effect.orElseSucceed(() => undefined),
);

export const publishCards = Effect.fn("FinishTurn.publishCards")(function* (
  input: Extract<FinishInput, { to: "user" }>,
  threadId: ThreadId,
  runId: RunId,
  localFiles: boolean,
  refuseReport: boolean,
  /** What earlier finishes of the run answered: a later card must not take an earlier one's name. */
  answered: number,
) {
  if (input.settle) return yield* invalid("A user card cannot settle its thread.");
  if ([input.card, input.cards, input.htmlPath].filter((value) => value !== undefined).length !== 1)
    return yield* invalid("Pass exactly one of card, cards, or htmlPath.");
  if (input.htmlPath && !localFiles)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "htmlPath requires full access. Pass a structured card.",
    });
  const renderer = yield* HtmlRender.HtmlRender;
  const prefix = (yield* launchCommandId(threadId, runId)).slice(-20);
  const cards = input.cards ?? (input.card ? [input.card] : []);
  const names = new Set<string>();
  const named = cards.map((card, index) => ({
    card,
    name: card.name ?? `finish-${prefix}-${answered ? `${answered}-` : ""}${index + 1}`,
  }));
  for (const { card, name } of named) {
    if (reserved(name) || card.closes?.some(reserved) || names.has(name))
      return yield* invalid("Card names must be distinct and cannot be reserved.");
    names.add(name);
    if (card.kind !== "ask" && (card.options || card.ask))
      return yield* invalid("Use ask and options only with kind ask.");
  }
  const sources: Array<{ source: HtmlRender.HtmlRenderSource; title: string }> = [];
  if (input.htmlPath) sources.push({ source: { path: input.htmlPath }, title: "HTML" });
  for (const { card, name } of named) {
    const html = (yield* compile(card, name, localFiles, threadId)) ?? fallback(card, name);
    sources.push({ source: { html }, title: card.title });
  }
  const pages = [];
  for (const { source, title } of sources) {
    const shown = yield* renderer
      .readCard(source, title)
      .pipe(Effect.mapError((error) => invalid(error.message)));
    if (refuseReport && (shown?.kind ?? "result") === "result")
      return yield* invalid(
        "Subagents still work. End with waiting_children or show a question or warning.",
      );
    const page = yield* renderer
      .publish({
        ...source,
        title: "path" in source ? (shown?.title ?? title) : title,
        threadId,
        localImages: localFiles,
        height: 2000,
        recordedByCommand: true,
      })
      .pipe(Effect.mapError((error) => invalid(error.message)));
    if (page.card && reserved(page.card.name)) return yield* invalid("Reserved card name.");
    pages.push(page);
  }
  return pages;
});
