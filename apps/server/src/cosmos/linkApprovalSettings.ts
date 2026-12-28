import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const SETTING = "link-approval";

/**
 * The thread that shows the cards of `LinkApprovals`. It is not in settings.json, which reads as its
 * defaults when it is broken: this must then hold calls, not let them pass.
 */
const Setting = Schema.fromJsonString(Schema.Struct({ threadId: ThreadId }));
const decode = Schema.decodeEffect(Setting);
const encode = Schema.encodeEffect(Setting);

/** Null when linked environments need no yes here. Fails when that cannot be read. */
export const readApprovalThread = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const stored = yield* secrets.get(SETTING);
  if (Option.isNone(stored)) return null;
  return (yield* decode(new TextDecoder().decode(stored.value))).threadId;
});

export const saveApprovalThread = Effect.fn("linkApprovalSettings.save")(function* (
  threadId: ThreadId,
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  yield* secrets.set(SETTING, new TextEncoder().encode(yield* encode({ threadId })));
});

export const clearApprovalThread = ServerSecretStore.ServerSecretStore.pipe(
  Effect.flatMap((secrets) => secrets.remove(SETTING)),
);
