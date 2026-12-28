import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { describe, expect, it } from "vite-plus/test";
import { buildSidebarUsageMeterRows } from "./sidebarUsageMeter.logic";

const NOW = Date.parse("2026-12-28T15:00:00Z");

function makePresentations(): LimitPresentations {
  const envId = EnvironmentId.make("macmax");
  const fresh = "2026-12-28T14:55:00Z";
  const stale = "2026-12-28T10:55:00Z"; // 4h+ old
  return new Map([
    [
      envId,
      {
        entry: { target: { label: "macmax" } },
        serverConfig: {
          providers: [
            {
              instanceId: ProviderInstanceId.make("antigravity"),
              driver: ProviderDriverKind.make("antigravity"),
              status: "ready",
              enabled: true,
              installed: true,
              version: null,
              auth: { status: "authenticated", email: "tao@example.com" },
              checkedAt: stale,
              models: [],
              slashCommands: [],
              skills: [],
              supportsMcp: false,
              supportsPlanMode: false,
              supportsSessionFork: false,
              supportsSubagents: false,
              supportsThinking: false,
              supportsEffort: false,
              supportsFastMode: false,
              supportsContextCompaction: false,
              supportsFileAttachments: false,
              supportsImageAttachments: false,
              supportsStructuredOutput: false,
              supportsThreadTitleGeneration: false,
              supportsUndo: false,
              usageLimits: {
                checkedAt: stale,
                windows: [
                  {
                    id: "gemini-weekly",
                    kind: "weekly",
                    label: "Weekly",
                    usedPercent: 24,
                    resetsAt: "2026-12-31T15:00:00Z",
                    windowDurationMins: 10080,
                  },
                ],
              },
            },
          ],
          usageLimitSources: [
            {
              id: UsageLimitSourceId.make("cliproxy"),
              kind: "cliproxy",
              label: "CLIProxyAPI",
              checkedAt: fresh,
              accounts: [
                {
                  id: "codex-prolite.json",
                  driver: ProviderDriverKind.make("codex"),
                  email: "info@fridmanproperties.com",
                  plan: "ChatGPT Pro 100 Subscription",
                  usageLimits: {
                    checkedAt: fresh,
                    windows: [
                      {
                        id: "primary",
                        kind: "session",
                        label: "5h",
                        usedPercent: 18,
                        resetsAt: "2026-12-28T19:00:00Z",
                        windowDurationMins: 300,
                      },
                      {
                        id: "secondary",
                        kind: "weekly",
                        label: "Weekly",
                        // 71% left, 6d left (86% time left) -> spending fast (lagDelta = -15)
                        usedPercent: 29,
                        resetsAt: "2027-01-03T15:00:00Z",
                        windowDurationMins: 10080,
                      },
                    ],
                  },
                },
                {
                  id: "claude-main.json",
                  driver: ProviderDriverKind.make("claudeAgent"),
                  email: "info@myremotely.ai",
                  plan: "Claude Subscription",
                  usageLimits: {
                    checkedAt: fresh,
                    windows: [
                      {
                        id: "five_hour",
                        kind: "session",
                        label: "5h",
                        usedPercent: 10,
                        resetsAt: "2026-12-28T17:00:00Z",
                        windowDurationMins: 300,
                      },
                      {
                        id: "seven_day",
                        kind: "weekly",
                        label: "Weekly",
                        // 76% left, 3d left (43% time left) -> lagging behind pace (+33)
                        usedPercent: 24,
                        resetsAt: "2026-12-31T15:00:00Z",
                        windowDurationMins: 10080,
                      },
                    ],
                  },
                },
                {
                  id: "fireworks:fireworks-nexus:taraskin",
                  driver: ProviderDriverKind.make("fireworks"),
                  email: "taras@myremotely.ai",
                  plan: "Fireworks Nexus",
                  usageLimits: {
                    checkedAt: fresh,
                    windows: [
                      {
                        id: "rolling_window",
                        kind: "session",
                        label: "5h",
                        usedPercent: 8,
                        resetsAt: "2026-12-28T16:30:00Z",
                        windowDurationMins: 300,
                      },
                      {
                        id: "monthly",
                        kind: "monthly",
                        label: "Monthly",
                        // 98% left, 20d left of 31d (65% time left) -> +33? Make it 28d left (90% time left -> +8)
                        usedPercent: 2,
                        resetsAt: "2027-01-25T15:00:00Z",
                        windowDurationMins: 44640,
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      },
    ],
  ]);
}

describe("sidebarUsageMeter.logic", () => {
  it("builds 4 provider rows sorted with the most lagging fresh provider first and stale last", () => {
    const rows = buildSidebarUsageMeterRows({
      presentations: makePresentations(),
      now: NOW,
      showUsed: false,
      mode: "long",
    });

    expect(rows.map((row) => String(row.driver))).toEqual([
      "claudeAgent",
      "fireworks",
      "codex",
      "antigravity",
    ]);

    const [claude, fireworks, codex, antigravity] = rows;
    expect(claude).toMatchObject({
      label: "Claude",
      windowCode: "W",
      remainingPercent: 76,
      pace: "under",
      highlightLagging: true,
      isStale: false,
    });
    expect(claude!.lagDelta).toBeGreaterThan(25);
    expect(claude!.paceTickPercent).toBe(43);

    expect(fireworks).toMatchObject({
      label: "Fireworks",
      sublabel: "nexus",
      windowCode: "M",
      remainingPercent: 98,
      pace: "under",
      highlightLagging: false,
    });

    expect(codex).toMatchObject({
      label: "Codex",
      sublabel: "prolite",
      windowCode: "W",
      remainingPercent: 71,
      pace: "ahead",
      highlightLagging: false,
    });
    expect(codex!.lagDelta).toBeLessThan(-10);

    expect(antigravity).toMatchObject({
      label: "Antigravity",
      windowCode: "W",
      remainingPercent: 76,
      isStale: true,
      highlightLagging: false,
    });
    expect(antigravity!.staleAgeMs).toBeGreaterThan(3 * 3_600_000);
  });

  it("switches to 5h session windows in short mode and re-sorts by 5h lag", () => {
    const rows = buildSidebarUsageMeterRows({
      presentations: makePresentations(),
      now: NOW,
      showUsed: false,
      mode: "short",
    });

    expect(rows.slice(0, 3).map((row) => row.windowCode)).toEqual(["5h", "5h", "5h"]);
    // Fireworks 5h has 92% left with only 1.5h (30%) time left -> +62 lag -> #1!
    expect(String(rows[0]!.driver)).toBe("fireworks");
    expect(rows[0]!.highlightLagging).toBe(true);
  });
});
