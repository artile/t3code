import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

const QUESTIONS_SECRET = "aplink-operator-questions";

/**
 * Where this server tells of the questions that wait for the reader. A list from any other server
 * closes the reader's real questions, so the settings also name the one state directory they are
 * for: a copied home, or one restored elsewhere, stays silent. Never read from the environment,
 * which a test server started by an agent inherits.
 */
const StoredSettings = Schema.fromJsonString(
  Schema.Struct({ url: Schema.String, token: Schema.String, secretsDir: Schema.String }),
);
const decodeSettings = Schema.decodeEffect(StoredSettings);
const encodeSettings = Schema.encodeEffect(StoredSettings);

export class QuestionSettingsInvalidError extends Schema.TaggedError<QuestionSettingsInvalidError>()(
  "QuestionSettingsInvalidError",
  { field: Schema.Literals(["url", "token"]) },
) {
  override get message(): string {
    return this.field === "url"
      ? "Use an https address, or http on this machine, with no user name, query or fragment."
      : "The token is empty or has spaces in it. Pass it on standard input.";
  }
}

export interface QuestionSettings {
  readonly url: string;
  readonly token: string;
}

const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\])$/;

const ownDirectory = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const { secretsDir } = yield* ServerConfig.ServerConfig;
  return yield* fileSystem.realPath(secretsDir);
});

/** Null when nothing is set for this state directory. */
export const readQuestionSettings = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const stored = yield* secrets.get(QUESTIONS_SECRET);
  if (Option.isNone(stored)) return null;
  const settings = yield* decodeSettings(new TextDecoder().decode(stored.value));
  if (settings.secretsDir !== (yield* ownDirectory)) return null;
  return { url: settings.url, token: settings.token } satisfies QuestionSettings;
}).pipe(Effect.orElseSucceed(() => null));

export const saveQuestionSettings = Effect.fn("questionSettings.save")(function* (
  input: QuestionSettings,
) {
  const parsed = URL.parse(input.url.trim());
  if (
    parsed === null ||
    !(
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" && LOOPBACK.test(parsed.hostname))
    ) ||
    `${parsed.username}${parsed.password}${parsed.search}${parsed.hash}` !== ""
  ) {
    return yield* new QuestionSettingsInvalidError({ field: "url" });
  }
  const token = input.token.trim();
  if (token === "" || /\s/.test(token)) {
    return yield* new QuestionSettingsInvalidError({ field: "token" });
  }
  const url = parsed.href.replace(/\/+$/, "");
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const json = yield* encodeSettings({ url, token, secretsDir: yield* ownDirectory });
  yield* secrets.set(QUESTIONS_SECRET, new TextEncoder().encode(json));
  return url;
});

export const clearQuestionSettings = ServerSecretStore.ServerSecretStore.pipe(
  Effect.flatMap((secrets) => secrets.remove(QUESTIONS_SECRET)),
);
