// oxlint-disable effecttsgo/crypto-random-uuid, effecttsgo/global-console -- a plain page, with no Effect runtime
import { ImagePlusIcon, LoaderCircleIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useRef } from "react";

import type { DeskImageAttachment, DeskImageMimeType } from "../shared/protocol.ts";
import { cn } from "./cn.ts";
import { createStore, useStore } from "./store.ts";
import { say } from "./toast.tsx";

export const MAX_PHOTOS = 6;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024;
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

export interface PhotoDraft extends DeskImageAttachment {
  readonly id: string;
}

const EMPTY_PHOTOS: readonly PhotoDraft[] = [];

/** Keyed by card key or `"chat:composer"`, so switching cards/tabs never loses attached photos. */
export const photosByScopeStore = createStore<Readonly<Record<string, readonly PhotoDraft[]>>>({});
const preparingByScopeStore = createStore<Readonly<Record<string, number>>>({});
const scopeEpoch = new Map<string, number>();

export const readScopePhotos = (scope: string): readonly PhotoDraft[] =>
  photosByScopeStore.get()[scope] ?? EMPTY_PHOTOS;

export const isScopePreparingPhotos = (scope: string): boolean =>
  (preparingByScopeStore.get()[scope] ?? 0) > 0;

export function useScopePhotos(scope: string) {
  const photos = useStore(photosByScopeStore)[scope] ?? EMPTY_PHOTOS;
  const preparing = (useStore(preparingByScopeStore)[scope] ?? 0) > 0;
  return { photos, preparing };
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
  setScopePhotos(scope, () => EMPTY_PHOTOS);
}

export function removeScopePhotoById(scope: string, id: string) {
  setScopePhotos(scope, (prev) => prev.filter((item) => item.id !== id));
}

export function removeScopePhotoAt(scope: string, index: number) {
  setScopePhotos(scope, (prev) => prev.filter((_, i) => i !== index));
}

