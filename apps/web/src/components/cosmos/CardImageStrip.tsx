/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card images are intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import { XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { addCardImages, cardImagesAtom, dropCardImages } from "../../cosmos/cardImages";
import { cn } from "../../lib/utils";

/**
 * Fork: the images that go with a card's answer. The page of the card stands right before the
 * strip: it takes a paste in its own field, and learns how many images there are to send.
 */
export function CardImageStrip(props: { readonly cardKey: string; readonly className?: string }) {
  const { cardKey } = props;
  const images = useAtomValue(cardImagesAtom).get(cardKey) ?? [];
  const count = images.length;
  const stripRef = useRef<HTMLDivElement>(null);
  /** The images the page knows of. It keeps an [IMG1] token for each in its comment. */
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
  const ids = images.map((image) => image.id).join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the sandboxed page which images wait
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
      const gone = images[Number(params?.number) - 1];
      if (!gone) return;
      told.current = told.current.filter((id) => id !== gone.id);
      dropCardImages(cardKey, [gone]);
      return;
    }
    // A page can forge this; the reader sees the image here before anything goes out.
    if (method !== "oui/nav-images" || document.activeElement !== frame) return;
    const files = Array.isArray(params?.files) ? params.files : [];
    void addCardImages(
      cardKey,
      files.filter((file) => file instanceof File),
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
      {images.map((image, index) => (
        <div key={image.id} className="group/card-image relative">
          <img
            src={image.dataUrl}
            alt={image.name}
            className="h-20 max-w-40 rounded-md border border-border object-cover"
          />
          <span className="absolute bottom-1 left-1 rounded bg-background/80 px-1 font-mono text-2xs">
            IMG{index + 1}
          </span>
          <button
            type="button"
            aria-label={`Прибрати IMG${index + 1}`}
            onClick={() => dropCardImages(cardKey, [image])}
            className="-top-1.5 -right-1.5 absolute rounded-full border border-border bg-background p-0.5 text-muted-foreground hover:text-foreground"
          >
            <XIcon className="size-3" />
          </button>
        </div>
      ))}
    </div>
  );
}
