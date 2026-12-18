import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CosmosOrganization, CosmosProject, CosmosRole } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  BellOffIcon,
  ChevronRightIcon,
  CheckIcon,
  EyeIcon,
  HourglassIcon,
  FolderIcon,
  KeyRoundIcon,
  MinusIcon,
  ShieldIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";

import { cosmosConsoleAtom, environmentCosmosConsolesAtom } from "~/cosmos/cosmosConsole";
import { type CosmosTree, sessionsStore } from "~/cosmos/cosmosSessions";
import { useCosmosTree } from "~/cosmos/useCosmosTree";
import { type CosmosGroupResolver, cosmosGroupResolverAtom } from "~/cosmos/cosmosView";
import {
  cosmosAccess,
  cosmosLastRunAt,
  cosmosTabState,
  type CosmosTabState,
  cosmosViewAsAtom,
  groupCosmosTab,
  orderCosmosCoopList,
} from "~/cosmos/cosmosTab";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useOpenInSystemBrowser } from "~/browser/useOpenInSystemBrowser";
import { isElectron } from "~/env";
import { toastManager } from "../ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { formatRelativeTime } from "~/timestampFormat";
import { useUiStateStore } from "~/uiStateStore";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";

const threadKeyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** True when the latest Run ended after the user last opened the thread. */
export function useCosmosUnread(): (thread: EnvironmentThreadShell) => boolean {
  const visited = useUiStateStore((state) => state.threadLastVisitedAtById);
  return (thread) =>
    hasUnseenCompletion({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, visited[threadKeyOf(thread)]),
    });
}

const STATE_CLASS: Record<CosmosTabState, string> = {
  running: "bg-info/12 text-info",
  waiting: "bg-warning/14 text-warning",
  done: "bg-muted text-muted-foreground",
};

function StatePill(props: { readonly state: CosmosTabState }) {
  const gt = useGT();
  const label =
    props.state === "running" ? gt`running` : props.state === "waiting" ? gt`waiting` : gt`done`;
  return (
    <span
      data-cosmos-state={props.state}
      className={cn(
        "inline-flex h-4 shrink-0 items-center gap-1 rounded px-1 text-3xs leading-none font-medium",
        STATE_CLASS[props.state],
      )}
    >
      {props.state === "running" ? (
        <span className="size-1.5 animate-pulse rounded-full bg-current" />
      ) : null}
      {label}
    </span>
  );
}

function CosmosTabRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly isActive: boolean;
  readonly isUnread: boolean;
  readonly nowMs: number;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const { thread } = props;
  const facts = thread.source.cosmos;
  const state = cosmosTabState(thread);
  const lastRun = formatRelativeTime(cosmosLastRunAt(thread), props.nowMs);
  return (
    <li>
      <button
        type="button"
        data-testid="cosmos-tab-row"
        data-thread-id={thread.id}
        aria-current={props.isActive ? "page" : undefined}
        onClick={props.onSelect}
        className={cn(
          "group/cosmos-row flex w-full cursor-pointer items-start gap-2 rounded-md py-1.5 pr-2 pl-2 text-left hover:bg-sidebar-row-hover",
          props.isActive && "bg-sidebar-row-active",
        )}
      >
        <span className="mt-1.5 flex size-2 shrink-0 items-center justify-center">
          {props.isUnread ? (
            <span
              data-testid="cosmos-unread-dot"
              className="size-1.5 rounded-full bg-primary"
              aria-label="unread"
            />
          ) : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm",
                props.isUnread
                  ? "font-medium text-sidebar-foreground"
                  : "text-sidebar-foreground/90",
              )}
            >
              {thread.title}
            </span>
            <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums">
              {lastRun?.label}
            </span>
          </span>
          <span className="mt-0.5 flex items-center gap-1 text-2xs text-sidebar-muted-foreground">
            <span className="min-w-0 truncate">
              {facts?.role} · {facts?.project}
            </span>
            <span className="ml-auto" />
            <StatePill state={state} />
          </span>
          {state === "waiting" && facts?.waitingFor !== undefined ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    data-testid="cosmos-waiting-for"
                    className="mt-0.5 flex min-w-0 items-center gap-1 text-2xs text-warning"
                  />
                }
              >
                <HourglassIcon className="size-3 shrink-0" />
                <span className="truncate">{facts.waitingFor}</span>
              </TooltipTrigger>
              <TooltipPopup side="right">
                {gt`Waits for ${{ reason: facts.waitingFor }}`}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </span>
      </button>
    </li>
  );
}

