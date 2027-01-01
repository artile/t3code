import { createStore } from "@t3tools/optimus-desk-ui/store";

declare global {
  interface Window {
    __DESK_FLAGS__?: {
      readonly outboundDecisions?: boolean;
      readonly batchApprovals?: boolean;
    };
  }
}

/** Off by default. Read synchronously so it never races outbound decision routing or makes boot requests. */
export function isBatchApprovalsEnabled(): boolean {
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
