import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { IssueTrackerConnectionList } from "@t3tools/contracts/issue";
import type { MouseEvent } from "react";

// Fork: in-app Issue panel hijacking is disabled for all trackers (GitHub, Linear, Todoer, Jira);
// issue links open in the system default browser instead.
export function useOpenIssueLink(
  _threadRef?: ScopedThreadRef,
  _panelRef?: ScopedThreadRef,
): (
  event: Pick<
    MouseEvent<HTMLElement>,
    "preventDefault" | "stopPropagation" | "metaKey" | "ctrlKey"
  > &
    Partial<Pick<MouseEvent<HTMLElement>, "button" | "shiftKey" | "altKey">>,
  targetUrl: string,
  targetEnvironmentId?: EnvironmentId,
  trackers?: IssueTrackerConnectionList,
) => boolean {
  return () => false;
}
