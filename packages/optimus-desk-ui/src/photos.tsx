// oxlint-disable effecttsgo/crypto-random-uuid -- browser UI attachment draft IDs without Effect runtime
import { inferAttachmentFileMimeType } from "@t3tools/shared/mediaPreview";
import {
  ClipboardPasteIcon,
  FileArchiveIcon,
  FileIcon,
  FileTextIcon,
  FilmIcon,
  ImagePlusIcon,
  LoaderCircleIcon,
  MusicIcon,
  PaperclipIcon,
  RotateCwIcon,
  ScreenshotIcon,
  XIcon,
} from "./hugeicons.tsx";
import { useRef, useState } from "react";

import { cn } from "./cn.ts";
import { DeskIconButton } from "./primitives.tsx";
import { createStore, useStore } from "./store.ts";
import { say } from "./toast.tsx";
import {
  type DeskAttachment,
  type DeskFileAttachment,
  type DeskImageAttachment,
  type DeskImageMimeType,
  isDeskFileAttachment,
} from "./types.ts";

export const MAX_PHOTOS = 6;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_FILE_BYTES = 100 * 1024 * 1024;
const COMPRESS_ABOVE_BYTES = 1_500_000;
const MAX_SOURCE_BYTES = 35 * 1024 * 1024;
const MAX_EDGE = 2048;
const QUALITY_STEPS = [0.86, 0.74, 0.6, 0.48] as const;

