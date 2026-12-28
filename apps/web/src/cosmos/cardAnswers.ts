/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card answers are intentionally authored in Ukrainian */
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  shouldRetryThreadOutboxDelivery,
  threadOutboxRetryDelayMs,
} from "@t3tools/client-runtime/state/thread-outbox";
import { CommandId, type MessageId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { toastManager } from "../components/ui/toast";
import { clearOuiDrafts, readOuiDrafts, writeOuiDrafts } from "../lib/ouiDrafts";
import { newMessageId, randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { threadEnvironment } from "../state/threads";
import { threadTriagePermitted } from "../state/use-orchestration-command";
import { type CardImage, dropCardImages, putCardImages, readCardImages } from "./cardImages";
import {
  failedAnswersAtom,
  openCardStack,
  type StackItem,
  unconfirmedCardKeysAtom,
} from "./cardStack";
import {
  type DecisionDraft,
  decisionDraftsAtom,
  dispatchedDecisionKeysAtom,
  markDecisionDispatched,
  unmarkDecisionDispatched,
  updateDecisionDraft,
} from "./cosmosDecisions";

/**
 * An answer of a card. The reader goes on at once, so the answer stays on the device until its
 * server has it, through a lost connection and a restart. The server takes a command id only once.
 */
export interface CardAnswer {
  readonly key: string;
  readonly environmentId: StackItem["environmentId"];
  readonly threadId: StackItem["threadId"];
  readonly label: string;
  readonly imagesKey: string;
  readonly imageCount: number;
  readonly text: string;
  readonly turn: Pick<
    StartThreadTurnInput,
    "modelSelection" | "runtimeMode" | "interactionMode" | "dispatchMode"
  >;
  readonly commandId: CommandId;
  readonly messageId: MessageId;
  readonly answeredAt: number;
  /** What the reader had picked and typed, to fill the card again. */
  readonly pageDrafts: Readonly<Record<string, string>>;
  readonly plainDraft?: DecisionDraft | undefined;
  /** The server said no, or the images did not last through a restart. The card waits again. */
  readonly failed?: "refused" | "images-lost";
}

const PREFIX = "t3:card-answer:";
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** The page that sent the answer has left by then, so it cannot clear the draft that comes back. */
const RETURN_DELAY_MS = 250;
/** Longer than a busy server needs. After it the reader learns that the answer still waits. */
const QUIET_MS = 3_000;
/** An attempt itself waits up to 15 seconds for the connection. */
const MAX_RETRY_DELAY_MS = 4_000;

const DATABASE = "t3code:card-answers";
const IMAGES = "images";

async function withImages<A>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A>,
): Promise<A> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.addEventListener("upgradeneeded", () => open.result.createObjectStore(IMAGES));
    open.addEventListener("error", () => reject(open.error));
    open.addEventListener("success", () => resolve(open.result));
  });
  try {
    return await new Promise<A>((resolve, reject) => {
      const transaction = database.transaction(IMAGES, mode);
      const request = use(transaction.objectStore(IMAGES));
      transaction.addEventListener("complete", () => resolve(request.result));
      transaction.addEventListener("abort", () => reject(transaction.error));
    });
  } finally {
    database.close();
  }
}
const loadImages = (key: string) =>
  withImages<readonly CardImage[] | undefined>("readonly", (store) => store.get(key)).then(
    (images) => images ?? [],
    () => [],
  );

function keep(answer: CardAnswer) {
  try {
    window.localStorage.setItem(PREFIX + answer.messageId, JSON.stringify(answer));
  } catch {}
}
function forget(answer: Pick<CardAnswer, "messageId" | "imageCount">) {
  try {
    window.localStorage.removeItem(PREFIX + answer.messageId);
  } catch {}
  if (answer.imageCount > 0)
    withImages("readwrite", (store) => store.delete(answer.messageId)).catch(() => {});
}

function readKept(): CardAnswer[] {
  const kept: CardAnswer[] = [];
  let names: string[] = [];
  try {
    names = Object.keys(window.localStorage).filter((name) => name.startsWith(PREFIX));
  } catch {}
  for (const name of names) {
    try {
      const answer = JSON.parse(window.localStorage.getItem(name) ?? "") as CardAnswer;
      if (Date.now() - answer.answeredAt > KEEP_MS) forget(answer);
      else kept.push(answer);
    } catch {}
  }
  return kept;
}

const kept = readKept();
let interrupted = kept.filter((answer) => answer.failed === undefined);
/** Answers that still wait for their server. They go out by themselves. */
export const waitingAnswersAtom = Atom.make<readonly CardAnswer[]>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-answers-waiting"),
);
for (const answer of kept) {
  if (answer.failed === undefined) {
    setUnconfirmed(answer.key, true);
    markDecisionDispatched(answer.key);
  } else {
    setFailed(answer.key, answer);
    const { plainDraft } = answer;
    if (plainDraft) updateDecisionDraft(answer.key, () => plainDraft);
    if (answer.imageCount > 0)
      void loadImages(answer.messageId).then((images) => putCardImages(answer.imagesKey, images));
  }
}

