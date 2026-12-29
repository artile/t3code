/**
 * Stands in for apps/web/src/state/threads.ts under the card rules: T3's own shell atoms, fed by
 * the bridge's two connections in place of the web app's connection runtime.
 */
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import { createEnvironmentThreadShellAtoms } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

export const catalogAtom = Atom.make<EnvironmentCatalogState>({
  isReady: true,
  entries: new Map(),
}).pipe(Atom.keepAlive);
export const phaseAtom = Atom.family((_id: EnvironmentId) =>
  Atom.make<EnvironmentConnectionPhase | undefined>("connecting").pipe(Atom.keepAlive),
);
export const shellAtom = Atom.family((_id: EnvironmentId) =>
  Atom.make<EnvironmentShellState>(EMPTY_SHELL_STATE).pipe(Atom.keepAlive),
);

const snapshotAtom = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => Option.getOrNull(get(shellAtom(id)).snapshot)),
);
const noFamily = Atom.make(AsyncResult.initial<never, never>(false));
const noTags = Atom.make<ReadonlyArray<string> | null>(null);
const noGroups = Atom.make(false);

export const environmentThreadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: catalogAtom,
  connectionPhaseAtom: phaseAtom,
  snapshotAtom,
  shellStateAtom: shellAtom,
  threadFamilyAtom: () => noFamily,
  hiddenThreadTagsAtom: () => noTags,
  threadGroupsEnabledAtom: () => noGroups,
});
