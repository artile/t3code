import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { nextFreeMember } from "./modelFallbackGroups";

const provider = (id: string, models: ReadonlyArray<string>) =>
  ({
    instanceId: id,
    driver: id,
    enabled: true,
    installed: true,
    models: models.map((slug) => ({ slug, name: slug })),
  }) as unknown as ServerProvider;
const member = (id: string, line: string) => ({ instanceId: ProviderInstanceId.make(id), line });

it("a new member comes from another provider first, and no line repeats", () => {
  const entries = deriveProviderInstanceEntries([
    provider("claudeAgent", ["claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-6"]),
    provider("codex", ["gpt-6.3-astra"]),
  ]);
  const opus = member("claudeAgent", "claude-opus");
  const astra = member("codex", "gpt-astra");
  expect(nextFreeMember(entries, [opus], [opus])).toEqual(astra);
  expect(nextFreeMember(entries, [opus, astra], [opus, astra])).toEqual(
    member("claudeAgent", "claude-sonnet"),
  );
  expect(
    nextFreeMember(entries, [], [opus, astra, member("claudeAgent", "claude-sonnet")]),
  ).toBeNull();
});