function setUnconfirmed(key: string, on: boolean) {
  appAtomRegistry.update(unconfirmedCardKeysAtom, (current) => {
    const next = new Set(current);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  });
}

function setFailed(key: string, answer: CardAnswer | null) {
  appAtomRegistry.update(failedAnswersAtom, (current) => {
    if (answer === null && !current.has(key)) return current;
    const next = new Map(current);
    if (answer === null) next.delete(key);
    else next.set(key, answer);
    return next;
  });
}

type SendAttempt = (
  answer: CardAnswer,
  images: readonly CardImage[],
) => Promise<"sent" | "again" | "refused">;

const sendToServer: SendAttempt = async (answer, images) => {
  const { environmentId, threadId, messageId, commandId, text, turn } = answer;
  if (!threadTriagePermitted(environmentId)) return "refused";
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId,
      input: {
        ...turn,
        commandId,
        threadId,
        message: { messageId, role: "user", text, attachments: images },
        waitForSession: true,
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") return "sent";
  return isAtomCommandInterrupted(result) ||
    shouldRetryThreadOutboxDelivery(squashAtomCommandFailure(result))
    ? "again"
    : "refused";
};

async function deliver(
  answer: CardAnswer,
  images: readonly CardImage[],
  send: SendAttempt = sendToServer,
) {
  let failed: CardAnswer["failed"] = images.length < answer.imageCount ? "images-lost" : undefined;
  const sign = setTimeout(
    () => appAtomRegistry.update(waitingAnswersAtom, (all) => [...all, answer]),
    QUIET_MS,
  );
  for (let attempts = 1; failed === undefined; attempts += 1) {
    const outcome = await send(answer, images);
    if (outcome === "sent") break;
    if (outcome === "refused") failed = outcome;
    else {
      const wait = Math.min(threadOutboxRetryDelayMs(attempts), MAX_RETRY_DELAY_MS);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  clearTimeout(sign);
  appAtomRegistry.update(waitingAnswersAtom, (all) => all.filter((it) => it !== answer));
  if (failed === undefined) {
    setUnconfirmed(answer.key, false);
    forget(answer);
    dropCardImages(answer.imagesKey, images);
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, RETURN_DELAY_MS));
  const back: CardAnswer = { ...answer, failed };
  keep(back);
  writeOuiDrafts(answer.pageDrafts);
  const { plainDraft } = answer;
  if (plainDraft) updateDecisionDraft(answer.key, () => plainDraft);
  putCardImages(answer.imagesKey, images);
  setFailed(answer.key, back);
  setUnconfirmed(answer.key, false);
  unmarkDecisionDispatched(answer.key);
  toastManager.add({
    type: "error",
    title: `Відповідь у «${answer.label}» не дійшла`,
    description: "Картка знову чекає, твоя відповідь у ній.",
    actionProps: { children: "Показати", onClick: () => openCardStack(answer.key) },
  });
}

export const isCardAnswered = (key: string) =>
  appAtomRegistry.get(dispatchedDecisionKeysAtom).has(key);

/** Takes the card off the stack at once and sends its answer in the background. */
export function answerCard(
  item: Pick<StackItem, "key" | "environmentId" | "threadId" | "label" | "cardId">,
  text: string,
  turn: CardAnswer["turn"],
  send?: SendAttempt,
) {
  const imagesKey = item.cardId ?? item.key;
  const images = readCardImages(imagesKey);
  const answer: CardAnswer = {
    key: item.key,
    environmentId: item.environmentId,
    threadId: item.threadId,
    label: item.label,
    imagesKey,
    imageCount: images.length,
    text,
    turn,
    commandId: CommandId.make(randomUUID()),
    messageId: newMessageId(),
    answeredAt: Date.now(),
    pageDrafts: item.cardId === null ? {} : readOuiDrafts(item, text),
    plainDraft: appAtomRegistry.get(decisionDraftsAtom).get(item.key),
  };
  keep(answer);
  if (images.length > 0)
    withImages("readwrite", (store) => store.put(images, answer.messageId)).catch(() => {});
  if (item.cardId !== null) clearOuiDrafts(item, text);
  const before = appAtomRegistry.get(failedAnswersAtom).get(item.key);
  if (before) forget(before);
  setUnconfirmed(item.key, true);
  setFailed(item.key, null);
  markDecisionDispatched(item.key);
  void deliver(answer, images, send);
}

/** Sends the answers that an earlier run of the app left on the way. */
export function resumeAnswers() {
  const left = interrupted;
  interrupted = [];
  for (const answer of left)
    void (answer.imageCount > 0 ? loadImages(answer.messageId) : Promise.resolve([])).then(
      (images) => deliver(answer, images),
    );
}
