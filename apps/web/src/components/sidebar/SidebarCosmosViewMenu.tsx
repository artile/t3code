import { useAtomValue } from "@effect/atom-react";
import type { CosmosViewFilter, CosmosViewSettings } from "@t3tools/contracts/cosmosConsole";
import { useGT } from "gt-react";
import { ListFilterIcon } from "lucide-react";

import { cosmosConsoleAtom } from "~/cosmos/cosmosConsole";
import { cosmosViewAtom, cosmosViewOverrideAtom } from "~/cosmos/cosmosView";
import { sparkPublicKeyHex } from "~/cosmos/sparkSignature";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/menu";

const filterValue = (filter: CosmosViewFilter) =>
  filter.kind === "all"
    ? "all"
    : filter.kind === "organization"
      ? `organization:${filter.id}`
      : `project:${filter.slug}`;

function parseFilter(value: string): CosmosViewFilter {
  if (value.startsWith("organization:")) {
    return { kind: "organization", id: value.slice("organization:".length) };
  }
  if (value.startsWith("project:"))
    return { kind: "project", slug: value.slice("project:".length) };
  return { kind: "all" };
}

/**
 * Fork: filter and grouping of the CosmOS category. A change applies at once; the host saves it
 * for this T3 user, so it comes back after a restart and on other devices of the same user.
 */
export function SidebarCosmosViewMenu() {
  const gt = useGT();
  const console = useAtomValue(cosmosConsoleAtom);
  const view = useAtomValue(cosmosViewAtom);
  const saveView = useAtomCommand(serverEnvironment.cosmosSetView, {
    label: "cosmos view save",
    reportFailure: false,
  });
  if (console === null) return null;
  const organizations = console.config.organizations ?? [];
  const projects = console.config.projects ?? [];
  const apply = (next: CosmosViewSettings) => {
    appAtomRegistry.set(cosmosViewOverrideAtom, next);
    void saveView({ environmentId: console.environmentId, input: next });
  };
  // The operator binds this key to their Actor in HQ (BindActorPublicKey) once per browser.
  const copySparkPublicKey = async () => {
    try {
      await navigator.clipboard.writeText(await sparkPublicKeyHex());
      toastManager.add({
        type: "success",
        title: gt`Spark public key copied`,
        description: gt`Bind it to your Actor in HQ before you send input from this browser.`,
      });
    } catch {
      toastManager.add({ type: "error", title: gt`This browser cannot make an Ed25519 key.` });
    }
  };
  return (
    <CosmosViewMenu
      organizations={organizations}
      projects={projects}
      view={view}
      onChange={apply}
      onCopySparkPublicKey={() => void copySparkPublicKey()}
    />
  );
}

/** The menu itself, without state: the console's lists, the current view and its callbacks. */
export function CosmosViewMenu(props: {
  readonly organizations: readonly { readonly id: string }[];
  readonly projects: readonly { readonly slug: string; readonly organization: string }[];
  readonly view: CosmosViewSettings;
  readonly onChange: (next: CosmosViewSettings) => void;
  readonly onCopySparkPublicKey: () => void;
}) {
  const gt = useGT();
  const { organizations, projects, view, onChange: apply } = props;
  const filtered = view.filter.kind !== "all" || view.grouping !== "none";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button size="icon-xs" variant={filtered ? "ghost" : "ghost-muted"} />}
        aria-label={gt`CosmOS view`}
        data-testid="sidebar-cosmos-view-menu"
      >
        <ListFilterIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{gt`Show`}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={filterValue(view.filter)}
            onValueChange={(value: string) => apply({ ...view, filter: parseFilter(value) })}
          >
            <DropdownMenuRadioItem value="all" closeOnClick>
              {gt`All`}
            </DropdownMenuRadioItem>
            {organizations.map((organization) => (
              <DropdownMenuRadioItem
                key={organization.id}
                value={`organization:${organization.id}`}
                closeOnClick
              >
                {organization.id}
              </DropdownMenuRadioItem>
            ))}
            {projects.map((project) => (
              <DropdownMenuRadioItem
                key={project.slug}
                value={`project:${project.slug}`}
                closeOnClick
              >
                <span className="ps-3">
                  {project.organization} / {project.slug}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{gt`Group`}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={view.grouping}
            onValueChange={(value: string) =>
              apply({ ...view, grouping: value === "organization-project" ? value : "none" })
            }
          >
            <DropdownMenuRadioItem value="none" closeOnClick>
              {gt`No grouping`}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="organization-project" closeOnClick>
              {gt`Organization › Project`}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={props.onCopySparkPublicKey}>
          {gt`Copy Spark public key`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
