/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Optimus Desk adapter is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import {
  dedupeSlashMenuItems,
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import type {
  EnvironmentThreadShell,
  ThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { ThreadHistoryMeta } from "@t3tools/client-runtime/state/threads";
import { turnItemIsWithdrawnReply } from "@t3tools/client-runtime/state/turn-item-presentation";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type DeskAttachment,
  type DeskCard,
  type DeskChatEntry,
  type DeskChatPage,
  type DeskChatState,
  type DeskClosedCard,
  type DeskOutgoingMessage,
  type DeskSkill,
  type DeskSlashCatalog,
  type DeskSlashCommand,
  type DeskWork,
  isDeskFileAttachment,
} from "@t3tools/optimus-desk-ui";
import { answeredPageNames, QUESTION_ANSWER_MESSAGE } from "@t3tools/shared/cardSignature";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import { useProviderWorkspaceSnapshotRefresh } from "../components/chat/useProviderWorkspaceSnapshotRefresh";
import { randomUUID } from "../lib/utils";
import { EMPTY_SERVER_PROVIDERS, providersIgnoringCheckedAtAtom } from "../state/server";
import type { CardAnswer } from "./cardAnswers";
import { type CardSendAttachment, FILES_ONLY, IMAGES_ONLY } from "./cardImages";
import type { ClosedStackItem, StackItem, WorkingThread } from "./cardStack";
import { isThreadActivelyRunning } from "./cosmosDecisions";
import { timingText } from "./workWaits";

type TurnItemRow = OrchestrationV2ProjectedTurnItem | ThreadStructureVisibleTurnItem;

const EMPTY_PROVIDERS_ATOM = Atom.make<ReadonlyArray<ServerProvider>>(EMPTY_SERVER_PROVIDERS).pipe(
  Atom.withLabel("web-optimus-slash-empty-providers"),
);

const TOOL_WORDS: Readonly<Record<string, string>> = {
  html_render: "Готує картку",
  send_to_user: "Пише тобі",
  t3_thread_send: "Пише іншому треду",
  t3_thread_read: "Читає інший тред",
  t3_thread_wait: "Чекає на інший тред",
  t3_thread_launch: "Запускає новий тред",
  create_threads: "Запускає нові треди",
  delegate_task: "Дає завдання субагенту",
  schedule_task: "Планує завдання",
};

const ACTIVE_RUN_STATUSES = new Set(["preparing", "starting", "running"]);

/** The arrow ends a turn whose answer is a card. */
const ownText = (text: string) => text.replace(/(?:^|\n)\s*↑\s*$/, "").trim();

function isReaderUserMessage(
  message: Pick<
    OrchestrationV2ConversationMessage,
    "createdBy" | "creationSource" | "linkedSender" | "senderThreadId" | "scheduledTaskId" | "text"
  > & {
    readonly messageId: string;
    readonly isGuest?: boolean;
  },
): boolean {
  if (message.scheduledTaskId === undefined && message.createdBy === "user") {
    return true;
  }
  if (
    message.scheduledTaskId !== undefined ||
    message.messageId.startsWith(QUESTION_ANSWER_MESSAGE) ||
    message.isGuest
  ) {
    return false;
  }
  const canSign =
    message.createdBy === "user"
      ? message.creationSource === "web" || message.creationSource === "mobile"
      : message.creationSource === "mcp" &&
        message.senderThreadId === undefined &&
        message.linkedSender === undefined;
  return canSign && answeredPageNames(message.text).length > 0;
}

function senderName(
  message: Pick<
    OrchestrationV2ConversationMessage,
    "linkedSender" | "senderThreadId" | "scheduledTaskId" | "text"
  >,
  titleOf: (threadId: string) => string | undefined,
): string {
  if (message.linkedSender !== undefined) return message.linkedSender.title;
  if (message.senderThreadId !== undefined) return titleOf(message.senderThreadId) ?? "Інший тред";
  if (message.scheduledTaskId !== undefined) return "За розкладом";
  return message.text.startsWith("[Голосовий дзвінок") ? "Дзвінок" : "Агент";
}

function activityFromRows(
  structure: ThreadStructure | null,
  visibleTurnItems: ReadonlyArray<TurnItemRow>,
): string | null {
  if (structure === null) return null;
  const run = structure.runs.findLast(({ status }) => ACTIVE_RUN_STATUSES.has(status));
  if (run === undefined) return null;
  const item = visibleTurnItems.findLast(
    (row) => row.item.runId === run.id && row.item.type !== "user_message",
  )?.item;
  if (item === undefined) return "Береться до роботи";
  switch (item.type) {
    case "assistant_message":
      return item.streaming ? "Пише відповідь" : "Працює";
    case "reasoning":
      return "Думає";
    case "command_execution":
      return "Виконує команду";
    case "file_change":
      return "Змінює файли";
    case "file_search":
    case "web_search":
      return "Шукає";
    case "subagent":
      return "Чекає на субагента";
    case "dynamic_tool":
      return TOOL_WORDS[item.toolName?.split(/[.:]|__/).at(-1) ?? ""] ?? "Працює з інструментом";
    default:
      return "Працює";
  }
}

export interface BuildDesktopOptimusChatStateInput {
  readonly thread: EnvironmentThreadShell;
  readonly structure: ThreadStructure | null;
  readonly visibleTurnItems: ReadonlyArray<TurnItemRow>;
  readonly history?: Pick<ThreadHistoryMeta, "hasMoreHistory" | "historyCursor"> | null | undefined;
  readonly titleOf: (threadId: string) => string | undefined;
  readonly cardKeyOf: (pageId: string) => string | null;
}

export function buildDesktopOptimusChatState(
  input: BuildDesktopOptimusChatStateInput,
): DeskChatState {
  const { thread, structure, visibleTurnItems, history, titleOf, cardKeyOf } = input;
  const messages = new Map(
    (structure?.messages ?? []).map((message) => [message.id, message] as const),
  );
  const entries: DeskChatEntry[] = [];

  const push = (
    entry: Pick<DeskChatEntry, "id" | "at" | "from" | "text"> & Partial<DeskChatEntry>,
  ) => {
    if (entry.text !== "" || (entry.pages?.length ?? 0) > 0) {
      entries.push({ pages: [], streaming: false, ...entry });
    }
  };

  const pushUserMessage = (
    id: string,
    at: DateTime.Utc,
    message: Pick<
      OrchestrationV2ConversationMessage,
      | "createdBy"
      | "creationSource"
      | "linkedSender"
      | "senderThreadId"
      | "scheduledTaskId"
      | "text"
      | "attachments"
    > & {
      readonly messageId: string;
      readonly isGuest?: boolean;
    },
  ) => {
    const byTao = isReaderUserMessage(message);
    const files = message.attachments.length;
    push({
      id,
      at: DateTime.formatIso(at),
      from: byTao ? "tao" : "agent",
      ...(byTao ? {} : { name: senderName(message, titleOf) }),
      text: [message.text.trim(), ...(files > 0 ? [`_Вкладень: ${files}_`] : [])]
        .filter(Boolean)
        .join("\n\n"),
    });
  };

  const shownUserMessageIds = new Set<string>();
  for (const { item } of visibleTurnItems) {
    const atUtc =
      item.startedAt ?? ("updatedAt" in item && item.updatedAt ? item.updatedAt : undefined);
    const at = atUtc ? DateTime.formatIso(atUtc) : thread.updatedAt;

    if (item.type === "user_message") {
      shownUserMessageIds.add(item.messageId);
      const fullMessage = messages.get(item.messageId);
      if (fullMessage?.notification !== undefined) continue;
      pushUserMessage(item.id, item.startedAt ?? item.updatedAt, {
        ...item,
        messageId: item.messageId,
        ...(fullMessage?.context?.guest !== undefined ? { isGuest: true } : {}),
      });
    } else if (item.type === "assistant_message") {
      const rawText = "text" in item ? item.text : (messages.get(item.messageId)?.text ?? "");
      if (
        "text" in item
          ? turnItemIsWithdrawnReply(item)
          : item.status === "cancelled" && rawText.length === 0 && !item.attachments?.length
      ) {
        continue;
      }
      const text = ownText(rawText);
      push({ id: item.id, at, from: "optimus", text, streaming: item.streaming });
    } else if (item.type === "proposed_plan") {
      push({ id: item.id, at, from: "optimus", text: item.markdown, streaming: item.streaming });
    } else if (item.type === "dynamic_tool" && item.status === "completed") {
      const page = htmlRenderFromToolItem(item);
      if (page !== undefined) {
        const shownPage: DeskChatPage = {
          pageId: page.attachmentId,
          title: page.title,
          cardKey: cardKeyOf(page.attachmentId),
        };
        const last = entries.at(-1);
        if (last?.from === "optimus" && last.text === "") {
          entries[entries.length - 1] = { ...last, pages: [...last.pages, shownPage] };
        } else {
          push({ id: item.id, at, from: "optimus", text: "", pages: [shownPage] });
        }
      }
      const sent = sentMessageFromToolItem(item)?.trim() ?? "";
      if (sent !== "") {
        push({ id: `${item.id}:sent`, at, from: "optimus", text: sent });
      }
    }
  }

  // Append queued messages waiting for the running turn to finish.
  if (structure !== null) {
    const queuedIds = new Set(
      structure.runs
        .filter((run) => run.status === "queued" && run.userMessageId !== null)
        .map((run) => run.userMessageId!),
    );
    for (const message of structure.messages) {
      if (!queuedIds.has(message.id) || shownUserMessageIds.has(message.id)) continue;
      pushUserMessage(message.id, message.createdAt, {
        ...message,
        messageId: message.id,
        ...(message.context?.guest !== undefined ? { isGuest: true } : {}),
      });
    }
  }

  const running =
    structure !== null
      ? structure.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status))
      : isThreadActivelyRunning(thread);
  const activity = running ? (activityFromRows(structure, visibleTurnItems) ?? "Працює") : null;
  const earlier = history?.hasMoreHistory === true ? (history.historyCursor ?? "earlier") : null;

  return {
    threadId: thread.id,
    environmentId: thread.environmentId,
    running,
    activity,
    entries,
    earlier,
  };
}

