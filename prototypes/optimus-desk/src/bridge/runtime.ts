// T3's client writes its errors through gt-i18n, which throws until it knows a language.
import "../../../../packages/shared/src/testing/i18n.ts";

import { layerRemoteHttpClient } from "../../../../packages/client-runtime/src/rpc/http.ts";
import * as RpcSession from "../../../../packages/client-runtime/src/rpc/session.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Socket from "effect/socket/Socket";

/** Node's own WebSocket takes handshake headers, which the DOM type does not know. */
const layerWebSocket = Layer.succeed(
  Socket.WebSocketConstructor,
  (url, options) =>
    new globalThis.WebSocket(
      url,
      options as unknown as string[],
    ) as unknown as Socket.WebSocketLike,
);

export const makeBridgeRuntime = () =>
  ManagedRuntime.make(
    Layer.mergeAll(
      RpcSession.layer({ sparseSettings: true, omitKeybindings: true }).pipe(
        Layer.provide(layerWebSocket),
      ),
      layerRemoteHttpClient(globalThis.fetch),
      SecureRandom.layerWebCrypto,
      // Its log lines can carry URLs and causes of requests; the desk reports problems itself.
      Logger.layer([]),
    ),
  );
export type BridgeRuntime = ReturnType<typeof makeBridgeRuntime>;
