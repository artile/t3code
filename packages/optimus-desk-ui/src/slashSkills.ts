import {
  type ComposerTrigger,
  detectComposerTrigger,
  isTriggerAtPromptStart,
  replaceTextRange,
} from "@t3tools/shared/composerTrigger";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { foldSearchText } from "@t3tools/shared/path";
import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
} from "@t3tools/shared/searchRanking";

import type { DeskSkill, DeskSlashCatalog, DeskSlashCommand } from "./types.ts";

export type DeskSlashMenuItem =
  | {
      readonly id: string;
      readonly type: "slash-command";
      readonly name: string;
      readonly label: string;
      readonly description: string;
      readonly hint?: string | undefined;
      readonly insertText: string;
    }
  | {
      readonly id: string;
      readonly type: "skill";
      readonly name: string;
      readonly displayName: string;
      readonly label: string;
      readonly description: string;
      readonly scope?: string | undefined;
      readonly insertText: string;
    };

export interface DeskSlashMenuState {
  readonly trigger: ComposerTrigger;
  readonly items: readonly DeskSlashMenuItem[];
  readonly loading: boolean;
}

function normalizedNameKey(name: string): string {
  return name.trim().toLowerCase().normalize("NFC");
}

function searchText(value: string | undefined): string {
  return value ? foldSearchText(value.trim()) : "";
}

function toSlashCommandItem(command: DeskSlashCommand): DeskSlashMenuItem {
  const name = command.name.trim().replace(/^\/+/, "");
  return {
    id: `slash:${normalizedNameKey(name)}`,
    type: "slash-command",
    name,
    label: `/${name}`,
    description: command.description?.trim() ?? "",
    ...(command.hint ? { hint: command.hint.trim() } : {}),
    insertText: `/${name} `,
  };
}

function toSkillItem(skill: DeskSkill): DeskSlashMenuItem {
  const name = skill.name.trim();
  const displayName = formatProviderSkillDisplayName(skill);
  return {
    id: `skill:${normalizedNameKey(name)}`,
    type: "skill",
    name,
    displayName,
    label: `$${name}`,
    description: (skill.shortDescription ?? skill.description ?? "").trim(),
    ...(skill.scope ? { scope: skill.scope.trim() } : {}),
    insertText: `$${name} `,
  };
}

