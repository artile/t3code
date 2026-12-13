import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** One T3 project bound to a CosmOS Organization/Project. The T3 thread is only a view of a CosmOS Thread. */
export const CosmosProjectBinding = Schema.Struct({
  organization: TrimmedNonEmptyString,
  project: TrimmedNonEmptyString,
  /** The T3 project's workspace root, or its title. */
  t3Project: TrimmedNonEmptyString,
});
export type CosmosProjectBinding = typeof CosmosProjectBinding.Type;

/** The host's CosmOS console file (`org/t3-console.toml`), read by the server. */
export const CosmosConsoleConfig = Schema.Struct({
  /** HQ control-room base URL. */
  hqUrl: TrimmedNonEmptyString,
  /** The HQ Decision deck. Decision cards are signed there only. */
  decisionsUrl: TrimmedNonEmptyString,
  /** Optional JSON endpoint that answers `{ "open": <number> }`. */
  decisionsCountUrl: Schema.optionalKey(TrimmedNonEmptyString),
  bindings: Schema.Array(CosmosProjectBinding),
});
export type CosmosConsoleConfig = typeof CosmosConsoleConfig.Type;

const trimTrailingSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

/** The binding that claims a T3 project, by workspace root first, then by title. */
export function findCosmosBinding(
  config: CosmosConsoleConfig | undefined,
  project: { readonly workspaceRoot: string; readonly title: string },
): CosmosProjectBinding | null {
  if (config === undefined) return null;
  const root = trimTrailingSlash(project.workspaceRoot);
  return (
    config.bindings.find((binding) => trimTrailingSlash(binding.t3Project) === root) ??
    config.bindings.find((binding) => binding.t3Project === project.title) ??
    null
  );
}
