// The CosmOS side of the World: Boxer's answer to an operator note (the Role answers after 2 s)
// and an incoming Chat Post that starts a silent Run of coop@myremotely and ends it after 10 s.
import {
  type CosmosConsoleConfig,
  type CosmosOperatorInput,
  type CosmosOperatorInputResult,
  cosmosRoleReach,
} from "@t3tools/contracts/cosmosConsole";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";

import {
  answerRpc,
  assistantItem,
  type FakeThread,
  fakeThreads,
  replaceFakeThreads,
  run,
  userItem,
} from "../../test/fakeEnvironment";
import {
  type CosmosSessionsSource,
  installCosmosSessionsSource,
  sessionsStore,
} from "../../src/cosmos/cosmosSessions";
import { MYREMOTELY } from "./seed";

const ANSWER_MS = 2_000;
const INCOMING_MS = 10_000;

const now = () => new Date().toISOString();

// HQ is polled; the World tells the shelf at once that a session changed.
const change = (threadId: string, next: (thread: FakeThread) => FakeThread) => {
  replaceFakeThreads((threads) =>
    threads.map((thread) => (thread.id === threadId ? next(thread) : thread)),
  );
  sessionsStore.refresh();
};

const withoutStatus = ({ status: _status, ...thread }: FakeThread): FakeThread => thread;

/** Ends the Run `runId`: a done Run, the Role's text, and a completed thread the operator has not read. */
const finishRun = (thread: FakeThread, runId: RunId, text: string, reply?: string): FakeThread => {
  const at = now();
  const cosmos = thread.cosmos;
  return {
    ...withoutStatus(thread),
    updatedAt: at,
    items: [
      ...thread.items,
      assistantItem(thread.id, runId, `${runId}-answer`, thread.items.length, text),
      ...(reply === undefined || cosmos?.chatPost === undefined
        ? []
        : [
            assistantItem(
              thread.id,
              runId,
              `${runId}-reply`,
              thread.items.length + 1,
              `**Відповідь у Telegram · ${cosmos.chatPost.chatRoom}**\n\n${reply}`,
            ),
          ]),
    ],
    ...(cosmos === undefined
      ? {}
      : {
          cosmos: {
            ...cosmos,
            runs: cosmos.runs.map((entry) =>
              entry.id === runId ? { ...entry, status: "done" as const, endedAt: at } : entry,
            ),
            ...(reply === undefined || cosmos.chatPost === undefined
              ? {}
              : { reply: { chatRoom: cosmos.chatPost.chatRoom, text: reply, at } }),
          },
        }),
  };
};

/** Starts a Run on `thread` for one input: the input as a user item, the thread running. */
const startRun = (thread: FakeThread, runId: RunId, text: string, summary: string): FakeThread => {
  const inputId = `${runId}-in`;
  return {
    ...thread,
    status: "running",
    updatedAt: now(),
    runs: [...thread.runs, run(thread.id, runId, thread.runs.length + 1, inputId)],
    items: [...thread.items, userItem(thread.id, runId, inputId, thread.items.length, text)],
    ...(thread.cosmos === undefined
      ? {}
      : {
          cosmos: {
            ...thread.cosmos,
            runs: [
              ...thread.cosmos.runs,
              { id: runId, status: "running" as const, startedAt: now(), summary },
            ],
          },
        }),
  };
};

let operatorRuns = 0;

