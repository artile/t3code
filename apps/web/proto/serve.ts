// oxlint-disable effecttsgo/node-builtin-import -- A dev launcher run by plain node; no Effect runtime.
// `pnpm proto`: the real web app from source on Vite, backed by the in-memory World.
import * as NodePath from "node:path";

import { createServer } from "vite-plus";

// A session's backend port would turn on the dev proxy to a live T3 server.
delete process.env.T3CODE_PORT;
delete process.env.VITE_WS_URL;
delete process.env.VITE_HTTP_URL;

const port = Number(process.env.PROTO_PORT ?? 3300);
const publicHost = process.env.PROTO_PUBLIC_HOST ?? "remo-dev.airplane-searobin.ts.net";

const server = await createServer({
  configFile: NodePath.join(import.meta.dirname, "vite.proto.config.ts"),
  mode: "development",
});
await server.listen();
const thread =
  process.env.PROTO_THREAD || process.env.T3CODE_THREAD_ID || "(none: notes go to the log only)";
process.stdout.write(
  `[proto] ready http://${publicHost}:${port}/  (local http://127.0.0.1:${port}/)\n[proto] thread ${thread}\n`,
);
