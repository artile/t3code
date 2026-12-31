// oxlint-disable effecttsgo/node-builtin-import -- plain Node code of the desk's Promise side
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";

import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import type { SyncCardState } from "@t3tools/contracts/cosmosConsole";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { signedByPage, signsForOtherCard } from "@t3tools/shared/cardSignature";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { settlesThread, type StackItem } from "../../../../apps/web/src/cosmos/cardStack.ts";
import {
  bringBackKey,
  isThreadSettled,
  markCardDone,
  markDecisionDispatched,
  unmarkCardDone,
  unmarkDecisionDispatched,
} from "../../../../apps/web/src/cosmos/cosmosDecisions.ts";
import {
  respondToThreadApproval,
  respondToThreadUserInput,
  settleThread,
  snoozeThread,
  startThreadTurn,
  type StartThreadTurnInput,
  unsettleThread,
  unsnoozeThread,
  visitThread,
} from "../../../../packages/client-runtime/src/operations/commands.ts";
import { isIndefiniteSnooze } from "../../../../packages/client-runtime/src/state/threadSettled.ts";
import { isFrontThreadPinOrderKey } from "@t3tools/shared/pinOrderKey";
import type {
  ActionResult,
  AnswerInput,
  BridgeConfig,
  CardUpdate,
  DeskAttachment,
  ReopenCardInput,
  ReplyThreadInput,
  SendInput,
  UploadFileInput,
  UploadFileResult,
} from "../shared/protocol.ts";
import {
  canSnoozeCardThread,
  type CardRequest,
  hasRequest,
  isUserOnlyRequestCard,
  type PlainAnswer,
  plainAnswer,
  readRequest,
  readSnoozedItems,
  readStack,
  readThreadShell,
  requestIdOf,
} from "./cards.ts";
import { type Host, type Hosts, offline, type Reach } from "./host.ts";
import { requestGuarded } from "./machine.ts";

const REMEMBERED_REQUESTS = 500;
const GONE: ActionResult = {
  ok: false,
  reason: "gone",
  message: "Ця картка вже не чекає: на неї відповіли або її закрили в іншому місці.",
};
const refused = (message: string): ActionResult => ({ ok: false, reason: "refused", message });

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** T3 takes a command id once, so a repeated request must come to the same ids. */
function idsOf(requestId: string) {
  const id = requestId.toLowerCase();
  const hash = NodeCrypto.createHash("sha256").update(`message:${id}`).digest("hex");
  const uuid = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join("-");
  return { commandId: CommandId.make(id), messageId: MessageId.make(uuid) };
}
type Ids = ReturnType<typeof idsOf>;

const IMAGES_ONLY = "Дивись зображення.";
const FILES_ONLY = "Дивись вкладення.";

const attachmentFallbackText = (attachments?: readonly DeskAttachment[]) =>
  attachments?.some((item) => item.type === "file") ? FILES_ONLY : IMAGES_ONLY;

