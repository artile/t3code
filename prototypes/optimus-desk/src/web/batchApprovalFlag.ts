// oxlint-disable effecttsgo/global-fetch -- standalone Desk browser client
import { createStore } from "@t3tools/optimus-desk-ui";

declare global {
  interface Window {
    __DESK_FLAGS__?: {
      readonly outboundDecisions?: boolean;
      readonly batchApprovals?: boolean;
    };
  }
}

/** Off by default. Any one of the three browser flags or server feature switches it on. */
export function isBatchApprovalsEnabled(serverEnabled: unknown = false): boolean {
  if (serverEnabled === true) return true;
  if (typeof window === "undefined") return false;
  if (window.__DESK_FLAGS__?.batchApprovals === true) return true;
  if (document.querySelector('meta[name="desk-batch-approvals"][content="1"]')) return true;
  try {
    return localStorage.getItem("desk:flag:batchApprovals") === "1";
  } catch {
    return false;
  }
}

export const batchApprovalsStore = createStore(isBatchApprovalsEnabled());

export async function loadBatchApprovalsEnabled(): Promise<boolean> {
  if (isBatchApprovalsEnabled()) {
    batchApprovalsStore.set(true);
    return true;
  }
  try {
    const response = await fetch("/api/features", {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      const enabled = isBatchApprovalsEnabled((await response.json())?.batchApprovals);
      batchApprovalsStore.set(enabled);
      return enabled;
    }
  } catch {
    // Older Workers may return the app shell for an unknown route.
  }
  const enabled = isBatchApprovalsEnabled();
  batchApprovalsStore.set(enabled);
  return enabled;
}

if (typeof window !== "undefined") {
  void loadBatchApprovalsEnabled();
}
