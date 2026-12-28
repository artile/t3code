import { assert, describe, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";

import { makeRun } from "../../testkit/PersistenceFixtures.ts";
import { fallbackMessageId, modelFallbackStep } from "./modelFallback.ts";

const START = Date.parse("2026-12-28T12:00:00.000Z");
const MINUTE = 60_000;
const model = (id: string) => ({ instanceId: ProviderInstanceId.make(id), model: `${id}-model` });
const provider = (id: string, patch = {}) =>
  ({
    instanceId: ProviderInstanceId.make(id),
    driver: id,
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: [],
    ...patch,
  }) as unknown as ServerProvider;
const PROVIDERS = [provider("a"), provider("b"), provider("c")];

/** Failed runs in order; each one after the first was started by the fallback. */
const failedRuns = (
  steps: ReadonlyArray<{ readonly on: string; readonly minutes?: number }>,
): ReadonlyArray<OrchestrationV2Run> =>
  steps.map(({ on, minutes = 0 }, index) => {
    const startedAt = DateTime.makeUnsafe(START + index * 60 * MINUTE);
    const run = makeRun(ThreadId.make("thread:x"), RunId.make(`run:${index}`), startedAt, {
      ordinal: index + 1,
      status: "failed",
      modelSelection: model(on),
      startedAt,
      completedAt: DateTime.add(startedAt, { minutes }),
    });
    return index === 0
      ? run
      : { ...run, userMessageId: fallbackMessageId(RunId.make(`run:${index - 1}`)) };
  });

const step = (
  runs: ReadonlyArray<OrchestrationV2Run>,
  failureClass: "usage_limit" | "transport_error" | "permission_error" = "usage_limit",
  options: {
    readonly providers?: ReadonlyArray<ServerProvider>;
    readonly chains?: Parameters<typeof modelFallbackStep>[0]["chains"];
    readonly code?: string;
  } = {},
) => {
  const result = modelFallbackStep({
    failed: runs.at(-1)!,
    runs,
    failure: {
      class: failureClass,
      message: "failed",
      code: options.code ?? null,
      retryable: null,
    },
    chains: options.chains ?? [{ primary: model("a"), fallbacks: [model("b"), model("c")] }],
    providers: options.providers ?? PROVIDERS,
    isInstanceEnabled: () => true,
    nowMs: START,
  });
  return result.type === "switch" ? result.to.instanceId : result.type;
};

describe("modelFallbackStep", () => {
  it("walks the list of the model the user chose, once", () => {
    assert.equal(step(failedRuns([{ on: "a" }])), "b");
    assert.equal(step(failedRuns([{ on: "a" }, { on: "b" }])), "c");
    assert.equal(step(failedRuns([{ on: "a" }, { on: "b" }, { on: "c" }])), "none");
  });

  it("tries an outage once more on each model", () => {
    assert.equal(step(failedRuns([{ on: "a" }]), "transport_error"), "retry");
    assert.equal(step(failedRuns([{ on: "a" }, { on: "a" }]), "transport_error"), "b");
    assert.equal(
      step(failedRuns([{ on: "a" }, { on: "a" }, { on: "b" }]), "transport_error"),
      "retry",
    );
  });

  it("starts the count again after a turn that worked for long", () => {
    assert.equal(
      step(failedRuns([{ on: "a" }, { on: "a", minutes: 30 }]), "transport_error"),
      "retry",
    );
  });

  it("skips a provider that is signed out, off or out of usage", () => {
    for (const patch of [
      { auth: { status: "unauthenticated" } },
      { enabled: false },
      {
        usageLimits: {
          checkedAt: "2026-12-28T12:00:00.000Z",
          windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 100 }],
        },
      },
    ])
      assert.equal(
        step(failedRuns([{ on: "a" }]), "usage_limit", {
          providers: [provider("a"), provider("b", patch), provider("c")],
        }),
        "c",
      );
  });

  it("leaves a model without a list, a refusal and a full memory alone", () => {
    assert.equal(step(failedRuns([{ on: "c" }])), "none");
    assert.equal(step(failedRuns([{ on: "a" }]), "permission_error"), "none");
    assert.equal(step(failedRuns([{ on: "a" }]), "transport_error", { code: "oom_kill" }), "none");
  });
});
