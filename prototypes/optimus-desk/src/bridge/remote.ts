// oxlint-disable effecttsgo/global-date -- plain code of the desk's Promise side
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";

import {
  isThreadSettled,
  isThreadSnoozed,
} from "../../../../apps/web/src/cosmos/cosmosDecisions.ts";
import { environmentThreadShells } from "./web-seam/threads.ts";
import { appAtomRegistry } from "./web-seam/atomRegistry.ts";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "../../../../packages/client-runtime/src/state/threadStatus.ts";

const STATUS: Readonly<Record<ThreadListStatus, string>> = {
  connecting: "немає зв'язку з машиною",
  reconnecting: "немає зв'язку з машиною",
  offline: "немає зв'язку з машиною",
  approval: "просить дозвіл",
  input: "має запитання",
  action: "потрібна дія Тао",
  request: "гість просить дозвіл",
  preparing: "готується до роботи",
  working: "працює",
  waiting: "чекає",
  failed: "зупинився через помилку",
  limited: "ліміт вичерпано",
  ready: "вільний",
};
const LIMIT = 12;

/** Speech writes «кооп» or «куп» for the role that titles spell `coop`. */
const wordsOf = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((word) =>
    /^(?:ко+п|куп|coop)\p{L}{0,2}$/u.test(word) ? "coop" : word,
  );

const isCoop = ({ title, cosmos }: OrchestrationV2ThreadShell) =>
  cosmos?.role.startsWith("coop@") === true || /^coop\b/i.test(title);

/** Threads whose title or role has the words, a Cooperator's first, then the newest. */
export function findThreads(environmentIds: ReadonlySet<string>, words: string) {
  const wanted = wordsOf(words);
  const now = Date.now();
  return appAtomRegistry
    .get(environmentThreadShells.liveNavigationThreadShellsAtom)
    .filter(({ environmentId }) => environmentIds.has(environmentId))
    .map((thread) => {
      const have = wordsOf(`${thread.title} ${thread.source.cosmos?.role ?? ""}`);
      const hits = wanted.filter((word) => have.some((other) => other.startsWith(word))).length;
      return { thread, hits, coop: isCoop(thread.source) };
    })
    .filter(({ hits, coop }) => (wanted.length === 0 ? coop : hits > 0))
    .sort(
      (a, b) =>
        b.hits - a.hits ||
        Number(b.coop) - Number(a.coop) ||
        b.thread.updatedAt.localeCompare(a.thread.updatedAt),
    )
    .slice(0, LIMIT)
    .map(({ thread }) => ({
      environmentId: thread.environmentId as string,
      threadId: thread.id as string,
      title: thread.title,
      status: isThreadSettled(thread)
        ? "закритий"
        : isThreadSnoozed(thread, now)
          ? "спить"
          : STATUS[resolveThreadListStatus(thread)],
      updatedAt: thread.updatedAt,
    }));
}
