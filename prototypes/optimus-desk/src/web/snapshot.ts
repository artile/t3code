// oxlint-disable effecttsgo/global-date -- plain browser localStorage snapshot without Effect runtime
import type { ChatEntry, ChatState, DeskCard, DeskState, DeskWork } from "../shared/protocol.ts";

export const SNAPSHOT_KEY = "desk:snapshot:v1";
export const FLEET_SNAPSHOT_KEY = "desk:fleet-snapshot:v1";
export const SNAPSHOT_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SNAPSHOT_CARDS = 80;
const MAX_SNAPSHOT_WORK = 80;
const MAX_SNAPSHOT_CHAT_ENTRIES = 25;
const MAX_SNAPSHOT_CHARS = 180_000;

export interface DeskBootstrapSnapshot {
  readonly v: 1;
  readonly savedAt: number;
  readonly state?: DeskState | undefined;
  readonly chat?: ChatState | undefined;
}

type ReadableStorage = Pick<Storage, "getItem" | "removeItem">;
type WritableStorage = Pick<Storage, "setItem">;
type RemovableStorage = Pick<Storage, "removeItem">;

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidPlain(value: unknown): boolean {
  if (value === null) return true;
  if (!isObject(value)) return false;
  if (typeof value.body !== "string" || !Array.isArray(value.questions)) return false;
  return value.questions.every(
    (q) =>
      isObject(q) &&
      typeof q.id === "string" &&
      typeof q.text === "string" &&
      typeof q.multiple === "boolean" &&
      typeof q.freeText === "boolean" &&
      Array.isArray(q.options) &&
      q.options.every(
        (opt) =>
          isObject(opt) &&
          typeof opt.id === "string" &&
          typeof opt.label === "string" &&
          (opt.hint === undefined || typeof opt.hint === "string") &&
          (opt.recommended === undefined || typeof opt.recommended === "boolean"),
      ),
  );
}

const VALID_CARD_KINDS = new Set(["urgent", "blocker", "decision", "alert", "result", "current"]);
const VALID_TIERS = new Set(["client", "product", "internal", "personal"]);
const VALID_WORK_STATES = new Set(["running", "waiting", "later"]);

const isOptionalString = (value: unknown): boolean =>
  value === undefined || typeof value === "string";

const isValidTimestamp = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

const isOptionalStringArray = (value: unknown): boolean =>
  value === undefined || (Array.isArray(value) && value.every((item) => typeof item === "string"));

const isOptionalTier = (value: unknown): boolean =>
  value === undefined || (typeof value === "string" && VALID_TIERS.has(value));

function isValidProjectIcon(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isObject(value) || typeof value.kind !== "string") return false;
  switch (value.kind) {
    case "image":
      return typeof value.src === "string";
    case "lucide":
      return typeof value.name === "string" && typeof value.color === "string";
    case "emoji":
      return typeof value.emoji === "string";
    case "monogram":
      return typeof value.text === "string" && typeof value.color === "string";
    default:
      return false;
  }
}

function isValidCard(value: unknown): value is DeskCard {
  return (
    isObject(value) &&
    typeof value.key === "string" &&
    typeof value.environmentId === "string" &&
    typeof value.environmentLabel === "string" &&
    typeof value.threadId === "string" &&
    typeof value.threadTitle === "string" &&
    typeof value.label === "string" &&
    typeof value.title === "string" &&
    typeof value.kind === "string" &&
    VALID_CARD_KINDS.has(value.kind) &&
    typeof value.bucket === "number" &&
    Number.isFinite(value.bucket) &&
    isValidTimestamp(value.createdAt) &&
    (value.pageId === null || typeof value.pageId === "string") &&
    isOptionalString(value.projectId) &&
    isOptionalString(value.model) &&
    isOptionalString(value.cardId) &&
    isOptionalString(value.ticketId) &&
    isOptionalString(value.summary) &&
    isOptionalString(value.name) &&
    isOptionalString(value.batchGroup) &&
    isOptionalStringArray(value.allowScopes) &&
    isOptionalTier(value.tier) &&
    isOptionalTier(value.tierOverride) &&
    (value.status === undefined || value.status === "open" || value.status === "aside") &&
    (value.seenAt === undefined ||
      (typeof value.seenAt === "number" && Number.isFinite(value.seenAt))) &&
    (value.snoozedUntil === undefined ||
      value.snoozedUntil === null ||
      typeof value.snoozedUntil === "string") &&
    (value.canSnooze === undefined || typeof value.canSnooze === "boolean") &&
    isValidProjectIcon(value.projectIcon) &&
    isValidPlain(value.plain)
  );
}

function isValidWork(value: unknown): value is DeskWork {
  return (
    isObject(value) &&
    typeof value.key === "string" &&
    typeof value.environmentId === "string" &&
    typeof value.threadId === "string" &&
    typeof value.label === "string" &&
    typeof value.state === "string" &&
    VALID_WORK_STATES.has(value.state) &&
    isValidTimestamp(value.since) &&
    (value.text === undefined || value.text === null || typeof value.text === "string") &&
    isOptionalString(value.environmentLabel) &&
    isOptionalString(value.threadTitle) &&
    isOptionalString(value.title) &&
    isOptionalString(value.model) &&
    isValidProjectIcon(value.projectIcon)
  );
}

