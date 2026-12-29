/**
 * Asks the reader before a linked environment starts work or changes rights here. The other machine
 * may be under another's control, so the card shows the call as it would run, and the yes counts for
 * that call only, once. What the caller says of itself is shown as its own words.
 */
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { LINK_APPROVAL_CARD } from "@t3tools/shared/cardSignature";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import {
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  resolveAttachmentPathById,
} from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { LinkApproval } from "../mcp/LinkApproval.ts";
import { clientModeCeiling, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { newCommandId } from "../mcp/threadAccess.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadImport from "../orchestration-v2/ThreadImportService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import {
  approvalKeyLine,
  type LinkedCall,
  NO,
  readApprovalAnswer,
  renderLinkedCall,
  YES,
} from "./linkedCallCard.ts";
import { readApprovalThread } from "./linkApprovalSettings.ts";
import * as QuestionCards from "./QuestionCards.ts";

const REQUESTS_SECRET = "link-approval-requests";
/** An answer this quick reaches the call itself. MCP clients give up on calls that take longer. */
export const CallWait = Context.Reference("t3/cosmos/LinkApprovals/CallWait", {
  // The server of a moved thread waits itself, and names the move anew each time.
  defaultValue: () => ({ call: Duration.seconds(40), move: Duration.minutes(4) }),
});
const ANSWER_WAIT_MS = Duration.toMillis(Duration.hours(12));
/** The caller repeats its call to use a yes. */
const YES_LASTS_MS = Duration.toMillis(Duration.hours(2));
const SWEEP = Duration.minutes(5);
/** A link that is under another's control must not bury the reader in cards. */
const MAX_WAITING = 5;
const noticeRetry = Schedule.exponential(Duration.seconds(2)).pipe(
  Schedule.upTo({ duration: Duration.minutes(10) }),
);

/** What names one attempt and not the work: a caller that tries again makes these anew. */
const PER_ATTEMPT = ["clientRequestId", "notifyOnCompletion"];
const MAX_REFUSED_PER_HOUR = 3;

const Request = Schema.Struct({
  /** The card's name, which only this server gives. */
  name: Schema.String,
  /** Only the card's page has it, so only the page can answer. */
  key: Schema.String,
  /** What the caller hears, which tells nothing about the card. */
  code: Schema.String,
  sessionId: Schema.String,
  call: Schema.String,
  tool: Schema.String,
  threadId: ThreadId,
  attachmentId: Schema.String,
  /** The caller's own claim. It gets the answer, and nothing else hangs on it. */
  sender: Schema.NullOr(Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId })),
  state: Schema.Literals(["waiting", "yes", "no"]),
  comment: Schema.String,
  endsAt: Schema.Number,
});
type Request = typeof Request.Type;
type Outcome = "yes" | "no" | "ended" | "closed";
const RequestsJson = Schema.fromJsonString(Schema.Array(Request));
const decodeRequests = Schema.decodeEffect(RequestsJson);
const encodeRequests = Schema.encodeEffect(RequestsJson);

/** The pending uploads that a call names, wherever they stand in it. */
const uploadIds = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string"
    ? parseThreadSegmentFromAttachmentId(value) === PENDING_ATTACHMENT_THREAD_SEGMENT
      ? [value]
      : []
    : typeof value === "object" && value !== null
      ? Object.values(value).flatMap(uploadIds)
      : [];

/**
 * Without the titles that T3 may change between two tries: the calling thread's, which a launch
 * takes over. A link can rename its own thread as it likes.
 */
const named = (tool: string, args: Readonly<Record<string, unknown>>) => {
  if (tool !== "t3_thread_launch") return args;
  const { title: _title, delegatedFrom, ...rest } = args;
  return typeof delegatedFrom === "object" && delegatedFrom !== null
    ? { ...rest, delegatedFrom: { ...delegatedFrom, title: undefined } }
    : rest;
};

const isMoveSource = Schema.is(
  Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId, handoffId: Schema.String }),
);
const isFailure = Schema.is(OrchestratorMcpFailure);
const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const quoted = (comment: string) =>
  comment === "" ? "" : ` The user's words: ${JSON.stringify(comment)}.`;

