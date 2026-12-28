import type { ServerProvider } from "@t3tools/contracts/server";
import {
  collectLimitAccounts,
  collectLimitPools,
  type LimitPace,
  type LimitPool,
  type LimitPoolWindow,
  type LimitPresentations,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { barColor } from "../usage/UsageLimits";

export type SidebarUsageWindowMode = "long" | "short";

export interface SidebarUsageMeterRow {
  readonly driver: ServerProvider["driver"];
  readonly label: string;
  readonly sublabel: string | null;
  readonly ringColor: string;
  /** Clockwise from the top; null for a ring of one color. */
  readonly ringStops: ReadonlyArray<string> | null;
  readonly windowCode: "W" | "M" | "5h";
  readonly remainingPercent: number;
  readonly displayedPercent: number;
  readonly paceTickPercent: number | null;
  readonly pace: LimitPace | null;
  /** Positive = lagging behind pace (surplus headroom to burn); negative = spending fast. */
  readonly lagDelta: number | null;
  readonly resetsInMs: number | null;
  readonly staleAgeMs: number | null;
  readonly isStale: boolean;
  readonly highlightLagging: boolean;
  readonly accountCount: number;
  /** For a hub key that is not a provider itself: the models that spend this limit. */
  readonly routedModels: ReadonlyArray<string> | null;
  readonly pool: LimitPool;
  readonly selectedWindow: LimitPoolWindow;
}

const STALE_THRESHOLD_MS = 30 * 60_000;
const LAGGING_HIGHLIGHT_DELTA = 8;

const DRIVER_PRIORITY: ReadonlyArray<string> = ["claudeAgent", "codex", "antigravity", "fireworks"];

const DRIVER_LABELS: Record<string, string> = {
  claudeAgent: "Claude",
  codex: "Codex",
  antigravity: "Gemini",
  // The operator buys the Fireworks Nexus plan for DeepSeek models.
  fireworks: "DeepSeek",
  cursor: "Grok Build",
  opencode: "OpenCode",
  githubCopilot: "Copilot",
};

const RING_COLORS: Record<string, string> = {
  claudeAgent: "#cd7f5e",
  codex: "color-mix(in oklab, var(--foreground) 88%, transparent)",
  fireworks: "#4d6bfe",
};

// One color every 30 degrees: coral at the top, blue at the right, green below, yellow at the left.
const GEMINI_RING_STOPS: ReadonlyArray<string> = [
  "#e36c63",
  "#bc859a",
  "#9194ca",
  "#589cf5",
  "#56abd0",
  "#56b5ab",
  "#59be82",
  "#93c274",
  "#c0c562",
  "#ecc549",
  "#eba854",
  "#e98a5b",
];

function hubModels(
  presentations: LimitPresentations,
  driver: ServerProvider["driver"],
): ReadonlyArray<string> {
  const models = new Set<string>();
  for (const presentation of presentations.values()) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      for (const account of source.accounts) {
        if (account.driver !== driver) continue;
        for (const model of account.models ?? []) models.add(model);
      }
    }
  }
  return [...models];
}

function driverRank(driver: string): number {
  const index = DRIVER_PRIORITY.indexOf(driver);
  return index === -1 ? DRIVER_PRIORITY.length : index;
}

function compactPlanSublabel(pool: LimitPool): string | null {
  if (pool.driver === "fireworks") {
    return "nexus";
  }
  if (pool.driver === "codex") {
    const plans = [
      ...new Set(
        pool.accounts
          .map((account) => account.plan?.trim() ?? "")
          .filter((plan) => plan.length > 0),
      ),
    ];
    if (plans.length === 1) {
      const plan = plans[0]!.toLowerCase();
      if (plan.includes("prolite") || plan.includes("pro 100") || plan.includes("pro lite")) {
        return "prolite";
      }
      if (plan.includes("pro 200") || plan.includes("pro")) return "pro";
      if (plan.includes("plus")) return "plus";
      if (plan.includes("team")) return "team";
      if (plan.includes("free")) return "free";
    }
    const hasProlite = pool.accounts.some((account) =>
      `${account.key} ${account.plan ?? ""}`.toLowerCase().includes("prolite"),
    );
    if (hasProlite) return "prolite";
  }
  return pool.accounts.length > 1 ? `×${pool.accounts.length}` : null;
}

function selectWindow(pool: LimitPool, mode: SidebarUsageWindowMode): LimitPoolWindow | null {
  const windows = pool.windows;
  if (windows.length === 0) return null;
  if (mode === "short") {
    return (
      windows.find((window) => window.kind === "session") ??
      windows.find((window) => window.kind === "weekly") ??
      windows.find((window) => window.kind === "monthly") ??
      windows[0] ??
      null
    );
  }
  if (pool.driver === "claudeAgent") {
    return (
      windows.find((window) => window.kind === "weekly" && window.id === "seven_day") ??
      windows.find((window) => window.kind === "weekly") ??
      windows.find((window) => window.kind === "session") ??
      windows[0] ??
      null
    );
  }
  if (pool.driver === "fireworks") {
    return (
      windows.find((window) => window.kind === "monthly") ??
      windows.find((window) => window.kind === "session") ??
      windows[0] ??
      null
    );
  }
  return (
    windows.find((window) => window.kind === "weekly") ??
    windows.find((window) => window.kind === "monthly") ??
    windows.find((window) => window.kind === "session") ??
    windows[0] ??
    null
  );
}

