import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { SidebarUsageMeterView } from "./SidebarUsageMeter";

const NOW = Date.parse("2026-12-28T15:00:00Z");
const FRESH = "2026-12-28T14:56:00Z";
const STALE = "2026-12-28T10:50:00Z";

function fourProviders(): LimitPresentations {
  const envId = EnvironmentId.make("macmax");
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
              checkedAt: STALE,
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
                checkedAt: STALE,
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
              checkedAt: FRESH,
              accounts: [
                {
                  id: "codex-prolite.json",
                  driver: ProviderDriverKind.make("codex"),
                  email: "info@fridmanproperties.com",
                  plan: "ChatGPT Pro 100 Subscription",
                  usageLimits: {
                    checkedAt: FRESH,
                    windows: [
                      {
                        id: "primary",
                        kind: "session",
                        label: "5h",
                        usedPercent: 20,
                        resetsAt: "2026-12-28T19:00:00Z",
                        windowDurationMins: 300,
                      },
                      {
                        id: "secondary",
                        kind: "weekly",
                        label: "Weekly",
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
                    checkedAt: FRESH,
                    windows: [
                      {
                        id: "five_hour",
                        kind: "session",
                        label: "5h",
                        usedPercent: 12,
                        resetsAt: "2026-12-28T18:00:00Z",
                        windowDurationMins: 300,
                      },
                      {
                        id: "seven_day",
                        kind: "weekly",
                        label: "Weekly",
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
                    checkedAt: FRESH,
                    windows: [
                      {
                        id: "rolling_window",
                        kind: "session",
                        label: "5h",
                        usedPercent: 4,
                        resetsAt: "2026-12-28T16:00:00Z",
                        windowDurationMins: 300,
                      },
                      {
                        id: "monthly",
                        kind: "monthly",
                        label: "Monthly",
                        usedPercent: 1,
                        resetsAt: "2027-01-26T15:00:00Z",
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

describe("SidebarUsageMeter", () => {
  it("renders all 4 donuts sorted by lag, draws pace ticks, toggles 5h, and collapses cleanly", async () => {
    localStorage.removeItem("t3code:sidebar-usage-meter:collapsed");
    localStorage.removeItem("t3code:sidebar-usage-meter:mode");
    using _cleanup = {
      [Symbol.dispose]: () => {
        localStorage.removeItem("t3code:sidebar-usage-meter:collapsed");
        localStorage.removeItem("t3code:sidebar-usage-meter:mode");
      },
    };
    const onOpenUsage = vi.fn();
    const onPick = vi.fn();
    await using screen = await render(
      <div className="w-[260px] bg-sidebar p-2">
        <textarea aria-label="composer" />
        <SidebarUsageMeterView
          presentations={fourProviders()}
          now={NOW}
          showUsed={false}
          onOpenUsage={onOpenUsage}
          onPick={onPick}
        />
      </div>,
      { router: false },
    );

    const rows = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>("[data-usage-meter-driver]"),
    );
    expect(rows.map((row) => row.dataset.usageMeterDriver)).toEqual([
      "claudeAgent",
      "fireworks",
      "codex",
      "antigravity",
    ]);
    expect(rows[0]!.dataset.usageMeterHighlight).toBe("true");
    expect(rows[0]!.textContent).toContain("Claude");
    expect(rows[0]!.textContent).toContain("повільно");
    expect(rows[0]!.textContent).toContain("76%");
    const tickLines = rows[0]!.querySelectorAll("svg line");
    expect(tickLines.length).toBe(2);
    // Pace tick endpoints stay strictly within the ring's outer radius (never poking outside).
    const circle = rows[0]!.querySelector("svg circle")!;
    const cx = Number(circle.getAttribute("cx"));
    const cy = Number(circle.getAttribute("cy"));
    const r = Number(circle.getAttribute("r"));
    const sw = Number(circle.getAttribute("stroke-width"));
    const outerLimit = r + sw / 2 + 0.01;
    const innerLimit = r - sw / 2 - 0.01;
    for (const line of tickLines) {
      const d1 = Math.hypot(
        Number(line.getAttribute("x1")) - cx,
        Number(line.getAttribute("y1")) - cy,
      );
      const d2 = Math.hypot(
        Number(line.getAttribute("x2")) - cx,
        Number(line.getAttribute("y2")) - cy,
      );
      expect(d1).toBeGreaterThanOrEqual(innerLimit);
      expect(d2).toBeLessThanOrEqual(outerLimit);
      expect(line.getAttribute("stroke-linecap")).toBe("butt");
    }
    expect(rows[2]!.textContent).toContain("Codex");
    expect(rows[2]!.textContent).toContain("prolite");
    expect(rows[2]!.textContent).toContain("швидко");
    expect(rows[2]!.querySelectorAll("svg line").length).toBe(2);
    expect(rows[3]!.textContent).toContain("Gemini");
    expect(rows[3]!.querySelectorAll("svg path").length).toBeGreaterThan(30);
    expect(rows[3]!.textContent).toContain("дані 4г тому");
    expect(rows[3]!.querySelectorAll("svg line").length).toBe(0);

    await screen.getByRole("button", { name: "Перемкнути на 5h вікна" }).click();
    const shortRows = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>("[data-usage-meter-driver]"),
    );
    expect(shortRows[0]!.dataset.usageMeterDriver).toBe("fireworks");
    expect(shortRows[0]!.textContent).toContain("5h");

    await screen.getByRole("button", { name: "Згорнути ліміти" }).click();
    expect(screen.container.querySelector('[data-sidebar-usage-meter="collapsed"]')).not.toBeNull();
    expect(screen.container.querySelectorAll("svg").length).toBeGreaterThanOrEqual(4);

    await screen.getByRole("button", { name: "Розгорнути ліміти" }).click();
    expect(screen.container.querySelector('[data-sidebar-usage-meter="expanded"]')).not.toBeNull();

    // A click opens the details in place, not the Usage page.
    const details = () =>
      screen.container.querySelector<HTMLElement>('[data-usage-meter-details="claudeAgent"]');
    await screen.getByRole("button", { name: /^Claude/ }).click();
    expect(details()?.textContent).toContain("скидання через");
    expect(details()?.textContent).toContain("Weekly");
    await screen.getByRole("button", { name: /^Claude/ }).click();
    expect(details()).toBeNull();
    expect(onOpenUsage).not.toHaveBeenCalled();

    // Fork: ⌘L closes the panel and opens it with the top row selected, also on a Ukrainian layout.
    const pressL = (key: string) => {
      const mac = navigator.platform.startsWith("Mac");
      const event = new KeyboardEvent("keydown", {
        key,
        code: "KeyL",
        metaKey: mac,
        ctrlKey: !mac,
        bubbles: true,
        cancelable: true,
      });
      (document.activeElement ?? document.body).dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    const panel = () =>
      screen.container.querySelector<HTMLElement>("[data-sidebar-usage-meter]")?.dataset
        .sidebarUsageMeter;
    const selected = () =>
      document.activeElement instanceof HTMLElement
        ? document.activeElement.dataset.usageMeterDriver
        : undefined;
    const composer = screen.getByLabelText("composer").element() as HTMLTextAreaElement;
    const order = () =>
      Array.from(
        screen.container.querySelectorAll<HTMLElement>("[data-usage-meter-driver]"),
        (row) => row.dataset.usageMeterDriver,
      );

    composer.focus();
    pressL("l");
    await expect.poll(selected).toBe("fireworks");
    pressL("д");
    await expect.poll(panel).toBe("collapsed");
    expect(document.activeElement).toBe(composer);

    pressL("l");
    await expect.poll(selected).toBe("fireworks");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(selected()).toBe(order()[2]);
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(selected()).toBe(order()[3]);
    await userEvent.keyboard("{Escape}");
    await expect.poll(panel).toBe("collapsed");
    expect(document.activeElement).toBe(composer);
    expect(onPick).not.toHaveBeenCalled();

    pressL("l");
    await expect.poll(selected).toBe("fireworks");
    await userEvent.keyboard("{ArrowDown}");
    const target = selected();
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0]![0].driver).toBe(target);
    await expect.poll(panel).toBe("collapsed");
  });
});