export function buildDesktopOptimusOutgoing(input: {
  readonly waitingAnswers: readonly CardAnswer[];
  readonly failedMessages: {
    readonly inField: CardAnswer | null;
    readonly next: readonly CardAnswer[];
  };
}): DeskOutgoingMessage[] {
  const out: DeskOutgoingMessage[] = [];
  const seen = new Set<string>();

  const appendFailed = (answer: CardAnswer) => {
    if (seen.has(answer.messageId)) return;
    seen.add(answer.messageId);
    out.push({
      requestId: answer.messageId,
      text: answer.text === IMAGES_ONLY || answer.text === FILES_ONLY ? "" : answer.text,
      attachmentCount: answer.imageCount,
      failed:
        answer.failed === "images-lost"
          ? "Вкладення не збереглися: додай їх ще раз."
          : "Спробуй ще раз.",
      missingAttachments: answer.failed === "images-lost",
    });
  };

  if (input.failedMessages.inField !== null) {
    appendFailed(input.failedMessages.inField);
  }
  for (const failed of input.failedMessages.next) {
    appendFailed(failed);
  }
  for (const waiting of input.waitingAnswers) {
    if (!waiting.toOptimus || seen.has(waiting.messageId)) continue;
    seen.add(waiting.messageId);
    out.push({
      requestId: waiting.messageId,
      text: waiting.text === IMAGES_ONLY || waiting.text === FILES_ONLY ? "" : waiting.text,
      attachmentCount: waiting.imageCount,
    });
  }
  return out;
}

