// Fork: the web thread-open tracer listens to these subscription steps; other clients leave it unset.
export type ThreadOpenProbePhase =
  | "snapshot-http-request"
  | "snapshot-http-received"
  | "snapshot-request"
  | "snapshot-received"
  | "synchronized";

export type ThreadOpenProbeListener = (
  threadId: string,
  phase: ThreadOpenProbePhase,
  detail?: Readonly<Record<string, string | number | boolean>>,
) => void;

let listener: ThreadOpenProbeListener | null = null;

export function setThreadOpenProbe(next: ThreadOpenProbeListener | null): void {
  listener = next;
}

export function probeThreadOpen(
  threadId: string,
  phase: ThreadOpenProbePhase,
  detail?: Readonly<Record<string, string | number | boolean>>,
): void {
  if (listener === null) return;
  try {
    listener(threadId, phase, detail);
  } catch {
    /* A probe must never break the subscription. */
  }
}
