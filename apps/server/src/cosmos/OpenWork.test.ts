import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadReadResult,
} from "@t3tools/contracts/orchestratorMcp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as OpenWork from "./OpenWork.ts";

type Wake = Extract<OrchestrationV2ServerCommand, { readonly type: "message.dispatch" }>;

/** Threads that write to each other, and the follower that hears of it. */
const setUp = Effect.fn(function* (
  name: string,
  there: () => Effect.Effect<
    Partial<OrchestratorMcpThreadReadResult>,
    OrchestratorMcpFailure
  > = () => Effect.die("No linked environment here"),
  call: (params: unknown) => Effect.Effect<unknown> = () => Effect.die("Nobody to call"),
) {
  const { write } = yield* EventSink.EventSinkV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const boss = ThreadId.make(`${name}:boss`);
  const worker = ThreadId.make(`${name}:worker`);
  const front = ThreadId.make(`${name}:front`);
  const wakes: Wake[] = [];
  const frontWakes: Wake[] = [];
  const start = OpenWork.makeFollower.pipe(
    Effect.provideService(ThreadManagement.ThreadManagementService, {
      ...threads,
      dispatch: (command) =>
        command.type === "message.dispatch"
          ? Effect.sync(() => {
              if (command.threadId === boss) wakes.push(command);
              // The follower also looks after what the other tests left.
              if (command.threadId === front && command.text.includes(worker))
                frontWakes.push(command);
              return { sequence: 0, storedEvents: [] };
            })
          : threads.dispatch(command),
    }),
    Effect.provideService(PeerForwarding.PeerForwarding, {
      ...forwarding,
      call: (_scope, _tool, _environmentId, params) => call(params) as Effect.Effect<never>,
      readThread: () => Effect.map(there(), (read) => read as OrchestratorMcpThreadReadResult),
    }),
    Effect.tap((follower) => follower.load),
  );
  const other = ThreadId.make(`${name}:other`);
  for (const id of [boss, worker, other, front])
    yield* write({
      events: [threadCreatedEvent(`${id}:created`, makeThread(id, yield* DateTime.now))],
    });
  let ordinal = 0;
  /** A message from one thread to the other, and the turn that it starts there. */
  const send = Effect.fnUntraced(function* (from: ThreadId, to: ThreadId, id: string, daysAgo = 0) {
    ordinal += 1;
    yield* TestClock.adjust("1 second");
    const now = DateTime.subtract(yield* DateTime.now, { days: daysAgo });
    const runId = RunId.make(`${name}:run:${id}`);
    const message = makeMessage(to, MessageId.make(`${name}:${id}`), now, {
      role: "user",
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: from,
      runId,
    });
    yield* write({
      events: [
        messageUpdatedEvent(`${message.id}:sent`, message),
        messageUpdatedEvent(
          `${message.id}:answered`,
          makeMessage(to, MessageId.make(`${name}:${id}:answer`), now, { runId, text: "Noted." }),
        ),
        runEvent(
          `${runId}:ended`,
          "run.created",
          makeRun(to, runId, now, { ordinal, userMessageId: message.id, completedAt: now }),
        ),
      ],
    });
    return { type: "message", threadId: to, messageId: message.id } as const;
  });
  const openWorkOf = (id: ThreadId) =>
    Effect.map(threads.getThreadRecords(id, []), ({ thread }) => thread.openWork);
  const openWork = openWorkOf(boss);
  const nameFront = Effect.fnUntraced(function* (written: string = front) {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(stateDir, OpenWork.FRONT_THREAD_FILE);
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* fs.writeFileString(file, `${written}\n`);
    yield* Effect.addFinalizer(() => fs.remove(file).pipe(Effect.ignore));
  });
  /** A turn of the front thread that makes one call. */
  const frontTurn = Effect.fnUntraced(function* (place: number, tool: string, input: object) {
    const now = yield* DateTime.now;
    const id = `${name}:front:${place}`;
    const runId = RunId.make(id);
    yield* write({
      events: [
        turnItemUpdatedEvent(
          `${id}:item`,
          makeDynamicToolItem(front, TurnItemId.make(id), now, {
            runId,
            ordinal: place,
            toolName: `mcp__t3-code__${tool}`,
            input,
          }),
        ),
        runEvent(
          `${id}:run`,
          "run.created",
          makeRun(front, runId, now, { ordinal: place, completedAt: now }),
        ),
      ],
    });
  });
  return {
    frontTurn,
    write,
    start,
    boss,
    worker,
    other,
    front,
    nameFront,
    send,
    openWork,
    openWorkOf,
    wakes,
    frontWakes,
    threads,
  };
});

