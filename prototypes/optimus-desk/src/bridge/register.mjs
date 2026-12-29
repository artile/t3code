/** `node --import` this file to run the bridge from its sources; see build-resolve.mjs. */
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import { bridgeImport } from "./build-resolve.mjs";

NodeModule.registerHooks({
  resolve(specifier, context, next) {
    const importer = context.parentURL?.startsWith("file:")
      ? NodeURL.fileURLToPath(context.parentURL)
      : undefined;
    const found = bridgeImport(specifier, importer);
    if (found?.path) return next(NodeURL.pathToFileURL(found.path).href, context);
    if (found?.from)
      return next(specifier, { ...context, parentURL: NodeURL.pathToFileURL(found.from).href });
    // apps/web writes relative imports without the extension.
    if (importer?.includes("/apps/web/src/") && /^\.\.?\//.test(specifier)) {
      const file = new URL(`${specifier}.ts`, context.parentURL);
      if (NodeFS.existsSync(file)) return next(file.href, context);
    }
    return next(specifier, context);
  },
});
