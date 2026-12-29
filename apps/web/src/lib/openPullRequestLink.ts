import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import { type MouseEvent } from "react";
import { useMessages, msg } from "gt-react";

import {
  resolveChangeRequestLinkTarget,
  resolvePullRequestPreviewTarget,
} from "@t3tools/client-runtime/change-request-links";

import { useOpenLink } from "../browser/useOpenLink";
import { isElectron } from "../env";
import { stackedThreadToast, toastManager } from "../components/ui/toast";

import { rightPanelHostRef, useRightPanelStore } from "../rightPanelStore";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects, useProjects } from "../state/entities";
import { environmentServerConfigsAtom, serverEnvironment } from "../state/server";

export function usePullRequestPreviewTarget(
  environmentId: EnvironmentId | null,
  url: string,
  projectId: ProjectId | undefined,
) {
  const projects = useProjects();
  const pullRequestsEnabled = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config !== null,
  );
  return resolvePullRequestPreviewTarget({
    environmentId,
    projects,
    pullRequestsEnabled,
    url,
    projectId,
  });
}

/** Where a click on this link opens the in-app panel, read at call time as the click reads it. */
export function pullRequestLinkPanelTarget(input: {
  readonly url: string;
  readonly environmentId: EnvironmentId | undefined;
  readonly projectId: ProjectId | undefined;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly lendHostProject: boolean;
}) {
  // Read at click time: every provider status push replaces the config map, and
  // subscribing would hand every rendered link a new handler. Projects likewise, so a
  // link can resolve against a snapshot that arrived after this handler was built.
  const serverConfigs = appAtomRegistry.get(environmentServerConfigsAtom);
  return resolveChangeRequestLinkTarget({
    url: input.url,
    projects: readProjects(),
    configLoaded: (environmentId) => serverConfigs.has(environmentId),
    environmentId: input.environmentId,
    projectId: input.projectId,
    primaryEnvironmentId: input.primaryEnvironmentId,
    lendHostProject: input.lendHostProject,
  });
}

function shouldOpenPullRequestExternally(
  event: Pick<MouseEvent<HTMLElement>, "metaKey" | "ctrlKey"> &
    Partial<Pick<MouseEvent<HTMLElement>, "button" | "shiftKey" | "altKey">>,
): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1;
}

// Fork: in-app GitHub / change-request / commit viewer hijacking is disabled; links open in the system default browser.
export function useOpenChangeRequestLink(
  _threadRef?: ScopedThreadRef,
  _panelRef?: ScopedThreadRef,
  _projectId?: ProjectId,
): (
  event: Pick<
    MouseEvent<HTMLElement>,
    "preventDefault" | "stopPropagation" | "metaKey" | "ctrlKey"
  > &
    Partial<Pick<MouseEvent<HTMLElement>, "button" | "shiftKey" | "altKey">>,
  targetUrl: string,
  targetThreadRef?: ScopedThreadRef,
  targetEnvironmentId?: EnvironmentId,
  onCommitUnavailable?: () => void,
) => boolean {
  return () => false;
}

let latestDeferredLinkOpen = 0;

// Every link open that waits on a lookup takes a place here; only the newest may apply its result.
function takeLatestDeferredLinkOpen(): () => boolean {
  const open = ++latestDeferredLinkOpen;
  return () => open === latestDeferredLinkOpen;
}

// A side chat's panel actions land on its host thread's panel, so watch the host.
function panelUnchangedSinceNow(panel: ScopedThreadRef): () => boolean {
  const host = rightPanelHostRef(panel);
  const revision = useRightPanelStore.getState().getUserActionRevision(host);
  return () =>
    rightPanelHostRef(panel) === host &&
    useRightPanelStore.getState().getUserActionRevision(host) === revision;
}

/**
 * Starts a link open that waits on a lookup. The returned check is false once the user has started
 * another such open, opened, closed or navigated somewhere else, so a slow lookup cannot take over
 * a newer destination.
 */
export function startDeferredChangeRequestLinkOpen(panel?: ScopedThreadRef): () => boolean {
  const isLatestOpen = takeLatestDeferredLinkOpen();
  const isPanelUnchanged = panel === undefined ? () => true : panelUnchangedSinceNow(panel);
  const location = window.location.href;
  return () => isLatestOpen() && window.location.href === location && isPanelUnchanged();
}

export function useOpenPrLink(threadRef?: ScopedThreadRef) {
  const m = useMessages();
  const openLink = useOpenLink(threadRef);
  return (event: MouseEvent<HTMLElement>, prUrl: string, targetThreadRef?: ScopedThreadRef) => {
    if (event.button > 1) return false;
    event.stopPropagation();
    const openInBrowser = shouldOpenPullRequestExternally(event);
    const isAnchor =
      event.currentTarget instanceof HTMLAnchorElement && event.currentTarget.href.length > 0;
    // In non-Electron web browsers, native anchors handle modified/middle clicks in background tabs.
    if (!isElectron && openInBrowser && isAnchor) return false;

    event.preventDefault();
    void openLink(prUrl, { event, threadRef: targetThreadRef }).catch((error: unknown) => {
      console.error(error);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Unable to open pull request link")),
          description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
        }),
      );
    });
    return false;
  };
}
