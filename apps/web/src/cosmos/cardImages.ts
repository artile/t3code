import { deletePendingAttachmentUpload } from "@t3tools/client-runtime/state/attachments";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  type ChatFileAttachment,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  type UploadChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import { deskFileMimeType, extractDroppedFiles } from "@t3tools/optimus-desk-ui";
import { GENERIC_MIME_TYPES, imageMimeType, isSvgAttachment } from "@t3tools/shared/image";
import * as Atom from "effect/reactivity/Atom";

import { toastManager } from "../components/ui/toast";
import {
  compressImageToByteLimit,
  isHeicImageFile,
  readFileAsDataUrl,
} from "../lib/imageCompression";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { attachmentEnvironment } from "../state/attachments";
import { uploadDeskFileToEnvironment } from "./desktopFileUpload";

/** A card waits only seconds for its answer to go out, so its images stay small. */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES;
const MAX_TOTAL_FILE_BYTES = 100 * 1024 * 1024;
const MAX_IMAGES = 8;
/** The message of an answer that is only images. */
export const IMAGES_ONLY = "Дивись зображення.";
/** The message of an answer that carries uploaded file attachments. */
export const FILES_ONLY = "Дивись вкладення.";

export type CardImage = UploadChatImageAttachment & { readonly id: string };

export interface CardFileDraft {
  readonly type: "file";
  readonly id: string;
  readonly attachmentId?: ChatAttachmentId | undefined;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly uploading?: boolean | undefined;
  readonly progress?: number | undefined;
  readonly error?: string | undefined;
  readonly sourceFile?: File | undefined;
  readonly environmentId?: EnvironmentId | undefined;
}

export type CardDraftAttachment = CardImage | CardFileDraft;
export type CardSendAttachment = CardImage | ChatFileAttachment;

export function isCardFileDraft(
  attachment: CardDraftAttachment | CardSendAttachment,
): attachment is CardFileDraft {
  return attachment.type === "file" && !("dataUrl" in attachment);
}

export function attachmentFallbackText(attachments: readonly CardSendAttachment[]): string {
  return attachments.some((item) => item.type === "file") ? FILES_ONLY : IMAGES_ONLY;
}

const NONE: readonly CardDraftAttachment[] = [];
const uploadControllers = new Map<string, AbortController>();

function abortCardUpload(draftId: string) {
  const controller = uploadControllers.get(draftId);
  if (controller) {
    uploadControllers.delete(draftId);
    controller.abort();
  }
}

/** Images and files that go with a card's answer, by the card's page or, without one, its stack key. */
export const cardImagesAtom = Atom.make<ReadonlyMap<string, readonly CardDraftAttachment[]>>(
  new Map(),
).pipe(Atom.keepAlive, Atom.withLabel("web-card-images"));

export const readCardDraftAttachments = (cardKey: string): readonly CardDraftAttachment[] =>
  appAtomRegistry.get(cardImagesAtom).get(cardKey) ?? NONE;

/** Ready attachments to send in a turn (images + uploaded pending files). */
export function readCardImages(cardKey: string): readonly CardSendAttachment[] {
  const drafts = readCardDraftAttachments(cardKey);
  const out: CardSendAttachment[] = [];
  for (const draft of drafts) {
    if (draft.type === "file") {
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
      out.push(draft);
    }
  }
  return out;
}

export function isCardAttachmentsPreparing(cardKey: string): boolean {
  return readCardDraftAttachments(cardKey).some(
    (item) => item.type === "file" && item.uploading === true,
  );
}

export function hasFailedCardAttachments(cardKey: string): boolean {
  return readCardDraftAttachments(cardKey).some(
    (item) => item.type === "file" && Boolean(item.error),
  );
}

function update(
  cardKey: string,
  change: (images: readonly CardDraftAttachment[]) => readonly CardDraftAttachment[],
) {
  appAtomRegistry.update(cardImagesAtom, (current) => {
    const images = change(current.get(cardKey) ?? NONE);
    const next = new Map(current);
    if (images.length === 0) next.delete(cardKey);
    else next.set(cardKey, images);
    return next;
  });
}

