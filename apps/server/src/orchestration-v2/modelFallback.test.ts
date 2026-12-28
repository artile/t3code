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
const model = (id: string) => ({ instanceId: ProviderInstanceId.make(id), model: `${id}-model-2` });
const provider = (id: string, patch = {}) =>
  ({
    instanceId: ProviderInstanceId.make(id),
    driver: id,
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: [{ slug: `${id}-model-1` }, { slug: `${id}-model-2` }],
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
    readonly recent?: Parameters<typeof modelFallbackStep>[0]["recent"];
    readonly code?: string;
    readonly message?: string;
  } = {},
) => {
  const result = modelFallbackStep({
    failed: runs.at(-1)!,
    runs,
    failure: {
      class: failureClass,
      message: options.message ?? "failed",
      code: options.code ?? null,
      retryable: null,
    },
    groups: [
      {
        members: ["a", "b", "c"].map((id) => ({
          instanceId: ProviderInstanceId.make(id),
          line: `${id}-model`,
        })),
      },
    ],
    recent: options.recent ?? [],
    providers: options.providers ?? PROVIDERS,
    isInstanceEnabled: () => true,
    nowMs: START,
  });
  return result.type === "switch" ? result.to.model.replace(/^(.)-model-2$/, "$1") : result.type;
};

describe("modelFallbackStep", () => {
  it("goes round the group once, from the model that failed", () => {
    assert.equal(step(failedRuns([{ on: "a" }])), "b");
    assert.equal(step(failedRuns([{ on: "a" }, { on: "b" }])), "c");
    assert.equal(step(failedRuns([{ on: "a" }, { on: "b" }, { on: "c" }])), "none");
  });

  it("goes on from the start of the group after its last model", () => {
    assert.equal(step(failedRuns([{ on: "c" }])), "a");
  });

  it("steps back a version when the provider does not know the new one", () => {
    const message = "API Error: 400 unknown provider for model a-model-2";
    assert.equal(step(failedRuns([{ on: "a" }]), "transport_error", { message }), "a-model-1");
  });

  it("takes the Gemini picked last, at the effort of the model it replaces", () => {
    const gemini = { instanceId: ProviderInstanceId.make("g"), model: "gemini-4-neon" };
    const levels = {
      capabilities: {
        optionDescriptors: [
          {
            id: "thought_level",
            label: "Thinking",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "High" },
            ],
          },
        ],
      },
    };
    const failed = {
      ...failedRuns([{ on: "a" }])[0]!,
      modelSelection: { ...model("a"), options: [{ id: "effort", value: "high" }] },
    };
    const result = modelFallbackStep({
      failed,
      runs: [failed],
      failure: { class: "usage_limit", message: "limit", code: null, retryable: null },
      groups: [
        {
          members: [
            { instanceId: ProviderInstanceId.make("a"), line: "a-model" },
            { instanceId: gemini.instanceId, line: "gemini" },
          ],
        },
      ],
      providers: [
        provider("a"),
        provider("g", {
          models: [{ slug: "gemini-4-carbon" }, { slug: "gemini-4-neon", ...levels }],
        }),
      ],
      recent: [{ ...gemini, options: [{ id: "thought_level", value: "low" }] }],
      isInstanceEnabled: () => true,
      nowMs: START,
    });
    assert.deepEqual(result, {
      type: "switch",
      to: { ...gemini, options: [{ id: "thought_level", value: "high" }] },
    });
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

  it("leaves a model outside every group, a refusal and a full memory alone", () => {
    assert.equal(step(failedRuns([{ on: "x" }])), "none");
    assert.equal(step(failedRuns([{ on: "a" }]), "permission_error"), "none");
    assert.equal(step(failedRuns([{ on: "a" }]), "transport_error", { code: "oom_kill" }), "none");
  });
});