const answerOperatorInput = (input: CosmosOperatorInput) =>
  Effect.sync((): CosmosOperatorInputResult => {
    const runId = RunId.make(`${input.t3ThreadId}-note-${(operatorRuns += 1)}`);
    if (input.kind === "interrupt") {
      change(input.t3ThreadId, (thread) => ({ ...thread, status: "interrupted" }));
      return { _tag: "cancelled", projectSlug: "proto", runId, leaseHeld: true };
    }
    const note = (input.text ?? "").trim();
    let role = "coop@";
    change(input.t3ThreadId, (thread) => {
      role = thread.cosmos?.role ?? role;
      return startRun(thread, runId, `Нотатка оператора: ${note}`, "відповідає оператору");
    });
    // The Role answers a moment later, as a Run would.
    Effect.runFork(
      Effect.sleep(ANSWER_MS).pipe(
        Effect.andThen(
          Effect.sync(() =>
            change(input.t3ThreadId, (thread) =>
              finishRun(
                thread,
                runId,
                `**${role}:** прийняв нотатку «${note.slice(0, 120)}» і записав її в Project Record.\n\n` +
                  "Коротко: Run іде за планом, блокерів немає; наступний крок — відповідь у Chat Room. " +
                  "_(proto World: тут відповідав би Run Cooperator.)_",
              ),
            ),
          ),
        ),
      ),
    );
    return { _tag: "noted", projectSlug: role.replace(/^coop@/, ""), runId, delivered: true };
  });

let incomingCount = 0;

/** A Chat Post tags @aplink_aibot: a running T3 thread for coop@myremotely that ends in 10 s. */
export function startCosmosIncoming(): void {
  incomingCount += 1;
  const slug = `cosmos-incoming-${Date.now().toString(36)}`;
  const id = ThreadId.make(slug);
  const runId = RunId.make(`${slug}-run-0`);
  const at = now();
  const text = "@aplink_aibot нагадай, коли наступний платіж VHR і чи надіслано рахунок";
  const thread: FakeThread = {
    id,
    title: `Платіж VHR${incomingCount > 1 ? ` (${incomingCount})` : ""}`,
    projectId: MYREMOTELY.id,
    status: "running",
    updatedAt: at,
    lastVisitedAt: at,
    runs: [run(id, runId, 1, `${slug}-in`)],
    items: [
      userItem(
        id,
        runId,
        `${slug}-in`,
        0,
        `Chat Post · Telegram · MyRemotely · тест\nTaras: ${text}`,
      ),
    ],
    cosmos: {
      role: "coop@myremotely",
      organization: "myremotely",
      project: "myremotely",
      chatPost: {
        channel: "telegram",
        chatRoom: "MyRemotely · тест",
        author: "Taras",
        text,
        at,
      },
      runs: [{ id: runId, status: "running", startedAt: at, summary: "читає рахунки VHR" }],
    },
  };
  replaceFakeThreads((threads) => [thread, ...threads]);
  sessionsStore.refresh();
  setTimeout(
    () =>
      change(slug, (current) =>
        finishRun(
          current,
          runId,
          "Перевірив `clients/vhr.toml` і Stripe: рахунок за грудень надіслано 1.12, оплата до 20.12.",
          "Наступний платіж VHR — до 20 грудня. Рахунок надіслано 1 грудня, оплати ще немає.",
        ),
      ),
    INCOMING_MS,
  );
}

/** The World as the CosmOS sessions source, in place of HQ: each thread's facts, the tree. */
const worldSessionsSource = (console: CosmosConsoleConfig | undefined): CosmosSessionsSource => ({
  key: "proto-world",
  read: async () => ({
    roles: console?.roles ?? [],
    projects: console?.projects ?? [],
    sessions: fakeThreads().flatMap((thread) =>
      thread.cosmos === undefined ? [] : [{ t3ThreadId: thread.id, ...thread.cosmos }],
    ),
  }),
  reach: async (role) => cosmosRoleReach(console?.roles ?? [], role),
  note: (input) => Effect.runPromise(answerOperatorInput(input)),
});

let installed = false;

/**
 * Answers `cosmos.operatorInput` and serves the sessions for the World. The RPC answer is set once
 * per frame, since it survives preset switches; the source follows the preset's console.
 */
export function installCosmosWorld(console: CosmosConsoleConfig | undefined): void {
  installCosmosSessionsSource(worldSessionsSource(console));
  if (installed) return;
  installed = true;
  answerRpc(WS_METHODS.cosmosOperatorInput, answerOperatorInput as (input: never) => unknown);
}
