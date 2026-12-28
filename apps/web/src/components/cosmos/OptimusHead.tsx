/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Optimus screen is intentionally authored in Ukrainian */
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { caretAim } from "./optimusBlobs/caretAim";
import { SCENE } from "./optimusBlobs/glsl";
import type { BlobMood } from "./optimusBlobs/motion";
import { BlobHost } from "./optimusBlobs/stage";
import swarm from "./optimusBlobs/swarm";
import { OptimusVoiceButton } from "./OptimusVoiceButton";
import { playOptimus } from "./optimusSound";

const REDUCED = "(prefers-reduced-motion: reduce)";
/** He follows the pointer this long after it stops, then looks around on his own. */
const POINTER_REST_MS = 2_500;

/** The living head of Optimus, on his own in the middle of the screen. */
export function OptimusHead(props: {
  readonly mood: BlobMood;
  readonly text: string;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly fieldRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { mood, text, waitingCount, fieldRef } = props;
  const [ready, setReady] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hostRef = useRef<BlobHost>(null);
  const last = useRef({ text, waitingCount: 0 });

  const tell = useEffectEvent((mood: BlobMood, text: string, waitingCount: number) => {
    const host = hostRef.current;
    if (host === null) return;
    const before = last.current;
    last.current = { text, waitingCount };
    if (mood !== host.motion.mood && (mood === "sending" || mood === "sent"))
      playOptimus(mood === "sending" ? "send" : "sent");
    host.motion.setMood(mood);
    host.motion.setWaiting(waitingCount > 0, waitingCount > before.waitingCount);
    if (mood === "typing") {
      if (text !== before.text) {
        host.motion.stroke();
        playOptimus("key");
      }
      const field = fieldRef.current;
      host.motion.target = field && canvasRef.current && caretAim(field, canvasRef.current);
    } else host.motion.target = null;
    host.refresh();
  });
  const tellNow = useEffectEvent(() => tell(mood, text, waitingCount));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the canvas is an external system
  useEffect(() => {
    const host = new BlobHost(canvasRef.current!, swarm);
    host.motion.reduced = window.matchMedia(REDUCED).matches;
    host.onReady = () => {
      setReady(true);
      host.motion.appear();
      host.refresh();
      if (!host.motion.reduced) playOptimus("arrive");
    };
    hostRef.current = host;
    tellNow();
    return () => {
      host.dispose();
      hostRef.current = null;
    };
  }, []);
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
        x: (event.clientX - box.left - box.width / 2) / 400,
        y: (box.top + box.height / 2 - event.clientY) / 300,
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
    };
  }, []);

  return (
    <div className="group/head relative w-[min(27rem,80%,52vh)]">
      <canvas
        ref={canvasRef}
        aria-hidden
        style={{ aspectRatio: `${SCENE.width} / ${SCENE.height}` }}
        className={cn("block w-full", !ready && "opacity-0")}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Optimus. Карток чекає: ${waitingCount}, у роботі: ${props.workingCount}`}
        // The caret stays in the field.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          playOptimus("poke");
          hostRef.current?.motion.poke();
          hostRef.current?.refresh();
        }}
        className="absolute inset-x-[18%] top-[14%] bottom-[10%] outline-none"
      />
      <OptimusVoiceButton className="absolute top-1/2 left-full" />
    </div>
  );
}