async function streamUploadToT3(
  url: URL,
  mimeType: string,
  sizeBytes: number,
  body: AsyncIterable<Buffer | Uint8Array>,
): Promise<{ readonly status: number; readonly detail: string }> {
  const transport = url.protocol === "https:" ? NodeHttps : NodeHttp;
  return await new Promise((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": mimeType,
          "Content-Length": String(sizeBytes),
        },
        timeout: 300_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          if (chunks.length < 16) chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            detail: Buffer.concat(chunks).toString("utf8").trim().slice(0, 300),
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Upload timed out")));
    req.on("error", reject);

    void (async () => {
      let sent = 0;
      try {
        for await (const chunk of body) {
          if (req.destroyed) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          sent += buf.length;
          if (sent > sizeBytes) {
            req.destroy(new Error("Upload exceeded declared Content-Length"));
            return;
          }
          if (!req.write(buf)) {
            await new Promise<void>((resume, fail) => {
              req.once("drain", resume);
              req.once("error", fail);
              req.once("close", resume);
            });
          }
        }
        if (!req.destroyed) req.end();
      } catch (error) {
        req.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
}

/** The turn that CardStackOverlay.tsx starts for an answer and for a message to Optimus. */
const turnOf = (
  source: Pick<StackItem["thread"], "modelSelection" | "runtimeMode" | "interactionMode">,
  threadId: ThreadId,
  text: string,
  { commandId, messageId }: Ids,
  attachments: readonly DeskAttachment[] = [],
  options?: { readonly answersPage?: boolean },
): StartThreadTurnInput => ({
  modelSelection: source.modelSelection,
  runtimeMode: source.runtimeMode,
  interactionMode: source.interactionMode,
  commandId,
  threadId,
  message: {
    messageId,
    role: "user",
    text,
    attachments: attachments.map((attachment) =>
      attachment.type === "file"
        ? {
            type: "file" as const,
            id: ChatAttachmentId.make(attachment.id),
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
          }
        : {
            type: "image" as const,
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
            dataUrl: attachment.dataUrl,
          },
    ),
  },
  ...(options?.answersPage ? { answersPage: true } : {}),
  waitForSession: true,
});

function plainCommand(
  item: StackItem,
  answer: Exclude<PlainAnswer, { readonly type: "incomplete" }>,
  ids: Ids,
  attachments?: readonly DeskAttachment[],
) {
  const target = { commandId: ids.commandId, threadId: item.threadId };
  if (answer.type === "message")
    return startThreadTurn(turnOf(item.thread, item.threadId, answer.text, ids, attachments));
  if (answer.type === "input")
    return respondToThreadUserInput({
      ...target,
      requestId: answer.requestId,
      answers: answer.answers,
    });
  return respondToThreadApproval({
    ...target,
    requestId: answer.requestId,
    decision: answer.decision,
    ...(answer.feedback === undefined ? {} : { feedback: answer.feedback }),
  });
}

const toEpochMs = (value: DateTime.Utc | string | null | undefined): number | null => {
  if (value == null) return null;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return DateTime.toEpochMillis(value);
};

function isRawThreadSettled(raw: NonNullable<Host["shells"]>["threads"][number]): boolean {
  if (raw.settledOverride === "settled") return true;
  if (raw.settledOverride === "active") return false;
  const settledMs = toEpochMs(raw.settledAt);
  if (settledMs === null) return false;
  const unsettledMs = toEpochMs(raw.unsettledAt);
  return unsettledMs === null || settledMs >= unsettledMs;
}

type Send = () => Promise<ActionResult>;
/** Top-level factory so V8 never captures `once()`'s `prepare` closure (or image payloads). */
const resolved =
  (result: ActionResult): Send =>
  () =>
    Promise.resolve(result);

export function makeActions(input: {
  readonly hosts: Hosts;
  readonly reach: Reach;
  readonly optimus: BridgeConfig["optimus"];
  /** Puts the newest shells under the stack, for a look at the card as it is now. */
  readonly refresh: () => void;
  readonly onChange: () => void;
  readonly optimusThread: () =>
    | Pick<StackItem["thread"], "modelSelection" | "runtimeMode" | "interactionMode">
    | undefined;
  readonly recentThread?: (
    environmentId: string,
    threadId: string,
  ) => Pick<StackItem["thread"], "modelSelection" | "runtimeMode" | "interactionMode"> | undefined;
}) {
  const { hosts, reach, refresh, onChange } = input;
  const hostOf = (key: string) => hosts.get(key.slice(0, key.indexOf(":")));
  const loadRequest = async (host: Host, item: StackItem): Promise<CardRequest> =>
    readRequest(item, (await reach.readThread(host, item.threadId)).projection);

  const attempts = new Map<string, Send>();
  /** One request is one command: a repeat gets the first result, or sends the same command again. */
  async function once(
    requestId: string,
    prepare: () => Promise<ActionResult | Send>,
  ): Promise<ActionResult> {
    if (!UUID.test(requestId)) return refused("Запит без правильного номера.");
    const known = attempts.get(requestId);
    if (known !== undefined) return known();
    let send: Send | undefined;
    let running: Promise<ActionResult> | undefined;
    const attempt = async () => {
      if (send === undefined) {
        const prepared = await prepare();
        if (typeof prepared !== "function") return prepared;
        send = prepared;
      }
      return send();
    };
    const settle = (result: ActionResult | null) => {
      if (result?.ok) {
        send = undefined;
        running = undefined;
        attempts.set(requestId, resolved(result));
        return;
      }
      running = undefined;
      // T3 may have taken a command whose reply got lost. Any other failure starts anew.
      if (send === undefined || result?.reason !== "offline") attempts.delete(requestId);
    };
    const go = () => {
      if (running === undefined) {
        running = attempt();
        running.then(settle, () => settle(null));
      }
      return running;
    };
    attempts.set(requestId, go);
    const oldest = attempts.keys().next().value;
    if (attempts.size > REMEMBERED_REQUESTS && oldest !== undefined) attempts.delete(oldest);
    return go();
  }

  async function prepareAnswer({ requestId, key, text, picks, attachments }: AnswerInput) {
    const host = hostOf(key);
    if (host === undefined) return GONE;
    if (host.problem !== null) return offline(host.machine.label);
    refresh();
    const { waiting, aside } = readStack();
    const item = [...waiting, ...aside, ...readSnoozedItems()].find(
      (candidate) => candidate.key === key,
    );
    if (item === undefined) return GONE;
    const ids = idsOf(requestId);
    const hasImages = (attachments?.length ?? 0) > 0;
    let command: ReturnType<typeof plainCommand>;
    if (item.cardId !== null) {
      if (text.trim() === "" && !hasImages) return refused("Відповідь порожня.");
      const body = text.trim() || attachmentFallbackText(attachments);
      const page = { attachmentId: item.cardId, cardName: item.name };
      const knownCards = { waiting: item.thread.source?.waitingCards, shown: [] };
      if (signsForOtherCard(body, page, knownCards)) {
        return refused("Ця картка не може підписатися за іншу картку.");
      }
      const signedBody = signedByPage(body, page, knownCards);
      command = startThreadTurn(
        turnOf(item.thread, item.threadId, signedBody, ids, attachments, { answersPage: true }),
      );
    } else {
      if (isUserOnlyRequestCard(item)) {
        return refused("Цей запит можна заповнити лише в треді T3 Code.");
      }
      // Read again: another device may have answered it a moment ago.
      const request = hasRequest(item)
        ? await loadRequest(host, item).catch(() => null)
        : ({ type: "none" } as const);
      if (request === null) return offline(host.machine.label);
      if (request.type === "gone") return GONE;
      const answer = plainAnswer(item, request, {
        text,
        ...(picks === undefined ? {} : { picks }),
      });
      if (answer.type === "incomplete") return refused(answer.message);
      command = plainCommand(item, answer, ids, attachments);
    }
    return async () => {
      markDecisionDispatched(key);
      onChange();
      const result = await reach.operate(host, command);
      if (result.ok) {
        pendingReopened.get(threadKeyOf(host, item.threadId))?.delete(key);
        await sync(host, item, { action: "answered" });
        return result;
      }
      unmarkDecisionDispatched(key);
      onChange();
      if (result.reason !== "refused" || requestIdOf(item) === null) return result;
      const now = await loadRequest(host, item).catch(() => null);
      return now?.type === "gone" ? GONE : result;
    };
  }

  const threadOps = new Map<string, Promise<unknown>>();
  const threadConfirmed = new Map<string, Map<string, "open" | "closed">>();
  const pendingReopened = new Map<string, Map<string, string>>();
  const recentlySettledThreads = new Set<string>();
  const threadKeyOf = (host: Host, threadId: ThreadId) =>
    `${host.machine.environmentId}:${threadId}`;

  function hasPendingReopened(threadKey: string, liveThread: StackItem["thread"]): boolean {
    const entries = pendingReopened.get(threadKey);
    if (entries === undefined) return false;
    const waitingCards = liveThread.source?.waitingCards;
    for (const [cardKey, cardId] of entries) {
      if (waitingCards?.some((card) => card.id === cardId)) entries.delete(cardKey);
    }
    if (entries.size === 0) {
      pendingReopened.delete(threadKey);
      return false;
    }
    return true;
  }

  function seedConfirmedState(threadKey: string, cardKey: string, initial: "open" | "closed") {
    let confirmed = threadConfirmed.get(threadKey);
    if (confirmed === undefined) {
      confirmed = new Map();
      threadConfirmed.set(threadKey, confirmed);
    }
    if (!confirmed.has(cardKey)) confirmed.set(cardKey, initial);
    return confirmed;
  }

  function enqueueThreadOp<T>(
    threadKey: string,
    task: (ctx: {
      readonly isTail: () => boolean;
      readonly confirmed: Map<string, "open" | "closed">;
    }) => Promise<T>,
  ): Promise<T> {
    const confirmed = threadConfirmed.get(threadKey) ?? new Map<string, "open" | "closed">();
    threadConfirmed.set(threadKey, confirmed);
    const prev = threadOps.get(threadKey) ?? Promise.resolve();
    const isTail = (): boolean => threadOps.get(threadKey) === next;
    const next: Promise<T> = prev
      .then(
        () => task({ isTail, confirmed }),
        () => task({ isTail, confirmed }),
      )
      .finally(() => {
        if (threadOps.get(threadKey) === next) {
          threadOps.delete(threadKey);
          threadConfirmed.delete(threadKey);
        }
      });
    threadOps.set(threadKey, next);
    return next;
  }

  async function maybeSettleThread(
    host: Host,
    item: StackItem,
    threadKey: string,
    isTail: () => boolean,
    confirmed: ReadonlyMap<string, "open" | "closed">,
  ): Promise<ActionResult> {
    if (!isTail()) return { ok: true };
    for (const state of confirmed.values()) {
      if (state === "open") return { ok: true };
    }
    refresh();
    const liveThread = readThreadShell(host.machine.environmentId, item.threadId) ?? item.thread;
    if (hasPendingReopened(threadKey, liveThread)) return { ok: true };
    if (isThreadSettled(liveThread)) return { ok: true };
    const { waiting, aside } = readStack();
    if (!settlesThread({ ...item, thread: liveThread }, { waiting, aside })) return { ok: true };
    const settled = await reach.operate(host, settleThread({ threadId: item.threadId }));
    if (settled.ok) recentlySettledThreads.add(threadKey);
    return settled;
  }

  async function done(key: string): Promise<ActionResult> {
    const host = hostOf(key);
    if (host === undefined) return GONE;
    if (host.problem !== null) return offline(host.machine.label);
    refresh();
    const { waiting, aside } = readStack();
    const item = [...waiting, ...aside, ...readSnoozedItems()].find(
      (candidate) => candidate.key === key,
    );
    if (item === undefined || isThreadSettled(item.thread)) return GONE;
    const { threadId, cardId } = item;
    const threadKey = threadKeyOf(host, threadId);
    rememberPage(item);
    markCardDone(key);
    onChange();
    seedConfirmedState(threadKey, key, "open");
    return enqueueThreadOp(threadKey, async ({ isTail, confirmed }) => {
      if (cardId !== null && confirmed.get(key) !== "closed") {
        const closed = await reach.operate(
          host,
          visitThread({ threadId, visitedAt: item.createdAt, closeCards: [cardId] }),
        );
        if (!closed.ok) {
          unmarkCardDone(key);
          onChange();
          return closed;
        }
      }
      confirmed.set(key, "closed");
      pendingReopened.get(threadKey)?.delete(key);
      const [settled] = await Promise.all([
        maybeSettleThread(host, item, threadKey, isTail, confirmed),
        sync(host, item, { action: "dismissed" }),
      ]);
      return settled.ok
        ? settled
        : {
            ...settled,
            message: `Картку закрито, а тред «${item.label}» ні. ${settled.message}`,
          };
    });
  }

  type Page = Pick<StackItem, "threadId" | "createdAt" | "hubCardId"> & {
    cardId: string;
    item: StackItem;
  };
  const recent = new Map<string, Page>();
  function rememberPage(item: StackItem) {
    const { key, cardId, hubCardId, threadId, createdAt } = item;
    if (!cardId) return;
    recent.set(key, { cardId, hubCardId, threadId, createdAt, item });
    if (recent.size > 512) recent.delete(recent.keys().next().value!);
  }

  async function sync(
    host: Host,
    item: Pick<StackItem, "hubCardId">,
    update: Pick<SyncCardState, "action"> | Extract<CardUpdate, { readonly tierOverride: unknown }>,
  ): Promise<ActionResult> {
    const cardId = item.hubCardId;
    if (!cardId) return { ok: true };
    const command =
      "tierOverride" in update
        ? requestGuarded(WS_METHODS.setCardTierOverride, {
            cardId,
            tierOverride: update.tierOverride,
          })
        : requestGuarded(WS_METHODS.syncCardState, { cardId, action: update.action });
    const accepted = await reach
      .run(host, command.pipe(Effect.timeout("6 seconds")))
      .catch(() => false);
    return accepted ? { ok: true } : offline(host.machine.label);
  }

  async function updateCard(key: string, update: CardUpdate): Promise<ActionResult> {
    const host = hostOf(key);
    if (!host) return GONE;
    if (host.problem !== null) return offline(host.machine.label);
    refresh();
    const { waiting, aside } = readStack();
    const snoozedItems = readSnoozedItems();
    const item = [...waiting, ...aside, ...snoozedItems].find((card) => card.key === key);
    if ("action" in update && update.action === "snooze") {
      if (!item) return GONE;
      const wakeMs = Date.parse(update.snoozedUntil);
      const nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe());
      if (Number.isNaN(wakeMs) || wakeMs <= nowMs) {
        return refused("Обраний час уже минув. Обери інший час.");
      }
      if (canSnoozeCardThread(item.thread, DateTime.formatIso(DateTime.makeUnsafe(nowMs)))) {
        const snoozed = await reach.operate(
          host,
          snoozeThread({ threadId: item.threadId, snoozedUntil: update.snoozedUntil }),
        );
        if (!snoozed.ok) return snoozed;
        // Clear any prior Cosmohub `aside` so the card wakes straight back into `waiting` when `snoozedUntil` expires.
        if (item.hubCardId && item.status === "aside") {
          await sync(host, item, { action: "unaside" });
        }
        onChange();
        return { ok: true };
      }
      if (isIndefiniteSnooze(update.snoozedUntil)) {
        if (item.hubCardId) return sync(host, item, { action: "aside" });
        return { ok: true };
      }
      return refused(
        isFrontThreadPinOrderKey(item.thread.pinOrderKey)
          ? "Головний тред Optimus не можна відкласти за таймером. Обери «Безкінечно»."
          : "Цей тред зараз не можна відкласти за таймером.",
      );
    }
    if ("action" in update && update.action === "unsnooze") {
      if (!item) return GONE;
      if (item.thread.source?.snoozedUntil != null) {
        const woken = await reach.operate(
          host,
          unsnoozeThread({ threadId: item.threadId, reason: "user" }),
        );
        if (!woken.ok) return woken;
      }
      if (item.hubCardId && item.status === "aside") {
        const synced = await sync(host, item, { action: "unaside" });
        if (!synced.ok) return synced;
      }
      bringBackKey(key);
      onChange();
      return { ok: true };
    }
    if ("action" in update && update.action === "reopened") {
      if (item) return { ok: true };
      // Resolve the exact attachment and hub ID from a page this bridge actually served.
      const page = recent.get(key);
      if (!page) return GONE;
      const { threadId, cardId, createdAt } = page;
      const threadKey = threadKeyOf(host, threadId);
      seedConfirmedState(threadKey, key, "closed");
      return enqueueThreadOp(threadKey, async ({ isTail, confirmed }) => {
        if (confirmed.get(key) === "open") {
          unmarkCardDone(key);
          onChange();
          return { ok: true };
        }
        const result = await reach.operate(
          host,
          visitThread({ threadId, visitedAt: createdAt, reopenCards: [cardId] }),
        );
        if (!result.ok) {
          await maybeSettleThread(host, page.item, threadKey, isTail, confirmed);
          return result;
        }
        confirmed.set(key, "open");
        let reopenedForThread = pendingReopened.get(threadKey);
        if (reopenedForThread === undefined) {
          reopenedForThread = new Map();
          pendingReopened.set(threadKey, reopenedForThread);
        }
        reopenedForThread.set(key, cardId);
        unmarkCardDone(key);
        await sync(host, page, update);
        onChange();
        const wasRecentlySettled = recentlySettledThreads.delete(threadKey);
        return host.shells?.threads.find((t) => t.id === threadId)?.settledOverride === "settled" ||
          wasRecentlySettled
          ? reach.operate(host, unsettleThread({ threadId, reason: "user" }))
          : result;
      });
    }
    if (!item) return GONE;
    return sync(host, item, update);
  }

  async function reopen(reopenInput: ReopenCardInput): Promise<ActionResult> {
    const host = hosts.get(reopenInput.environmentId);
    if (host === undefined) return refused("Машини немає в налаштуваннях.");
    if (host.problem !== null) return offline(host.machine.label);
    refresh();
    const threadId = ThreadId.make(reopenInput.threadId);
    const key = `${reopenInput.environmentId}:${reopenInput.threadId}:${reopenInput.cardId}`;
    const threadKey = threadKeyOf(host, threadId);
    const page = recent.get(key);
    seedConfirmedState(threadKey, key, "closed");
    return enqueueThreadOp(threadKey, async ({ isTail, confirmed }) => {
      if (confirmed.get(key) === "open") {
        unmarkCardDone(key);
        unmarkDecisionDispatched(key);
        bringBackKey(key);
        onChange();
        return { ok: true };
      }
      const visited = await reach.operate(
        host,
        visitThread({
          threadId,
          visitedAt: reopenInput.visitedAt,
          reopenCards: [reopenInput.cardId],
        }),
      );
      if (!visited.ok) {
        if (page) await maybeSettleThread(host, page.item, threadKey, isTail, confirmed);
        return visited;
      }

      confirmed.set(key, "open");
      let reopenedForThread = pendingReopened.get(threadKey);
      if (reopenedForThread === undefined) {
        reopenedForThread = new Map();
        pendingReopened.set(threadKey, reopenedForThread);
      }
      reopenedForThread.set(key, reopenInput.cardId);
      unmarkCardDone(key);
      unmarkDecisionDispatched(key);
      bringBackKey(key);
      if (page) await sync(host, page, { action: "reopened" });
      onChange();

      const envThread = readThreadShell(host.machine.environmentId, threadId);
      const rawThread = host.shells?.threads.find((thread) => thread.id === threadId);
      const wasRecentlySettled = recentlySettledThreads.delete(threadKey);
      const settled =
        wasRecentlySettled ||
        (envThread !== undefined
          ? isThreadSettled(envThread)
          : rawThread !== undefined && isRawThreadSettled(rawThread));
      if (settled) {
        const unsettled = await reach.operate(host, unsettleThread({ threadId, reason: "user" }));
        if (!unsettled.ok) {
          return {
            ...unsettled,
            message: `Картку повернуто, а тред ні. ${unsettled.message}`,
          };
        }
      }
      return { ok: true };
    });
  }

  async function prepareMessage({ requestId, text, attachments }: SendInput) {
    const host = hosts.get(input.optimus.environmentId);
    if (host === undefined) return refused("Машини Optimus немає в налаштуваннях.");
    if (host.problem !== null) return offline(host.machine.label);
    const hasImages = (attachments?.length ?? 0) > 0;
    if (text.trim() === "" && !hasImages) return refused("Повідомлення порожнє.");
    const source = input.optimusThread();
    if (source === undefined) return refused("Тред Optimus не знайдено.");
    const threadId = ThreadId.make(input.optimus.threadId);
    const body = text.trim() || attachmentFallbackText(attachments);
    const turn = turnOf(source, threadId, body, idsOf(requestId), attachments);
    return () => reach.operate(host, startThreadTurn(turn));
  }

  async function prepareReplyThread({
    requestId,
    environmentId,
    threadId,
    text,
    attachments,
  }: ReplyThreadInput) {
    const host = hosts.get(environmentId);
    if (host === undefined) return refused("Машини немає в налаштуваннях.");
    if (host.problem !== null) return offline(host.machine.label);
    const hasImages = (attachments?.length ?? 0) > 0;
    if (text.trim() === "" && !hasImages) return refused("Відповідь порожня.");
    const liveThread = host.shells?.threads.find(({ id }) => id === threadId);
    const source = liveThread ?? input.recentThread?.(environmentId, threadId);
    if (source === undefined) return refused("Тред не знайдено.");
    const body = text.trim() || attachmentFallbackText(attachments);
    const knownCards = { waiting: liveThread?.waitingCards, shown: [] };
    if (signsForOtherCard(body, {}, knownCards)) {
      return refused("Ця картка не може підписатися за іншу картку.");
    }
    const turn = turnOf(source, ThreadId.make(threadId), body, idsOf(requestId), attachments);
    return () => reach.operate(host, startThreadTurn(turn));
  }

  async function uploadFile(upload: UploadFileInput): Promise<UploadFileResult> {
    const targetEnvId = upload.environmentId ?? input.optimus.environmentId;
    const host = hosts.get(targetEnvId);
    if (host === undefined) {
      return { ok: false, reason: "refused", message: "Машини немає в налаштуваннях." };
    }
    if (host.problem !== null) {
      return {
        ok: false,
        reason: "offline",
        message: `Немає зв'язку з ${host.machine.label}. Спробуй ще раз, коли він повернеться.`,
      };
    }
    let minted: { readonly attachmentId: string; readonly relativeUrl: string };
    try {
      minted = await reach.run(
        host,
        requestGuarded(WS_METHODS.attachmentsCreateUploadUrl, {
          type: "file",
          name: upload.name,
          mimeType: upload.mimeType,
          sizeBytes: upload.sizeBytes,
        }),
      );
    } catch (error) {
      const msg = error instanceof Error && error.message ? error.message : String(error);
      return {
        ok: false,
        reason: host.problem !== null ? "offline" : "refused",
        message: `Не вдалося підготувати завантаження в T3: ${msg}`,
      };
    }

    let uploadUrl: URL;
    try {
      uploadUrl = new URL(minted.relativeUrl, host.machine.httpBaseUrl);
    } catch {
      return { ok: false, reason: "refused", message: "Некоректна адреса завантаження T3." };
    }

    try {
      const response = await streamUploadToT3(
        uploadUrl,
        upload.mimeType,
        upload.sizeBytes,
        upload.body,
      );
      if (response.status >= 200 && response.status < 300) {
        return {
          ok: true,
          attachment: {
            type: "file",
            id: minted.attachmentId,
            name: upload.name,
            mimeType: upload.mimeType,
            sizeBytes: upload.sizeBytes,
          },
        };
      }
      await reach
        .run(
          host,
          requestGuarded(WS_METHODS.attachmentsDelete, { attachmentId: minted.attachmentId }),
        )
        .catch(() => undefined);
      return {
        ok: false,
        reason: response.status >= 500 ? "offline" : "refused",
        message: response.detail || `T3 відхилив файл (HTTP ${response.status}).`,
      };
    } catch (error) {
      await reach
        .run(
          host,
          requestGuarded(WS_METHODS.attachmentsDelete, { attachmentId: minted.attachmentId }),
        )
        .catch(() => undefined);
      const msg = error instanceof Error && error.message ? error.message : String(error);
      return {
        ok: false,
        reason: "offline",
        message: `Збій передачі файлу в T3: ${msg}`,
      };
    }
  }

  return {
    loadRequest,
    answer: (answer: AnswerInput) => once(answer.requestId, () => prepareAnswer(answer)),
    done,
    updateCard,
    reopen,
    rememberPage,
    send: (message: SendInput) => once(message.requestId, () => prepareMessage(message)),
    replyThread: (reply: ReplyThreadInput) =>
      once(reply.requestId, () => prepareReplyThread(reply)),
    uploadFile,
  };
}
