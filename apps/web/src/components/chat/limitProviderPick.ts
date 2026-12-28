/** Fork: the limits panel asks the open chat to continue with another provider. */
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";

import {
  getAppModelOptionsForInstance,
  resolveAppModelSelectionForInstance,
} from "../../modelSelection";
import { deriveProviderInstanceEntries } from "../../providerInstances";

/** The chat on screen claims the event with preventDefault. */
export const PICK_LIMIT_PROVIDER_EVENT = "t3-fork:pick-limit-provider";

export interface LimitProviderPick {
  readonly driver: ServerProvider["driver"];
  readonly label: string;
  /** Set when the limit belongs to a hub key and not to a provider: the models that spend it. */
  readonly routedModels: ReadonlyArray<string> | null;
}

/** Returns false when no chat is open to take the pick. */
export function requestLimitProviderPick(pick: LimitProviderPick): boolean {
  const event = new CustomEvent<LimitProviderPick>(PICK_LIMIT_PROVIDER_EVENT, {
    detail: pick,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/** `proxy/deepseek-v4` spends the limit of the hub model `deepseek-v4`. */
const hubModelId = (slug: string) => slug.slice(slug.lastIndexOf("/") + 1);

/**
 * The model to continue with: the one in use when it already spends this limit, then the last
 * one picked, then a favorite, then the provider's default. Null when nothing can spend it.
 */
export function resolveLimitProviderPick(
  pick: LimitProviderPick,
  context: {
    readonly current: ModelSelection;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly settings: UnifiedSettings;
    readonly stickyByInstance: Partial<Record<ProviderInstanceId, ModelSelection>>;
    readonly stickyActiveInstance: ProviderInstanceId | null;
  },
): { readonly instanceId: ProviderInstanceId; readonly model: string } | null {
  const { current, providers, settings, stickyByInstance, stickyActiveInstance } = context;
  const routed = pick.routedModels === null ? null : new Set(pick.routedModels);
  const candidates = deriveProviderInstanceEntries(providers)
    .filter(
      (entry) =>
        entry.enabled &&
        entry.installed &&
        entry.isAvailable &&
        (routed !== null || entry.driverKind === pick.driver),
    )
    .map((entry) => ({
      instanceId: entry.instanceId,
      models: getAppModelOptionsForInstance(settings, entry)
        .map((option) => option.slug)
        .filter((slug) => routed === null || routed.has(hubModelId(slug))),
    }))
    .filter((entry) => entry.models.length > 0)
    // The instance used last goes first, so its model wins between two logins of one provider.
    .toSorted(
      (left, right) =>
        Number(right.instanceId === stickyActiveInstance) -
        Number(left.instanceId === stickyActiveInstance),
    );

  const inUse = candidates.find((entry) => entry.instanceId === current.instanceId);
  if (inUse && (routed === null || inUse.models.includes(current.model))) {
    return { instanceId: current.instanceId, model: current.model };
  }
  for (const { instanceId, models } of candidates) {
    const model = stickyByInstance[instanceId]?.model;
    if (model !== undefined && models.includes(model)) return { instanceId, model };
  }
  for (const { instanceId, models } of candidates) {
    const favorite = settings.favorites.find(
      (entry) => entry.provider === instanceId && models.includes(entry.model),
    );
    if (favorite) return { instanceId, model: favorite.model };
  }
  const first = candidates[0];
  if (!first) return null;
  const model =
    routed === null
      ? resolveAppModelSelectionForInstance(first.instanceId, settings, providers, null)
      : (first.models.find((slug) => slug.includes("deepseek")) ?? first.models[0]);
  return model ? { instanceId: first.instanceId, model } : null;
}
