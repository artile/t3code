import { CardTier } from "@t3tools/contracts/cosmosConsole";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse } from "smol-toml";
import { COSMOS_CONSOLE_ENV } from "./CosmosConsole.ts";

interface Project {
  readonly workspaceRoot?: string | undefined;
  readonly projectSlug?: string | undefined;
  readonly client?: string | undefined;
  readonly title?: string | undefined;
}

const normalize = (value: string) => value.toLowerCase().replace(/\/+$/, "");
const isEntry = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const isTier = Schema.is(CardTier);

function parseProjects(text: string) {
  return Object.entries(parse(text))
    .flatMap(([root, entry]) => {
      if (!isEntry(entry)) return [];
      return [
        {
          root: normalize(root),
          tier: isTier(entry.tier) ? entry.tier : undefined,
          coop: typeof entry.coop === "string" ? entry.coop : undefined,
        },
      ];
    })
    .sort((a, b) => b.root.length - a.root.length);
}

const DEFAULT_PROJECTS_TOML_PATHS = [
  "/Users/tao/Tools/optimus/projects.toml",
  "/Users/tao/Tools/first-mate/projects.toml",
] as const;

export const makeProjectTierResolver = Effect.fn("ProjectTierResolver.make")(function* (
  defaultPaths: ReadonlyArray<string> = DEFAULT_PROJECTS_TOML_PATHS,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configuredFile = yield* Config.String("T3CODE_PROJECTS_TOML").pipe(Effect.option);
  const candidateFiles = Option.isSome(configuredFile) ? [configuredFile.value] : defaultPaths;
  const consoleFile = yield* Config.String(COSMOS_CONSOLE_ENV).pipe(
    Effect.orElseSucceed(() => "/Users/tao/Projects/cosmos/org/t3-console.toml"),
  );
  const org = path.dirname(consoleFile);
  const clients = new Set([
    "fp",
    "fridman-properties",
    "fp-landing",
    "mal",
    "malimon-services",
    "intempus",
    "int",
    "vhr",
  ]);
  const directories = yield* fs.readDirectory(org).pipe(Effect.orElseSucceed(() => []));
  yield* Effect.forEach(
    directories,
    (name) =>
      fs.readDirectory(path.join(org, name, "clients")).pipe(
        Effect.map((files) => {
          for (const filename of files) {
            if (/^[a-z0-9-]+\.toml$/i.test(filename))
              clients.add(filename.slice(0, -5).toLowerCase());
          }
        }),
        Effect.ignore,
      ),
    { concurrency: 4, discard: true },
  );
  let cached:
    | { file: string; stamp: string; entries: ReturnType<typeof parseProjects> }
    | undefined;
  const read = Effect.fn("ProjectTierResolver.read")(function* () {
    let resolved: { file: string; stat: FileSystem.File.Info } | undefined;
    for (const candidate of candidateFiles) {
      const stat = yield* fs.stat(candidate).pipe(Effect.option);
      if (Option.isSome(stat)) {
        resolved = { file: candidate, stat: stat.value };
        break;
      }
    }
    if (!resolved) cached = undefined;
    else {
      const { mtime, size, ino } = resolved.stat;
      const stamp = [Option.getOrUndefined(mtime)?.getTime(), size, ino].join(":");
      if (cached?.file !== resolved.file || cached?.stamp !== stamp || Option.isNone(mtime)) {
        const entries = yield* fs.readFileString(resolved.file).pipe(
          Effect.map((text) => {
            try {
              return parseProjects(text);
            } catch {
              return [];
            }
          }),
          Effect.orElseSucceed(() => []),
        );
        cached = { file: resolved.file, stamp, entries };
      }
    }
    const entries = cached?.entries ?? [];
    return ({ workspaceRoot, projectSlug, title, client }: Project): CardTier => {
      const folder = normalize(workspaceRoot ?? "");
      const match = entries.find(({ root }) => folder === root || folder.startsWith(root + "/"));
      if (match?.tier) return match.tier;
      const isClient = (slug?: string) => !!slug && clients.has(slug.toLowerCase());
      const isCoop = (value?: string) => isClient(/^coop\s+([\w-]+)\b/i.exec(value ?? "")?.[1]);
      return client ||
        isClient(projectSlug) ||
        isClient(path.basename(folder)) ||
        isCoop(title) ||
        isCoop(match?.coop)
        ? "client"
        : "internal";
    };
  });
  return read();
});
