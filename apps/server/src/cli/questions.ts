import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import {
  clearQuestionSettings,
  readQuestionSettings,
  saveQuestionSettings,
} from "../cosmos/questionSettings.ts";
import { authLocationFlags, type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";

/** The settings are a file of the state directory, so these work whether or not its server runs. */
const inStateDirectory = Effect.fn("questions.inStateDirectory")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  run: Effect.Effect<A, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel);
  return yield* run.pipe(
    Effect.provide(ServerSecretStore.layer.pipe(Layer.provideMerge(ServerConfig.layer(config)))),
  );
});

const setCommand = Command.make("set", {
  ...authLocationFlags,
  url: Flag.String("url").pipe(Flag.withDescription("Aplink's address.")),
}).pipe(
  Command.withDescription(
    "Send this server's open questions to Aplink. Reads the token from standard input, and never prints it.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const stdio = yield* Stdio.Stdio;
      const token = yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString);
      const url = yield* inStateDirectory(
        flags,
        saveQuestionSettings({ url: flags.url, token }),
      ).pipe(
        Effect.catchTags({
          QuestionSettingsInvalidError: (error) =>
            Effect.fail(new CliError.UserError({ cause: error, userMessage: error.message })),
        }),
      );
      yield* Console.log(
        `On: open questions go to ${url}. A running server starts within a minute.`,
      );
    }),
  ),
);

const statusCommand = Command.make("status", authLocationFlags).pipe(
  Command.withDescription("Show whether this server sends its open questions, and where."),
  Command.withHandler((flags) =>
    inStateDirectory(flags, readQuestionSettings).pipe(
      Effect.flatMap((settings) =>
        Console.log(settings === null ? "Off" : `On: open questions go to ${settings.url}.`),
      ),
    ),
  ),
);

const offCommand = Command.make("off", authLocationFlags).pipe(
  Command.withDescription("Stop sending open questions, and forget the token."),
  Command.withHandler((flags) =>
    inStateDirectory(flags, clearQuestionSettings).pipe(Effect.andThen(Console.log("Off"))),
  ),
);

export const questionsCommand = Command.make("questions").pipe(
  Command.withDescription("Send the questions that wait for you to Aplink."),
  Command.withSubcommands([setCommand, statusCommand, offCommand]),
);
