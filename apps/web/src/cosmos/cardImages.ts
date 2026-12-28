import {
  isProviderSendTurnSupportedImageMimeType,
  type UploadChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import * as Atom from "effect/reactivity/Atom";

import { toastManager } from "../components/ui/toast";
import { compressImageToByteLimit, readFileAsDataUrl } from "../lib/imageCompression";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";

/** A card waits only seconds for its answer to go out, so its images stay small. */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGES = 8;
/** The message of an answer that is only images. */
export const IMAGES_ONLY = "Дивись зображення.";

export type CardImage = UploadChatImageAttachment & { readonly id: string };

const NONE: readonly CardImage[] = [];

/** Images that go with a card's answer, by the card's page or, without one, its stack key. */
export const cardImagesAtom = Atom.make<ReadonlyMap<string, readonly CardImage[]>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-card-images"),
);

export const readCardImages = (cardKey: string) =>
  appAtomRegistry.get(cardImagesAtom).get(cardKey) ?? NONE;

function update(cardKey: string, change: (images: readonly CardImage[]) => readonly CardImage[]) {
  appAtomRegistry.update(cardImagesAtom, (current) => {
    const images = change(current.get(cardKey) ?? NONE);
    const next = new Map(current);
    if (images.length === 0) next.delete(cardKey);
    else next.set(cardKey, images);
    return next;
  });
}

/** Drops the images that went out; one pasted while they were on the way stays. */
export function dropCardImages(cardKey: string, sent: readonly CardImage[]) {
  const ids = new Set(sent.map((image) => image.id));
  update(cardKey, (images) => images.filter((image) => !ids.has(image.id)));
}

/** Puts back images that went out with an answer that did not arrive. */
export function putCardImages(cardKey: string, back: readonly CardImage[]) {
  const ids = new Set(back.map((image) => image.id));
  update(cardKey, (images) => [...back, ...images.filter((image) => !ids.has(image.id))]);
}

export const imageFilesOf = (data: DataTransfer | null): File[] =>
  [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));

const refuse = (title: string) => toastManager.add({ type: "error", title });

export async function addCardImages(cardKey: string, files: readonly File[]) {
  for (const file of files) {
    if (!isProviderSendTurnSupportedImageMimeType(file.type)) {
      refuse(`Формат ${file.type || "цього файлу"} не підходить: лише PNG, JPEG, GIF або WebP`);
      continue;
    }
    const fitted = await compressImageToByteLimit(file, MAX_IMAGE_BYTES);
    if (!fitted.ok) {
      refuse(
        fitted.reason === "too-large" ? "Зображення завелике" : "Не вдалося прочитати зображення",
      );
      continue;
    }
    if (readCardImages(cardKey).length >= MAX_IMAGES) {
      refuse(`До картки можна додати не більше ${MAX_IMAGES} зображень`);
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
  }
}
