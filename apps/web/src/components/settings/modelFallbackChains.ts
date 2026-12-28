import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection } from "@t3tools/shared/model";

import type { ProviderInstanceEntry } from "../../providerInstances";

/** The first model outside `taken`, one provider after another, so a new entry changes provider. */
export function nextFreeModel(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  taken: ReadonlyArray<ModelSelection>,
): ModelSelection | null {
  const usable = entries.filter((entry) => entry.enabled && entry.isAvailable);
  const fresh = usable.filter(
    (entry) => !taken.some((used) => used.instanceId === entry.instanceId),
  );
  for (const entry of [...fresh, ...usable]) {
    const model = entry.models.find(
      ({ slug }) =>
        !taken.some((used) => used.instanceId === entry.instanceId && used.model === slug),
    );
    if (model) return createModelSelection(entry.instanceId, model.slug);
  }
  return null;
}
