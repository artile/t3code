/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork desktop dictation errors are intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { transcribeCloudPcm, transcribeEnvironmentPcm } from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  CloudSpeechModelId,
  CloudSpeechProvider,
  SpeechTranscriptionOptions,
} from "@t3tools/contracts/speech";
import { type DeskTranscriber, setDeskTranscriber } from "@t3tools/optimus-desk-ui";
import { encodeSpeechPcm16, resolveSpeechVocabulary } from "@t3tools/shared/speech";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useLayoutEffect } from "react";

import { getClientSettings } from "../hooks/useSettings";
import { readAppleSpeechLocales, resolveAppleSpeechLocale } from "../speech/appleSpeech";
import { PcmResampler } from "../speech/pcmResampler";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { useVoiceTranscriptionDestination } from "../speech/useEnvironmentSpeechInput";
import { bindAudioGrant } from "../speech/voiceConsent";
import { environmentPresentations } from "../state/presentation";
import { useEnvironmentScope, usePreparedConnection } from "../state/session";

const TARGET_SAMPLE_RATE = 16_000;
const NULL_PRESENTATION_ATOM = Atom.make(null);

/** Decodes a browser MediaRecorder audio Blob into 16 kHz mono Float32 PCM. */
export async function decodeAudioBlobToPcm16k(blob: Blob): Promise<Float32Array> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error("AudioContext недоступний у цьому браузері.");
  }

  const decodeCtx = new AudioCtx();
  let decoded: AudioBuffer;
  try {
    decoded = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    await decodeCtx.close().catch(() => {});
  }

  const length = decoded.length;
  const mono = new Float32Array(length);
  const channels = decoded.numberOfChannels;
  if (channels <= 1) {
    mono.set(decoded.getChannelData(0));
  } else {
    for (let ch = 0; ch < channels; ch += 1) {
      const channelData = decoded.getChannelData(ch);
      for (let i = 0; i < length; i += 1) {
        mono[i]! += channelData[i]! / channels;
      }
    }
  }

  if (decoded.sampleRate === TARGET_SAMPLE_RATE) {
    return mono;
  }

  if (typeof OfflineAudioContext !== "undefined") {
    const targetLength = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE));
    const offline = new OfflineAudioContext(1, targetLength, TARGET_SAMPLE_RATE);
    const buffer = offline.createBuffer(1, length, decoded.sampleRate);
    buffer.copyToChannel(mono, 0);
    const source = offline.createBufferSource();
    source.buffer = buffer;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    return new Float32Array(rendered.getChannelData(0));
  }

  const resampler = new PcmResampler(decoded.sampleRate);
  const main = resampler.push(mono);
  const tail = resampler.flush();
  const combined = new Float32Array(main.length + tail.length);
  combined.set(main, 0);
  combined.set(tail, main.length);
  return combined;
}

function readDesktopTranscriptionOptions(): SpeechTranscriptionOptions {
  const settings = getClientSettings();
  const { speechCustomWords, speechHints } = resolveSpeechVocabulary({
    personal: settings.speechCustomWords,
    project: [],
    hints: [],
  });
  return {
    speechLanguage: settings.speechLanguage,
    speechTranslateToEnglish: settings.speechTranslateToEnglish,
    speechCustomWords,
    ...(speechHints.length > 0 ? { speechHints } : {}),
    speechRemoveFillerWords: settings.speechRemoveFillerWords,
    speechSilenceFiltering: settings.speechSilenceFiltering,
  };
}

