// oxlint-disable effecttsgo/global-date -- browser IndexedDB helper for Web Share Target
const SHARE_DB = "optimus-desk-share";
const SHARE_STORE = "shares";
const SHARE_TTL_MS = 15 * 60 * 1000;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".m4v": "video/mp4",
  ".mkv": "video/x-matroska",
  ".3gp": "video/3gpp",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".opus": "audio/opus",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
};

export interface SharedFields {
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly url?: string | undefined;
}

export interface ConsumedShare {
  readonly draftText: string;
  readonly files: readonly File[];
  readonly droppedCount: number;
  readonly droppedTooLarge: number;
  readonly droppedTooMany: number;
  readonly droppedEmpty: number;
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
  readonly droppedTooLarge?: number;
  readonly droppedTooMany?: number;
  readonly droppedEmpty?: number;
}

const stripTrailingSlash = (value: string) => value.replace(/\/+$/, "");

function textContainsUrl(text: string, url: string): boolean {
  if (!text || !url) return false;
  if (text.includes(url)) return true;
  const bare = stripTrailingSlash(url);
  return bare.length > 0 && text.includes(bare);
}

/** Infers a clean MIME type from the reported type or file extension without mislabeling binaries as JPEG. */
export function inferSharedMimeType(name: string, reportedType?: string): string {
  const normalized = (reportedType ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (normalized && normalized !== "application/octet-stream") return normalized;
  const lower = name.trim().toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot >= 0) {
    const byExt = MIME_BY_EXT[lower.slice(dot)];
    if (byExt) return byExt;
  }
  return normalized || "application/octet-stream";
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

export function hasShareError(loc: { readonly hash: string; readonly search: string }): boolean {
  const hashQueryIndex = loc.hash.indexOf("?");
  if (hashQueryIndex >= 0) {
    if (new URLSearchParams(loc.hash.slice(hashQueryIndex + 1)).get("share_error")) return true;
  }
  return Boolean(loc.search && new URLSearchParams(loc.search).get("share_error"));
}

/** Removes `?share=<token>` / `?share_error=` from the address bar so a reload never replays it. */
export function clearShareFromUrl(): void {
  if (typeof window === "undefined") return;
  try {
    const clean = new URL(window.location.href);
    clean.searchParams.delete("share");
    clean.searchParams.delete("share_error");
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
      .map((entry, index) => {
        const name = entry.name?.trim() || `shared-${index + 1}.bin`;
        const type = inferSharedMimeType(name, entry.type || entry.blob.type);
        return new File([entry.blob], name, { type });
      });
    return {
      draftText,
      files,
      droppedCount: typeof record.droppedCount === "number" ? record.droppedCount : 0,
      droppedTooLarge: typeof record.droppedTooLarge === "number" ? record.droppedTooLarge : 0,
      droppedTooMany: typeof record.droppedTooMany === "number" ? record.droppedTooMany : 0,
      droppedEmpty: typeof record.droppedEmpty === "number" ? record.droppedEmpty : 0,
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
