import type { ScopedThreadRef } from "@t3tools/contracts/environment";

export const ouiDraftPrefix = (threadRef: ScopedThreadRef | undefined) =>
  `t3:oui-draft:${threadRef ? `${threadRef.environmentId}:${threadRef.threadId}` : "global"}:`;

/**
 * The saved picks of an answered card. The page signs its answer with its name, which also ends
 * its draft key; other cards of the thread keep theirs.
 */
export function readOuiDrafts(threadRef: ScopedThreadRef, answer: string): Record<string, string> {
  const prefix = ouiDraftPrefix(threadRef);
  const name = /— зі сторінки (\S+)\s*$/.exec(answer)?.[1];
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

/** Drops the saved picks of an answered card, whose page may be gone before it can. */
export function clearOuiDrafts(threadRef: ScopedThreadRef, answer: string) {
  try {
    for (const key of Object.keys(readOuiDrafts(threadRef, answer)))
      window.localStorage.removeItem(key);
  } catch {}
}
