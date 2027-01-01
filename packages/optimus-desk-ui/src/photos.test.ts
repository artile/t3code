import { describe, expect, it, vi } from "vite-plus/test";

import {
  addPhotosToScope,
  attachLatestScreenshotToScope,
  clearScopePhotos,
  extractClipboardFiles,
  httpDeskLatestScreenshotLoader,
  isScopePreparingPhotos,
  MAX_PHOTOS,
  pasteClipboardImagesToScope,
  readClipboardImageFiles,
  readScopePhotos,
  removeScopePhotoAt,
  setDeskFileUploader,
} from "./photos.tsx";

describe("clipboard attachment helpers", () => {
  it("extracts unnamed Gboard image blobs from clipboardData.items and assigns clean names", () => {
    const unnamedPng = new File([new Uint8Array([1, 2, 3])], "", { type: "image/png" });
    const clipboardData = {
      files: [] as unknown as FileList,
      items: [
        { kind: "string", type: "text/plain", getAsFile: () => null },
        { kind: "file", type: "image/png", getAsFile: () => unnamedPng },
      ] as unknown as DataTransferItemList,
    };

    const files = extractClipboardFiles(clipboardData, false);
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe("clipboard-1.png");
    expect(files[0]!.type).toBe("image/png");
  });

  it("filters non-image files when file uploader is unavailable and keeps them when enabled", () => {
    const pdf = new File([new Uint8Array([4, 5])], "spec.pdf", { type: "application/pdf" });
    const png = new File([new Uint8Array([6, 7])], "screen.png", { type: "image/png" });
    const clipboardData = {
      files: [pdf, png] as unknown as FileList,
      items: [] as unknown as DataTransferItemList,
    };

    expect(extractClipboardFiles(clipboardData, false).map((f) => f.name)).toEqual(["screen.png"]);
    expect(extractClipboardFiles(clipboardData, true).map((f) => f.name)).toEqual([
      "spec.pdf",
      "screen.png",
    ]);
  });

  it("reads preferred image MIME type via navigator.clipboard.read()", async () => {
    const blob = new Blob([new Uint8Array([9, 8, 7])], { type: "image/png" });
    const requested: string[] = [];
    const result = await readClipboardImageFiles({
      read: async () => [
        {
          types: ["text/html", "image/jpeg", "image/png"],
          getType: async (type: string) => {
            requested.push(type);
            return blob;
          },
        } as unknown as ClipboardItem,
      ],
    });

    expect(requested).toEqual(["image/png"]);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.files).toHaveLength(1);
      expect(result.files[0]!.name).toBe("clipboard-1.png");
      expect(result.files[0]!.type).toBe("image/png");
    }
  });

  it("reports empty when clipboard contains only text and denied on NotAllowedError", async () => {
    const textOnly = await readClipboardImageFiles({
      read: async () => [
        {
          types: ["text/plain"],
          getType: async () => new Blob(["hello"], { type: "text/plain" }),
        } as unknown as ClipboardItem,
      ],
    });
    expect(textOnly).toEqual({ status: "empty" });

    const denied = await readClipboardImageFiles({
      read: async () => {
        const err = new Error("Permission denied");
        err.name = "NotAllowedError";
        throw err;
      },
    });
    expect(denied).toEqual({ status: "denied" });
  });

  it("marks scope preparing during async clipboard.read() and drops late results after clearScopePhotos", async () => {
    const scope = "test:clipboard-race";
    clearScopePhotos(scope);

    let resolveRead!: (items: ClipboardItems) => void;
    const pendingRead = new Promise<ClipboardItems>((resolve) => {
      resolveRead = resolve;
    });

    const pastePromise = pasteClipboardImagesToScope(scope, {
      clipboard: { read: () => pendingRead },
    });

    // Scope must be marked preparing immediately before clipboard.read() resolves.
    expect(isScopePreparingPhotos(scope)).toBe(true);

    // Clearing the scope (e.g. draft sent or reset) invalidates the in-flight paste.
    clearScopePhotos(scope);
    const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    resolveRead([
      {
        types: ["image/png"],
        getType: async () => pngBlob,
      } as unknown as ClipboardItem,
    ]);

    const result = await pastePromise;
    expect(result).toEqual({ status: "cancelled" });
    expect(isScopePreparingPhotos(scope)).toBe(false);
    expect(readScopePhotos(scope)).toEqual([]);
  });
});

const VALID_1X1_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const VALID_1X1_PNG = Uint8Array.from(atob(VALID_1X1_PNG_B64), (ch) => ch.charCodeAt(0));

