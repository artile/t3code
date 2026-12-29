// oxlint-disable effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- browser audio recording without Effect runtime
import { createStore } from "./store.ts";
import { say } from "./toast.tsx";

export type DictationPhase = "idle" | "recording" | "transcribing";

export interface DictationState {
  readonly owner: string | null;
  readonly phase: DictationPhase;
  readonly startedAt: number | null;
  readonly elapsedMs: number;
  readonly level: number;
}

export type DeskTranscribeResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly message: string; readonly unauthorized?: boolean };

export type DeskTranscriber = (
  audio: Blob,
  contentType: string,
  signal: AbortSignal,
) => Promise<DeskTranscribeResult>;

const IDLE: DictationState = {
  owner: null,
  phase: "idle",
  startedAt: null,
  elapsedMs: 0,
  level: 0,
};

export const dictationStore = createStore<DictationState>(IDLE);

const PREFERRED_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/ogg",
] as const;

const ALLOWED_AUDIO_TYPE =
  /^audio\/(webm|mp4|ogg|wav|x-wav|mpeg|aac|m4a)(?:\s*;\s*codecs="?[a-z0-9._,-]+"?)?$/i;

/** Slightly below the server's 300 s cap so auto-stop transcribes cleanly. */
const MAX_RECORDING_MS = 295_000;
const METER_INTERVAL_MS = 80;
const UPLOAD_TIMEOUT_MS = 90_000;

let transcriber: DeskTranscriber | null = null;
let callActive = false;

export function setDeskTranscriber(fn: DeskTranscriber | null): void {
  transcriber = fn;
}

export function getDeskTranscriber(): DeskTranscriber | null {
  return transcriber;
}

export function setCallActive(active: boolean): void {
  callActive = active;
}

export function httpDeskTranscriber(
  endpoint = "/api/transcribe",
  onUnauthorized?: () => void,
): DeskTranscriber {
  return async (blob, contentType, signal) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: blob,
      signal,
    });
    if (response.status === 401) {
      onUnauthorized?.();
      return { ok: false, message: "Потрібно увійти знову.", unauthorized: true };
    }
    const data = (await response.json().catch(() => null)) as {
      readonly text?: unknown;
      readonly error?: unknown;
    } | null;
    if (!response.ok) {
      const msg =
        typeof data?.error === "string" && data.error.trim()
          ? data.error
          : response.status === 413
            ? "Запис задовгий."
            : "Не вдалося розпізнати запис. Спробуй ще раз.";
      return { ok: false, message: msg };
    }
    const spoken = typeof data?.text === "string" ? data.text.trim() : "";
    return { ok: true, text: spoken };
  };
}

export function canDeskDictate(): boolean {
  return (
    transcriber !== null &&
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

export const canDictate = canDeskDictate;

export function pickAudioMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  for (const type of PREFERRED_MIME_TYPES) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      // Ignore browser quirks and try the next MIME type.
    }
  }
  return "";
}

function normalizeAudioType(blobType: string, chosenType: string): string {
  const cleaned = blobType.trim();
  if (ALLOWED_AUDIO_TYPE.test(cleaned)) return cleaned;
  const fallback = chosenType.trim();
  if (ALLOWED_AUDIO_TYPE.test(fallback)) return fallback;
  return "audio/webm";
}

export function appendDictatedText(existing: string, dictated: string): string {
  const clean = dictated.trim();
  if (!clean) return existing;
  if (!existing) return clean;
  return /\s$/u.test(existing) ? `${existing}${clean}` : `${existing} ${clean}`;
}

interface ActiveSession {
  readonly id: number;
  readonly owner: string;
  readonly onText: (text: string) => void;
  stream: MediaStream | null;
  recorder: MediaRecorder | null;
  audioCtx: AudioContext | null;
  meterTimer: ReturnType<typeof setInterval> | null;
  limitTimer: ReturnType<typeof setTimeout> | null;
  uploadAbort: AbortController | null;
  cancelled: boolean;
}

let seq = 0;
let active: ActiveSession | null = null;

function releaseCapture(session: ActiveSession) {
  if (session.meterTimer !== null) {
    clearInterval(session.meterTimer);
    session.meterTimer = null;
  }
  if (session.limitTimer !== null) {
    clearTimeout(session.limitTimer);
    session.limitTimer = null;
  }
  if (session.audioCtx !== null) {
    const ctx = session.audioCtx;
    session.audioCtx = null;
    void ctx.close().catch(() => {});
  }
  if (session.stream !== null) {
    for (const track of session.stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore already-stopped track errors.
      }
    }
    session.stream = null;
  }
}

function resetIfCurrent(session: ActiveSession) {
  if (active === session) {
    active = null;
    dictationStore.set(IDLE);
  }
}

function describeMicError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return "Дозволь мікрофон для цієї сторінки й спробуй ще раз.";
    }
    if (error.name === "NotFoundError") return "Мікрофона не знайдено.";
    if (error.name === "NotReadableError") return "Мікрофон зайнятий іншою програмою.";
  }
  return "Не вдалося увімкнути мікрофон. Спробуй ще раз.";
}