function toDraftAttachment(
  attachment: CardDraftAttachment | CardSendAttachment,
): CardDraftAttachment {
  if (attachment.type !== "file") return attachment;
  if ("attachmentId" in attachment || "uploading" in attachment || "error" in attachment) {
    return attachment as CardFileDraft;
  }
  return {
    type: "file",
    id: attachment.id,
    attachmentId: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
  };
}

/** Drops the attachments that went out; one pasted while they were on the way stays. */
export function dropCardImages(
  cardKey: string,
  sent: readonly (CardDraftAttachment | CardSendAttachment)[],
) {
  const ids = new Set<string>();
  for (const item of sent) {
    ids.add(item.id);
    if (item.type === "file" && "attachmentId" in item && item.attachmentId) {
      ids.add(item.attachmentId);
    }
  }
  update(cardKey, (items) =>
    items.filter(
      (item) =>
        !ids.has(item.id) &&
        !(item.type === "file" && item.attachmentId !== undefined && ids.has(item.attachmentId)),
    ),
  );
}

/** Removes one attachment from a card draft, aborting any active upload and cleaning up pending storage. */
export function removeCardAttachment(cardKey: string, id: string) {
  const target = readCardDraftAttachments(cardKey).find((item) => item.id === id);
  abortCardUpload(id);
  if (target?.type === "file" && target.attachmentId && target.environmentId) {
    deletePendingAttachmentUpload({
      registry: appAtomRegistry,
      remove: attachmentEnvironment.remove,
      environmentId: target.environmentId,
      attachmentId: target.attachmentId,
    });
  }
  update(cardKey, (items) => items.filter((item) => item.id !== id));
}

/** Puts back attachments that went out with an answer that did not arrive. */
export function putCardImages(
  cardKey: string,
  back: readonly (CardDraftAttachment | CardSendAttachment)[],
) {
  const normalized = back.map(toDraftAttachment);
  const ids = new Set<string>();
  for (const item of normalized) {
    ids.add(item.id);
    if (item.type === "file" && item.attachmentId) ids.add(item.attachmentId);
  }
  update(cardKey, (items) => [
    ...normalized,
    ...items.filter(
      (item) =>
        !ids.has(item.id) &&
        !(item.type === "file" && item.attachmentId !== undefined && ids.has(item.attachmentId)),
    ),
  ]);
}

export const imageFilesOf = (data: DataTransfer | null): File[] =>
  [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));

export const attachmentFilesOf = (data: DataTransfer | null): File[] => extractDroppedFiles(data);

const refuse = (title: string, description?: string) =>
  toastManager.add({ type: "error", title, ...(description ? { description } : {}) });

function isRasterImageCandidate(file: File): boolean {
  const rawType = file.type.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (
    isSvgAttachment({ name: file.name, mimeType: rawType }) ||
    rawType === "image/dng" ||
    rawType === "image/x-dng" ||
    rawType === "image/x-adobe-dng" ||
    /\.dng$/i.test(file.name)
  ) {
    return false;
  }
  if (isHeicImageFile(file)) return true;
  if (isProviderSendTurnSupportedImageMimeType(rawType) || rawType === "image/jpg") return true;
  if (
    (rawType === "" || GENERIC_MIME_TYPES.has(rawType)) &&
    imageMimeType({ name: file.name, mimeType: rawType }) !== null
  ) {
    return true;
  }
  return false;
}

