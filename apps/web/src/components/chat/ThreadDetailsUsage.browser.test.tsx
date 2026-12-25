import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  UsageLimitSourceAccount,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- fork test written before this rule; isolates one browser module.
vi.mock("../../hooks/useNowMinute", () => ({ useNowMinute: () => "2026-11-12T12:00" }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- fork test written before this rule; isolates one browser module.
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePrimarySettings: (() => "24h") as never,
}));
// The panel reads the environment's providers from server state; each test sets them here.
const state = vi.hoisted(() => ({ providers: null as unknown }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- fork test written before this rule; isolates one browser module.
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
    },
  };
});

const checkedAt = "2026-11-12T12:00:00Z";
const weekly = {
  id: "weekly",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 35,
  resetsAt: "2026-11-14T00:00:00Z",
} as const;

function provider(driver: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
  };
}

function sources(
  accounts: readonly UsageLimitSourceAccount[],
  error?: string,
): UsageLimitSourceSnapshots {
  return [
    {
      id: UsageLimitSourceId.make("proxy"),
      kind: "cliproxy",
      label: "CLIProxyAPI",
      checkedAt,
      accounts,
      ...(error ? { error } : {}),
    },
  ];
}

it.each(["codex", "claudeAgent"])(
  "shows both %s proxy accounts and their reset beside each name",
  async (driver) => {
    const selected = provider(driver);
    state.providers = Atom.make([selected]);
    const secondWindow =
      driver === "codex"
        ? { ...weekly, id: "session", kind: "session" as const, label: "Session", usedPercent: 12 }
        : { ...weekly, id: "fable", label: "Weekly · Fable", usedPercent: 12 };
    await using screen = await render(
      <ThreadDetailsUsage
        environmentId={EnvironmentId.make("environment-local")}
        providerInstanceId={selected.instanceId}
        model={null}
        cwd={null}
        sources={sources(
          ["first", "second"].map((name) => ({
            id: `${name}.json`,
            driver: selected.driver,
            email: `${name}@example.com`,
            usageLimits: { checkedAt, windows: [weekly, secondWindow] },
          })),
        )}
      />,
    );
    await expect.element(screen.getByText("first", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("second", { exact: true })).toBeVisible();
    expect(
      screen.container.querySelector('[aria-label="first@example.com"]')?.textContent,
    ).toContain("1.5d");
    expect(
      screen.container.querySelector('[aria-label="second@example.com"]')?.textContent,
    ).toContain("1.5d");
    expect(screen.container.querySelectorAll('[aria-label="Weekly: 65% left"]')).toHaveLength(2);
    expect(
      screen.container.querySelectorAll(
        `[aria-label="${driver === "codex" ? "Session" : "Fable"}: 88% left"]`,
      ),
    ).toHaveLength(2);
  },
);

it("keeps an unreadable proxy account visible without quota bars", async () => {
  const selected = provider("codex");
  state.providers = Atom.make([selected]);
  await using screen = await render(
    <ThreadDetailsUsage
      environmentId={EnvironmentId.make("environment-local")}
      providerInstanceId={selected.instanceId}
      model={null}
      cwd={null}
      sources={sources([
        {
          id: "signed-out.json",
          driver: selected.driver,
          email: "lost@example.com",
          usageLimits: {
            checkedAt,
            windows: [],
            unavailable: {
              reason: "probeFailed",
              message: "The hub could not read this account's usage.",
            },
          },
        },
        {
          id: "healthy.json",
          driver: selected.driver,
          email: "healthy@example.com",
          usageLimits: { checkedAt, windows: [weekly] },
        },
      ])}
    />,
  );
  await expect.element(screen.getByText("lost", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("healthy", { exact: true })).toBeVisible();
  expect(screen.container.querySelectorAll('[aria-label="Weekly: 65% left"]')).toHaveLength(1);
});

it("shows a hub failure even when it returns no accounts", async () => {
  const selected = provider("codex");
  state.providers = Atom.make([selected]);
  await using screen = await render(
    <ThreadDetailsUsage
      environmentId={EnvironmentId.make("environment-local")}
      providerInstanceId={selected.instanceId}
      model={null}
      cwd={null}
      sources={sources([], "CLIProxyAPI authorization failed. Update the management key.")}
    />,
  );
  await expect.element(screen.getByText("CLIProxyAPI", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Unavailable", { exact: true })).toBeVisible();
});
