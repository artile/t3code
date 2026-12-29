// Pure slash command + skill catalog builder backed by T3's client-runtime rules.
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  isProviderWorkspaceSnapshotPending,
  type ServerConfig,
  type ServerProvider,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
} from "@t3tools/contracts/server";

import {
  dedupeSlashMenuItems,
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "../../../../packages/client-runtime/src/providerSkills.ts";
import type { DeskSkill, DeskSlashCatalog, DeskSlashCommand } from "../shared/protocol.ts";

export interface SlashCatalogThread {
  readonly projectId: string;
  readonly worktreePath: string | null;
  readonly modelSelection: {
    readonly instanceId: ProviderInstanceId;
    readonly provider?: string;
  };
}

export interface SlashCatalogProject {
  readonly id: string;
  readonly workspaceRoot: string;
}

export function resolveThreadCwd(
  thread: SlashCatalogThread | null | undefined,
  projects: ReadonlyArray<SlashCatalogProject> | undefined,
): string | null {
  if (thread == null) return null;
  return (
    thread.worktreePath ??
    projects?.find((project) => project.id === thread.projectId)?.workspaceRoot ??
    null
  );
}

export function resolveThreadProvider(
  config: ServerConfig | null | undefined,
  thread: SlashCatalogThread | null | undefined,
): ServerProvider | undefined {
  const providers = config?.providers;
  if (providers === undefined || providers.length === 0) return undefined;
  const instanceId = thread?.modelSelection.instanceId;
  if (instanceId !== undefined) {
    const exact = providers.find((provider) => provider.instanceId === instanceId);
    if (exact !== undefined) return exact;
    const byDriver = providers.find((provider) => String(provider.driver) === String(instanceId));
    if (byDriver !== undefined) return byDriver;
  }
  const driverHint = thread?.modelSelection.provider;
  if (driverHint !== undefined) {
    const byDriver = providers.find((provider) => provider.driver === driverHint);
    if (byDriver !== undefined) return byDriver;
  }
  return (
    providers.find((provider) => provider.enabled && provider.status === "ready") ??
    providers.find((provider) => provider.enabled) ??
    providers[0]
  );
}

export function hasCompleteWorkspaceSnapshot(
  provider: ServerProvider | undefined,
  cwd: string | null,
): boolean {
  if (provider === undefined || cwd === null) return true;
  const snapshot = provider.workspaceSnapshots?.find((entry) => entry.cwd === cwd);
  return snapshot !== undefined && !isProviderWorkspaceSnapshotPending(snapshot);
}

function mergeWorkspaceSnapshots(
  previous: ServerProvider["workspaceSnapshots"],
  incoming: ServerProvider["workspaceSnapshots"],
): ServerProvider["workspaceSnapshots"] {
  if (incoming === undefined || incoming.length === 0) return previous;
  if (previous === undefined || previous.length === 0) return incoming;
  const byCwd = new Map(previous.map((snapshot) => [snapshot.cwd, snapshot]));
  for (const snapshot of incoming) byCwd.set(snapshot.cwd, snapshot);
  return [...byCwd.values()];
}

/** Merges a `serverRefreshProviders` response (full or `workspaceSnapshotsOnDemand`) into held providers. */
export function mergeRefreshedProviders(
  existing: ReadonlyArray<ServerProvider>,
  refreshed: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> {
  if (refreshed.length === 0) return existing;
  const byId = new Map(refreshed.map((provider) => [provider.instanceId, provider]));
  const merged = existing.map((prev) => {
    const next = byId.get(prev.instanceId);
    if (next === undefined) return prev;
    byId.delete(prev.instanceId);
    const snapshots = mergeWorkspaceSnapshots(prev.workspaceSnapshots, next.workspaceSnapshots);
    return {
      ...prev,
      ...next,
      models: next.models.length > 0 ? next.models : prev.models,
      slashCommands: next.slashCommands.length > 0 ? next.slashCommands : prev.slashCommands,
      skills: next.skills.length > 0 ? next.skills : prev.skills,
      ...(snapshots === undefined ? {} : { workspaceSnapshots: snapshots }),
    };
  });
  return byId.size === 0 ? merged : [...merged, ...byId.values()];
}

const toDeskSlashCommand = (command: ServerProviderSlashCommand): DeskSlashCommand => ({
  name: command.name,
  ...(command.description === undefined ? {} : { description: command.description }),
  ...(command.input?.hint === undefined ? {} : { hint: command.input.hint }),
});

const toDeskSkill = (skill: ServerProviderSkill): DeskSkill => ({
  name: skill.name,
  ...(skill.displayName === undefined ? {} : { displayName: skill.displayName }),
  ...(skill.description === undefined ? {} : { description: skill.description }),
  ...(skill.shortDescription === undefined ? {} : { shortDescription: skill.shortDescription }),
  ...(skill.scope === undefined ? {} : { scope: skill.scope }),
});

export function buildDeskSlashCatalog(
  config: ServerConfig | null | undefined,
  thread: SlashCatalogThread | null | undefined,
  projects: ReadonlyArray<SlashCatalogProject> | undefined,
  options?: { readonly loading?: boolean },
): DeskSlashCatalog {
  if (config == null) {
    return { slashCommands: [], skills: [], loading: options?.loading ?? true };
  }
  const provider = resolveThreadProvider(config, thread);
  if (provider === undefined) {
    return {
      slashCommands: [],
      skills: [],
      ...(options?.loading ? { loading: true } : {}),
    };
  }
  const cwd = resolveThreadCwd(thread, projects);
  const rawSkills = resolveProviderSkillsForCwd(provider, cwd);
  const rawCommands = resolveProviderSlashCommandsForCwd(provider, cwd);
  const menuCommands = getProviderSlashCommandsForSlashMenu(
    rawCommands,
    rawSkills,
    provider.driver,
    true,
  );
  const menuSkills = getProviderSkillsForSlashMenu(rawSkills, true);
  const deduped = dedupeSlashMenuItems([
    ...menuCommands.map((command) => ({ type: "provider-slash-command" as const, command })),
    ...menuSkills.map((skill) => ({ type: "skill" as const, skill })),
  ]);
  const slashCommands: DeskSlashCommand[] = [];
  const skills: DeskSkill[] = [];
  for (const item of deduped) {
    if (item.type === "provider-slash-command") {
      slashCommands.push(toDeskSlashCommand(item.command));
    } else {
      skills.push(toDeskSkill(item.skill));
    }
  }
  const snapshot =
    cwd === null ? undefined : provider.workspaceSnapshots?.find((s) => s.cwd === cwd);
  const loading =
    options?.loading === true ||
    (snapshot !== undefined && isProviderWorkspaceSnapshotPending(snapshot));
  return {
    slashCommands,
    skills,
    ...(loading ? { loading: true } : {}),
  };
}
