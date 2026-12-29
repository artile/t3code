// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- plain Node dev proto server, never bundled in production
import * as NodeFS from "node:fs";
import type * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import * as NodeURL from "node:url";

import { createDeskProtoController, readLiveDeskTarget } from "./backend.ts";
import { noteThread, type DataMode } from "./comments.ts";

const protoDir = import.meta.dirname;
const deskRoot = NodePath.resolve(protoDir, "../..");
const webRoot = NodePath.join(deskRoot, "src/web");
const repoRoot = NodePath.resolve(deskRoot, "../..");
const appWebDir = NodePath.join(repoRoot, "apps/web");
const deskUiDir = NodePath.join(repoRoot, "packages/optimus-desk-ui");

const fromAppWeb = NodeModule.createRequire(NodePath.join(appWebDir, "package.json"));
const loadFromAppWeb = (name: string) =>
  import(NodeURL.pathToFileURL(fromAppWeb.resolve(name)).href);

const port = Number(process.env.DESK_PROTO_PORT ?? process.env.PROTO_PORT ?? 4472) || 4472;
const tailnetPort = Number(process.env.DESK_PROTO_TAILNET_PORT ?? 4473) || 4473;
const thread = noteThread(process.env);
const rawDataMode = (process.env.DESK_PROTO_DATA ?? "").trim();
const initialDataMode: DataMode | undefined =
  rawDataMode === "live" || rawDataMode === "fake" ? rawDataMode : undefined;
const localOpenFake = process.env.DESK_PROTO_LOCAL_OPEN === "1";

const stateDir =
  process.env.OPTIMUS_DESK_STATE ?? NodePath.join(NodeOS.homedir(), ".local/state/optimus-desk");
const live = localOpenFake ? null : readLiveDeskTarget(stateDir);

const [{ createServer }, { default: react }, { default: tailwindcss }] = await Promise.all([
  loadFromAppWeb("vite"),
  loadFromAppWeb("@vitejs/plugin-react"),
  loadFromAppWeb("@tailwindcss/vite"),
]);

/** Matches src/web/vite.config.mjs so bare imports resolve identically to production. */
const borrow = {
  name: "borrow-from-the-app",
  enforce: "pre" as const,
  async resolveId(
    this: { resolve: (id: string, importer: string, opts: unknown) => Promise<unknown> },
    id: string,
    importer: string | undefined,
    options: Record<string, unknown>,
  ) {
    const owned =
      importer !== undefined &&
      (importer.startsWith(`${webRoot}${NodePath.sep}`) ||
        importer === webRoot ||
        importer.startsWith(`${deskUiDir}${NodePath.sep}`) ||
        importer === deskUiDir);
    if (!owned || !/^[@a-z]/.test(id) || id.startsWith("@elevenlabs/")) {
      return null;
    }
    for (const owner of [
      NodePath.join(appWebDir, "src/main.tsx"),
      NodePath.join(repoRoot, "packages/shared/src/htmlRender.ts"),
    ]) {
      const found = await this.resolve(id, owner, { ...options, skipSelf: true });
      if (found) return found;
    }
    return null;
  },
};

const controller = createDeskProtoController({
  deskRoot,
  repoRoot,
  port,
  ...(live ? { tailnetPort } : {}),
  ...(thread ? { thread } : {}),
  ...(initialDataMode ? { initialDataMode } : {}),
  localOpenFake,
  stateDir,
  liveTarget: live,
});

const allowedHosts = ["localhost", "127.0.0.1", ...(live ? [live.tailnetHost] : [])];
const reactDir = NodePath.dirname(fromAppWeb.resolve("react/package.json"));
const reactDomDir = NodePath.dirname(fromAppWeb.resolve("react-dom/package.json"));

const server = await createServer({
  root: webRoot,
  configFile: false,
  cacheDir: NodePath.join(repoRoot, ".scratch/optimus-desk-proto/vite-cache"),
  mode: "development",
  logLevel: "warn",
  publicDir: NodePath.join(webRoot, "public"),
  plugins: [controller.plugin(), borrow, react(), tailwindcss()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      { find: /^react$/, replacement: reactDir },
      { find: /^react\/(.+)$/, replacement: `${reactDir}/$1` },
      { find: /^react-dom$/, replacement: reactDomDir },
      { find: /^react-dom\/(.+)$/, replacement: `${reactDomDir}/$1` },
      { find: /^~\/lib\/utils$/, replacement: NodePath.join(webRoot, "cn.ts") },
      { find: /^~\//, replacement: `${NodePath.join(appWebDir, "src")}/` },
      {
        find: /^@t3tools\/optimus-desk-ui$/,
        replacement: NodePath.join(deskUiDir, "src/index.ts"),
      },
    ],
  },
  server: {
    host: "127.0.0.1",
    port,
    strictPort: true,
    allowedHosts,
    fs: { allow: [repoRoot] },
    hmr: { path: "/__vite_hmr" },
  },
  optimizeDeps: {
    entries: [NodePath.join(webRoot, "index.html")],
  },
});

// Gate Vite HMR WebSocket upgrades behind the exact same Host + Peer + Session Cookie check.
if (server.httpServer) {
  const originalListeners = server.httpServer.listeners("upgrade").slice();
  server.httpServer.removeAllListeners("upgrade");
  server.httpServer.on(
    "upgrade",
    (req: NodeHttp.IncomingMessage, socket: NodeStream.Duplex, head: Buffer) => {
      if (!controller.authorizeUpgrade(req)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      for (const listener of originalListeners) {
        (listener as (r: unknown, s: unknown, h: unknown) => void).call(
          server.httpServer,
          req,
          socket,
          head,
        );
      }
    },
  );
}

await server.listen();

const tailnetLine = live ? `  tailnet=https://${live.tailnetHost}:${tailnetPort}/` : "";
const dataLabel = initialDataMode ?? (live ? "live" : "fake");
const scratchLog = NodePath.join(repoRoot, ".scratch/optimus-desk-proto/comments.toml");
NodeFS.mkdirSync(NodePath.dirname(scratchLog), { recursive: true, mode: 0o700 });

console.log(
  `[desk-proto] ready local=http://127.0.0.1:${port}/${tailnetLine} data=${dataLabel} thread=${thread ?? "(none)"}`,
);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void server.close().finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
