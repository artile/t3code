import { describe, expect, it } from "vite-plus/test";

import { cosmosBlockedCommand, cosmosHqFallback, describeOperatorResult } from "./operatorInput";

describe("describeOperatorResult", () => {
  it("retries only answers a retry can change", () => {
    const noted = describeOperatorResult({
      _tag: "noted",
      projectSlug: "p",
      runId: "r",
      delivered: true,
    });
    expect(noted).toMatchObject({ status: "done", retryable: false });
    const refused = (status: number) =>
      describeOperatorResult({ _tag: "refused", status, refusal: "x", reason: "Because" });
    expect(refused(400)).toEqual({ status: "failed", message: "Because", retryable: false });
    expect(refused(403).retryable).toBe(false);
    expect(refused(0).retryable).toBe(false);
    expect(refused(404).retryable).toBe(true);
    expect(refused(409).retryable).toBe(true);
    expect(describeOperatorResult({ _tag: "unreachable", reason: "down" }).retryable).toBe(true);
  });
});

describe("cosmosBlockedCommand", () => {
  it("blocks /compact and /resume as the first word only", () => {
    expect(cosmosBlockedCommand("/compact")).toBe("compact");
    expect(cosmosBlockedCommand("  /COMPACT keep the plan ")).toBe("compact");
    expect(cosmosBlockedCommand("/resume")).toBe("resume");
    expect(cosmosBlockedCommand("Please /compact later")).toBeNull();
    expect(cosmosBlockedCommand("/compactly")).toBeNull();
  });
});

describe("cosmosHqFallback", () => {
  const config = {
    hqUrl: "https://hq.example.com",
    decisionsUrl: "https://hq.example.com/?tab=decisions",
    bindings: [],
  };
  it("sends note and Stop to HQ only for a host whose console is borrowed", () => {
    expect(cosmosHqFallback({ config, borrowed: true })).toBe("https://hq.example.com");
    expect(cosmosHqFallback({ config, borrowed: false })).toBeNull();
    expect(cosmosHqFallback(undefined)).toBeNull();
  });
});
