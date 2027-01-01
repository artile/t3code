// oxlint-disable effecttsgo/crypto-random-uuid, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- a plain page, with no Effect runtime
import { deskBucketGroupKey } from "@t3tools/optimus-desk-ui/groups";
import { restoreScopePhotos } from "@t3tools/optimus-desk-ui/photos";
import { plainScope } from "@t3tools/optimus-desk-ui/plainState";
import { createStore } from "@t3tools/optimus-desk-ui/store";
import { say, showSent } from "@t3tools/optimus-desk-ui/toast";
import { cardBucketOf } from "@t3tools/shared/cardPriority";
import type {
  ActionResult,
  AnswerInput,
  ChatEntry,
  DeskAttachment,
  DeskCard,
  ReopenCardInput,
  ReplyThreadInput,
  SendInput,
} from "../shared/protocol.ts";
import {
  chatStore,
  clearCardAsideEdit,
  type ClosedCard,
  closedCardsStore,
  collapsedGroupsStore,
  deskStateStore,
  effectivePageIdOf,
  goTo,
  liveStateStore,
  recordClosedCard,
  registerInFlightCardCheck,
  setAside,
  showCard,
} from "./desk.ts";
import { type Drafts, pageScope, putDrafts, takeDrafts } from "./drafts.ts";
import { call, HttpError } from "./net.ts";
import {
  isOutboundDecisionCard,
  isOutboundDecisionsEnabled,
  mapAnswerToDecisionOutcome,
  type OutboundDecision,
} from "./outboundDecision.ts";

export { plainScope };

export type Picks = NonNullable<AnswerInput["picks"]>;

// Read synchronously at module load so outbound~ routing never races batch approvals or makes boot requests.
export const outboundDecisionsStore = createStore(isOutboundDecisionsEnabled());

/**
 * An answer, a "done" or a message. He goes on at once, so it stays on the device until the server
 * has it, through a lost connection and a reload. The server takes a `requestId` only once.
 */
export interface Parcel {
  readonly requestId: string;
  readonly kind: "answer" | "done" | "chat";
  /** The card's key; empty for a message. */
  readonly key: string;
  readonly label: string;
  readonly text: string;
  readonly picks?: Picks;
  /** Persist the endpoint's original payload so a reload never reinterprets the choice. */
  readonly decision?: OutboundDecision;
  readonly attachmentCount?: number;
  readonly hasFileAttachment?: boolean;
  readonly drafts: Drafts;
  readonly at: number;
  /** For a message: the last entry of the talk when he sent it. */
  readonly after?: string;
  /** Why the server said no. The card waits again. */
  readonly failed?: string;
  /** The server has it; the state that shows it is still on its way. */
  readonly arrivedAt?: number;
}

const PREFIX = "desk:out:";
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const QUIET_MS = 3_000;
const MAX_RETRY_MS = 8_000;
/** A card that its machine still lists so long after the answer waits for him after all. */
const LAG_MS = 90_000;

function readParcels(): Parcel[] {
  const found: Parcel[] = [];
  try {
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(PREFIX)) continue;
      const parcel = JSON.parse(localStorage.getItem(name) ?? "null") as Parcel | null;
      if (parcel === null || Date.now() - parcel.at > KEEP_MS) localStorage.removeItem(name);
      else found.push(parcel);
    }
  } catch {}
  return found.toSorted((a, b) => a.at - b.at);
}

/** In-memory attachment payloads for outgoing parcels so multi-MB photos never blow localStorage quota. */
const parcelAttachments = new Map<string, readonly DeskAttachment[]>();
export const attachmentsOf = (requestId: string): readonly DeskAttachment[] =>
  parcelAttachments.get(requestId) ?? [];
export const hasMissingAttachments = (parcel: Parcel): boolean =>
  (parcel.attachmentCount ?? 0) > 0 && attachmentsOf(parcel.requestId).length === 0;
export function takeParcelAttachments(requestId: string): readonly DeskAttachment[] {
  const kept = parcelAttachments.get(requestId) ?? [];
  parcelAttachments.delete(requestId);
  return kept;
}

export const parcelsStore = createStore<readonly Parcel[]>(readParcels());
/** Card keys whose answers the server explicitly accepted (distinguishes `ok` from `gone` after prune). */
export const confirmedKeysStore = createStore<readonly string[]>([]);
/** On the way for longer than a busy server needs, so he learns of it. */
export const slowStore = createStore<readonly string[]>([]);
export const newId = () => crypto.randomUUID();

