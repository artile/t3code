// oxlint-disable effecttsgo/global-date -- a plain page, with no Effect runtime
/**
 * What he has picked and typed in a card's page. The page's sandbox has no storage, so the desk
 * keeps it, as T3 does, and gives it back when the page loads again.
 */
const PREFIX = "desk:draft:";
const MAX_LENGTH = 16_384;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export type Drafts = Readonly<Record<string, string>>;
export const pageScope = (environmentId: string, pageId: string) => `${environmentId}:${pageId}`;
const scopeOf = (scope: string) => `${PREFIX}${scope}:`;

export function getDraft(scope: string, key: string): string | null {
  try {
    const kept = localStorage.getItem(scopeOf(scope) + key);
    return kept === null ? null : (JSON.parse(kept) as { value: string }).value;
  } catch {
    return null;
  }
}
export function setDraft(scope: string, key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(scopeOf(scope) + key);
    else if (value.length <= MAX_LENGTH)
      localStorage.setItem(scopeOf(scope) + key, JSON.stringify({ value, at: Date.now() }));
  } catch {}
}
export function takeDrafts(scope: string): Drafts {
  const drafts: Record<string, string> = {};
  const prefix = scopeOf(scope);
  try {
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(prefix)) continue;
      drafts[name] = localStorage.getItem(name) ?? "";
      localStorage.removeItem(name);
    }
  } catch {}
  return drafts;
}
export function putDrafts(drafts: Drafts) {
  try {
    for (const [name, value] of Object.entries(drafts)) localStorage.setItem(name, value);
  } catch {}
}

try {
  for (const name of Object.keys(localStorage)) {
    if (!name.startsWith(PREFIX)) continue;
    const { at } = JSON.parse(localStorage.getItem(name) ?? "{}") as { at?: number };
    if (Date.now() - (at ?? 0) > MAX_AGE_MS) localStorage.removeItem(name);
  }
} catch {}
