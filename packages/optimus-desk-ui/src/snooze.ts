// oxlint-disable effecttsgo/global-date -- UI snooze presets use local calendar boundaries and Intl labels.

/** A wake so far out it never comes; matches T3's `INDEFINITE_SNOOZE_UNTIL`. */
export const INDEFINITE_SNOOZE_UNTIL = "9999-12-31T23:59:59.000Z";

export type DeskSnoozePresetDay =
  | "today"
  | "tomorrow"
  | "monday"
  | "tuesday"
  | "wednesday"
  | "thursday"
  | "friday"
  | "saturday"
  | "sunday";

export type DeskSnoozePresetSetting =
  | { readonly kind: "after"; readonly minutes: number }
  | { readonly kind: "at"; readonly day: DeskSnoozePresetDay; readonly time: string };

/** Matches T3 Code's `DEFAULT_SNOOZE_PRESETS`. */
export const DEFAULT_DESK_SNOOZE_PRESETS: readonly DeskSnoozePresetSetting[] = [
  { kind: "after", minutes: 60 },
  { kind: "after", minutes: 180 },
  { kind: "at", day: "today", time: "18:00" },
  { kind: "at", day: "tomorrow", time: "09:00" },
  { kind: "at", day: "monday", time: "09:00" },
];

export interface DeskSnoozePreset {
  readonly id: string;
  readonly label: string;
  readonly whenLabel: string;
  readonly snoozedUntil: string;
  readonly indefinite?: boolean | undefined;
}

export type DeskCustomSnoozeInput =
  | { readonly mode: "date"; readonly date: string; readonly time: string }
  | {
      readonly mode: "duration";
      readonly amount: string;
      readonly unit: "minutes" | "hours" | "days";
    };

const HOUR_MS = 60 * 60 * 1_000;

const WEEKDAY_INDEX: Readonly<Record<Exclude<DeskSnoozePresetDay, "today" | "tomorrow">, number>> =
  {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6,
  };

const WEEKDAY_UK: Readonly<Record<Exclude<DeskSnoozePresetDay, "today" | "tomorrow">, string>> = {
  sunday: "У неділю",
  monday: "У понеділок",
  tuesday: "У вівторок",
  wednesday: "У середу",
  thursday: "У четвер",
  friday: "У п'ятницю",
  saturday: "У суботу",
};

const NEXT_WEEKDAY_UK: Readonly<
  Record<Exclude<DeskSnoozePresetDay, "today" | "tomorrow">, string>
> = {
  sunday: "Наступної неділі",
  monday: "Наступного понеділка",
  tuesday: "Наступного вівторка",
  wednesday: "Наступної середи",
  thursday: "Наступного четверга",
  friday: "Наступної п'ятниці",
  saturday: "Наступної суботи",
};

