import type { CosmosOperatorInputResult } from "@t3tools/contracts/cosmosConsole";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Atom from "effect/reactivity/Atom";
import { mSource as m, msg } from "gt-react";

import { serverEnvironment } from "../state/server";
import { environmentServerConfigsAtom } from "../state/server";
import {
  cosmosConsoleAtom,
  type EnvironmentCosmosConsole,
  environmentCosmosConsolesAtom,
} from "./cosmosConsole";
import { resolveCosmosSessionsSource, sessionsStore } from "./cosmosSessions";
import { signOperatorInput, sparkKeyPair } from "./sparkSignature";

/** One operator input in a CosmOS thread, shown above the composer until Boxer answers. */
export interface CosmosOperatorItem {
  readonly itemId: string;
  readonly kind: "note" | "interrupt";
  readonly text: string | null;
  readonly status: "pending" | "done" | "failed";
  readonly message: string;
  /** Boxer gave no answer or no live Run yet; a retry keeps the item id. */
  readonly retryable: boolean;
  /** Set when this host cannot reach Boxer: the operator writes the note or stops the Run in HQ. */
  readonly hqUrl?: string;
}

const MAX_ITEMS = 5;
/** Boxer's limit after trim; a longer note goes to HQ. */
export const COSMOS_NOTE_MAX_CHARS = 600;

