// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/extends-native-error -- a plain Node program, with no Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 300;
const MIN_PCM_BYTES = 320; // 10 ms at 16 kHz mono s16le
const PCM_BYTES_PER_SECOND = 16_000 * 2;
const MAX_INFLIGHT = 2;
const FFMPEG_TIMEOUT_MS = 30_000;
const STT_TIMEOUT_MS = 60_000;
const DEFAULT_STT_URL = "http://127.0.0.1:8795/v1/audio/transcriptions";
const MODEL_NAME = "fluid-speech-pro";
const SOURCE_NAME = "t3-optimus-desk";

const AUDIO_CONTENT_TYPE =
  /^audio\/(webm|mp4|ogg|wav|x-wav|mpeg|aac|m4a)(?:\s*;\s*codecs="?[a-z0-9._,-]+"?)?$/i;

const FORMAT_BY_SUBTYPE: Readonly<
  Record<string, { readonly ext: string; readonly demuxer: string }>
> = {
  webm: { ext: "webm", demuxer: "matroska" },
  mp4: { ext: "m4a", demuxer: "mov" },
  m4a: { ext: "m4a", demuxer: "mov" },
  ogg: { ext: "ogg", demuxer: "ogg" },
  wav: { ext: "wav", demuxer: "wav" },
  "x-wav": { ext: "wav", demuxer: "wav" },
  mpeg: { ext: "mp3", demuxer: "mp3" },
  aac: { ext: "aac", demuxer: "aac" },
};

export interface AudioFormat {
  readonly subtype: string;
  readonly ext: string;
  readonly demuxer: string;
}

export interface TranscribeResult {
  readonly text: string;
  readonly language: string | null;
  readonly duration: number;
}

export class SttError extends Error {
  readonly status: number;
  readonly publicMessage: string;
  constructor(status: number, publicMessage: string, detail?: string) {
    super(detail ?? publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

export function parseAudioContentType(header: string | undefined): AudioFormat | null {
  if (typeof header !== "string") return null;
  const match = AUDIO_CONTENT_TYPE.exec(header.trim());
  if (!match) return null;
  const subtype = match[1]!.toLowerCase();
  const entry = FORMAT_BY_SUBTYPE[subtype];
  return entry ? { subtype, ext: entry.ext, demuxer: entry.demuxer } : null;
}

function resolveSttUrl(): URL {
  const raw = process.env.OPTIMUS_DESK_STT_URL?.trim() || DEFAULT_STT_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SttError(
      500,
      "Некоректне налаштування сервісу розпізнавання.",
      `bad STT URL: ${raw}`,
    );
  }
  const host = url.hostname.toLowerCase();
  const loopback =
    host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (url.protocol !== "http:" || !loopback) {
    throw new SttError(
      500,
      "Сервіс розпізнавання має бути локальним.",
      `non-loopback STT URL refused: ${url.origin}`,
    );
  }
  return url;
}

function resolveFfmpeg(): string {
  const explicit = process.env.OPTIMUS_DESK_FFMPEG?.trim();
  if (explicit) return explicit;
  return NodeFS.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg";
}

/** Parses RIFF/WAVE 16 kHz mono s16le header and returns exact PCM payload length in bytes. */
export function wavPcmLength(wav: Buffer): number | null {
  if (wav.length < 44) return null;
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE")
    return null;
  let fmtOk = false;
  let pos = 12;
  while (pos + 8 <= wav.length) {
    const tag = wav.toString("ascii", pos, pos + 4);
    const size = wav.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (body > wav.length) return null;
    if (tag === "fmt ") {
      if (size < 16 || body + 16 > wav.length) return null;
      const format = wav.readUInt16LE(body);
      const channels = wav.readUInt16LE(body + 2);
      const rate = wav.readUInt32LE(body + 4);
      const bits = wav.readUInt16LE(body + 14);
      fmtOk = format === 1 && channels === 1 && rate === 16_000 && bits === 16;
      if (!fmtOk) return null;
    } else if (tag === "data") {
      if (!fmtOk) return null;
      const available = Math.min(size, wav.length - body);
      return available - (available % 2);
    }
    const step = 8 + size + (size & 1);
    if (step <= 0 || step > wav.length - pos) break;
    pos += step;
  }
  return null;
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (typeof error === "object" && error !== null) {
    const { name, code } = error as { name?: unknown; code?: unknown };
    return name === "AbortError" || code === "ABORT_ERR";
  }
  return false;
}

function isTimeoutError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "TimeoutError") return true;
  if (typeof error === "object" && error !== null) {
    const { name, killed } = error as { name?: unknown; killed?: unknown };
    return name === "TimeoutError" || killed === true;
  }
  return false;
}

