declare global {
  interface Window {
    __DESK_FLAGS__?: { readonly batchApprovals?: boolean };
  }
}

/** Off by default. Any one of the three switches it on; the page must load again to see it. */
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