/** Returns false (without mutating the draft) if restoring would exceed 6 photos or 12 MiB. */
export function restoreScopePhotos(
  scope: string,
  attachments: readonly DeskImageAttachment[],
): boolean {
  if (attachments.length === 0) return true;
  const current = readScopePhotos(scope);
  const currentBytes = current.reduce((sum, item) => sum + item.sizeBytes, 0);
  const addedBytes = attachments.reduce((sum, item) => sum + item.sizeBytes, 0);
  if (current.length + attachments.length > MAX_PHOTOS) {
    say(
      `У чернетці не вистачає місця для ${attachments.length} фото (максимум ${MAX_PHOTOS}). Прибери зайві й спробуй ще раз.`,
      {
        tone: "error",
      },
    );
    return false;
  }
  if (currentBytes + addedBytes > MAX_TOTAL_IMAGE_BYTES) {
    say("Разом із чернеткою фото перевищують 12 МБ. Прибери зайві й спробуй ще раз.", {
      tone: "error",
    });
    return false;
  }
  setScopePhotos(scope, (prev) => [
    ...prev,
    ...attachments.map((item) => ({ ...item, id: crypto.randomUUID() })),
  ]);
  return true;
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

async function normalizeOne(file: File): Promise<PhotoDraft | null> {
  const rawType = file.type.trim().toLowerCase();
  const looksImage =
    rawType.startsWith("image/") || /\.(png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i.test(file.name);
  if (!looksImage) {
    say("Додавати можна лише зображення (PNG, JPEG, GIF, WebP).", { tone: "error" });
    return null;
  }
  if (file.size === 0) {
    say("Порожній файл зображення.", { tone: "error" });
    return null;
  }
  if (file.size > MAX_SOURCE_BYTES) {
    say("Фото завелике для обробки.", { tone: "error" });
    return null;
  }

  // Keep animated GIFs intact when already within limit.
  if (rawType === "image/gif" && file.size <= MAX_IMAGE_BYTES) {
    return {
      id: crypto.randomUUID(),
      name: file.name || "photo.gif",
      mimeType: "image/gif",
      sizeBytes: file.size,
      dataUrl: await readAsDataUrl(file),
    };
  }

  // Fast path: small supported PNG/JPEG/WebP.
  if (DIRECT_MIMES.has(rawType as DeskImageMimeType) && file.size <= COMPRESS_ABOVE_BYTES) {
    return {
      id: crypto.randomUUID(),
      name: file.name || `photo.${rawType.split("/")[1]}`,
      mimeType: rawType as DeskImageMimeType,
      sizeBytes: file.size,
      dataUrl: await readAsDataUrl(file),
    };
  }

  let loaded: Awaited<ReturnType<typeof loadBitmap>>;
  try {
    loaded = await loadBitmap(file);
  } catch {
    if (DIRECT_MIMES.has(rawType as DeskImageMimeType) && file.size <= MAX_IMAGE_BYTES) {
      return {
        id: crypto.randomUUID(),
        name: file.name || "photo.jpg",
        mimeType: rawType as DeskImageMimeType,
        sizeBytes: file.size,
        dataUrl: await readAsDataUrl(file),
      };
    }
    say("Не вдалося прочитати фото. Спробуй PNG, JPEG або WebP.", { tone: "error" });
    return null;
  }

  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(loaded.width, loaded.height, 1));
    const w = Math.max(1, Math.round(loaded.width * scale));
    const h = Math.max(1, Math.round(loaded.height * scale));
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      say("Не вдалося стиснути фото.", { tone: "error" });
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

/**
 * Compresses and appends photos to a scope store while enforcing both MAX_PHOTOS (6) and
 * MAX_TOTAL_IMAGE_BYTES (12 MiB) against live store state, preventing parallel-pick races.
 */
export async function addPhotosToScope(
  scope: string,
  files: FileList | readonly File[],
): Promise<void> {
  const list = Array.from(files);
  if (list.length === 0) return;
  const epoch = scopeEpoch.get(scope) ?? 0;
  bumpPreparing(scope, 1);
  try {
    for (const file of list) {
      if ((scopeEpoch.get(scope) ?? 0) !== epoch) return;
      if (readScopePhotos(scope).length >= MAX_PHOTOS) {
        say(`Можна додати не більше ${MAX_PHOTOS} фото за раз.`);
        break;
      }
      const photo = await normalizeOne(file);
      if (photo === null) continue;
      if ((scopeEpoch.get(scope) ?? 0) !== epoch) return;

      let refused: string | null = null;
      setScopePhotos(scope, (prev) => {
        if (prev.length >= MAX_PHOTOS) {
          refused = `Можна додати не більше ${MAX_PHOTOS} фото за раз.`;
          return prev;
        }
        const total = prev.reduce((sum, item) => sum + item.sizeBytes, 0);
        if (total + photo.sizeBytes > MAX_TOTAL_IMAGE_BYTES) {
          refused = "Загальний розмір фото перевищує 12 МБ.";
          return prev;
        }
        return [...prev, photo];
      });
      if (refused !== null) {
        say(refused, { tone: "error" });
        break;
      }
    }
  } finally {
    bumpPreparing(scope, -1);
  }
}

export function PhotoPickButton(props: {
  readonly scope: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly label?: string;
  readonly icon?: "photo" | "attach";
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { photos, preparing } = useScopePhotos(props.scope);
  const full = photos.length >= MAX_PHOTOS;
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = event.target.files;
          if (!files || files.length === 0) return;
          const picked = Array.from(files);
          event.target.value = "";
          void addPhotosToScope(props.scope, picked);
        }}
      />
      <button
        type="button"
        data-photo-button={props.scope}
        aria-label={props.label ?? "Додати фото"}
        aria-busy={preparing || undefined}
        disabled={props.disabled || full}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => inputRef.current?.click()}
        className={cn(
          "flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground disabled:cursor-default disabled:opacity-40 pointer-coarse:size-11",
          props.className,
        )}
      >
        {preparing ? (
          <LoaderCircleIcon className="size-4 animate-spin" />
        ) : props.icon === "attach" ? (
          <PaperclipIcon className="size-4" />
        ) : (
          <ImagePlusIcon className="size-4.5" />
        )}
      </button>
    </>
  );
}

export function PhotoStrip(props: {
  readonly photos: readonly PhotoDraft[];
  readonly numbered?: boolean;
  readonly onRemove: (id: string, index: number) => void;
  readonly className?: string;
}) {
  if (props.photos.length === 0) return null;
  return (
    <div
      data-photo-strip={props.photos.length}
      className={cn("flex flex-wrap gap-2", props.className)}
    >
      {props.photos.map((photo, index) => (
        <div key={photo.id} className="relative shrink-0">
          <img
            src={photo.dataUrl}
            alt={photo.name}
            className="size-16 rounded-xl border border-border object-cover"
          />
          {props.numbered ? (
            <span className="absolute bottom-1 left-1 rounded bg-background/85 px-1 font-mono text-2xs">
              IMG{index + 1}
            </span>
          ) : null}
          <button
            type="button"
            aria-label={`Прибрати фото ${index + 1}`}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => props.onRemove(photo.id, index)}
            className="-top-1.5 -right-1.5 absolute flex size-6 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-xs hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
