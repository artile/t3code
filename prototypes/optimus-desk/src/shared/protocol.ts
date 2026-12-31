/** What the desk server and its page say to each other, and the seam between the server's parts. */

import type { CardPriorityKind, CardTier } from "../../../../packages/shared/src/cardPriority.ts";

export type { CardTier };
export type CardKind = Exclude<CardPriorityKind, "current">;
export type CardUpdate =
  | { readonly action: "seen" | "aside" | "unaside" | "reopened" }
  | { readonly action: "snooze"; readonly snoozedUntil: string }
  | { readonly action: "unsnooze" }
  | { readonly tierOverride: CardTier | null };

export function readCardUpdate(body: Record<string, unknown>): CardUpdate | null {
  const { action, tierOverride, snoozedUntil } = body;
  if (
    action === "seen" ||
    action === "aside" ||
    action === "unaside" ||
    action === "reopened" ||
    action === "unsnooze"
  )
    return { action };
  if (action === "snooze") {
    if (
      typeof snoozedUntil !== "string" ||
      snoozedUntil.trim() === "" ||
      snoozedUntil.length > 100 ||
      Number.isNaN(Date.parse(snoozedUntil))
    )
      return null;
    return { action: "snooze", snoozedUntil };
  }
  if (
    tierOverride === null ||
    tierOverride === "client" ||
    tierOverride === "product" ||
    tierOverride === "internal" ||
    tierOverride === "personal"
  )
    return { tierOverride };
  return null;
}

/** One choice of a card that has no page: an agent's question, a permission, a plan, a failure. */
export interface PlainOption {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly recommended?: boolean;
}
export interface PlainQuestion {
  readonly id: string;
  readonly text: string;
  readonly options: readonly PlainOption[];
  readonly multiple: boolean;
  readonly freeText: boolean;
}

export type DeskProjectIconSpec =
  | { readonly kind: "image"; readonly src: string }
  | { readonly kind: "lucide"; readonly name: string; readonly color: string }
  | { readonly kind: "emoji"; readonly emoji: string }
  | { readonly kind: "monogram"; readonly text: string; readonly color: string };

