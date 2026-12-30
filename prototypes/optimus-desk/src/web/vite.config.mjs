/* Build: node src/web/vite.config.mjs (from prototypes/optimus-desk). Output: dist/web. */
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = import.meta.dirname;
const repo = NodePath.resolve(root, "../../../..");
const web = NodePath.join(repo, "apps/web");
const deskUi = NodePath.join(repo, "packages/optimus-desk-ui");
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
    const owned =
      importer !== undefined &&
      (importer.startsWith(`${root}${NodePath.sep}`) ||
        importer === root ||
        importer.startsWith(`${deskUi}${NodePath.sep}`) ||
        importer === deskUi);
    if (!owned || !/^[@a-z]/.test(id) || id.startsWith("@elevenlabs/")) return null;
    for (const owner of [
      NodePath.join(web, "src/main.tsx"),
      NodePath.join(repo, "packages/shared/src/htmlRender.ts"),
    ]) {
      const found = await this.resolve(id, owner, { ...options, skipSelf: true });
      if (found) return found;
    }
    return null;
  },
};

const config = {
  root,
  configFile: false,
  logLevel: "warn",
  publicDir: NodePath.join(root, "public"),
  plugins: [borrow, react(), tailwindcss()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      // The app's `cn` lives in a module that brings the whole app with it.
      { find: /^~\/lib\/utils$/, replacement: NodePath.join(root, "cn.ts") },
      { find: /^~\//, replacement: `${NodePath.join(web, "src")}/` },
      { find: /^@t3tools\/optimus-desk-ui$/, replacement: NodePath.join(deskUi, "src/index.ts") },
    ],
  },
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    outDir: NodePath.resolve(root, "../../dist/web"),
    emptyOutDir: true,
    modulePreload: false,
    target: "es2023",
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      // htmlRender.ts reaches Effect's schemas through one constant that the page never uses.
      treeshake: { moduleSideEffects: (id) => !/\/packages\/contracts\/|\/effect@/.test(id) },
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
