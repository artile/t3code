// Installs the World as the app's environment, in the app frame. The World lives in this tab's
// memory: commands change it until a preset switch, Reset or reload restores the seed.
import { installFakeEnvironment } from "../../test/fakeEnvironment";
import { applyWorldCommand } from "./apply";
import { installCosmosWorld, startCosmosIncoming } from "./cosmos";
import { parseWorldPreset, type WorldPreset } from "./names";
import { buildWorld } from "./presets";

let active: WorldPreset = "normal";

export function installWorld(preset: WorldPreset): void {
  active = preset;
  try {
    localStorage.removeItem("t3code:cosmos-acked-notes");
  } catch {
    // Ignore storage errors outside browser contexts.
  }
  const world = buildWorld(preset);
  installCosmosWorld(world.cosmosConsole);
  installFakeEnvironment(world.threads, {
    acceptCommands: true,
    applyCommand: applyWorldCommand(world.rejectCommands),
    project: world.mainProject,
    extraProjects: world.projects,
    ...(world.providers === undefined ? {} : { providers: world.providers }),
    serverConfig: world.cosmosConsole === undefined ? {} : { cosmosConsole: world.cosmosConsole },
  });
}

/** `?state=` wins; else the preset the proto server holds. */
export async function startWorld(): Promise<void> {
  const fromUrl = parseWorldPreset(new URLSearchParams(location.search).get("state"));
  const fromServer = fromUrl
    ? undefined
    : await fetch("/__proto/world")
        .then((response) => response.json() as Promise<{ preset?: unknown }>)
        .then((body) => parseWorldPreset(body.preset))
        .catch(() => undefined);
  installWorld(fromUrl ?? fromServer ?? "normal");
}

export const activeWorldPreset = (): WorldPreset => active;

// POST /__proto/world/preset and /__proto/world/reset reach every open frame here.
import.meta.hot?.on("proto:world", (data: { preset?: unknown }) => {
  installWorld(parseWorldPreset(data.preset) ?? active);
  void Promise.all([
    import("../../src/cosmos/cosmosDecisions"),
    import("../../src/rpc/atomRegistry"),
  ]).then(([decisions, { appAtomRegistry }]) => {
    appAtomRegistry.set(decisions.ackedNoteIdsAtom, new Set());
    appAtomRegistry.set(decisions.dispatchedDecisionKeysAtom, new Set());
    appAtomRegistry.set(decisions.decisionDraftsAtom, new Map());
  });
});

// POST /__proto/world/cosmos-incoming: a Chat Post tags @aplink_aibot (COSM-670).
import.meta.hot?.on("proto:cosmos-incoming", () => startCosmosIncoming());
