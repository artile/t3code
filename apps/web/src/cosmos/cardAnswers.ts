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

import { syncCardState } from "./cardSync";
import { toastManager } from "../components/ui/toast";
import { clearOuiDrafts, readOuiDrafts, writeOuiDrafts } from "../lib/ouiDrafts";
import { newMessageId, randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { threadEnvironment } from "../state/threads";
import { threadTriagePermitted } from "../state/use-orchestration-command";
import {
  attachmentFallbackText,
  type CardSendAttachment,
  dropCardImages,
  putCardImages,
  readCardImages,
} from "./cardImages";
import {
  failedAnswersAtom,
  failedMessagesAtom,
  openCardStack,
  openOptimus,
  OPTIMUS_KEY,
  optimusTextAtom,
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
 * An answer of a card, or a message to Optimus. The reader goes on at once, so the answer stays on the device until its
 * server has it, through a lost connection and a restart. The server takes a command id only once.
 */
export interface CardAnswer {
  readonly key: string;
  readonly hubCardId?: string | undefined;
  /** Typed in the field for Optimus, so there is no card to bring back. */
  readonly toOptimus?: true;
  readonly environmentId: StackItem["environmentId"];
  readonly threadId: StackItem["threadId"];
  readonly label: string;
  readonly imagesKey: string;
  readonly imageCount: number;
  readonly text: string;
  /** A page wrote the text and signed it. */
  readonly fromPage?: boolean;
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
  /** Sent as a revised decision on an already closed card, so failure leaves it closed. */
  readonly revision?: true;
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
  withImages<readonly CardSendAttachment[] | undefined>("readonly", (store) => store.get(key)).then(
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
kept.sort((a, b) => a.answeredAt - b.answeredAt);
let interrupted = kept.filter((answer) => answer.failed === undefined);
/** Answers that still wait for their server. They go out by themselves. */
export const waitingAnswersAtom = Atom.make<readonly CardAnswer[]>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-answers-waiting"),
);
for (const answer of kept) {
  if (answer.toOptimus) {
    if (answer.failed !== undefined) returnMessage(answer);
  } else if (answer.failed === undefined) {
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
  images: readonly CardSendAttachment[],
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
        // An answer that an earlier version kept has no word of it.
        ...((answer.fromPage ?? !answer.toOptimus) ? { answersPage: true } : {}),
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

/** The last delivery to each thread. The next one waits for it, so messages keep their order. */
const lastInThread = new Map<string, Promise<void>>();

function deliver(
  answer: CardAnswer,
  images: readonly CardSendAttachment[] | Promise<readonly CardSendAttachment[]>,
  send: SendAttempt = sendToServer,
) {
  const thread = `${answer.environmentId}:${answer.threadId}`;
  const sign = setTimeout(
    () => appAtomRegistry.update(waitingAnswersAtom, (all) => [...all, answer]),
    QUIET_MS,
  );
  const before = lastInThread.get(thread) ?? Promise.resolve();
  const done = before
    .then(async () => attempt(answer, await images, send))
    .then(async (failed) => {
      clearTimeout(sign);
      appAtomRegistry.update(waitingAnswersAtom, (all) => all.filter((it) => it !== answer));
      if (failed === undefined) arrived(answer, await images);
      else await bringBack({ ...answer, failed }, await images);
    })
    .catch((error: unknown) => console.error("Card answer", error))
    .finally(() => {
      if (lastInThread.get(thread) === done) lastInThread.delete(thread);
    });
  lastInThread.set(thread, done);
}

async function attempt(
  answer: CardAnswer,
  images: readonly CardSendAttachment[],
  send: SendAttempt,
): Promise<CardAnswer["failed"]> {
  if (images.length < answer.imageCount) return "images-lost";
  for (let attempts = 1; ; attempts += 1) {
    const outcome = await send(answer, images);
    if (outcome === "sent") return undefined;
    if (outcome === "refused") return outcome;
    const wait = Math.min(threadOutboxRetryDelayMs(attempts), MAX_RETRY_DELAY_MS);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

function arrived(answer: CardAnswer, images: readonly CardSendAttachment[]) {
  forget(answer);
  if (answer.toOptimus) return;
  if (answer.hubCardId) syncCardState(answer, "answered");
  setUnconfirmed(answer.key, false);
  dropCardImages(answer.imagesKey, images);
}

async function bringBack(back: CardAnswer, images: readonly CardSendAttachment[]) {
  if (back.toOptimus) {
    keep(back);
    returnMessage(back, images);
    toastManager.add({
      type: "error",
      title: "Повідомлення для Optimus не дійшло",
      actionProps: { children: "Показати", onClick: openOptimus },
    });
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, RETURN_DELAY_MS));
  keep(back);
  writeOuiDrafts(back.pageDrafts);
  const { plainDraft } = back;
  if (plainDraft) updateDecisionDraft(back.key, () => plainDraft);
  putCardImages(back.imagesKey, images);
  setFailed(back.key, back);
  setUnconfirmed(back.key, false);
  if (back.revision !== true) unmarkDecisionDispatched(back.key);
  toastManager.add({
    type: "error",
    title: `Відповідь у «${back.label}» не дійшла`,
    description: "Картка знову чекає, твоя відповідь у ній.",
    actionProps: { children: "Показати", onClick: () => openCardStack(back.key) },
  });
}

function returnMessage(back: CardAnswer, images?: readonly CardSendAttachment[]) {
  appAtomRegistry.update(failedMessagesAtom, ({ inField, next }) => ({
    inField,
    next: [...next, back],
  }));
  fillField(images);
}

/** Puts the first message that did not arrive back into the field, if the reader left it empty. */
function fillField(images?: readonly CardSendAttachment[]) {
  const { inField, next } = appAtomRegistry.get(failedMessagesAtom);
  const [back, ...rest] = next;
  if (inField !== null || back === undefined) return;
  if (appAtomRegistry.get(optimusTextAtom) !== "" || readCardImages(OPTIMUS_KEY).length > 0) return;
  appAtomRegistry.set(failedMessagesAtom, { inField: back, next: rest });
  // The text has the tokens of its images, so it goes first: images without a token get a new one.
  appAtomRegistry.set(
    optimusTextAtom,
    back.text === "Дивись зображення." || back.text === "Дивись вкладення." ? "" : back.text,
  );
  if (images !== undefined && rest.length === 0) putCardImages(OPTIMUS_KEY, images);
  else if (back.imageCount > 0)
    void loadImages(back.messageId).then((stored) => {
      if (appAtomRegistry.get(failedMessagesAtom).inField === back)
        putCardImages(OPTIMUS_KEY, stored);
    });
}

/** The reader sends the message in the field or throws it away: what did not arrive is settled. */
function leaveField() {
  const { inField, next } = appAtomRegistry.get(failedMessagesAtom);
  if (inField === null) return;
  forget(inField);
  appAtomRegistry.set(failedMessagesAtom, { inField: null, next });
}

export function writeOptimusText(text: string) {
  appAtomRegistry.set(optimusTextAtom, text);
  if (text !== "") return;
  leaveField();
  // The images of the tokens that the reader took out leave right after the text.
  queueMicrotask(() => fillField());
}

export const isCardAnswered = (key: string) =>
  appAtomRegistry.get(dispatchedDecisionKeysAtom).has(key);

/**
 * An answer to a page that its agent has replaced with another question. The server closes the card
 * whose exact name signs an answer, so the changed signature leaves the new question open.
 */
const signForEarlier = (text: string, title: string) =>
  text.replace(
    /— зі сторінки \S.*\s*$/,
    (signature) => `${signature.trimEnd()} (попередня версія: «${title.replace(/\s+/g, " ")}»)`,
  );

/** Takes the card off the stack at once and sends its answer in the background. */
export function answerCard(
  item: Pick<StackItem, "key" | "environmentId" | "threadId" | "label" | "cardId" | "hubCardId">,
  text: string,
  turn: CardAnswer["turn"],
  send?: SendAttempt,
  /** Its title, if the card asks no more what the reader answers. */
  earlierTitle?: string,
) {
  const imagesKey = item.cardId ?? item.key;
  const images = readCardImages(imagesKey);
  const answer: CardAnswer = {
    key: item.key,
    hubCardId: item.hubCardId,
    environmentId: item.environmentId,
    threadId: item.threadId,
    label: item.label,
    imagesKey,
    imageCount: images.length,
    text: earlierTitle === undefined ? text : signForEarlier(text, earlierTitle),
    fromPage: item.cardId !== null,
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
  deliver(answer, images, send);
}

/** Empties the field for Optimus at once and sends the message in the background. */
export function sendToOptimus(
  thread: Pick<StackItem, "environmentId" | "threadId">,
  turn: CardAnswer["turn"],
  send?: SendAttempt,
) {
  const images = readCardImages(OPTIMUS_KEY);
  const messageId = newMessageId();
  const message: CardAnswer = {
    key: `${OPTIMUS_KEY}:${messageId}`,
    toOptimus: true,
    environmentId: thread.environmentId,
    threadId: thread.threadId,
    label: "Optimus",
    imagesKey: OPTIMUS_KEY,
    imageCount: images.length,
    text: appAtomRegistry.get(optimusTextAtom).trim() || attachmentFallbackText(images),
    turn,
    commandId: CommandId.make(randomUUID()),
    messageId,
    answeredAt: Date.now(),
    pageDrafts: {},
  };
  keep(message);
  if (images.length > 0)
    withImages("readwrite", (store) => store.put(images, messageId)).catch(() => {});
  leaveField();
  // The text goes first, else the images would take their tokens out of it.
  appAtomRegistry.set(optimusTextAtom, "");
  dropCardImages(OPTIMUS_KEY, images);
  deliver(message, images, send);
  fillField();
}

/** Sends the answers that an earlier run of the app left on the way. */
export function resumeAnswers() {
  const left = interrupted;
  interrupted = [];
  for (const answer of left)
    deliver(answer, answer.imageCount > 0 ? loadImages(answer.messageId) : []);
}

/**
 * Sends a revised decision for an already closed card into the same source thread as a new user
 * message from the web client (`creationSource: "web"`). When a newer waiting card shares the same
 * name, `earlierTitle` alters the signature so the server keeps the newer waiting card open.
 */
export function reviseCardAnswer(
  item: Pick<StackItem, "key" | "environmentId" | "threadId" | "label" | "cardId">,
  text: string,
  turn: CardAnswer["turn"],
  send?: SendAttempt,
  earlierTitle?: string,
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
    text: earlierTitle === undefined ? text : signForEarlier(text, earlierTitle),
    fromPage: item.cardId !== null,
    turn,
    commandId: CommandId.make(randomUUID()),
    messageId: newMessageId(),
    answeredAt: Date.now(),
    pageDrafts: item.cardId === null ? {} : readOuiDrafts(item, text),
    plainDraft: appAtomRegistry.get(decisionDraftsAtom).get(item.key),
    revision: true,
  };
  keep(answer);
  if (images.length > 0)
    withImages("readwrite", (store) => store.put(images, answer.messageId)).catch(() => {});
  if (item.cardId !== null) clearOuiDrafts(item, text);
  const before = appAtomRegistry.get(failedAnswersAtom).get(item.key);
  if (before) forget(before);
  setUnconfirmed(item.key, true);
  setFailed(item.key, null);
  deliver(answer, images, send);
}
