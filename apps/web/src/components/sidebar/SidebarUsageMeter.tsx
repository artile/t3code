/* oxlint-disable t3code/no-untranslated-copy -- fork Ukrainian sidebar usage meter matching operator spec */
import { useAtomValue } from "@effect/atom-react";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { ChevronDownIcon, FilterIcon } from "lucide-react";
import { memo, useEffect } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { registerCommands } from "../../shortcuts/dispatcher";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import {
  buildSidebarUsageMeterRows,
  formatCompactDurationUk,
  type SidebarUsageMeterRow,
} from "./sidebarUsageMeter.logic";

const WindowModeSchema = Schema.Literals(["long", "short"]);

function paceTextUk(pace: SidebarUsageMeterRow["pace"]): string | null {
  if (pace === "under") return "повільно";
  if (pace === "ahead") return "швидко";
  if (pace === "on") return "в темпі";
  return null;
}

function paceAccentClass(row: SidebarUsageMeterRow): string {
  if (row.isStale) return "text-muted-foreground/75";
  if (row.remainingPercent <= 10) return "text-destructive-foreground";
  if (row.pace === "under") return "text-info-foreground";
  if (row.pace === "ahead") return "text-warning-foreground";
  return "text-foreground/85";
}

/** The percentage stays neutral; only a nearly empty limit or old data changes its color. */
function percentClass(row: SidebarUsageMeterRow): string {
  if (row.isStale) return "text-muted-foreground/75";
  return row.remainingPercent <= 10 ? "text-destructive-foreground" : "text-foreground/90";
}

const ARC_STEP_DEGREES = 6;

/** SVG strokes have no conic gradient, so the ring is short arcs, each in the color of its angle. */
function GradientArc({
  stops,
  percent,
  center,
  radius,
  strokeWidth,
  opacity,
}: {
  readonly stops: ReadonlyArray<string>;
  readonly percent: number;
  readonly center: number;
  readonly radius: number;
  readonly strokeWidth: number;
  readonly opacity: number;
}) {
  const end = (percent / 100) * 360;
  if (end <= 0) return null;
  const colorAt = (degrees: number) => {
    const position = ((degrees % 360) / 360) * stops.length;
    const index = Math.floor(position);
    const mix = Math.round((position - index) * 100);
    return `color-mix(in srgb, ${stops[(index + 1) % stops.length]} ${mix}%, ${stops[index]})`;
  };
  const pointAt = (degrees: number) => {
    const angle = ((degrees - 90) * Math.PI) / 180;
    return { x: center + Math.cos(angle) * radius, y: center + Math.sin(angle) * radius };
  };
  const arcs = Array.from({ length: Math.ceil(end / ARC_STEP_DEGREES) }, (_, index) => {
    const from = index * ARC_STEP_DEGREES;
    const to = Math.min(end, from + ARC_STEP_DEGREES);
    const start = pointAt(from);
    // Each arc runs a little under the next one, so no seam shows between them.
    const stop = pointAt(Math.min(end, to + 1));
    return {
      from,
      color: colorAt((from + to) / 2),
      path: `M ${start.x} ${start.y} A ${radius} ${radius} 0 0 1 ${stop.x} ${stop.y}`,
    };
  });
  const caps = percent >= 99.5 ? [] : [0, end];
  return (
    <g opacity={opacity}>
      {caps.map((degrees) => {
        const point = pointAt(degrees);
        return (
          <circle
            key={`cap-${degrees}`}
            cx={point.x}
            cy={point.y}
            r={strokeWidth / 2}
            fill={colorAt(degrees)}
          />
        );
      })}
      {arcs.map((arc) => (
        <path
          key={arc.from}
          d={arc.path}
          fill="none"
          stroke={arc.color}
          strokeWidth={strokeWidth}
        />
      ))}
    </g>
  );
}

