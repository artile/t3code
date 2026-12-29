import { useAtomValue } from "@effect/atom-react";
import { GitForkIcon } from "lucide-react";

import { cardStackAtom, toggleCardStack } from "~/cosmos/cardStack";
import { decisionOverlayOpenAtom } from "~/cosmos/cosmosDecisions";
import { isMacPlatform } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

/**
 * Native sidebar entry point for the Decision Overlay + High-Signal Notes.
 * Replaces the legacy HQ deck link: shows live un-acked fork/note counts and hotkey hint.
 */
export function SidebarDecisionsItem(props: { readonly onOpen?: () => void }) {
  const { waiting } = useAtomValue(cardStackAtom);
  const overlayOpen = useAtomValue(decisionOverlayOpenAtom);
  const totalCount = waiting.length;
  const decisionsCount = waiting.filter(
    ({ kind }) => kind === "urgent" || kind === "decision",
  ).length;
  const notesCount = totalCount - decisionsCount;
  const shortcut = isMacPlatform(typeof navigator !== "undefined" ? navigator.platform : "")
    ? "⌘G"
    : "Ctrl+G";

  const label =
    totalCount === 0 ? `Optimus Desk · ${shortcut}` : `Optimus Desk (${totalCount}) · ${shortcut}`;

  const handleClick = () => {
    props.onOpen?.();
    toggleCardStack();
  };

  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            aria-pressed={overlayOpen}
            isActive={overlayOpen}
            onClick={handleClick}
            size="icon"
            data-testid="sidebar-decisions-button"
          >
            <GitForkIcon className={decisionsCount > 0 ? "text-info" : undefined} />
            {decisionsCount > 0 ? (
              <span
                aria-hidden
                className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-primary px-1 text-center text-3xs leading-4 font-medium tabular-nums text-primary-foreground ring-2 ring-sidebar"
              >
                {decisionsCount > 99 ? "99+" : decisionsCount}
              </span>
            ) : notesCount > 0 ? (
              <span
                aria-hidden
                className="absolute right-0.5 top-0.5 size-2 rounded-full bg-warning ring-2 ring-sidebar"
              />
            ) : null}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}
