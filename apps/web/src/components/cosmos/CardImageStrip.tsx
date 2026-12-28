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
  const tellPage = () => {
    const page = stripRef.current?.parentElement?.querySelector<HTMLIFrameElement>(
      `[data-html-render-id="${CSS.escape(cardKey)}"] iframe`,
    );
    page?.contentWindow?.postMessage(
      { jsonrpc: "2.0", method: "oui/nav", params: { action: "images", count } },
      "*",
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the sandboxed page how many images wait
  useEffect(tellPage, [cardKey, count]);
  const onPageEvent = useEffectEvent((event: Event) => {
    const { frame, method, params } = (
      event as CustomEvent<{
        frame: HTMLIFrameElement;
        method: string;
        params?: { files?: unknown };
      }>
    ).detail;
    if (frame.closest<HTMLElement>("[data-html-render-id]")?.dataset.htmlRenderId !== cardKey)
      return;
    if (!stripRef.current?.parentElement?.contains(frame)) return;
    if (method === "oui/nav-ready" && count > 0) tellPage();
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
      {images.map((image) => (
        <div key={image.id} className="group/card-image relative">
          <img
            src={image.dataUrl}
            alt={image.name}
            className="h-20 max-w-40 rounded-md border border-border object-cover"
          />
          <button
            type="button"
            aria-label={`Прибрати ${image.name}`}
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