function windowCodeFor(window: LimitPoolWindow): "W" | "M" | "5h" {
  if (window.kind === "monthly") return "M";
  if (window.kind === "session") return "5h";
  return "W";
}

function newestCheckedAt(pool: LimitPool): number | null {
  let latest = Number.NEGATIVE_INFINITY;
  for (const account of pool.accounts) {
    const at = Date.parse(account.limits.checkedAt);
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  return Number.isFinite(latest) ? latest : null;
}

function nextResetDeltaMs(window: LimitPoolWindow, now: number): number | null {
  const upcoming = window.resets
    .map((entry) => entry.at - now)
    .filter((delta) => Number.isFinite(delta) && delta > 0);
  if (upcoming.length === 0) return null;
  return Math.min(...upcoming);
}

export function formatCompactDurationUk(ms: number): string {
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}хв`;
  const totalHours = Math.round(ms / 3_600_000);
  if (totalHours < 24) return `${totalHours}г`;
  const days = Math.round(ms / 86_400_000);
  return `${days}д`;
}

/** Thursday 14:05, so a reset days away is easy to place. */
export function formatResetClockUk(at: number): string {
  return new Intl.DateTimeFormat("uk-UA", {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}

export function buildSidebarUsageMeterRows(input: {
  readonly presentations: LimitPresentations;
  readonly now: number;
  readonly showUsed: boolean;
  readonly mode: SidebarUsageWindowMode;
}): readonly SidebarUsageMeterRow[] {
  const accounts = collectLimitAccounts(input.presentations);
  const pools = collectLimitPools(accounts, input.now);
  const rows: Omit<SidebarUsageMeterRow, "highlightLagging">[] = [];

  for (const pool of pools) {
    const selectedWindow = selectWindow(pool, input.mode);
    if (!selectedWindow) continue;
    const checkedAt = newestCheckedAt(pool);
    const ageMs = checkedAt !== null ? Math.max(0, input.now - checkedAt) : null;
    const isStale = ageMs !== null && ageMs >= STALE_THRESHOLD_MS;
    const remaining = selectedWindow.remainingPercent;
    const displayed = usageLimitDisplayPercent(remaining, input.showUsed);
    const timeLeft = selectedWindow.paceRemainingPercent;
    const paceTickPercent =
      timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, input.showUsed);
    const lagDelta = timeLeft !== null ? remaining - timeLeft : null;
    rows.push({
      driver: pool.driver,
      label: DRIVER_LABELS[String(pool.driver)] ?? String(pool.driver),
      sublabel: compactPlanSublabel(pool),
      ringColor: RING_COLORS[String(pool.driver)] ?? barColor(pool.driver),
      ringStops: pool.driver === "antigravity" ? GEMINI_RING_STOPS : null,
      windowCode: windowCodeFor(selectedWindow),
      remainingPercent: remaining,
      displayedPercent: displayed,
      paceTickPercent,
      pace: selectedWindow.pace,
      lagDelta,
      resetsInMs: nextResetDeltaMs(selectedWindow, input.now),
      staleAgeMs: isStale ? ageMs : null,
      isStale,
      accountCount: pool.accounts.length,
      routedModels:
        pool.driver === "fireworks" ? hubModels(input.presentations, pool.driver) : null,
      pool,
      selectedWindow,
    });
  }

  // Sort so the most lagging (under-spent) fresh provider rises to the top to draw attention.
  rows.sort((left, right) => {
    const leftBucket = left.isStale ? 2 : left.lagDelta !== null ? 0 : 1;
    const rightBucket = right.isStale ? 2 : right.lagDelta !== null ? 0 : 1;
    if (leftBucket !== rightBucket) return leftBucket - rightBucket;
    if (leftBucket === 0 && left.lagDelta !== null && right.lagDelta !== null) {
      if (right.lagDelta !== left.lagDelta) return right.lagDelta - left.lagDelta;
    }
    if (leftBucket === 1 && right.remainingPercent !== left.remainingPercent) {
      return right.remainingPercent - left.remainingPercent;
    }
    const rankDiff = driverRank(String(left.driver)) - driverRank(String(right.driver));
    if (rankDiff !== 0) return rankDiff;
    return left.label.localeCompare(right.label);
  });

  return rows.map((row, index) => ({
    ...row,
    highlightLagging:
      index === 0 &&
      !row.isStale &&
      row.pace === "under" &&
      row.lagDelta !== null &&
      row.lagDelta >= LAGGING_HIGHLIGHT_DELTA,
  }));
}
