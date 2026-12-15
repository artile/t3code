// oxlint-disable effecttsgo/node-builtin-import -- A Vite config, loaded by Vite.
// The web app's own Vite config plus the proto backend. Run through proto/serve.ts.
import * as NodePath from "node:path";

import { defineConfig, mergeConfig } from "vite-plus";

import baseConfig from "../vite.config";
import { protoBackend } from "./backend";
import { parseWorldPreset } from "./world/names";

const webRoot = NodePath.resolve(import.meta.dirname, "..");
const port = Number(process.env.PROTO_PORT ?? 3300);
const thread =
  process.env.PROTO_THREAD?.trim() || process.env.T3CODE_THREAD_ID?.trim() || undefined;

export default defineConfig(async (env) =>
  mergeConfig(await baseConfig(env), {
    root: webRoot,
    plugins: [
      protoBackend({
        webRoot,
        repoRoot: NodePath.resolve(webRoot, "../.."),
        thread,
        preset: parseWorldPreset(process.env.PROTO_PRESET) ?? "normal",
      }),
    ],
    server: {
      host: process.env.PROTO_HOST ?? "0.0.0.0",
      port,
      strictPort: true,
      proxy: {},
      warmup: { clientFiles: ["./proto/client/entry.ts", "./src/main.tsx"] },
    },
  }),
);
