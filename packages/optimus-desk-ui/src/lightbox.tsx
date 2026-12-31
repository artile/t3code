import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "./hugeicons.tsx";
import { useEffect, useRef } from "react";

import { createStore, useStore } from "./store.ts";

interface Shown {
  readonly images: ReadonlyArray<{ readonly src: string; readonly name: string }>;
  readonly index: number;
}

const shownStore = createStore<Shown | null>(null);

export const showImages = (images: Shown["images"], index: number) =>
  shownStore.set({ images, index });

const BUTTON =
  "flex size-11 cursor-pointer items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80";

export function Lightbox() {
  const shown = useStore(shownStore);
  const ref = useRef<HTMLDialogElement>(null);
  const open = shown !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the native top-layer <dialog> when an image is shown
  useEffect(() => {
    if (open) ref.current?.showModal();
  }, [open]);
  if (shown === null) return null;
  const { images, index } = shown;
  const image = images[index];
  if (!image) return null;
  const step = (by: number) =>
    shownStore.set({ images, index: (index + by + images.length) % images.length });
  return (
    <dialog
      ref={ref}
      aria-label={image.name}
      onClose={() => shownStore.set(null)}
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest("button")) ref.current?.close();
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") step(1);
        else if (event.key === "ArrowLeft") step(-1);
      }}
      className="m-0 flex h-dvh max-h-none w-screen max-w-none items-center justify-center bg-black/90 p-4 outline-none"
    >
      <img src={image.src} alt={image.name} className="max-h-full max-w-full object-contain" />
      <button
        type="button"
        aria-label="Закрити"
        onClick={() => ref.current?.close()}
        className={`${BUTTON} absolute top-[calc(env(safe-area-inset-top)+0.75rem)] right-3`}
      >
        <XIcon className="size-5" />
      </button>
      {images.length > 1 ? (
        <div className="absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+1rem)] flex items-center justify-center gap-4 text-sm text-white">
          <button type="button" aria-label="Назад" onClick={() => step(-1)} className={BUTTON}>
            <ChevronLeftIcon className="size-5" />
          </button>
          <span className="tabular-nums">
            {index + 1} з {images.length}
          </span>
          <button type="button" aria-label="Далі" onClick={() => step(1)} className={BUTTON}>
            <ChevronRightIcon className="size-5" />
          </button>
        </div>
      ) : null}
    </dialog>
  );
}
