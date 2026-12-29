import { ANSWERED_CARD_FRAGMENT_KEY } from "./protocol.ts";
import { installCardStatus } from "./cardStatusBridge.js";

const initialAnswered = new RegExp(`[#&]${ANSWERED_CARD_FRAGMENT_KEY}(?:&|$)`).test(location.hash);
installCardStatus(initialAnswered);
