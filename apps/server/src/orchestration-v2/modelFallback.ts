/** Fork: picks what a thread does after its model failed: try again, or go on with another model. */
import { CommandId, MessageId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  WORKSPACE_MISSING_ERROR_CODE,
} from "@t3tools/contracts/orchestrationV2";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import type { ModelFallbackGroup, ModelFallbackMember } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import { isVersionedLine, modelLine, modelsOfLine } from "@t3tools/shared/modelLines";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";

const PREFIX = "model-fallback:";
/** A failed model gets one more try before the thread leaves it. */
const TRIES_PER_MODEL = 2;
export const RETRY_DELAY_MS = 15_000;
/** Older failures stay as they are, so a new chain or a restart does not wake old threads. */
export const MAX_FAILURE_AGE_MS = 10 * 60_000;
/** A turn that worked this long starts the count of tries again. */
const PRODUCTIVE_TURN_MS = 10 * 60_000;

/** Another model cannot fix these, or a person must decide. */
const NEVER_CODES: ReadonlySet<string> = new Set(["oom_kill", WORKSPACE_MISSING_ERROR_CODE]);

export type ModelFallbackStep =
  | { readonly type: "retry"; readonly dueAtMs: number }
  | { readonly type: "switch"; readonly to: ModelSelection }
  | { readonly type: "none" };

const modelKey = (selection: Pick<ModelSelection, "instanceId" | "model">) =>
  `${selection.instanceId}\n${selection.model}`;

export const fallbackMessageId = (runId: RunId) => MessageId.make(`${PREFIX}${runId}`);
export const fallbackCommandId = (runId: RunId, step: string) =>
  CommandId.make(`${PREFIX}${step}:${runId}`);

/** The failed run and the failed runs before it that this fallback itself continued, newest first. */
export function fallbackStreak(
  failed: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
): ReadonlyArray<OrchestrationV2Run> {
  const streak = [failed];
  for (let current = failed; ;) {
    const workedMs =
      current.startedAt === null || current.completedAt === null
        ? 0
        : DateTime.toEpochMillis(current.completedAt) - DateTime.toEpochMillis(current.startedAt);
    if (workedMs >= PRODUCTIVE_TURN_MS || !current.userMessageId.startsWith(PREFIX)) return streak;
    const sourceId = current.userMessageId.slice(PREFIX.length);
    const source = runs.find((run) => run.id === sourceId);
    if (source === undefined || streak.includes(source)) return streak;
    streak.push(source);
    current = source;
  }
}

/** The provider has no such model, as when a new version is not in the account yet. */
const isUnknownModel = (failure: OrchestrationV2ProviderFailure) =>
  /unknown provider for model|did not accept the model|model.{0,80}(?:not found|not supported|does not exist|not available)/i.test(
    failure.message,
  );

/** Each provider names its effort setting differently. */
const EFFORT_IDS: ReadonlySet<string> = new Set([
  "effort",
  "reasoningEffort",
  "thought_level",
  "variant",
]);

/** The replacement works as hard as the model it replaces, when it has the same level. */
function withEffortOf(
  from: ModelSelection,
  options: NonNullable<ModelSelection["options"]>,
  target: ServerProvider["models"][number] | undefined,
): NonNullable<ModelSelection["options"]> {
  const effort = from.options?.find((option) => EFFORT_IDS.has(option.id))?.value;
  const setting = target?.capabilities?.optionDescriptors?.find(
    (descriptor) => descriptor.type === "select" && EFFORT_IDS.has(descriptor.id),
  );
  if (
    typeof effort !== "string" ||
    setting?.type !== "select" ||
    !setting.options.some((option) => option.id === effort)
  )
    return options;
  return [
    ...options.filter((option) => option.id !== setting.id),
    { id: setting.id, value: effort },
  ];
}

const isMember = (member: ModelFallbackMember, selection: ModelSelection) =>
  member.instanceId === selection.instanceId && member.line === modelLine(selection.model);

