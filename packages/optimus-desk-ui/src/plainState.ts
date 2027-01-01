// oxlint-disable effecttsgo/global-date -- localStorage draft timestamps without Effect runtime
import type { DeskPlainPicks, DeskPlainQuestion } from "./types.ts";

export const EMPTY_PLAIN_PICK = { options: [], text: "" } as const;
export const PLAIN_DRAFT_KEY = "picks";
const DRAFT_PREFIX = "desk:draft:";
const MAX_DRAFT_LENGTH = 16_384;

export const plainScope = (key: string) => `plain:${key}`;

export function defaultReadPlainDraft(scope: string, key: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${scope}:${key}`);
    return raw === null ? null : (JSON.parse(raw) as { value: string }).value;
  } catch {
    return null;
  }
}

export function defaultWritePlainDraft(scope: string, key: string, value: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    const storageKey = `${DRAFT_PREFIX}${scope}:${key}`;
    if (value === null) localStorage.removeItem(storageKey);
    else if (value.length <= MAX_DRAFT_LENGTH) {
      localStorage.setItem(storageKey, JSON.stringify({ value, at: Date.now() }));
    }
  } catch {}
}

export function readPlainPicks(
  key: string,
  readDraft: (scope: string, draftKey: string) => string | null = defaultReadPlainDraft,
): DeskPlainPicks {
  try {
    return JSON.parse(readDraft(plainScope(key), PLAIN_DRAFT_KEY) ?? "{}") as DeskPlainPicks;
  } catch {
    return {};
  }
}

export const isEmptyPlainPicks = (picks: DeskPlainPicks) =>
  Object.values(picks).every((pick) => pick.options.length === 0 && pick.text.trim() === "");

export function hasPlainPicks(
  key: string,
  readDraft: (scope: string, draftKey: string) => string | null = defaultReadPlainDraft,
): boolean {
  return !isEmptyPlainPicks(readPlainPicks(key, readDraft));
}

export function formatPlainAnswer(
  questions: readonly DeskPlainQuestion[],
  picks: DeskPlainPicks,
): string {
  const lines = questions.flatMap((question) => {
    const { options, text } = picks[question.id] ?? EMPTY_PLAIN_PICK;
    const chosen = question.options.filter((option) => options.includes(option.id));
    const words = text.trim();
    const answers = [
      ...chosen.map((option) => `✓ ${option.label}`),
      ...(words ? [chosen.length > 0 ? `Коментар: ${words}` : words] : []),
    ];
    return questions.length > 1 && answers.length > 0 ? [question.text, ...answers, ""] : answers;
  });
  return lines.join("\n").trim();
}
