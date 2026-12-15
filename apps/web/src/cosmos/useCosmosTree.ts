import { useAtomValue } from "@effect/atom-react";
import { useSyncExternalStore } from "react";

import { cosmosConsoleAtom } from "./cosmosConsole";
import {
  type CosmosTree,
  cosmosTree,
  resolveCosmosSessionsSource,
  sessionsStore,
} from "./cosmosSessions";

/** The CosmOS tree for this page: HQ's sessions joined with the console (COSM-674). */
export function useCosmosTree(): CosmosTree {
  const console = useAtomValue(cosmosConsoleAtom);
  const config = console?.config;
  const source = resolveCosmosSessionsSource(config);
  const subscribe = (listener: () => void) => sessionsStore.subscribe(source, listener);
  const snapshot = useSyncExternalStore(
    subscribe,
    sessionsStore.getSnapshot,
    sessionsStore.getSnapshot,
  );
  return cosmosTree(snapshot, config);
}