function write(parcel: Parcel) {
  try {
    localStorage.setItem(PREFIX + parcel.requestId, JSON.stringify(parcel));
  } catch {}
  parcelsStore.set((all) => [...all.filter((it) => it.requestId !== parcel.requestId), parcel]);
}
export function forget(requestId: string) {
  parcelAttachments.delete(requestId);
  try {
    localStorage.removeItem(PREFIX + requestId);
  } catch {}
  parcelsStore.set((all) => all.filter((it) => it.requestId !== requestId));
}

/** One line per card and one for the talk: messages keep their order. */
const lines = new Map<string, Promise<void>>();
function deliver(parcel: Parcel) {
  const before = lines.get(parcel.key) ?? Promise.resolve();
  const { requestId } = parcel;
  const slow = setTimeout(() => slowStore.set((ids) => [...ids, requestId]), QUIET_MS);
  const mine = before
    .then(() => post(parcel))
    .then((result) => {
      clearTimeout(slow);
      slowStore.set((ids) => ids.filter((id) => id !== requestId));
      settle(parcel, result);
    })
    .catch((error: unknown) => console.error("outbox", error));
  lines.set(parcel.key, mine);
}

function isDecisionFailure(value: unknown): value is Extract<ActionResult, { ok: false }> {
  const data = value as Partial<Extract<ActionResult, { ok: false }>> | null;
  return (
    data?.ok === false &&
    typeof data.message === "string" &&
    (data.reason === "gone" || data.reason === "refused" || data.reason === "offline")
  );
}

async function post(parcel: Parcel): Promise<ActionResult> {
  const { requestId, kind, key, text, picks } = parcel;
  const attachments = parcelAttachments.get(requestId);
  if ((parcel.attachmentCount ?? 0) > 0 && (!attachments || attachments.length === 0)) {
    return {
      ok: false,
      reason: "refused",
      message: "Вкладення не збереглися після перезавантаження. Додай їх ще раз.",
    };
  }
  for (let tries = 0; ; tries += 1) {
    try {
      const result = parcel.decision
        ? await call<ActionResult>("/api/decisions", parcel.decision, isDecisionFailure)
        : kind === "chat"
          ? await call<ActionResult>("/api/chat/send", {
              requestId,
              text,
              ...(attachments && attachments.length > 0 ? { attachments } : {}),
            } satisfies SendInput)
          : kind === "done"
            ? await call<ActionResult>("/api/cards/done", { key })
            : await call<ActionResult>("/api/cards/answer", {
                requestId,
                key,
                text,
                ...(picks === undefined ? {} : { picks }),
                ...(attachments && attachments.length > 0 ? { attachments } : {}),
              } satisfies AnswerInput);
      if (result.ok || result.reason !== "offline") return result;
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 0;
      // A sign-in in between keeps the parcel: it goes out after the reload.
      if (status === 401) return new Promise<never>(() => {});
      if (status >= 400 && status < 500 && status !== 408 && status !== 429)
        return { ok: false, reason: "refused", message: (error as Error).message };
    }
    await new Promise<void>((resolve) => {
      const wait = setTimeout(resolve, Math.min(MAX_RETRY_MS, 500 * 2 ** tries));
      window.addEventListener("online", () => (clearTimeout(wait), resolve()), { once: true });
    });
  }
}

function settle(parcel: Parcel, result: ActionResult) {
  if (result.ok) {
    parcelAttachments.delete(parcel.requestId);
    write({ ...parcel, arrivedAt: Date.now() });
    if (parcel.kind === "answer") {
      confirmedKeysStore.set((keys) =>
        keys.includes(parcel.key) ? keys : [...keys, parcel.key].slice(-100),
      );
      showSent();
    }
    return prune();
  }
  if (parcel.kind === "chat") return write({ ...parcel, failed: result.message });
  if (result.reason === "gone") {
    forget(parcel.requestId);
    if (parcel.kind === "answer")
      say(`Картку «${parcel.label}» вже закрили деінде. Твоя відповідь не пішла.`, {
        detail: parcel.text,
      });
    return;
  }
  putDrafts(parcel.drafts);
  const keptPhotos = parcelAttachments.get(parcel.requestId);
  if (parcel.kind === "answer" && keptPhotos && keptPhotos.length > 0) {
    restoreScopePhotos(parcel.key, keptPhotos);
  }
  write({ ...parcel, failed: result.message });
  say(
    parcel.kind === "done"
      ? `Не вдалося закрити «${parcel.label}». Картка знову чекає.`
      : `Відповідь у «${parcel.label}» не дійшла. Картка знову чекає, твій вибір у ній.`,
    {
      detail: result.message,
      tone: "error",
      action: {
        label: "Показати",
        run: () => {
          showCard(parcel.key, "open");
          goTo("cards");
        },
      },
    },
  );
}

