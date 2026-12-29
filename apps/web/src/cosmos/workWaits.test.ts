import { describe, expect, it } from "vite-plus/test";

import { clockOf, timingText, withSchedule, type WorkTiming } from "./workWaits";

const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

describe("the time of a thread at work", () => {
  it("always says what it means", () => {
    const clock = (minutes: number) => clockOf(at(minutes), NOW);
    const texts = (
      [
        [{ type: "running", since: at(-72) }, "працює 1 год"],
        [{ type: "waiting", since: at(-12) }, "чекає 12 хв"],
        [{ type: "answered", since: at(-3) }, "3 хв тому"],
        [{ type: "back", at: at(30) }, `до ${clock(30)}`],
        [{ type: "back", at: at(-1) }, "спізнюється"],
        [{ type: "check", at: at(5) }, `перевірка о ${clock(5)}`],
        [{ type: "check", at: at(-1) }, "T3 перевіряє"],
        [{ type: "stalled", retryAt: null }, "застрягло"],
        [{ type: "stalled", retryAt: at(60) }, `застрягло, знову о ${clock(60)}`],
      ] satisfies Array<[WorkTiming, string]>
    ).map(([timing, text]) => [timingText(timing, NOW), text]);
    for (const [said, expected] of texts) expect(said).toBe(expected);
    expect(clock(30)).toMatch(/^\d{2}:\d{2}$/u);
    expect(clock(48 * 60)).toMatch(/30.*\d{2}:\d{2}$/u);
  });

  it("takes the thread's own schedule when that runs before", () => {
    const task = (threadId: string, minutes: number, enabled = true) => ({
      threadId: threadId as never,
      enabled,
      nextRunAt: at(minutes),
    });
    const tasks = [task("t", 20), task("t", 10), task("t", 1, false), task("other", 2)];
    const read = (timing: WorkTiming) => withSchedule({ threadId: "t", timing }, tasks);
    expect(read({ type: "back", at: at(30) })).toEqual({ type: "schedule", at: at(10) });
    expect(read({ type: "waiting", since: at(-5) })).toEqual({ type: "schedule", at: at(10) });
    expect(read({ type: "check", at: at(5) })).toEqual({ type: "check", at: at(5) });
    expect(read({ type: "stalled", retryAt: at(60) }).type).toBe("stalled");
  });
});