export function modelFallbackStep(input: {
  readonly failed: OrchestrationV2Run;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly failure: OrchestrationV2ProviderFailure | null;
  readonly groups: ReadonlyArray<ModelFallbackGroup>;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** What people picked lately, newest first: gives the options, and which Gemini. */
  readonly recent: ReadonlyArray<ModelSelection>;
  readonly isInstanceEnabled: (instanceId: ModelSelection["instanceId"]) => boolean;
  readonly nowMs: number;
}): ModelFallbackStep {
  const { failed, failure, groups, providers, recent, nowMs } = input;
  if (
    failure === null ||
    failure.class === "validation_error" ||
    failure.class === "permission_error" ||
    (failure.code !== null && NEVER_CODES.has(failure.code))
  )
    return { type: "none" };

  const group = groups.find(({ members }) =>
    members.some((member) => isMember(member, failed.modelSelection)),
  );
  if (group === undefined) return { type: "none" };

  const streak = fallbackStreak(failed, input.runs);
  const failedKey = modelKey(failed.modelSelection);
  const tries = streak.filter((run) => modelKey(run.modelSelection) === failedKey).length;
  const limited = failure.class === "usage_limit";
  const unknown = !limited && isUnknownModel(failure);
  if (!limited && !unknown && tries < TRIES_PER_MODEL) {
    const endedMs = DateTime.toEpochMillis(failed.completedAt ?? failed.requestedAt);
    return { type: "retry", dueAtMs: endedMs + RETRY_DELAY_MS };
  }

  const tried = new Set(streak.map((run) => modelKey(run.modelSelection)));
  const pickFrom = (member: ModelFallbackMember): ModelSelection | undefined => {
    const provider = providers.find((entry) => entry.instanceId === member.instanceId);
    if (
      provider === undefined ||
      !provider.enabled ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      !isProviderAvailable(provider) ||
      !input.isInstanceEnabled(member.instanceId)
    )
      return undefined;
    const lastPicked = recent.find((selection) => isMember(member, selection));
    const listed = modelsOfLine(
      provider.models.map((model) => model.slug),
      member.line,
    );
    const ordered =
      !isVersionedLine(member.line) && lastPicked && listed.includes(lastPicked.model)
        ? [lastPicked.model, ...listed.filter((slug) => slug !== lastPicked.model)]
        : listed;
    const model = ordered.find(
      (slug) =>
        !tried.has(modelKey({ instanceId: member.instanceId, model: slug })) &&
        exhaustedUsageWindow(provider, nowMs, slug) === undefined,
    );
    if (model === undefined) return undefined;
    return createModelSelection(
      member.instanceId,
      model,
      withEffortOf(
        failed.modelSelection,
        lastPicked?.options ?? [],
        provider.models.find((entry) => entry.slug === model),
      ),
    );
  };

  const { members } = group;
  const at = members.findIndex((member) => isMember(member, failed.modelSelection));
  // An unknown new version steps back to the one before it. Otherwise the line's turn is over.
  const own = unknown ? pickFrom(members[at]!) : undefined;
  if (own) return { type: "switch", to: own };
  for (const member of [...members.slice(at + 1), ...members.slice(0, at)]) {
    // One account shares its limit between its models.
    if (limited && member.instanceId === failed.modelSelection.instanceId) continue;
    if (streak.some((run) => isMember(member, run.modelSelection))) continue;
    const to = pickFrom(member);
    if (to) return { type: "switch", to };
  }
  return { type: "none" };
}

const DRIVER_NAMES: Record<string, string> = {
  claudeAgent: "Claude",
  codex: "Codex",
  antigravity: "Gemini",
  opencode: "OpenCode",
};

function modelName(selection: ModelSelection, providers: ReadonlyArray<ServerProvider>) {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  return (
    provider?.models.find((model) => model.slug === selection.model)?.name ??
    `${DRIVER_NAMES[provider?.driver ?? ""] ?? selection.instanceId} ${selection.model}`
  );
}

function durationUk(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} хв`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} год` : `${Math.round(hours / 24)} дн`;
}

/** The line the thread shows, such as "Opus 5.6 → GPT-6.1 Sol: ліміт, скидання через 3 год". */
export function modelFallbackSummary(input: {
  readonly from: ModelSelection;
  readonly to: ModelSelection | null;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly nowMs: number;
}): string {
  const { from, to, failure, providers, nowMs } = input;
  const resetMs = failure.resetAt ? Date.parse(failure.resetAt) - nowMs : Number.NaN;
  const reason =
    failure.class === "usage_limit"
      ? resetMs > 0
        ? `ліміт, скидання через ${durationUk(resetMs)}`
        : "ліміт"
      : isUnknownModel(failure)
        ? "провайдер не знає цієї моделі"
        : "збій провайдера";
  const name = modelName(from, providers);
  return to === null
    ? `${name}: ${reason}, пробую ще раз`
    : `${name} → ${modelName(to, providers)}: ${reason}`;
}