function AccessPanel(props: {
  readonly roles: readonly CosmosRole[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly focus: string | null;
  readonly viewAs: string | null;
  readonly onViewAs: (address: string | null) => void;
}) {
  const gt = useGT();
  const access = cosmosAccess(props.roles, props.threads);
  const listed =
    props.focus === null ? access : access.filter((entry) => entry.role.address === props.focus);
  return (
    <div className="flex w-72 flex-col gap-3" data-testid="cosmos-access">
      <PopoverTitle>
        {props.focus === null ? gt`Access` : gt`Access · ${{ role: props.focus }}`}
      </PopoverTitle>
      <p className="-mt-2 text-xs text-muted-foreground">
        <T>
          A Role sees the T3 threads of its own Project and of the Roles it supervises. Nobody else.
        </T>
      </p>
      {listed.map((entry) => (
        <section key={entry.role.address} className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5">
            <UserRoundIcon className="size-3.5 text-muted-foreground" />
            <span className="text-xs font-medium">{entry.role.address}</span>
            <Button
              size="xs"
              variant={props.viewAs === entry.role.address ? "secondary" : "ghost"}
              className="ml-auto"
              onClick={() =>
                props.onViewAs(props.viewAs === entry.role.address ? null : entry.role.address)
              }
            >
              <EyeIcon />
              {props.viewAs === entry.role.address ? gt`Viewing` : gt`View as`}
            </Button>
          </div>
          <ul className="flex flex-col gap-0.5 pl-5">
            {entry.sees.map((seen) => (
              <li
                key={seen.address}
                data-sees={seen.reason}
                className={cn(
                  "flex items-center gap-1.5 text-xs",
                  seen.reason === "none" ? "text-muted-foreground/70" : "text-foreground",
                )}
              >
                {seen.reason === "none" ? (
                  <MinusIcon className="size-3" />
                ) : (
                  <CheckIcon className="size-3 text-success" />
                )}
                <span className={cn("truncate", seen.reason === "none" && "line-through")}>
                  {seen.address}
                </span>
                <span className="ml-auto shrink-0 text-muted-foreground">
                  {seen.reason === "own"
                    ? gt`own · ${{ count: seen.threadCount }}`
                    : seen.reason === "supervises"
                      ? gt`supervises · ${{ count: seen.threadCount }}`
                      : gt`no access`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function AccessButton(props: {
  readonly label: string;
  readonly className?: string;
  readonly children?: React.ReactNode;
  readonly panel: React.ComponentProps<typeof AccessPanel>;
}) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size={props.children === undefined ? "icon-xs" : "xs"}
            variant="ghost-muted"
            aria-label={props.label}
            className={props.className}
          />
        }
      >
        <ShieldIcon />
        {props.children}
      </PopoverTrigger>
      <PopoverPopup side="right" align="start" padding="compact">
        <AccessPanel {...props.panel} />
      </PopoverPopup>
    </Popover>
  );
}

/** Fork: the shelf's quiet toolbar: the Silent mark and Access (COSM-670). */
function CosmosShelfActions(props: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly roles: readonly CosmosRole[];
}) {
  const gt = useGT();
  const viewAs = useAtomValue(cosmosViewAsAtom);
  const { roles } = props;
  return (
    <span className="flex items-center">
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              aria-label={gt`Silent`}
              className="grid size-6 place-items-center text-sidebar-muted-foreground"
            />
          }
        >
          <BellOffIcon className="size-3" />
        </TooltipTrigger>
        <TooltipPopup side="right">
          <T>Runs work silently: no sound, no notification. A dot marks a Run you have not read.</T>
        </TooltipPopup>
      </Tooltip>
      {roles.length === 0 ? null : (
        <AccessButton
          label={gt`Access`}
          panel={{
            roles,
            threads: props.threads,
            viewAs,
            onViewAs: setCosmosViewAs,
            focus: null,
          }}
        />
      )}
    </span>
  );
}

const setCosmosViewAs = (address: string | null) => appAtomRegistry.set(cosmosViewAsAtom, address);

const FOLDS_KEY = "t3code:sidebar:cosmos-shelf-folds";
const FOLDS_SCHEMA = Schema.Array(Schema.String);
const NO_FOLDS: readonly string[] = [];

function FoldHeading(props: {
  readonly id: string;
  readonly folded: boolean;
  readonly onToggle: () => void;
  readonly className?: string;
  readonly children: React.ReactNode;
  readonly actions?: React.ReactNode;
}) {
  return (
    <div className={cn("group/cosmos-fold flex h-6 items-center gap-1", props.className)}>
      <button
        type="button"
        data-testid={`cosmos-fold-${props.id}`}
        aria-expanded={!props.folded}
        onClick={props.onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left hover:text-sidebar-foreground"
      >
        <ChevronRightIcon
          className={cn("size-3 shrink-0 transition-transform", !props.folded && "rotate-90")}
        />
        {props.children}
      </button>
      {props.actions}
    </div>
  );
}

/**
 * A T3 thread with the facts of its CosmOS session: HQ's, else the T3 server's, else what the
 * console tells (its Organization and Project; the Project's Cooperator), so a thread HQ has not
 * described yet still lists in the shelf.
 */
const withFacts = (
  thread: EnvironmentThreadShell,
  tree: CosmosTree,
  groups: CosmosGroupResolver,
): EnvironmentThreadShell => {
  const known = tree.factsOf(thread);
  const group = known === undefined ? groups.resolve(thread) : null;
  const project = group === null ? undefined : (group.project ?? group.organization);
  const facts =
    known ??
    (group === null || project === undefined
      ? undefined
      : { role: `coop@${project}`, organization: group.organization, project, runs: [] });
  return facts === thread.source.cosmos
    ? thread
    : { ...thread, source: { ...thread.source, cosmos: facts } };
};

/**
 * Fork: the CosmOS shelf's content: one plain list, no filters. Each Cooperator of the console
 * leads, and the sessions it runs in its Project follow it. Runs work silently: no sound, no OS
 * notification; a finished Run leaves a dot.
 */
export function SidebarCosmosShelf(props: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly routeThreadKey: string | null;
  readonly onSelect: (thread: EnvironmentThreadShell) => void;
}) {
  const console = useAtomValue(cosmosConsoleAtom);
  const consoles = useAtomValue(environmentCosmosConsolesAtom);
  const tree = useCosmosTree();
  const groups = useAtomValue(cosmosGroupResolverAtom);
  const bindDevice = useBindDevice(tree.unbound);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const isUnread = useCosmosUnread();
  const coops = [
    ...new Map(
      [console?.config, ...[...consoles.values()].map((entry) => entry.config)]
        .flatMap((config) => config?.projects ?? [])
        .flatMap((project) =>
          project.t3Thread === undefined
            ? []
            : [[project.t3Thread, { project: project.slug, threadId: project.t3Thread }] as const],
        ),
    ).values(),
  ];
  const rows = orderCosmosCoopList({
    threads: props.threads.map((thread) => ({
      ...withFacts(thread, tree, groups),
      key: threadKeyOf(thread),
    })),
    coops,
    threadIdOf: (thread) => thread.id,
    projectOf: (thread) => {
      const group = groups.resolve(thread);
      return group === null ? null : (group.project ?? null);
    },
    activityOf: (thread) => cosmosLastRunAt(thread),
  });
  const segments: { coop: boolean; rows: (typeof rows)[number]["thread"][] }[] = [];
  for (const { thread, coop } of rows) {
    const last = segments.at(-1);
    if (!coop && last !== undefined && !last.coop) last.rows.push(thread);
    else segments.push({ coop, rows: [thread] });
  }
  const renderRow = (thread: (typeof rows)[number]["thread"]) => (
    <CosmosTabRow
      key={thread.key}
      thread={thread}
      isActive={thread.key === props.routeThreadKey}
      isUnread={isUnread(thread)}
      nowMs={nowMs}
      onSelect={() => props.onSelect(thread)}
    />
  );
  return (
    <div
      className="flex flex-col pb-1 text-xs text-sidebar-muted-foreground"
      data-testid="cosmos-shelf"
    >
      {bindDevice === null ? null : <BindDeviceNotice onBindDevice={bindDevice} />}
      <ul className="flex flex-col gap-px">
        {segments.map((segment) =>
          segment.coop ? (
            renderRow(segment.rows[0]!)
          ) : (
            // A Cooperator's sessions sit under it.
            <li key={`sessions:${segment.rows[0]!.key}`}>
              <ul className="flex flex-col gap-px ps-3">{segment.rows.map(renderRow)}</ul>
            </li>
          ),
        )}
      </ul>
    </div>
  );
}

function BindDeviceNotice(props: { readonly onBindDevice: () => void }) {
  const gt = useGT();
  return (
    <div
      data-testid="cosmos-bind-device"
      className="mx-2 mb-1 flex flex-col gap-1.5 rounded-md border border-sidebar-border px-2 py-1.5"
    >
      <span>
        {gt`HQ does not know this device yet. Bind it to see Chat Posts, waiting reasons and Access.`}
      </span>
      <Button size="xs" variant="outline" className="self-start" onClick={props.onBindDevice}>
        <KeyRoundIcon className="size-3" />
        {gt`Bind device`}
      </Button>
    </div>
  );
}

/** What HQ shows the operator as this device: the app or the web origin keeps its own key. */
const deviceLabel = () =>
  isElectron
    ? `Tao Code app (${navigator.platform || "desktop"})`
    : `Tao Code web at ${location.host}`;

/**
 * Fork (COSM-674): while HQ refuses this device's Spark key, open HQ's page that binds it to the
 * operator's Actor. The sessions store reads HQ again when the operator comes back to Tao Code.
 */
export function useBindDevice(unbound: boolean): (() => void) | null {
  const gt = useGT();
  const console = useAtomValue(cosmosConsoleAtom);
  const openInSystemBrowser = useOpenInSystemBrowser(null);
  const source = sessionsStore.getSource();
  if (!unbound || console === null || source?.bindDeviceUrl === undefined) return null;
  const bindDeviceUrl = source.bindDeviceUrl;
  return () => {
    void (async () => {
      try {
        const url = await bindDeviceUrl(deviceLabel());
        // The web app has no system browser bridge: a new tab shows the same HQ page.
        await openInSystemBrowser(url).catch(() => {
          if (window.open(url, "_blank", "noopener") === null) throw new Error(url);
        });
      } catch (cause) {
        toastManager.add({
          type: "error",
          title: gt`Unable to open HQ`,
          description: cause instanceof Error ? cause.message : String(cause),
        });
      }
    })();
  };
}

/** The shelf's tree for these threads, whose facts are already joined. */
export function CosmosShelfTree(props: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly organizations: readonly CosmosOrganization[];
  readonly projects: readonly CosmosProject[];
  readonly roles: readonly CosmosRole[];
  readonly routeThreadKey: string | null;
  readonly onSelect: (thread: EnvironmentThreadShell) => void;
  readonly toolbar?: React.ReactNode;
  /** Set while HQ does not know this device's Spark key. */
  readonly onBindDevice?: () => void;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const isUnread = useCosmosUnread();
  const viewAs = useAtomValue(cosmosViewAsAtom);
  const [folds, setFolds] = useLocalStorage(FOLDS_KEY, NO_FOLDS, FOLDS_SCHEMA);
  const folded = new Set(folds);
  const toggle = (key: string) =>
    setFolds((current) =>
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key],
    );
  const { roles } = props;
  const groups = groupCosmosTab({
    threads: props.threads.map((thread) => ({ ...thread, key: threadKeyOf(thread) })),
    organizations: props.organizations,
    projects: props.projects,
    roles,
    viewAs,
  });
  const clientOf = new Map(
    // The Client a Project serves, beside the Project's name.
    props.projects.flatMap(({ slug, client: served }) =>
      served === undefined ? [] : [[slug, served] as const],
    ),
  );
  const panel = { roles, threads: props.threads, viewAs, onViewAs: setCosmosViewAs };
  // One Organization adds no information: its Projects stand directly in the shelf.
  const single = groups.length === 1;
  const count = (list: readonly { readonly threads: readonly unknown[] }[]) =>
    list.reduce((sum, entry) => sum + entry.threads.length, 0);
  return (
    <div
      className="flex flex-col pb-1 text-xs text-sidebar-muted-foreground"
      data-testid="cosmos-shelf"
    >
      <div className="flex h-6 items-center justify-end ps-2 pe-1">
        <CosmosShelfActions threads={props.threads} roles={roles} />
        {props.toolbar}
      </div>
      {props.onBindDevice === undefined ? null : (
        <div
          data-testid="cosmos-bind-device"
          className="mx-2 mb-1 flex flex-col gap-1.5 rounded-md border border-sidebar-border px-2 py-1.5"
        >
          <span>
            {gt`HQ does not know this device yet. Bind it to see Chat Posts, waiting reasons and Access.`}
          </span>
          <Button size="xs" variant="outline" className="self-start" onClick={props.onBindDevice}>
            <KeyRoundIcon className="size-3" />
            {gt`Bind device`}
          </Button>
        </div>
      )}
      {viewAs === null ? null : (
        <span className="mx-2 mb-1 flex min-w-0 items-center gap-1 self-start rounded-md bg-sidebar-row-active px-1.5 py-0.5 text-sidebar-foreground">
          <EyeIcon className="size-3 shrink-0" />
          <span className="truncate">{gt`As ${{ role: viewAs }}`}</span>
          <button
            type="button"
            aria-label={gt`Stop viewing as ${{ role: viewAs }}`}
            className="cursor-pointer rounded hover:bg-sidebar-row-hover"
            onClick={() => setCosmosViewAs(null)}
          >
            <XIcon className="size-3" />
          </button>
        </span>
      )}
      {groups.map((organization) => {
        const orgKey = organization.organization;
        return (
          <section key={orgKey} className="flex flex-col">
            {single ? null : (
              <FoldHeading
                id={orgKey}
                folded={folded.has(orgKey)}
                onToggle={() => toggle(orgKey)}
                className="px-1.5"
              >
                <span className="truncate text-3xs font-semibold tracking-wider uppercase">
                  {orgKey}
                </span>
                <span className="ml-auto tabular-nums">
                  {organization.projects.reduce((sum, project) => sum + count(project.roles), 0)}
                </span>
              </FoldHeading>
            )}
            {!single && folded.has(orgKey)
              ? null
              : organization.projects.map((project) => {
                  const projectKey = `${orgKey}/${project.project}`;
                  return (
                    <div key={projectKey} className="flex flex-col">
                      <FoldHeading
                        id={projectKey}
                        folded={folded.has(projectKey)}
                        onToggle={() => toggle(projectKey)}
                        className={single ? "px-1.5" : "ps-4 pe-1.5"}
                      >
                        <FolderIcon className="size-3 shrink-0" />
                        <span className="truncate text-sidebar-foreground/90">
                          {project.project}
                        </span>
                        {clientOf.has(project.project) ? (
                          <span className="truncate">· {clientOf.get(project.project)}</span>
                        ) : null}
                        <span className="ml-auto tabular-nums">{count(project.roles)}</span>
                      </FoldHeading>
                      {folded.has(projectKey)
                        ? null
                        : project.roles.map((role) => {
                            const roleKey = `${projectKey}/${role.role}`;
                            return (
                              <div key={roleKey} className="flex flex-col">
                                <FoldHeading
                                  id={roleKey}
                                  folded={folded.has(roleKey)}
                                  onToggle={() => toggle(roleKey)}
                                  className={single ? "ps-4 pe-1" : "ps-7 pe-1"}
                                  actions={
                                    roles.length === 0 ? null : (
                                      <AccessButton
                                        label={gt`Access of ${{ role: role.role }}`}
                                        panel={{ ...panel, focus: role.role }}
                                      />
                                    )
                                  }
                                >
                                  <UserRoundIcon className="size-3 shrink-0" />
                                  <span className="truncate">{role.role}</span>
                                  <span className="ml-auto tabular-nums">
                                    {role.threads.length}
                                  </span>
                                </FoldHeading>
                                {folded.has(roleKey) ? null : (
                                  <ul className="flex flex-col gap-px ps-3">
                                    {role.threads.map((thread) => (
                                      <CosmosTabRow
                                        key={thread.key}
                                        thread={thread}
                                        isActive={thread.key === props.routeThreadKey}
                                        isUnread={isUnread(thread)}
                                        nowMs={nowMs}
                                        onSelect={() => props.onSelect(thread)}
                                      />
                                    ))}
                                  </ul>
                                )}
                              </div>
                            );
                          })}
                    </div>
                  );
                })}
          </section>
        );
      })}
    </div>
  );
}
