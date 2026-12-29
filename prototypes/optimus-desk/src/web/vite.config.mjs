/* Build: node src/web/vite.config.mjs (from prototypes/optimus-desk). Output: dist/web. */
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

const root = import.meta.dirname;
const repo = `${root}/../../../..`;
const web = `${repo}/apps/web`;
const fromWeb = NodeModule.createRequire(`${web}/package.json`);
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
    if (!importer?.startsWith(root) || !/^[@a-z]/.test(id) || id.startsWith("@elevenlabs/"))
      return null;
    for (const owner of [`${web}/src/main.tsx`, `${repo}/packages/shared/src/htmlRender.ts`]) {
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
  publicDir: `${root}/public`,
  plugins: [borrow, react(), tailwindcss()],
  resolve: {
    alias: [
      // The app's `cn` lives in a module that brings the whole app with it.
      { find: /^~\/lib\/utils$/, replacement: `${root}/cn.ts` },
      { find: /^~\//, replacement: `${web}/src/` },
    ],
  },
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    outDir: `${root}/../../dist/web`,
    emptyOutDir: true,
    modulePreload: false,
    target: "es2023",
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      // htmlRender.ts reaches Effect's schemas through one constant that the page never uses.
      treeshake: { moduleSideEffects: (id) => !/\/packages\/contracts\/|\/effect@/.test(id) },
      input: { index: `${root}/index.html`, login: `${root}/login.html` },
    },
  },
};
export default config;

if (process.argv[1] === import.meta.filename) await (await load("vite")).build(config);
