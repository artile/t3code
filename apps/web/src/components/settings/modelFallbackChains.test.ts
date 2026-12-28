import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { nextFreeModel } from "./modelFallbackChains";

const provider = (id: string, models: ReadonlyArray<string>) =>
  ({
    instanceId: id,
    driver: id,
    enabled: true,
    installed: true,
    models: models.map((slug) => ({ slug, name: slug })),
  }) as unknown as ServerProvider;
const pick = (id: string, model: string) => ({ instanceId: ProviderInstanceId.make(id), model });

it("a new replacement comes from another provider first, and never repeats", () => {
  const entries = deriveProviderInstanceEntries([
    provider("claudeAgent", ["opus"]),
    provider("codex", ["sol", "luna"]),
  ]);
  const opus = pick("claudeAgent", "opus");
  expect(nextFreeModel(entries, [opus])).toMatchObject(pick("codex", "sol"));
  expect(nextFreeModel(entries, [opus, pick("codex", "sol")])).toMatchObject(pick("codex", "luna"));
  expect(nextFreeModel(entries, [opus, pick("codex", "sol"), pick("codex", "luna")])).toBeNull();
});
