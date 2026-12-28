import { describe, expect, it } from "vite-plus/test";

import { resolveModelVendor } from "./modelVendor.ts";

describe("resolveModelVendor", () => {
  it.each([
    ["claude-opus-5-5", "anthropic"],
    ["anthropic/claude-sonnet-5-5", "anthropic"],
    ["opus", "anthropic"],
    ["sonnet[1m]", "anthropic"],
    ["gpt-6-luna", "openai"],
    ["openai/gpt-5.5-codex", "openai"],
    ["o3", "openai"],
    ["o4-mini", "openai"],
    ["codex-mini-latest", "openai"],
    ["gemini-3-pro", "google"],
    ["google/gemma-4", "google"],
    ["deepseek-v4p1-flash-1214", "deepseek"],
    ["proxy/deepseek-v4p1-flash-1214", "deepseek"],
    ["DS V4.1 Flash 1214 UF", "deepseek"],
    ["grok-5", null],
    ["", null],
    ["kimi-k3", null],
  ] as const)("%s → %s", (slug, vendor) => {
    expect(resolveModelVendor(slug)).toBe(vendor);
  });

  it("reads the display name when the slug says nothing", () => {
    expect(resolveModelVendor("default", "Claude Opus 5.5")).toBe("anthropic");
  });

  it("does not read a vendor out of an unrelated word", () => {
    expect(resolveModelVendor("solo3-turbo")).toBe(null);
    expect(resolveModelVendor("photo4")).toBe(null);
  });
});
