import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { GavelIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { canOpenLinksInApp } from "~/browser/browserLinkTarget";
import { openUrlInPreview } from "~/browser/openFileInPreview";
import { useOpenInSystemBrowser } from "~/browser/useOpenInSystemBrowser";
import { recordVisitForThread } from "~/browserHistoryStore";
import { cosmosConsoleAtom, cosmosProjectKeysAtom, isCosmosThread } from "~/cosmos/cosmosConsole";
import { isCoopThread } from "../Sidebar.logic";
import { decisionCountStore, pickDecisionDeckHost } from "~/cosmos/cosmosDecisions";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { resolveThreadRouteTarget } from "~/threadRoutes";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

const noCount = () => () => {};
const readNoCount = () => null;

function useOpenDecisionCount(countUrl: string | undefined): number | null {
  const subscribe = (listener: () => void) =>
    countUrl === undefined ? noCount() : decisionCountStore.subscribe(countUrl, listener);
  return useSyncExternalStore(
    subscribe,
    countUrl === undefined ? readNoCount : decisionCountStore.getSnapshot,
  );
}

/**
 * Fork: opens the HQ Decision deck in the T3 browser panel. Shown only when a host has a CosmOS
 * console file. Decision cards are signed in HQ only; T3 just shows the deck.
 */
export function SidebarDecisionsItem(props: { readonly onOpen?: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const console = useAtomValue(cosmosConsoleAtom);
  const count = useOpenDecisionCount(console?.config.decisionsCountUrl);
  const routeTarget = resolveThreadRouteTarget(useParams({ strict: false }));
  const routeThread = routeTarget?.kind === "server" ? routeTarget.threadRef : null;
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const openInSystemBrowser = useOpenInSystemBrowser(console?.environmentId ?? null);
  if (console === null) return null;
  const url = console.config.decisionsUrl;

  const handleClick = async () => {
    props.onOpen?.();
    const cosmosKeys = appAtomRegistry.get(cosmosProjectKeysAtom);
    const host = pickDecisionDeckHost({
      routeThread,
      cosmosThreads: appAtomRegistry
        .get(environmentThreadShells.threadShellsAtom)
        .filter((thread) => isCoopThread(thread) || isCosmosThread(cosmosKeys, thread))
        .map((thread) => ({
          environmentId: thread.environmentId,
          threadId: thread.id,
          updatedAt: thread.updatedAt,
          archivedAt: thread.archivedAt,
        })),
    });
    if (host !== null && canOpenLinksInApp(host)) {
      if (host !== routeThread) {
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: host.environmentId, threadId: host.threadId },
        });
      }
      const result = await openUrlInPreview({ threadRef: host, url, openPreview });
      if (isAtomCommandInterrupted(result)) return;
      if (result._tag === "Success") {
        recordVisitForThread(host, url);
        return;
      }
    }
    await openInSystemBrowser(url);
  };

  const label =
    count === null || count === 0
      ? gt({ context: "sidebar link to the HQ Decision deck" })`Decisions`
      : gt({ context: "sidebar link to the HQ Decision deck" })`Decisions (${count} open)`;
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} onClick={() => void handleClick()} size="icon">
            <GavelIcon />
            {count !== null && count > 0 ? (
              <span
                aria-hidden
                className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-primary px-1 text-center text-3xs leading-4 font-medium tabular-nums text-primary-foreground ring-2 ring-sidebar"
              >
                {count > 99 ? "99+" : count}
              </span>
            ) : null}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}
