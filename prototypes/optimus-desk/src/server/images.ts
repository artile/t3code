// oxlint-disable effecttsgo/extends-native-error -- plain Node image validator for optimus-desk
import type { DeskImageAttachment, DeskImageMimeType } from "../shared/protocol.ts";

export const MAX_IMAGES_PER_MESSAGE = 6;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024;
/** JSON body cap when a message or card reply carries base64 images (12 MiB raw ≈ 16 MiB base64). */
export const MAX_ATTACH_BODY_BYTES = 18 * 1024 * 1024;
const MAX_INFLIGHT_ATTACH_BODIES = 4;

let inflightAttachBodies = 0;

/** Caps concurrent multi-MB JSON bodies buffered into RAM on send/answer routes. */
export function acquireAttachBodySlot(): (() => void) | null {
  if (inflightAttachBodies >= MAX_INFLIGHT_ATTACH_BODIES) return null;
  inflightAttachBodies += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inflightAttachBodies -= 1;
  };
}

const ALLOWED_MIME_TYPES = new Set<DeskImageMimeType>([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

const EXT_BY_MIME: Readonly<Record<DeskImageMimeType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/i;

export class ImageValidationError extends Error {
  readonly status: number;
  readonly publicMessage: string;
  constructor(status: number, publicMessage: string) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

function matchesMagicBytes(bytes: Buffer, mimeType: DeskImageMimeType): boolean {
  if (mimeType === "image/png") {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mimeType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === "image/gif") {
    return (
      bytes.length >= 6 &&
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) &&
      bytes[5] === 0x61
    );
  }
  if (mimeType === "image/webp") {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  return false;
}

function sanitizeName(raw: unknown, mimeType: DeskImageMimeType, index: number): string {
  const fallback = `photo-${index + 1}.${EXT_BY_MIME[mimeType]}`;
  if (typeof raw !== "string") return fallback;
  const base = raw
    .replaceAll("\\", "/")
    .split("/")
    .at(-1)
    ?.replace(/[\p{Cc}<>:"|?*]/gu, "")
    .trim();
  if (!base || base === "." || base === "..") return fallback;
  return base.slice(0, 120);
}

/** Validates and normalizes image attachments from JSON request bodies. */
export function parseAttachments(raw: unknown): readonly DeskImageAttachment[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new ImageValidationError(400, "Некоректний список фото.");
  if (raw.length === 0) return undefined;
  if (raw.length > MAX_IMAGES_PER_MESSAGE) {
    throw new ImageValidationError(
      400,
      `Можна додати не більше ${MAX_IMAGES_PER_MESSAGE} фото за раз.`,
    );
  }

  const out: DeskImageAttachment[] = [];
  let totalBytes = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new ImageValidationError(400, "Некоректне вкладення.");
    }
    const { name, mimeType, dataUrl } = item as Record<string, unknown>;
    if (typeof mimeType !== "string") {
      throw new ImageValidationError(415, "Підтримуються лише фото PNG, JPEG, GIF або WebP.");
    }
    const normalizedMime = mimeType.trim().toLowerCase() as DeskImageMimeType;
    if (!ALLOWED_MIME_TYPES.has(normalizedMime)) {
      throw new ImageValidationError(415, "Підтримуються лише фото PNG, JPEG, GIF або WebP.");
    }
    if (typeof dataUrl !== "string") {
      throw new ImageValidationError(400, "Некоректний формат фото.");
    }
    const match = DATA_URL.exec(dataUrl);
    if (match === null) {
      throw new ImageValidationError(415, "Підтримуються лише фото PNG, JPEG, GIF або WebP.");
    }
    const headerMime = match[1]!.toLowerCase() as DeskImageMimeType;
    if (headerMime !== normalizedMime) {
      throw new ImageValidationError(400, "Тип фото не збігається з даними.");
    }
    const b64 = match[2]!;
    if (b64.length % 4 !== 0) {
      throw new ImageValidationError(400, "Пошкоджені дані фото.");
    }
    const estimatedBytes = Math.floor((b64.length * 3) / 4);
    if (estimatedBytes > MAX_IMAGE_BYTES + 2) {
      throw new ImageValidationError(413, "Фото завелике (максимум 4 МБ).");
    }
    const bytes = Buffer.from(b64, "base64");
    if (bytes.length === 0) {
      throw new ImageValidationError(400, "Порожнє фото.");
    }
    if (bytes.toString("base64") !== b64) {
      throw new ImageValidationError(400, "Пошкоджені дані фото.");
    }
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw new ImageValidationError(413, "Фото завелике (максимум 4 МБ).");
    }
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_IMAGE_BYTES) {
      throw new ImageValidationError(413, "Загальний розмір фото перевищує 12 МБ.");
    }
    if (!matchesMagicBytes(bytes, normalizedMime)) {
      throw new ImageValidationError(415, "Файл не є коректним зображенням.");
    }
    out.push({
      name: sanitizeName(name, normalizedMime, i),
      mimeType: normalizedMime,
      sizeBytes: bytes.length,
      dataUrl: `data:${normalizedMime};base64,${b64}`,
    });
  }

  return out;
}
