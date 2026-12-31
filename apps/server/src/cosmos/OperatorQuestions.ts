/**
 * Tells Aplink which questions wait for the reader, so it can ask them in Telegram when the reader
 * does not answer here. This side has no clock of its own: it only sends the list.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { sortCardsCanonical } from "@t3tools/shared/cardPriority";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { isLinkApprovalCard } from "@t3tools/shared/cardSignature";
import * as CosmohubCardSync from "./CosmohubCardSync.ts";
import { type HighlightQuestion, highlightQuestions } from "./highlightQuestions.ts";
import { cutAtWord, type QuestionText, readQuestionPage } from "./questionPage.ts";
import { type QuestionSettings, readQuestionSettings } from "./questionSettings.ts";
import { type ReaderAnswers, readReaderAnswers } from "./readerAnswers.ts";

/** The list goes out after this much quiet, or after so many rests when there is none. */
const REST = Duration.seconds(1);
const MAX_RESTS = 5;
const RELISTEN = Duration.seconds(5);
/** Looks again this often: a snooze ends with time alone, and the settings may be new. */
const TICK_MS = 30_000;
/** A longer gap between two looks means that the machine slept. */
const SLEPT_MS = 90_000;
const FULL_SEND_MS = 10 * 60_000;
const ACTIVITY_SEND_MS = 60_000;
const MAX_RETRY_MS = 60_000;
const ANSWERED_WINDOW_MS = 48 * 60 * 60_000;
const QUESTION_LIMIT = 500;

interface OperatorQuestion extends QuestionTextOut {
  readonly id: string;
  readonly threadId: string;
  readonly threadTitle: string;
  readonly name: string;
  readonly urgent: boolean;
  readonly shownAt: string;
}
type QuestionTextOut = Omit<QuestionText, "answer"> & {
  /** `t3`: only T3 can take the answer, such as a permission or a secret. */
  readonly answer: QuestionText["answer"] | "t3";
};

const isoOf = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

/** Whether an event can change what waits for the reader, or show that the reader acted. */
function touchesQuestions(event: OrchestrationV2DomainEvent, hasQuestions: boolean) {
  switch (event.type) {
    case "thread.created":
      return event.payload.historyOrigin !== "v1_import";
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
    case "thread.settled":
    case "thread.unsettled":
    case "thread.snoozed":
    case "thread.unsnoozed":
    case "card.upserted":
    case "card.state-changed":
    case "run.created":
    case "runtime-request.updated":
    case "plan.updated":
      return true;
    case "run.updated":
      return event.payload.completedAt !== null;
    case "thread.metadata-updated":
      return hasQuestions;
    // Also when no question is known here yet: a read may be under way that still sees the card.
    case "thread.visit-recorded":
      return event.payload.closedCards !== undefined;
    case "turn-item.updated": {
      const item = event.payload;
      return (
        item.type === "user_message" ||
        item.type === "user_input_request" ||
        item.type === "approval_request" ||
        item.type === "secret_request" ||
        item.type === "link_request" ||
        (item.type === "dynamic_tool" &&
          item.status === "completed" &&
          htmlRenderFromToolItem(item) !== undefined)
      );
    }
    default:
      return false;
  }
}

/** A question that T3 draws itself, from what the agent asked with. */
const promptText = ({ prompt, question }: HighlightQuestion): QuestionTextOut => {
  const lines = [
    prompt?.trigger,
    ...(prompt?.details ?? []),
    ...(prompt?.facts ?? []).map(({ label, value }) => `${label}: ${value}`),
    ...(prompt?.statusLines ?? []).map(({ state, text }) => `${state} ${text}`),
    prompt?.proposal,
  ].filter((line) => line !== undefined && line.trim() !== "" && line.trim() !== question);
  const { text, cut } = cutAtWord([...new Set(lines)].join("\n"), 3000);
  return {
    question,
    options: (prompt?.options ?? []).map(({ label, why }) => ({ label, ...(why ? { why } : {}) })),
    context: text,
    contextCut: cut,
    answer: "t3",
  };
};