const waitsMessage = ({ code, sender }: Request) =>
  `Not done yet: WAITS FOR THE USER (request ${code}). A linked environment may not do this here without the user's yes, and the user now has a card about it. ${
    sender === null
      ? "Make exactly the same call again later to hear the answer."
      : "End your turn or do other work. A message comes to this thread when the user answers, or when the wait ends after 12 hours."
  } After a yes, make exactly the same call once more, with the same arguments word for word: any other call is a new question. Do not ask the user in another way, and do not look for a way around.`;
const saidNoMessage = ({ code, comment }: Request) =>
  `Not done: the user said NO to this call (request ${code}).${quoted(comment)} Do not repeat it and do not look for a way around.`;

const noticeText = (request: Request, outcome: Outcome) => {
  const about = `request ${request.code}, ${request.tool}`;
  switch (outcome) {
    case "yes":
      return `The user said YES (${about}). Make exactly the same call once more within 2 hours, with the same arguments word for word. The yes is for that one call.`;
    case "no":
      return `The user said NO (${about}).${quoted(request.comment)} Do not repeat the call and do not look for a way around.`;
    case "closed":
      return `The user closed the card without an answer, so nothing was done (${about}). Take it as a no for now.`;
    case "ended":
      return `The user did not answer in 12 hours, so the wait ended and nothing was done (${about}). Go on without it, or tell your user what is left open.`;
  }
};

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const cards = yield* QuestionCards.QuestionCards;
  const links = yield* PeerLinks.PeerLinks;
  const schedules = yield* ScheduledTasks.ScheduledTaskService;
  const fileSystem = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const background = yield* Scope.Scope;

  const callWait = yield* CallWait;
  const lock = yield* Semaphore.make(1);
  /** Calls that still wait on the line for their answer, by card name. */
  const onTheLine = new Map<string, { answered: Deferred.Deferred<void>; calls: number }>();

  const approvalThread = readApprovalThread.pipe(
    Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
  );

  const load = secrets.get(REQUESTS_SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed<ReadonlyArray<Request>>([]),
        onSome: (bytes) => decodeRequests(new TextDecoder().decode(bytes)),
      }),
    ),
  );
  const save = (requests: ReadonlyArray<Request>) =>
    encodeRequests(requests).pipe(
      Effect.flatMap((json) => secrets.set(REQUESTS_SECRET, new TextEncoder().encode(json))),
    );

  const closeCard = Effect.fn("LinkApprovals.closeCard")(
    function* (request: Request) {
      const shell = yield* threads.getThreadShell(request.threadId);
      if (shell === null) return;
      yield* threads.dispatch({
        type: "thread.visit",
        commandId: yield* newCommandId().pipe(
          Effect.provideService(SecureRandom.SecureRandom, random),
        ),
        threadId: request.threadId,
        // The server closes it, so the user has read nothing new.
        visitedAt: DateTime.formatIso(shell.lastVisitedAt ?? shell.createdAt),
        closeCards: [request.attachmentId],
      });
    },
    Effect.ignoreCause({ log: true }),
  );

  /** Tells the caller's thread, over this environment's own link to it, if there is one. */
  const notify = Effect.fn("LinkApprovals.notify")(
    function* (request: Request, outcome: Outcome) {
      const { sender } = request;
      if (sender === null) return;
      const shell = yield* threads.getThreadShell(request.threadId);
      if (shell === null) return;
      yield* forwarding
        .call(
          {
            environmentId: yield* environment.getEnvironmentId,
            requestNamespace: `link-approval:${request.threadId}`,
            thread: {
              threadId: request.threadId,
              providerSessionId: `link-approval:${request.code}`,
              providerInstanceId: shell.providerInstanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 0,
          },
          OrchestratorToolkit.tools.t3_thread_send,
          sender.environmentId,
          {
            threadId: sender.threadId,
            message: noticeText(request, outcome),
            clientRequestId: `link-approval:${request.code}:${outcome}`,
          },
        )
        .pipe(
          Effect.retry({
            schedule: noticeRetry,
            while: (error) => error.code === "orchestration_error",
          }),
        );
    },
    Effect.ignoreCause({ log: true }),
    withoutParentSpan,
    Effect.forkIn(background),
    Effect.asVoid,
  );

  /** The user can mark a card done, which answers nothing. */
  const isClosed = (request: Request) =>
    threads.getThreadShell(request.threadId).pipe(
      Effect.map(
        (shell) =>
          shell?.waitingCards !== undefined &&
          !shell.waitingCards.some(({ id }) => id === request.attachmentId),
      ),
      Effect.orElseSucceed(() => false),
    );

  /** Under the lock. Drops what is over; a question that got no answer ends clearly. */
  const current = Effect.fn("LinkApprovals.current")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const requests = yield* load;
    const left: Array<Request> = [];
    const unanswered: Array<readonly [Request, Outcome]> = [];
    for (const request of requests) {
      const ended = request.endsAt <= nowMs;
      if (request.state !== "waiting") {
        if (!ended) left.push(request);
      } else if (ended) unanswered.push([request, "ended"]);
      else if (yield* isClosed(request)) unanswered.push([request, "closed"]);
      else left.push(request);
    }
    if (left.length === requests.length) return requests;
    yield* save(left);
    for (const [request, outcome] of unanswered) {
      if (outcome === "ended") yield* closeCard(request);
      yield* notify(request, outcome);
    }
    return left;
  });

  /** The header may name any machine. The answer goes only to the one that this link was made with. */
  const knownSender = Effect.fn("LinkApprovals.knownSender")(function* ({
    client,
  }: McpInvocationScope) {
    const sender = client?.senderThread;
    if (sender === undefined) return undefined;
    const link = yield* links
      .get(sender.environmentId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.isSome(link) &&
      client?.pairedLabel === `${PeerLinks.LINK_CLIENT_NAME_PREFIX}${link.value.label}`
      ? sender
      : undefined;
  });

  /**
   * A move that landed is asked about once more when its reply got lost. The repeat may still send
   * the prompt that goes on with the work, as a message could, but not pick another model for it.
   */
  const hasLanded = Effect.fn("LinkApprovals.hasLanded")(function* (
    sessionId: string,
    { source, modelSelection }: Readonly<Record<string, unknown>>,
  ) {
    if (!isMoveSource(source)) return false;
    const shell = yield* threads.getThreadShell(
      yield* ThreadImport.importedThreadId(digest, source),
    );
    return (
      shell !== null &&
      shell.deletedAt === null &&
      shell.linkOrigin?.sessionId === sessionId &&
      shell.linkOrigin.adopted !== true &&
      stableStringify(shell.modelSelection) === stableStringify(modelSelection)
    );
  });

  /** The question that a call answers in the user's place. */
  const questionOf = Effect.fn("LinkApprovals.questionOf")(function* (
    args: Readonly<Record<string, unknown>>,
  ) {
    if (typeof args.threadId !== "string" || typeof args.requestId !== "string") return undefined;
    const { turnItems } = yield* threads.getThreadRecords(
      ThreadId.make(args.threadId),
      ["turnItems"],
      { turnItemRequestIds: [RuntimeRequestId.make(args.requestId)], messageRoles: [] },
    );
    return turnItems
      .flatMap((item) => (item.type === "user_input_request" ? item.questions : []))
      .map(({ question }) => question)
      .join(" / ");
  });

  const describe = Effect.fn("LinkApprovals.describe")(function* (
    scope: McpInvocationScope,
    tool: string,
    args: Readonly<Record<string, unknown>>,
  ) {
    const thread = (id: unknown) =>
      typeof id === "string"
        ? threads.getThreadShell(ThreadId.make(id)).pipe(Effect.orElseSucceed(() => null))
        : Effect.succeed(null);
    const roles = [
      [args.targetThreadId === undefined ? "Тред" : "З треду", args.threadId],
      ["У тред", args.targetThreadId],
    ] as const;
    const named = (yield* Effect.forEach(roles, ([role, id]) =>
      Effect.map(thread(id), (shell) => (shell === null ? null : { ...shell, role })),
    )).filter((shell) => shell !== null);
    const projectId =
      typeof args.projectId === "string" ? ProjectId.make(args.projectId) : named[0]?.projectId;
    const project =
      projectId === undefined
        ? undefined
        : yield* projects.getById(projectId).pipe(
            Effect.map(Option.getOrUndefined),
            Effect.orElseSucceed(() => undefined),
          );
    const scheduledTaskId = args.scheduledTaskId ?? args.taskId;
    const scheduled =
      typeof scheduledTaskId === "string"
        ? yield* schedules
            .find(ScheduledTaskId.make(scheduledTaskId))
            .pipe(Effect.orElseSucceed(() => null))
        : null;
    const { client } = scope;
    return {
      link: client?.pairedLabel ?? client?.label ?? "",
      sender: client?.senderThread?.title ?? null,
      tool,
      project: project && { title: project.title, folder: project.workspaceRoot },
      threads: named.map(({ role, title }) => ({ role, title })),
      answers: yield* questionOf(args).pipe(Effect.orElseSucceed(() => undefined)),
      scheduled: scheduled === null ? undefined : scheduled,
      modes: clientModeCeiling(client),
      args,
    } satisfies LinkedCall;
  });

  /** An upload cannot change once it is there, so it has to be there before the user is asked. */
  const isUploaded = (attachmentId: string) => {
    const path = resolveAttachmentPathById({ attachmentsDir, attachmentId });
    return path === null
      ? Effect.succeed(false)
      : fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
  };

  /** Under the lock. */
  const ask = Effect.fn("LinkApprovals.ask")(function* (
    scope: McpInvocationScope,
    sessionId: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    call: string,
    requests: ReadonlyArray<Request>,
  ) {
    const waiting = requests.filter(
      (request) => request.sessionId === sessionId && request.state === "waiting",
    );
    const nowMs = yield* Clock.currentTimeMillis;
    const refusedLately = requests.filter(
      ({ sessionId: by, state, endsAt }) =>
        by === sessionId &&
        state === "no" &&
        endsAt - ANSWER_WAIT_MS > nowMs - Duration.toMillis(Duration.hours(1)),
    );
    if (refusedLately.length >= MAX_REFUSED_PER_HOUR)
      return yield* refuse(
        `Not done: the user refused ${MAX_REFUSED_PER_HOUR} calls from this linked environment in the last hour, so it asks no more until that hour is over.`,
      );
    if (waiting.length >= MAX_WAITING)
      return yield* refuse(
        `Not done: ${MAX_WAITING} calls from this linked environment already wait for the user's yes. Try again when some have an answer.`,
      );
    const threadId = yield* approvalThread;
    if (threadId === null) return yield* refuse(CANNOT_ASK);
    const key = Hex.encode(yield* random.randomBytes(16));
    const name = `${LINK_APPROVAL_CARD}${Hex.encode(yield* random.randomBytes(16))}`;
    const card = renderLinkedCall(yield* describe(scope, tool, args));
    const shown = yield* cards.show(threadId, {
      ...card,
      name,
      key: approvalKeyLine(key),
      urgent: false,
      options: [
        { label: YES, why: "Пройде лише цей виклик, рівно такий, як тут." },
        { label: NO, why: "Агент дізнається, що ти відмовив." },
      ],
    });
    if (!shown.shown) return yield* refuse(CANNOT_ASK);
    const sender = yield* knownSender(scope);
    const request: Request = {
      name,
      key,
      code: Hex.encode(yield* random.randomBytes(4)),
      sessionId,
      call,
      tool,
      threadId,
      attachmentId: shown.attachmentId,
      sender:
        sender === undefined
          ? null
          : { environmentId: sender.environmentId, threadId: sender.threadId },
      state: "waiting",
      comment: "",
      endsAt: nowMs + ANSWER_WAIT_MS,
    };
    yield* save([...requests, request]).pipe(Effect.tapError(() => closeCard(request)));
    return request;
  });

  const require: (typeof LinkApproval)["Service"]["require"] = Effect.fn("LinkApprovals.require")(
    function* (scope, tool, args) {
      const { client } = scope;
      if (client === undefined) return;
      const { sessionId } = client;
      if (tool === "t3_thread_import" && (yield* hasLanded(sessionId, args))) return;
      if (
        tool === "t3_thread_launch" &&
        Array.isArray(args.attachments) &&
        args.attachments.length > 0
      )
        return yield* refuse(
          "Not done: the user cannot read files on the card. Start the thread without attachments, then send them with t3_thread_send_attachments.",
        );
      if (!(yield* Effect.forEach(uploadIds(args), isUploaded)).every(Boolean))
        return yield* refuse("Not done: upload every file this call names, then make the call.");
      const shown = Object.fromEntries(
        Object.entries(args).filter(([key]) => !PER_ATTEMPT.includes(key)),
      );
      const call = Hex.encode(
        yield* digest.digest(
          Digest.sha256,
          new TextEncoder().encode(
            stableStringify([sessionId, tool, named(tool, shown), clientModeCeiling(client)]),
          ),
        ),
      );
      const settle = Effect.fnUntraced(function* (mayAsk: boolean) {
        const requests = yield* current();
        const known = requests.find((request) => request.call === call);
        if (known === undefined) {
          if (mayAsk) return yield* ask(scope, sessionId, tool, shown, call, requests);
          return yield* refuse(
            "Not done: the user's yes was for one call, and an equal call used it. If this one is wanted too, make it again and the user is asked again.",
          );
        }
        // Taken before the call runs, so no second call can use the same yes.
        if (known.state === "yes") {
          yield* save(requests.filter((request) => request !== known));
          return null;
        }
        return known;
      }, lock.withPermits(1));
      const request = yield* settle(true);
      if (request === null) return;
      if (request.state === "no") return yield* refuse(saidNoMessage(request));
      const answered = yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          const line = onTheLine.get(request.name) ?? {
            answered: Deferred.makeUnsafe<void>(),
            calls: 0,
          };
          line.calls += 1;
          onTheLine.set(request.name, line);
          return line;
        }),
        (line) =>
          Deferred.await(line.answered).pipe(
            Effect.timeoutOption(tool === "t3_thread_import" ? callWait.move : callWait.call),
          ),
        (line) =>
          Effect.sync(() => {
            line.calls -= 1;
            if (line.calls === 0) onTheLine.delete(request.name);
          }),
      );
      if (Option.isNone(answered)) return yield* refuse(waitsMessage(request));
      const after = yield* settle(false);
      if (after === null) return;
      return yield* refuse(after.state === "no" ? saidNoMessage(after) : waitsMessage(after));
    },
    // Anything that goes wrong while asking holds the call.
    Effect.catchIf(
      (error) => !isFailure(error),
      (error) =>
        Effect.logWarning("Could not ask the user about a linked environment's call", {
          cause: error,
        }).pipe(Effect.andThen(Effect.fail(refuse(CANNOT_ASK)))),
    ),
  );

  const answer: (typeof LinkApproval)["Service"]["answer"] = Effect.fn("LinkApprovals.answer")(
    function* (threadId, text) {
      const said = readApprovalAnswer(text);
      if (said === null) return;
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const requests = yield* current();
          const asked = requests.find(
            (request) =>
              request.name === said.name &&
              request.key === said.key &&
              request.threadId === threadId &&
              request.state === "waiting",
          );
          if (asked === undefined) return;
          const nowMs = yield* Clock.currentTimeMillis;
          const settled: Request = {
            ...asked,
            state: said.yes ? "yes" : "no",
            comment: said.comment,
            endsAt: nowMs + (said.yes ? YES_LASTS_MS : ANSWER_WAIT_MS),
          };
          yield* save(requests.map((request) => (request === asked ? settled : request)));
          yield* closeCard(asked);
          const line = onTheLine.get(asked.name);
          if (line === undefined) yield* notify(settled, said.yes ? "yes" : "no");
          else yield* Deferred.succeed(line.answered, undefined);
        }),
      );
    },
    Effect.catchCause((cause) =>
      Effect.logError("Could not take the user's answer about a linked environment's call", {
        cause,
      }),
    ),
  );

  yield* forkParked(
    lock
      .withPermits(1)(current())
      .pipe(Effect.ignoreCause({ log: true }), Effect.repeat(Schedule.spaced(SWEEP))),
  );

  return {
    isOn: approvalThread.pipe(
      Effect.map((threadId) => threadId !== null),
      Effect.orElseSucceed(() => true),
    ),
    require,
    answer,
  };
});

const CANNOT_ASK =
  "Not done: a linked environment may not do this here without the user's yes, and the user cannot be asked now. Tell your user. Do not look for a way around.";

export const layer = Layer.effect(LinkApproval, make);