export function deskAttachmentsToCardImages(
  attachments: readonly DeskAttachment[],
): CardSendAttachment[] {
  return attachments.map((attachment) =>
    isDeskFileAttachment(attachment)
      ? {
          type: "file" as const,
          id: ChatAttachmentId.make(attachment.id),
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
        }
      : {
          type: "image" as const,
          id: randomUUID(),
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          dataUrl: attachment.dataUrl,
        },
  );
}

export function stackItemToDeskCard(item: StackItem, environmentLabel: string): DeskCard {
  return {
    key: item.key,
    environmentId: item.environmentId,
    environmentLabel,
    threadId: item.threadId,
    projectId: item.thread.projectId,
    threadTitle: item.thread.title || item.label,
    label: item.label,
    ...(item.thread.modelSelection?.model === undefined
      ? {}
      : { model: item.thread.modelSelection.model }),
    kind: item.kind,
    title: item.summary,
    summary: item.summary,
    createdAt: item.createdAt,
    pageId: item.cardId,
    plain: null,
    ...(item.name === undefined ? {} : { name: item.name }),
    cardId: item.cardId,
    ...(item.hubCardId === undefined ? {} : { hubCardId: item.hubCardId }),
    ...(item.ticketId === undefined ? {} : { ticketId: item.ticketId }),
    ...(item.tier === undefined ? {} : { tier: item.tier }),
    ...(item.tierOverride === undefined ? {} : { tierOverride: item.tierOverride }),
  };
}

