import type { ReactNode } from "react";
import { resolveModelVendor, type ModelVendor } from "@t3tools/client-runtime/model-vendor";

import { ClaudeAI, DeepSeekIcon, GeminiIcon, OpenAI, type Icon } from "../Icons";

const VENDOR_ICONS: Record<ModelVendor, Icon> = {
  anthropic: ClaudeAI,
  openai: OpenAI,
  google: GeminiIcon,
  deepseek: DeepSeekIcon,
};

/**
 * Fork: the logo of the company whose model runs the thread. A model from an unknown vendor shows
 * the provider's logo instead. The row's details tooltip names the model and provider.
 */
export function SidebarModelLogo(props: {
  readonly modelSlug: string;
  readonly modelLabel: string;
  readonly fallback: ReactNode;
}) {
  const vendor = resolveModelVendor(props.modelSlug, props.modelLabel);
  if (vendor === null) return <>{props.fallback}</>;
  const Logo = VENDOR_ICONS[vendor];
  return (
    <span
      aria-hidden
      data-model-vendor={vendor}
      className="pointer-events-none inline-flex size-3.5 shrink-0 items-center justify-center"
    >
      <Logo className="size-3.5 opacity-80" />
    </span>
  );
}