/** @public */
export const makeSender = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const httpClient = yield* HttpClient.HttpClient;
  const services = yield* Effect.context<
    | ServerSecretStore.ServerSecretStore
    | ServerConfig.ServerConfig
    | FileSystem.FileSystem
    | SqlClient.SqlClient
  >();

  const hub = Option.getOrUndefined(yield* Effect.serviceOption(CosmohubCardSync.CosmohubCardSync));
  const dirty = new Set<ThreadId>();
  let on = false;
  /** Threads with a question. Null until a first full read. */
  let asking: Map<string, OrchestrationV2ThreadShell> | null = null;
  const reader = new Map<string, ReaderAnswers>();
  const pageTexts = new Map<string, QuestionTextOut>();

  const refresh = Effect.fn("OperatorQuestions.refresh")(function* (
    nowMs: number,
    withAnswers = true,
  ) {
    const ids = asking === null ? null : [...dirty];
    // What changes during a full read is read again after it.
    dirty.clear();
    if (ids?.length === 0) return;
    const { threads: shells } = yield* threads
      .getShellSnapshot(
        ids === null ? { location: "active", unsettledOnly: true } : { threadIds: ids },
      )
      .pipe(
        Effect.zip(
          !withAnswers
            ? Effect.void
            : readReaderAnswers(ids, isoOf(nowMs - ANSWERED_WINDOW_MS)).pipe(
                Effect.provideContext(services),
                Effect.tap((answers) =>
                  Effect.sync(() => answers.forEach((entry, id) => reader.set(id, entry))),
                ),
              ),
        ),
        Effect.map(([snapshot]) => snapshot),
        Effect.onError(() => Effect.sync(() => ids?.forEach((id) => dirty.add(id)))),
      );
    const next = asking ?? new Map<string, OrchestrationV2ThreadShell>();
    for (const id of ids ?? []) next.delete(id);
    for (const shell of shells) {
      // A snoozed thread keeps its place: its questions come back with time alone.
      if (highlightQuestions({ ...shell, snoozedUntil: null }, nowMs).length > 0)
        next.set(shell.id, shell);
    }
    asking = next;
  });

  const pageText = Effect.fnUntraced(function* (question: HighlightQuestion) {
    const known = pageTexts.get(question.id);
    if (known !== undefined) return known;
    const path = resolveAttachmentPathById({
      attachmentsDir: config.attachmentsDir,
      attachmentId: question.id,
    });
    const html = path === null ? "" : yield* fileSystem.readFileString(path);
    const page = readQuestionPage(html, question.question);
    // Only T3 takes a yes for a linked environment, so Telegram offers no button for it.
    const text = isLinkApprovalCard(question.name) ? { ...page, answer: "t3" as const } : page;
    pageTexts.set(question.id, text);
    return text;
  });

  const readList = Effect.fn("OperatorQuestions.readList")(function* (nowMs: number) {
    const queue = [];
    const environmentId = yield* environment.getEnvironmentId;
    for (const shell of asking?.values() ?? []) {
      const cards = new Map(shell.waitingCards?.map((card) => [card.id, card]));
      for (const question of highlightQuestions(shell, nowMs)) {
        const card = cards.get(question.id);
        if (card?.status === "aside") continue;
        const text =
          question.prompt === null
            ? yield* pageText(question).pipe(
                Effect.orElseSucceed((): QuestionTextOut => ({
                  question: question.question,
                  options: [],
                  context: "",
                  contextCut: false,
                  answer: "t3",
                })),
              )
            : promptText(question);
        const item: OperatorQuestion = {
          id: question.id,
          threadId: shell.id,
          threadTitle: shell.title,
          name: question.name,
          urgent: question.urgent,
          ...text,
          question: cutAtWord(text.question, QUESTION_LIMIT).text,
          shownAt: question.shownAt,
        };
        queue.push({
          key: question.id,
          environmentId,
          threadId: shell.id,
          kind: card?.kind ?? ("decision" as const),
          tier: card?.tier,
          tierOverride: card?.tierOverride,
          createdAt: question.shownAt,
          item,
        });
      }
    }
    const questions = sortCardsCanonical(queue).map((entry) => entry.item);
    const open = new Set(questions.map(({ id }) => id));
    for (const id of pageTexts.keys()) if (!open.has(id)) pageTexts.delete(id);
    const since = isoOf(nowMs - ANSWERED_WINDOW_MS);
    const answered: Array<{ readonly id: string; readonly answeredAt: string }> = [];
    let readerActiveAt: string | null = null;
    for (const { answered: answers, activeAt } of reader.values()) {
      if (activeAt !== null && (readerActiveAt === null || activeAt > readerActiveAt))
        readerActiveAt = activeAt;
      for (const [id, answeredAt] of answers)
        if (answeredAt > since && !open.has(id)) answered.push({ id, answeredAt });
    }
    return {
      readerActiveAt,
      questions,
      answered: answered.toSorted((a, b) => a.answeredAt.localeCompare(b.answeredAt)),
    };
  });

  type List = Effect.Success<ReturnType<typeof readList>>;

  /** `refused`: the same list would be refused again. */
  const send = Effect.fn("OperatorQuestions.send")(
    function* (settings: QuestionSettings, list: List, nowMs: number) {
      const environmentId = yield* environment.getEnvironmentId;
      const response = yield* HttpClientRequest.put(`${settings.url}/operator/questions`).pipe(
        HttpClientRequest.bearerToken(settings.token),
        HttpClientRequest.bodyJson({ environmentId, sentAt: isoOf(nowMs), ...list }),
        Effect.flatMap(httpClient.execute),
        Effect.timeout("15 seconds"),
      );
      yield* Effect.annotateCurrentSpan({ status: response.status });
      if (response.status < 300) return "taken" as const;
      return response.status < 500 && response.status !== 408 && response.status !== 429
        ? ("refused" as const)
        : ("failed" as const);
    },
    // The request holds the reader's questions and a token, so neither its headers nor its error,
    // which carries it, may reach a trace or a log.
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.orElseSucceed(() => "failed" as const),
  );

  const never = { body: null as unknown, activeAt: null as string | null, at: 0 };
  let sent = never;
  let failures = 0;
  let lookedAt: number | null = null;
  let lostEvents = false;

  /** Reads what changed, sends the list if it is news, and tells how long to wait before the next. */
  const look = Effect.fn("OperatorQuestions.look")(function* () {
    const settings = yield* readQuestionSettings.pipe(Effect.provideContext(services));
    const nowMs = yield* Clock.currentTimeMillis;
    const slept = lookedAt !== null && Math.abs(nowMs - lookedAt) > SLEPT_MS;
    lookedAt = nowMs;
    on = settings !== null || hub?.enabled === true;
    if (settings === null) {
      // Project waiting cards even when no UI is connected and Telegram delivery is off.
      if (hub?.enabled) {
        if (slept || lostEvents) asking = null;
        lostEvents = false;
        yield* refresh(nowMs, false).pipe(Effect.ignore);
      } else {
        asking = null;
        dirty.clear();
      }
      reader.clear();
      sent = never;
      failures = 0;
      return TICK_MS;
    }
    if (hub?.enabled && sent === never) asking = null;
    const sinceSent = nowMs - sent.at;
    // A clock that went back gives a time before the last send.
    const fullSend = sinceSent < 0 || sinceSent >= FULL_SEND_MS;
    // Reads every thread again, so that a change nobody told of stays wrong for minutes only.
    if (fullSend || slept || lostEvents) asking = null;
    lostEvents = false;
    const retry = () => {
      failures += 1;
      return Math.min(MAX_RETRY_MS, 1000 * 2 ** failures);
    };
    const list = yield* refresh(nowMs).pipe(
      Effect.andThen(readList(nowMs)),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not read the questions that wait for the reader", {
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
    if (list === null) return retry();
    const body = [settings, list.questions, list.answered];
    const isNews =
      failures > 0 ||
      slept ||
      !Equal.equals(body, sent.body) ||
      fullSend ||
      (list.readerActiveAt !== sent.activeAt && sinceSent >= ACTIVITY_SEND_MS);
    if (!isNews) return TICK_MS;
    const outcome = yield* send(settings, list, nowMs);
    if (outcome === "refused" || (outcome === "failed" && failures === 0))
      yield* Effect.logWarning("Aplink did not take the list of open questions", { outcome });
    if (outcome === "failed") return retry();
    failures = 0;
    sent = { body, activeAt: list.readerActiveAt, at: nowMs };
    return TICK_MS;
  });

  return {
    look,
    hub,
    refreshCard: (id: ThreadId) => dirty.add(id),
    /** Events were lost, so the next look reads every thread. */
    loseEvents: () => {
      lostEvents = true;
    },
    /** After a failure the wait stands, so that changes do not hurry the next try. */
    isFailing: () => failures > 0,
    /** True when the list may have changed. */
    hear: (event: OrchestrationV2DomainEvent) => {
      if (!on || !touchesQuestions(event, hub?.enabled || (asking?.has(event.threadId) ?? true)))
        return false;
      dirty.add(event.threadId);
      return true;
    },
  };
});