async function uploadAndDeliver(
  session: ActiveSession,
  blob: Blob,
  contentType: string,
): Promise<void> {
  if (session.cancelled || active !== session) return;
  if (blob.size === 0) {
    resetIfCurrent(session);
    say("Запис порожній. Спробуй ще раз.");
    return;
  }

  const activeTranscriber = transcriber;
  if (activeTranscriber === null) {
    resetIfCurrent(session);
    say("Розпізнавання голосу не налаштовано.", { tone: "error" });
    return;
  }

  dictationStore.set({
    owner: session.owner,
    phase: "transcribing",
    startedAt: null,
    elapsedMs: 0,
    level: 0,
  });

  const controller = new AbortController();
  session.uploadAbort = controller;
  const timeout = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const result = await activeTranscriber(blob, contentType, controller.signal);
    if (session.cancelled || active !== session) return;
    resetIfCurrent(session);
    if (!result.ok) {
      if (!result.unauthorized) say(result.message, { tone: "error" });
      return;
    }
    const spoken = result.text.trim();
    if (!spoken) {
      say("Нічого не розпізнано.");
      return;
    }
    session.onText(spoken);
  } catch (error) {
    if (session.cancelled || active !== session) return;
    resetIfCurrent(session);
    if (error instanceof DOMException && error.name === "AbortError") {
      say("Розпізнавання тривало задовго. Спробуй ще раз.", { tone: "error" });
      return;
    }
    say("Немає зв'язку для розпізнавання голосу.", { tone: "error" });
    console.warn("dictation upload failed:", String(error));
  } finally {
    clearTimeout(timeout);
    if (session.uploadAbort === controller) session.uploadAbort = null;
  }
}

export async function startDictation(owner: string, onText: (text: string) => void): Promise<void> {
  if (!canDeskDictate()) {
    say("Запис голосу недоступний.", { tone: "error" });
    return;
  }
  if (callActive) {
    say("Заверши дзвінок, щоб диктувати.");
    return;
  }
  if (active !== null) {
    if (active.owner === owner && dictationStore.get().phase === "recording") {
      stopDictation();
      return;
    }
    if (dictationStore.get().phase === "transcribing") {
      say("Зачекай, попередній запис ще розпізнається.");
      return;
    }
    cancelDictation();
  }

  const session: ActiveSession = {
    id: ++seq,
    owner,
    onText,
    stream: null,
    recorder: null,
    audioCtx: null,
    meterTimer: null,
    limitTimer: null,
    uploadAbort: null,
    cancelled: false,
  };
  active = session;

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (error) {
    resetIfCurrent(session);
    if (!session.cancelled) say(describeMicError(error), { tone: "error" });
    return;
  }

  if (session.cancelled || active !== session) {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }
  session.stream = stream;

  const chosenMime = pickAudioMimeType();
  let recorder: MediaRecorder;
  try {
    recorder = chosenMime
      ? new MediaRecorder(stream, { mimeType: chosenMime })
      : new MediaRecorder(stream);
  } catch (error) {
    releaseCapture(session);
    resetIfCurrent(session);
    say("Не вдалося запустити запис голосу.", { tone: "error" });
    console.warn("MediaRecorder failed:", String(error));
    return;
  }
  session.recorder = recorder;

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };
  recorder.onerror = () => {
    if (session.cancelled || active !== session) return;
    releaseCapture(session);
    resetIfCurrent(session);
    say("Запис перервався. Спробуй ще раз.", { tone: "error" });
  };
  recorder.onstop = () => {
    releaseCapture(session);
    if (session.cancelled || active !== session) {
      resetIfCurrent(session);
      return;
    }
    const contentType = normalizeAudioType(recorder.mimeType || "", chosenMime);
    const blob = new Blob(chunks, { type: contentType });
    void uploadAndDeliver(session, blob, contentType);
  };

  let analyser: AnalyserNode | null = null;
  let samples: Uint8Array<ArrayBuffer> | null = null;
  try {
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      session.audioCtx = ctx;
      const source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      samples = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    }
  } catch {
    if (session.audioCtx !== null) {
      const leaked = session.audioCtx;
      session.audioCtx = null;
      void leaked.close().catch(() => {});
    }
    analyser = null;
    samples = null;
  }

  const startedAt = Date.now();
  dictationStore.set({
    owner,
    phase: "recording",
    startedAt,
    elapsedMs: 0,
    level: 0,
  });

  try {
    recorder.start(250);
  } catch {
    try {
      recorder.start();
    } catch (error) {
      releaseCapture(session);
      resetIfCurrent(session);
      say("Не вдалося запустити запис голосу.", { tone: "error" });
      console.warn("MediaRecorder.start failed:", String(error));
      return;
    }
  }

  session.meterTimer = setInterval(() => {
    if (session.cancelled || active !== session || dictationStore.get().phase !== "recording") {
      return;
    }
    let level = 0;
    if (analyser && samples) {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) {
        const centered = (samples[i]! - 128) / 128;
        sum += centered * centered;
      }
      level = Math.min(1, Math.sqrt(sum / samples.length) * 4.5);
    }
    dictationStore.set({
      owner,
      phase: "recording",
      startedAt,
      elapsedMs: Date.now() - startedAt,
      level,
    });
  }, METER_INTERVAL_MS);

  session.limitTimer = setTimeout(() => {
    if (active === session && dictationStore.get().phase === "recording") {
      stopDictation();
    }
  }, MAX_RECORDING_MS);
}

export function stopDictation(): void {
  const session = active;
  if (session === null || session.cancelled) return;
  const recorder = session.recorder;
  if (recorder && recorder.state !== "inactive") {
    try {
      recorder.stop();
      return;
    } catch {
      // Fall through to cleanup.
    }
  }
  releaseCapture(session);
  resetIfCurrent(session);
}

export function cancelDictation(owner?: string): void {
  const session = active;
  if (session === null) return;
  if (owner !== undefined && session.owner !== owner) return;
  session.cancelled = true;
  session.uploadAbort?.abort();
  session.uploadAbort = null;
  const recorder = session.recorder;
  if (recorder && recorder.state !== "inactive") {
    try {
      recorder.stop();
    } catch {
      // Ignore stop error during cancel.
    }
  }
  releaseCapture(session);
  resetIfCurrent(session);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => cancelDictation());
}
