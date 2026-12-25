import { findCosmosBinding } from "@t3tools/contracts/cosmosConsole";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { type CosmosConsole, readCosmosConsole } from "./CosmosConsole.ts";

/**
 * Fork: tells server workers whether a T3 project is bound in the CosmOS console file. The
 * default binds nothing, so a server or test without the layer behaves as upstream.
 */
export class CosmosBinding extends Context.Reference<{
  /** The console, when it binds this project. */
  readonly forProject: (projectId: ProjectId) => Effect.Effect<Option.Option<CosmosConsole>>;
}>("t3/cosmos/CosmosBinding", {
  defaultValue: () => ({ forProject: () => Effect.succeedNone }),
}) {}

export const layer = Layer.effect(
  CosmosBinding,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const fileSystem = yield* FileSystem.FileSystem;
    return {
      forProject: Effect.fn("CosmosBinding.forProject")(
        function* (projectId: ProjectId) {
          const console = yield* readCosmosConsole().pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
          );
          if (Option.isNone(console)) return Option.none<CosmosConsole>();
          const project = yield* projects.get(projectId);
          if (Option.isNone(project)) return Option.none<CosmosConsole>();
          const bound =
            findCosmosBinding(console.value.config, {
              id: project.value.projectId,
              workspaceRoot: project.value.workspaceRoot,
            }) !== null;
          return bound ? console : Option.none<CosmosConsole>();
        },
        Effect.orElseSucceed(() => Option.none<CosmosConsole>()),
      ),
    };
  }),
);
