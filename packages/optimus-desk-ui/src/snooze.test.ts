// oxlint-disable effecttsgo/global-date -- unit tests for browser local-time snooze helpers
import { describe, expect, it } from "vite-plus/test";

import {
  formatDeskSnoozeDetail,
  formatDeskSnoozeShort,
  INDEFINITE_SNOOZE_UNTIL,
  isIndefiniteSnooze,
  localSnoozeDate,
  localSnoozeTime,
  pickDeskSnoozePreset,
  resolveDeskCustomSnooze,
  resolveDeskSnoozePresets,
} from "./snooze.ts";

describe("desk snooze presets and custom resolution", () => {
  it("resolves T3 default presets in chronological order with Ukrainian labels and indefinite last", () => {
    // Tuesday 2026-12-29 10:15 local time
    const now = new Date(2026, 11, 29, 10, 15, 0, 0);
    const presets = resolveDeskSnoozePresets(now);

    expect(presets.map((p) => p.id)).toEqual([
      "after:60",
      "after:180",
      "at:today:18:00",
      "at:tomorrow:09:00",
      "at:monday:09:00",
      "indefinite",
    ]);
    expect(presets.map((p) => p.label)).toEqual([
      "Через 1 годину",
      "Через 3 години",
      "Сьогодні ввечері",
      "На завтра",
      "Наступного тижня",
      "Безкінечно",
    ]);
    expect(presets.at(-1)?.snoozedUntil).toBe(INDEFINITE_SNOOZE_UNTIL);
    expect(presets.at(-1)?.whenLabel).toBe("∞");
    expect(isIndefiniteSnooze(INDEFINITE_SNOOZE_UNTIL)).toBe(true);
    expect(isIndefiniteSnooze(presets[0]!.snoozedUntil)).toBe(false);
  });

  it("omits today's 18:00 preset once it has passed and deduplicates Sunday's Monday-9am with Tomorrow", () => {
    // Sunday 2026-12-27 19:30 local time
    const now = new Date(2026, 11, 27, 19, 30, 0, 0);
    const presets = resolveDeskSnoozePresets(now);

    expect(presets.some((p) => p.id === "at:today:18:00")).toBe(false);
    expect(presets.filter((p) => p.label === "На завтра")).toHaveLength(1);
    expect(presets.some((p) => p.id === "at:monday:09:00")).toBe(false);
  });

  it("re-resolves duration presets from click time while keeping fixed times valid only in the future", () => {
    const openedAt = new Date(2026, 11, 29, 17, 50, 0, 0);
    const shown = resolveDeskSnoozePresets(openedAt);

    const clickedLater = new Date(2026, 11, 29, 18, 5, 0, 0);
    const pickedHour = pickDeskSnoozePreset(shown, "after:60", clickedLater);
    expect(pickedHour?.snoozedUntil).toBe(new Date(2026, 11, 29, 19, 5, 0, 0).toISOString());

    // 18:00 already passed by 18:05
    expect(pickDeskSnoozePreset(shown, "at:today:18:00", clickedLater)).toBeUndefined();
    // Tomorrow 09:00 is still valid
    expect(pickDeskSnoozePreset(shown, "at:tomorrow:09:00", clickedLater)?.snoozedUntil).toBe(
      new Date(2026, 11, 30, 9, 0, 0, 0).toISOString(),
    );
  });

  it("validates custom date/time and decimal-comma duration inputs", () => {
    const now = new Date(2026, 11, 29, 14, 0, 0, 0);

    expect(resolveDeskCustomSnooze({ mode: "duration", amount: "1,5", unit: "hours" }, now)).toBe(
      new Date(2026, 11, 29, 15, 30, 0, 0).toISOString(),
    );
    expect(
      resolveDeskCustomSnooze({ mode: "duration", amount: "0", unit: "hours" }, now),
    ).toBeNull();
    expect(
      resolveDeskCustomSnooze({ mode: "duration", amount: "-2", unit: "days" }, now),
    ).toBeNull();

    // Past time on same day rejected
    expect(
      resolveDeskCustomSnooze(
        {
          mode: "date",
          date: localSnoozeDate(now),
          time: localSnoozeTime(new Date(now.getTime() - 60_000)),
        },
        now,
      ),
    ).toBeNull();
    // Rolled-over invalid calendar date rejected (Feb 31)
    expect(
      resolveDeskCustomSnooze({ mode: "date", date: "2027-02-31", time: "09:00" }, now),
    ).toBeNull();
    // Valid future date/time accepted
    expect(resolveDeskCustomSnooze({ mode: "date", date: "2026-12-30", time: "09:30" }, now)).toBe(
      new Date(2026, 11, 30, 9, 30, 0, 0).toISOString(),
    );
  });

  it("formats short and detailed Ukrainian wake labels", () => {
    const now = new Date(2026, 11, 29, 10, 0, 0, 0);
    const nowMs = now.getTime();
    expect(formatDeskSnoozeShort(INDEFINITE_SNOOZE_UNTIL, nowMs)).toBe("∞");
    expect(formatDeskSnoozeDetail(INDEFINITE_SNOOZE_UNTIL, nowMs)).toBe("безкінечно");

    const in45m = new Date(nowMs + 45 * 60_000).toISOString();
    expect(formatDeskSnoozeShort(in45m, nowMs)).toBe("45 хв");
    expect(formatDeskSnoozeDetail(in45m, nowMs)).toBe("до 10:45");

    const tomorrow9 = new Date(2026, 11, 30, 9, 0, 0, 0).toISOString();
    expect(formatDeskSnoozeShort(tomorrow9, nowMs)).toBe("23 год");
    expect(formatDeskSnoozeDetail(tomorrow9, nowMs)).toBe("до завтра 09:00");
  });
});
