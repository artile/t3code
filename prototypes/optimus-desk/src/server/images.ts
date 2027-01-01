// oxlint-disable effecttsgo/extends-native-error -- plain Node attachment validator for optimus-desk
import type {
  DeskAttachment,
  DeskFileAttachment,
  DeskImageAttachment,
  DeskImageMimeType,
} from "../shared/protocol.ts";

export const MAX_IMAGES_PER_MESSAGE = 6;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_TOTAL_FILE_BYTES = 100 * 1024 * 1024;
/** JSON body cap when a message or card reply carries base64 images (12 MiB raw ≈ 16 MiB base64). */
export const MAX_ATTACH_BODY_BYTES = 18 * 1024 * 1024;
const MAX_INFLIGHT_ATTACH_BODIES = 4;
const MAX_INFLIGHT_FILE_UPLOADS = 4;

let inflightAttachBodies = 0;
let inflightFileUploads = 0;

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

/** Caps concurrent raw binary file uploads streaming through the desk bridge. */
export function acquireFileUploadSlot(): (() => void) | null {
  if (inflightFileUploads >= MAX_INFLIGHT_FILE_UPLOADS) return null;
  inflightFileUploads += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inflightFileUploads -= 1;
  };
}

const ALLOWED_MIME_TYPES = new Set<DeskImageMimeType>([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

export const IMAGE_EXT_BY_MIME: Readonly<Record<DeskImageMimeType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/i;
const MIME_TYPE_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;
export const PENDING_ATTACHMENT_ID_RE =
  /^pending-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-[a-z0-9]{1,10})?$/i;

export class ImageValidationError extends Error {
  readonly status: number;
  readonly publicMessage: string;
  constructor(status: number, publicMessage: string) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

export function matchesMagicBytes(bytes: Buffer, mimeType: DeskImageMimeType): boolean {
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

export function detectImageMimeType(bytes: Buffer): DeskImageMimeType | null {
  for (const mimeType of ALLOWED_MIME_TYPES) {
    if (matchesMagicBytes(bytes, mimeType)) return mimeType;
  }
  return null;
}

function sanitizeImageName(raw: unknown, mimeType: DeskImageMimeType, index: number): string {
  const fallback = `photo-${index + 1}.${IMAGE_EXT_BY_MIME[mimeType]}`;
  return sanitizeFileName(raw, fallback, 120);
}

export function sanitizeFileName(raw: unknown, fallback = "file.bin", maxLength = 255): string {
  if (typeof raw !== "string") return fallback;
  const base = raw
    .toWellFormed()
    .replaceAll("\\", "/")
    .split("/")
    .at(-1)
    ?.replace(/[\p{Cc}<>:"|?*]/gu, "")
    .trim();
  if (!base || base === "." || base === "..") return fallback;
  return Array.from(base).slice(0, maxLength).join("");
}

export function normalizeUploadMimeType(raw: unknown): string {
  if (typeof raw !== "string") return "application/octet-stream";
  const bare = raw.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (bare.length > 0 && bare.length <= 100 && MIME_TYPE_RE.test(bare)) return bare;
  return "application/octet-stream";
}

function parseFileAttachment(item: Record<string, unknown>, index: number): DeskFileAttachment {
  const { id, name, mimeType, sizeBytes } = item;
  if (typeof id !== "string" || !PENDING_ATTACHMENT_ID_RE.test(id.trim())) {
    throw new ImageValidationError(400, "Некоректний ідентифікатор завантаженого файлу.");
  }
  if (
    typeof sizeBytes !== "number" ||
    !Number.isInteger(sizeBytes) ||
    sizeBytes <= 0 ||
    sizeBytes > MAX_FILE_BYTES
  ) {
    throw new ImageValidationError(
      sizeBytes && typeof sizeBytes === "number" && sizeBytes > MAX_FILE_BYTES ? 413 : 400,
      "Файл завеликий (максимум 50 МБ).",
    );
  }
  return {
    type: "file",
    id: id.trim(),
    name: sanitizeFileName(name, `file-${index + 1}.bin`),
    mimeType: normalizeUploadMimeType(mimeType),
    sizeBytes,
  };
}

/** Validates and normalizes image and uploaded-file attachments from JSON request bodies. */
export function parseAttachments(raw: unknown): readonly DeskAttachment[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new ImageValidationError(400, "Некоректний список вкладень.");
  if (raw.length === 0) return undefined;
  if (raw.length > MAX_IMAGES_PER_MESSAGE) {
    throw new ImageValidationError(
      400,
      `Можна додати не більше ${MAX_IMAGES_PER_MESSAGE} вкладень за раз.`,
    );
  }

  const out: DeskAttachment[] = [];
  let totalImageBytes = 0;
  let totalFileBytes = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new ImageValidationError(400, "Некоректне вкладення.");
    }
    const record = item as Record<string, unknown>;
    if (record.type === "file") {
      const parsed = parseFileAttachment(record, i);
      totalFileBytes += parsed.sizeBytes;
      if (totalFileBytes > MAX_TOTAL_FILE_BYTES) {
        throw new ImageValidationError(413, "Загальний розмір файлів перевищує 100 МБ.");
      }
      out.push(parsed);
      continue;
    }

    const { name, mimeType, dataUrl } = record;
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
    totalImageBytes += bytes.length;
    if (totalImageBytes > MAX_TOTAL_IMAGE_BYTES) {
      throw new ImageValidationError(413, "Загальний розмір фото перевищує 12 МБ.");
    }
    if (!matchesMagicBytes(bytes, normalizedMime)) {
      throw new ImageValidationError(415, "Файл не є коректним зображенням.");
    }
    const image: DeskImageAttachment = {
      name: sanitizeImageName(name, normalizedMime, i),
      mimeType: normalizedMime,
      sizeBytes: bytes.length,
      dataUrl: `data:${normalizedMime};base64,${b64}`,
    };
    out.push(image);
  }

  return out;
}