const DIRECT_MIMES = new Set<DeskImageMimeType>([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

export interface DeskFileUploadContext {
  readonly scope: string;
  readonly environmentId?: string | undefined;
  readonly signal: AbortSignal;
  readonly onProgress: (ratio: number) => void;
}

export type DeskFileUploader = (
  file: File,
  context: DeskFileUploadContext,
) => Promise<DeskFileAttachment>;

const fileUploaderStore = createStore<DeskFileUploader | null>(null);

export function setDeskFileUploader(uploader: DeskFileUploader | null): void {
  fileUploaderStore.set(() => uploader);
}

export function hasDeskFileUploader(): boolean {
  return fileUploaderStore.get() !== null;
}

export function useHasDeskFileUploader(): boolean {
  return useStore(fileUploaderStore) !== null;
}

export type DeskLatestScreenshotResult =
  | {
      readonly status: "ok";
      readonly id: string;
      readonly file: File;
      readonly uploadedAt?: string | undefined;
    }
  | { readonly status: "empty" }
  | { readonly status: "unauthorized" }
  | { readonly status: "forbidden" }
  | { readonly status: "error"; readonly message: string };

export type DeskLatestScreenshotLoader = (
  signal?: AbortSignal,
) => Promise<DeskLatestScreenshotResult>;

const latestScreenshotLoaderStore = createStore<DeskLatestScreenshotLoader | null>(null);

export function setDeskLatestScreenshotLoader(loader: DeskLatestScreenshotLoader | null): void {
  latestScreenshotLoaderStore.set(() => loader);
}

export function useHasDeskLatestScreenshotLoader(): boolean {
  return useStore(latestScreenshotLoaderStore) !== null;
}

export type LatestScreenshotAttachResult =
  | { readonly status: "ok" }
  | { readonly status: "duplicate" }
  | { readonly status: "empty" }
  | { readonly status: "unsupported" }
  | { readonly status: "unauthorized" }
  | { readonly status: "forbidden" }
  | { readonly status: "cancelled" }
  | { readonly status: "rejected"; readonly message?: string | undefined }
  | { readonly status: "error"; readonly message: string };

const LATEST_SCREENSHOT_TIMEOUT_MS = 8_000;

function decodeScreenshotName(header: string | null, mimeType: string): string {
  if (header) {
    try {
      const decoded = decodeURIComponent(header).trim();
      if (decoded !== "") return decoded;
    } catch {
      const trimmed = header.trim();
      if (trimmed !== "") return trimmed;
    }
  }
  const ext = CLIPBOARD_EXT_BY_MIME[mimeType] ?? "png";
  return `screenshot.${ext}`;
}

/** Fetches the latest Pixel screenshot from the Desk API without blocking fallback on slow links. */
export function httpDeskLatestScreenshotLoader(
  endpoint: string,
  onUnauthorized?: () => void,
  onForbidden?: () => void,
): DeskLatestScreenshotLoader {
  return async (outerSignal) => {
    if (outerSignal?.aborted) {
      return { status: "error", message: "Запит скасовано." };
    }
    const timeoutSignal = AbortSignal.timeout(LATEST_SCREENSHOT_TIMEOUT_MS);
    const signal =
      outerSignal && typeof AbortSignal.any === "function"
        ? AbortSignal.any([outerSignal, timeoutSignal])
        : (outerSignal ?? timeoutSignal);
    try {
      // oxlint-disable-next-line effecttsgo/global-fetch -- browser UI client helper without Effect runtime
      const response = await fetch(endpoint, {
        method: "GET",
        cache: "no-store",
        redirect: "manual",
        signal,
      });
      if (response.type === "opaqueredirect" || response.status === 401) {
        onUnauthorized?.();
        return { status: "unauthorized" };
      }
      if (response.status === 403) {
        onForbidden?.();
        return { status: "forbidden" };
      }
      if (response.status === 204 || response.status === 404) {
        return { status: "empty" };
      }
      if (!response.ok) {
        const parsed = (await response.json().catch(() => null)) as { error?: string } | null;
        return {
          status: "error",
          message: parsed?.error ?? `HTTP ${response.status}`,
        };
      }
      const mimeType =
        (response.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
      const id = response.headers.get("x-screenshot-id")?.trim() ?? "";
      if (!DIRECT_MIMES.has(mimeType as DeskImageMimeType) || id === "") {
        return { status: "error", message: "Сервер повернув некоректне зображення." };
      }
      const blob = await response.blob();
      if (blob.size <= 0) return { status: "empty" };
      const name = decodeScreenshotName(response.headers.get("x-screenshot-name"), mimeType);
      const uploadedAt = response.headers.get("x-screenshot-uploaded-at")?.trim() || undefined;
      return {
        status: "ok",
        id,
        file: new File([blob], name, { type: mimeType }),
        ...(uploadedAt ? { uploadedAt } : {}),
      };
    } catch (error) {
      const message =
        timeoutSignal.aborted && !outerSignal?.aborted
          ? "Сервер не відповів вчасно."
          : error instanceof Error && error.message
            ? error.message
            : "Немає зв'язку із сервером.";
      return { status: "error", message };
    }
  };
}

/**
 * Fetches the latest pushed screenshot and attaches it to the draft scope with epoch,
 * atomic duplicate, and limit protection so concurrent taps or full drafts never lie.
 */
export async function attachLatestScreenshotToScope(
  scope: string,
  options?: {
    readonly environmentId?: string | undefined;
    readonly loader?: DeskLatestScreenshotLoader | undefined;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<LatestScreenshotAttachResult> {
  const loader = options?.loader ?? latestScreenshotLoaderStore.get();
  if (!loader) return { status: "unsupported" };
  const epoch = scopeEpoch.get(scope) ?? 0;
  bumpPreparing(scope, 1);
  try {
    const result = await loader(options?.signal);
    if ((scopeEpoch.get(scope) ?? 0) !== epoch) {
      return { status: "cancelled" };
    }
    if (result.status !== "ok") return result;
    const sourceKey = `screenshot:${result.id}`;
    const current = photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS;
    if (current.some((item) => !isFilePhotoDraft(item) && item.sourceKey === sourceKey)) {
      return { status: "duplicate" };
    }
    const outcome = await addPhotosToScopeInternal(scope, [result.file], {
      environmentId: options?.environmentId,
      sourceKey,
      allowFileFallback: false,
      silentDecodeError: true,
    });
    if ((scopeEpoch.get(scope) ?? 0) !== epoch) {
      return { status: "cancelled" };
    }
    if (outcome.duplicate) return { status: "duplicate" };
    if (outcome.decodeFailed) {
      return { status: "error", message: "Не вдалося прочитати скріншот." };
    }
    if (outcome.added === 0) {
      return {
        status: "rejected",
        ...(outcome.refused ? { message: outcome.refused } : {}),
      };
    }
    return { status: "ok" };
  } finally {
    bumpPreparing(scope, -1);
  }
}

export function deskFileMimeType(file: Pick<File, "name" | "type">): string {
  const inferred = inferAttachmentFileMimeType({ name: file.name, mimeType: file.type });
  return inferred.split(";", 1)[0]?.trim().toLowerCase() || "application/octet-stream";
}

const CLIPBOARD_IMAGE_MIME_PRIORITY = [
  "image/png",
  "image/webp",
  "image/jpeg",
  "image/gif",
] as const;

const CLIPBOARD_EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/heic": "heic",
  "image/heif": "heif",
};

function clipboardImageFilename(mimeType: string, index: number): string {
  const normalized = mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const ext = CLIPBOARD_EXT_BY_MIME[normalized] ?? "png";
  return `clipboard-${index + 1}.${ext}`;
}

function normalizeClipboardFile(file: File, index: number): File {
  const hasName = file.name.trim() !== "";
  if (hasName) return file;
  const mime = file.type || "image/png";
  return new File([file], clipboardImageFilename(mime, index), { type: mime });
}

/** Extracts pasted files from both `clipboardData.items` (Gboard/Chrome mobile) and `clipboardData.files`. */
export function extractClipboardFiles(
  clipboardData: Pick<DataTransfer, "files" | "items"> | null | undefined,
  includeNonImageFiles: boolean,
): File[] {
  if (!clipboardData) return [];
  const raw: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) raw.push(file);
    }
  }
  if (raw.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    raw.push(...Array.from(clipboardData.files));
  }
  const filtered = includeNonImageFiles
    ? raw
    : raw.filter((file) => isRasterImageFile(file) || file.type.startsWith("image/"));
  return filtered.map((file, index) => normalizeClipboardFile(file, index));
}

export type ClipboardImageReadResult =
  | { readonly status: "ok"; readonly files: readonly File[] }
  | { readonly status: "empty" }
  | { readonly status: "unsupported" }
  | { readonly status: "denied" };

export type ClipboardImagePasteResult =
  | { readonly status: "ok" }
  | { readonly status: "empty" }
  | { readonly status: "unsupported" }
  | { readonly status: "denied" }
  | { readonly status: "cancelled" };

export function supportsClipboardImageRead(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard !== "undefined" &&
    typeof navigator.clipboard.read === "function"
  );
}

/** Reads image blobs from the Async Clipboard API (`navigator.clipboard.read`) for 1-tap screenshot attach. */
export async function readClipboardImageFiles(
  clipboard: Pick<Clipboard, "read"> | undefined = typeof navigator !== "undefined"
    ? navigator.clipboard
    : undefined,
): Promise<ClipboardImageReadResult> {
  if (!clipboard || typeof clipboard.read !== "function") {
    return { status: "unsupported" };
  }
  let items: ClipboardItems;
  try {
    items = await clipboard.read();
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      return { status: "denied" };
    }
    return { status: "empty" };
  }
  const files: File[] = [];
  for (const item of items) {
    const preferred =
      CLIPBOARD_IMAGE_MIME_PRIORITY.find((mime) => item.types.includes(mime)) ??
      item.types.find((type) => type.startsWith("image/"));
    if (!preferred) continue;
    try {
      const blob = await item.getType(preferred);
      if (!blob || blob.size <= 0) continue;
      const mime = blob.type || preferred;
      files.push(new File([blob], clipboardImageFilename(mime, files.length), { type: mime }));
    } catch {
      // Skip unreadable clipboard representation.
    }
  }
  if (files.length === 0) return { status: "empty" };
  return { status: "ok", files };
}

