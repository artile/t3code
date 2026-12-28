/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Optimus screen is intentionally authored in Ukrainian */
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { caretAim } from "./optimusBlobs/caretAim";
import { DEFAULT_BLOB, OPTIMUS_BLOBS } from "./optimusBlobs/catalog";
import type { BlobMood } from "./optimusBlobs/motion";
import { BlobHost } from "./optimusBlobs/stage";

const REDUCED = "(prefers-reduced-motion: reduce)";
const BLOB_KEY = "t3:optimus-blob";
const indexOf = (id: string) => OPTIMUS_BLOBS.findIndex((blob) => blob.id === id);
function storedIndex(): number {
  try {
    const stored = indexOf(window.localStorage.getItem(BLOB_KEY) ?? DEFAULT_BLOB);
    return stored === -1 ? indexOf(DEFAULT_BLOB) : stored;
  } catch {
    return indexOf(DEFAULT_BLOB);
  }
}
/** He follows the pointer this long after it stops, then looks around on his own. */
const POINTER_REST_MS = 2_500;

/** The living head of Optimus over the message field. */
export function OptimusHead(props: {
  readonly mood: BlobMood;
  readonly text: string;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly fieldRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { mood, text, waitingCount, fieldRef } = props;
  const [index, setIndex] = useState(storedIndex);
  const [ready, setReady] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hostRef = useRef<BlobHost>(null);
  const last = useRef({ text, waitingCount: 0 });
  const blob = OPTIMUS_BLOBS[index]!;

  const tell = useEffectEvent((mood: BlobMood, text: string, waitingCount: number) => {
    const host = hostRef.current;
    if (host === null) return;
    const before = last.current;
    last.current = { text, waitingCount };
    host.motion.setMood(mood);
    host.motion.setWaiting(waitingCount > 0, waitingCount > before.waitingCount);
    if (mood === "typing") {
      if (text !== before.text) host.motion.stroke();
      const field = fieldRef.current;
      host.motion.target = field && canvasRef.current && caretAim(field, canvasRef.current);
    } else host.motion.target = null;
    host.refresh();
  });
  const tellNow = useEffectEvent(() => tell(mood, text, waitingCount));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the canvas is an external system: loads the drawing and gives it to the shared loop
  useEffect(() => {
    let gone = false;
    void blob.load().then(({ default: drawing }) => {
      if (gone || canvasRef.current === null) return;
      if (hostRef.current !== null) {
        hostRef.current.setBlob(drawing);
        return;
      }
      const host = new BlobHost([canvasRef.current], drawing);
      host.motion.reduced = window.matchMedia(REDUCED).matches;
      host.onReady = () => setReady(true);
      hostRef.current = host;
      tellNow();
    });
    return () => {
      gone = true;
    };
  }, [blob]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- what the reader does goes to the drawing outside React
  useEffect(() => tell(mood, text, waitingCount), [mood, text, waitingCount]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listeners: he looks at the pointer, and stands still with reduced motion
  useEffect(() => {
    const still = window.matchMedia(REDUCED);
    let rest: ReturnType<typeof setTimeout>;
    const onStill = () => {
      if (hostRef.current === null) return;
      hostRef.current.motion.reduced = still.matches;
      hostRef.current.refresh();
    };
    const onPointer = (event: PointerEvent) => {
      const host = hostRef.current;
      const box = canvasRef.current?.getBoundingClientRect();
      if (host === null || !box || host.motion.reduced || host.motion.mood !== "listening") return;
      host.motion.target = {
        x: (event.clientX - box.left - box.width / 2) / (box.width * 0.9),
        y: (box.top + box.height * 0.5 - event.clientY) / box.height,
      };
      host.refresh();
      clearTimeout(rest);
      rest = setTimeout(() => {
        if (host.motion.mood === "listening") host.motion.target = null;
      }, POINTER_REST_MS);
    };
    still.addEventListener("change", onStill);
    window.addEventListener("pointermove", onPointer, { passive: true });
    return () => {
      clearTimeout(rest);
      still.removeEventListener("change", onStill);
      window.removeEventListener("pointermove", onPointer);
      hostRef.current?.dispose();
      hostRef.current = null;
    };
  }, []);

  const pick = (by: -1 | 1) => {
    const next = (index + by + OPTIMUS_BLOBS.length) % OPTIMUS_BLOBS.length;
    setIndex(next);
    try {
      window.localStorage.setItem(BLOB_KEY, OPTIMUS_BLOBS[next]!.id);
    } catch {}
  };

  return (
    <div
      data-optimus="head"
      className="group/head pointer-events-none relative z-1 mx-auto w-[min(35rem,100%,70vh)]"
    >
      <canvas
        ref={canvasRef}
        aria-hidden
        // The scene goes 0.2 of its 3 units under the edge of the field, for what hangs over it.
        className={cn(
          "-mb-[6.667%] block aspect-4/3 w-full transition-opacity duration-300",
          !ready && "opacity-0",
        )}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Optimus. Карток чекає: ${waitingCount}, у роботі: ${props.workingCount}`}
        // The caret stays in the field.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          hostRef.current?.motion.poke();
          hostRef.current?.refresh();
        }}
        className="pointer-events-auto absolute inset-x-[22%] top-[15%] bottom-0 outline-none"
      />
      <div className="pointer-events-auto absolute right-0 bottom-2 flex items-center gap-0.5 text-muted-foreground text-xs opacity-0 transition-opacity focus-within:opacity-100 group-hover/head:opacity-100">
        <button
          type="button"
          aria-label="Попередня голова"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => pick(-1)}
          className="rounded-md p-1 hover:text-foreground"
        >
          <ChevronLeftIcon className="size-3.5" />
        </button>
        <span className="tabular-nums">
          {index + 1} · {blob.name}
        </span>
        <button
          type="button"
          aria-label="Наступна голова"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => pick(1)}
          className="rounded-md p-1 hover:text-foreground"
        >
          <ChevronRightIcon className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
