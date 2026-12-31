import * as Schema from "effect/Schema";

export class ConfigError extends Schema.TaggedError<ConfigError>()("ConfigError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class OptimusCliError extends Schema.TaggedError<OptimusCliError>()("OptimusCliError", {
  command: Schema.String,
  message: Schema.String,
  exitCode: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {}

export class T3DbError extends Schema.TaggedError<T3DbError>()("T3DbError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class T3SendError extends Schema.TaggedError<T3SendError>()("T3SendError", {
  timedOut: Schema.Boolean,
  retryable: Schema.Boolean,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class BridgeError extends Schema.TaggedError<BridgeError>()("BridgeError", {
  path: Schema.String,
  message: Schema.String,
  status: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {}

export class ElevenLabsError extends Schema.TaggedError<ElevenLabsError>()("ElevenLabsError", {
  method: Schema.String,
  path: Schema.String,
  message: Schema.String,
  status: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {}

export class LockError extends Schema.TaggedError<LockError>()("LockError", {
  lockPath: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