async function decodeToWav(
  bytes: Buffer,
  format: AudioFormat,
  signal: AbortSignal,
): Promise<{ wav: Buffer; durationSec: number }> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "optimus-stt-"));
  const inPath = NodePath.join(dir, `input.${format.ext}`);
  const outPath = NodePath.join(dir, "output.wav");
  try {
    await NodeFSP.writeFile(inPath, bytes, { mode: 0o600 });
    const ffmpegSignal = AbortSignal.any([signal, AbortSignal.timeout(FFMPEG_TIMEOUT_MS)]);
    const { PATH, HOME, TMPDIR } = process.env;
    try {
      await execFile(
        resolveFfmpeg(),
        [
          "-nostdin",
          "-loglevel",
          "error",
          "-y",
          "-protocol_whitelist",
          "file",
          "-f",
          format.demuxer,
          "-i",
          inPath,
          "-t",
          String(MAX_AUDIO_SECONDS + 1),
          "-vn",
          "-sn",
          "-dn",
          "-map",
          "0:a:0",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "pcm_s16le",
          "-f",
          "wav",
          outPath,
        ],
        {
          signal: ffmpegSignal,
          killSignal: "SIGKILL",
          maxBuffer: 1024 * 1024,
          env: {
            PATH: PATH ?? "/opt/homebrew/bin:/usr/bin:/bin",
            HOME: HOME ?? NodeOS.homedir(),
            TMPDIR: TMPDIR ?? NodeOS.tmpdir(),
          },
        },
      );
    } catch (error) {
      if (signal.aborted) throw new SttError(499, "Запис скасовано.", "aborted during ffmpeg");
      if (isTimeoutError(error) || isAbortError(error)) {
        throw new SttError(504, "Обробка аудіо тривала задовго. Спробуй коротший запис.");
      }
      const stderr =
        typeof error === "object" && error !== null && "stderr" in error
          ? String((error as { stderr?: unknown }).stderr ?? "").trim()
          : "";
      throw new SttError(
        400,
        "Не вдалося прочитати аудіо. Спробуй записати ще раз.",
        stderr ? `ffmpeg failed: ${stderr.slice(0, 200)}` : "ffmpeg failed",
      );
    }
    const wav = await NodeFSP.readFile(outPath);
    const pcmBytes = wavPcmLength(wav);
    if (pcmBytes === null || pcmBytes < MIN_PCM_BYTES) {
      throw new SttError(400, "Запис порожній. Спробуй записати ще раз.");
    }
    const durationSec = pcmBytes / PCM_BYTES_PER_SECOND;
    if (durationSec > MAX_AUDIO_SECONDS) {
      throw new SttError(413, "Запис задовгий (максимум 5 хвилин).");
    }
    return { wav, durationSec };
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}

let inflight = 0;

/** Reserves a transcription slot before buffering the request body; null when busy. */
export function acquireTranscribeSlot(): (() => void) | null {
  if (inflight >= MAX_INFLIGHT) return null;
  inflight += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inflight -= 1;
  };
}

export const STT_BUSY_MESSAGE = "Попередній запис ще розпізнається. Зачекай кілька секунд.";

/**
 * Decodes browser MediaRecorder audio to 16 kHz mono s16le WAV via ffmpeg and sends it to the
 * MacBook's local fv-stt service (same Fluid Speech Pro model & fine-tuned vocab as T3 mobile).
 */
export async function transcribeAudio(
  bytes: Buffer,
  contentType: string | undefined,
  signal: AbortSignal,
  options?: { readonly slotReserved?: boolean },
): Promise<TranscribeResult> {
  if (bytes.length === 0) throw new SttError(400, "Запис порожній. Спробуй записати ще раз.");
  if (bytes.length > MAX_AUDIO_BYTES) throw new SttError(413, "Аудіофайл завеликий.");
  const format = parseAudioContentType(contentType);
  if (format === null) throw new SttError(415, "Непідтримуваний формат аудіо.");
  const release = options?.slotReserved ? () => {} : acquireTranscribeSlot();
  if (release === null) throw new SttError(429, STT_BUSY_MESSAGE);

  try {
    const sttUrl = resolveSttUrl();
    const { wav, durationSec } = await decodeToWav(bytes, format, signal);
    if (signal.aborted) throw new SttError(499, "Запис скасовано.");

    const form = new FormData();
    const view =
      wav.buffer instanceof ArrayBuffer
        ? new Uint8Array(wav.buffer, wav.byteOffset, wav.byteLength)
        : Uint8Array.from(wav);
    form.set("file", new Blob([view], { type: "audio/wav" }), "dictation.wav");
    form.set("model", MODEL_NAME);
    form.set("source", SOURCE_NAME);

    let response: Response;
    try {
      response = await fetch(sttUrl, {
        method: "POST",
        body: form,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(STT_TIMEOUT_MS)]),
      });
    } catch (error) {
      if (signal.aborted) throw new SttError(499, "Запис скасовано.");
      if (isTimeoutError(error) || isAbortError(error)) {
        throw new SttError(504, "Розпізнавання на MacBook не встигло відповісти. Спробуй ще раз.");
      }
      throw new SttError(
        502,
        "Сервіс розпізнавання на MacBook зараз недоступний.",
        error instanceof Error ? error.message : String(error),
      );
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      throw new SttError(
        response.status >= 500 ? 502 : 400,
        "Сервіс розпізнавання на MacBook повернув помилку. Спробуй ще раз.",
        `fv-stt HTTP ${response.status}: ${errBody.slice(0, 200)}`,
      );
    }

    const payload = (await response.json().catch(() => null)) as {
      readonly text?: unknown;
      readonly language?: unknown;
      readonly duration?: unknown;
    } | null;
    if (payload === null || typeof payload.text !== "string") {
      throw new SttError(502, "Некоректна відповідь сервісу розпізнавання.");
    }
    return {
      text: payload.text.trim(),
      language: typeof payload.language === "string" ? payload.language : null,
      duration:
        typeof payload.duration === "number" && Number.isFinite(payload.duration)
          ? payload.duration
          : Math.round(durationSec * 100) / 100,
    };
  } finally {
    release();
  }
}
