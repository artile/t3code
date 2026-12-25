import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { environmentSession } from "./session";
import { environmentShell } from "./shell";

const syncingViews = Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel("web-syncing-primary-views"));

export function holdBrowserTraceUploads() {
  appAtomRegistry.set(syncingViews, appAtomRegistry.get(syncingViews) + 1);
  return () => appAtomRegistry.set(syncingViews, appAtomRegistry.get(syncingViews) - 1);
}

const legacyPolicy = { gzip: false, sampleRoutineSpans: false };

function uploadPolicy(get: Atom.AtomContext, id: EnvironmentId | null) {
  if (id === null || get(syncingViews) > 0) return null;
  const connection = AsyncResult.getOrElse(get(environmentCatalog.stateAtom(id)), () => null);
  if (connection?.phase !== "connected") return null;
  const config = get(environmentSession.initialConfigValueAtom(id));
  if (!config) return null;
  if (
    get(environmentShell.statusAtom(id)) !== "live" &&
    Option.isNone(get(environmentShell.stateValueAtom(id)).error)
  )
    return null;
  return config.observability.browserTraceUpload ?? legacyPolicy;
}

export const browserTraceUploadAtom = Atom.make((get) =>
  uploadPolicy(get, get(primaryEnvironmentIdAtom)),
).pipe(Atom.withLabel("web-browser-trace-upload"));

/** Fork: the upload policy of a saved environment, for spans routed there. */
export const environmentBrowserTraceUploadAtom = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => uploadPolicy(get, id)).pipe(Atom.withLabel(`web-browser-trace-upload:${id}`)),
);
