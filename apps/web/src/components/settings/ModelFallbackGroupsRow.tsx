/** Fork: groups of models that replace each other when one of them fails. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ModelFallbackMember } from "@t3tools/contracts/settings";
import { modelLine, modelLineName, modelsOfLine } from "@t3tools/shared/modelLines";
import { T, useGT } from "gt-react";
import { ArrowRightIcon, PlusIcon, XIcon } from "lucide-react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import { nextFreeMember, sameMember } from "./modelFallbackGroups";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

type Members = ReadonlyArray<ModelFallbackMember>;

export function ModelFallbackGroupsRow({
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
  const mixed = useScopedSettingsMixed(["modelFallbackGroups"]);
  const groups: ReadonlyArray<Members> = mixed
    ? []
    : settings.modelFallbackGroups.map((group) => group.members);
  // A model belongs to one group, so its replacement is never in doubt.
  const taken = groups.flat();

  const save = (next: ReadonlyArray<Members>) =>
    updateSettings({
      modelFallbackGroups: next
        .filter((members) => members.length > 0)
        .map((members) => ({ members })),
    });
  const saveGroup = (index: number, members: Members) =>
    save(groups.map((current, at) => (at === index ? members : current)));

  const first = nextFreeMember(entries, [], taken);
  const second = first === null ? null : nextFreeMember(entries, [first], [...taken, first]);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["modelFallbackGroups"]}
      mixed={mixed}
      {...searchableSetting("model-fallback-groups")}
      description={gt`When a model hits its limit, or fails twice, the thread goes on with the next one of its group and stays there. The newest version of each model is used.`}
      status={mixed ? gt`The groups differ. Select one environment to edit them.` : null}
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={mixed || first === null}
          onClick={() => {
            if (first) save([...groups, second ? [first, second] : [first]]);
          }}
        >
          <PlusIcon className="size-3.5" />
          <T>Add group</T>
        </Button>
      }
    >
      {groups.length === 0 ? null : (
        <ul className="mt-3 flex flex-col gap-2">
          {groups.map((members, index) => {
            const next = nextFreeMember(entries, members, taken);
            return (
              <li
                key={members.map((member) => `${member.instanceId}:${member.line}`).join()}
                data-model-fallback-group={index + 1}
                className="flex items-start gap-2 rounded-lg border border-border/60 px-2.5 py-2"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  {members.map((member, at) => {
                    const name = modelLineName(member.line);
                    const entry = entries.find(
                      ({ instanceId }) => instanceId === member.instanceId,
                    );
                    const model =
                      modelsOfLine(entry?.models.map(({ slug }) => slug) ?? [], member.line)[0] ??
                      member.line;
                    return (
                      <span
                        key={`${member.instanceId}:${member.line}`}
                        className="inline-flex min-w-0 items-center gap-1.5"
                      >
                        {at === 0 ? null : (
                          <ArrowRightIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        )}
                        <ProviderModelPicker
                          environmentId={environmentId}
                          activeInstanceId={member.instanceId}
                          model={model}
                          lockedProvider={null}
                          instanceEntries={entries}
                          modelOptionsByInstance={getCustomModelOptionsByInstance(
                            settings,
                            providers,
                            member.instanceId,
                            model,
                            { keepHiddenSelection: true },
                          )}
                          triggerLabel={name}
                          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                          triggerAriaLabel={name}
                          getModelDisabledReason={(instanceId, slug) => {
                            const picked = { instanceId, line: modelLine(slug) };
                            return !sameMember(picked, member) &&
                              taken.some((used) => sameMember(used, picked))
                              ? gt`Already in a group`
                              : null;
                          }}
                          onInstanceModelChange={(instanceId, slug) =>
                            saveGroup(
                              index,
                              members.map((other, position) =>
                                position === at ? { instanceId, line: modelLine(slug) } : other,
                              ),
                            )
                          }
                        />
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Remove ${{ name }}`}
                          onClick={() =>
                            saveGroup(
                              index,
                              members.filter((_, position) => position !== at),
                            )
                          }
                        >
                          <XIcon className="size-3" />
                        </Button>
                      </span>
                    );
                  })}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Add model to group ${{ n: index + 1 }}`}
                    disabled={next === null}
                    onClick={() => {
                      if (next) saveGroup(index, [...members, next]);
                    }}
                  >
                    <PlusIcon className="size-3.5" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </SettingsRow>
  );
}