export const cosmosOperatorItemsAtom = Atom.family((threadKey: string) =>
  Atom.make<readonly CosmosOperatorItem[]>([]).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web-cosmos-operator-items:${threadKey}`),
  ),
);

/** An action the ProjectRecord DO owns in a CosmOS thread (spec §7): T3 never starts it. */
export type CosmosBlockedAction = "compact" | "resume";

/** The blocked action a composer text asks for: `/compact` or `/resume` as its first word. */
export function cosmosBlockedCommand(text: string): CosmosBlockedAction | null {
  const command = text.trim().split(/\s+/)[0]?.toLowerCase();
  return command === "/compact" ? "compact" : command === "/resume" ? "resume" : null;
}

export function cosmosBlockedReason(action: CosmosBlockedAction): {
  readonly title: string;
  readonly description: string;
} {
  return {
    title:
      action === "compact"
        ? m(msg("CosmOS threads do not compact here"))
        : m(msg("CosmOS threads do not resume here")),
    description: m(msg("The Project Record decides resume, keep-alive and handoff for the Run.")),
  };
}

/**
 * The HQ url to open in place of a note or Stop, when the thread's host has a borrowed console:
 * a stock T3 server has no `cosmos.operatorInput` RPC, so nothing is sent to it (COSM-632).
 */
export function cosmosHqFallback(console: EnvironmentCosmosConsole | undefined): string | null {
  return console?.borrowed === true ? console.config.hqUrl : null;
}

const newItemId = () => {
  const random = crypto.getRandomValues(new Uint8Array(8));
  const suffix = Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `t3op-${Date.now().toString(36)}-${suffix}`;
};

/** The text an item shows for a Boxer answer, and whether a retry may help. */
export function describeOperatorResult(result: CosmosOperatorInputResult): {
  readonly status: CosmosOperatorItem["status"];
  readonly message: string;
  readonly retryable: boolean;
} {
  switch (result._tag) {
    case "noted":
      return {
        status: "done",
        message: result.delivered
          ? m(msg("In the Project Record; sent to the Run"))
          : m(msg("In the Project Record")),
        retryable: false,
      };
    case "cancelled":
      return { status: "done", message: m(msg("Run stopped (CancelRun)")), retryable: false };
    case "refused":
      // 400 and 403 never change on a retry; a Run may still start or the Record recover.
      return {
        status: "failed",
        message: result.reason,
        retryable: result.status >= 404 && result.status !== 405,
      };
    case "unreachable":
      return {
        status: "failed",
        message: m(msg`Boxer did not answer: ${{ reason: result.reason }}`),
        retryable: true,
      };
  }
}

function upsertItem(
  registry: AtomRegistry.AtomRegistry,
  threadKey: string,
  item: CosmosOperatorItem,
) {
  registry.update(cosmosOperatorItemsAtom(threadKey), (items) => {
    const rest = items.filter((entry) => entry.itemId !== item.itemId);
    return [...rest, item].slice(-MAX_ITEMS);
  });
}

/**
 * Signs one operator input with this browser's Spark key and gives it to the host, which posts it
 * to Boxer. Nothing reaches the Harness from here: an input Boxer did not take stays failed.
 */
export async function submitCosmosOperatorInput(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadKey: string;
  readonly kind: "note" | "interrupt";
  readonly text?: string;
  /** Set on a retry, so Boxer sees the same command. */
  readonly itemId?: string;
}): Promise<void> {
  const { registry, threadKey } = input;
  const itemId = input.itemId ?? newItemId();
  const text = input.kind === "note" ? (input.text ?? "") : null;
  const update = (patch: Pick<CosmosOperatorItem, "status" | "message" | "retryable" | "hqUrl">) =>
    upsertItem(registry, threadKey, { itemId, kind: input.kind, text, ...patch });
  const hqUrl = cosmosHqFallback(
    registry.get(environmentCosmosConsolesAtom).get(input.environmentId),
  );
  // A host without the cosmos.operatorInput RPC: a note goes to HQ's session note endpoint, signed
  // the same way, with the primary host's operator (COSM-674). Stop still opens HQ.
  const primary = registry.get(cosmosConsoleAtom)?.config;
  const hqSource =
    hqUrl !== null && input.kind === "note" ? resolveCosmosSessionsSource(primary) : null;
  if (hqUrl !== null && hqSource === null) {
    update({
      status: "failed",
      message: m(msg("This T3 host does not reach Boxer. Write the note or stop the Run in HQ.")),
      retryable: false,
      hqUrl,
    });
    return;
  }
  update({
    status: "pending",
    message: hqSource === null ? m(msg("Sending to Boxer…")) : m(msg("Sending to HQ…")),
    retryable: false,
  });
  const operator =
    hqSource === null
      ? registry.get(environmentServerConfigsAtom).get(input.environmentId)?.cosmosConsole?.operator
      : primary?.operator;
  if (operator === undefined) {
    update({
      status: "failed",
      message: m(msg("This T3 user has no [operator] entry in the CosmOS console file.")),
      retryable: false,
    });
    return;
  }
  const at = Date.now();
  let signature: string;
  try {
    const { privateKey } = await sparkKeyPair();
    signature = await signOperatorInput(privateKey, {
      kind: input.kind,
      actorId: operator.actorId,
      t3User: operator.t3User,
      t3ThreadId: input.threadId,
      itemId,
      at,
      ...(text === null ? {} : { text }),
    });
  } catch {
    update({
      status: "failed",
      message: m(msg("This browser cannot sign with an Ed25519 Spark key.")),
      retryable: false,
    });
    return;
  }
  if (hqSource !== null) {
    const answer = await hqSource.note({
      kind: input.kind,
      actorId: operator.actorId,
      t3User: operator.t3User,
      t3ThreadId: input.threadId,
      itemId,
      at,
      ...(text === null ? {} : { text }),
      signature,
    });
    update(describeOperatorResult(answer));
    sessionsStore.refresh();
    return;
  }
  const result = await runAtomCommand(
    registry,
    serverEnvironment.cosmosOperatorInput,
    {
      environmentId: input.environmentId,
      input: {
        kind: input.kind,
        actorId: operator.actorId,
        t3ThreadId: input.threadId,
        itemId,
        at,
        ...(text === null ? {} : { text }),
        signature,
      },
    },
    { label: "cosmos operator input", reportFailure: false, reportDefect: false },
  );
  if (result._tag === "Success") {
    update(describeOperatorResult(result.value));
    return;
  }
  update({ status: "failed", message: m(msg("The T3 host did not answer.")), retryable: true });
}
