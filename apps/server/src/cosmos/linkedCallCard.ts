import type { ClientModes } from "../mcp/McpInvocationContext.ts";
import {
  ANSWER_SIGNATURE,
  answeredPageNames,
  isLinkApprovalCard,
} from "@t3tools/shared/cardSignature";

import type { QuestionCard } from "./questionCard.ts";

/** One call of a linked environment, as the reader decides on it. */
export interface LinkedCall {
  /** The name the link got when it was paired. */
  readonly link: string;
  /** The title of the asking thread, in the caller's own words. */
  readonly sender: string | null;
  readonly tool: string;
  readonly project: { readonly title: string; readonly folder: string } | undefined;
  readonly threads: ReadonlyArray<{ readonly role: string; readonly title: string }>;
  /** What an agent asked, when the call answers it for the reader. */
  readonly answers: string | undefined;
  /** The scheduled task it names, as it is now. */
  readonly scheduled: { readonly title: string; readonly prompt: string } | undefined;
  readonly modes: ClientModes;
  /** Everything the yes is for. */
  readonly args: Readonly<Record<string, unknown>>;
}

export const YES = "Дозволити один раз";
export const NO = "Ні";

const TOOLS: Readonly<Record<string, string>> = {
  t3_thread_launch: "новий тред",
  t3_thread_import: "перенести сюди тред",
  t3_thread_transfer: "копія треду",
  t3_thread_configure: "змінити модель треду",
  t3_thread_update: "змінити назву треду",
  t3_pending_request: "відповісти на запитання агента замість тебе",
  schedule_task: "запланована задача",
  run_scheduled_task_now: "запустити заплановану задачу",
  delete_scheduled_task: "видалити заплановану задачу",
  t3_workflow: "запустити або змінити workflow",
  t3_project_create: "новий проєкт",
  t3_project_clone: "новий проєкт із репозиторію",
  t3_project_update: "змінити проєкт",
  t3_project_delete: "видалити проєкт",
  t3_environment_preferences_update: "змінити налаштування T3",
  t3_mcp_server_update: "змінити MCP-сервер",
  t3_environment_link: "зв'язати ще одну машину",
  t3_environment_unlink: "розірвати зв'язок з машиною",
};

/** The text a call carries for an agent. */
const TASK_FIELDS = ["message", "prompt", "text", "continuationPrompt"];
const TASK_LIMIT = 24_000;
const FIELD_LIMIT = 4000;

/**
 * Characters that a screen does not show, or that turn the reading order around. They could make
 * the card say something else than what runs.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const isEmoji = /\p{Extended_Pictographic}$/u;
/** Wide enough to push the rest of a line out of its place. */
const GAP = /[^\S\n]{9,}/g;
const visible = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(HIDDEN, (char, at: number, whole: string) =>
      char === "\n" || char === "\t" || (char === "\ufe0f" && isEmoji.test(whole.slice(0, at)))
        ? char
        : `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`,
    )
    .replace(GAP, ({ length }) => ` ⟨пробілів: ${length}⟩ `)
    .replace(/\n(?:[^\S\n]*\n){2,}/g, "\n\n");
const oneLine = (text: string) => visible(text).replace(/\s+/g, " ").trim();

const cut = (text: string, limit: number) => {
  if (text.length <= limit) return text;
  const tail = Math.floor(limit / 4);
  return `${text.slice(0, limit - tail)}\n⚠ НЕ ПОКАЗАНО ${text.length - limit} символів з ${text.length}. Якщо не певен, вибери «${NO}».\n${text.slice(-tail)}`;
};
const asLine = (value: unknown) =>
  cut(oneLine(typeof value === "string" ? value : (JSON.stringify(value) ?? "")), FIELD_LIMIT);

const WORKSPACES: Readonly<Record<string, string>> = {
  root: "сама тека проєкту",
  worktree: "нова робоча копія",
  existing_worktree: "робоча копія, яка вже є (шлях у параметрах)",
};
const workspaceText = ({ tool, args }: LinkedCall) => {
  const { bundle, scratch, worktreePath, workspaceStrategy: strategy } = args;
  if (bundle !== undefined) return WORKSPACES.worktree;
  if (scratch !== undefined) return "нова тека без проєкту";
  if (worktreePath !== undefined) return WORKSPACES.existing_worktree;
  if (tool === "t3_thread_import") return WORKSPACES.root;
  return typeof strategy === "object" && strategy !== null && "type" in strategy
    ? (WORKSPACES[String(strategy.type)] ?? "дивись параметри")
    : "як у налаштуваннях проєкту";
};

