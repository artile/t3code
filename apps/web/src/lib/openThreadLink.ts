import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { parseThreadLinkHref, threadLinkCandidates } from "@t3tools/shared/threadLinks";
import { useNavigate } from "@tanstack/react-router";

import { threadLinkOrigins } from "~/components/chat/MarkdownThreadLink";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { resolveThreadOpenRoute } from "./sideChatPane";

/** Opens a link of a page to a thread in the app. False for any other link. */
export function useOpenThreadLink(threadRef: ScopedThreadRef | undefined) {
  const navigate = useNavigate();
  return (url: string, fromPopout: boolean): boolean => {
    if (threadRef === undefined) return false;
    const { environmentId } = threadRef;
    const link = parseThreadLinkHref(url, threadLinkOrigins(environmentId));
    if (link === null) return false;
    const candidates = threadLinkCandidates(link, environmentId);
    const ref =
      candidates.find((candidate) => readThreadShell(candidate) !== null) ?? candidates[0]!;
    const isSaved =
      appAtomRegistry.get(environmentCatalog.catalogValueAtom)?.entries.has(ref.environmentId) ===
      true;
    if (ref.environmentId !== environmentId && !isSaved) {
      // The page's own machine can read a thread of a machine that this client is not paired with.
      void navigate({
        to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
        params: {
          viaEnvironmentId: environmentId,
          linkedEnvironmentId: ref.environmentId,
          linkedThreadId: ref.threadId,
        },
      });
      return true;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(resolveThreadOpenRoute(ref, readThreadShell(ref), fromPopout)),
    });
    return true;
  };
}
