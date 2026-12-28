import type { ModelFallbackMember } from "@t3tools/contracts/settings";
import { modelLine } from "@t3tools/shared/modelLines";

import type { ProviderInstanceEntry } from "../../providerInstances";

export const sameMember = (left: ModelFallbackMember, right: ModelFallbackMember) =>
  left.instanceId === right.instanceId && left.line === right.line;

/** A line outside `taken`, from a provider the group does not have yet when there is one. */
export function nextFreeMember(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  group: ReadonlyArray<ModelFallbackMember>,
  taken: ReadonlyArray<ModelFallbackMember>,
): ModelFallbackMember | null {
  const usable = entries.filter((entry) => entry.enabled && entry.isAvailable);
  const fresh = usable.filter(
    (entry) => !group.some((used) => used.instanceId === entry.instanceId),
  );
  for (const entry of [...fresh, ...usable]) {
    for (const { slug } of entry.models) {
      const member = { instanceId: entry.instanceId, line: modelLine(slug) };
      if (member.line !== "" && !taken.some((used) => sameMember(used, member))) return member;
    }
  }
  return null;
}
