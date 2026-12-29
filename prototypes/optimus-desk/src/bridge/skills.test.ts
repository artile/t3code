import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";

import {
  buildDeskSlashCatalog,
  hasCompleteWorkspaceSnapshot,
  mergeRefreshedProviders,
} from "./skills.ts";

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-29T18:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeConfig(providers: readonly ServerProvider[]): ServerConfig {
  return { providers } as unknown as ServerConfig;
}

NodeTest.describe("optimus-desk bridge skills catalog", () => {
  NodeTest.it("returns empty loading catalog when config is null", () => {
    const result = buildDeskSlashCatalog(null, null, []);
    NodeAssert.deepEqual(result, { slashCommands: [], skills: [], loading: true });
  });

  NodeTest.it(
    "resolves workspaceSnapshots by worktreePath first, then project workspaceRoot",
    () => {
      const provider = makeProvider({
        slashCommands: [{ name: "root-cmd", description: "Machine command" }],
        skills: [
          {
            name: "root-skill",
            path: "/home/u/.claude/skills/root/SKILL.md",
            enabled: true,
            scope: "personal",
          },
        ],
        workspaceSnapshots: [
          {
            cwd: "/repo/main",
            checkedAt: "2026-12-29T18:00:00.000Z",
            slashCommands: [
              { name: "project-cmd", description: "Project cmd", input: { hint: "<arg>" } },
            ],
            skills: [
              {
                name: "project-skill",
                displayName: "Project Skill",
                shortDescription: "From workspaceRoot",
                path: "/repo/main/.claude/skills/project-skill/SKILL.md",
                enabled: true,
                scope: "project",
              },
            ],
          },
          {
            cwd: "/repo/wt-1",
            checkedAt: "2026-12-29T18:00:00.000Z",
            slashCommands: [{ name: "wt-cmd", description: "Worktree cmd" }],
            skills: [
              {
                name: "wt-skill",
                description: "From worktree",
                path: "/repo/wt-1/.claude/skills/wt-skill/SKILL.md",
                enabled: true,
                scope: "repo",
              },
            ],
          },
        ],
      });
      const config = makeConfig([provider]);
      const projects = [{ id: "proj-1", workspaceRoot: "/repo/main" }];

      // Worktree wins over project workspaceRoot
      const wtCatalog = buildDeskSlashCatalog(
        config,
        {
          projectId: "proj-1",
          worktreePath: "/repo/wt-1",
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent") },
        },
        projects,
      );
      NodeAssert.deepEqual(wtCatalog, {
        slashCommands: [{ name: "wt-cmd", description: "Worktree cmd" }],
        skills: [{ name: "wt-skill", description: "From worktree", scope: "repo" }],
      });

      // Project workspaceRoot used when worktreePath is null
      const projCatalog = buildDeskSlashCatalog(
        config,
        {
          projectId: "proj-1",
          worktreePath: null,
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent") },
        },
        projects,
      );
      NodeAssert.deepEqual(projCatalog, {
        slashCommands: [{ name: "project-cmd", description: "Project cmd", hint: "<arg>" }],
        skills: [
          {
            name: "project-skill",
            displayName: "Project Skill",
            shortDescription: "From workspaceRoot",
            scope: "project",
          },
        ],
      });

      // Falls back to machine catalog when cwd has no snapshot yet
      const fallbackCatalog = buildDeskSlashCatalog(
        config,
        {
          projectId: "proj-unknown",
          worktreePath: "/repo/unscanned",
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent") },
        },
        projects,
      );
      NodeAssert.deepEqual(fallbackCatalog, {
        slashCommands: [{ name: "root-cmd", description: "Machine command" }],
        skills: [{ name: "root-skill", scope: "personal" }],
      });
      NodeAssert.equal(hasCompleteWorkspaceSnapshot(provider, "/repo/wt-1"), true);
      NodeAssert.equal(hasCompleteWorkspaceSnapshot(provider, "/repo/unscanned"), false);
    },
  );

  NodeTest.it(
    "shadows same-named skills with native commands for Antigravity, opposite for Claude",
    () => {
      const sharedCommands = [
        { name: "plan", description: "Native plan command" },
        { name: "compact", description: "Compact context" },
      ];
      const sharedSkills = [
        {
          name: "plan",
          displayName: "Plan Skill",
          path: "/skills/plan/SKILL.md",
          enabled: true,
        },
        {
          name: "todoer",
          displayName: "Todoer",
          path: "/skills/todoer/SKILL.md",
          enabled: true,
        },
      ];

      const antigravity = makeProvider({
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: ProviderDriverKind.make("antigravity"),
        slashCommands: sharedCommands,
        skills: sharedSkills,
      });
      const claude = makeProvider({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        slashCommands: sharedCommands,
        skills: sharedSkills,
      });
      const config = makeConfig([antigravity, claude]);

      // Antigravity: nativeCommandsShadowSkills = true -> keeps native /plan, drops skill plan
      const agCatalog = buildDeskSlashCatalog(
        config,
        {
          projectId: "p",
          worktreePath: null,
          modelSelection: { instanceId: ProviderInstanceId.make("antigravity") },
        },
        [],
      );
      NodeAssert.deepEqual(
        agCatalog.slashCommands.map((c) => c.name),
        ["plan", "compact"],
      );
      NodeAssert.deepEqual(
        agCatalog.skills.map((s) => s.name),
        ["todoer"],
      );

      // Claude: skill /plan wins, duplicate native command plan is hidden
      const claudeCatalog = buildDeskSlashCatalog(
        config,
        {
          projectId: "p",
          worktreePath: null,
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent") },
        },
        [],
      );
      NodeAssert.deepEqual(
        claudeCatalog.slashCommands.map((c) => c.name),
        ["compact"],
      );
      NodeAssert.deepEqual(
        claudeCatalog.skills.map((s) => s.name),
        ["plan", "todoer"],
      );
    },
  );

  NodeTest.it(
    "filters out disabled and non-userInvocable skills and marks pending snapshots loading",
    () => {
      const provider = makeProvider({
        workspaceSnapshots: [
          {
            cwd: "/repo/app",
            checkedAt: "2026-12-29T18:00:00.000Z",
            slashCommandsPending: true,
            slashCommands: [{ name: "compact" }, { name: "compact" }],
            skills: [
              {
                name: "enabled-skill",
                path: "/s/enabled/SKILL.md",
                enabled: true,
              },
              {
                name: "disabled-skill",
                path: "/s/disabled/SKILL.md",
                enabled: false,
              },
              {
                name: "agent-only-skill",
                path: "/s/agent-only/SKILL.md",
                enabled: true,
                userInvocable: false,
              },
              {
                name: "Enabled-Skill",
                path: "/s/dup/SKILL.md",
                enabled: true,
              },
            ],
          },
        ],
      });

      const catalog = buildDeskSlashCatalog(
        makeConfig([provider]),
        {
          projectId: "p1",
          worktreePath: null,
          modelSelection: { instanceId: ProviderInstanceId.make("missing-instance") },
        },
        [{ id: "p1", workspaceRoot: "/repo/app" }],
      );

      NodeAssert.deepEqual(
        catalog.slashCommands.map((c) => c.name),
        ["compact"],
      );
      NodeAssert.deepEqual(
        catalog.skills.map((s) => s.name),
        ["enabled-skill"],
      );
      NodeAssert.equal(catalog.loading, true);
      NodeAssert.equal(hasCompleteWorkspaceSnapshot(provider, "/repo/app"), false);
    },
  );

  NodeTest.it(
    "merges workspaceSnapshotsOnDemand refresh replies without wiping machine lists",
    () => {
      const initial = [
        makeProvider({
          slashCommands: [{ name: "compact" }],
          skills: [{ name: "todoer", path: "/s/todoer/SKILL.md", enabled: true }],
        }),
      ];
      const refreshed = [
        makeProvider({
          slashCommands: [],
          skills: [],
          workspaceSnapshots: [
            {
              cwd: "/repo/app",
              checkedAt: "2026-12-29T18:05:00.000Z",
              slashCommands: [{ name: "compact" }, { name: "ff" }],
              skills: [{ name: "full-force", path: "/s/ff/SKILL.md", enabled: true }],
            },
          ],
        }),
      ];

      const merged = mergeRefreshedProviders(initial, refreshed);
      NodeAssert.equal(merged.length, 1);
      NodeAssert.equal(merged[0]!.skills.length, 1);
      NodeAssert.equal(merged[0]!.slashCommands.length, 1);
      NodeAssert.equal(hasCompleteWorkspaceSnapshot(merged[0], "/repo/app"), true);
      const catalog = buildDeskSlashCatalog(
        makeConfig(merged),
        {
          projectId: "p1",
          worktreePath: "/repo/app",
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent") },
        },
        [],
      );
      NodeAssert.deepEqual(
        catalog.skills.map((s) => s.name),
        ["full-force"],
      );
      NodeAssert.deepEqual(
        catalog.slashCommands.map((c) => c.name),
        ["compact", "ff"],
      );
    },
  );
});