function dedupeByNormalizedName<T extends { readonly name: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    const key = normalizedNameKey(item.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function scoreSkill(skill: DeskSkill, rawQuery: string): number | null {
  const query = searchText(rawQuery);
  if (!query) return 0;

  const displayName = formatProviderSkillDisplayName(skill);
  const scores = [
    scoreQueryMatch({
      value: searchText(skill.name),
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ["-", "_", "/"],
    }),
    scoreQueryMatch({
      value: searchText(displayName),
      query,
      exactBase: 1,
      prefixBase: 3,
      boundaryBase: 5,
      includesBase: 7,
      fuzzyBase: 110,
    }),
    scoreQueryMatch({
      value: searchText(skill.shortDescription),
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
    scoreQueryMatch({
      value: searchText(skill.description),
      query,
      exactBase: 30,
      prefixBase: 32,
      boundaryBase: 34,
      includesBase: 36,
    }),
    scoreQueryMatch({
      value: searchText(skill.scope),
      query,
      exactBase: 40,
      prefixBase: 42,
      includesBase: 44,
    }),
  ].filter((score): score is number => score !== null);

  return scores.length > 0 ? Math.min(...scores) : null;
}

function scoreSlashCommand(command: DeskSlashCommand, rawQuery: string): number | null {
  const query = searchText(rawQuery);
  if (!query) return 0;

  const name = command.name.trim().replace(/^\/+/, "");
  const isExactName =
    name.normalize("NFC").toLowerCase() === rawQuery.normalize("NFC").toLowerCase();
  const scores = [
    scoreQueryMatch({
      value: searchText(name),
      query,
      exactBase: isExactName ? 0 : 1,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ["-", "_", "/"],
    }),
    scoreQueryMatch({
      value: searchText(command.description),
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
  ].filter((score): score is number => score !== null);

  return scores.length > 0 ? Math.min(...scores) : null;
}

export function resolveDeskSlashMenu(
  text: string,
  cursor: number,
  catalog: DeskSlashCatalog | null | undefined,
): DeskSlashMenuState | null {
  if (!catalog) return null;
  const trigger = detectComposerTrigger(text, cursor);
  if (!trigger || (trigger.kind !== "slash-command" && trigger.kind !== "skill")) {
    return null;
  }

  const loading = catalog.loading === true;
  const uniqueCommands = dedupeByNormalizedName(catalog.slashCommands);
  const uniqueSkills = dedupeByNormalizedName(catalog.skills);

  if (trigger.kind === "skill") {
    const query = normalizeSearchQuery(trigger.query, { trimLeadingPattern: /^[\p{Sc}:]+/u });
    if (!query) {
      return {
        trigger,
        items: uniqueSkills.map(toSkillItem),
        loading,
      };
    }

    const ranked: Array<{ item: DeskSlashMenuItem; score: number; tieBreaker: string }> = [];
    for (const skill of uniqueSkills) {
      const score = scoreSkill(skill, query);
      if (score === null) continue;
      const item = toSkillItem(skill);
      insertRankedSearchResult(
        ranked,
        {
          item,
          score,
          tieBreaker: `${item.type === "skill" ? item.displayName.toLowerCase() : item.name}\u0000${skill.name}`,
        },
        Number.POSITIVE_INFINITY,
      );
    }

    return {
      trigger,
      items: ranked.map((entry) => entry.item),
      loading,
    };
  }

  const atPromptStart = isTriggerAtPromptStart(text, trigger);
  const commandNameKeys = new Set(
    atPromptStart
      ? uniqueCommands.map((cmd) => normalizedNameKey(cmd.name.replace(/^\/+/, "")))
      : [],
  );
  const includedCommands = atPromptStart ? uniqueCommands : [];
  const includedSkills = uniqueSkills.filter(
    (skill) => !commandNameKeys.has(normalizedNameKey(skill.name)),
  );

  const query = normalizeSearchQuery(trigger.query, { trimLeadingPattern: /^\/+/ });
  if (!query) {
    return {
      trigger,
      items: [...includedCommands.map(toSlashCommandItem), ...includedSkills.map(toSkillItem)],
      loading,
    };
  }

  const ranked: Array<{ item: DeskSlashMenuItem; score: number; tieBreaker: string }> = [];
  for (const command of includedCommands) {
    const score = scoreSlashCommand(command, query);
    if (score === null) continue;
    const item = toSlashCommandItem(command);
    insertRankedSearchResult(
      ranked,
      {
        item,
        score,
        tieBreaker: `0\u0000${item.name.toLowerCase()}`,
      },
      Number.POSITIVE_INFINITY,
    );
  }

  for (const skill of includedSkills) {
    const skillScore =
      query === "skill"
        ? 0
        : query.startsWith("skill:")
          ? scoreSkill(skill, query.slice("skill:".length))
          : (scoreSkill(skill, query) ??
            ("skill".startsWith(query) ? Number.MAX_SAFE_INTEGER : null));
    if (skillScore === null) continue;
    const item = toSkillItem(skill);
    insertRankedSearchResult(
      ranked,
      {
        item,
        score: skillScore,
        tieBreaker: `1\u0000${skill.name.toLowerCase()}`,
      },
      Number.POSITIVE_INFINITY,
    );
  }

  return {
    trigger,
    items: ranked.map((entry) => entry.item),
    loading,
  };
}

export function applyDeskSlashSelection(
  text: string,
  trigger: Pick<ComposerTrigger, "rangeStart" | "rangeEnd">,
  item: Pick<DeskSlashMenuItem, "insertText">,
): { readonly text: string; readonly cursor: number } {
  const safeEnd = Math.max(trigger.rangeStart, Math.min(text.length, trigger.rangeEnd));
  const nextEnd = item.insertText.endsWith(" ") && text[safeEnd] === " " ? safeEnd + 1 : safeEnd;
  return replaceTextRange(text, trigger.rangeStart, nextEnd, item.insertText);
}
