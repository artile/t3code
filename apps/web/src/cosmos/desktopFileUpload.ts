import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { attachmentUploadError } from "@t3tools/client-runtime/state/attachment-uploads";
import {
  deletePendingAttachmentUpload,
  runAttachmentUploadCycle,
} from "@t3tools/client-runtime/state/attachments";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type DeskFileAttachment,
  type DeskFileUploader,
  deskFileMimeType,
  setDeskFileUploader,
} from "@t3tools/optimus-desk-ui";
import * as Effect from "effect/Effect";
import { useLayoutEffect } from "react";

import { environmentCatalog } from "../connection/catalog";
import { uploadBytes } from "../lib/attachmentUploadQueue";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { attachmentEnvironment } from "../state/attachments";
import { readEnvironmentScope, readPreparedConnection } from "../state/session";

export interface EnvironmentFileUploadOptions {
  readonly signal: AbortSignal;
  readonly onProgress: (ratio: number) => void;
}

/** Streams a raw file directly to a T3 environment's signed attachment upload route. */
export async function uploadDeskFileToEnvironment(
  environmentId: EnvironmentId,
  file: File,
  options: EnvironmentFileUploadOptions,
): Promise<DeskFileAttachment> {
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    throw new Error("Це підключення не дозволяє завантажувати файли.");
  }
  const name = file.name.trim() || "file.bin";
  const mimeType = deskFileMimeType(file);
  let transportFailed = false;
  let lastStep = -1;

  const result = await Effect.runPromise(
    runAttachmentUploadCycle({
      registry: appAtomRegistry,
      createUploadUrl: attachmentEnvironment.createUploadUrl,
      remove: attachmentEnvironment.remove,
      environmentId,
      upload: {
        type: "file",
        name,
        mimeType,
        sizeBytes: file.size,
      },
      resolveUploadUrl: (relativeUrl) => {
        if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return null;
        const connection = readPreparedConnection(environmentId);
        return connection ? resolveAssetUrl(connection.httpBaseUrl, relativeUrl) : null;
      },
      transport: (url) =>
        Effect.tryPromise({
          try: (signal) =>
            uploadBytes({
              url,
              file,
              mimeType,
              signal,
              onTransportFailure: () => {
                transportFailed = true;
              },
              onProgress: (ratio) => {
                const step = Math.floor(ratio * 20);
                if (step === lastStep || signal.aborted) return;
                lastStep = step;
                options.onProgress(Math.min(1, Math.max(0, ratio)));
              },
            }),
          catch: attachmentUploadError,
        }),
    }),
    { signal: options.signal },
  );

  if (result.status === "uploaded") {
    return {
      type: "file",
      id: result.attachmentId,
      name,
      mimeType,
      sizeBytes: file.size,
    };
  }

  if (result.attachmentId) {
    deletePendingAttachmentUpload({
      registry: appAtomRegistry,
      remove: attachmentEnvironment.remove,
      environmentId,
      attachmentId: result.attachmentId,
    });
  }
  if (transportFailed) {
    void runAtomCommand(appAtomRegistry, environmentCatalog.checkHttpOrigin, environmentId, {
      reportFailure: false,
      reportDefect: false,
    });
  }
  if (options.signal.aborted) {
    throw new Error("Завантаження скасовано.");
  }
  if (result.step === "resolve-url") {
    throw new Error("Немає зв'язку із сервером.");
  }
  if (result.step === "mint") {
    throw new Error("Не вдалося підготувати завантаження файлу в T3.");
  }
  const detail = result.error instanceof Error ? result.error.message.trim() : "";
  throw new Error(detail || "Не вдалося завантажити файл.");
}

export function createDesktopDeskFileUploader(
  fallbackEnvironmentId: EnvironmentId | null,
): DeskFileUploader {
  return (file, context) => {
    const environmentId =
      (context.environmentId as EnvironmentId | undefined) ?? fallbackEnvironmentId;
    if (!environmentId) {
      return Promise.reject(new Error("Немає активного середовища для завантаження файлу."));
    }
    return uploadDeskFileToEnvironment(environmentId, file, {
      signal: context.signal,
      onProgress: context.onProgress,
    });
  };
}

/**
 * Installs T3's direct attachment file uploader into `@t3tools/optimus-desk-ui`
 * while Optimus Desk is mounted and open inside T3 Web App / Tao Code Desktop.
 */
export function useDesktopDeskFileUploader(
  fallbackEnvironmentId: EnvironmentId | null,
  enabled: boolean,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers T3's direct attachment uploader in optimus-desk-ui's global store while overlay is open
  useLayoutEffect(() => {
    if (!enabled) {
      setDeskFileUploader(null);
      return;
    }
    setDeskFileUploader(createDesktopDeskFileUploader(fallbackEnvironmentId));
    return () => {
      setDeskFileUploader(null);
    };
  }, [enabled, fallbackEnvironmentId]);
}