export interface ProjectIconAsset {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

export interface DeskCard {
  /** `${environmentId}:${threadId}:${cardId or plain id}`, the key T3's own card stack uses. */
  readonly key: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly threadId: string;
  readonly projectId?: string | undefined;
  readonly threadTitle: string;
  readonly label: string;
  readonly model?: string | undefined;
  readonly projectIcon?: DeskProjectIconSpec | undefined;
  readonly kind: CardKind;
  readonly cardId?: string | undefined;
  readonly ticketId?: string | undefined;
  readonly tier?: CardTier | undefined;
  readonly tierOverride?: CardTier | undefined;
  readonly bucket: number;
  readonly status?: "open" | "aside" | undefined;
  readonly seenAt?: number | undefined;
  readonly snoozedUntil?: string | null | undefined;
  readonly canSnooze?: boolean | undefined;
  readonly title: string;
  readonly createdAt: string;
  /** The page's attachment id; its HTML is at `cardPagePath`. Null: draw `plain`. */
  readonly pageId: string | null;
  readonly plain: { readonly body: string; readonly questions: readonly PlainQuestion[] } | null;
  readonly name?: string | undefined;
  readonly batchGroup?: string | undefined;
  readonly allowScopes?: readonly string[] | undefined;
}
export interface DeskWork {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectId?: string | undefined;
  readonly environmentLabel: string;
  readonly label: string;
  readonly threadTitle?: string | undefined;
  readonly model?: string | undefined;
  readonly projectIcon?: DeskProjectIconSpec | undefined;
  readonly text: string | null;
  readonly since: string;
  readonly state: "running" | "waiting" | "later";
}
export interface DeskEnvironment {
  readonly id: string;
  readonly label: string;
  readonly online: boolean;
  /** Why it is offline, in Ukrainian, for Tao. */
  readonly problem: string | null;
}

export interface DeskDemoClosedCard {
  readonly key: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly threadId: string;
  readonly threadTitle: string;
  readonly label?: string | undefined;
  readonly model?: string | undefined;
  readonly projectIcon?: DeskProjectIconSpec | undefined;
  readonly title: string;
  readonly kind: CardKind;
  readonly cardId?: string;
  readonly ticketId?: string;
  readonly tier?: CardTier;
  readonly bucket?: number;
  readonly createdAt?: string | undefined;
  readonly pageId?: string | null | undefined;
  readonly sentText?: string | undefined;
  readonly closedAt: string;
  readonly action: "answered" | "done" | "seen" | "closed";
  readonly canReopen?: boolean | undefined;
}

/** Whole state each time: small, and a lost event cannot leave the page wrong. */
export interface DeskState {
  readonly environments: readonly DeskEnvironment[];
  /** In T3's stack order. */
  readonly cards: readonly DeskCard[];
  readonly work: readonly DeskWork[];
  /** Authoritative total closed user cards across connected T3 servers, when reported. */
  readonly closedCardCount?: number | undefined;
  /** Demo-only closed cards seeded by fakeBridge for proto preview. */
  readonly demoClosed?: readonly DeskDemoClosedCard[] | undefined;
}

export interface ChatPage {
  readonly pageId: string;
  readonly title: string;
  /** Null when it is not a card that waits now. */
  readonly cardKey: string | null;
}
export interface ChatEntry {
  readonly id: string;
  readonly at: string;
  readonly from: "tao" | "optimus" | "agent";
  /** Name of the other agent or thread when `from` is "agent". */
  readonly name?: string;
  /** Markdown. Empty when the entry is only pages. */
  readonly text: string;
  readonly pages: readonly ChatPage[];
  readonly streaming: boolean;
}
export interface ChatState {
  readonly threadId: string;
  readonly environmentId: string;
  readonly running: boolean;
  /** What he does now, one short line. */
  readonly activity: string | null;
  /** Oldest first; the newest part of the thread. */
  readonly entries: readonly ChatEntry[];
  /** Pass to `Bridge.chatBefore` for older entries; null at the start of the thread. */
  readonly earlier: string | null;
}

export interface DeskSlashCommand {
  readonly name: string;
  readonly description?: string;
  readonly hint?: string;
}
export interface DeskSkill {
  readonly name: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly shortDescription?: string;
  readonly scope?: string;
}
export interface DeskSlashCatalog {
  readonly slashCommands: readonly DeskSlashCommand[];
  readonly skills: readonly DeskSkill[];
  readonly loading?: boolean;
}

export interface ReopenCardInput {
  readonly environmentId: string;
  readonly threadId: string;
  readonly cardId: string;
  readonly visitedAt: string;
}

/** GET /api/events, one JSON object per SSE `data:` line. Voice events come from /api/voice/events. */
export type DeskEvent =
  | { readonly type: "state"; readonly state: DeskState }
  | { readonly type: "chat"; readonly chat: ChatState }
  | { readonly type: "skills"; readonly skills: DeskSlashCatalog }
  /** Sent before the server closes the stream of a signed-out session. */
  | { readonly type: "signed-out" };

export type DeskImageMimeType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export interface DeskImageAttachment {
  readonly type?: "image" | undefined;
  readonly name: string;
  readonly mimeType: DeskImageMimeType;
  readonly sizeBytes: number;
  readonly dataUrl: string;
}

export interface DeskFileAttachment {
  readonly type: "file";
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export type DeskAttachment = DeskImageAttachment | DeskFileAttachment;

export interface UploadFileInput {
  readonly environmentId?: string | undefined;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly body: AsyncIterable<Uint8Array>;
}

export type UploadFileResult =
  | { readonly ok: true; readonly attachment: DeskFileAttachment }
  | {
      readonly ok: false;
      readonly reason: "refused" | "offline";
      readonly message: string;
    };

/** `requestId` is a UUID made once per answer, so a repeated POST reaches the thread once. */
export interface AnswerInput {
  readonly requestId: string;
  readonly key: string;
  /** For a page: the exact text its `ui/message` carries, signature line included. */
  readonly text: string;
  /** For `plain` cards: option ids and free text by question id. */
  readonly picks?: Readonly<
    Record<string, { readonly options: readonly string[]; readonly text: string }>
  >;
  readonly attachments?: readonly DeskAttachment[];
}
export interface SendInput {
  readonly requestId: string;
  readonly text: string;
  readonly attachments?: readonly DeskAttachment[];
}
export interface ReplyThreadInput {
  readonly requestId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly text: string;
  readonly attachments?: readonly DeskAttachment[];
}
/** `gone`: answered or closed elsewhere meanwhile. `refused`: `message` says why, in Ukrainian. */
export type ActionResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "gone" | "refused" | "offline";
      readonly message: string;
    };

export const cardPagePath = (environmentId: string, pageId: string) =>
  `/card/${encodeURIComponent(environmentId)}/${encodeURIComponent(pageId)}`;

export const projectIconPath = (environmentId: string, projectId: string, version?: string) =>
  `/api/project-icon/${encodeURIComponent(environmentId)}/${encodeURIComponent(projectId)}${
    version ? `?v=${encodeURIComponent(version)}` : ""
  }`;

/** The seam between src/server (HTTP, sign-in) and src/bridge (T3). */
export interface Bridge {
  readonly state: () => DeskState;
  readonly chat: () => ChatState;
  readonly skills: () => DeskSlashCatalog;
  /** Called with each new state, chat, or skills catalog. Returns the way out. */
  readonly subscribe: (listener: (event: DeskEvent) => void) => () => void;
  readonly chatBefore: (cursor: string) => Promise<ChatState>;
  /** Null: no such page in a thread this desk may show. */
  readonly cardPage: (environmentId: string, pageId: string) => Promise<string | null>;
  /** Null: project has no favicon image or is unknown. */
  readonly projectIcon?: (
    environmentId: string,
    projectId: string,
  ) => Promise<ProjectIconAsset | null>;
  readonly answer: (input: AnswerInput) => Promise<ActionResult>;
  readonly done: (key: string) => Promise<ActionResult>;
  readonly updateCard: (key: string, update: CardUpdate) => Promise<ActionResult>;
  readonly reopen: (input: ReopenCardInput) => Promise<ActionResult>;
  readonly send: (input: SendInput) => Promise<ActionResult>;
  readonly replyThread: (input: ReplyThreadInput) => Promise<ActionResult>;
  readonly uploadFile?: (input: UploadFileInput) => Promise<UploadFileResult>;
  /** Read only, for the voice: threads of the linked machine by words of the title, and one thread's last messages. */
  readonly findRemoteThreads: (words: string) => Promise<
    readonly {
      readonly environmentId: string;
      readonly threadId: string;
      readonly title: string;
      readonly status: string;
      readonly updatedAt: string;
    }[]
  >;
  readonly readRemoteThread: (
    environmentId: string,
    threadId: string,
    count: number,
  ) => Promise<readonly { readonly at: string; readonly from: string; readonly text: string }[]>;
  readonly close: () => Promise<void>;
}

export interface BridgeConfig {
  readonly environments: readonly {
    readonly id: string;
    readonly label: string;
    /** http(s) origin of the T3 server. */
    readonly origin: string;
    /** File that holds the bearer token. Never log its text. */
    readonly tokenFile: string;
    /** Optional remote machine: hidden when offline instead of blocking startup. */
    readonly optional?: boolean;
  }[];
  readonly optimus: { readonly environmentId: string; readonly threadId: string };
  readonly includeLocalThreads?: boolean;
}
/** src/bridge/index.ts exports `startBridge: (config: BridgeConfig) => Promise<Bridge>`. */