/**
 * Listens again after the events stop, also with an error or a defect. `onLost` runs when the new
 * subscription has had time to start, for what happened between the two.
 */
export const keepListening = <E, R, R2>(
  listen: Effect.Effect<void, E, R>,
  onLost: Effect.Effect<unknown, never, R2>,
) =>
  listen.pipe(
    Effect.exit,
    Effect.tap((ended) =>
      Effect.logWarning("Lost the thread events that change open questions", { ended }),
    ),
    Effect.andThen(Effect.sleep(RELISTEN)),
    Effect.andThen(Effect.forkChild(Effect.sleep(REST).pipe(Effect.andThen(onLost)))),
    Effect.forever,
  );

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const sender = yield* makeSender;
  const wake = yield* Queue.sliding<void>(1);
  if (sender.hub?.enabled) {
    const changes = yield* sender.hub.subscribeChanges;
    yield* forkParked(
      Stream.runForEach(Stream.fromSubscription(changes), (id) => {
        sender.refreshCard(id);
        return Queue.offer(wake, undefined);
      }),
    );
  }
  const rest = Effect.gen(function* () {
    for (let round = 0; round < MAX_RESTS; round += 1) {
      yield* Effect.sleep(REST);
      if ((yield* Queue.clear(wake)).length === 0) return;
    }
  });
  yield* forkParked(
    Effect.gen(function* () {
      while (true) {
        const wait = Effect.sleep(yield* sender.look());
        yield* sender.isFailing()
          ? wait
          : Effect.race(wait, Queue.take(wake).pipe(Effect.andThen(rest)));
      }
    }),
  );
  yield* forkParked(
    keepListening(
      Stream.runForEach(threads.streamReactorEvents("withTurnItems"), (event) =>
        sender.hear(event) ? Queue.offer(wake, undefined) : Effect.void,
      ),
      Effect.suspend(() => {
        sender.loseEvents();
        return Queue.offer(wake, undefined);
      }),
    ),
  );
});

export const layer = Layer.effectDiscard(make);