function isValidDeskState(value: unknown): value is DeskState {
  if (!isObject(value)) return false;
  if (
    !Array.isArray(value.environments) ||
    !Array.isArray(value.cards) ||
    !Array.isArray(value.work)
  ) {
    return false;
  }
  const envsOk = value.environments.every(
    (env) =>
      isObject(env) &&
      typeof env.id === "string" &&
      typeof env.label === "string" &&
      typeof env.online === "boolean" &&
      (env.problem === null || env.problem === undefined || typeof env.problem === "string"),
  );
  return envsOk && value.cards.every(isValidCard) && value.work.every(isValidWork);
}

function isValidChatEntry(value: unknown): value is ChatEntry {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    (value.from === "tao" || value.from === "optimus" || value.from === "agent") &&
    isOptionalString(value.name) &&
    typeof value.text === "string" &&
    isValidTimestamp(value.at) &&
    Array.isArray(value.pages) &&
    value.pages.every(
      (page) =>
        isObject(page) &&
        typeof page.pageId === "string" &&
        typeof page.title === "string" &&
        (page.cardKey === undefined || page.cardKey === null || typeof page.cardKey === "string"),
    )
  );
}

function isValidChatState(value: unknown): value is ChatState {
  return (
    isObject(value) &&
    typeof value.environmentId === "string" &&
    typeof value.threadId === "string" &&
    typeof value.running === "boolean" &&
    (value.activity === null || typeof value.activity === "string") &&
    (value.earlier === null || typeof value.earlier === "string") &&
    Array.isArray(value.entries) &&
    value.entries.every(isValidChatEntry)
  );
}

export function trimDeskStateForSnapshot(state: DeskState): DeskState {
  return {
    environments: state.environments,
    cards: state.cards.slice(0, MAX_SNAPSHOT_CARDS),
    work: state.work.slice(0, MAX_SNAPSHOT_WORK),
    ...(state.closedCardCount === undefined ? {} : { closedCardCount: state.closedCardCount }),
  };
}

export function trimChatStateForSnapshot(chat: ChatState): ChatState {
  return {
    environmentId: chat.environmentId,
    threadId: chat.threadId,
    // Never show a stale "Працює…" indicator from an earlier session before SSE confirms.
    running: false,
    activity: null,
    earlier: chat.earlier,
    entries: chat.entries
      .slice(-MAX_SNAPSHOT_CHAT_ENTRIES)
      .map((entry) => (entry.streaming ? { ...entry, streaming: false } : entry)),
  };
}

let defaultSnapshotsRevoked = false;

export function clearBootstrapSnapshot(storage?: RemovableStorage | null): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    target.removeItem(SNAPSHOT_KEY);
    target.removeItem(FLEET_SNAPSHOT_KEY);
  } catch {}
}

/** Clears cached snapshots and blocks any deferred/in-flight writes for the rest of this page session. */
export function revokeBootstrapSnapshots(storage?: RemovableStorage | null): void {
  if (storage === undefined) defaultSnapshotsRevoked = true;
  clearBootstrapSnapshot(storage);
}

function isGlobalAuthDenied(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset?.authDenied === "1";
}

export function readBootstrapSnapshot(
  storage?: ReadableStorage | null,
  now = Date.now(),
): DeskBootstrapSnapshot | null {
  if (storage === undefined && (defaultSnapshotsRevoked || isGlobalAuthDenied())) return null;
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return null;
  try {
    const raw = target.getItem(SNAPSHOT_KEY);
    if (!raw || raw.length > MAX_SNAPSHOT_CHARS * 2) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed) || parsed.v !== 1 || typeof parsed.savedAt !== "number") {
      target.removeItem(SNAPSHOT_KEY);
      return null;
    }
    if (!Number.isFinite(parsed.savedAt) || now - parsed.savedAt > SNAPSHOT_TTL_MS) {
      target.removeItem(SNAPSHOT_KEY);
      return null;
    }
    const state =
      parsed.state !== undefined && isValidDeskState(parsed.state) ? parsed.state : undefined;
    const chat =
      parsed.chat !== undefined && isValidChatState(parsed.chat) ? parsed.chat : undefined;
    if (state === undefined && chat === undefined) {
      target.removeItem(SNAPSHOT_KEY);
      return null;
    }
    return { v: 1, savedAt: parsed.savedAt, state, chat };
  } catch {
    try {
      target.removeItem(SNAPSHOT_KEY);
    } catch {}
    return null;
  }
}

export function writeBootstrapSnapshot(
  input: { readonly state?: DeskState | null; readonly chat?: ChatState | null },
  storage?: WritableStorage | null,
  now = Date.now(),
): boolean {
  if (storage === undefined && (defaultSnapshotsRevoked || isGlobalAuthDenied())) return false;
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return false;
  const state = input.state ? trimDeskStateForSnapshot(input.state) : undefined;
  const chat = input.chat ? trimChatStateForSnapshot(input.chat) : undefined;
  if (state === undefined && chat === undefined) return false;
  try {
    let payload: DeskBootstrapSnapshot = { v: 1, savedAt: now, state, chat };
    let serialized = JSON.stringify(payload);
    // If combined payload exceeds budget, drop chat first so the primary #cards queue stays fast.
    if (serialized.length > MAX_SNAPSHOT_CHARS && state !== undefined) {
      payload = { v: 1, savedAt: now, state };
      serialized = JSON.stringify(payload);
    }
    if (serialized.length > MAX_SNAPSHOT_CHARS && state !== undefined) {
      payload = {
        v: 1,
        savedAt: now,
        state: { ...state, cards: state.cards.slice(0, 20), work: state.work.slice(0, 20) },
      };
      serialized = JSON.stringify(payload);
    }
    if (serialized.length > MAX_SNAPSHOT_CHARS) return false;
    target.setItem(SNAPSHOT_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}
