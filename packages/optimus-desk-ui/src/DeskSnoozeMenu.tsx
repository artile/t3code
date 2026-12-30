// oxlint-disable effecttsgo/global-date -- browser UI snooze menu uses local calendar boundaries
import {
  ArchiveRestoreIcon,
  CalendarClockIcon,
  CalendarIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ClockIcon,
  InfinityIcon,
  MinusIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  SunriseIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "./cn.ts";
import { DeskButton, DeskKbd } from "./primitives.tsx";
import { Sheet } from "./sheet.tsx";
import {
  type DeskCustomSnoozeInput,
  type DeskSnoozePreset,
  formatDeskSnoozeDetail,
  INDEFINITE_SNOOZE_UNTIL,
  localSnoozeDate,
  localSnoozeTime,
  pickDeskSnoozePreset,
  resolveDeskCustomSnooze,
  resolveDeskSnoozePresets,
} from "./snooze.ts";
import { minuteStore, useStore } from "./store.ts";

function PresetIcon(props: { readonly preset: DeskSnoozePreset; readonly className?: string }) {
  const { preset, className } = props;
  if (preset.indefinite) return <InfinityIcon className={className} />;
  if (preset.id.startsWith("at:tomorrow:")) return <SunriseIcon className={className} />;
  if (preset.id.startsWith("at:monday:") || preset.id.startsWith("at:"))
    return <CalendarIcon className={className} />;
  return <ClockIcon className={className} />;
}

const QUICK_DURATIONS: readonly {
  readonly label: string;
  readonly amount: string;
  readonly unit: "minutes" | "hours" | "days";
}[] = [
  { label: "30 хв", amount: "30", unit: "minutes" },
  { label: "2 год", amount: "2", unit: "hours" },
  { label: "6 год", amount: "6", unit: "hours" },
  { label: "2 дні", amount: "2", unit: "days" },
];

function CustomSnoozePanel(props: {
  readonly nowMs: number;
  readonly onSubmit: (snoozedUntil: string) => void;
  readonly onCancel: () => void;
  readonly onBack?: (() => void) | undefined;
}) {
  const id = useId();
  const [initial] = useState(() => new Date(props.nowMs + 3_600_000));
  const [mode, setMode] = useState<DeskCustomSnoozeInput["mode"]>("date");
  const [date, setDate] = useState(() => localSnoozeDate(initial));
  const [time, setTime] = useState(() => localSnoozeTime(initial));
  const [amount, setAmount] = useState("2");
  const [unit, setUnit] = useState<"minutes" | "hours" | "days">("hours");
  const [error, setError] = useState<string | null>(null);

  const now = new Date(props.nowMs);
  const todayStr = localSnoozeDate(now);
  const input: DeskCustomSnoozeInput =
    mode === "date" ? { mode, date, time } : { mode, amount, unit };
  const previewIso = resolveDeskCustomSnooze(input, now);

  const stepAmount = (delta: number) => {
    const parsed = Number(amount.trim().replace(",", "."));
    const base = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    const next = Math.max(1, Math.round(base + delta));
    setAmount(String(next));
    setError(null);
  };

  return (
    <form
      className="flex flex-col gap-3.5 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        const snoozedUntil = resolveDeskCustomSnooze(input, new Date());
        if (!snoozedUntil) {
          setError(
            mode === "date"
              ? "Обери коректну дату й час у майбутньому."
              : "Введи додатну тривалість.",
          );
          return;
        }
        props.onSubmit(snoozedUntil);
      }}
    >
      {props.onBack ? (
        <button
          type="button"
          onClick={props.onBack}
          className="-mt-1 inline-flex w-fit cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
        >
          <ChevronLeftIcon className="size-3.5" />
          Назад до варіантів
        </button>
      ) : null}

      <div
        role="tablist"
        aria-label="Спосіб вибору часу"
        className="grid grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "date"}
          onClick={() => {
            setMode("date");
            setError(null);
          }}
          className={cn(
            "flex h-8 cursor-pointer items-center justify-center rounded-md border font-medium text-xs transition-colors pointer-coarse:h-9",
            mode === "date"
              ? "border-border bg-accent text-foreground shadow-xs"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          Дата й час
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "duration"}
          onClick={() => {
            setMode("duration");
            setError(null);
          }}
          className={cn(
            "flex h-8 cursor-pointer items-center justify-center rounded-md border font-medium text-xs transition-colors pointer-coarse:h-9",
            mode === "duration"
              ? "border-border bg-accent text-foreground shadow-xs"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          Тривалість
        </button>
      </div>

      {mode === "date" ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label htmlFor={`${id}-date`} className="flex min-w-0 flex-col gap-1.5 text-xs">
            <span className="font-medium text-muted-foreground">Дата</span>
            <input
              id={`${id}-date`}
              type="date"
              min={todayStr}
              required
              value={date}
              onChange={(event) => {
                setDate(event.target.value);
                setError(null);
              }}
              className="h-10 w-full rounded-lg border border-input bg-background px-3 text-foreground text-sm focus:border-foreground/40 focus:outline-none"
            />
          </label>
          <label htmlFor={`${id}-time`} className="flex min-w-0 flex-col gap-1.5 text-xs">
            <span className="font-medium text-muted-foreground">Час</span>
            <input
              id={`${id}-time`}
              type="time"
              required
              value={time}
              onChange={(event) => {
                setTime(event.target.value);
                setError(null);
              }}
              className="h-10 w-full rounded-lg border border-input bg-background px-3 text-foreground text-sm focus:border-foreground/40 focus:outline-none"
            />
          </label>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5 text-xs">
              <label htmlFor={`${id}-amount`} className="font-medium text-muted-foreground">
                Відкласти на
              </label>
              <div className="flex h-10 items-center overflow-hidden rounded-lg border border-input bg-background">
                <button
                  type="button"
                  aria-label="Зменшити тривалість"
                  onClick={() => stepAmount(-1)}
                  className="flex h-full w-10 shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <MinusIcon className="size-3.5" />
                </button>
                <input
                  id={`${id}-amount`}
                  type="text"
                  inputMode="decimal"
                  required
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    setError(null);
                  }}
                  className="h-full min-w-0 flex-1 bg-transparent text-center font-medium text-foreground text-sm tabular-nums focus:outline-none"
                />
                <button
                  type="button"
                  aria-label="Збільшити тривалість"
                  onClick={() => stepAmount(1)}
                  className="flex h-full w-10 shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <PlusIcon className="size-3.5" />
                </button>
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">Одиниця</span>
              <div className="grid h-10 grid-cols-3 gap-1 rounded-lg border border-input bg-muted/40 p-1">
                {(
                  [
                    ["minutes", "Хв"],
                    ["hours", "Год"],
                    ["days", "Дн"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={unit === value}
                    onClick={() => {
                      setUnit(value);
                      setError(null);
                    }}
                    className={cn(
                      "cursor-pointer rounded-md border font-medium text-xs transition-colors",
                      unit === value
                        ? "border-border bg-accent text-foreground shadow-xs"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {QUICK_DURATIONS.map((chip) => {
              const active = amount === chip.amount && unit === chip.unit;
              return (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => {
                    setAmount(chip.amount);
                    setUnit(chip.unit);
                    setError(null);
                  }}
                  className={cn(
                    "cursor-pointer rounded-full border px-2.5 py-1 text-xs transition-colors",
                    active
                      ? "border-foreground/35 bg-accent font-medium text-foreground"
                      : "border-border bg-card/50 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {previewIso ? (
        <p className="flex items-center gap-1.5 rounded-lg bg-muted/50 px-3 py-2 text-muted-foreground text-xs">
          <CalendarClockIcon className="size-3.5 shrink-0 text-foreground/70" />
          <span>
            Відкладеться{" "}
            <span className="font-medium text-foreground">
              {formatDeskSnoozeDetail(previewIso, props.nowMs)}
            </span>
          </span>
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive-foreground text-xs"
        >
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2 pt-1">
        <DeskButton variant="outline" size="sm" onClick={props.onCancel}>
          Скасувати
        </DeskButton>
        <DeskButton type="submit" size="sm">
          <ClockIcon className="size-3.5" />
          Відкласти
        </DeskButton>
      </div>
    </form>
  );
}

export interface DeskSnoozeMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly isAside: boolean;
  readonly snoozedUntil?: string | null | undefined;
  /** False when the backing thread cannot be timed-snoozed in T3 (e.g. pinned front-thread or pending approval). */
  readonly canSnooze?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onSnooze: (snoozedUntil: string) => void;
  readonly onUnsnooze: () => void;
  /** Renders the desktop header button + dropdown popover, or a mobile bottom Sheet. */
  readonly variant: "desktop" | "sheet";
}

/**
 * Desktop header trigger + dropdown popover for «Відкласти» (mirrors T3's Snooze menu)
 * plus a responsive bottom Sheet for mobile or custom time selection.
 */
export function DeskSnoozeMenu(props: DeskSnoozeMenuProps) {
  const { open, onOpenChange, isAside, snoozedUntil, disabled, onSnooze, onUnsnooze, variant } =
    props;
  const canTimedSnooze = props.canSnooze !== false;
  const nowMs = useStore(minuteStore);
  const [customOpen, setCustomOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const showingCustom = open && customOpen;
  const presets = open ? resolveDeskSnoozePresets(new Date(nowMs)) : [];

  const closeMenu = () => {
    setCustomOpen(false);
    onOpenChange(false);
  };

  // Focus the first actionable menuitem when the desktop popover opens, and wire Escape/Arrow keys.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes DOM focus and window keydown listener while popover is open
  useEffect(() => {
    if (!open || variant !== "desktop" || showingCustom) return;
    const frame = requestAnimationFrame(() => {
      menuRef.current
        ?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')
        ?.focus();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setCustomOpen(false);
        onOpenChange(false);
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const items = [
        ...(menuRef.current?.querySelectorAll<HTMLButtonElement>(
          'button[role="menuitem"]:not(:disabled)',
        ) ?? []),
      ];
      if (items.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        event.key === "ArrowDown"
          ? items[(index + 1 + items.length) % items.length]!
          : items[(index - 1 + items.length) % items.length]!;
      next.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, variant, showingCustom, onOpenChange]);

  const pickPreset = (preset: DeskSnoozePreset) => {
    const picked = pickDeskSnoozePreset(presets, preset.id, new Date());
    closeMenu();
    onSnooze(picked?.snoozedUntil ?? preset.snoozedUntil);
  };

  const handleCustomSubmit = (iso: string) => {
    closeMenu();
    onSnooze(iso);
  };

  const wakeLabel = snoozedUntil ? formatDeskSnoozeDetail(snoozedUntil, nowMs) : null;

  if (variant === "sheet") {
    return (
      <Sheet
        open={open}
        title={showingCustom ? "Інший час" : isAside ? "Змінити час відкладення" : "Відкласти"}
        onClose={closeMenu}
      >
        {showingCustom ? (
          <CustomSnoozePanel
            nowMs={nowMs}
            onBack={() => setCustomOpen(false)}
            onCancel={closeMenu}
            onSubmit={handleCustomSubmit}
          />
        ) : (
          <div className="flex flex-col gap-0.5">
            {isAside ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    onUnsnooze();
                  }}
                  className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left font-medium text-foreground text-sm hover:bg-accent active:bg-accent"
                >
                  <ArchiveRestoreIcon className="size-4 shrink-0 text-primary" />
                  <span className="flex-1">Повернути в чергу зараз</span>
                  {wakeLabel ? (
                    <span className="font-mono text-muted-foreground text-xs">{wakeLabel}</span>
                  ) : null}
                </button>
                <div className="my-1 border-border border-t" />
              </>
            ) : null}

            {!canTimedSnooze ? (
              <p className="px-3 py-1.5 text-muted-foreground text-xs">
                Цей тред не підтримує таймер у T3: можна відкласти безкінечно.
              </p>
            ) : null}

            {presets.map((preset) => {
              const itemDisabled = !canTimedSnooze && !preset.indefinite;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={itemDisabled}
                  onClick={() => pickPreset(preset)}
                  className={cn(
                    "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors",
                    itemDisabled
                      ? "cursor-not-allowed text-muted-foreground/45"
                      : "text-foreground hover:bg-accent active:bg-accent",
                  )}
                >
                  <PresetIcon
                    preset={preset}
                    className={cn(
                      "size-4 shrink-0",
                      itemDisabled ? "text-muted-foreground/40" : "text-muted-foreground",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{preset.label}</span>
                  <span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
                    {preset.whenLabel}
                  </span>
                </button>
              );
            })}

            <div className="my-1 border-border border-t" />
            <button
              type="button"
              disabled={!canTimedSnooze}
              onClick={() => setCustomOpen(true)}
              className={cn(
                "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors",
                !canTimedSnooze
                  ? "cursor-not-allowed text-muted-foreground/45"
                  : "text-foreground hover:bg-accent active:bg-accent",
              )}
            >
              <SlidersHorizontalIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">Інший час…</span>
              <span className="shrink-0 text-muted-foreground text-xs">дата / тривалість</span>
            </button>
          </div>
        )}
      </Sheet>
    );
  }

  return (
    <div
      className="relative inline-flex items-center"
      data-snooze-menu-open={open ? "true" : undefined}
    >
      {isAside ? (
        <div className="inline-flex items-center gap-0.5">
          {wakeLabel ? (
            <span className="mr-1 inline-flex items-center gap-1 rounded-md bg-muted/70 px-1.5 py-0.5 text-2xs text-muted-foreground">
              <ClockIcon className="size-3" />
              {wakeLabel}
            </span>
          ) : null}
          <DeskButton variant="ghost" size="xs" disabled={disabled} onClick={onUnsnooze}>
            <ArchiveRestoreIcon className="size-3.5" />
            Повернути <DeskKbd>⌫</DeskKbd>
          </DeskButton>
          <DeskButton
            variant="ghost"
            size="xs"
            disabled={disabled}
            aria-label="Змінити час відкладення"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => {
              setCustomOpen(false);
              onOpenChange(!open);
            }}
            className="px-1.5"
          >
            <ClockIcon className="size-3.5" />
            <ChevronDownIcon className="size-3 opacity-70" />
          </DeskButton>
        </div>
      ) : (
        <DeskButton
          variant="ghost"
          size="xs"
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            setCustomOpen(false);
            onOpenChange(!open);
          }}
        >
          <ClockIcon className="size-3.5" />
          Відкласти
          <ChevronDownIcon className="size-3 opacity-70" />
          <DeskKbd>⌫</DeskKbd>
        </DeskButton>
      )}

      {open && !showingCustom ? (
        <>
          {/* Captures clicks outside, including over sandboxed card iframes below. */}
          <div aria-hidden="true" className="fixed inset-0 z-40" onClick={closeMenu} />
          <div
            ref={menuRef}
            role="menu"
            aria-label="Відкласти картку"
            className="absolute top-full right-0 z-50 mt-1.5 w-64 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          >
            {!canTimedSnooze ? (
              <p className="px-2.5 py-1.5 text-2xs text-muted-foreground leading-snug">
                Цей тред не підтримує таймер у T3: доступно «Безкінечно».
              </p>
            ) : null}
            {presets.map((preset) => {
              const itemDisabled = !canTimedSnooze && !preset.indefinite;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="menuitem"
                  disabled={itemDisabled}
                  onClick={() => pickPreset(preset)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors focus:outline-none",
                    itemDisabled
                      ? "cursor-not-allowed text-muted-foreground/45"
                      : "text-popover-foreground hover:bg-accent focus:bg-accent",
                  )}
                >
                  <PresetIcon
                    preset={preset}
                    className={cn(
                      "size-3.5 shrink-0",
                      itemDisabled ? "text-muted-foreground/40" : "text-muted-foreground",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{preset.label}</span>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                    {preset.whenLabel}
                  </span>
                </button>
              );
            })}
            <div className="my-1 border-border border-t" />
            <button
              type="button"
              role="menuitem"
              disabled={!canTimedSnooze}
              onClick={() => setCustomOpen(true)}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors focus:outline-none",
                !canTimedSnooze
                  ? "cursor-not-allowed text-muted-foreground/45"
                  : "text-popover-foreground hover:bg-accent focus:bg-accent",
              )}
            >
              <SlidersHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">Інший час…</span>
              <span className="shrink-0 text-2xs text-muted-foreground">деталі</span>
            </button>
          </div>
        </>
      ) : null}

      <Sheet open={showingCustom} title="Відкласти на інший час" onClose={closeMenu}>
        <CustomSnoozePanel nowMs={nowMs} onCancel={closeMenu} onSubmit={handleCustomSubmit} />
      </Sheet>
    </div>
  );
}

export { INDEFINITE_SNOOZE_UNTIL };
