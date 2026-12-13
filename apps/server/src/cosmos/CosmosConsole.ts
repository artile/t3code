/**
 * Fork: reads the CosmOS console file (`org/t3-console.toml` from the CosmOS repo) that binds
 * T3 projects to CosmOS Organizations/Projects and names the HQ control room. The path comes from
 * `T3CODE_COSMOS_CONSOLE`; with no path or an unreadable file, CosmOS features stay off.
 */
import { CosmosConsoleConfig } from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { parse as parseToml } from "smol-toml";

export const COSMOS_CONSOLE_ENV = "T3CODE_COSMOS_CONSOLE";

const ConsoleFile = Schema.Struct({
  hq: Schema.Struct({
    url: Schema.String,
    decisions_url: Schema.optionalKey(Schema.String),
    decisions_count_url: Schema.optionalKey(Schema.String),
  }),
  binding: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        organization: Schema.String,
        project: Schema.String,
        t3_project: Schema.String,
      }),
    ),
  ),
});

const decodeConsoleFile = Schema.decodeUnknownOption(ConsoleFile);
const decodeConsoleConfig = Schema.decodeUnknownOption(CosmosConsoleConfig);

/** Parses the console file text. A file that does not match the shape gives nothing. */
export function parseCosmosConsole(text: string): Option.Option<CosmosConsoleConfig> {
  let raw: unknown;
  try {
    raw = parseToml(text);
  } catch {
    return Option.none();
  }
  return Option.flatMap(decodeConsoleFile(raw), (file) => {
    const hqUrl = file.hq.url.replace(/\/+$/, "");
    return decodeConsoleConfig({
      hqUrl,
      decisionsUrl: file.hq.decisions_url ?? `${hqUrl}/decisions`,
      ...(file.hq.decisions_count_url === undefined
        ? {}
        : { decisionsCountUrl: file.hq.decisions_count_url }),
      bindings: (file.binding ?? []).map((binding) => ({
        organization: binding.organization,
        project: binding.project,
        t3Project: binding.t3_project,
      })),
    });
  });
}

/** Reads the console file on each call, so edits apply on the next config snapshot. */
export const readCosmosConsole = Effect.fn("CosmosConsole.read")(function* () {
  const path = yield* Config.String(COSMOS_CONSOLE_ENV).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  if (Option.isNone(path) || path.value.trim() === "") return Option.none<CosmosConsoleConfig>();
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(path.value.trim()).pipe(Effect.option);
  return Option.flatMap(text, parseCosmosConsole);
});