const whatFor = ({ tool, args }: LinkedCall) => {
  if (tool === "schedule_task" && args.scheduledTaskId !== undefined)
    return "змінити заплановану задачу";
  if (tool === "t3_thread_transfer" && args.action === "merge_back") return "влити тред в інший";
  return TOOLS[tool] ?? `виклик ${tool}`;
};

/**
 * The card's own words are facts this server checked. All that the caller wrote stands apart, in
 * frames, so that no text of its own can pass for a line of the card.
 */
export function renderLinkedCall(
  call: LinkedCall,
): Pick<QuestionCard, "title" | "question" | "context" | "quotes"> {
  const link = oneLine(call.link.replace(/^T3 Code · /, "")) || "інша машина";
  const starts = call.tool === "t3_thread_launch" || call.tool === "t3_thread_import";
  const tasks = TASK_FIELDS.flatMap((field) => {
    const text = call.args[field];
    return typeof text === "string" && text.trim() !== "" ? [{ field, text }] : [];
  });
  const others = Object.entries(call.args).filter(
    ([key, value]) =>
      value !== undefined &&
      !tasks.some(({ field }) => field === key) &&
      !(key === "projectId" && call.project !== undefined),
  );
  const { scheduled } = call;
  // A link can rename its own thread, so a title is no word of the card either.
  const here = [
    ...call.threads.map(({ role, title }) => `${role}: ${asLine(title)}`),
    ...(call.answers === undefined ? [] : [`Запитання агента: ${asLine(call.answers)}`]),
    ...(scheduled === undefined
      ? []
      : [
          `Задача: ${asLine(scheduled.title)}`,
          `Робить зараз:\n${cut(visible(scheduled.prompt), TASK_LIMIT)}`,
        ]),
  ];
  const context = [
    ...(call.tool in TOOLS ? [] : [`Виклик: ${call.tool}`]),
    ...(call.project === undefined
      ? []
      : [`Проєкт: ${oneLine(call.project.title)}, ${oneLine(call.project.folder)}`]),
    ...(starts ? [`Де працює: ${workspaceText(call)}`] : []),
    ...(call.args.bundle === undefined && call.args.scratch === undefined
      ? []
      : ["⚠ Разом ідуть файли. Тут їх не видно."]),
    `Права: до ${call.modes.runtimeMode}, ${call.modes.interactionMode}`,
    `Нижче в рамках: ${[
      ...tasks.map(({ text }) => `завдання (символів: ${text.length})`),
      ...(here.length === 0 ? [] : ["про що йдеться на цій машині"]),
      `параметри (${others.length})`,
    ].join(", ")}.`,
  ].join("\n");
  return {
    title: `${link} просить дозволу на цій машині`,
    question: `Дозволити для ${link}: ${whatFor(call)}${call.project === undefined ? "" : ` у «${cut(oneLine(call.project.title), 120)}»`}?`,
    context,
    quotes: [
      ...tasks.map(({ text }) => ({
        title: "Завдання, слова агента",
        text: cut(visible(text), TASK_LIMIT),
      })),
      ...(here.length === 0
        ? []
        : [{ title: "Про що йдеться на цій машині", text: here.join("\n") }]),
      {
        title: "Параметри, слова агента",
        text: [
          ...others.map(([key, value]) => `${oneLine(key)}: ${asLine(value)}`),
          `Його тред: ${call.sender === null ? "не назвав" : `${asLine(call.sender)} (T3 не перевіряє)`}`,
        ].join("\n"),
      },
    ],
  };
}

const APPROVAL_KEY = /^ключ картки ([0-9a-f]{32})$/;
export const approvalKeyLine = (key: string) => `ключ картки ${key}`;

/**
 * What the reader's message says to one approval card, or null when it answers none. Only the bare
 * option is a yes: a condition in a comment would be lost on the way.
 */
export function readApprovalAnswer(text: string) {
  const names = answeredPageNames(text);
  const [name] = names;
  if (name === undefined || names.length !== 1 || !isLinkApprovalCard(name)) return null;
  const lines = text.split("\n");
  const key = lines.map((line) => APPROVAL_KEY.exec(line.trim())?.[1]).find((it) => it) ?? null;
  const said = lines
    .filter(
      (line) => !line.trim().startsWith(ANSWER_SIGNATURE.trim()) && !APPROVAL_KEY.test(line.trim()),
    )
    .join("\n")
    .trim();
  const yes = said === `✓ ${YES}`;
  return {
    name,
    key,
    yes,
    comment: yes ? "" : said.replace(new RegExp(`^✓ (?:${YES}|${NO})(?:\\n|$)`), "").trim(),
  };
}
