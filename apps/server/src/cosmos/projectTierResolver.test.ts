import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { makeProjectTierResolver } from "./projectTierResolver.ts";

it.effect("resolves client slugs and nested roots, reloading explicit tiers after edits", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const projects = root + "/projects.toml";
    yield* fs.makeDirectory(root + "/org/acme/clients", { recursive: true });
    yield* fs.writeFileString(root + "/org/acme/clients/tenant.toml", 'slug = "tenant"');
    const read = yield* makeProjectTierResolver().pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          T3CODE_PROJECTS_TOML: projects,
          T3CODE_COSMOS_CONSOLE: root + "/org/t3-console.toml",
        }),
      ),
    );
    assert.strictEqual((yield* read)({ workspaceRoot: "/app" }), "internal");
    yield* fs.writeFileString(projects, '["/app"]\ntier="product"\n["/app/fp"]\ncoop="coop FP"');
    const resolve = yield* read;
    assert.strictEqual(resolve({ workspaceRoot: "/APP/work" }), "product");
    assert.strictEqual(resolve({ workspaceRoot: "/app/fp" }), "client");
    assert.strictEqual(resolve({ workspaceRoot: "/apple" }), "internal");
    assert.strictEqual(resolve({ projectSlug: "tenant" }), "client");
    assert.strictEqual(resolve({ title: "coop MAL" }), "client");
    yield* fs.writeFileString(projects, '["/app"]\ntier="personal"');
    assert.strictEqual((yield* read)({ workspaceRoot: "/app" }), "personal");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "falls back to legacy projects.toml when primary path is missing and switches when primary appears",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const primary = root + "/optimus/projects.toml";
      const fallback = root + "/first-mate/projects.toml";
      yield* fs.makeDirectory(root + "/first-mate", { recursive: true });
      yield* fs.writeFileString(fallback, '["/app"]\ntier="product"');
      const read = yield* makeProjectTierResolver([primary, fallback]).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({
            T3CODE_COSMOS_CONSOLE: root + "/org/t3-console.toml",
          }),
        ),
      );
      assert.strictEqual((yield* read)({ workspaceRoot: "/app" }), "product");
      yield* fs.makeDirectory(root + "/optimus", { recursive: true });
      yield* fs.writeFileString(primary, '["/app"]\ntier="personal"');
      assert.strictEqual((yield* read)({ workspaceRoot: "/app" }), "personal");
    }).pipe(Effect.provide(NodeServices.layer)),
);
