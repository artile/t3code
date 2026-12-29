// oxlint-disable effecttsgo/global-date -- browser IndexedDB helper for Web Share Target
const SHARE_DB = "optimus-desk-share";
const SHARE_STORE = "shares";
const SHARE_TTL_MS = 15 * 60 * 1000;

export interface SharedFields {
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly url?: string | undefined;
}

export interface ConsumedShare {
  readonly draftText: string;
  readonly files: readonly File[];
  readonly droppedCount: number;
}

interface StoredShareRecord {
  readonly token: string;
  readonly createdAt: number;
  readonly title?: string;
  readonly text?: string;
  readonly url?: string;
  readonly files?: ReadonlyArray<{
    readonly name: string;
    readonly type: string;
    readonly blob: Blob;
  }>;
  readonly droppedCount?: number;
}

const stripTrailingSlash = (value: string) => value.replace(/\/+$/, "");

function textContainsUrl(text: string, url: string): boolean {
  if (!text || !url) return false;
  if (text.includes(url)) return true;
  const bare = stripTrailingSlash(url);
  return bare.length > 0 && text.includes(bare);
}

/**
 * Formats shared title/text/url into a clean draft for the Optimus chat composer without duplicating
 * URLs (Android X, YouTube, Telegram, and Chrome frequently put the URL inside `text` as well).
 * Leaves a trailing space so a typed or dictated comment never sticks to the link.
 */
export function formatSharedDraft(fields: SharedFields): string {
  const title = (fields.title ?? "").trim();
  const text = (fields.text ?? "").trim();
  const url = (fields.url ?? "").trim();

  const includeUrl = url !== "" && !textContainsUrl(text, url);
  const includeTitle =
    title !== "" &&
    title !== url &&
    stripTrailingSlash(title) !== stripTrailingSlash(url) &&
    title !== text &&
    !text.startsWith(title) &&
    !text.includes(title);

  const parts: string[] = [];
  if (includeTitle) parts.push(title);
  if (text !== "") parts.push(text);
  if (includeUrl) parts.push(url);
  if (parts.length === 0) return "";
  return `${parts.join("\n")} `;
}

export interface FocusableTextField {
  readonly value: string;
  readonly scrollHeight: number;
  scrollTop: number;
  focus(): void;
  setSelectionRange(start: number, end: number): void;
}

/** Focuses the composer field and moves the caret to the very end for an immediate comment. */
export function focusTextareaAtEnd(field: FocusableTextField): void {
  field.focus();
  const end = field.value.length;
  field.setSelectionRange(end, end);
  field.scrollTop = field.scrollHeight;
}

/** Appends a formatted shared draft to any unsent composer text without clobbering it. */
export function mergeSharedDraft(existing: string, incoming: string): string {
  if (incoming === "") return existing;
  if (existing.trim() === "") return incoming;
  return `${existing.trimEnd()}\n\n${incoming}`;
}

/** Extracts the one-time `?share=<token>` parameter from either `#chat?share=...` or `?share=...`. */
export function extractShareToken(loc: {
  readonly hash: string;
  readonly search: string;
}): string | null {
  const hashQueryIndex = loc.hash.indexOf("?");
  if (hashQueryIndex >= 0) {
    const token = new URLSearchParams(loc.hash.slice(hashQueryIndex + 1)).get("share")?.trim();
    if (token) return token;
  }
  if (loc.search) {
    const token = new URLSearchParams(loc.search).get("share")?.trim();
    if (token) return token;
  }
  return null;
}

/** Removes `?share=<token>` from the address bar so a reload never replays the share. */
export function clearShareFromUrl(): void {
  if (typeof window === "undefined") return;
  try {
    const clean = new URL(window.location.href);
    clean.searchParams.delete("share");
    const hashBase = clean.hash.split("?", 1)[0] || "#chat";
    window.history.replaceState(
      window.history.state,
      "",
      `${clean.pathname}${clean.search}${hashBase}`,
    );
  } catch {
    // Ignore history API restrictions.
  }
}

function openShareDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        db.createObjectStore(SHARE_STORE, { keyPath: "token" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Atomically reads and deletes the one-time shared payload from IndexedDB (and prunes stale rows). */
export async function consumeSharedPayload(token: string): Promise<ConsumedShare | null> {
  if (typeof indexedDB === "undefined" || !token) return null;
  let db: IDBDatabase | null = null;
  try {
    db = await openShareDb();
    const record = await new Promise<StoredShareRecord | null>((resolve, reject) => {
      const tx = db!.transaction(SHARE_STORE, "readwrite");
      const store = tx.objectStore(SHARE_STORE);
      let found: StoredShareRecord | null = null;
      const getReq = store.get(token);
      getReq.onsuccess = () => {
        const value = getReq.result as StoredShareRecord | undefined;
        if (value) {
          found = value;
          store.delete(token);
        }
        // Opportunistically prune expired entries on read.
        const allReq = store.getAll();
        allReq.onsuccess = () => {
          const now = Date.now();
          for (const item of (allReq.result as StoredShareRecord[] | undefined) ?? []) {
            if (item && now - item.createdAt > SHARE_TTL_MS) store.delete(item.token);
          }
        };
      };
      tx.oncomplete = () => resolve(found);
      tx.onerror = () => reject(tx.error);
    });
    if (!record) return null;
    const draftText = formatSharedDraft({
      title: record.title,
      text: record.text,
      url: record.url,
    });
    const files = (record.files ?? [])
      .filter((entry) => entry && entry.blob instanceof Blob && entry.blob.size > 0)
      .map(
        (entry, index) =>
          new File([entry.blob], entry.name || `shared-${index + 1}.jpg`, {
            type: entry.type || entry.blob.type || "image/jpeg",
          }),
      );
    return {
      draftText,
      files,
      droppedCount: typeof record.droppedCount === "number" ? record.droppedCount : 0,
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
