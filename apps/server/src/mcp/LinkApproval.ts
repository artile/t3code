import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";

import type { McpInvocationScope } from "./McpInvocationContext.ts";

/**
 * Fork: a linked environment's call that starts work or changes rights here waits for the user's
 * yes. `cosmos/LinkApprovals.ts` asks for it. The server's own layers require this service, since
 * one that misses it would let every call pass.
 */
export class LinkApproval extends Context.Service<
  LinkApproval,
  {
    /** True too when the setting cannot be read: then nothing passes. */
    readonly isOn: Effect.Effect<boolean>;
    /**
     * Passes once for each yes to exactly this call. Else it asks, and fails with what the caller
     * has to do.
     */
    readonly require: (
      scope: McpInvocationScope,
      tool: string,
      args: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    /**
     * Takes the user's answer from a message of the user's own client, as it arrives. Never call it
     * with a message read back from a thread: agents write and edit those.
     */
    readonly answer: (threadId: ThreadId, text: string) => Effect.Effect<void>;
  }
>()("t3/mcp/LinkApproval") {}

/** Every link acts with its own access, as upstream. */
export const off = LinkApproval.of({
  isOn: Effect.succeed(false),
  require: Function.constant(Effect.void),
  answer: Function.constant(Effect.void),
});

export const layerOff = Layer.succeed(LinkApproval, off);