export function createDesktopDeskTranscriber(input: {
  readonly prepared: PreparedConnection | null;
  readonly cloudProvider?: CloudSpeechProvider | undefined;
  readonly cloudModel?: CloudSpeechModelId | undefined;
  readonly onDevice?: boolean | undefined;
  readonly hasAudioConsent: () => boolean;
}): DeskTranscriber {
  return async (blob, _contentType, signal) => {
    try {
      const samples = await decodeAudioBlobToPcm16k(blob);
      if (signal.aborted) {
        return { ok: false, message: "Розпізнавання скасовано." };
      }

      const options = readDesktopTranscriptionOptions();

      if (input.onDevice) {
        const appleSpeech = window.desktopBridge?.appleSpeech;
        if (!appleSpeech) {
          return { ok: false, message: "Apple Speech недоступний на цьому Mac." };
        }
        const system = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
        const locale =
          resolveAppleSpeechLocale(readAppleSpeechLocales(), options.speechLanguage, system) ??
          navigator.language;
        const preparedLocale = await appleSpeech.prepare(locale);
        if (!preparedLocale.ok) {
          return { ok: false, message: "Не вдалося підготувати Apple Speech." };
        }
        const pcm = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
        const result = await appleSpeech.transcribe({ locale: preparedLocale.value, pcm });
        if (!result.ok) {
          return { ok: false, message: "Apple Speech не зміг розпізнати запис." };
        }
        return { ok: true, text: result.value.trim() };
      }

      const { prepared } = input;
      if (prepared === null) {
        return {
          ok: false,
          message: "Розпізнавання голосу не налаштовано (перевір Settings → Voice).",
        };
      }

      const pcm = prepared.descriptor?.capabilities.voicePcm16
        ? { s16le: encodeSpeechPcm16(samples) }
        : new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);

      const result = await runEnvironmentSpeech(
        input.cloudProvider
          ? transcribeCloudPcm(
              prepared,
              input.cloudProvider,
              pcm,
              options,
              input.hasAudioConsent,
              input.cloudModel,
            )
          : transcribeEnvironmentPcm(prepared, pcm, options, input.hasAudioConsent),
        { signal },
      );
      return { ok: true, text: result.text.trim() };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw error;
      }
      const detail = error instanceof Error ? error.message : "";
      const message =
        detail.trim().length > 0
          ? detail.trim()
          : "Не вдалося розпізнати запис. Перевір налаштування голосу.";
      return { ok: false, message };
    }
  };
}

/**
 * Installs T3's desktop speech transcriber (fv-stt / cloud / Apple Speech) into
 * `@t3tools/optimus-desk-ui` while Optimus Desk is mounted and open.
 */
export function useDesktopDeskDictation(
  fallbackEnvironmentId: EnvironmentId | null,
  enabled: boolean,
): boolean {
  const destination = useVoiceTranscriptionDestination();
  const fallbackTargetId =
    destination.prepared === null && !destination.onDevice
      ? (destination.localDefaultEnvironmentId ?? fallbackEnvironmentId)
      : null;

  const fallbackSupportsVoice = useAtomValue(
    fallbackTargetId === null
      ? NULL_PRESENTATION_ATOM
      : environmentPresentations.presentationAtom(fallbackTargetId),
    (presentation) =>
      presentation?.serverConfig?.environment.capabilities.voiceTranscription === true,
  );
  const fallbackCanOperate = useEnvironmentScope(fallbackTargetId, AuthOrchestrationOperateScope);
  const fallbackConnection = Option.getOrNull(usePreparedConnection(fallbackTargetId));
  const fallbackPrepared = fallbackSupportsVoice && fallbackCanOperate ? fallbackConnection : null;

  const prepared = destination.prepared ?? fallbackPrepared;
  const onDevice = destination.onDevice === true;
  const cloudProvider = destination.prepared !== null ? destination.cloudProvider : undefined;
  const cloudModel = destination.prepared !== null ? destination.cloudModel : undefined;
  const grantId = destination.prepared !== null ? destination.grantId : null;
  const canTranscribe = enabled && (prepared !== null || onDevice);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the desktop speech transcriber in optimus-desk-ui's global dictation module
  useLayoutEffect(() => {
    if (!canTranscribe) {
      setDeskTranscriber(null);
      return;
    }
    const hasAudioConsent = grantId ? bindAudioGrant(grantId) : () => true;
    setDeskTranscriber(
      createDesktopDeskTranscriber({
        prepared,
        cloudProvider,
        cloudModel,
        onDevice,
        hasAudioConsent,
      }),
    );
    return () => {
      setDeskTranscriber(null);
    };
  }, [canTranscribe, prepared, cloudProvider, cloudModel, onDevice, grantId]);

  return canTranscribe;
}
