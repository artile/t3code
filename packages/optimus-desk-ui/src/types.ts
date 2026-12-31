export type DeskCardKind = "urgent" | "blocker" | "decision" | "alert" | "result" | "current";

export type DeskTier = "client" | "product" | "internal" | "personal";

export type DeskView = "cards" | "chat" | "call";

export interface DeskPlainOption {
  readonly id: string;
  readonly label: string;
  readonly hint?: string | undefined;
  readonly recommended?: boolean | undefined;
}

export interface DeskPlainQuestion {
  readonly id: string;
  readonly text: string;
  readonly options: readonly DeskPlainOption[];
  readonly multiple: boolean;
  readonly freeText: boolean;
}

export interface DeskPlainPick {
  readonly options: readonly string[];
  readonly text: string;
}

export type DeskPlainPicks = Readonly<Record<string, DeskPlainPick>>;

export type DeskProjectIconSpec =
  | { readonly kind: "image"; readonly src: string }
  | { readonly kind: "lucide"; readonly name: string; readonly color: string }
  | { readonly kind: "emoji"; readonly emoji: string }
  | { readonly kind: "monogram"; readonly text: string; readonly color: string };

export interface DeskCard {
  readonly key: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly threadId: string;
  readonly projectId?: string | undefined;
  readonly threadTitle: string;
  readonly label: string;
  readonly model?: string | undefined;
  readonly projectIcon?: DeskProjectIconSpec | undefined;
  readonly kind: DeskCardKind;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly createdAt: string;
  readonly pageId: string | null;
  readonly plain: {
    readonly body: string;
    readonly questions: readonly DeskPlainQuestion[];
  } | null;
  readonly name?: string | undefined;
  readonly cardId?: string | null | undefined;
  readonly hubCardId?: string | undefined;
  readonly ticketId?: string | undefined;
  readonly tier?: DeskTier | undefined;
  readonly tierOverride?: DeskTier | undefined;
  readonly bucket?: number | string | undefined;
  readonly snoozedUntil?: string | null | undefined;
  readonly canSnooze?: boolean | undefined;
  readonly batchGroup?: string | undefined;
  readonly allowScopes?: readonly string[] | undefined;
}

export type DeskClosedAction = "answered" | "done" | "seen" | "closed" | "dismissed";

export interface DeskClosedCard {
  readonly key: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly threadId: string;
  readonly projectId?: string | undefined;
  readonly threadTitle: string;
  readonly label?: string | undefined;
  readonly model?: string | undefined;
  readonly projectIcon?: DeskProjectIconSpec | undefined;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly kind: DeskCardKind;
  readonly createdAt?: string | undefined;
  readonly pageId?: string | null | undefined;
  readonly cardId?: string | null | undefined;
  readonly plain?: DeskCard["plain"] | undefined;
  readonly action: DeskClosedAction;
  readonly answerText?: string | undefined;
  readonly sentText?: string | undefined;
  readonly signature?: string | undefined;
  readonly closedAt: string;
  readonly canReopen?: boolean | undefined;
  readonly drafts?: Readonly<Record<string, string>> | undefined;
}

export type DeskWorkState = "running" | "waiting" | "later" | "answered";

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
  readonly state: DeskWorkState;
  readonly timingText?: string | undefined;
  readonly stalled?: boolean | undefined;
}

export interface DeskEnvironment {
  readonly id: string;
  readonly label: string;
  readonly online: boolean;
  readonly problem: string | null;
}

export interface DeskState {
  readonly environments: readonly DeskEnvironment[];
  readonly cards: readonly DeskCard[];
  readonly work: readonly DeskWork[];
}

export interface DeskChatPage {
  readonly pageId: string;
  readonly title: string;
  readonly cardKey: string | null;
}

export interface DeskChatEntry {
  readonly id: string;
  readonly at: string;
  readonly from: "tao" | "optimus" | "agent";
  readonly name?: string | undefined;
  readonly text: string;
  readonly pages: readonly DeskChatPage[];
  readonly streaming: boolean;
}

export interface DeskChatState {
  readonly threadId: string;
  readonly environmentId: string;
  readonly running: boolean;
  readonly activity: string | null;
  readonly entries: readonly DeskChatEntry[];
  readonly earlier: string | null;
}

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

export function isDeskFileAttachment(attachment: DeskAttachment): attachment is DeskFileAttachment {
  return attachment.type === "file";
}

export type DeskActionResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "gone" | "refused" | "offline";
      readonly message: string;
    };

export interface DeskSlashCommand {
  readonly name: string;
  readonly description?: string | undefined;
  readonly hint?: string | undefined;
}

export interface DeskSkill {
  readonly name: string;
  readonly displayName?: string | undefined;
  readonly description?: string | undefined;
  readonly shortDescription?: string | undefined;
  readonly scope?: string | undefined;
}

export interface DeskSlashCatalog {
  readonly slashCommands: readonly DeskSlashCommand[];
  readonly skills: readonly DeskSkill[];
  readonly loading?: boolean | undefined;
}

export interface DeskOutgoingMessage {
  readonly requestId: string;
  readonly text: string;
  readonly attachments?: readonly DeskAttachment[] | undefined;
  readonly attachmentCount?: number | undefined;
  readonly failed?: string | undefined;
  readonly missingAttachments?: boolean | undefined;
  readonly arrivedAt?: number | undefined;
}