it.layer(McpToolkitSupport.makeMcpTestBaseLayer({ name: "open-work" }))("open work", (it) => {
  it.effect("wakes the sender, then calls the work stalled, and a restart forgets nothing", () =>
    Effect.gen(function* () {
      const { start, boss, worker, send, openWork, wakes, threads } = yield* setUp("silent");
      const first = yield* start;
      yield* first.hear(yield* send(boss, worker, "ask"));
      yield* first.look(null);
      assert.deepEqual(
        (yield* openWork)?.items.map((item) => item.threadId),
        [worker],
      );
      const { pendingBackgroundTasks } = (yield* threads.getThreadShell(boss))!;
      assert.deepEqual(
        pendingBackgroundTasks?.map((task) => task.description),
        [`Thread ${worker}`],
      );
      assert.lengthOf(wakes, 0);

      yield* TestClock.adjust("6 minutes");
      const restarted = yield* start;
      yield* restarted.look(null);
      yield* restarted.look(null);
      assert.lengthOf(wakes, 1);
      assert.strictEqual(wakes[0]!.threadId, boss);
      assert.include(wakes[0]!.text, worker);

      yield* TestClock.adjust("16 minutes");
      yield* restarted.look(null);
      assert.isDefined((yield* openWork)?.items[0]?.silentAt);

      yield* send(worker, boss, "report");
      yield* restarted.look(null);
      assert.deepEqual((yield* openWork)?.items, []);
    }),
  );

  it.effect("closes stopped work only for what its sender did about it, after it stopped", () =>
    Effect.gen(function* () {
      const { start, boss, worker, send, openWork, wakes, write } = yield* setUp("acts");
      const follower = yield* start;
      yield* follower.hear(yield* send(boss, worker, "ask"));
      yield* TestClock.adjust("6 minutes");
      yield* follower.look(null);
      const wake = wakes[0]!;
      const ordinals = { wake: 10, other: 20, read: 30 };
      const turn = Effect.fnUntraced(function* (
        id: keyof typeof ordinals,
        input: object,
        tool: string,
      ) {
        yield* TestClock.adjust("1 second");
        const now = yield* DateTime.now;
        const runId = RunId.make(`acts:run:${id}`);
        const messageId = id === "wake" ? wake.messageId : MessageId.make(`acts:${id}`);
        yield* write({
          events: [
            messageUpdatedEvent(
              `acts:${id}:message`,
              makeMessage(boss, messageId, now, { role: "user", createdBy: "agent", runId }),
            ),
            turnItemUpdatedEvent(
              `acts:${id}:item`,
              makeDynamicToolItem(boss, TurnItemId.make(`acts:${id}`), now, {
                runId,
                ordinal: ordinals[id],
                toolName: `mcp__t3-code__${tool}`,
                input,
              }),
            ),
            runEvent(
              `acts:${id}:run`,
              "run.created",
              makeRun(boss, runId, now, {
                ordinal: ordinals[id],
                userMessageId: messageId,
                completedAt: now,
              }),
            ),
          ],
        });
        yield* follower.look(null);
      });
      // It only put its own thread away.
      yield* turn("wake", { action: "settle" }, "t3_thread_organize");
      assert.isDefined((yield* openWork)?.items[0]?.silentAt);
      // Another turn that sends other work says nothing about this one, and a look at it does.
      yield* turn("other", { threadId: "somebody" }, "t3_thread_send");
      assert.lengthOf((yield* openWork)?.items ?? [], 1);
      yield* turn("read", { threadId: worker }, "t3_thread_read");
      assert.deepEqual((yield* openWork)?.items, []);
      assert.deepEqual((yield* openWork)?.resultRuns, ["acts:run:read"]);
    }),
  );

  it.effect("takes stalled work to the front thread, which then has it on its own list", () =>
    Effect.gen(function* () {
      const test = yield* setUp("front");
      const { start, boss, worker, front, send, openWork, openWorkOf, frontWakes } = test;
      yield* test.nameFront();
      const follower = yield* start;
      yield* follower.hear(yield* send(boss, worker, "ask"));
      const pass = Effect.fnUntraced(function* (minutes: number) {
        yield* TestClock.adjust(`${minutes} minutes`);
        yield* follower.look(null);
        yield* follower.look(null);
      });
      yield* pass(6);
      assert.lengthOf(frontWakes, 0);
      yield* pass(16);
      assert.lengthOf(frontWakes, 1);
      assert.include(frontWakes[0]!.text, worker);
      assert.include(frontWakes[0]!.text, boss);
      // It did nothing: it hears again, and the work stays on the list.
      yield* pass(61);
      assert.lengthOf(frontWakes, 2);
      assert.isDefined((yield* openWork)?.items[0]?.silentAt);

      // It writes to the worker, which also wrote to it before.
      yield* send(worker, front, "earlier");
      yield* test.frontTurn(50, "t3_thread_send", { threadId: worker, message: "Go on" });
      yield* follower.look(null);
      assert.deepEqual((yield* openWork)?.items, []);
      assert.deepEqual(
        (yield* openWorkOf(front))?.items.map((item) => item.threadId),
        [worker],
      );
    }),
  );

  it.effect("tells a front thread on another machine, which may be slow to answer", () =>
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const { start, boss, worker, nameFront, send, openWork, threads } = yield* setUp(
        "far",
        undefined,
        (params) =>
          Effect.sleep("5 seconds").pipe(Effect.andThen(Effect.sync(() => calls.push(params)))),
      );
      yield* nameFront("t3-thread://v2/env-mac/optimus");
      const follower = yield* start;
      yield* follower.hear(yield* send(boss, worker, "ask"));
      yield* threads.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("far:delete"),
        threadId: boss,
      });
      yield* TestClock.adjust("6 minutes");
      yield* follower.look(null);
      yield* follower.look(null);
      assert.isDefined((yield* openWork)?.items[0]?.frontTriedAt);
      yield* TestClock.adjust("2 minutes");
      // The other tests left stalled work too.
      const about = calls.filter((params) => JSON.stringify(params).includes(worker));
      assert.lengthOf(about, 1);
      assert.strictEqual((yield* openWork)?.items[0]?.frontWakes, 1);
    }),
  );

  it.effect("puts the work of a deleted thread on the front thread's list", () =>
    Effect.gen(function* () {
      const { start, boss, worker, front, nameFront, send, openWorkOf, threads } =
        yield* setUp("gone");
      yield* nameFront();
      const follower = yield* start;
      yield* follower.hear(yield* send(boss, worker, "ask"));
      yield* threads.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("gone:delete"),
        threadId: boss,
      });
      yield* follower.look(null);
      assert.deepEqual((yield* openWorkOf(boss))?.items, []);
      const taken = (yield* openWorkOf(front))?.items ?? [];
      assert.isTrue(taken.some((item) => item.threadId === worker));
    }),
  );

  it.effect("brings a broken promise to the front thread, and drops it once it is kept", () =>
    Effect.gen(function* () {
      const { start, boss, worker, nameFront, send, openWorkOf, frontWakes, write, frontTurn } =
        yield* setUp("promise");
      yield* nameFront();
      const { messageId } = yield* send(boss, worker, "ask", 3);
      const now = yield* DateTime.now;
      yield* write({
        events: [
          messageUpdatedEvent(
            "promise:line",
            makeMessage(worker, MessageId.make("promise:line"), now, {
              runId: RunId.make("promise:run:ask"),
              text: "⏳ Рахую витрати",
            }),
          ),
        ],
      });
      assert.isDefined(messageId);
      const follower = yield* start;
      yield* follower.loadPromises();
      yield* TestClock.adjust("14 minutes");
      yield* follower.lookAtPromises(null);
      assert.isUndefined(yield* openWorkOf(worker));
      yield* TestClock.adjust("2 minutes");
      yield* follower.lookAtPromises(null);
      yield* follower.look(null);
      assert.deepInclude((yield* openWorkOf(worker))?.items[0], {
        threadId: worker,
        title: "Рахую витрати",
      });
      assert.lengthOf(frontWakes, 1);
      assert.include(frontWakes[0]!.text, "did not");

      const readerWrites = Effect.fnUntraced(function* (id: string, text: string) {
        yield* TestClock.adjust("1 minute");
        const message = makeMessage(worker, MessageId.make(id), yield* DateTime.now, {
          role: "user",
          createdBy: "user",
          text,
        });
        yield* write({ events: [messageUpdatedEvent(id, message)] });
        yield* follower.look(null);
      });
      // To read about it, or to answer another card, keeps no promise.
      yield* TestClock.adjust("1 minute");
      yield* frontTurn(60, "t3_thread_read", { threadId: worker });
      yield* readerWrites("promise:card", "✓ Так\n\n— зі сторінки door");
      assert.lengthOf((yield* openWorkOf(worker))?.items ?? [], 1);

      yield* readerWrites("promise:reader", "Уже не треба");
      const kept = yield* openWorkOf(worker);
      assert.deepEqual(kept?.items, []);
      // A promise that it gave since is a new one.
      assert.isBelow(
        Date.parse(kept?.clearedAt ?? ""),
        DateTime.toEpochMillis(yield* DateTime.now),
      );

      yield* follower.lookAtPromises(new Set([worker]));
      assert.deepEqual((yield* openWorkOf(worker))?.items, []);

      const promises = Effect.fnUntraced(function* (id: string) {
        yield* TestClock.adjust("1 minute");
        const message = makeMessage(worker, MessageId.make(id), yield* DateTime.now, {
          runId: RunId.make(`${id}:run`),
          text: "⏳ Рахую далі",
        });
        yield* write({ events: [messageUpdatedEvent(id, message)] });
      });
      // One promise after the other: the new one ends the old, and is watched from then on.
      yield* promises("promise:second");
      yield* follower.lookAtPromises(new Set([worker]));
      yield* TestClock.adjust("16 minutes");
      yield* follower.lookAtPromises(null);
      assert.lengthOf((yield* openWorkOf(worker))?.items ?? [], 1);
      yield* promises("promise:third");
      yield* follower.look(null);
      assert.deepEqual((yield* openWorkOf(worker))?.items, []);
      yield* TestClock.adjust("16 minutes");
      yield* follower.lookAtPromises(null);
      assert.lengthOf((yield* openWorkOf(worker))?.items ?? [], 1);
    }),
  );

  it.effect("takes a worker's message for a report, and not for new work", () =>
    Effect.gen(function* () {
      const { start, boss, worker, other, send, openWork, threads } = yield* setUp("report");
      const follower = yield* start;
      yield* follower.hear(yield* send(boss, other, "ask-other"));
      yield* follower.hear(yield* send(boss, worker, "ask"));
      yield* follower.hear(yield* send(worker, boss, "report"));
      yield* follower.look(null);
      assert.lengthOf((yield* openWork)?.items ?? [], 1);
      const { thread } = yield* threads.getThreadRecords(worker, []);
      assert.isUndefined(thread.openWork);
      // The turn that a report starts brings no news by itself, but the last of them is the result.
      assert.isTrue((yield* threads.getThreadShell(boss))?.latestRunQuiet);
      yield* send(other, boss, "report-other");
      yield* follower.look(null);
      assert.deepEqual((yield* openWork)?.items, []);
      assert.isFalse((yield* threads.getThreadShell(boss))?.latestRunQuiet);
    }),
  );

  it.effect("wakes a thread whose work went round in a circle and stopped", () =>
    Effect.gen(function* () {
      const { start, boss, worker, other, send, openWorkOf, wakes } = yield* setUp("circle");
      const follower = yield* start;
      for (const [from, to] of [
        [boss, worker],
        [worker, other],
        [other, boss],
      ] as const)
        yield* follower.hear(yield* send(from, to, `${from}-${to}`));
      assert.lengthOf((yield* openWorkOf(other))?.items ?? [], 1);
      // Nobody does anything about it, so it is stalled and does not go round for ever.
      for (let round = 0; round < 12; round += 1) {
        yield* TestClock.adjust("6 minutes");
        yield* follower.look(null);
      }
      // No front thread is named, so its own sender hears of it once more after an hour.
      assert.lengthOf(wakes, 2);
      for (const id of [boss, worker, other])
        assert.isDefined((yield* openWorkOf(id))?.items[0]?.silentAt);
    }),
  );

  it.effect("takes a message for new work once the other's own work is long past", () =>
    Effect.gen(function* () {
      const { start, boss, worker, send, openWorkOf } = yield* setUp("reverse");
      const follower = yield* start;
      yield* follower.hear(yield* send(boss, worker, "ask", 3));
      yield* follower.hear(yield* send(worker, boss, "report", 2));
      yield* follower.look(null);
      assert.deepEqual((yield* openWorkOf(boss))?.items, []);
      yield* follower.hear(yield* send(worker, boss, "new-work"));
      assert.lengthOf((yield* openWorkOf(worker))?.items ?? [], 1);
      // The other thread's answer is a report, whoever gave the work first.
      yield* follower.hear(yield* send(boss, worker, "answer"));
      assert.deepEqual((yield* openWorkOf(boss))?.items, []);
    }),
  );

  it.effect("leaves older work open when a later message wants no report", () =>
    Effect.gen(function* () {
      const { start, boss, worker, send, openWork } = yield* setUp("fyi");
      const follower = yield* start;
      const ask = yield* send(boss, worker, "ask");
      yield* follower.hear(ask);
      const fyi = yield* send(boss, worker, "fyi");
      yield* follower.hear(fyi);
      const item = makeDynamicToolItem(boss, TurnItemId.make("fyi:send"), yield* DateTime.now, {
        toolName: "mcp__t3-code__t3_thread_send",
        input: { threadId: worker, message: "FYI", reportInMinutes: 0 },
        output: { threadId: worker, messageId: fyi.messageId },
      });
      yield* follower.hear({ type: "tool", item });
      assert.deepEqual(
        (yield* openWork)?.items.map(({ lastAskId, asks }) => [lastAskId, asks]),
        [[ask.messageId, 1]],
      );
    }),
  );

  it.effect("hears a message from the events that T3 gives to its background services", () =>
    Effect.gen(function* () {
      const { boss, worker, send, write, openWork } = yield* setUp("stream");
      const { stream, latestSequence } = yield* EventSink.EventSinkV2;
      yield* Effect.gen(function* () {
        const afterSequence = yield* latestSequence();
        const { messageId } = yield* send(boss, worker, "ask");
        const now = yield* DateTime.now;
        yield* write({
          events: [
            turnItemUpdatedEvent(
              "stream:item",
              makeTurnItem(worker, TurnItemId.make("stream:item"), now, {
                type: "user_message",
                createdBy: "agent",
                creationSource: "mcp",
                senderThreadId: boss,
                messageId,
                inputIntent: "turn_start",
                text: "Go",
                attachments: [],
              }),
            ),
          ],
        });
        const recorded = yield* stream({ afterSequence }).pipe(
          Stream.filter(
            ({ event }) => event.type === "thread.visit-recorded" && event.threadId === boss,
          ),
          Stream.runHead,
          Effect.forkChild,
        );
        // The other tests left work of their own, which the first pass goes through as well.
        const time = yield* TestClock.adjust("1 second").pipe(Effect.forever, Effect.forkChild);
        yield* Fiber.join(recorded);
        yield* Fiber.interrupt(time);
        assert.deepEqual(
          (yield* openWork)?.items.map((item) => item.threadId),
          [worker],
        );
      }).pipe(Effect.provide(OpenWork.layer));
    }),
  );

  it.effect("finds what was sent while nobody listened", () =>
    Effect.gen(function* () {
      const { start, boss, worker, send, openWork } = yield* setUp("missed");
      const message = yield* send(boss, worker, "ask");
      const follower = yield* start;
      const missed = (yield* follower.missedJobs(null)).filter(
        (job) => job.type === "message" && job.messageId === message.messageId,
      );
      assert.lengthOf(missed, 1);
      yield* follower.hear(missed[0]!);
      assert.lengthOf((yield* openWork)?.items ?? [], 1);
    }),
  );

  it.effect("follows work in a linked environment, also one that is out of reach", () =>
    Effect.gen(function* () {
      let answer: Effect.Effect<
        Partial<OrchestratorMcpThreadReadResult>,
        OrchestratorMcpFailure
      > = Effect.fail(new OrchestratorMcpFailure({ code: "orchestration_error", message: "Away" }));
      const { start, boss, openWork, wakes, write } = yield* setUp("linked", () => answer);
      const follower = yield* start;
      const now = yield* DateTime.now;
      const item = makeDynamicToolItem(boss, TurnItemId.make("linked:send"), now, {
        toolName: "mcp__t3-code__t3_thread_send",
        input: { environmentId: "env-box", threadId: "there", message: "Go", reportInMinutes: 60 },
        output: {
          content:
            '{"threadId":"there","link":"[Box coop](t3-thread://v2/env-box/there)","messageId":"m:there","delivery":"started"}',
        },
      });
      yield* write({ events: [turnItemUpdatedEvent("linked:sent", item)] });
      yield* follower.hear({ type: "tool", item });
      assert.deepInclude((yield* openWork)?.items[0], {
        threadId: "there",
        environmentId: "env-box",
        title: "Box coop",
        dueAt: DateTime.formatIso(DateTime.add(now, { minutes: 60 })),
      });
      for (let read = 0; read < 3; read += 1) {
        yield* follower.lookAway();
        yield* TestClock.adjust("2 minutes");
      }
      yield* follower.look(null);
      yield* TestClock.adjust("53 minutes");
      yield* follower.look(null);
      assert.lengthOf(wakes, 0);
      yield* TestClock.adjust("2 minutes");
      yield* follower.look(null);
      assert.include(wakes[0]?.text, "cannot be reached");
      assert.include(wakes[0]?.text, "environmentId env-box");
      answer = Effect.die("Not read again within two minutes");
    }),
  );
});
