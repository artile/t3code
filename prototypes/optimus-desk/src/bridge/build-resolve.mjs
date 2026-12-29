// prototypes/ is outside the pnpm workspace: packages come from apps/web/node_modules. The card
// rules are T3's own files in apps/web/src/cosmos, with two web modules swapped for ./web-seam.

// esbuild: build({ platform: "node", format: "esm", target: "node26", plugins: [bridgeResolve()] })
// rolldown: rolldown({ platform: "node", plugins: [bridgeResolveRolldown()] })
// No bundle: node --import ./src/bridge/register.mjs src/server/index.ts
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const app = NodePath.resolve(here, "../..");
const web = NodePath.resolve(app, "../../apps/web");
const cosmos = NodePath.resolve(web, "src/cosmos") + NodePath.sep;
const seam = new Map([
  ["../rpc/atomRegistry", NodePath.resolve(here, "web-seam/atomRegistry.ts")],
  ["../state/threads", NodePath.resolve(here, "web-seam/threads.ts")],
]);
const packagesFrom = NodePath.resolve(web, "package.json");

/** `{ path }`: that file. `{ from }`: the same specifier, looked up from that file. */
export function bridgeImport(specifier, importer) {
  if (importer?.startsWith(cosmos) && seam.has(specifier)) return { path: seam.get(specifier) };
  if (importer?.startsWith(app + NodePath.sep) && /^(?:effect|@t3tools)(?:\/|$)/.test(specifier))
    return { from: packagesFrom };
  return null;
}

export const bridgeResolve = () => ({
  name: "optimus-desk-bridge",
  setup(build) {
    build.onResolve({ filter: /^(?:effect|@t3tools|\.\.\/(?:rpc|state))(?:\/|$)/ }, (args) => {
      const found = bridgeImport(args.path, args.importer);
      if (found === null) return undefined;
      if (found.path) return { path: found.path };
      return build.resolve(args.path, { kind: args.kind, resolveDir: web });
    });
  },
});

export const bridgeResolveRolldown = () => ({
  name: "optimus-desk-bridge",
  async resolveId(specifier, importer) {
    const found = bridgeImport(specifier, importer);
    if (found === null) return null;
    return found.path ?? (await this.resolve(specifier, found.from, { skipSelf: true }));
  },
});
