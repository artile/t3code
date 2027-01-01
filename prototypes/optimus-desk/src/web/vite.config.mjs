/* Build: node src/web/vite.config.mjs (from prototypes/optimus-desk). Output: dist/web. */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = import.meta.dirname;
const repo = NodePath.resolve(root, "../../../..");
const web = NodePath.join(repo, "apps/web");
const deskUi = NodePath.join(repo, "packages/optimus-desk-ui");
const webUtilsPath = NodePath.join(web, "src/lib/utils.ts");
const deskCnPath = NodePath.join(root, "cn.ts");
const fromWeb = NodeModule.createRequire(NodePath.join(web, "package.json"));
const load = (name) => import(NodeURL.pathToFileURL(fromWeb.resolve(name)).href);
const [{ default: react }, { default: tailwindcss }] = await Promise.all([
  load("@vitejs/plugin-react"),
  load("@tailwindcss/vite"),
]);

/** This folder is outside the pnpm workspace: a bare import resolves as in apps/web, else as in packages/shared. */
const borrow = {
  name: "borrow-from-the-app",
  enforce: "pre",
  async resolveId(id, importer, options) {
    // Borrowed apps/web components (e.g. CardMetadata.tsx) import `../../lib/utils`, which would pull in
    // the entire desktop app (composerDraftStore, contracts, Effect, client-runtime, gt-react, heic-to).
    if (
      importer !== undefined &&
      importer.startsWith(`${web}${NodePath.sep}`) &&
      (id === "~/lib/utils" || id.endsWith("/lib/utils") || id.endsWith("/lib/utils.ts"))
    ) {
      const candidate = id.startsWith(".")
        ? NodePath.resolve(NodePath.dirname(importer), id)
        : webUtilsPath;
      if (candidate === webUtilsPath || `${candidate}.ts` === webUtilsPath) {
        return deskCnPath;
      }
    }

    const owned =
      importer !== undefined &&
      (importer.startsWith(`${root}${NodePath.sep}`) ||
        importer === root ||
        importer.startsWith(`${deskUi}${NodePath.sep}`) ||
        importer === deskUi);
    if (!owned || !/^[@a-z]/.test(id) || id.startsWith("@elevenlabs/")) return null;
    if (id === "@t3tools/optimus-desk-ui") return NodePath.join(deskUi, "src/index.ts");
    if (id.startsWith("@t3tools/optimus-desk-ui/")) {
      const sub = id.slice("@t3tools/optimus-desk-ui/".length);
      for (const ext of ["", ".tsx", ".ts"]) {
        const candidate = NodePath.join(deskUi, "src", `${sub}${ext}`);
        if (NodeFS.existsSync(candidate) && NodeFS.statSync(candidate).isFile()) return candidate;
      }
    }
    for (const owner of [
      NodePath.join(deskUi, "src/index.ts"),
      NodePath.join(web, "src/main.tsx"),
      NodePath.join(repo, "packages/shared/src/htmlRender.ts"),
    ]) {
      const found = await this.resolve(id, owner, { ...options, skipSelf: true });
      if (found) return found;
    }
    return null;
  },
};

/**
 * Extracts critical shell asset URLs from built index.html + primary Inter Variable woff2 subsets
 * and stamps deterministic PRECACHE_VERSION & PRECACHE_URLS into dist/web/sw.js.
 */
export function stampServiceWorkerManifest(outDir) {
  const indexPath = NodePath.join(outDir, "index.html");
  const swPath = NodePath.join(outDir, "sw.js");
  if (!NodeFS.existsSync(indexPath) || !NodeFS.existsSync(swPath)) return;

  const html = NodeFS.readFileSync(indexPath, "utf8");
  const urls = new Set([
    "/",
    "/theme.js",
    "/manifest.webmanifest",
    "/favicon.svg?v=2",
    "/icon-192.png?v=2",
  ]);
  for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
    urls.add(match[1]);
  }
  const buildAssets = [];
  const assetsDir = NodePath.join(outDir, "assets");
  if (NodeFS.existsSync(assetsDir)) {
    for (const name of NodeFS.readdirSync(assetsDir).sort()) {
      if (/\.(?:js|mjs|css|woff2|svg|png)$/.test(name)) {
        buildAssets.push(`/assets/${name}`);
      }
      if (/^inter-(?:latin|cyrillic)-wght-normal-.*\.woff2$/.test(name)) {
        urls.add(`/assets/${name}`);
      }
    }
  }

  const orderedUrls = [...urls];
  const hash = NodeCrypto.createHash("sha256");
  hash.update(html);
  for (const url of orderedUrls) {
    hash.update(`\n${url}\n`);
    const clean = url.split("?", 1)[0];
    const filePath = NodePath.join(outDir, clean === "/" ? "index.html" : clean.slice(1));
    if (NodeFS.existsSync(filePath) && NodeFS.statSync(filePath).isFile()) {
      hash.update(NodeFS.readFileSync(filePath));
    }
  }
  hash.update(`\nBUILD_ASSETS\n${buildAssets.join("\n")}`);
  const version = `desk-${hash.digest("hex").slice(0, 12)}`;
  const swSource = NodeFS.readFileSync(swPath, "utf8");
  const stamped = swSource
    .replace(
      /const PRECACHE_VERSION = "[^"]*";/,
      `const PRECACHE_VERSION = ${JSON.stringify(version)};`,
    )
    .replace(
      /const PRECACHE_URLS = \[[^\]]*\];/,
      `const PRECACHE_URLS = ${JSON.stringify(orderedUrls)};`,
    )
    .replace(
      /const BUILD_ASSETS = \[[^\]]*\];/,
      `const BUILD_ASSETS = ${JSON.stringify(buildAssets)};`,
    );
  NodeFS.writeFileSync(swPath, stamped);
}

const injectSwManifest = {
  name: "inject-sw-manifest",
  closeBundle() {
    stampServiceWorkerManifest(NodePath.resolve(root, "../../dist/web"));
  },
};

const config = {
  root,
  configFile: false,
  logLevel: "warn",
  publicDir: NodePath.join(root, "public"),
  plugins: [borrow, react(), tailwindcss(), injectSwManifest],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      // The app's `cn` lives in a module that brings the whole app with it.
      { find: /^~\/lib\/utils$/, replacement: deskCnPath },
      { find: /^~\//, replacement: `${NodePath.join(web, "src")}/` },
      { find: /^@t3tools\/optimus-desk-ui$/, replacement: NodePath.join(deskUi, "src/index.ts") },
    ],
  },
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    outDir: NodePath.resolve(root, "../../dist/web"),
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    target: "es2023",
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      // htmlRender.ts reaches Effect's schemas through one constant that the page never uses;
      // themePalettes.ts defines static palette sets we only read 2 entries from.
      treeshake: {
        moduleSideEffects: (id) =>
          !/\/packages\/contracts\/|\/effect@|\/themePalettes\.ts$/.test(id),
      },
      input: {
        index: NodePath.join(root, "index.html"),
        login: NodePath.join(root, "login.html"),
        "proto-splash": NodePath.join(root, "proto/splash/index.html"),
      },
    },
  },
};
export default config;

if (process.argv[1] === import.meta.filename) await (await load("vite")).build(config);
