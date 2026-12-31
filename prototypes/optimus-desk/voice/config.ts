// oxlint-disable effecttsgo/node-builtin-import -- standalone Bun/Effect voice service
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ConfigError } from "./errors.ts";

export const VoiceOptionSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  note: Schema.optional(Schema.String),
});
export type VoiceOption = typeof VoiceOptionSchema.Type;

export const VoiceConfigSchema = Schema.Struct({
  testThread: Schema.String,
  optimusThread: Schema.String,
  voices: Schema.Array(VoiceOptionSchema),
  englishVoice: Schema.String,
  agentId: Schema.optional(Schema.NullOr(Schema.String)),
  realtimeModel: Schema.optional(Schema.NullOr(Schema.String)),
});
export type VoiceConfig = typeof VoiceConfigSchema.Type;

export const EnvironmentConfigSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});
export type EnvironmentConfig = typeof EnvironmentConfigSchema.Type;

export const DeskConfigSchema = Schema.Struct({
  voice: VoiceConfigSchema,
  optimus: Schema.Struct({
    environmentId: Schema.String,
    threadId: Schema.optional(Schema.String),
  }),
  environments: Schema.optional(Schema.Array(EnvironmentConfigSchema)),
});
export type DeskConfig = typeof DeskConfigSchema.Type;

export const ActionStatusSchema = Schema.Literals([
  "draft",
  "sending",
  "sent",
  "running",
  "done",
  "failed",
  "cancelled",
]);
export type ActionStatus = typeof ActionStatusSchema.Type;

export const ActionTargetSchema = Schema.Literals(["test", "live"]);
export type ActionTarget = typeof ActionTargetSchema.Type;

export const ActionRecordSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  status: ActionStatusSchema,
  idea: Schema.optional(Schema.Boolean),
  target: Schema.optional(Schema.NullOr(ActionTargetSchema)),
  callId: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  reply: Schema.optional(Schema.NullOr(Schema.String)),
  messageId: Schema.optional(Schema.NullOr(Schema.String)),
  runId: Schema.optional(Schema.NullOr(Schema.String)),
  link: Schema.optional(Schema.NullOr(Schema.String)),
});
export type ActionRecord = typeof ActionRecordSchema.Type;

export const CallRecordSchema = Schema.Struct({
  call: Schema.String,
  ended: Schema.Boolean,
  since: Schema.Number,
  target: ActionTargetSchema,
  sending: Schema.optional(Schema.Boolean),
});
export type CallRecord = typeof CallRecordSchema.Type;

export const CallsMapSchema = Schema.Record(Schema.String, CallRecordSchema);
export type CallsMap = typeof CallsMapSchema.Type;

export const ActionListSchema = Schema.Array(ActionRecordSchema);

export interface VoiceRuntimePaths {
  readonly stateDir: string;
  readonly configPath: string;
  readonly t3Home: string;
  readonly optimusBin: string;
  readonly bridgeSocket: string;
  readonly voiceSocket: string;
  readonly lockPath: string;
}

export const DEFAULT_OPTIMUS_CANDIDATES = [
  "/Users/tao/Tools/optimus/optimus",
  "/Users/tao/Tools/first-mate/optimus",
  "/Users/tao/Tools/optimus/fm",
  "/Users/tao/Tools/first-mate/fm",
] as const;

export const SECRET_ENV_PATTERN = /KEY|SECRET|TOKEN|INFISICAL|^T3CODE_/i;

export function sanitizeChildEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !SECRET_ENV_PATTERN.test(key)) {
      clean[key] = value;
    }
  }
  return clean;
}

export function resolveStateDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return env.OPTIMUS_DESK_STATE || NodePath.join(NodeOS.homedir(), ".local/state/optimus-desk");
}

export function resolveT3Home(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return env.OPTIMUS_DESK_T3_HOME || NodePath.join(NodeOS.homedir(), ".t3/userdata");
}

export function resolveOptimusBin(
  env: Readonly<Record<string, string | undefined>> = process.env,
  candidates: readonly string[] = DEFAULT_OPTIMUS_CANDIDATES,
): string {
  if (env.OPTIMUS_BIN) return env.OPTIMUS_BIN;
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  return candidates[0] ?? "/Users/tao/Tools/optimus/optimus";
}

export function resolveRuntimePaths(
  env: Readonly<Record<string, string | undefined>> = process.env,
): VoiceRuntimePaths {
  const stateDir = resolveStateDir(env);
  return {
    stateDir,
    configPath: NodePath.join(stateDir, "config.json"),
    t3Home: resolveT3Home(env),
    optimusBin: resolveOptimusBin(env),
    bridgeSocket: NodePath.join(stateDir, "bridge.sock"),
    voiceSocket: NodePath.join(stateDir, "voice.sock"),
    lockPath: NodePath.join(stateDir, "voice.lock"),
  };
}

export function farMachineLabel(desk: DeskConfig): string {
  const other = desk.environments?.find((env) => env.id !== desk.optimus.environmentId);
  return other?.label ?? "cosmobox";
}

const decodeDeskConfigJson = Schema.decodeUnknownEffect(Schema.fromJsonString(DeskConfigSchema));

export const loadDeskConfig = Effect.fn("Config.loadDeskConfig")(function* (configPath: string) {
  const rawText = yield* Effect.try({
    try: () => NodeFS.readFileSync(configPath, "utf8"),
    catch: (cause) =>
      new ConfigError({
        message: `Failed to read desk config at ${configPath}`,
        cause,
      }),
  });
  return yield* decodeDeskConfigJson(rawText).pipe(
    Effect.mapError(
      (cause) =>
        new ConfigError({
          message: `Invalid desk config at ${configPath}: ${cause.message}`,
          cause,
        }),
    ),
  );
});

export const readAgentId = Effect.fn("Config.readAgentId")(function* (configPath: string) {
  const desk = yield* loadDeskConfig(configPath);
  return desk.voice.agentId ?? undefined;
});
