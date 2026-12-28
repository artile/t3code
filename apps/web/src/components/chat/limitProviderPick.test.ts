import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { resolveLimitProviderPick } from "./limitProviderPick";

const provider = (id: string, models: ReadonlyArray<string>, patch = {}): ServerProvider =>
  ({
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(id),
    enabled: true,
    installed: true,
    status: "ready",
    version: null,
    auth: { status: "authenticated" },
    checkedAt: "2026-12-28T15:00:00Z",
    models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    ...patch,
  }) as unknown as ServerProvider;

const providers = [
  provider("claudeAgent", ["claude-opus-5-6", "claude-sonnet-5-5"]),
  provider("codex", ["gpt-6.1-sol", "gpt-6-luna"]),
  provider("opencode", [
    "opencode/union-alpha",
    "proxy/glm-5p4",
    "proxy/deepseek-v4p1-flash-1214",
    "proxy/deepseek-v4p1-flash-1214-ultrafast",
  ]),
];
const selection = (id: string, model: string) => ({
  instanceId: ProviderInstanceId.make(id),
  model,
});
const pick = (driver: string, routedModels: ReadonlyArray<string> | null = null) => ({
  driver: ProviderDriverKind.make(driver),
  label: driver,
  routedModels,
});
const context = {
  current: selection("claudeAgent", "claude-opus-5-6"),
  providers,
  settings: DEFAULT_UNIFIED_SETTINGS,
  stickyByInstance: {},
  stickyActiveInstance: null,
};
const NEXUS = ["glm-5p4", "deepseek-v4p1-flash-1214", "deepseek-v4p1-flash-1214-ultrafast"];

describe("limit provider pick", () => {
  it("takes the last model picked for the provider", () => {
    expect(
      resolveLimitProviderPick(pick("codex"), {
        ...context,
        stickyByInstance: {
          [ProviderInstanceId.make("codex")]: selection("codex", "gpt-6-luna"),
        },
      }),
    ).toEqual(selection("codex", "gpt-6-luna"));
  });

  it("keeps the model in use when it already spends this limit", () => {
    expect(
      resolveLimitProviderPick(pick("claudeAgent"), {
        ...context,
        stickyByInstance: {
          [ProviderInstanceId.make("claudeAgent")]: selection("claudeAgent", "claude-sonnet-5-5"),
        },
      }),
    ).toEqual(context.current);
  });

  it("falls back to a favorite, then to the first model", () => {
    const favorites = [
      { provider: ProviderInstanceId.make("codex"), model: "gpt-6-luna" },
    ] as const;
    expect(
      resolveLimitProviderPick(pick("codex"), {
        ...context,
        settings: { ...DEFAULT_UNIFIED_SETTINGS, favorites },
      })?.model,
    ).toBe("gpt-6-luna");
    expect(resolveLimitProviderPick(pick("codex"), context)?.model).toBe("gpt-6.1-sol");
  });

  it("finds the models that spend a hub key, DeepSeek first", () => {
    const nexus = pick("fireworks", NEXUS);
    expect(resolveLimitProviderPick(nexus, context)).toEqual(
      selection("opencode", "proxy/deepseek-v4p1-flash-1214"),
    );
    // The last OpenCode model runs on another key, so it does not count.
    const opencode = ProviderInstanceId.make("opencode");
    const sticky = (model: string) => ({
      ...context,
      stickyByInstance: { [opencode]: selection("opencode", model) },
    });
    expect(resolveLimitProviderPick(nexus, sticky("opencode/union-alpha"))?.model).toBe(
      "proxy/deepseek-v4p1-flash-1214",
    );
    expect(resolveLimitProviderPick(nexus, sticky("proxy/glm-5p4"))?.model).toBe("proxy/glm-5p4");
  });

  it("returns null when no enabled provider can spend the limit", () => {
    expect(resolveLimitProviderPick(pick("antigravity"), context)).toBeNull();
    expect(
      resolveLimitProviderPick(pick("codex"), {
        ...context,
        providers: [provider("codex", ["gpt-6.1-sol"], { enabled: false })],
      }),
    ).toBeNull();
  });
});