function UsageDonut({
  row,
  size = 32,
}: {
  readonly row: SidebarUsageMeterRow;
  readonly size?: number;
}) {
  const strokeWidth = size >= 28 ? 3.5 : 2.6;
  const radius = (size - strokeWidth) / 2 - 1;
  const center = size / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, row.displayedPercent));
  const dashOffset = circumference * (1 - clamped / 100);
  const strokeColor = row.isStale ? "var(--muted-foreground)" : row.ringColor;

  let tickCoords: { x1: number; y1: number; x2: number; y2: number } | null = null;
  if (row.paceTickPercent !== null && !row.isStale) {
    const angle =
      ((Math.max(0, Math.min(100, row.paceTickPercent)) / 100) * 360 - 90) * (Math.PI / 180);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    // Keep the pace tick strictly flush within the ring stroke bounds (never poking past the circle radius).
    const inner = radius - strokeWidth / 2;
    const outer = radius + strokeWidth / 2;
    tickCoords = {
      x1: center + cos * inner,
      y1: center + sin * inner,
      x2: center + cos * outer,
      y2: center + sin * outer,
    };
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="shrink-0 overflow-visible"
    >
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={strokeColor}
        strokeOpacity={0.22}
        strokeWidth={strokeWidth}
      />
      {row.ringStops ? (
        <GradientArc
          stops={row.ringStops}
          percent={clamped}
          center={center}
          radius={radius}
          strokeWidth={strokeWidth}
          opacity={row.isStale ? 0.55 : 1}
        />
      ) : clamped > 0 ? (
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeOpacity={row.isStale ? 0.45 : 1}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          strokeLinecap={clamped >= 99.5 ? "butt" : "round"}
          transform={`rotate(-90 ${center} ${center})`}
        />
      ) : null}
      {tickCoords ? (
        <>
          <line
            x1={tickCoords.x1}
            y1={tickCoords.y1}
            x2={tickCoords.x2}
            y2={tickCoords.y2}
            stroke="var(--sidebar)"
            strokeWidth={size >= 28 ? 3.2 : 2.2}
            strokeLinecap="butt"
          />
          <line
            x1={tickCoords.x1}
            y1={tickCoords.y1}
            x2={tickCoords.x2}
            y2={tickCoords.y2}
            stroke="var(--foreground)"
            strokeOpacity={0.85}
            strokeWidth={size >= 28 ? 1.4 : 1.1}
            strokeLinecap="butt"
          />
        </>
      ) : null}
    </svg>
  );
}

function MeterRowTooltip({
  row,
  showUsed,
}: {
  readonly row: SidebarUsageMeterRow;
  readonly showUsed: boolean;
}) {
  const paceLabel = paceTextUk(row.pace);
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex items-center justify-between gap-3 font-medium text-foreground">
        <span>
          {row.label}
          {row.sublabel ? ` ${row.sublabel}` : ""}
        </span>
        <span className="tabular-nums">
          {row.displayedPercent}% {showUsed ? "використано" : "залишилось"}
        </span>
      </div>
      {row.pool.windows.map((window) => {
        const value = showUsed ? window.usedPercent : window.remainingPercent;
        return (
          <div
            key={`${window.kind}:${window.id}`}
            className="flex items-center justify-between gap-3 text-muted-foreground"
          >
            <span>{window.label}</span>
            <span className="tabular-nums text-foreground/85">{value}%</span>
          </div>
        );
      })}
      {row.lagDelta !== null && !row.isStale ? (
        <div className="text-muted-foreground">
          Пейс: {paceLabel} ({row.lagDelta > 0 ? `+${row.lagDelta}%` : `${row.lagDelta}%`} від
          графіка)
        </div>
      ) : null}
      {row.staleAgeMs !== null ? (
        <div className="text-muted-foreground">
          Оновлено {formatCompactDurationUk(row.staleAgeMs)} тому
        </div>
      ) : null}
    </div>
  );
}

