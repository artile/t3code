import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { BrowserLinkTarget } from "@t3tools/contracts/settings";

import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";
import { isWebUrl } from "@t3tools/shared/url";

export { isWebUrl };

export interface ResolveLinkTargetInput {
  readonly url: string;
  readonly event: {
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly shiftKey?: boolean | undefined;
    readonly altKey?: boolean | undefined;
    readonly button?: number | undefined;
  };
  readonly preference: BrowserLinkTarget;
  readonly canOpenInApp: boolean;
}

// Fork: built-in URL preview is disabled for all URLs (including localhost); every http(s) link opens in the system browser.
export function resolveLinkTarget(_input: ResolveLinkTargetInput): BrowserLinkTarget {
  return "system";
}

/** Before hydration, the default "system" would ignore a saved "app" link target. */
export async function resolveBrowserLinkTargetPreference(): Promise<BrowserLinkTarget> {
  await ensureClientSettingsHydrated();
  return getClientSettings().browserLinkTarget;
}

export function canOpenLinksInApp(_threadRef: ScopedThreadRef | null | undefined): boolean {
  return false;
}
