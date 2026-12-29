// oxlint-disable effecttsgo/node-builtin-import -- plain Node dev proto helper, no Effect runtime
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export type ViewMode = "mobile" | "tablet" | "full";
export type DataMode = "live" | "fake";

export interface CommentTarget {
  readonly selector: string;
  readonly label: string;
  readonly text: string;
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface CommentImage {
  readonly tag: string;
  readonly mime: string;
  readonly base64: string;
}

export interface ImageFile {
  readonly tag: string;
  readonly path: string;
}

export interface CommentInput {
  readonly text: string;
  readonly url: string;
  readonly mode: ViewMode;
  readonly dataMode: DataMode;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly theme: "light" | "dark";
  readonly target?: CommentTarget;
  readonly images?: readonly CommentImage[];
}

export interface Comment extends Omit<CommentInput, "images"> {
  readonly id: string;
  readonly at: string;
  readonly imageFiles?: readonly ImageFile[];
}

const IMAGE_TAG = /^\[img\d{1,2}\]$/;
const IMAGE_DATA = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
const IMAGES_MAX = 8;
const IMAGE_BASE64_MAX = 14_000_000;
const TEXT_MAX = 12_000;
const MODE_LABEL: Record<ViewMode, string> = {
  mobile: "мобілка",
  tablet: "планшет",
  full: "повний",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;

export function parseCommentInput(body: unknown): CommentInput | string {
  if (!isRecord(body)) return "comment: body is not an object";
  if (typeof body.text !== "string" || body.text.trim() === "") return "comment: text is empty";
  if (body.text.length > TEXT_MAX) return `comment: text exceeds ${TEXT_MAX} chars`;
  if (typeof body.url !== "string" || !body.url.startsWith("/"))
    return "comment: url must be a path";
  const mode: ViewMode =
    body.mode === "mobile" || body.mode === "tablet" || body.mode === "full" ? body.mode : "full";
  const dataMode: DataMode = body.dataMode === "fake" ? "fake" : "live";
  if (!isRecord(body.viewport)) return "comment: viewport needs width and height";
  const viewport = { width: num(body.viewport.width), height: num(body.viewport.height) };
  if (viewport.width <= 0 || viewport.height <= 0)
    return "comment: viewport needs width and height";
  const theme: "light" | "dark" = body.theme === "dark" ? "dark" : "light";
  const text = body.text.trim();

  let images: CommentImage[] | undefined;
  if (body.images !== undefined && body.images !== null) {
    if (!Array.isArray(body.images) || body.images.length > IMAGES_MAX)
      return `comment: images must be a list of at most ${IMAGES_MAX}`;
    images = [];
    for (const item of body.images) {
      if (!isRecord(item) || typeof item.tag !== "string" || !IMAGE_TAG.test(item.tag))
        return "comment: image needs a tag like [img1]";
      const match = typeof item.data === "string" ? IMAGE_DATA.exec(item.data) : null;
      const mime = match?.[1];
      const base64 = match?.[2];
      if (!mime || !base64 || base64.length > IMAGE_BASE64_MAX)
        return "comment: image must be a png, jpeg, webp or gif data URL under 10 MB";
      if (text.includes(item.tag)) images.push({ tag: item.tag, mime, base64 });
    }
  }

  let target: CommentTarget | undefined;
  if (body.target !== undefined && body.target !== null) {
    if (
      !isRecord(body.target) ||
      typeof body.target.selector !== "string" ||
      typeof body.target.label !== "string"
    ) {
      return "comment: target needs selector and label";
    }
    const rect = isRecord(body.target.rect) ? body.target.rect : {};
    target = {
      selector: body.target.selector.slice(0, 500),
      label: body.target.label.slice(0, 200),
      text: typeof body.target.text === "string" ? body.target.text.slice(0, 200) : "",
      rect: {
        x: num(rect.x),
        y: num(rect.y),
        width: num(rect.width),
        height: num(rect.height),
      },
    };
  }

  return {
    text,
    url: body.url.slice(0, 1000),
    mode,
    dataMode,
    viewport,
    theme,
    ...(target ? { target } : {}),
    ...(images ? { images } : {}),
  };
}

let commentSeq = 0;
export function newCommentId(now: number): string {
  commentSeq = (commentSeq + 1) % 1296;
  return `c${now.toString(36)}${commentSeq.toString(36).padStart(2, "0")}`;
}

export async function saveCommentImages(
  scratchDir: string,
  commentId: string,
  images: readonly CommentImage[],
): Promise<readonly ImageFile[]> {
  if (images.length === 0) return [];
  const dir = NodePath.join(scratchDir, "images");
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  const saved: ImageFile[] = [];
  for (const image of images) {
    const ext = image.mime.slice("image/".length).replace("jpeg", "jpg");
    const safeTag = image.tag.replace(/[^a-z0-9]/g, "");
    const file = NodePath.join(dir, `${commentId}-${safeTag}.${ext}`);
    await NodeFSP.writeFile(file, Buffer.from(image.base64, "base64"), { mode: 0o600 });
    saved.push({ tag: image.tag, path: file });
  }
  return saved;
}

export function threadMessage(comment: Comment, logFile: string): string {
  const targetLines = comment.target
    ? [
        `Елемент: ${comment.target.label}${comment.target.text ? ` — «${comment.target.text}»` : ""}`,
        `Селектор: \`${comment.target.selector}\` · x ${comment.target.rect.x}, y ${comment.target.rect.y}, ${comment.target.rect.width}×${comment.target.rect.height}`,
      ]
    : ["Елемент: вся сторінка"];

  return [
    comment.text,
    ...(comment.imageFiles ?? []).map((file) => `${file.tag}: ${file.path}`),
    "",
    `[optimus-desk proto] коментар ${comment.id} · ${comment.url} · ${MODE_LABEL[comment.mode]} ${comment.viewport.width}×${comment.viewport.height} · ${comment.theme} · data=${comment.dataMode}`,
    ...targetLines,
    "",
    `Лог: ${logFile}`,
  ].join("\n");
}

const toml = (value: string) => JSON.stringify(value);

export function renderCommentToml(
  comment: Comment,
  delivery: {
    readonly delivered: boolean;
    readonly thread: string | null;
    readonly error?: string;
  },
): string {
  const lines = [
    "",
    "[[comment]]",
    `id = ${toml(comment.id)}`,
    `at = ${toml(comment.at)}`,
    `url = ${toml(comment.url)}`,
    `mode = ${toml(comment.mode)}`,
    `data_mode = ${toml(comment.dataMode)}`,
    `viewport = { width = ${comment.viewport.width}, height = ${comment.viewport.height} }`,
    `theme = ${toml(comment.theme)}`,
    `text = ${toml(comment.text)}`,
    `delivered = ${delivery.delivered}`,
    ...(delivery.thread ? [`thread = ${toml(delivery.thread)}`] : []),
    ...(delivery.error ? [`error = ${toml(delivery.error)}`] : []),
    ...(comment.imageFiles && comment.imageFiles.length > 0
      ? [
          `images = [${comment.imageFiles
            .map((file) => `{ tag = ${toml(file.tag)}, path = ${toml(file.path)} }`)
            .join(", ")}]`,
        ]
      : []),
    ...(comment.target
      ? [
          `target = { selector = ${toml(comment.target.selector)}, label = ${toml(comment.target.label)}, text = ${toml(comment.target.text)}, rect = { x = ${comment.target.rect.x}, y = ${comment.target.rect.y}, width = ${comment.target.rect.width}, height = ${comment.target.rect.height} } }`,
        ]
      : []),
    "",
  ];
  return lines.join("\n");
}

const LOG_HEADER = "# Optimus Desk proto comments. One [[comment]] per note, newest last.\n";

export async function appendCommentLog(
  logFile: string,
  comment: Comment,
  delivery: {
    readonly delivered: boolean;
    readonly thread: string | null;
    readonly error?: string;
  },
): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(logFile), { recursive: true, mode: 0o700 });
  let exists = false;
  try {
    await NodeFSP.access(logFile);
    exists = true;
  } catch {
    exists = false;
  }
  const chunk = `${exists ? "" : LOG_HEADER}${renderCommentToml(comment, delivery)}`;
  await NodeFSP.appendFile(logFile, chunk, { mode: 0o600 });
}

export function noteThread(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const value = (env.PROTO_THREAD ?? env.T3CODE_THREAD_ID ?? "").trim();
  return value === "" ? undefined : value;
}