/**
 * Marks the attachment scope preparing before `clipboard.read()` awaits so Send cannot race
 * ahead without the pasted image, and drops late reads if the draft was cleared/sent in between.
 */
export async function pasteClipboardImagesToScope(
  scope: string,
  options?: {
    readonly environmentId?: string | undefined;
    readonly clipboard?: Pick<Clipboard, "read"> | undefined;
  },
): Promise<ClipboardImagePasteResult> {
  const epoch = scopeEpoch.get(scope) ?? 0;
  bumpPreparing(scope, 1);
  try {
    const result = await readClipboardImageFiles(options?.clipboard);
    if ((scopeEpoch.get(scope) ?? 0) !== epoch) {
      return { status: "cancelled" };
    }
    if (result.status !== "ok") return result;
    await addPhotosToScope(scope, result.files, { environmentId: options?.environmentId });
    if ((scopeEpoch.get(scope) ?? 0) !== epoch) {
      return { status: "cancelled" };
    }
    return { status: "ok" };
  } finally {
    bumpPreparing(scope, -1);
  }
}

export function extractDroppedFiles(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return [];
  if (dataTransfer.items && dataTransfer.items.length > 0) {
    const out: File[] = [];
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind !== "file") continue;
      if (item.webkitGetAsEntry?.()?.isDirectory === true) continue;
      const file = item.getAsFile();
      if (file) out.push(file);
    }
    if (out.length > 0) return out;
  }
  return Array.from(dataTransfer.files);
}

