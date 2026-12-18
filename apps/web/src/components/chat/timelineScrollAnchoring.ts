import type { RunFolds } from "@t3tools/client-runtime/work-log/run-folds";
import type { MessageId, RunId, RunAttemptId } from "@t3tools/contracts/baseSchemas";

export interface TimelineRunObservation {
  readonly threadKey: string | null;
  readonly hydrated: boolean;
  readonly runId: RunId | null;
}

export function observeTimelineRun(
  previous: TimelineRunObservation | null,
  input: TimelineRunObservation & {
    readonly queued: boolean;
    readonly messageId: MessageId | null;
  },
): { observation: TimelineRunObservation; anchorMessageId: MessageId | null } {
  const observation = {
    threadKey: input.threadKey,
    hydrated: input.hydrated,
    runId: input.queued ? null : input.runId,
  };
  if (previous?.threadKey !== input.threadKey || !previous.hydrated) {
    return { observation, anchorMessageId: null };
  }
  if (
    !input.hydrated ||
    input.runId === null ||
    input.queued ||
    previous.runId === input.runId ||
    input.messageId === null
  ) {
    return { observation: previous, anchorMessageId: null };
  }
  return { observation, anchorMessageId: input.messageId };
}

// Match the titlebar fade inset so draft promotion preserves the first row's position.
export const CHAT_TIMELINE_ANCHOR_OFFSET = 24;

export type TimelineScrollMode = "following-end" | "anchoring-new-turn" | "free-scrolling";

interface TimelineListMeasurementState {
  readonly data: readonly unknown[];
  readonly scroll: number;
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}

function getRowBottom(state: TimelineListMeasurementState, index: number): number | null {
  const top = state.positionAtIndex(index);
  const height = state.sizeAtIndex(index);
  if (
    typeof top !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(top) ||
    !Number.isFinite(height)
  ) {
    return null;
  }

  return top + Math.max(1, height);
}

/**
 * The list's own content length includes the composer inset spacer, so this
 * measures from the last row instead. Unknown row positions or an unmeasured
 * viewport counts as fitting.
 */
export function timelineContentOverflowsViewport(
  state: TimelineListMeasurementState | undefined,
  input: { readonly composerInset: number; readonly anchorOffset: number },
): boolean {
  if (!state || !state.data || state.data.length === 0) {
    return false;
  }
  const scrollLength = state.scrollLength;
  if (typeof scrollLength !== "number" || !Number.isFinite(scrollLength) || scrollLength <= 0) {
    return false;
  }
  const lastIndex = state.data.length - 1;
  // Overflow can use an unmeasured tail's lower bound.
  const lastTop = state.positionAtIndex(lastIndex);
  const lastBottom =
    getRowBottom(state, lastIndex) ??
    (typeof lastTop === "number" && Number.isFinite(lastTop) ? lastTop + 1 : null);
  if (lastBottom === null) {
    return false;
  }
  const visibleScrollLength = Math.max(0, scrollLength - input.composerInset - input.anchorOffset);
  return lastBottom > visibleScrollLength;
}

export interface RememberedTimelinePosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
  readonly scrollOffset: number;
  readonly atEnd: boolean;
  readonly disclosures?: {
    readonly runs: RunFolds;
    readonly workGroups: ReadonlySet<string>;
    readonly attempts: ReadonlySet<RunAttemptId>;
    readonly workGroupState: {
      scrollPositions: Map<string, { readonly entryId: string; readonly offset: number }>;
      expandedEntries: Set<string>;
    };
  };
}

const rememberedTimelinePositions = new Map<string, RememberedTimelinePosition>();

// Fork: positions outlive a reload, an app restart and an update. Disclosures stay in memory.
const POSITIONS_STORAGE_KEY = "t3:timeline-positions";
const POSITIONS_LIMIT = 100;
type StoredPosition = Pick<
  RememberedTimelinePosition,
  "rowId" | "offsetWithinRow" | "scrollOffset" | "atEnd"
>;
let storedPositions: Map<string, StoredPosition> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function loadStoredPositions(): Map<string, StoredPosition> {
  if (storedPositions) return storedPositions;
  storedPositions = new Map();
  try {
    const raw = localStorage.getItem(POSITIONS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
        const value = entry[1] as Partial<StoredPosition> | null;
        if (
          value &&
          typeof value.rowId === "string" &&
          typeof value.offsetWithinRow === "number" &&
          typeof value.scrollOffset === "number" &&
          typeof value.atEnd === "boolean"
        ) {
          storedPositions.set(entry[0], {
            rowId: value.rowId,
            offsetWithinRow: value.offsetWithinRow,
            scrollOffset: value.scrollOffset,
            atEnd: value.atEnd,
          });
        }
      }
    }
  } catch {
    /* Storage can be disabled or hold an old shape; positions then start empty. */
  }
  return storedPositions;
}

function persistPositions() {
  persistTimer = null;
  try {
    localStorage.setItem(
      POSITIONS_STORAGE_KEY,
      JSON.stringify([...loadStoredPositions()].slice(-POSITIONS_LIMIT)),
    );
  } catch {
    /* Storage can be full or disabled. */
  }
}

function schedulePersist() {
  if (persistTimer !== null) return;
  persistTimer = setTimeout(persistPositions, 1000);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (persistTimer === null) return;
    clearTimeout(persistTimer);
    persistPositions();
  });
}

/** Drops the in-memory positions, as an app restart does; storage stays. */
export function forgetTimelinePositionsInMemory() {
  rememberedTimelinePositions.clear();
  storedPositions = null;
}

export function readTimelinePosition(threadKey: string): RememberedTimelinePosition | undefined {
  return rememberedTimelinePositions.get(threadKey) ?? loadStoredPositions().get(threadKey);
}

export function rememberTimelinePosition(
  threadKey: string,
  position: RememberedTimelinePosition,
  liveFollowEnabled: boolean,
) {
  rememberedTimelinePositions.delete(threadKey);
  rememberedTimelinePositions.set(threadKey, {
    ...position,
    atEnd: liveFollowEnabled || position.atEnd,
  });
  if (rememberedTimelinePositions.size > 100) {
    const oldest = rememberedTimelinePositions.keys().next().value;
    if (oldest !== undefined) rememberedTimelinePositions.delete(oldest);
  }
  const stored = loadStoredPositions();
  stored.delete(threadKey);
  stored.set(threadKey, {
    rowId: position.rowId,
    offsetWithinRow: position.offsetWithinRow,
    scrollOffset: position.scrollOffset,
    atEnd: liveFollowEnabled || position.atEnd,
  });
  while (stored.size > POSITIONS_LIMIT) {
    const oldest = stored.keys().next().value;
    if (oldest === undefined) break;
    stored.delete(oldest);
  }
  schedulePersist();
}
