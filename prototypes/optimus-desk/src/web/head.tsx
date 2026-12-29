import { useRef, useState } from "react";
import { BlobHost } from "~/components/cosmos/optimusBlobs/stage";
import swarm from "~/components/cosmos/optimusBlobs/swarm";

import { cn } from "./cn.ts";

/** The living head, the same beads as on T3's card screen. It exists only while its view is open. */
export default function Head(props: {
  readonly className?: string;
  /** Gives the owner the drawing; the way back is called with null. */
  readonly onHost?: (host: BlobHost | null) => void;
}) {
  const [ready, setReady] = useState(false);
  const hostRef = useRef<BlobHost>(null);
  const { onHost } = props;
  const [mount] = useState(() => (canvas: HTMLCanvasElement | null) => {
    if (canvas === null) return;
    const host = new BlobHost(canvas, swarm);
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const onStill = () => {
      host.motion.reduced = still.matches;
      host.refresh();
    };
    onStill();
    still.addEventListener("change", onStill);
    host.onReady = () => setReady(true);
    hostRef.current = host;
    onHost?.(host);
    return () => {
      onHost?.(null);
      still.removeEventListener("change", onStill);
      host.dispose();
      hostRef.current = null;
    };
  });
  return (
    <canvas
      ref={mount}
      aria-hidden
      onClick={() => {
        hostRef.current?.motion.poke();
        hostRef.current?.refresh();
      }}
      className={cn(
        "mx-auto block w-full transition-opacity duration-300",
        !ready && "opacity-0",
        props.className,
      )}
      style={{ aspectRatio: "3 / 2.45" }}
    />
  );
}
