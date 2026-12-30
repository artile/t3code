export interface FrameRunMetrics {
  readonly engineId: string;
  readonly durationMs: number;
  readonly frameCount: number;
  readonly avgFps: number;
  readonly avgFrameMs: number;
  readonly maxFrameMs: number;
  readonly p95FrameMs: number;
  readonly jankFrames: number;
  readonly longTaskCount: number;
  readonly maxLongTaskMs: number;
  readonly maxScale: number;
  readonly coldLoad: boolean;
  readonly speed: number;
}

export interface FrameRecorder {
  start(meta: {
    readonly engineId: string;
    readonly maxScale: number;
    readonly coldLoad: boolean;
    readonly speed: number;
  }): void;
  stop(): FrameRunMetrics;
  cancel(): void;
}

const JANK_THRESHOLD_MS = 20;

export function createFrameRecorder(): FrameRecorder {
  let rafId: number | null = null;
  let startedAt = 0;
  let lastFrameAt = 0;
  let deltas: number[] = [];
  let longTasks: number[] = [];
  let observer: PerformanceObserver | null = null;
  let activeMeta = { engineId: "", maxScale: 0, coldLoad: false, speed: 1 };

  const disconnectObserver = () => {
    if (observer) {
      try {
        observer.disconnect();
      } catch {
        // Ignore observer teardown errors.
      }
      observer = null;
    }
  };

  const tick = (now: number) => {
    if (lastFrameAt > 0) {
      const dt = now - lastFrameAt;
      if (dt > 0 && dt < 2000) deltas.push(dt);
    }
    lastFrameAt = now;
    rafId = requestAnimationFrame(tick);
  };

  const start = (meta: {
    readonly engineId: string;
    readonly maxScale: number;
    readonly coldLoad: boolean;
    readonly speed: number;
  }) => {
    cancel();
    activeMeta = meta;
    deltas = [];
    longTasks = [];
    startedAt = performance.now();
    lastFrameAt = startedAt;

    if (typeof PerformanceObserver === "function") {
      try {
        observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTasks.push(entry.duration);
          }
        });
        observer.observe({ entryTypes: ["longtask"] });
      } catch {
        observer = null;
      }
    }

    rafId = requestAnimationFrame(tick);
  };

  const stop = (): FrameRunMetrics => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    disconnectObserver();
    const durationMs = Math.max(1, performance.now() - startedAt);
    const sorted = [...deltas].sort((a, b) => a - b);
    const sum = deltas.reduce((acc, v) => acc + v, 0);
    const avgFrameMs = deltas.length > 0 ? sum / deltas.length : 16.67;
    const avgFps = avgFrameMs > 0 ? Math.min(240, 1000 / avgFrameMs) : 60;
    const maxFrameMs = sorted.at(-1) ?? 0;
    const p95Index =
      sorted.length > 0 ? Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95)) : 0;
    const p95FrameMs = sorted[p95Index] ?? 0;
    const jankFrames = deltas.filter((dt) => dt > JANK_THRESHOLD_MS).length;
    const maxLongTaskMs = longTasks.reduce((acc, v) => Math.max(acc, v), 0);

    return {
      engineId: activeMeta.engineId,
      durationMs: Math.round(durationMs),
      frameCount: deltas.length,
      avgFps: Math.round(avgFps),
      avgFrameMs: Number(avgFrameMs.toFixed(1)),
      maxFrameMs: Number(maxFrameMs.toFixed(1)),
      p95FrameMs: Number(p95FrameMs.toFixed(1)),
      jankFrames,
      longTaskCount: longTasks.length,
      maxLongTaskMs: Number(maxLongTaskMs.toFixed(1)),
      maxScale: activeMeta.maxScale,
      coldLoad: activeMeta.coldLoad,
      speed: activeMeta.speed,
    };
  };

  const cancel = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    disconnectObserver();
  };

  return { start, stop, cancel };
}
