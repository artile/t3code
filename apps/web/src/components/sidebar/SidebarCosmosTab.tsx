import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CosmosRole } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  BellOffIcon,
  CheckIcon,
  EyeIcon,
  HourglassIcon,
  FolderIcon,
  MinusIcon,
  ShieldIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cosmosConsoleAtom } from "~/cosmos/cosmosConsole";
import {
  cosmosAccess,
  cosmosLastRunAt,
  cosmosTabState,
  type CosmosTabState,
  groupCosmosTab,
  type SidebarTab,
} from "~/cosmos/cosmosTab";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { formatRelativeTime } from "~/timestampFormat";
import { useUiStateStore } from "~/uiStateStore";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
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

/**
 * Fork: the CosmOS tab (COSM-670). Only CosmOS T3 threads, grouped Organization › Project › Role.
 * Runs work silently: no sound, no OS notification; a finished Run leaves only an unread dot.
 */
export function SidebarCosmosTab(props: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly routeThreadKey: string | null;
  readonly onSelect: (thread: EnvironmentThreadShell) => void;
}) {
  const gt = useGT();
  const console = useAtomValue(cosmosConsoleAtom);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const isUnread = useCosmosUnread();
  const [viewAs, setViewAs] = useState<string | null>(null);
  const roles = console?.config.roles ?? [];
  const groups = groupCosmosTab({
    threads: props.threads.map((thread) => ({ ...thread, key: threadKeyOf(thread) })),
    organizations: console?.config.organizations ?? [],
    roles,
    viewAs,
  });
  const panel = { roles, threads: props.threads, viewAs, onViewAs: setViewAs };
  return (
    <div className="flex flex-col gap-1 pb-3" data-testid="cosmos-tab">
      <div className="flex h-7 items-center gap-1 px-2">
        {viewAs === null ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="flex items-center gap-1 text-xs text-sidebar-muted-foreground" />
              }
            >
              <BellOffIcon className="size-3" />
              <T context="CosmOS Runs make no sound and send no notification">Silent</T>
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              <T>
                Runs work silently: no sound, no notification. A dot marks a Run you have not read.
              </T>
            </TooltipPopup>
          </Tooltip>
        ) : (
          <span className="flex min-w-0 items-center gap-1 rounded-md bg-sidebar-row-active px-1.5 py-0.5 text-xs">
            <EyeIcon className="size-3 shrink-0" />
            <span className="truncate">{gt`As ${{ role: viewAs }}`}</span>
            <button
              type="button"
              aria-label={gt`Stop viewing as ${{ role: viewAs }}`}
              className="cursor-pointer rounded hover:bg-sidebar-row-hover"
              onClick={() => setViewAs(null)}
            >
              <XIcon className="size-3" />
            </button>
          </span>
        )}
        {roles.length === 0 ? null : (
          <AccessButton label={gt`Access`} className="ml-auto" panel={{ ...panel, focus: null }}>
            <T>Access</T>
          </AccessButton>
        )}
      </div>
      {groups.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-sidebar-muted-foreground">
          <T>No CosmOS threads yet. A Chat Post that tags Aplink starts one.</T>
        </p>
      ) : null}
      {groups.map((organization) => (
        <section key={organization.organization} className="flex flex-col">
          <h3 className="px-2.5 pt-2 pb-1 text-3xs font-semibold tracking-wider text-sidebar-muted-foreground uppercase">
            {organization.organization}
          </h3>
          {organization.projects.map((project) => (
            <div key={project.project} className="flex flex-col">
              <div className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-sidebar-foreground">
                <FolderIcon className="size-3.5 text-sidebar-muted-foreground" />
                {project.project}
              </div>
              {project.roles.map((role) => (
                <div key={role.role} className="flex flex-col pl-3">
                  <div className="group/cosmos-role flex h-6 items-center gap-1.5 px-2 text-2xs text-sidebar-muted-foreground">
                    <UserRoundIcon className="size-3" />
                    <span className="truncate">{role.role}</span>
                    <span className="tabular-nums">{role.threads.length}</span>
                    {roles.length === 0 ? null : (
                      <AccessButton
                        label={gt`Access of ${{ role: role.role }}`}
                        className="ml-auto"
                        panel={{ ...panel, focus: role.role }}
                      />
                    )}
                  </div>
                  <ul className="flex flex-col gap-px">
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
                </div>
              ))}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/**
 * Fork: the switch between the user's own threads and the CosmOS tab (COSM-670). One click; the
 * CosmOS side shows only a quiet count of unread Runs, never a sound or an OS notification.
 */
export function SidebarTabSwitch(props: {
  readonly value: SidebarTab;
  readonly onChange: (value: SidebarTab) => void;
  readonly cosmosThreads: readonly EnvironmentThreadShell[];
}) {
  const gt = useGT();
  const isUnread = useCosmosUnread();
  const unread = props.cosmosThreads.filter(isUnread).length;
  const running = props.cosmosThreads.filter(
    (thread) => cosmosTabState(thread) === "running",
  ).length;
  return (
    <ToggleGroup
      aria-label={gt`Sidebar tab`}
      size="sm"
      className="mx-(--sidebar-row-content-inset) mt-1.5 w-auto *:flex-1"
      value={[props.value]}
      onValueChange={(next) => {
        if (next[0] === "mine" || next[0] === "cosmos") props.onChange(next[0]);
      }}
    >
      <Toggle value="mine" data-testid="sidebar-tab-mine">
        <T context="the sidebar tab with the user's own threads">Mine</T>
      </Toggle>
      <Toggle value="cosmos" data-testid="sidebar-tab-cosmos">
        CosmOS
        {running > 0 ? (
          <span
            aria-label={gt`${{ count: running }} running`}
            className="size-1.5 animate-pulse rounded-full bg-info"
          />
        ) : null}
        {unread > 0 ? (
          <span
            data-testid="cosmos-unread-count"
            aria-label={gt`${{ count: unread }} unread`}
            className="min-w-4 rounded-full bg-primary/15 px-1 text-3xs leading-4 font-medium text-primary tabular-nums"
          >
            {unread}
          </span>
        ) : null}
      </Toggle>
    </ToggleGroup>
  );
}