function stubBrowserImageDecoder() {
  const blobsByUrl = new Map<string, Blob>();
  let urlSeq = 0;
  const origFileReader = globalThis.FileReader;
  const origImage = globalThis.Image;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  class FakeFileReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(blob: Blob) {
      void blob.arrayBuffer().then((buf) => {
        let binary = "";
        for (const byte of new Uint8Array(buf)) binary += String.fromCharCode(byte);
        this.result = `data:${blob.type || "image/png"};base64,${btoa(binary)}`;
        this.onload?.();
      });
    }
  }

  class FakeImage {
    naturalWidth = 0;
    naturalHeight = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(url: string) {
      const blob = blobsByUrl.get(url);
      if (!blob) {
        queueMicrotask(() => this.onerror?.());
        return;
      }
      void blob.arrayBuffer().then((buf) => {
        const bytes = new Uint8Array(buf);
        // Require a real PNG signature + IHDR chunk + valid dimensions + IEND chunk.
        const isPngSig =
          bytes.length >= 33 &&
          bytes[0] === 0x89 &&
          bytes[1] === 0x50 &&
          bytes[2] === 0x4e &&
          bytes[3] === 0x47 &&
          bytes[12] === 0x49 &&
          bytes[13] === 0x48 &&
          bytes[14] === 0x44 &&
          bytes[15] === 0x52;
        const hasIend =
          bytes.length >= 12 &&
          bytes[bytes.length - 8] === 0x49 &&
          bytes[bytes.length - 7] === 0x45 &&
          bytes[bytes.length - 6] === 0x4e &&
          bytes[bytes.length - 5] === 0x44;
        if (!isPngSig || !hasIend) {
          this.onerror?.();
          return;
        }
        const view = new DataView(buf);
        this.naturalWidth = view.getUint32(16, false);
        this.naturalHeight = view.getUint32(20, false);
        this.onload?.();
      });
    }
  }

  vi.stubGlobal("FileReader", FakeFileReader);
  vi.stubGlobal("Image", FakeImage);
  URL.createObjectURL = (blob: Blob | MediaSource) => {
    urlSeq += 1;
    const url = `blob:test-${urlSeq}`;
    if (blob instanceof Blob) blobsByUrl.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    blobsByUrl.delete(url);
  };

  return () => {
    vi.stubGlobal("FileReader", origFileReader);
    vi.stubGlobal("Image", origImage);
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    blobsByUrl.clear();
  };
}

