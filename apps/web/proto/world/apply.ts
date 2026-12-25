// Applies the commands the real UI dispatches to the in-memory World, so a send, rename, settle
// or archive shows its effect. Commands not handled here are accepted and change nothing.
import { RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";

import {
  assistantItem,
  type FakeCommandApplier,
  type FakeThread,
  run,
  userItem,
} from "../../test/fakeEnvironment";

const update = (
  threads: ReadonlyArray<FakeThread>,
  threadId: string,
  change: (thread: FakeThread) => FakeThread | null,
): ReadonlyArray<FakeThread> =>
  threads.flatMap((thread) => {
    if (thread.id !== threadId) return [thread];
    const next = change(thread);
    return next === null ? [] : [next];
  });

const withoutStatus = ({ status: _status, ...thread }: FakeThread): FakeThread => thread;
const withoutSettled = ({ settled: _settled, ...thread }: FakeThread): FakeThread => thread;

const reply = (
  thread: FakeThread,
  command: Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
) => {
  const runId = RunId.make(`${command.messageId}-run`);
  const ordinal = thread.items.length;
  const nextCosmos =
    thread.cosmos === undefined
      ? undefined
      : (() => {
          const { decision: _decision, waitingFor: _waitingFor, ...rest } = thread.cosmos;
          return { ...rest, state: "done" as const };
        })();
  return {
    ...withoutSettled(withoutStatus(thread)),
    ...(nextCosmos === undefined ? {} : { cosmos: nextCosmos }),
    runs: [...thread.runs, run(thread.id, runId, thread.runs.length + 1, command.messageId)],
    items: [
      ...thread.items,
      userItem(thread.id, runId, command.messageId, ordinal, command.text),
      assistantItem(
        thread.id,
        runId,
        `${command.messageId}-reply`,
        ordinal + 1,
        `proto World: прийнято «${command.text.slice(0, 80)}» (createdBy: "user"). Рішення виконано.`,
      ),
    ],
  } satisfies FakeThread;
};

export const applyWorldCommand =
  (rejectCommands: string | undefined): FakeCommandApplier =>
  (command, threads) => {
    if (rejectCommands !== undefined) return { reject: rejectCommands };
    switch (command.type) {
      case "thread.create":
        return {
          threads: [
            ...threads,
            {
              id: command.threadId,
              title: command.title,
              projectId: command.projectId,
              modelSelection: command.modelSelection,
              ...(command.worktreePath === null ? {} : { worktreePath: command.worktreePath }),
              runs: [],
              items: [],
            },
          ],
        };
      case "message.dispatch":
        return { threads: update(threads, command.threadId, (thread) => reply(thread, command)) };
      case "thread.metadata.update":
        return command.title === undefined
          ? undefined
          : {
              threads: update(threads, command.threadId, (thread) => ({
                ...thread,
                title: command.title!,
              })),
            };
      case "thread.settle":
        return {
          threads: update(threads, command.threadId, (thread) => ({ ...thread, settled: true })),
        };
      case "thread.unsettle":
        return { threads: update(threads, command.threadId, withoutSettled) };
      case "thread.stop":
      case "run.interrupt":
        return {
          threads: update(threads, command.threadId, (thread) => ({
            ...thread,
            status: "interrupted",
          })),
        };
      case "thread.visit":
        return {
          threads: update(threads, command.threadId, (thread) => ({
            ...thread,
            lastVisitedAt: command.visitedAt,
          })),
        };
      case "thread.archive":
      case "thread.delete":
        return { threads: update(threads, command.threadId, () => null) };
      default:
        return undefined;
    }
  };
