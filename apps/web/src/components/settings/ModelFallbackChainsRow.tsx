/** Fork: for each model, the models a thread goes on with when it fails. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ModelFallbackChain } from "@t3tools/contracts/settings";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT } from "gt-react";
import { ArrowRightIcon, PlusIcon, XIcon } from "lucide-react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { nextFreeModel } from "./modelFallbackChains";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const sameModel = (left: ModelSelection, right: ModelSelection) =>
  left.instanceId === right.instanceId && left.model === right.model;

export function ModelFallbackChainsRow({
  environmentId,
  entries,
  providers,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["modelFallbackChains"]);
  const chains = mixed ? [] : settings.modelFallbackChains;

  const save = (next: ReadonlyArray<ModelFallbackChain>) =>
    updateSettings({ modelFallbackChains: next });
  const saveChain = (index: number, chain: ModelFallbackChain) =>
    save(chains.map((current, at) => (at === index ? chain : current)));

  const picker = (
    selection: ModelSelection,
    label: string,
    taken: ReadonlyArray<ModelSelection>,
    onChange: (next: ModelSelection) => void,
  ) => {
    const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
    return (
      <>
        <ProviderModelPicker
          environmentId={environmentId}
          activeInstanceId={selection.instanceId}
          model={selection.model}
          lockedProvider={null}
          instanceEntries={entries}
          modelOptionsByInstance={getCustomModelOptionsByInstance(
            settings,
            providers,
            selection.instanceId,
            selection.model,
            { keepHiddenSelection: true },
          )}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          triggerAriaLabel={label}
          getModelDisabledReason={(instanceId, model) =>
            taken.some((used) => used.instanceId === instanceId && used.model === model)
              ? gt`Already in this list`
              : null
          }
          onInstanceModelChange={(instanceId, model) =>
            onChange(pickModelSelection(selection, instanceId, model))
          }
        />
        {entry ? (
          <TraitsPicker
            provider={entry.driverKind}
            models={entry.models}
            model={selection.model}
            modelOptions={selection.options ?? []}
            allowPromptInjectedEffort={false}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onModelOptionsChange={(options) =>
              onChange(createModelSelection(selection.instanceId, selection.model, options))
            }
          />
        ) : null}
      </>
    );
  };

  const primaries = chains.map((chain) => chain.primary);
  const newPrimary = nextFreeModel(entries, primaries);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["modelFallbackChains"]}
      mixed={mixed}
      {...searchableSetting("model-fallback-chains")}
      description={gt`When a model hits its limit, or fails twice, the thread goes on with the next model in its list and stays there.`}
      status={mixed ? gt`The lists differ. Select one environment to edit them.` : null}
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={mixed || newPrimary === null}
          onClick={() => {
            if (newPrimary === null) return;
            const next = nextFreeModel(entries, [newPrimary]);
            save([...chains, { primary: newPrimary, fallbacks: next ? [next] : [] }]);
          }}
        >
          <PlusIcon className="size-3.5" />
          <T>Add model</T>
        </Button>
      }
    >
      {chains.length === 0 ? null : (
        <ul className="mt-3 flex flex-col gap-2">
          {chains.map((chain, index) => {
            const inList = [chain.primary, ...chain.fallbacks];
            const next = nextFreeModel(entries, inList);
            return (
              <li
                key={`${chain.primary.instanceId}:${chain.primary.model}`}
                data-model-fallback-chain={chain.primary.model}
                className="flex items-start gap-2 rounded-lg border border-border/60 px-2.5 py-2"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  {picker(
                    chain.primary,
                    gt`Model`,
                    primaries.filter((primary) => !sameModel(primary, chain.primary)),
                    (primary) =>
                      saveChain(index, {
                        primary,
                        fallbacks: chain.fallbacks.filter((other) => !sameModel(other, primary)),
                      }),
                  )}
                  {chain.fallbacks.map((fallback, at) => (
                    <span
                      key={`${fallback.instanceId}:${fallback.model}`}
                      className="inline-flex min-w-0 items-center gap-1.5"
                    >
                      <ArrowRightIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      {picker(
                        fallback,
                        gt`Replacement ${{ n: at + 1 }}`,
                        inList.filter((other) => !sameModel(other, fallback)),
                        (replacement) =>
                          saveChain(index, {
                            ...chain,
                            fallbacks: chain.fallbacks.map((other, other_) =>
                              other_ === at ? replacement : other,
                            ),
                          }),
                      )}
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Remove replacement ${{ n: at + 1 }}`}
                        onClick={() =>
                          saveChain(index, {
                            ...chain,
                            fallbacks: chain.fallbacks.filter((_, other) => other !== at),
                          })
                        }
                      >
                        <XIcon className="size-3" />
                      </Button>
                    </span>
                  ))}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Add replacement`}
                    disabled={next === null}
                    onClick={() => {
                      if (next)
                        saveChain(index, { ...chain, fallbacks: [...chain.fallbacks, next] });
                    }}
                  >
                    <PlusIcon className="size-3.5" />
                  </Button>
                </div>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Remove model`}
                  onClick={() => save(chains.filter((_, other) => other !== index))}
                >
                  <XIcon className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </SettingsRow>
  );
}
