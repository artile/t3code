import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import {
  clearApprovalThread,
  readApprovalThread,
  saveApprovalThread,
} from "../cosmos/linkApprovalSettings.ts";
import { authLocationFlags, type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";

/** The setting is a file of the state directory, so these work whether or not its server runs. */
const inStateDirectory = Effect.fn("linkApproval.inStateDirectory")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  run: Effect.Effect<A, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel);
  return yield* run.pipe(
    Effect.provide(ServerSecretStore.layer.pipe(Layer.provideMerge(ServerConfig.layer(config)))),
  );
});

const onCommand = Command.make("on", {
  ...authLocationFlags,
  threadId: Argument.String("thread-id").pipe(
    Argument.withDescription("The thread that shows the cards."),
  ),
}).pipe(
  Command.withDescription(
    "Ask you on a card before a linked environment starts work or changes rights here. Works at once, for every link.",
  ),
  Command.withHandler((flags) =>
    inStateDirectory(flags, saveApprovalThread(ThreadId.make(flags.threadId))).pipe(
      Effect.andThen(
        Console.log(
          `On: the cards come to thread ${flags.threadId}. A client that a linked machine paired here earlier keeps its access: look for "via" in Settings → Sharing & access.`,
        ),
      ),
    ),
  ),
);

const statusCommand = Command.make("status", authLocationFlags).pipe(
  Command.withDescription("Show whether linked environments need your yes here."),
  Command.withHandler((flags) =>
    inStateDirectory(flags, readApprovalThread).pipe(
      Effect.flatMap((threadId) =>
        Console.log(threadId === null ? "Off" : `On: the cards come to thread ${threadId}.`),
      ),
    ),
  ),
);

const offCommand = Command.make("off", authLocationFlags).pipe(
  Command.withDescription("Let linked environments act here with the access of their link."),
  Command.withHandler((flags) =>
    inStateDirectory(flags, clearApprovalThread).pipe(Effect.andThen(Console.log("Off"))),
  ),
);

export const linkApprovalCommand = Command.make("link-approval").pipe(
  Command.withDescription("Your yes for what linked environments start here."),
  Command.withSubcommands([onCommand, statusCommand, offCommand]),
);