describe("latest screenshot 1-tap helpers", () => {
  it("prevents duplicate attachment of the same screenshot id until removed or cleared", async () => {
    const scope = "test:latest-screenshot-dup";
    clearScopePhotos(scope);
    const restore = stubBrowserImageDecoder();
    try {
      const loader = async () => ({
        status: "ok" as const,
        id: "shot-1",
        file: new File([VALID_1X1_PNG], "Screenshot_1.png", { type: "image/png" }),
      });

      expect(await attachLatestScreenshotToScope(scope, { loader })).toEqual({ status: "ok" });
      expect(readScopePhotos(scope)).toHaveLength(1);
      expect(readScopePhotos(scope)[0]).not.toHaveProperty("sourceKey");

      // Second tap for the same screenshot id does not duplicate it.
      expect(await attachLatestScreenshotToScope(scope, { loader })).toEqual({
        status: "duplicate",
      });
      expect(readScopePhotos(scope)).toHaveLength(1);

      // Removing the thumbnail allows attaching the same screenshot again.
      removeScopePhotoAt(scope, 0);
      expect(await attachLatestScreenshotToScope(scope, { loader })).toEqual({ status: "ok" });
      expect(readScopePhotos(scope)).toHaveLength(1);
    } finally {
      restore();
      clearScopePhotos(scope);
    }
  });

  it("marks scope preparing during fetch and cancels if draft is cleared in-flight", async () => {
    const scope = "test:latest-screenshot-race";
    clearScopePhotos(scope);

    let resolveFetch!: (value: { status: "ok"; id: string; file: File }) => void;
    const pending = new Promise<{ status: "ok"; id: string; file: File }>((resolve) => {
      resolveFetch = resolve;
    });
    const attachPromise = attachLatestScreenshotToScope(scope, { loader: () => pending });

    expect(isScopePreparingPhotos(scope)).toBe(true);
    clearScopePhotos(scope);
    resolveFetch({
      status: "ok",
      id: "shot-late",
      file: new File([VALID_1X1_PNG], "late.png", { type: "image/png" }),
    });

    expect(await attachPromise).toEqual({ status: "cancelled" });
    expect(isScopePreparingPhotos(scope)).toBe(false);
    expect(readScopePhotos(scope)).toEqual([]);
  });

  it("parses 200 image headers, 204 empty, and 401/403/invalid responses in httpDeskLatestScreenshotLoader", async () => {
    const origFetch = globalThis.fetch;
    const onUnauthorized = vi.fn();
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status: 204 })),
      );
      const loader = httpDeskLatestScreenshotLoader("/api/screenshots/latest", onUnauthorized);
      expect(await loader()).toEqual({ status: "empty" });

      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(VALID_1X1_PNG, {
              status: 200,
              headers: {
                "content-type": "image/png",
                "x-screenshot-id": "abc-123",
                "x-screenshot-name": encodeURIComponent("Скрін 1.png"),
                "x-screenshot-uploaded-at": "2027-01-01T16:00:00.000Z",
              },
            }),
        ),
      );
      const ok = await loader();
      expect(ok.status).toBe("ok");
      if (ok.status === "ok") {
        expect(ok.id).toBe("abc-123");
        expect(ok.file.name).toBe("Скрін 1.png");
        expect(ok.file.type).toBe("image/png");
      }

      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status: 401 })),
      );
      expect(await loader()).toEqual({ status: "unauthorized" });
      expect(onUnauthorized).toHaveBeenCalledTimes(1);

      const onForbidden = vi.fn();
      const loaderWith403 = httpDeskLatestScreenshotLoader(
        "/api/screenshots/latest",
        onUnauthorized,
        onForbidden,
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status: 403 })),
      );
      expect(await loaderWith403()).toEqual({ status: "forbidden" });
      expect(onForbidden).toHaveBeenCalledTimes(1);

      // HTTP 200 with HTML or missing X-Screenshot-Id must be rejected, never attached as a file.
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response("<html>login</html>", {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            }),
        ),
      );
      expect((await loaderWith403()).status).toBe("error");

      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(VALID_1X1_PNG, {
              status: 200,
              headers: { "content-type": "image/png" },
            }),
        ),
      );
      expect((await loaderWith403()).status).toBe("error");

      // Timeout/abort error maps cleanly to error status.
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }),
      );
      expect((await loaderWith403()).status).toBe("error");
    } finally {
      vi.stubGlobal("fetch", origFetch);
    }
  });

  it("deduplicates concurrent taps, rejects undecodable small/large images without file upload, and reports full drafts as rejected", async () => {
    const scope = "test:latest-screenshot-concurrent";
    clearScopePhotos(scope);
    const restore = stubBrowserImageDecoder();
    const uploaderSpy = vi.fn();
    setDeskFileUploader(uploaderSpy);
    try {
      // Corrupt 8-byte PNG signature (< 1.5 MB fast path) must fail decode without mutating draft or calling uploader.
      const corruptSmall = await attachLatestScreenshotToScope(scope, {
        loader: async () => ({
          status: "ok",
          id: "corrupt-small",
          file: new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "bad-small.png", {
            type: "image/png",
          }),
        }),
      });
      expect(corruptSmall.status).toBe("error");
      expect(readScopePhotos(scope)).toEqual([]);
      expect(uploaderSpy).not.toHaveBeenCalled();

      // Corrupt 1.6 MB PNG (> 1.5 MB, <= 4 MB fallback path) must also fail decode without mutating draft or calling uploader.
      const bigBadBytes = new Uint8Array(1_600_000);
      bigBadBytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
      const corruptLarge = await attachLatestScreenshotToScope(scope, {
        loader: async () => ({
          status: "ok",
          id: "corrupt-large",
          file: new File([bigBadBytes], "bad-large.png", { type: "image/png" }),
        }),
      });
      expect(corruptLarge.status).toBe("error");
      expect(readScopePhotos(scope)).toEqual([]);
      expect(uploaderSpy).not.toHaveBeenCalled();

      // Concurrent taps for the same valid PNG id yield 1 ok and 1 duplicate.
      const sameLoader = async () => ({
        status: "ok" as const,
        id: "concurrent-shot",
        file: new File([VALID_1X1_PNG], "shot.png", { type: "image/png" }),
      });

      const [first, second] = await Promise.all([
        attachLatestScreenshotToScope(scope, { loader: sameLoader }),
        attachLatestScreenshotToScope(scope, { loader: sameLoader }),
      ]);
      expect([first.status, second.status].sort()).toEqual(["duplicate", "ok"]);
      expect(readScopePhotos(scope)).toHaveLength(1);
      expect(uploaderSpy).not.toHaveBeenCalled();

      // Non-image payload returned by a broken loader never triggers file upload.
      const htmlAttach = await attachLatestScreenshotToScope(scope, {
        loader: async () => ({
          status: "ok",
          id: "bad-html",
          file: new File(["<html>nope</html>"], "page.html", { type: "text/html" }),
        }),
      });
      expect(htmlAttach.status).toBe("error");
      expect(uploaderSpy).not.toHaveBeenCalled();

      // Filling the draft to MAX_PHOTOS causes attachLatestScreenshotToScope to return rejected (not ok).
      clearScopePhotos(scope);
      const filler = Array.from(
        { length: MAX_PHOTOS },
        (_, i) => new File([VALID_1X1_PNG], `f-${i}.png`, { type: "image/png" }),
      );
      await addPhotosToScope(scope, filler);
      expect(readScopePhotos(scope)).toHaveLength(MAX_PHOTOS);

      const fullRes = await attachLatestScreenshotToScope(scope, {
        loader: async () => ({
          status: "ok",
          id: "over-limit",
          file: new File([VALID_1X1_PNG], "over.png", { type: "image/png" }),
        }),
      });
      expect(fullRes.status).toBe("rejected");
      expect(readScopePhotos(scope)).toHaveLength(MAX_PHOTOS);
    } finally {
      setDeskFileUploader(null);
      restore();
      clearScopePhotos(scope);
    }
  });
});