function startCardFileUpload(
  cardKey: string,
  draftId: string,
  file: File,
  environmentId: EnvironmentId,
) {
  const controller = new AbortController();
  uploadControllers.set(draftId, controller);

  void uploadDeskFileToEnvironment(environmentId, file, {
    signal: controller.signal,
    onProgress: (ratio) => {
      if (controller.signal.aborted) return;
      update(cardKey, (items) =>
        items.map((item) =>
          item.id === draftId && item.type === "file"
            ? { ...item, progress: Math.round(ratio * 100) }
            : item,
        ),
      );
    },
  }).then(
    (uploaded) => {
      if (uploadControllers.get(draftId) === controller) uploadControllers.delete(draftId);
      if (controller.signal.aborted) return;
      update(cardKey, (items) =>
        items.map((item) =>
          item.id === draftId && item.type === "file"
            ? {
                ...item,
                attachmentId: ChatAttachmentId.make(uploaded.id),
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
      if (controller.signal.aborted) return;
      const message =
        error instanceof Error && error.message ? error.message : "Збій завантаження файлу.";
      update(cardKey, (items) =>
        items.map((item) =>
          item.id === draftId && item.type === "file"
            ? { ...item, uploading: false, error: message }
            : item,
        ),
      );
      refuse(`Не вдалося завантажити «${file.name || "файл"}»`, message);
    },
  );
}

export function retryCardFileUpload(cardKey: string, draftId: string) {
  const draft = readCardDraftAttachments(cardKey).find(
    (item): item is CardFileDraft => item.id === draftId && item.type === "file",
  );
  if (!draft || !draft.sourceFile || !draft.environmentId || draft.uploading) return;
  update(cardKey, (items) =>
    items.map((item) =>
      item.id === draftId && item.type === "file"
        ? { ...item, uploading: true, progress: 0, error: undefined }
        : item,
    ),
  );
  startCardFileUpload(cardKey, draftId, draft.sourceFile, draft.environmentId);
}

export async function addCardImages(
  cardKey: string,
  files: readonly File[],
  options?: { readonly environmentId?: EnvironmentId | null | undefined },
) {
  const environmentId = options?.environmentId ?? null;
  for (const file of files) {
    if (readCardDraftAttachments(cardKey).length >= MAX_IMAGES) {
      refuse(`До картки можна додати не більше ${MAX_IMAGES} вкладень`);
      return;
    }

    if (isRasterImageCandidate(file)) {
      const fitted = await compressImageToByteLimit(file, MAX_IMAGE_BYTES);
      if (fitted.ok) {
        if (readCardDraftAttachments(cardKey).length >= MAX_IMAGES) {
          refuse(`До картки можна додати не більше ${MAX_IMAGES} вкладень`);
          return;
        }
        const image: CardImage = {
          type: "image",
          id: randomUUID(),
          name: fitted.file.name || "image.png",
          mimeType: fitted.file.type,
          sizeBytes: fitted.file.size,
          dataUrl: await readFileAsDataUrl(fitted.file),
        };
        update(cardKey, (images) => [...images, image]);
        continue;
      }
      if (
        fitted.reason !== "unreadable" ||
        environmentId === null ||
        file.size <= 0 ||
        file.size > MAX_FILE_BYTES
      ) {
        refuse(
          fitted.reason === "too-large" ? "Зображення завелике" : "Не вдалося прочитати зображення",
        );
        continue;
      }
    }

    if (environmentId === null) {
      refuse(`Формат ${file.type || "цього файлу"} не підходить: лише PNG, JPEG, GIF або WebP`);
      continue;
    }
    if (file.size <= 0) {
      refuse(`Файл «${file.name || "без назви"}» порожній`);
      continue;
    }
    if (file.size > MAX_FILE_BYTES) {
      refuse(`Файл «${file.name || "без назви"}» завеликий (максимум 50 МБ)`);
      continue;
    }
    const currentFileBytes = readCardDraftAttachments(cardKey).reduce(
      (sum, item) => sum + (item.type === "file" ? item.sizeBytes : 0),
      0,
    );
    if (currentFileBytes + file.size > MAX_TOTAL_FILE_BYTES) {
      refuse("Загальний розмір файлів перевищує 100 МБ");
      return;
    }

    const draftId = randomUUID();
    const draft: CardFileDraft = {
      type: "file",
      id: draftId,
      name: file.name.trim() || "file.bin",
      mimeType: deskFileMimeType(file),
      sizeBytes: file.size,
      uploading: true,
      progress: 0,
      sourceFile: file,
      environmentId,
    };
    update(cardKey, (items) => [...items, draft]);
    startCardFileUpload(cardKey, draftId, file, environmentId);
  }
}
