import { describe, expect, it } from "vite-plus/test";

import {
  clearScopePhotos,
  extractClipboardFiles,
  isScopePreparingPhotos,
  pasteClipboardImagesToScope,
  readClipboardImageFiles,
  readScopePhotos,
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