/** Uploads a non-image file as a raw binary POST so large videos stream without base64 bloat. */
export function httpDeskFileUploader(
  endpoint: string,
  onUnauthorized?: () => void,
): DeskFileUploader {
  return (file, context) =>
    new Promise<DeskFileAttachment>((resolve, reject) => {
      const mimeType = deskFileMimeType(file);
      const params = new URLSearchParams({
        name: file.name || "file.bin",
        mimeType,
      });
      if (context.environmentId) params.set("environmentId", context.environmentId);

      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${endpoint}?${params.toString()}`);
      xhr.timeout = 300_000;
      xhr.setRequestHeader("Content-Type", mimeType);

      const onAbort = () => xhr.abort();
      if (context.signal.aborted) {
        reject(new Error("Завантаження скасовано."));
        return;
      }
      context.signal.addEventListener("abort", onAbort, { once: true });
      const cleanup = () => context.signal.removeEventListener("abort", onAbort);

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          context.onProgress(Math.min(1, event.loaded / event.total));
        }
      };
      xhr.onload = () => {
        cleanup();
        if (xhr.status === 401) {
          onUnauthorized?.();
          reject(new Error("Потрібен вхід."));
          return;
        }
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = JSON.parse(xhr.responseText) as Record<string, unknown>;
        } catch {
          parsed = null;
        }
        if (xhr.status >= 200 && xhr.status < 300 && parsed && typeof parsed.id === "string") {
          resolve({
            type: "file",
            id: parsed.id,
            name: typeof parsed.name === "string" ? parsed.name : file.name || "file.bin",
            mimeType: typeof parsed.mimeType === "string" ? parsed.mimeType : mimeType,
            sizeBytes: typeof parsed.sizeBytes === "number" ? parsed.sizeBytes : file.size,
          });
          return;
        }
        const message =
          (typeof parsed?.error === "string" && parsed.error) ||
          (typeof parsed?.message === "string" && parsed.message) ||
          `Не вдалося завантажити файл (HTTP ${xhr.status}).`;
        reject(new Error(message));
      };
      xhr.onerror = () => {
        cleanup();
        reject(new Error("Немає зв'язку під час завантаження файлу."));
      };
      xhr.ontimeout = () => {
        cleanup();
        reject(new Error("Завантаження файлу тривало занадто довго."));
      };
      xhr.onabort = () => {
        cleanup();
        reject(new Error("Завантаження скасовано."));
      };
      xhr.send(file);
    });
}

export interface ImagePhotoDraft extends DeskImageAttachment {
  readonly type?: "image" | undefined;
  readonly id: string;
  readonly sourceKey?: string | undefined;
}

export interface FilePhotoDraft {
  readonly type: "file";
  readonly id: string;
  readonly attachmentId?: string | undefined;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly uploading?: boolean | undefined;
  readonly progress?: number | undefined;
  readonly error?: string | undefined;
  readonly sourceFile?: File | undefined;
  readonly environmentId?: string | undefined;
}

export type PhotoDraft = ImagePhotoDraft | FilePhotoDraft;

export function isFilePhotoDraft(draft: PhotoDraft): draft is FilePhotoDraft {
  return draft.type === "file";
}

const EMPTY_PHOTOS: readonly PhotoDraft[] = [];

export const photosByScopeStore = createStore<Readonly<Record<string, readonly PhotoDraft[]>>>({});
const preparingByScopeStore = createStore<Readonly<Record<string, number>>>({});
const scopeEpoch = new Map<string, number>();
const uploadControllers = new Map<string, AbortController>();

function abortDraftUpload(draftId: string) {
  const controller = uploadControllers.get(draftId);
  if (controller) {
    uploadControllers.delete(draftId);
    controller.abort();
  }
}

export function readScopePhotos(scope: string): readonly DeskAttachment[] {
  const drafts = photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS;
  const out: DeskAttachment[] = [];
  for (const draft of drafts) {
    if (isFilePhotoDraft(draft)) {
      if (draft.attachmentId && !draft.uploading && !draft.error) {
        out.push({
          type: "file",
          id: draft.attachmentId,
          name: draft.name,
          mimeType: draft.mimeType,
          sizeBytes: draft.sizeBytes,
        });
      }
    } else {
      out.push({
        type: "image",
        name: draft.name,
        mimeType: draft.mimeType,
        sizeBytes: draft.sizeBytes,
        dataUrl: draft.dataUrl,
      });
    }
  }
  return out;
}

export function isScopePreparingPhotos(scope: string): boolean {
  if ((preparingByScopeStore.get()[scope] ?? 0) > 0) return true;
  const drafts = photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS;
  return drafts.some((draft) => isFilePhotoDraft(draft) && draft.uploading === true);
}

export function hasFailedScopePhotos(scope: string): boolean {
  const drafts = photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS;
  return drafts.some((draft) => isFilePhotoDraft(draft) && Boolean(draft.error));
}

export function useScopePhotos(scope: string) {
  const photos = useStore(photosByScopeStore)[scope] ?? EMPTY_PHOTOS;
  const preparingCount = useStore(preparingByScopeStore)[scope] ?? 0;
  const uploading = photos.some((draft) => isFilePhotoDraft(draft) && draft.uploading === true);
  const hasFailed = photos.some((draft) => isFilePhotoDraft(draft) && Boolean(draft.error));
  return { photos, preparing: preparingCount > 0 || uploading, hasFailed };
}

function setScopePhotos(
  scope: string,
  update: (prev: readonly PhotoDraft[]) => readonly PhotoDraft[],
) {
  photosByScopeStore.set((all) => {
    const prev = all[scope] ?? EMPTY_PHOTOS;
    const next = update(prev);
    if (next.length === 0) {
      if (!(scope in all)) return all;
      const copy = { ...all };
      delete copy[scope];
      return copy;
    }
    return { ...all, [scope]: next };
  });
}

function bumpPreparing(scope: string, delta: number) {
  preparingByScopeStore.set((all) => {
    const next = Math.max(0, (all[scope] ?? 0) + delta);
    if (next === 0) {
      if (!(scope in all)) return all;
      const copy = { ...all };
      delete copy[scope];
      return copy;
    }
    return { ...all, [scope]: next };
  });
}

export function clearScopePhotos(scope: string) {
  scopeEpoch.set(scope, (scopeEpoch.get(scope) ?? 0) + 1);
  for (const draft of photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS) {
    abortDraftUpload(draft.id);
  }
  setScopePhotos(scope, () => EMPTY_PHOTOS);
}

export function removeScopePhotoById(scope: string, id: string) {
  abortDraftUpload(id);
  setScopePhotos(scope, (prev) => prev.filter((item) => item.id !== id));
}

export function removeScopePhotoAt(scope: string, index: number) {
  const target = (photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS)[index];
  if (target) abortDraftUpload(target.id);
  setScopePhotos(scope, (prev) => prev.filter((_, i) => i !== index));
}

/** Returns false without mutating the draft if restoring would exceed attachment limits. */
export function restoreScopePhotos(scope: string, attachments: readonly DeskAttachment[]): boolean {
  if (attachments.length === 0) return true;
  const current = photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS;
  if (current.length + attachments.length > MAX_PHOTOS) {
    say(
      `У чернетці не вистачає місця для ${attachments.length} вкладень (максимум ${MAX_PHOTOS}). Прибери зайві й спробуй ще раз.`,
      { tone: "error" },
    );
    return false;
  }
  const currentImageBytes = current.reduce(
    (sum, item) => sum + (isFilePhotoDraft(item) ? 0 : item.sizeBytes),
    0,
  );
  const addedImageBytes = attachments.reduce(
    (sum, item) => sum + (isDeskFileAttachment(item) ? 0 : item.sizeBytes),
    0,
  );
  if (currentImageBytes + addedImageBytes > MAX_TOTAL_IMAGE_BYTES) {
    say("Разом із чернеткою фото перевищують 12 МБ. Прибери зайві й спробуй ще раз.", {
      tone: "error",
    });
    return false;
  }
  const currentFileBytes = current.reduce(
    (sum, item) => sum + (isFilePhotoDraft(item) ? item.sizeBytes : 0),
    0,
  );
  const addedFileBytes = attachments.reduce(
    (sum, item) => sum + (isDeskFileAttachment(item) ? item.sizeBytes : 0),
    0,
  );
  if (currentFileBytes + addedFileBytes > MAX_TOTAL_FILE_BYTES) {
    say("Разом із чернеткою файли перевищують 100 МБ. Прибери зайві й спробуй ще раз.", {
      tone: "error",
    });
    return false;
  }
  setScopePhotos(scope, (prev) => [
    ...prev,
    ...attachments.map<PhotoDraft>((item) =>
      isDeskFileAttachment(item)
        ? {
            type: "file",
            id: crypto.randomUUID(),
            attachmentId: item.id,
            name: item.name,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
          }
        : { ...item, type: "image", id: crypto.randomUUID() },
    ),
  ]);
  return true;
}

export function formatFileSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} Б`;
  const kb = sizeBytes / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} КБ`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsDataURL(blob);
  });
}

function loadBitmap(file: Blob): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth,
        height: img.naturalHeight,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        close: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Image decode failed"));
    };
    img.src = url;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mime, quality));
}

function renameExt(name: string, ext: string): string {
  const base = name.replace(/\.[^.]+$/, "").trim() || "photo";
  return `${base.slice(0, 100)}.${ext}`;
}

function isRasterImageFile(file: File): boolean {
  const rawType = file.type.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (
    rawType === "image/svg+xml" ||
    rawType === "image/dng" ||
    rawType === "image/x-dng" ||
    rawType === "image/x-adobe-dng" ||
    /\.dng$/i.test(file.name)
  ) {
    return false;
  }
  if (rawType.startsWith("image/")) return true;
  return (
    (rawType === "" || rawType === "application/octet-stream") &&
    /\.(png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i.test(file.name)
  );
}

async function normalizeImage(
  file: File,
  options?: {
    readonly fallbackToFileOnDecodeFailure?: boolean;
    readonly requireDecode?: boolean;
    readonly silentError?: boolean;
  },
): Promise<ImagePhotoDraft | "fallback-file" | null> {
  const rawType = file.type.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (file.size === 0) {
    if (!options?.silentError) say("Порожній файл зображення.", { tone: "error" });
    return null;
  }
  if (file.size > MAX_SOURCE_BYTES) {
    if (!options?.silentError) say("Фото завелике для обробки.", { tone: "error" });
    return null;
  }

  const directDraft = async (): Promise<ImagePhotoDraft | null> => {
    if (rawType === "image/gif" && file.size <= MAX_IMAGE_BYTES) {
      return {
        type: "image",
        id: crypto.randomUUID(),
        name: file.name || "photo.gif",
        mimeType: "image/gif",
        sizeBytes: file.size,
        dataUrl: await readAsDataUrl(file),
      };
    }
    if (DIRECT_MIMES.has(rawType as DeskImageMimeType) && file.size <= COMPRESS_ABOVE_BYTES) {
      return {
        type: "image",
        id: crypto.randomUUID(),
        name: file.name || `photo.${rawType.split("/")[1]}`,
        mimeType: rawType as DeskImageMimeType,
        sizeBytes: file.size,
        dataUrl: await readAsDataUrl(file),
      };
    }
    return null;
  };

  if (!options?.requireDecode) {
    const fast = await directDraft();
    if (fast !== null) return fast;
  }

  let loaded: Awaited<ReturnType<typeof loadBitmap>>;
  try {
    loaded = await loadBitmap(file);
    if (loaded.width <= 0 || loaded.height <= 0) {
      loaded.close();
      throw new Error("Image has zero dimensions");
    }
  } catch {
    if (
      !options?.requireDecode &&
      DIRECT_MIMES.has(rawType as DeskImageMimeType) &&
      file.size <= MAX_IMAGE_BYTES
    ) {
      return {
        type: "image",
        id: crypto.randomUUID(),
        name: file.name || "photo.jpg",
        mimeType: rawType as DeskImageMimeType,
        sizeBytes: file.size,
        dataUrl: await readAsDataUrl(file),
      };
    }
    if (options?.fallbackToFileOnDecodeFailure) {
      return "fallback-file";
    }
    if (!options?.silentError) {
      say("Не вдалося прочитати фото. Спробуй PNG, JPEG або WebP.", { tone: "error" });
    }
    return null;
  }

  try {
    const verifiedDirect = await directDraft();
    if (verifiedDirect !== null) return verifiedDirect;
    const scale = Math.min(1, MAX_EDGE / Math.max(loaded.width, loaded.height, 1));
    const w = Math.max(1, Math.round(loaded.width * scale));
    const h = Math.max(1, Math.round(loaded.height * scale));
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      if (!options?.silentError) say("Не вдалося стиснути фото.", { tone: "error" });
      return null;
    }

    for (const dimScale of [1, 0.72]) {
      canvas.width = Math.max(1, Math.round(w * dimScale));
      canvas.height = Math.max(1, Math.round(h * dimScale));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      loaded.draw(ctx, canvas.width, canvas.height);
      for (const quality of QUALITY_STEPS) {
        const blob = await canvasToBlob(canvas, "image/jpeg", quality);
        if (blob && blob.size > 0 && blob.size <= MAX_IMAGE_BYTES) {
          return {
            type: "image",
            id: crypto.randomUUID(),
            name: renameExt(file.name || "photo", "jpg"),
            mimeType: "image/jpeg",
            sizeBytes: blob.size,
            dataUrl: await readAsDataUrl(blob),
          };
        }
      }
    }
    say("Фото завелике навіть після стиснення (макс. 4 МБ).", { tone: "error" });
    return null;
  } finally {
    loaded.close();
  }
}

function startFileDraftUpload(
  scope: string,
  draftId: string,
  file: File,
  uploader: DeskFileUploader,
  environmentId?: string,
) {
  const epoch = scopeEpoch.get(scope) ?? 0;
  const controller = new AbortController();
  uploadControllers.set(draftId, controller);

  void uploader(file, {
    scope,
    environmentId,
    signal: controller.signal,
    onProgress: (ratio) => {
      if ((scopeEpoch.get(scope) ?? 0) !== epoch || controller.signal.aborted) return;
      setScopePhotos(scope, (prev) =>
        prev.map((item) =>
          item.id === draftId && isFilePhotoDraft(item)
            ? { ...item, progress: Math.round(ratio * 100) }
            : item,
        ),
      );
    },
  }).then(
    (uploaded) => {
      if (uploadControllers.get(draftId) === controller) uploadControllers.delete(draftId);
      if ((scopeEpoch.get(scope) ?? 0) !== epoch || controller.signal.aborted) return;
      setScopePhotos(scope, (prev) =>
        prev.map((item) =>
          item.id === draftId && isFilePhotoDraft(item)
            ? {
                ...item,
                attachmentId: uploaded.id,
                name: uploaded.name,
                mimeType: uploaded.mimeType,
                sizeBytes: uploaded.sizeBytes,
                uploading: false,
                progress: 100,
                error: undefined,
                sourceFile: undefined,
              }
            : item,
        ),
      );
    },
    (error: unknown) => {
      if (uploadControllers.get(draftId) === controller) uploadControllers.delete(draftId);
      if ((scopeEpoch.get(scope) ?? 0) !== epoch || controller.signal.aborted) return;
      const message = error instanceof Error && error.message ? error.message : "Збій завантаження";
      setScopePhotos(scope, (prev) =>
        prev.map((item) =>
          item.id === draftId && isFilePhotoDraft(item)
            ? { ...item, uploading: false, error: message }
            : item,
        ),
      );
      say(`Не вдалося завантажити «${file.name || "файл"}».`, {
        detail: message,
        tone: "error",
      });
    },
  );
}

export function retryScopeFileUpload(scope: string, id: string): void {
  const uploader = fileUploaderStore.get();
  if (!uploader) return;
  const draft = (photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS).find(
    (item): item is FilePhotoDraft => item.id === id && isFilePhotoDraft(item),
  );
  if (!draft || !draft.sourceFile || draft.uploading) return;
  setScopePhotos(scope, (prev) =>
    prev.map((item) =>
      item.id === id && isFilePhotoDraft(item)
        ? { ...item, uploading: true, progress: 0, error: undefined }
        : item,
    ),
  );
  startFileDraftUpload(scope, id, draft.sourceFile, uploader, draft.environmentId);
}

interface AddPhotosOutcome {
  readonly added: number;
  readonly duplicate: boolean;
  readonly decodeFailed: boolean;
  readonly refused: string | null;
}

async function addPhotosToScopeInternal(
  scope: string,
  files: FileList | readonly File[],
  options?: {
    readonly environmentId?: string | undefined;
    readonly sourceKey?: string | undefined;
    readonly allowFileFallback?: boolean | undefined;
    readonly silentDecodeError?: boolean | undefined;
  },
): Promise<AddPhotosOutcome> {
  const list = Array.from(files);
  if (list.length === 0) {
    return { added: 0, duplicate: false, decodeFailed: false, refused: null };
  }
  const epoch = scopeEpoch.get(scope) ?? 0;
  const uploader = fileUploaderStore.get();
  const allowFileFallback = options?.allowFileFallback ?? true;
  let added = 0;
  let duplicate = false;
  let decodeFailed = false;
  let lastRefused: string | null = null;
  bumpPreparing(scope, 1);
  try {
    for (const file of list) {
      if ((scopeEpoch.get(scope) ?? 0) !== epoch) {
        return { added, duplicate, decodeFailed, refused: lastRefused };
      }
      if ((photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS).length >= MAX_PHOTOS) {
        lastRefused = `Можна додати не більше ${MAX_PHOTOS} вкладень за раз.`;
        say(lastRefused);
        break;
      }

      if (isRasterImageFile(file)) {
        const photo = await normalizeImage(file, {
          fallbackToFileOnDecodeFailure: allowFileFallback && uploader !== null,
          requireDecode: !allowFileFallback,
          silentError: options?.silentDecodeError === true,
        });
        if ((scopeEpoch.get(scope) ?? 0) !== epoch) {
          return { added, duplicate, decodeFailed, refused: lastRefused };
        }
        if (photo === null) {
          decodeFailed = true;
          continue;
        }
        if (photo !== "fallback-file") {
          let refused: string | null = null;
          let wasDuplicate = false;
          let committed = false;
          setScopePhotos(scope, (prev) => {
            if (
              options?.sourceKey !== undefined &&
              prev.some((item) => !isFilePhotoDraft(item) && item.sourceKey === options.sourceKey)
            ) {
              wasDuplicate = true;
              return prev;
            }
            if (prev.length >= MAX_PHOTOS) {
              refused = `Можна додати не більше ${MAX_PHOTOS} вкладень за раз.`;
              return prev;
            }
            const total = prev.reduce(
              (sum, item) => sum + (isFilePhotoDraft(item) ? 0 : item.sizeBytes),
              0,
            );
            if (total + photo.sizeBytes > MAX_TOTAL_IMAGE_BYTES) {
              refused = "Загальний розмір фото перевищує 12 МБ.";
              return prev;
            }
            const tagged: ImagePhotoDraft =
              options?.sourceKey !== undefined ? { ...photo, sourceKey: options.sourceKey } : photo;
            committed = true;
            return [...prev, tagged];
          });
          if (wasDuplicate) {
            duplicate = true;
            continue;
          }
          if (refused !== null) {
            lastRefused = refused;
            say(refused, { tone: "error" });
            break;
          }
          if (committed) added += 1;
          continue;
        }
      }

      if (!allowFileFallback) {
        decodeFailed = true;
        continue;
      }
      if (uploader === null) {
        say("Додавати можна лише зображення (PNG, JPEG, GIF, WebP).", { tone: "error" });
        continue;
      }
      if (file.size <= 0) {
        say(`Файл «${file.name || "без назви"}» порожній.`, { tone: "error" });
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        say(`Файл «${file.name || "без назви"}» завеликий (максимум 50 МБ).`, { tone: "error" });
        continue;
      }

      const draftId = crypto.randomUUID();
      const mimeType = deskFileMimeType(file);
      let refused: string | null = null;
      let committed = false;
      setScopePhotos(scope, (prev) => {
        if (prev.length >= MAX_PHOTOS) {
          refused = `Можна додати не більше ${MAX_PHOTOS} вкладень за раз.`;
          return prev;
        }
        const totalFiles = prev.reduce(
          (sum, item) => sum + (isFilePhotoDraft(item) ? item.sizeBytes : 0),
          0,
        );
        if (totalFiles + file.size > MAX_TOTAL_FILE_BYTES) {
          refused = "Загальний розмір файлів перевищує 100 МБ.";
          return prev;
        }
        committed = true;
        return [
          ...prev,
          {
            type: "file",
            id: draftId,
            name: file.name || "file.bin",
            mimeType,
            sizeBytes: file.size,
            uploading: true,
            progress: 0,
            sourceFile: file,
            environmentId: options?.environmentId,
          },
        ];
      });
      if (refused !== null) {
        lastRefused = refused;
        say(refused, { tone: "error" });
        break;
      }
      if (committed) {
        added += 1;
        startFileDraftUpload(scope, draftId, file, uploader, options?.environmentId);
      }
    }
    return { added, duplicate, decodeFailed, refused: lastRefused };
  } finally {
    bumpPreparing(scope, -1);
  }
}

export async function addPhotosToScope(
  scope: string,
  files: FileList | readonly File[],
  options?: {
    readonly environmentId?: string | undefined;
    readonly sourceKey?: string | undefined;
  },
): Promise<void> {
  await addPhotosToScopeInternal(scope, files, options);
}

export function AttachmentKindIcon(props: {
  readonly mimeType: string;
  readonly name: string;
  readonly className?: string;
}) {
  const mime = props.mimeType.toLowerCase();
  const lower = props.name.toLowerCase();
  if (mime.startsWith("video/") || /\.(mp4|mov|webm|m4v|mkv|3gp)$/.test(lower)) {
    return <FilmIcon className={props.className} />;
  }
  if (mime.startsWith("audio/") || /\.(mp3|m4a|ogg|wav|opus|aac|flac)$/.test(lower)) {
    return <MusicIcon className={props.className} />;
  }
  if (mime === "application/zip" || /\.(zip|tar|gz|7z|rar)$/.test(lower)) {
    return <FileArchiveIcon className={props.className} />;
  }
  if (
    mime === "application/pdf" ||
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("document") ||
    mime.includes("msword") ||
    mime.includes("spreadsheet") ||
    mime.includes("presentation") ||
    /\.(pdf|txt|md|csv|json|docx?|xlsx?|pptx?)$/.test(lower)
  ) {
    return <FileTextIcon className={props.className} />;
  }
  return <FileIcon className={props.className} />;
}

export function PhotoPickButton(props: {
  readonly scope: string;
  readonly environmentId?: string | undefined;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly label?: string;
  readonly icon?: "photo" | "attach";
  readonly mode?: "auto" | "images" | "files";
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { photos, preparing } = useScopePhotos(props.scope);
  const supportsFiles = useStore(fileUploaderStore) !== null;
  const full = photos.length >= MAX_PHOTOS;
  const mode = props.mode ?? "auto";
  const imagesOnly = mode === "images" || (mode === "auto" && !supportsFiles);
  const icon = props.icon ?? (imagesOnly ? "photo" : "attach");
  const label =
    props.label ??
    (imagesOnly
      ? "Додати фото або скріншот"
      : mode === "files"
        ? "Додати файл"
        : "Додати файл або фото");
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={imagesOnly ? "image/*" : undefined}
        multiple
        className="hidden"
        onChange={(event) => {
          const files = event.target.files;
          if (!files || files.length === 0) return;
          const picked = Array.from(files);
          event.target.value = "";
          void addPhotosToScope(props.scope, picked, { environmentId: props.environmentId });
        }}
      />
      <DeskIconButton
        data-photo-button={props.scope}
        data-photo-mode={imagesOnly ? "images" : "files"}
        aria-label={label}
        title={label}
        aria-busy={preparing || undefined}
        disabled={props.disabled || full}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => inputRef.current?.click()}
        className={props.className}
      >
        {preparing ? (
          <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" />
        ) : icon === "attach" ? (
          <PaperclipIcon className="size-4" />
        ) : (
          <ImagePlusIcon className="size-4.5" />
        )}
      </DeskIconButton>
    </>
  );
}

export function LatestScreenshotButton(props: {
  readonly scope: string;
  readonly environmentId?: string | undefined;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onAttached?: () => void;
}) {
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const { photos } = useScopePhotos(props.scope);
  const full = photos.length >= MAX_PHOTOS;
  const label = "Додати останній скріншот";

  const openFallbackPicker = () => {
    fallbackInputRef.current?.click();
  };

  const onClick = async () => {
    if (loading || full) return;
    setLoading(true);
    try {
      const result = await attachLatestScreenshotToScope(props.scope, {
        environmentId: props.environmentId,
      });
      if (result.status === "ok") {
        props.onAttached?.();
      } else if (result.status === "duplicate") {
        say("Останній скріншот уже додано.", {
          action: { label: "Обрати фото", run: openFallbackPicker },
        });
      } else if (result.status === "empty") {
        const activation =
          typeof navigator !== "undefined"
            ? (
                navigator as Navigator & {
                  readonly userActivation?: { readonly isActive: boolean };
                }
              ).userActivation
            : undefined;
        openFallbackPicker();
        if (activation && !activation.isActive) {
          say("Свіжих скріншотів немає.", {
            action: { label: "Обрати фото", run: openFallbackPicker },
          });
        }
      } else if (result.status === "error") {
        say("Не вдалося отримати останній скріншот.", {
          detail: result.message,
          tone: "error",
          action: { label: "Обрати фото", run: openFallbackPicker },
        });
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <input
        ref={fallbackInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = event.target.files;
          if (!files || files.length === 0) return;
          const picked = Array.from(files);
          event.target.value = "";
          void addPhotosToScope(props.scope, picked, { environmentId: props.environmentId });
        }}
      />
      <DeskIconButton
        data-latest-screenshot-button={props.scope}
        aria-label={label}
        title="Останній скріншот (1 тап)"
        aria-busy={loading || undefined}
        disabled={props.disabled || full || loading}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => void onClick()}
        className={props.className}
      >
        {loading ? (
          <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" />
        ) : (
          <ScreenshotIcon className="size-4.5" />
        )}
      </DeskIconButton>
    </>
  );
}

export function PastePhotoButton(props: {
  readonly scope: string;
  readonly environmentId?: string | undefined;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onPasted?: () => void;
}) {
  const [reading, setReading] = useState(false);
  const { photos } = useScopePhotos(props.scope);
  if (!supportsClipboardImageRead()) return null;
  const full = photos.length >= MAX_PHOTOS;
  const label = "Вставити скріншот із буфера";

  const onClick = async () => {
    if (reading || full) return;
    setReading(true);
    try {
      const result = await pasteClipboardImagesToScope(props.scope, {
        environmentId: props.environmentId,
      });
      if (result.status === "ok") {
        props.onPasted?.();
      } else if (result.status === "denied") {
        say("Немає доступу до буфера обміну.", {
          detail: "Дозволь читання буфера для сайту або встав скріншот прямо в поле вводу.",
          tone: "error",
        });
      } else if (result.status === "empty") {
        say("У буфері немає зображення.", {
          detail: "Натисни «Copy» на банері скріншота або скопіюй фото й спробуй ще раз.",
        });
      }
    } finally {
      setReading(false);
    }
  };

  return (
    <DeskIconButton
      data-paste-photo-button={props.scope}
      aria-label={label}
      title={label}
      aria-busy={reading || undefined}
      disabled={props.disabled || full || reading}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => void onClick()}
      className={props.className}
    >
      {reading ? (
        <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" />
      ) : (
        <ClipboardPasteIcon className="size-4.5" />
      )}
    </DeskIconButton>
  );
}

export function PhotoStrip(props: {
  readonly photos: readonly PhotoDraft[];
  readonly numbered?: boolean;
  readonly singleRow?: boolean;
  readonly scope?: string | undefined;
  readonly onRemove: (id: string, index: number) => void;
  readonly className?: string;
}) {
  if (props.photos.length === 0) return null;
  return (
    <div
      data-photo-strip={props.photos.length}
      data-desk-scroller={props.singleRow ? "" : undefined}
      className={cn(
        "flex gap-2",
        props.singleRow
          ? "flex-nowrap overflow-x-auto overscroll-x-contain pt-2 pr-2"
          : "flex-wrap",
        props.className,
      )}
    >
      {props.photos.map((item, index) =>
        isFilePhotoDraft(item) ? (
          <div
            key={item.id}
            data-file-attachment={item.name}
            data-tone={item.error ? "danger" : undefined}
            data-upload-state={item.error ? "failed" : item.uploading ? "uploading" : "ready"}
            className={cn(
              "relative flex h-16 max-w-56 shrink-0 items-center gap-2.5 pr-3 pl-2.5",
              item.error
                ? "desk-notice"
                : "rounded-[16px] border border-(--desk-line) bg-(--desk-subtle)",
            )}
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-(--desk-surface) text-(--desk-ink-2)">
              {item.uploading ? (
                <LoaderCircleIcon className="size-4.5 animate-spin text-(--desk-info) motion-reduce:animate-none" />
              ) : (
                <AttachmentKindIcon
                  mimeType={item.mimeType}
                  name={item.name}
                  className="size-4.5"
                />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-(--desk-ink) text-xs leading-tight">
                {item.name}
              </p>
              <p className="mt-0.5 truncate text-(--desk-ink-3) text-2xs tabular-nums">
                {item.error ? (
                  <span className="text-(--desk-danger)">Помилка завантаження</span>
                ) : item.uploading ? (
                  item.progress && item.progress > 0 ? (
                    `Завантаження ${item.progress}%`
                  ) : (
                    "Завантаження…"
                  )
                ) : (
                  formatFileSize(item.sizeBytes)
                )}
              </p>
            </div>
            {item.error && props.scope && item.sourceFile ? (
              <button
                type="button"
                aria-label={`Повторити завантаження ${item.name}`}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => retryScopeFileUpload(props.scope!, item.id)}
                className="desk-pressable relative flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-(--desk-line) bg-(--desk-surface) text-(--desk-ink) hover:bg-(--desk-fill-hover) pointer-coarse:after:absolute pointer-coarse:after:size-11"
              >
                <RotateCwIcon className="size-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={`Прибрати файл ${item.name}`}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => props.onRemove(item.id, index)}
              className="-top-1.5 -right-1.5 absolute flex size-6 cursor-pointer items-center justify-center rounded-full border border-(--desk-line-strong) bg-(--desk-raised) text-(--desk-ink-2) transition-colors hover:text-(--desk-ink) pointer-coarse:after:absolute pointer-coarse:after:size-11"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        ) : (
          <div key={item.id} className="relative shrink-0">
            <img
              src={item.dataUrl}
              alt={item.name}
              className="size-16 rounded-[12px] border border-(--desk-line) object-cover"
            />
            {props.numbered ? (
              <span className="absolute bottom-1 left-1 rounded-[6px] bg-(--desk-raised) px-1 font-mono text-(--desk-ink-2) text-2xs">
                IMG{index + 1}
              </span>
            ) : null}
            <button
              type="button"
              aria-label={`Прибрати фото ${index + 1}`}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => props.onRemove(item.id, index)}
              className="-top-1.5 -right-1.5 absolute flex size-6 cursor-pointer items-center justify-center rounded-full border border-(--desk-line-strong) bg-(--desk-raised) text-(--desk-ink-2) transition-colors hover:text-(--desk-ink) pointer-coarse:after:absolute pointer-coarse:after:size-11"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        ),
      )}
    </div>
  );
}
