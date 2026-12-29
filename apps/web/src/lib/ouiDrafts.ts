import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { answeredPageNames } from "@t3tools/shared/cardSignature";

export const ouiDraftPrefix = (threadRef: ScopedThreadRef | undefined) =>
  `t3:oui-draft:${threadRef ? `${threadRef.environmentId}:${threadRef.threadId}` : "global"}:`;

/**
 * The saved picks of an answered card. The page signs its answer with its name, which also ends
 * its draft key; other cards of the thread keep theirs.
 */
export function readOuiDrafts(threadRef: ScopedThreadRef, answer: string): Record<string, string> {
  const prefix = ouiDraftPrefix(threadRef);
  const name = answeredPageNames(answer).at(-1);
  const suffix = name === undefined ? "" : `:${name}.oui`;
  const drafts: Record<string, string> = {};
  try {
    for (const key of Object.keys(window.localStorage))
      if (key.startsWith(prefix) && key.endsWith(suffix))
        drafts[key] = window.localStorage.getItem(key) ?? "";
  } catch {}
  return drafts;
}

export function writeOuiDrafts(drafts: Readonly<Record<string, string>>) {
  try {
    for (const [key, value] of Object.entries(drafts)) window.localStorage.setItem(key, value);
  } catch {}
}

/** Notes on a draft which page it is from, since a card shown again under its name shares the draft. */
export function signOuiDraft(draft: string, pageId: string | undefined): string {
  if (pageId === undefined) return draft;
  try {
    return JSON.stringify({ ...(JSON.parse(draft) as object), pageId });
  } catch {
    return draft;
  }
}

/**
 * What a page may take from a saved draft. A tick is saved by its place among the options, so on
 * another version of the card it could pick what the reader never chose. The words stay.
 */
export function ouiDraftFor(draft: string, pageId: string | undefined): string {
  try {
    const saved = JSON.parse(draft) as { readonly pageId?: string };
    if (saved.pageId === undefined || pageId === undefined || saved.pageId === pageId) return draft;
    return JSON.stringify({ ...saved, cb: [], rb: [] });
  } catch {
    return draft;
  }
}

/** Drops the saved picks of an answered card, whose page may be gone before it can. */
export function clearOuiDrafts(threadRef: ScopedThreadRef, answer: string) {
  try {
    for (const key of Object.keys(readOuiDrafts(threadRef, answer)))
      window.localStorage.removeItem(key);
  } catch {}
}