const SHORT_WEEKDAYS_UK = ["Нд", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"] as const;
const SHORT_MONTHS_UK = [
  "січ",
  "лют",
  "бер",
  "кві",
  "тра",
  "чер",
  "лип",
  "сер",
  "вер",
  "жов",
  "лис",
  "гру",
] as const;

export function isIndefiniteSnooze(snoozedUntil: string): boolean {
  return Date.parse(snoozedUntil) >= Date.parse(INDEFINITE_SNOOZE_UNTIL);
}

function pluralUk(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(count);
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 19) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

function formatHm(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function snoozeDateAt(base: Date, daysAhead: number, hour: number, minute: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + daysAhead, hour, minute);
}

function nextSnoozeOccurrence(wake: Date, now: Date): Date {
  if (wake > now) return wake;
  const laterOffset = new Date(wake.getTime() + 24 * HOUR_MS).getTimezoneOffset();
  const shift = laterOffset - wake.getTimezoneOffset();
  if (shift <= 0) return wake;
  const later = new Date(wake.getTime() + shift * 60_000);
  return later.getTimezoneOffset() === laterOffset ? later : wake;
}

function snoozeDurationLabelUk(minutes: number): string {
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return `Через ${days} ${pluralUk(days, "день", "дні", "днів")}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `Через ${hours} ${pluralUk(hours, "годину", "години", "годин")}`;
  }
  return `Через ${minutes} ${pluralUk(minutes, "хвилину", "хвилини", "хвилин")}`;
}

function snoozePresetDaysAhead(
  setting: Extract<DeskSnoozePresetSetting, { kind: "at" }>,
  now: Date,
): number {
  if (setting.day === "today") return 0;
  if (setting.day === "tomorrow") return 1;
  return (WEEKDAY_INDEX[setting.day] - now.getDay() + 7) % 7 || 7;
}

function snoozePresetLabelUk(setting: DeskSnoozePresetSetting, daysAhead: number): string {
  if (setting.kind === "after") return snoozeDurationLabelUk(setting.minutes);
  if (daysAhead === 0) {
    const hour = Number(setting.time.slice(0, 2));
    return hour < 12 ? "Сьогодні зранку" : hour < 17 ? "Сьогодні вдень" : "Сьогодні ввечері";
  }
  if (daysAhead === 1) return "На завтра";
  if (setting.day === "monday") return "Наступного тижня";
  if (setting.day === "today" || setting.day === "tomorrow") return "";
  return daysAhead === 7 ? NEXT_WEEKDAY_UK[setting.day] : WEEKDAY_UK[setting.day];
}

export function deskSnoozePresetId(setting: DeskSnoozePresetSetting): string {
  return setting.kind === "after"
    ? `after:${setting.minutes}`
    : `at:${setting.day}:${setting.time}`;
}

function formatDayAndTimeUk(wake: Date, now: Date): string {
  const time = formatHm(wake);
  if (wake.toDateString() === now.toDateString()) return time;
  const weekOut = snoozeDateAt(now, 7, 0, 0);
  if (wake < weekOut) {
    return `${SHORT_WEEKDAYS_UK[wake.getDay()]} ${time}`;
  }
  const base = `${wake.getDate()} ${SHORT_MONTHS_UK[wake.getMonth()]}`;
  return wake.getFullYear() === now.getFullYear()
    ? `${base} ${time}`
    : `${base} ${wake.getFullYear()} ${time}`;
}

export function resolveDeskSnoozePreset(
  setting: DeskSnoozePresetSetting,
  now: Date,
): DeskSnoozePreset | null {
  let wake: Date;
  let daysAhead = 0;
  if (setting.kind === "after") {
    wake = new Date(now.getTime() + setting.minutes * 60_000);
  } else {
    daysAhead = snoozePresetDaysAhead(setting, now);
    wake = snoozeDateAt(
      now,
      daysAhead,
      Number(setting.time.slice(0, 2)),
      Number(setting.time.slice(3)),
    );
    wake = nextSnoozeOccurrence(wake, now);
    if (wake.getTime() <= now.getTime()) return null;
  }
  const label = snoozePresetLabelUk(setting, daysAhead);
  const labelNamesDay = setting.kind === "at" && !(daysAhead > 1 && setting.day === "monday");
  const whenLabel =
    labelNamesDay || wake.toDateString() === now.toDateString()
      ? formatHm(wake)
      : formatDayAndTimeUk(wake, now);
  return {
    id: deskSnoozePresetId(setting),
    label,
    whenLabel,
    snoozedUntil: wake.toISOString(),
  };
}

/** T3-compatible snooze presets in Ukrainian: soonest first, deduped per wake minute, plus Indefinitely. */
export function resolveDeskSnoozePresets(
  now: Date,
  presets: readonly DeskSnoozePresetSetting[] = DEFAULT_DESK_SNOOZE_PRESETS,
): readonly DeskSnoozePreset[] {
  const wakeMinute = (preset: DeskSnoozePreset) =>
    Math.floor(Date.parse(preset.snoozedUntil) / 60_000);
  const seen = new Set<number>();
  return presets
    .flatMap((setting) => resolveDeskSnoozePreset(setting, now) ?? [])
    .toSorted((a, b) => wakeMinute(a) - wakeMinute(b))
    .filter((preset) => {
      const minute = wakeMinute(preset);
      if (seen.has(minute)) return false;
      seen.add(minute);
      return true;
    })
    .concat({
      id: "indefinite",
      label: "Безкінечно",
      whenLabel: "∞",
      snoozedUntil: INDEFINITE_SNOOZE_UNTIL,
      indefinite: true,
    });
}

/**
 * Resolves a picked menu preset at click time: durations start from selection (`now`),
 * while fixed calendar times keep the shown wake and fail if it already passed.
 */
export function pickDeskSnoozePreset(
  shown: readonly DeskSnoozePreset[],
  id: string,
  now: Date = new Date(),
  presets: readonly DeskSnoozePresetSetting[] = DEFAULT_DESK_SNOOZE_PRESETS,
): DeskSnoozePreset | undefined {
  const original = shown.find((preset) => preset.id === id);
  const ahead =
    original && Date.parse(original.snoozedUntil) > now.getTime() ? original : undefined;
  const setting = presets.find(
    (candidate) => candidate.kind === "after" && deskSnoozePresetId(candidate) === id,
  );
  return (setting && resolveDeskSnoozePreset(setting, now)) ?? ahead;
}

export function localSnoozeDate(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function localSnoozeTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function resolveDeskCustomSnooze(input: DeskCustomSnoozeInput, now: Date): string | null {
  let wake: Date;
  if (input.mode === "duration") {
    const amount = Number(input.amount.trim().replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const unitMs = { minutes: 60_000, hours: HOUR_MS, days: 24 * HOUR_MS }[input.unit];
    wake = new Date(now.getTime() + amount * unitMs);
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^\d{2}:\d{2}$/.test(input.time)) return null;
    wake = new Date(`${input.date}T${input.time}:00`);
    if (localSnoozeDate(wake) !== input.date || localSnoozeTime(wake) !== input.time) return null;
    wake = nextSnoozeOccurrence(wake, now);
  }
  return Number.isFinite(wake.getTime()) && wake.getTime() > now.getTime()
    ? wake.toISOString()
    : null;
}

/** Compact wake badge for sidebar rows (`∞`, `45 хв`, `3 год`, `2 дн`). */
export function formatDeskSnoozeShort(snoozedUntil: string, nowMs: number = Date.now()): string {
  if (isIndefiniteSnooze(snoozedUntil)) return "∞";
  const wakeMs = Date.parse(snoozedUntil);
  if (Number.isNaN(wakeMs) || wakeMs <= nowMs) return "зараз";
  const minutes = Math.max(1, Math.floor(wakeMs / 60_000) - Math.floor(nowMs / 60_000));
  if (minutes < 60) return `${minutes} хв`;
  if (minutes < 24 * 60) return `${Math.ceil(minutes / 60)} год`;
  return `${Math.ceil(minutes / (24 * 60))} дн`;
}

/** Human-readable wake description for card headers and confirmation toasts. */
export function formatDeskSnoozeDetail(snoozedUntil: string, nowMs: number = Date.now()): string {
  if (isIndefiniteSnooze(snoozedUntil)) return "безкінечно";
  const wakeMs = Date.parse(snoozedUntil);
  if (Number.isNaN(wakeMs)) return "безкінечно";
  const now = new Date(nowMs);
  const wake = new Date(wakeMs);
  const time = formatHm(wake);
  if (wake.toDateString() === now.toDateString()) return `до ${time}`;
  const tomorrow = snoozeDateAt(now, 1, 0, 0);
  if (wake.toDateString() === tomorrow.toDateString()) return `до завтра ${time}`;
  return `до ${formatDayAndTimeUk(wake, now)}`;
}