/** Drops the parcels whose card has left the state, and those of a card that came back. */
function prune() {
  if (!liveStateStore.get()) return;
  const state = deskStateStore.get();
  if (state === null) return;
  const keys = new Set(state.cards.map((card) => card.key));
  for (const parcel of parcelsStore.get()) {
    if (parcel.kind === "chat") continue;
    const gone = !keys.has(parcel.key);
    const over = parcel.arrivedAt !== undefined && Date.now() - parcel.arrivedAt > LAG_MS;
    if ((parcel.arrivedAt !== undefined && gone) || over) forget(parcel.requestId);
  }
}
deskStateStore.subscribe(prune);

/** Cards he is through with, though the server may still list them. */
export const leftKeys = (parcels: readonly Parcel[]) =>
  new Set(parcels.filter((it) => it.kind !== "chat" && !it.failed).map((it) => it.key));
registerInFlightCardCheck((key) => leftKeys(parcelsStore.get()).has(key));
export const failedOf = (parcels: readonly Parcel[], key: string) =>
  parcels.find((it) => it.kind !== "chat" && it.key === key && it.failed !== undefined);

function sendAway(
  card: DeskCard,
  rest: Pick<Parcel, "kind" | "text" | "drafts"> & {
    picks?: Picks;
    decision?: OutboundDecision;
    attachments?: readonly DeskAttachment[];
  },
) {
  const before = failedOf(parcelsStore.get(), card.key);
  if (before) forget(before.requestId);
  setAside(card.key, false);
  const { attachments, ...restFields } = rest;
  const requestId = rest.decision?.requestId ?? newId();
  if (attachments && attachments.length > 0) parcelAttachments.set(requestId, attachments);
  const hasFileAttachment = attachments?.some((item) => item.type === "file") ?? false;
  const parcel: Parcel = {
    requestId,
    key: card.key,
    label: card.threadTitle || card.label,
    at: Date.now(),
    ...restFields,
    ...(attachments && attachments.length > 0 ? { attachmentCount: attachments.length } : {}),
    ...(hasFileAttachment ? { hasFileAttachment: true } : {}),
  };
  write(parcel);
  deliver(parcel);
}
const isLeft = (key: string) => leftKeys(parcelsStore.get()).has(key);
export function answerCard(
  card: DeskCard,
  text: string,
  picks?: Picks,
  attachments?: readonly DeskAttachment[],
) {
  if (isLeft(card.key)) return false;
  const outbound = outboundDecisionsStore.get() && isOutboundDecisionCard(card);
  const decision = outbound ? mapAnswerToDecisionOutcome(card, text, picks) : undefined;
  if (outbound && (!decision || attachments?.length)) {
    say("Обери «Схвалити» або «Відхилити» без коментаря та вкладень.", { tone: "error" });
    return false;
  }
  const scope =
    card.pageId === null ? plainScope(card.key) : pageScope(card.environmentId, card.pageId);
  const drafts = takeDrafts(scope);
  sendAway(card, {
    kind: "answer",
    ...(decision ? { decision } : {}),
    text,
    drafts,
    ...(picks ? { picks } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  });
  recordClosedCard(card, "answered", {
    sentText: text,
    drafts,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  });
  return true;
}

export async function replyClosedCard(
  card: ClosedCard,
  text: string,
  attachments?: readonly DeskAttachment[],
): Promise<ActionResult> {
  const scope = card.pageId ? pageScope(card.environmentId, card.pageId) : plainScope(card.key);
  const drafts = takeDrafts(scope);
  putDrafts(drafts);
  const result = await call<ActionResult>("/api/threads/reply", {
    requestId: newId(),
    environmentId: card.environmentId,
    threadId: card.threadId,
    text,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  } satisfies ReplyThreadInput);
  if (result.ok) {
    recordClosedCard(
      {
        ...card,
        bucket: card.bucket ?? cardBucketOf(card),
        label: card.label ?? card.threadTitle,
        createdAt: card.createdAt ?? card.closedAt,
        pageId: card.pageId ?? null,
        ...(card.cardId ? { cardId: card.cardId } : {}),
        plain: card.plain ?? null,
      },
      "answered",
      {
        sentText: text,
        drafts,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      },
    );
    showSent();
  }
  return result;
}

export async function reopenCard(card: ClosedCard): Promise<ActionResult> {
  const effectivePageId = effectivePageIdOf(card);
  if (!effectivePageId) {
    return {
      ok: false,
      reason: "refused",
      message: "Цю картку не можна повернути в чергу.",
    };
  }
  try {
    const result = await call<ActionResult>("/api/cards/reopen", {
      environmentId: card.environmentId,
      threadId: card.threadId,
      cardId: effectivePageId,
      visitedAt: card.createdAt ?? card.closedAt,
    } satisfies ReopenCardInput);
    if (result.ok) {
      for (const parcel of parcelsStore.get()) {
        if (parcel.kind !== "chat" && parcel.key === card.key) forget(parcel.requestId);
      }
      setAside(card.key, false);
      clearCardAsideEdit(card.key);
      closedCardsStore.set((items) => items.filter((item) => item.key !== card.key));
      collapsedGroupsStore.expand("waiting", deskBucketGroupKey(card));
      showCard(card.key, "open");
    }
    return result;
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 0;
    return {
      ok: false,
      reason: status === 0 ? "offline" : "refused",
      message:
        error instanceof Error && error.message
          ? error.message
          : "Не вдалося повернути картку в чергу.",
    };
  }
}

export function markDone(card: DeskCard) {
  if (isLeft(card.key)) return;
  sendAway(card, { kind: "done", text: "", drafts: {} });
  recordClosedCard(card, "done");
}

const parcelMatchesEntry = (parcel: Parcel, entry: ChatEntry) => {
  const count = parcel.attachmentCount ?? 0;
  if (count > 0) {
    const fallback = parcel.hasFileAttachment ? "Дивись вкладення." : "Дивись зображення.";
    const expected = [parcel.text.trim() || fallback, `_Вкладень: ${count}_`]
      .filter(Boolean)
      .join("\n\n");
    return entry.text.trim() === expected;
  }
  return entry.text.trim() === parcel.text.trim();
};

/** The messages that the talk does not show yet. */
export function unshownMessages(parcels: readonly Parcel[], entries: readonly ChatEntry[]) {
  const taken = new Set<string>();
  return parcels.filter((parcel) => {
    if (parcel.kind !== "chat") return false;
    if (parcel.failed !== undefined) return true;
    const from = entries.findIndex((entry) => entry.id === parcel.after) + 1;
    const shown = entries
      .slice(from)
      .find(
        (entry) =>
          entry.from === "tao" && !taken.has(entry.id) && parcelMatchesEntry(parcel, entry),
      );
    if (shown) taken.add(shown.id);
    return shown === undefined;
  });
}
const MESSAGE_LAG_MS = 30_000;
chatStore.subscribe(() => {
  const parcels = parcelsStore.get();
  const unshown = unshownMessages(parcels, chatStore.get()?.entries ?? []);
  for (const parcel of parcels) {
    if (parcel.kind !== "chat" || parcel.arrivedAt === undefined) continue;
    if (!unshown.includes(parcel) || Date.now() - parcel.arrivedAt > MESSAGE_LAG_MS)
      forget(parcel.requestId);
  }
});

export function sendMessage(text: string, attachments?: readonly DeskAttachment[]) {
  const after = chatStore.get()?.entries.at(-1)?.id;
  const requestId = newId();
  if (attachments && attachments.length > 0) parcelAttachments.set(requestId, attachments);
  const hasFileAttachment = attachments?.some((item) => item.type === "file") ?? false;
  const parcel: Parcel = {
    requestId,
    kind: "chat",
    key: "",
    label: "Optimus",
    text,
    ...(attachments && attachments.length > 0 ? { attachmentCount: attachments.length } : {}),
    ...(hasFileAttachment ? { hasFileAttachment: true } : {}),
    drafts: {},
    at: Date.now(),
    ...(after === undefined ? {} : { after }),
  };
  write(parcel);
  deliver(parcel);
}
export function resendMessage(parcel: Parcel) {
  if (hasMissingAttachments(parcel)) {
    say("Вкладення загубились після перезавантаження. Натисни «Виправити» й додай їх ще раз.", {
      tone: "error",
    });
    return;
  }
  const kept = takeParcelAttachments(parcel.requestId);
  forget(parcel.requestId);
  sendMessage(parcel.text, kept);
}

for (const parcel of parcelsStore.get())
  if (parcel.failed === undefined && parcel.arrivedAt === undefined) deliver(parcel);
