// oxlint-disable effecttsgo/node-builtin-import -- a plain Node program, with no Effect runtime
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const here = import.meta.dirname;
/** True in a finished dist, where everything sits beside the bundled server. */
export const BUILT = NodeFS.existsSync(NodePath.join(here, "server.mjs"));
const app = BUILT ? here : NodePath.resolve(here, "../..");
export const WEB = process.env.OPTIMUS_DESK_WEB ?? NodePath.join(app, BUILT ? "web" : "dist/web");
export const VOICE =
  process.env.OPTIMUS_DESK_VOICE ??
  NodePath.join(app, BUILT ? "voice/server.js" : "voice/server.ts");
export const VOICE_RUN = NodePath.join(app, "voice/run.sh");
export const APP = app;
