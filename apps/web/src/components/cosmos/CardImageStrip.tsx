/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card attachments are intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AttachmentKindIcon, formatFileSize } from "@t3tools/optimus-desk-ui";
import { LoaderCircleIcon, PaperclipIcon, RotateCwIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";

import {
  addCardImages,
  cardImagesAtom,
  isCardFileDraft,
  removeCardAttachment,
  retryCardFileUpload,
} from "../../cosmos/cardImages";
import { cn } from "../../lib/utils";

export function CardFilePickButton(props: {
  readonly cardKey: string;
  readonly environmentId: EnvironmentId;
  readonly className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const items = useAtomValue(cardImagesAtom).get(props.cardKey) ?? [];
  const preparing = items.some((item) => isCardFileDraft(item) && item.uploading === true);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (picked.length > 0) {
            void addCardImages(props.cardKey, picked, { environmentId: props.environmentId });
          }
        }}
      />
      <button
        type="button"
        data-card-file-pick={props.cardKey}
        aria-label="Додати файл або фото"
        aria-busy={preparing || undefined}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => inputRef.current?.click()}
        className={cn(
          "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground pointer-coarse:size-9",
          props.className,
        )}
      >
        {preparing ? (
          <LoaderCircleIcon className="size-4 animate-spin" />
        ) : (
          <PaperclipIcon className="size-4" />
        )}
      </button>
    </>
  );
}

/**
 * Fork: the images and files that go with a card's answer. The page of the card stands right before
 * the strip: it takes a paste in its own field, and learns how many attachments wait to be sent.
 */
export function CardImageStrip(props: {
  readonly cardKey: string;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly className?: string;
}) {
  const { cardKey, environmentId } = props;
  const items = useAtomValue(cardImagesAtom).get(cardKey) ?? [];
  const count = items.length;
  const stripRef = useRef<HTMLDivElement>(null);
  /** The attachments the page knows of. It keeps an [IMG1] token for each in its comment. */
  const told = useRef<readonly string[]>([]);
  const send = (params: object) =>
    stripRef.current?.parentElement
      ?.querySelector<HTMLIFrameElement>(`[data-html-render-id="${CSS.escape(cardKey)}"] iframe`)
      ?.contentWindow?.postMessage({ jsonrpc: "2.0", method: "oui/nav", params }, "*");
  const tellPage = useEffectEvent((ids: readonly string[]) => {
    for (let index = told.current.length - 1; index >= 0; index -= 1)
      if (!ids.includes(told.current[index]!)) send({ action: "image-removed", number: index + 1 });
    told.current = ids;
    send({ action: "images", count: ids.length });
  });
  const ids = items.map((item) => item.id).join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the sandboxed page which attachments wait
  useEffect(() => tellPage(ids === "" ? [] : ids.split("\n")), [ids]);
  const onPageEvent = useEffectEvent((event: Event) => {
    const { frame, method, params } = (
      event as CustomEvent<{
        frame: HTMLIFrameElement;
        method: string;
        params?: { files?: unknown; number?: unknown };
      }>
    ).detail;
    if (frame.closest<HTMLElement>("[data-html-render-id]")?.dataset.htmlRenderId !== cardKey)
      return;
    if (!stripRef.current?.parentElement?.contains(frame)) return;
    if (method === "oui/nav-ready") tellPage(told.current);
    if (method === "oui/nav-image-removed") {
      const gone = items[Number(params?.number) - 1];
      if (!gone) return;
      told.current = told.current.filter((id) => id !== gone.id);
      removeCardAttachment(cardKey, gone.id);
      return;
    }
    // A page can forge this; the reader sees the attachment here before anything goes out.
    if (method !== "oui/nav-images" || document.activeElement !== frame) return;
    const files = Array.isArray(params?.files) ? params.files : [];
    void addCardImages(
      cardKey,
      files.filter((file): file is File => file instanceof File),
      { environmentId },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listener for messages of the card's page
  useEffect(() => {
    const listener = (event: Event) => onPageEvent(event);
    window.addEventListener("t3-fork:oui-nav", listener);
    return () => window.removeEventListener("t3-fork:oui-nav", listener);
  }, []);

  return (
    <div
      ref={stripRef}
      data-card-images={count}
      className={cn("flex flex-wrap gap-2", count === 0 && "hidden", props.className)}
    >
      {items.map((item, index) =>
        isCardFileDraft(item) ? (
          <div
            key={item.id}
            data-file-attachment={item.name}
            data-upload-state={item.error ? "failed" : item.uploading ? "uploading" : "ready"}
            className={cn(
              "relative flex h-16 max-w-56 shrink-0 items-center gap-2.5 rounded-xl border bg-muted/40 pr-3 pl-2.5",
              item.error ? "border-destructive/60 bg-destructive/10" : "border-border",
            )}
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-background/80 text-muted-foreground">
              {item.uploading ? (
                <LoaderCircleIcon className="size-4.5 animate-spin text-foreground" />
              ) : (
                <AttachmentKindIcon
                  mimeType={item.mimeType}
                  name={item.name}
                  className="size-4.5"
                />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-xs leading-tight">{item.name}</p>
              <p className="mt-0.5 truncate text-2xs text-muted-foreground tabular-nums">
                {item.error ? (
                  <span className="text-destructive-foreground">Помилка завантаження</span>
                ) : item.uploading ? (
                  item.progress && item.progress > 0 ? (
                    `Завантаження ${item.progress}%`
                  ) : (
                    "Завантаження…"
                  )
                ) : (
                  formatFileSize(item.sizeBytes)
                )}
              </p>
            </div>
            {item.error && item.sourceFile ? (
              <button
                type="button"
                aria-label={`Повторити завантаження ${item.name}`}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => retryCardFileUpload(cardKey, item.id)}
                className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-accent"
              >
                <RotateCwIcon className="size-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={`Прибрати файл ${item.name}`}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => removeCardAttachment(cardKey, item.id)}
              className="-top-1.5 -right-1.5 absolute flex size-6 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-xs hover:text-foreground"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        ) : (
          <div key={item.id} className="group/card-image relative">
            <img
              src={item.dataUrl}
              alt={item.name}
              className="h-20 max-w-40 rounded-md border border-border object-cover"
            />
            <span className="absolute bottom-1 left-1 rounded bg-background/80 px-1 font-mono text-2xs">
              IMG{index + 1}
            </span>
            <button
              type="button"
              aria-label={`Прибрати IMG${index + 1}`}
              onClick={() => removeCardAttachment(cardKey, item.id)}
              className="-top-1.5 -right-1.5 absolute rounded-full border border-border bg-background p-0.5 text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          </div>
        ),
      )}
    </div>
  );
}
