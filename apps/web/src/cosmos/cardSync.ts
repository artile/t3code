import {
  replayCardEdits,
  orderedCardWrites,
  type CardEdit,
} from "@t3tools/client-runtime/card-edits";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { SyncCardState } from "@t3tools/contracts/cosmosConsole";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import {
  cardEditsAtom,
  seenStackKeysAtom,
  cardStackAtom,
  markStackKeySeen,
  saveCardEdit,
  type StackItem,
} from "./cardStack";

const write = orderedCardWrites();
type Target = Pick<StackItem, "environmentId" | "hubCardId" | "key">;

export function syncCardState(
  { key, environmentId, hubCardId: cardId }: Target,
  action: SyncCardState["action"],
) {
  const command = serverEnvironment.syncCardState;
  if (!cardId || !appAtomRegistry.get(command.permissionAtom(environmentId))) return;
  void write(key, () =>
    runAtomCommand(
      appAtomRegistry,
      command,
      {
        environmentId,
        input: { cardId, action },
      },
      { reportFailure: false },
    ),
  );
}

export function seeCard(key: string) {
  markStackKeySeen(key);
  const { waiting, aside } = appAtomRegistry.get(cardStackAtom);
  const item = waiting.find((card) => card.key === key) ?? aside.find((card) => card.key === key);
  if (item && item.seenAt === undefined) syncCardState(item, "seen");
}

export function changeCard(item: StackItem, change: CardEdit) {
  saveCardEdit(item.key, change);
  sendCardEdit(item, change);
}

export function replayStackEdits(items: readonly StackItem[]) {
  replayCardEdits(
    items,
    appAtomRegistry.get(cardEditsAtom),
    appAtomRegistry.get(seenStackKeysAtom),
    sendCardEdit,
  );
}

function sendCardEdit(item: StackItem, change: CardEdit | "seen") {
  const { key, environmentId, hubCardId: cardId } = item;
  if (!cardId) return;
  if (change === "seen") return syncCardState(item, "seen");
  if ("status" in change) {
    syncCardState(item, change.status === "aside" ? "aside" : "unaside");
    return;
  }
  void write(key, () =>
    runAtomCommand(
      appAtomRegistry,
      serverEnvironment.setCardTierOverride,
      {
        environmentId,
        input: { cardId, tierOverride: change.tierOverride },
      },
      { reportFailure: false },
    ),
  );
}