export function closedStackItemToDeskClosedCard(
  entry: ClosedStackItem,
  environmentLabel: string,
): DeskClosedCard {
  const { item } = entry;
  return {
    key: item.key,
    environmentId: item.environmentId,
    environmentLabel,
    threadId: item.threadId,
    projectId: item.thread.projectId,
    threadTitle: item.thread.title || item.label,
    label: item.label,
    ...(item.thread.modelSelection?.model === undefined
      ? {}
      : { model: item.thread.modelSelection.model }),
    title: item.summary,
    summary: item.summary,
    kind: item.kind,
    createdAt: item.createdAt,
    pageId: item.cardId,
    cardId: item.cardId,
    action: entry.reason,
    ...(entry.answerText === undefined ? {} : { answerText: entry.answerText }),
    ...(entry.signature === undefined ? {} : { signature: entry.signature }),
    closedAt: entry.closedAt,
    canReopen: entry.reason === "dismissed",
  };
}

export function workingThreadToDeskWork(
  thread: WorkingThread,
  environmentLabel: string,
  nowMs: number,
  stateOverride?: DeskWork["state"],
): DeskWork {
  const since =
    thread.timing.type === "running" ||
    thread.timing.type === "waiting" ||
    thread.timing.type === "answered"
      ? thread.timing.since
      : thread.timing.type === "back" ||
          thread.timing.type === "check" ||
          thread.timing.type === "schedule"
        ? thread.timing.at
        : new Date(nowMs).toISOString();
  const state: DeskWork["state"] =
    stateOverride ??
    (thread.running
      ? "running"
      : thread.timing.type === "answered"
        ? "answered"
        : thread.timing.type === "waiting"
          ? "waiting"
          : "later");

  return {
    key: thread.key,
    environmentId: thread.environmentId,
    threadId: thread.threadId,
    ...(thread.projectId === undefined ? {} : { projectId: thread.projectId }),
    environmentLabel,
    label: thread.label,
    ...(thread.threadTitle === undefined ? {} : { threadTitle: thread.threadTitle }),
    ...(thread.model === undefined ? {} : { model: thread.model }),
    text: thread.text,
    since,
    state,
    timingText: timingText(thread.timing, nowMs),
    stalled: thread.timing.type === "stalled",
  };
}

export interface OptimusSlashCatalogTarget {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly cwd: string | null;
}

export function useOptimusSlashCatalog(
  target: OptimusSlashCatalogTarget | null,
  active: boolean,
): DeskSlashCatalog | null {
  const providers = useAtomValue(
    target ? providersIgnoringCheckedAtAtom(target.environmentId) : EMPTY_PROVIDERS_ATOM,
  );
  const provider =
    target === null
      ? null
      : (providers.find((candidate) => candidate.instanceId === target.instanceId) ??
        providers.find((candidate) => candidate.status === "ready") ??
        providers[0] ??
        null);

  const { scanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId: active && target ? target.environmentId : null,
    gitCwd: active && target ? target.cwd : null,
    instanceId: active && provider ? provider.instanceId : undefined,
  });

  if (target === null || provider === null) return null;

  const rawSkills = resolveProviderSkillsForCwd(provider, target.cwd);
  const rawSlashCommands = resolveProviderSlashCommandsForCwd(provider, target.cwd);
  const menuSkills = getProviderSkillsForSlashMenu(rawSkills, true);
  const menuSlashCommands = getProviderSlashCommandsForSlashMenu(
    rawSlashCommands,
    rawSkills,
    provider.driver,
    true,
  );

  const deduped = dedupeSlashMenuItems([
    ...menuSlashCommands.map((command) => ({ type: "provider-slash-command" as const, command })),
    ...menuSkills.map((skill) => ({ type: "skill" as const, skill })),
  ]);

  const slashCommands: DeskSlashCommand[] = [];
  const skills: DeskSkill[] = [];
  for (const item of deduped) {
    if (item.type === "provider-slash-command") {
      slashCommands.push({
        name: item.command.name,
        ...(item.command.description ? { description: item.command.description } : {}),
        ...(item.command.input?.hint ? { hint: item.command.input.hint } : {}),
      });
    } else {
      skills.push({
        name: item.skill.name,
        ...(item.skill.displayName ? { displayName: item.skill.displayName } : {}),
        ...(item.skill.description ? { description: item.skill.description } : {}),
        ...(item.skill.shortDescription ? { shortDescription: item.skill.shortDescription } : {}),
        ...(item.skill.scope ? { scope: item.skill.scope } : {}),
      });
    }
  }

  return {
    slashCommands,
    skills,
    loading: scanning,
  };
}
