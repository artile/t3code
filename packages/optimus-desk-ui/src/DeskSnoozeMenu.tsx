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
} from "./hugeicons.tsx";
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
      className="flex flex-col gap-4 p-1 text-(length:--desk-text-ui)"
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
          className="-mt-1 inline-flex min-h-8 w-fit cursor-pointer items-center gap-1 rounded-[11px] px-2 font-medium text-(--desk-ink-2) text-xs transition-colors hover:bg-(--desk-fill-hover) hover:text-(--desk-ink) pointer-coarse:min-h-11"
        >
          <ChevronLeftIcon className="size-3.5" />
          Назад до варіантів
        </button>
      ) : null}

      <div
        role="tablist"
        aria-label="Спосіб вибору часу"
        className="grid grid-cols-2 gap-0.5 rounded-(--desk-r-control) border border-(--desk-line) bg-(--desk-subtle) p-0.5"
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
            "flex h-8 cursor-pointer items-center justify-center rounded-[11px] border font-medium text-(length:--desk-text-ui) transition-colors pointer-coarse:h-11",
            mode === "date"
              ? "border-(--desk-line) bg-(--desk-surface) text-(--desk-info)"
              : "border-transparent text-(--desk-ink-2) hover:text-(--desk-ink)",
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
            "flex h-8 cursor-pointer items-center justify-center rounded-[11px] border font-medium text-(length:--desk-text-ui) transition-colors pointer-coarse:h-11",
            mode === "duration"
              ? "border-(--desk-line) bg-(--desk-surface) text-(--desk-info)"
              : "border-transparent text-(--desk-ink-2) hover:text-(--desk-ink)",
          )}
        >
          Тривалість
        </button>
      </div>

      {mode === "date" ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label
            htmlFor={`${id}-date`}
            className="flex min-w-0 flex-col gap-1.5 text-(length:--desk-text-ui)"
          >
            <span className="font-medium text-(--desk-ink-2)">Дата</span>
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
              className="h-10 w-full rounded-(--desk-r-control) border border-(--desk-line-strong) bg-(--desk-surface) px-3 text-(--desk-ink) text-base transition-colors focus:border-(--desk-accent) focus:outline-none sm:text-(length:--desk-text-ui) pointer-coarse:h-11"
            />
          </label>
          <label
            htmlFor={`${id}-time`}
            className="flex min-w-0 flex-col gap-1.5 text-(length:--desk-text-ui)"
          >
            <span className="font-medium text-(--desk-ink-2)">Час</span>
            <input
              id={`${id}-time`}
              type="time"
              required
              value={time}
              onChange={(event) => {
                setTime(event.target.value);
                setError(null);
              }}
              className="h-10 w-full rounded-(--desk-r-control) border border-(--desk-line-strong) bg-(--desk-surface) px-3 text-(--desk-ink) text-base transition-colors focus:border-(--desk-accent) focus:outline-none sm:text-(length:--desk-text-ui) pointer-coarse:h-11"
            />
          </label>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5 text-(length:--desk-text-ui)">
              <label htmlFor={`${id}-amount`} className="font-medium text-(--desk-ink-2)">
                Відкласти на
              </label>
              <div className="flex h-10 items-center overflow-hidden rounded-(--desk-r-control) border border-(--desk-line-strong) bg-(--desk-surface) transition-colors focus-within:border-(--desk-accent) pointer-coarse:h-11">
                <button
                  type="button"
                  aria-label="Зменшити тривалість"
                  onClick={() => stepAmount(-1)}
                  className="flex h-full w-10 shrink-0 cursor-pointer items-center justify-center text-(--desk-ink-2) transition-colors hover:bg-(--desk-fill-hover) hover:text-(--desk-ink) pointer-coarse:w-11"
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
                  className="h-full min-w-0 flex-1 bg-transparent text-center font-medium text-(--desk-ink) text-base tabular-nums focus:outline-none sm:text-(length:--desk-text-ui)"
                />
                <button
                  type="button"
                  aria-label="Збільшити тривалість"
                  onClick={() => stepAmount(1)}
                  className="flex h-full w-10 shrink-0 cursor-pointer items-center justify-center text-(--desk-ink-2) transition-colors hover:bg-(--desk-fill-hover) hover:text-(--desk-ink) pointer-coarse:w-11"
                >
                  <PlusIcon className="size-3.5" />
                </button>
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5 text-(length:--desk-text-ui)">
              <span className="font-medium text-(--desk-ink-2)">Одиниця</span>
              <div className="grid h-10 grid-cols-3 gap-0.5 rounded-(--desk-r-control) border border-(--desk-line) bg-(--desk-subtle) p-0.5 pointer-coarse:h-12">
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
                      "cursor-pointer rounded-[11px] border font-medium text-(length:--desk-text-ui) transition-colors",
                      unit === value
                        ? "border-(--desk-line) bg-(--desk-surface) text-(--desk-info)"
                        : "border-transparent text-(--desk-ink-2) hover:text-(--desk-ink)",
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
                    "desk-pressable h-7 cursor-pointer rounded-full border px-3 font-medium text-xs pointer-coarse:h-11 pointer-coarse:px-4",
                    active
                      ? "border-(--desk-selected-line) bg-(--desk-selected) text-(--desk-info)"
                      : "border-(--desk-line) bg-(--desk-surface) text-(--desk-ink-2) hover:bg-(--desk-fill-hover) hover:text-(--desk-ink)",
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
        <p className="flex items-center gap-2 rounded-(--desk-r-control) bg-(--desk-subtle) px-3 py-2.5 text-(--desk-ink-2) text-(length:--desk-text-ui)">
          <CalendarClockIcon className="size-4 shrink-0 text-(--desk-ink-3)" />
          <span>
            Відкладеться{" "}
            <span className="font-medium text-(--desk-ink)">
              {formatDeskSnoozeDetail(previewIso, props.nowMs)}
            </span>
          </span>
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          data-tone="danger"
          className="desk-notice px-3 py-2 text-(--desk-danger) text-(length:--desk-text-ui)"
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
  const triggerRef = useRef<HTMLButtonElement>(null);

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
        requestAnimationFrame(() => triggerRef.current?.focus());
        return;
      }
      if (event.key === "Tab") {
        // Return focus to the trigger synchronously so Tab/Shift+Tab continues in DOM order.
        triggerRef.current?.focus();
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
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      if (next !== null && !menuRef.current?.contains(next)) {
        setCustomOpen(false);
        onOpenChange(false);
      }
    };
    const menuEl = menuRef.current;
    menuEl?.addEventListener("focusout", onFocusOut);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      menuEl?.removeEventListener("focusout", onFocusOut);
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
                  className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-[16px] px-3 py-2 text-left font-medium text-(--desk-ink) text-sm transition-colors hover:bg-(--desk-subtle) active:bg-(--desk-subtle)"
                >
                  <ArchiveRestoreIcon className="size-4 shrink-0 text-(--desk-info)" />
                  <span className="flex-1">Повернути в чергу зараз</span>
                  {wakeLabel ? (
                    <span className="text-(--desk-ink-3) text-xs tabular-nums">{wakeLabel}</span>
                  ) : null}
                </button>
                <div className="my-1 border-(--desk-line-subtle) border-t" />
              </>
            ) : null}

            {!canTimedSnooze ? (
              <p className="px-3 py-1.5 text-(--desk-ink-2) text-xs">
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
                    "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-[16px] px-3 py-2 text-left text-sm transition-colors",
                    itemDisabled
                      ? "cursor-not-allowed text-(--desk-ink-3) opacity-60"
                      : "text-(--desk-ink) hover:bg-(--desk-subtle) active:bg-(--desk-subtle)",
                  )}
                >
                  <PresetIcon preset={preset} className="size-4 shrink-0 text-(--desk-ink-2)" />
                  <span className="min-w-0 flex-1 truncate">{preset.label}</span>
                  <span className="shrink-0 text-(--desk-ink-3) text-xs tabular-nums">
                    {preset.whenLabel}
                  </span>
                </button>
              );
            })}

            <div className="my-1 border-(--desk-line-subtle) border-t" />
            <button
              type="button"
              disabled={!canTimedSnooze}
              onClick={() => setCustomOpen(true)}
              className={cn(
                "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-[16px] px-3 py-2 text-left text-sm transition-colors",
                !canTimedSnooze
                  ? "cursor-not-allowed text-(--desk-ink-3) opacity-60"
                  : "text-(--desk-ink) hover:bg-(--desk-subtle) active:bg-(--desk-subtle)",
              )}
            >
              <SlidersHorizontalIcon className="size-4 shrink-0 text-(--desk-ink-2)" />
              <span className="min-w-0 flex-1 truncate">Інший час…</span>
              <span className="shrink-0 text-(--desk-ink-3) text-xs">дата / тривалість</span>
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
            <span className="desk-pill mr-1">
              <ClockIcon className="size-3" />
              {wakeLabel}
            </span>
          ) : null}
          <DeskButton variant="ghost" size="xs" disabled={disabled} onClick={onUnsnooze}>
            <ArchiveRestoreIcon className="size-3.5" />
            Повернути <DeskKbd>⌫</DeskKbd>
          </DeskButton>
          <DeskButton
            ref={triggerRef}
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
          ref={triggerRef}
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
            className="desk-pop absolute top-full right-0 z-50 mt-1.5 w-68 rounded-(--desk-r-panel) border border-(--desk-line) bg-(--desk-raised) p-1 text-(--desk-ink) shadow-(--desk-shadow-raised)"
          >
            {!canTimedSnooze ? (
              <p className="px-2.5 py-1.5 text-(--desk-ink-2) text-xs leading-snug">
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
                    "flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-[16px] px-2.5 py-1 text-left text-(length:--desk-text-ui) transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--desk-focus) focus-visible:ring-inset pointer-coarse:min-h-11",
                    itemDisabled
                      ? "cursor-not-allowed text-(--desk-ink-3) opacity-60"
                      : "text-(--desk-ink) hover:bg-(--desk-subtle) focus:bg-(--desk-subtle)",
                  )}
                >
                  <PresetIcon preset={preset} className="size-4 shrink-0 text-(--desk-ink-2)" />
                  <span className="min-w-0 flex-1 truncate">{preset.label}</span>
                  <span className="shrink-0 text-(--desk-ink-3) text-xs tabular-nums">
                    {preset.whenLabel}
                  </span>
                </button>
              );
            })}
            <div className="my-1 border-(--desk-line-subtle) border-t" />
            <button
              type="button"
              role="menuitem"
              disabled={!canTimedSnooze}
              onClick={() => setCustomOpen(true)}
              className={cn(
                "flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-[16px] px-2.5 py-1 text-left text-(length:--desk-text-ui) transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--desk-focus) focus-visible:ring-inset pointer-coarse:min-h-11",
                !canTimedSnooze
                  ? "cursor-not-allowed text-(--desk-ink-3) opacity-60"
                  : "text-(--desk-ink) hover:bg-(--desk-subtle) focus:bg-(--desk-subtle)",
              )}
            >
              <SlidersHorizontalIcon className="size-4 shrink-0 text-(--desk-ink-2)" />
              <span className="min-w-0 flex-1 truncate">Інший час…</span>
              <span className="shrink-0 text-(--desk-ink-3) text-xs">деталі</span>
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
