/**
 * Fork: reads the CosmOS console file (`org/t3-console.toml` from the CosmOS repo) that binds
 * T3 projects to CosmOS Organizations/Projects and names the HQ control room. The path comes from
 * `T3CODE_COSMOS_CONSOLE`; with no path or an unreadable file, CosmOS features stay off.
 */
import { CosmosConsoleConfig, type CosmosProjectBinding } from "@t3tools/contracts/cosmosConsole";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { parse as parseToml } from "smol-toml";

export const COSMOS_CONSOLE_ENV = "T3CODE_COSMOS_CONSOLE";

const ConsoleFile = Schema.Struct({
  hq_url: Schema.String,
  decisions_count_url: Schema.optionalKey(Schema.String),
  category: Schema.optionalKey(Schema.String),
  auto_compact: Schema.optionalKey(Schema.Literals(["off", "on"])),
  box: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ t3_environment: Schema.optionalKey(Schema.String) }),
    ),
  ),
  organization: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        t3: Schema.optionalKey(Schema.Boolean),
        box: Schema.optionalKey(Schema.String),
        t3_project: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  project: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        organization: Schema.String,
        t3: Schema.optionalKey(Schema.Boolean),
        t3_project: Schema.optionalKey(Schema.String),
        t3_thread: Schema.optionalKey(Schema.String),
        t3_title: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  operator: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Struct({ actor: Schema.String })),
  ),
});
type ConsoleFile = typeof ConsoleFile.Type;

const decodeConsoleFile = Schema.decodeUnknownOption(ConsoleFile);
const decodeConsoleConfig = Schema.decodeUnknownOption(CosmosConsoleConfig);

/** The console as the server keeps it: the client config plus the operator map. */
export interface CosmosConsole {
  readonly config: CosmosConsoleConfig;
  /** `[operator.<t3_user>].actor`, by T3 user. */
  readonly operators: ReadonlyMap<string, string>;
}

/** A Project's Runs go to its Organization's Box. */
const boxOf = (organization: { readonly box?: string } | undefined) =>
  organization?.box?.trim() ? { box: organization.box.trim() } : {};

function compileBindings(file: ConsoleFile) {
  const organizations = Object.entries(file.organization ?? {});
  const projects = Object.entries(file.project ?? {}).flatMap(([slug, project]) => {
    const organization = file.organization?.[project.organization];
    // A Project of an unknown Organization has no Box and no T3 project.
    if (organization === undefined) return [];
    return [{ slug, ...project, t3: project.t3 ?? organization.t3 ?? false }];
  });
  const bindings: CosmosProjectBinding[] = [];
  const t3Organizations = new Set<string>();
  for (const [id, organization] of organizations) {
    const ownProjects = projects.filter((project) => project.organization === id);
    if (organization.t3 === true || ownProjects.some((project) => project.t3)) {
      t3Organizations.add(id);
    }
    // The Organization's folder hosts every Project without its own; bind it while one is T3.
    const hostsT3 =
      organization.t3 === true ||
      ownProjects.some((project) => project.t3_project === undefined && project.t3);
    if (organization.t3_project !== undefined && hostsT3) {
      bindings.push({
        organization: id,
        t3Project: organization.t3_project,
        ...boxOf(organization),
      });
    }
  }
  for (const project of projects) {
    if (project.t3 && project.t3_project !== undefined) {
      bindings.push({
        organization: project.organization,
        project: project.slug,
        t3Project: project.t3_project,
        ...boxOf(file.organization?.[project.organization]),
      });
    }
  }
  // Project entries first, so a Project's own folder wins over its Organization's.
  bindings.sort(
    (left, right) => Number(left.project === undefined) - Number(right.project === undefined),
  );
  const boxes = Object.entries(file.box ?? {}).map(([id, box]) => {
    const t3Environment = box.t3_environment?.trim();
    return t3Environment ? { id, t3Environment } : { id };
  });
  return {
    bindings,
    ...(boxes.length === 0 ? {} : { boxes }),
    organizations: [...t3Organizations].map((id) => ({ id })),
    projects: projects
      .filter((project) => project.t3)
      .map((project) => ({
        slug: project.slug,
        organization: project.organization,
        ...(project.t3_thread?.trim() ? { t3Thread: project.t3_thread.trim() } : {}),
        ...(project.t3_title?.trim() ? { t3Title: project.t3_title.trim() } : {}),
      })),
  };
}

/** Parses the console file text. A file that does not match the shape gives nothing. */
export function parseCosmosConsole(text: string): Option.Option<CosmosConsole> {
  let raw: unknown;
  try {
    raw = parseToml(text);
  } catch {
    return Option.none();
  }
  return Option.flatMap(decodeConsoleFile(raw), (file) => {
    const hqUrl = file.hq_url.replace(/\/+$/, "");
    const compiled = compileBindings(file);
    return Option.map(
      decodeConsoleConfig({
        hqUrl,
        decisionsUrl: `${hqUrl}/?tab=decisions`,
        ...(file.decisions_count_url === undefined
          ? {}
          : { decisionsCountUrl: file.decisions_count_url }),
        category: file.category?.trim() || "CosmOS",
        // The file's comment says it is always "off"; a missing key keeps that promise.
        autoCompact: file.auto_compact ?? "off",
        ...compiled,
      }),
      (config) => ({
        config,
        operators: new Map(
          Object.entries(file.operator ?? {}).map(([t3User, entry]) => [t3User, entry.actor]),
        ),
      }),
    );
  });
}

/** Reads the console file on each call, so edits apply on the next read. */
export const readCosmosConsole = Effect.fn("CosmosConsole.read")(function* () {
  const path = yield* Config.String(COSMOS_CONSOLE_ENV).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  if (Option.isNone(path) || path.value.trim() === "") return Option.none<CosmosConsole>();
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(path.value.trim()).pipe(Effect.option);
  return Option.flatMap(text, parseCosmosConsole);
});