export function SidebarUsageMeterView({
  presentations,
  now,
  showUsed,
  onOpenUsage,
}: {
  readonly presentations: LimitPresentations;
  readonly now: number;
  readonly showUsed: boolean;
  readonly onOpenUsage: () => void;
}) {
  const [collapsed, setCollapsed] = useLocalStorage(
    "t3code:sidebar-usage-meter:collapsed",
    false,
    Schema.Boolean,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the global keybinding dispatcher (⌘L)
  useEffect(
    () =>
      registerCommands({
        "view.toggleLimits": (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) setCollapsed((value) => !value);
        },
      }),
    [setCollapsed],
  );
  const [mode, setMode] = useLocalStorage(
    "t3code:sidebar-usage-meter:mode",
    "long",
    WindowModeSchema,
  );

  const rows = buildSidebarUsageMeterRows({
    presentations,
    now,
    showUsed,
    mode,
  });

  if (rows.length === 0) return null;

  if (collapsed) {
    return (
      <div
        data-sidebar-usage-meter="collapsed"
        className="flex items-center gap-1 rounded-lg border border-border/50 bg-accent/35 px-2 py-1"
      >
        <div className="flex min-w-0 flex-1 items-center justify-between gap-1 overflow-hidden">
          {rows.map((row) => (
            <Tooltip key={String(row.driver)}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={onOpenUsage}
                    aria-label={`${row.label} ${row.displayedPercent}%`}
                    className="inline-flex shrink-0 items-center gap-1 rounded px-0.5 py-0.5 transition-colors hover:bg-accent"
                  />
                }
              >
                <UsageDonut row={row} size={18} />
                <span className={cn("text-2xs font-semibold tabular-nums", percentClass(row))}>
                  {/* No % sign, so four rings fit the narrowest sidebar; the label and tooltip have it. */}
                  {row.displayedPercent}
                </span>
              </TooltipTrigger>
              <TooltipPopup side="right" sideOffset={8}>
                <MeterRowTooltip row={row} showUsed={showUsed} />
              </TooltipPopup>
            </Tooltip>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label="Розгорнути ліміти"
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <ChevronDownIcon className="size-3.5 rotate-180" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <section
      aria-label="Ліміти провайдерів"
      data-sidebar-usage-meter="expanded"
      className="flex flex-col gap-1.5 rounded-xl border border-border/50 bg-accent/25 px-2.5 py-2"
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <button
          type="button"
          onClick={onOpenUsage}
          className="text-left text-3xs font-semibold tracking-widest text-muted-foreground uppercase transition-colors hover:text-foreground"
        >
          Ліміти{mode === "short" ? " · 5h" : ""}
        </button>
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => setMode((current) => (current === "long" ? "short" : "long"))}
                  aria-label={
                    mode === "long" ? "Перемкнути на 5h вікна" : "Перемкнути на W/M вікна"
                  }
                  aria-pressed={mode === "short"}
                  className={cn(
                    "inline-flex size-5 items-center justify-center rounded-full transition-colors hover:bg-accent",
                    mode === "short"
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                />
              }
            >
              <FilterIcon className="size-3" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup side="top">
              {mode === "long" ? "Показати 5h вікна" : "Показати тижневі / місячні вікна"}
            </TooltipPopup>
          </Tooltip>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-label="Згорнути ліміти"
            className="inline-flex size-5 items-center justify-center rounded-full border border-border/60 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ChevronDownIcon className="size-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        {rows.map((row) => {
          const paceLabel = row.isStale ? null : paceTextUk(row.pace);
          const accent = paceAccentClass(row);
          return (
            <Tooltip key={String(row.driver)}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={onOpenUsage}
                    data-usage-meter-driver={String(row.driver)}
                    data-usage-meter-highlight={row.highlightLagging ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      row.highlightLagging && "bg-info/10 ring-1 ring-inset ring-info/25",
                    )}
                  />
                }
              >
                <UsageDonut row={row} size={32} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex items-baseline gap-1.5">
                    <span
                      className={cn(
                        "truncate text-xs leading-tight font-semibold",
                        row.isStale ? "text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {row.label}
                    </span>
                    {row.sublabel ? (
                      <span className="truncate text-2xs leading-tight font-normal text-muted-foreground">
                        {row.sublabel}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1 truncate font-mono text-2xs leading-snug text-muted-foreground tabular-nums">
                    <span>{row.windowCode}</span>
                    {!row.isStale && row.resetsInMs !== null ? (
                      <span>↻ {formatCompactDurationUk(row.resetsInMs)}</span>
                    ) : null}
                    {paceLabel ? (
                      <>
                        <span className={accent} aria-hidden="true">
                          ·
                        </span>
                        <span className={cn("truncate", accent)}>{paceLabel}</span>
                      </>
                    ) : null}
                  </div>
                  {row.staleAgeMs !== null ? (
                    <div className="truncate font-mono text-3xs leading-tight text-muted-foreground/80 tabular-nums">
                      дані {formatCompactDurationUk(row.staleAgeMs)} тому
                    </div>
                  ) : null}
                </div>
                <span
                  className={cn(
                    "shrink-0 font-mono text-sm font-bold tabular-nums",
                    percentClass(row),
                  )}
                >
                  {row.displayedPercent}%
                </span>
              </TooltipTrigger>
              <TooltipPopup side="right" sideOffset={10}>
                <MeterRowTooltip row={row} showUsed={showUsed} />
              </TooltipPopup>
            </Tooltip>
          );
        })}
      </div>
    </section>
  );
}

export const SidebarUsageMeter = memo(function SidebarUsageMeter() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();

  const openUsage = () => {
    saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/usage" });
  };

  return (
    <SidebarUsageMeterView
      presentations={presentations}
      now={now}
      showUsed={showUsed}
      onOpenUsage={openUsage}
    />
  );
});
