import { ANSWERED_CARD_FRAGMENT_KEY, LEGACY_ANSWERED_CARD_FRAGMENT_KEY } from "./protocol.ts";
import { installCardStatus } from "./cardStatusBridge.js";

const initialAnswered =
  document.documentElement.dataset.t3CardAnswered === "true" ||
  new RegExp(
    `[#&](?:${ANSWERED_CARD_FRAGMENT_KEY}|${LEGACY_ANSWERED_CARD_FRAGMENT_KEY})(?:&|$)`,
  ).test(location.hash);
installCardStatus(initialAnswered);
